#!/usr/bin/env node
// Cross-platform launcher for the OpenCode sandbox harness.
// Requires Node >= 22.18 (runs .ts natively).
// Usage: oc [--vision] [sbx run args...] | oc [--vision] -p "<prompt>" [opencode run flags...] | oc gate <command> | oc tui
// Preload in another terminal: oc warm [--vision] [--idle-seconds N]

import {gate} from "./src/cli/gate/index.ts";
import {tui} from "./src/cli/tui/index.ts";
import {ensureConfig} from "./src/runner/config.ts";
import {loadEnv} from "./src/runner/env.ts";
import {warmOpenCode} from "./src/runner/gate.ts";
import {ensureModelService, warmModel} from "./src/runner/llama.ts";
import {loadSettings} from "./src/runner/settings.ts";
import {
    allowModelAccess,
    asSandboxPath,
    ensureSandbox,
    launchArgs,
    prepareSandboxWhileLoading,
    runSandbox,
} from "./src/runner/sandbox.ts";

export async function main(args: string[], modelTimeoutMs?: number, revision?: string): Promise<number> {
    if (args[0] === "gate") {
        return gate(args.slice(1));
    }
    if (args[0] === "tui") {
        return tui();
    }
    if (args[0] === "warm") {
        loadEnv();
        return warmModel(args.slice(1));
    }

    const {vision, runArgs} = launchArgs(args);
    loadEnv();

    ensureConfig(vision);
    // Validate settings before starting a model or taking the startup lock.
    const settings = loadSettings();
    const server = await ensureModelService(vision, modelTimeoutMs, revision, async (signal, modelReady) => {
        await prepareSandboxWhileLoading(settings, signal);
        if (!modelReady()) await warmOpenCode(asSandboxPath(process.cwd()), runArgs, signal);
    });
    if (server === "started") {
        // Discovery and creation already finished alongside model loading.
        allowModelAccess();
    } else {
        performance.mark("oc:model-ready");
        ensureSandbox(settings);
    }
    performance.mark("oc:sandbox-ready");
    return runSandbox(runArgs, settings);
}

if (import.meta.main) {
    try {
        process.exit(await main(process.argv.slice(2)));
    } catch (error) {
        console.error(String(error));
        process.exitCode = 1;
    }
}
