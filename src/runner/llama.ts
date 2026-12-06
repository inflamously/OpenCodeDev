// llama-server lifecycle: start it if needed and wait until it is healthy.

import {type ChildProcess, spawn} from "node:child_process";
import {closeSync, fstatSync, openSync, readSync, statSync} from "node:fs";
import {connect} from "node:net";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {envKeys, port, root} from "./consts.ts";
import {env_flag} from "./env.ts";

const logPath = join(root, "llama-server.log");

/** Start llama-server in the background if needed and wait until it is healthy. */
export async function ensureModel(): Promise<void> {
    if (await llamaRunning()) return;

    const logOffset = statSync(logPath, {throwIfNoEntry: false})?.size ?? 0; // only show output of this run
    const child = startLlama(llamaArgs());
    await waitHealthy(child, logOffset);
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

/** Spawn llama-server detached, appending its output to the log; it outlives oc. */
function startLlama(args: string[]): ChildProcess {
    const log = openSync(logPath, "a");
    const child = spawn("llama-server", args, {
        detached: true,
        stdio: ["ignore", log, log],
        windowsHide: true,
    })
        .on("error", (e) => {
            console.error(`Failed to start llama-server: ${e.message}`);
            process.exit(1);
        });
    child.unref();
    closeSync(log); // the child holds its own handle
    return child;
}

/** Print new log output until llama-server is healthy; exit oc if it dies first. */
async function waitHealthy(child: ChildProcess, logOffset: number): Promise<void> {
    console.log(`Waiting for model... (log: ${logPath})`);
    while (!(await healthy())) {
        logOffset = printNew(logPath, logOffset);
        const exit = child.exitCode ?? child.signalCode; // both null while running
        if (exit !== null) {
            console.error(`\nllama-server exited (${exit}) before it became healthy. See ${logPath}`);
            process.exit(1);
        }
        await sleep(1000);
    }
    printNew(logPath, logOffset);
}

/** Write what was appended to the log since `offset` to stdout; return the new offset. */
function printNew(path: string, offset: number): number {
    const fd = openSync(path, "r");
    try {
        const size = fstatSync(fd).size;
        if (size <= offset) return offset;
        const buf = Buffer.alloc(size - offset);
        const n = readSync(fd, buf, 0, buf.length, offset);
        process.stdout.write(buf.subarray(0, n));
        return offset + n;
    } finally {
        closeSync(fd);
    }
}

/** Resolve true if something accepts TCP connections on the llama port. */
function llamaRunning(): Promise<boolean> {
    return new Promise((resolve) => {
        const s = connect({port, host: "127.0.0.1"});
        s.once("connect", () => {
            s.destroy()
            resolve(true)
        });
        s.once("error", () => resolve(false));
    });
}

/** Resolve true if llama-server's /health endpoint reports ok. */
async function healthy(): Promise<boolean> {
    try {
        return (await fetch(`http://127.0.0.1:${port}/health`)).ok;
    } catch {
        return false;
    }
}
