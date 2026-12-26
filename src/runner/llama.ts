// llama-server lifecycle: start it if needed and wait until it is healthy.

import {type ChildProcess, spawn} from "node:child_process";
import {once} from "node:events";
import {closeSync, fstatSync, openSync, readSync} from "node:fs";
import {connect} from "node:net";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {envKeys, port, root, visionAlias} from "./consts.ts";
import {env_flag} from "./env.ts";
import {claimStartup} from "./llama-lock.ts";

const host = "127.0.0.1";
const logPath = join(root, "llama-server.log");

/** llama-server can spend minutes loading before it starts listening. Serialize that entire window. */
export async function ensureModelService(vision = false): Promise<void> {
    if (await existingServerReady(vision)) {
        return;
    }
    const lock = claimStartup();
    try {
        // Another launch may have finished between the first probe and acquiring the lock.
        if (await existingServerReady(vision)) {
            return;
        }
        const child = await startLlama(vision);
        lock.track(child.pid!);
        await waitUntilHealthy(child);
        if (vision) await checkMode(vision, false);
    } finally {
        lock.release();
    }
}

/** Only a refused connection means the port is free. */
async function existingServerReady(vision: boolean): Promise<boolean> {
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
async function checkServiceHealth(): Promise<boolean> {
    try {
        const response = await fetch(`http://${host}:${port}/health`, {signal: AbortSignal.timeout(3000)});
        await response.body?.cancel();
        return response.ok;
    } catch {
        return false;
    }
}

/** Build the llama-server command line from .env. */
function llamaArgs(vision: boolean): string[] {
    const flags = (process.env[envKeys.flags]?.match(/\S+/g) ?? []).filter(flag => flag !== "--no-mmproj");
    // Let -hf discover the matching projector only for an explicit vision launch.
    if (!vision) flags.push("--no-mmproj");
    return [
        "-hf", env_flag(envKeys.model),
        "-c", env_flag(envKeys.inputContext),
        "--port", String(port),
        "--host", host,
        "--alias", vision ? visionAlias : "local",
        ...flags,
    ];
}

/** Spawn llama-server detached, appending its output to the log; oc stops it on exit. */
async function startLlama(vision: boolean): Promise<ChildProcess> {
    const args = llamaArgs(vision);
    const log = openSync(logPath, "a");
    try {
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
async function waitUntilHealthy(child: ChildProcess): Promise<void> {
    console.log(`Waiting for model... (log: ${logPath})`);
    const log = openSync(logPath, "r");
    // A detached server does not receive the terminal's Ctrl-C during startup.
    const cancel = () => process.exit(130);
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
        let offset = fstatSync(log).size;
        while (!await checkServiceHealth()) {
            offset = printNew(log, offset);
            const exit = child.exitCode ?? child.signalCode;
            if (exit !== null) {
                throw new Error(`llama-server exited (${exit}) before it became healthy. See ${logPath}`);
            }
            await sleep(1000);
        }
        printNew(log, offset);
    } finally {
        process.off("SIGINT", cancel);
        process.off("SIGTERM", cancel);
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
