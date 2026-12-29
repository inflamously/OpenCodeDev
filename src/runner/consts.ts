// Shared paths and names used across the harness.

import {createHash} from "node:crypto";
import {realpathSync} from "node:fs";
import {basename, join} from "node:path";

export const root = join(import.meta.dirname, "..", "..");
export const settings = join(root, "harness", "settings");
export const artifacts = join(root, "harness", "artifacts");
export const port = 8080;

const invalidNameChars = /[^a-z0-9]+/g;
const edgeHyphens = /^-+|-+$/g;

/** Use the physical project path so aliases share a sandbox and equal folder names stay distinct. */
export function sandboxName(dir: string): string {
    const path = realpathSync.native(dir);
    const suffix = createHash("sha256").update(path).digest("hex").slice(0, 16);
    // sbx permits 63 characters. Reserve space for "oc-", the separator and the suffix.
    const label = basename(path).toLowerCase().replace(invalidNameChars, "-").slice(0, 43).replace(edgeHyphens, "");
    return `oc-${label || "project"}-${suffix}`;
}

export const name = sandboxName(process.cwd());

/** The only host oc requests automatically for a sandbox. */
export const llamaHost = `localhost:${port}`;

/** Python venv inside the sandbox, outside the workspace so the host never runs its packages. */
export const sandboxVenv = "/home/agent/venv";

/** Names of the .env keys (values are read after loadEnv(), not at import time). */
export const envKeys = {
    model: "CUSTOM_OC_LLAMA_MODEL",
    source: "CUSTOM_OC_LLAMA_SOURCE",
    textLoadMode: "CUSTOM_OC_LLAMA_TEXT_LOAD_MODE",
    inputContext: "CUSTOM_OC_LLAMA_INPUT_CONTEXT",
    outputContext: "CUSTOM_OC_LLAMA_OUTPUT_CONTEXT",
    flags: "CUSTOM_OC_LLAMA_FLAGS",
} as const;

/** Placeholders in opencode.template.jsonc, replaced by ensureConfig(). */
export const templateKeys = {
    inputContext: "__CUSTOM_OC_INPUT_CTX__",
    outputContext: "__CUSTOM_OC_OUTPUT_CTX__",
} as const;
