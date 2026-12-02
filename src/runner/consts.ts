// Shared paths and names used across the harness.

import { basename, join } from "node:path";

export const root = join(import.meta.dirname, "..", "..");
export const settings = join(root, "harness", "settings");
export const artifacts = join(root, "harness", "artifacts");
export const port = 8080;
export const name = `opencode-${basename(process.cwd())}`;
