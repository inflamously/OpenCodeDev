// Shared paths and names used across the harness.

import { basename, join } from "node:path";

export const root = join(import.meta.dirname, "..", "..");
export const settings = join(root, "harness", "settings");
export const artifacts = join(root, "harness", "artifacts");
export const port = 8080;
export const name = `opencode-${basename(process.cwd())}`;

/** llama-server as the sandbox network policy names it; always allowed. Other hosts come from settings.json. */
export const llamaHost = `localhost:${port}`;

/** Python venv inside the sandbox, outside the workspace so the host never runs its packages. */
export const sandboxVenv = "/home/agent/venv";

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
