// llama-server lifecycle: start it if needed and wait until it is healthy.

import {type ChildProcess, spawn} from "node:child_process";
import {once} from "node:events";
import {closeSync, fstatSync, openSync, readSync} from "node:fs";
import {connect} from "node:net";
import {constants} from "node:os";
import {basename, join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {parseArgs} from "node:util";
import {envKeys, port, root} from "./consts.ts";
import {env_flag, llamaFlags} from "./env.ts";
import {executable, trustedCwd} from "./executable.ts";
import {ensureKeyFile, serverProps} from "./llama-auth.ts";
import {cachedModel} from "./llama-cache.ts";
import {claimStartup} from "./llama-lock.ts";

const host = "127.0.0.1";
const logPath = join(root, "llama-server.log");

type WhileLoading = (signal: AbortSignal, modelReady: () => boolean) => Promise<void>;

interface StartupOptions {
    modelTimeoutMs?: number | undefined;
    revision?: string | undefined;
    whileLoading?: WhileLoading | undefined;
    warm?: {idleSeconds: string | undefined};
}

export async function ensureModelService(
    vision = false,
    modelTimeoutMs?: number,
    revision?: string,
    whileLoading?: WhileLoading,
): Promise<"started" | "reused"> {
    const child = await startIfNeeded(vision, {modelTimeoutMs, revision, whileLoading});
    return child ? "started" : "reused";
}

/** Keep ownership in this terminal. Other oc processes still run the normal sandbox and Gate checks. */
export async function warmModel(args: string[]): Promise<number> {
    const {values} = parseArgs({
        args,
        options: {
            vision: {type: "boolean", default: false},
            "idle-seconds": {type: "string"},
            help: {type: "boolean", short: "h"},
        },
    });
    if (values.help) {
        console.log("Usage: oc warm [--vision] [--idle-seconds N]");
        console.log("Keep this terminal open and run oc in another. Ctrl+C stops the server.");
        console.log("Optional idle sleep unloads the model but keeps the port. The next request reloads it.");
        return 0;
    }
    const idleSeconds = values["idle-seconds"];
    // llama.cpp converts seconds to signed 32-bit milliseconds.
    if (idleSeconds !== undefined && (!/^[1-9]\d*$/.test(idleSeconds) || Number(idleSeconds) > 2147483)) {
        throw new Error("--idle-seconds must be a whole number from 1 to 2147483.");
    }
    const child = await startIfNeeded(values.vision, {warm: {idleSeconds}});
    if (!child) {
        console.log(
            `Port ${port} already has a healthy server. Its owner still controls its lifetime and idle settings.`,
        );
        return 0;
    }

    console.log(
        `Model ready. Run oc${values.vision ? " --vision" : ""} in another terminal. Ctrl+C here stops the server.`,
    );
    if (idleSeconds) console.log(`llama-server will sleep after ${idleSeconds} idle seconds and reload on demand.`);
    return waitForShutdown(child);
}

async function waitForShutdown(child: ChildProcess): Promise<number> {
    // Ctrl+C can reach both processes. Give llama-server time to handle it before forwarding a signal.
    let shutdown: NodeJS.Timeout | undefined;
    const stop = () => {
        shutdown ??= setTimeout(() => child.kill(), 500);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    process.once("SIGHUP", stop);
    try {
        child.ref();
        const [code, signal] = await once(child, "exit");
        if (shutdown) return 0;
        throw new Error(`llama-server exited (${code ?? signal}). See ${logPath}`);
    } finally {
        clearTimeout(shutdown);
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        process.off("SIGHUP", stop);
    }
}

/** Hold the startup lock until ready. Only return a handle for a server we started. */
async function startIfNeeded(vision: boolean, options: StartupOptions): Promise<ChildProcess | undefined> {
    if (await existingServerReady(vision)) return;
    const lock = claimStartup();
    try {
        // Another launch may have finished between the first probe and acquiring the lock.
        if (await existingServerReady(vision)) return;
        const child = await startLlama(vision, options);
        lock.track(child.pid!);
        await finishStartup(child, vision, options.modelTimeoutMs, options.whileLoading);
        return child;
    } finally {
        lock.release();
    }
}

/** A failure on either side cancels the other wait. The model timeout only covers its health check. */
async function finishStartup(child: ChildProcess, vision: boolean, timeoutMs?: number, whileLoading?: WhileLoading) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("exit", abort);
    try {
        let modelReady = false;
        const ready = async () => {
            await waitUntilHealthy(child, controller.signal, timeoutMs);
            await checkMode(vision, false);
            modelReady = true;
            performance.mark("oc:model-ready");
        };
        await Promise.all([ready(), whileLoading?.(controller.signal, () => modelReady)]);
        const exit = child.exitCode ?? child.signalCode;
        if (exit !== null) throw new Error(`llama-server exited (${exit}) during sandbox setup. See ${logPath}`);
    } finally {
        process.off("exit", abort);
        abort();
    }
}

/** Only a refused connection means the port is free. */
export async function existingServerReady(vision: boolean): Promise<boolean> {
    const socket = connect({port, host});
    try {
        await once(socket, "connect");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ECONNREFUSED") {
            return false;
        }
        throw error;
    } finally {
        socket.destroy();
    }
    if (!(await checkServiceHealth())) {
        throw new Error(`Port ${port} is in use but /health is not ready. Refusing to start another model.`);
    }
    await checkMode(vision, true);
    return true;
}

/** Health alone doesn't tell us whether -hf found and loaded a vision projector. */
async function checkMode(vision: boolean, existing: boolean): Promise<void> {
    const props = await serverProps();
    const enabled = props?.modalities?.vision;
    if (typeof enabled !== "boolean") {
        if (!vision) return;
        throw new Error(`Cannot verify vision on port ${port}. Check llama-server /props for modalities.vision.`);
    }
    if (enabled === vision) return;
    if (existing) {
        const mode = enabled ? "vision" : "text-only";
        throw new Error(
            `llama-server on port ${port} is in ${mode} mode. Close the owning session or stop that server, then retry ${vision ? "oc --vision" : "oc"}.`,
        );
    }
    throw new Error(
        `llama-server started without vision. Check for a compatible mmproj in the model repository and see ${logPath}.`,
    );
}

/** Resolve true if llama-server's /health endpoint reports ok. */
async function checkServiceHealth(timeoutMs = 3000, signal?: AbortSignal): Promise<boolean> {
    try {
        const timeout = AbortSignal.timeout(timeoutMs);
        const response = await fetch(`http://${host}:${port}/health`, {
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            redirect: "error",
        });
        await response.body?.cancel();
        return response.ok;
    } catch {
        return false;
    }
}

/** Resolve only after checking for a healthy server and taking the startup lock. */
function llamaArgs(vision: boolean, revision?: string) {
    const model = env_flag(envKeys.model);
    const source = process.env[envKeys.source] ?? "auto";
    if (!["auto", "hf", "offline"].includes(source)) {
        throw new Error(`${envKeys.source} must be auto, hf or offline.`);
    }

    const flags = (llamaFlags(vision).match(/\S+/g) ?? []).filter(flag => flag !== "--no-mmproj");
    if (
        flags.some(flag => /^--(?:api[-_]key(?:[-_]file)?|host|port)(?:=|$)/.test(flag)) ||
        process.env.LLAMA_API_KEY ||
        process.env.LLAMA_ARG_API_KEY_FILE
    ) {
        throw new Error(
            "oc manages the llama API key and loopback address. Remove conflicting llama flags or key variables.",
        );
    }
    if (!vision) flags.push("--no-mmproj");

    // Let llama.cpp select the matching projector and honor explicit HF file overrides.
    const hfFile = process.env.LLAMA_ARG_HF_FILE || flags.some(flag => /^(-hff|--hf-file)(=|$)/.test(flag));
    const useCache = source !== "hf" && !vision && !hfFile;
    if (revision && !useCache) throw new Error("Cannot select a cached revision with native Hugging Face resolution.");
    const cached = useCache ? cachedModel(model, flags.includes("--offline"), revision) : undefined;
    const args = [
        ...(cached ? ["-m", cached.path] : ["-hf", model]),
        "-c",
        env_flag(envKeys.inputContext),
        "--port",
        String(port),
        "--host",
        host,
        "--api-key-file",
        ensureKeyFile(),
        "--alias",
        "local",
        ...flags,
    ];
    return {args, cached};
}

/** Keep the preload attached to its terminal. Normal sessions isolate the server from client signals. */
async function startLlama(vision: boolean, options: StartupOptions): Promise<ChildProcess> {
    const {args, cached} = llamaArgs(vision, options.revision);
    if (options.warm?.idleSeconds) {
        if (args.some(arg => /^--sleep-idle-seconds(=|$)/.test(arg))) {
            throw new Error(`Remove --sleep-idle-seconds from ${envKeys.flags} before using --idle-seconds.`);
        }
        args.push("--sleep-idle-seconds", options.warm.idleSeconds);
    }
    if (cached) {
        console.error(`Using cached GGUF: ${basename(cached.path)} (revision ${cached.revision})`);
    }
    const log = openSync(logPath, "a");
    try {
        performance.mark("oc:server-start", {detail: cached ?? null});
        const server = executable("llama-server");
        const child = spawn(server, args, {
            cwd: trustedCwd(server),
            detached: !options.warm,
            stdio: ["ignore", log, log],
            windowsHide: true,
        });
        stopWithLauncher(child);
        await once(child, "spawn");
        child.unref();
        return child;
    } finally {
        closeSync(log);
    }
}

/** A signal without a handler skips exit hooks and would leave the server holding GPU memory. */
function stopWithLauncher(child: ChildProcess): void {
    const stop = () => child.kill();
    const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map(
        signal =>
            [
                signal,
                () => {
                    // Step aside while the client, oc warm or a benchmark handles its own shutdown.
                    if (process.listenerCount(signal) === 1) process.exit(128 + constants.signals[signal]);
                },
            ] as const,
    );
    process.once("exit", stop);
    for (const [signal, handler] of handlers) process.on(signal, handler);
    child.once("exit", () => {
        process.off("exit", stop);
        for (const [signal, handler] of handlers) process.off(signal, handler);
    });
}

/** Print new log output until llama-server is healthy; exit oc if it dies first. */
async function waitUntilHealthy(child: ChildProcess, signal: AbortSignal, timeoutMs?: number): Promise<void> {
    // Only the benchmark supplies a deadline. An ordinary oc launch can download large models.
    const deadline = timeoutMs === undefined ? Infinity : performance.now() + timeoutMs;
    const remaining = () => Math.max(0, Math.ceil(deadline - performance.now()));
    console.log(`Waiting for model... (log: ${logPath})`);
    const log = openSync(logPath, "r");
    try {
        let offset = fstatSync(log).size;
        while (!(await checkServiceHealth(Math.min(3000, remaining()), signal))) {
            signal.throwIfAborted();
            offset = printNew(log, offset);
            const exit = child.exitCode ?? child.signalCode;
            if (exit !== null) {
                throw new Error(`llama-server exited (${exit}) before it became healthy. See ${logPath}`);
            }
            if (remaining() === 0) {
                throw new Error(`Model startup timed out after ${timeoutMs} ms. See ${logPath}`);
            }
            await sleep(Math.min(100, remaining()), undefined, {signal});
        }
        printNew(log, offset);
    } finally {
        closeSync(log);
    }
}

/** Forward bytes appended since the previous health check. */
function printNew(fd: number, offset: number): number {
    const size = fstatSync(fd).size;
    if (size <= offset) {
        return offset;
    }
    const buffer = Buffer.alloc(size - offset);
    const count = readSync(fd, buffer, {position: offset});
    process.stdout.write(buffer.subarray(0, count));
    return offset + count;
}
