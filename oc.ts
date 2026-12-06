#!/usr/bin/env node
// Cross-platform launcher for the OpenCode sandbox harness.
// Requires Node >= 22.18 (runs .ts natively).
// Usage: oc [sbx run args...] | oc -p "<prompt>" [opencode run flags...] | oc gate <command> | oc tui

import {gate} from "./src/cli/gate/index.ts";
import {tui} from "./src/cli/tui/index.ts";
import {ensureConfig} from "./src/runner/config.ts";
import {loadEnv} from "./src/runner/env.ts";
import {ensureModelService, stopLlamaService} from "./src/runner/llama.ts";
import {ensureSandbox, promptArgs, runSandbox} from "./src/runner/sandbox.ts";


async function main() {
    const args = process.argv.slice(2);
    const runArgs = promptArgs(args) ?? args;
    if (args[0] === "gate") process.exit(gate(args.slice(1)));
    if (args[0] === "tui") process.exit(await tui());

    loadEnv();

    const llamaServiceInstance = await ensureModelService();
    // Stop the server we started on any exit path (also process.exit in error handlers).
    if (llamaServiceInstance) {
        process.on("exit", () => stopLlamaService(llamaServiceInstance.pid));
    }
    ensureConfig();
    ensureSandbox();
    const sbxInstance = runSandbox(runArgs);
    process.exit(sbxInstance.kind === 'sync' ? sbxInstance.status : 1);

}

main().catch(console.error);