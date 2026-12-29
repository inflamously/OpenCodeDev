// .env loading and required env vars.

import {existsSync} from "node:fs";
import {join} from "node:path";
import {envKeys, root} from "./consts.ts";

const envFile = join(root, ".env");

/** Load the repo's .env into process.env if it exists. */
export function loadEnv(): void {
    if (existsSync(envFile)) process.loadEnvFile(envFile); // built-in .env parser (Node >= 20.12)
}

/** The launcher and the benchmark fingerprint use the same effective flags. */
export function llamaFlags(vision: boolean): string {
    let flags = process.env[envKeys.flags] ?? "";
    if (process.env[envKeys.source] === "offline" && !flags.split(/\s+/).includes("--offline")) {
        flags = (flags + " --offline").trim();
    }
    // Keep the projector's loading behavior and explicit llama-server options intact.
    const mode = process.env[envKeys.textLoadMode]?.trim();
    const explicitMode = /(?:^|\s)(?:-lm|--load-mode|--mmap|--no-mmap)(?:\s|=|$)/.test(flags);
    if (!vision && mode && !explicitMode) {
        if (/\s|^-/.test(mode)) throw new Error(`${envKeys.textLoadMode} must be a single load mode.`);
        flags = (flags + " --load-mode " + mode).trim();
    }
    return flags;
}

/** Return a required env var or exit with an error. */
export function env_flag(key: string): string {
    const v = process.env[key];
    if (!v) {
        console.error(`Missing ${key} (set it in ${envFile})`);
        process.exit(1);
    }
    return v;
}
