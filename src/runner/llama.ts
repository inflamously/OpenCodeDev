// llama-server lifecycle: start it if needed and wait until it is healthy.

import {spawn} from "node:child_process";
import {openSync} from "node:fs";
import {connect} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {envKeys, port, root} from "./consts.ts";
import {env_flag} from "./env.ts";

/** Start llama-server in the background if needed and wait until it is healthy. */
export async function ensureModel(): Promise<void> {
    if (await llamaRunning()) return;

    const log = openSync(join(root, "llama-server.log"), "a");
    const args = [
        "-hf", env_flag(envKeys.model),
        "-c", env_flag(envKeys.inputContext),
        "--port", String(port),
        "--host", "127.0.0.1",
        "--alias", "local",
        ...(process.env[envKeys.flags] ?? "")
            .split(/\s+/)
            .filter(x => x && x.length > 0),
    ];
    spawn("llama-server", args, {
        detached: true,
        stdio: ["ignore", log, log],
        windowsHide: true
    })
        .on("error", (e) => {
            console.error(`Failed to start llama-server: ${e.message}`);
            process.exit(1);
        })
        .unref();

    console.log("Waiting for model...");
    while (!(await healthy())) await sleep(2000);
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
