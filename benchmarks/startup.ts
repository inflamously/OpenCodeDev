// Start here. Only live runs load the process controls in host.ts.
import {createHash} from "node:crypto";
import {statSync} from "node:fs";
import {basename, join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {parseArgs} from "node:util";
import {envKeys, root} from "../src/runner/consts.ts";
import {env_flag, llamaFlags, loadEnv} from "../src/runner/env.ts";
import {serverLoads, stats} from "./measure.ts";
import type {CachedModel} from "../src/runner/llama-cache.ts";

const serverLog = join(root, "llama-server.log");
export const prompt = "Reply with only the word OK. Do not use any tools.";

interface Config {
    model: string;
    context: number;
    vision: boolean;
}

async function main() {
    const {values} = parseArgs({
        options: {
            help: {type: "boolean"},
            history: {type: "boolean"},
            vision: {type: "boolean", default: false},
            memory: {type: "boolean", default: false},
            offline: {type: "boolean", default: false},
            revision: {type: "string"},
            "model-timeout": {type: "string", default: "120"},
            runs: {type: "string", default: "1"},
        },
    });
    if (values.help) {
        console.log(
            "node benchmarks/startup.ts [--history | --runs N] [--vision] [--memory] [--offline [--revision ID]] [--model-timeout SECONDS]",
        );
        return;
    }
    if (values.revision !== undefined && (!values.revision || !values.offline || values.history || values.vision)) {
        throw new Error("--revision requires a revision ID and a live --offline text benchmark.");
    }

    const runs = Number(values.runs);
    if (!Number.isSafeInteger(runs) || runs < 1) {
        throw new Error("--runs must be a positive integer.");
    }
    const timeoutSeconds = Number(values["model-timeout"]);
    if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1) {
        throw new Error("--model-timeout must be a positive whole number of seconds.");
    }

    // Read the same repo .env as oc. Only the settings below go into the report.
    loadEnv();
    const config = {
        model: env_flag(envKeys.model),
        context: Number(env_flag(envKeys.inputContext)),
        vision: values.vision,
    };

    if (values.history) {
        console.log(JSON.stringify(await historyReport(config), null, 2));
        return;
    }

    // Use the ordinary launcher for both modes. Keep overrides local to this run.
    if (values.offline) process.env[envKeys.source] = "offline";
    const report = await liveReport(config, runs, values.memory, timeoutSeconds, values.revision);

    // Print JSON to stdout. The benchmark never opens a report file for writing.
    console.log(JSON.stringify(report, null, 2));
}

async function historyReport(config: Config) {
    const history = await serverLoads(serverLog, config.model, config.context);
    const loads = history.filter(load => load.vision === config.vision);
    const summary = {
        symlinkFailures: loads.filter(load => load.symlinkFailed).length,
        beforeLoadMs: stats(loads.map(load => load.beforeLoadMs)),
        loadToThreadpoolMs: stats(loads.map(load => load.loadToThreadpoolMs)),
        listenMs: stats(loads.map(load => load.listenMs)),
    };
    return {source: "historical server log", config, summary, loads};
}

export async function liveReport(
    config: Config,
    runs: number,
    memory: boolean,
    timeoutSeconds: number,
    revision?: string,
) {
    const {runPair} = await import("./host.ts");
    let cached: CachedModel | undefined;
    const args = [
        "-p",
        prompt,
        "--format",
        "json",
        "--thinking",
        "--title",
        "Startup benchmark",
        "--archived",
        "--model",
        "llamacpp/local",
    ];
    if (config.vision) args.unshift("--vision");

    const results = [];
    for (let run = 1; run <= runs; run++) {
        // Give the previous server time to release port 8080.
        if (run > 1) await sleep(1000);
        console.error(`Benchmark ${run}/${runs} — waiting for oc`);

        // Record the log size so only this pair's new bytes are read.
        const offset = statSync(serverLog, {throwIfNoEntry: false})?.size ?? 0;
        const {first, warm, selected} = await runPair(args, memory, timeoutSeconds, revision);

        let load;
        if (first.server === "started") {
            cached = selected;
            const loads = await serverLoads(serverLog, cached?.path ?? config.model, config.context, offset);
            load = loads.length === 1 ? loads[0] : null;
        }
        results.push({...first, load});
        if (warm) results.push({...warm, load: undefined});
    }

    const started = results.filter(result => result.server === "started");
    const reused = results.filter(result => result.server === "reused");
    const flagsHash = createHash("sha256").update(llamaFlags(config.vision)).digest("hex");
    return {
        config: {
            ...config,
            modelFile: cached && basename(cached.path),
            revision: cached?.revision,
            flagsHash,
            prompt,
            platform: process.platform,
            node: process.version,
        },
        firstTokenMs: {
            started: stats(started.map(result => result.firstTokenMs)),
            reused: stats(reused.map(result => result.firstTokenMs)),
        },
        results,
    };
}

if (import.meta.main) {
    main().catch(error => {
        console.error(String(error));
        process.exitCode = 1;
    });
}
