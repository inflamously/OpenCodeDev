#!/usr/bin/env node
// Cross-platform launcher for the OpenCode sandbox harness.
// Requires Node >= 22.18 (runs .ts natively). Usage: oc [sbx run args...]

import { ensureConfig } from "./src/runner/config.ts";
import { loadEnv } from "./src/runner/env.ts";
import { ensureModel } from "./src/runner/model.ts";
import { ensureSandbox, runSandbox } from "./src/runner/sandbox.ts";

loadEnv();
await ensureModel();
ensureConfig();
ensureSandbox();
process.exit(runSandbox(process.argv.slice(2)));
