// The server reads this file on the host. OpenCode reads the same file through
// the read-only settings mount. Never put its contents in argv, logs or metrics.
import {randomBytes} from "node:crypto";
import {lstatSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {port, settings} from "./consts.ts";

export const keyFile = join(settings, "llama-api-key");

function readKey(): string {
    const stat = lstatSync(keyFile, {throwIfNoEntry: false});
    if (
        !stat?.isFile() ||
        stat.nlink !== 1 ||
        stat.size !== 64 ||
        (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
    ) {
        throw new Error(
            `Missing or unsafe private llama key file: ${keyFile}. Check the file and restart the owning server.`,
        );
    }
    const key = readFileSync(keyFile, "utf8");
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error(`Invalid llama key file: ${keyFile}`);
    return key;
}

/** Called only under the startup lock. Never overwrite an existing key. */
export function ensureKeyFile() {
    if (!lstatSync(keyFile, {throwIfNoEntry: false})) {
        writeFileSync(keyFile, randomBytes(32).toString("hex"), {flag: "wx", mode: 0o600});
    }
    readKey();
    return keyFile;
}

/** Health is public. Require a protected endpoint before reusing a listener or sending prompts. */
export async function serverProps() {
    const url = `http://127.0.0.1:${port}/props`;
    const signal = AbortSignal.timeout(3000);
    const probe = await fetch(url, {signal, redirect: "error"});
    await probe.body?.cancel();
    if (probe.status !== 401) {
        throw new Error(
            `Cannot confirm API key protection on port ${port}. Stop the owning server and restart it with oc.`,
        );
    }
    const response = await fetch(url, {
        signal,
        redirect: "error",
        headers: {Authorization: `Bearer ${readKey()}`},
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(
            `Authenticated llama-server /props failed on port ${port} (HTTP ${response.status}). Check the owning server.`,
        );
    }
    try {
        return (await response.json()) as {modalities?: {vision?: unknown}};
    } catch {
        throw new Error("Invalid llama-server /props response.");
    }
}
