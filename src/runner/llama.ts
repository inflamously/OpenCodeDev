// llama-server lifecycle: start it if needed and wait until it is healthy.

import {type ChildProcess, spawn} from "node:child_process";
import {closeSync, fstatSync, openSync, readSync, statSync} from "node:fs";
import {connect} from "node:net";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {envKeys, port, root} from "./consts.ts";
import {env_flag} from "./env.ts";
import type {OcProcessInstance} from "./model.ts";

const logPath = join(root, "llama-server.log");

/**
 * Start llama-server in the background if needed and wait until it is healthy.
 * Returns the started process, or null if one was already listening (not ours to stop).
 */
export async function ensureModelService(): Promise<OcProcessInstance | null> {
    if (await llamaRunning()) return null;
    const processInfo = startLlama();
    if (processInfo.kind === 'async') {
        await waitServiceHealthy(processInfo.process);
    }
    return processInfo
}

/** Build the llama-server command line from .env. */
function llamaArgs(): string[] {
    return [
        "-hf", env_flag(envKeys.model),
        "-c", env_flag(envKeys.inputContext),
        "--port", String(port),
        "--host", "127.0.0.1",
        "--alias", "local",
        ...(process.env[envKeys.flags] ?? "")
            .split(/\s+/)
            .filter(x => x.length > 0),
    ];
}

/** Spawn llama-server detached, appending its output to the log; oc stops it on exit. */
function startLlama(): OcProcessInstance {
    const log = openSync(logPath, "a");
    try {
        const child = spawn(
            "llama-server", llamaArgs(), {
                detached: true,
                stdio: ["ignore", log, log],
                windowsHide: true,
            })
            .on("error", (e) => {
                console.error(`Failed to start llama-server: ${e.message}`);
                process.exit(1);
            });
        child.unref();
        return {
            kind: 'async',
            process: child,
            pid: child.pid!,
        };
    } finally {
        closeSync(log); // the child holds its own handle
    }
}

/** Print new log output until llama-server is healthy; exit oc if it dies first. */
async function waitServiceHealthy(child: ChildProcess): Promise<void> {
    console.log(`Waiting for model... (log: ${logPath})`);
    let logOffset = statSync(logPath, {throwIfNoEntry: false})?.size ?? 0; // only show output of this run
    const logFd = openSync(logPath, "r");
    try {
        while (!(await checkServiceHealth())) {
            logOffset = printNew(logFd, logOffset);
            const exit = child.exitCode ?? child.signalCode; // both null while running
            if (exit !== null) {
                console.error(`\nllama-server exited (${exit}) before it became healthy. See ${logPath}`);
                process.exit(1);
            }
            await sleep(1000);
        }
        printNew(logFd, logOffset);
    } finally {
        closeSync(logFd)
    }
}

/** Write what was appended to the log since `offset` to stdout; return the new offset. */
function printNew(fd: number, logOffset: number): number {
    const logEndOffset = fstatSync(fd).size;
    if (logEndOffset <= logOffset) return logOffset; // Avoids negative reads
    let buf = Buffer.alloc(logEndOffset - logOffset);
    const bufRead = readSync(fd, buf, 0, buf.length, logOffset); // Read into buffer from logOffset
    buf = buf.subarray(0, bufRead) //
    process.stdout.write(buf);
    return logOffset + bufRead;
}

/** Resolve true if something accepts TCP connections on the llama port. */
function llamaRunning(): Promise<boolean> {
    return new Promise((resolve) => {
        const s = connect({port, host: "127.0.0.1"});
        s.once("connect", () => {
            s.destroy();
            resolve(true);
        });
        s.once("error", () => resolve(false));
    });
}

/** Resolve true if llama-server's /health endpoint reports ok. */
async function checkServiceHealth(): Promise<boolean> {
    try {
        return (await fetch(`http://127.0.0.1:${port}/health`)).ok;
    } catch {
        return false;
    }
}

/** Kill a llama-server started by this run; ignore it if it already exited. */
export function stopLlamaService(pid: number): void {
    try {
        process.kill(pid);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
}
