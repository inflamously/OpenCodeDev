// User config generation from opencode.template.jsonc.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root, settings } from "./consts.ts";
import { env_flag } from "./env.ts";

/**
 * Create the user's config from the template on first run; never overwrite it afterwards.
 * It lives in harness/settings (a folder mount), so host edits reach the sandbox live.
 */
export function ensureConfig(): void {
  const config = join(settings, "opencode.config.jsonc");
  if (existsSync(config)) return;
  writeFileSync(
    config,
    readFileSync(join(root, "opencode.template.jsonc"), "utf8").replaceAll(
      "__CUSTOM_OC_CTX__",
      env_flag("CUSTOM_OC_LLAMA_CONTEXT"),
    ),
  );
}
