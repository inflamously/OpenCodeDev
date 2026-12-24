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

async function main(args: string[]): Promise<number> {
    if (args[0] === "gate") {
        return gate(args.slice(1));
    }
    if (args[0] === "tui") {
        return tui();
    }

    const runArgs = promptArgs(args) ?? args;
    loadEnv();

    const server = await ensureModelService();
    // Stop the server we started on any exit path (also process.exit in error handlers).
    if (server) {
        process.on("exit", () => stopLlamaService(server.pid));
    }
    ensureConfig();
    ensureSandbox();
    return runSandbox(runArgs);
}

try {
    process.exit(await main(process.argv.slice(2)));
} catch (error) {
    console.error(String(error));
    process.exitCode = 1;
}
