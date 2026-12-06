#!/usr/bin/env node
// Cross-platform launcher for the OpenCode sandbox harness.
// Requires Node >= 22.18 (runs .ts natively). Usage: oc [sbx run args...] | oc gate <command> | oc tui

import { gate } from "./src/cli/gate/index.ts";
import { tui } from "./src/cli/tui/index.ts";
import { ensureConfig } from "./src/runner/config.ts";
import { loadEnv } from "./src/runner/env.ts";
import { ensureModel } from "./src/runner/llama.ts";
import { ensureSandbox, runSandbox } from "./src/runner/sandbox.ts";

const args = process.argv.slice(2);
if (args[0] === "gate") process.exit(gate(args.slice(1)));
if (args[0] === "tui") process.exit(await tui());

loadEnv();
await ensureModel();
ensureConfig();
ensureSandbox();
process.exit(runSandbox(args));
