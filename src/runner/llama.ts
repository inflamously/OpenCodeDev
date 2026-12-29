// llama-server lifecycle: start it if needed and wait until it is healthy.

import {type ChildProcess, spawn} from "node:child_process";
import {once} from "node:events";
import {closeSync, fstatSync, openSync, readSync} from "node:fs";
import {connect} from "node:net";
import {basename, join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {envKeys, port, root} from "./consts.ts";
import {env_flag, llamaFlags} from "./env.ts";
import {cachedModel} from "./llama-cache.ts";
import {claimStartup} from "./llama-lock.ts";

const host = "127.0.0.1";
const logPath = join(root, "llama-server.log");

/** llama-server can spend minutes loading before it starts listening. Serialize that entire window. */
export async function ensureModelService(
    vision = false, modelTimeoutMs?: number, revision?: string, whileLoading?: (signal: AbortSignal) => Promise<void>,
): Promise<"started" | "reused"> {
    if (await existingServerReady(vision)) {
        return "reused";
    }
    const lock = claimStartup();
    try {
        // Another launch may have finished between the first probe and acquiring the lock.
        if (await existingServerReady(vision)) {
            return "reused";
        }
        const child = await startLlama(vision, revision);
        lock.track(child.pid!);
        await finishStartup(child, vision, modelTimeoutMs, whileLoading);
        return "started";
    } finally {
        lock.release();
    }
}

/** A failure on either side cancels the other wait. Only the model has a startup deadline. */
async function finishStartup(
    child: ChildProcess, vision: boolean, timeoutMs?: number, whileLoading?: (signal: AbortSignal) => Promise<void>,
) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const cancel = () => process.exit(130);
    process.once("exit", abort);
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
        const ready = async () => {
            await waitUntilHealthy(child, controller.signal, timeoutMs);
            if (vision) await checkMode(vision, false);
            performance.mark("oc:model-ready");
        };
        await Promise.all([ready(), whileLoading?.(controller.signal)]);
        const exit = child.exitCode ?? child.signalCode;
        if (exit !== null) throw new Error(`llama-server exited (${exit}) during sandbox setup. See ${logPath}`);
    } finally {
        process.off("exit", abort);
        process.off("SIGINT", cancel);
        process.off("SIGTERM", cancel);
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
    if (!await checkServiceHealth()) {
        throw new Error(`Port ${port} is in use but /health is not ready. Refusing to start another model.`);
    }
    await checkMode(vision, true);
    return true;
}

/** Health alone doesn't tell us whether -hf found and loaded a vision projector. */
async function checkMode(vision: boolean, existing: boolean): Promise<void> {
    let enabled: unknown;
    try {
        const response = await fetch(`http://${host}:${port}/props`, {signal: AbortSignal.timeout(3000)});
        if (response.ok) {
            const props = await response.json() as {modalities?: {vision?: unknown}};
            enabled = props?.modalities?.vision;
        } else {
            await response.body?.cancel();
        }
    } catch {
        // Older servers can still serve text without reporting modalities.
    }
    if (typeof enabled !== "boolean") {
        if (!vision) return;
        throw new Error(`Cannot verify vision on port ${port}. Check llama-server /props for modalities.vision.`);
    }
    if (enabled === vision) return;
    if (existing) {
        const mode = enabled ? "vision" : "text-only";
        throw new Error(`llama-server on port ${port} is in ${mode} mode. Close the owning session or stop that server, then retry ${vision ? "oc --vision" : "oc"}.`);
    }
    throw new Error(`llama-server started without vision. Check for a compatible mmproj in the model repository and see ${logPath}.`);
}

/** Resolve true if llama-server's /health endpoint reports ok. */
async function checkServiceHealth(timeoutMs = 3000, signal?: AbortSignal): Promise<boolean> {
    try {
        const timeout = AbortSignal.timeout(timeoutMs);
        const response = await fetch(`http://${host}:${port}/health`, {
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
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
    if (!vision) flags.push("--no-mmproj");

    // Let llama.cpp select the matching projector and honor explicit HF file overrides.
    const hfFile = process.env.LLAMA_ARG_HF_FILE || flags.some(flag => /^(-hff|--hf-file)(=|$)/.test(flag));
    const useCache = source !== "hf" && !vision && !hfFile;
    if (revision && !useCache) throw new Error("Cannot select a cached revision with native Hugging Face resolution.");
    const cached = useCache ? cachedModel(model, flags.includes("--offline"), revision) : undefined;
    const args = [
        ...(cached ? ["-m", cached.path] : ["-hf", model]),
        "-c", env_flag(envKeys.inputContext),
        "--port", String(port),
        "--host", host,
        "--alias", "local",
        ...flags,
    ];
    return {args, cached};
}

/** Spawn llama-server detached, appending its output to the log; oc stops it on exit. */
async function startLlama(vision: boolean, revision?: string): Promise<ChildProcess> {
    const {args, cached} = llamaArgs(vision, revision);
    if (cached) {
        console.error(`Using cached GGUF: ${basename(cached.path)} (revision ${cached.revision})`);
    }
    const log = openSync(logPath, "a");
    try {
        performance.mark("oc:server-start", {detail: cached ?? null});
        const child = spawn("llama-server", args, {
            detached: true,
            stdio: ["ignore", log, log],
            windowsHide: true,
        });
        await once(child, "spawn");
        const stop = () => child.kill();
        process.once("exit", stop);
        child.once("exit", () => process.off("exit", stop));
        child.unref();
        return child;
    } finally {
        closeSync(log);
    }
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
        while (!await checkServiceHealth(Math.min(3000, remaining()), signal)) {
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
