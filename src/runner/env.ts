// .env loading and required env vars.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { root } from "./consts.ts";

const envFile = join(root, ".env");

/** Load the repo's .env into process.env if it exists. */
export function loadEnv(): void {
  if (existsSync(envFile)) process.loadEnvFile(envFile); // built-in .env parser (Node >= 20.12)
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
