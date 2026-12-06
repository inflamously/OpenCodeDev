// Shared paths and names used across the harness.

import { basename, join } from "node:path";

export const root = join(import.meta.dirname, "..", "..");
export const settings = join(root, "harness", "settings");
export const artifacts = join(root, "harness", "artifacts");
export const port = 8080;
export const name = `opencode-${basename(process.cwd())}`;

/** Names of the .env keys (values are read after loadEnv(), not at import time). */
export const envKeys = {
  model: "CUSTOM_OC_LLAMA_MODEL",
  inputContext: "CUSTOM_OC_LLAMA_INPUT_CONTEXT",
  outputContext: "CUSTOM_OC_LLAMA_OUTPUT_CONTEXT",
  flags: "CUSTOM_OC_LLAMA_FLAGS",
} as const;

/** Placeholders in opencode.template.jsonc, replaced by ensureConfig(). */
export const templateKeys = {
  inputContext: "__CUSTOM_OC_INPUT_CTX__",
  outputContext: "__CUSTOM_OC_OUTPUT_CTX__",
} as const;
