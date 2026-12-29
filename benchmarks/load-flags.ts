// Compare llama-server loading flags with the saved text benchmark.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import {parseArgs} from "node:util";
import {envKeys, port} from "../src/runner/consts.ts";
import {env_flag, llamaFlags, loadEnv} from "../src/runner/env.ts";
import {executable, trustedCwd} from "../src/runner/executable.ts";
import {existingServerReady} from "../src/runner/llama.ts";
import {liveReport, prompt} from "./startup.ts";

function loadingFlags() {
    // Builds differ. Only pass known switches advertised by the installed binary.
    const server = executable("llama-server");
    const help = execFileSync(server, ["--help"], {
        cwd: trustedCwd(server),
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
    });
    const flags = [];
    if (/--no-warmup\b/.test(help)) flags.push("--no-warmup");
    if (/--load-mode\b/.test(help) && /\bnone:\s+no special loading mode/i.test(help)) {
        flags.push("--load-mode none");
    } else if (/--no-mmap\b/.test(help)) {
        flags.push("--no-mmap");
    }
    if (/--no-kv-offload\b/.test(help)) flags.push("--no-kv-offload");
    if (!flags.length) throw new Error("No supported loading flags found in llama-server --help.");
    return flags;
}

async function main() {
    const {values} = parseArgs({options: {help: {type: "boolean"}, memory: {type: "boolean"}}});
    if (values.help) {
        console.log("node benchmarks/load-flags.ts [--memory]  (up to five offline server starts)");
        return;
    }

    loadEnv();
    process.env[envKeys.source] = "offline";
    // Override the local preference in the trial children too, including both controls.
    process.env[envKeys.textLoadMode] = "";
    const baseline = JSON.parse(readFileSync(new URL("./baseline.json", import.meta.url), "utf8")).config;
    const config = {
        model: env_flag(envKeys.model),
        context: Number(env_flag(envKeys.inputContext)),
        vision: false,
    };
    const original = llamaFlags(false);
    const flagsHash = createHash("sha256").update(original).digest("hex");
    if (
        config.model !== baseline.model ||
        config.context !== baseline.context ||
        baseline.vision !== false ||
        flagsHash !== baseline.flagsHash ||
        prompt !== baseline.prompt ||
        !baseline.revision
    ) {
        throw new Error("Model, context, prompt, revision or offline flags do not match benchmarks/baseline.json.");
    }

    // Repeat the original flags last to expose file-cache and sandbox startup effects.
    const order = ["", ...loadingFlags(), ""];
    const results = [];
    for (const extra of order) {
        if (results.length) await sleep(1000);
        if (await existingServerReady(false)) {
            throw new Error(`Port ${port} already has a server. Load comparisons require a free port.`);
        }
        // Only this process and its children see the extra flag. Never accumulate flags.
        process.env[envKeys.flags] = extra ? original + " " + extra : original;
        const label = extra || "baseline";
        console.error(`Load comparison ${results.length + 1}/${order.length} — ${label}`);
        const report = await liveReport(config, 1, values.memory ?? false, 120, baseline.revision);
        const [first, warm] = report.results;
        if (
            first?.server !== "started" ||
            warm?.server !== "reused" ||
            report.config.revision !== baseline.revision ||
            report.config.modelFile !== baseline.modelFile
        ) {
            throw new Error(
                "Expected a new server with the baseline weights followed by reuse. Discarding comparison.",
            );
        }

        const row = {
            flags: label,
            modelReadyMs: first.modelReadyMs,
            loadToThreadpoolMs: first.load?.loadToThreadpoolMs ?? null,
            sandboxMs: first.sandboxReadyMs - first.modelReadyMs,
            gateMs: first.gateReadyMs - first.sandboxReadyMs,
            afterGateMs: first.firstTokenMs - first.gateReadyMs,
            firstTokenMs: first.firstTokenMs,
            reusedMs: warm.firstTokenMs,
            peakRamMiB: first.peakRamMiB,
            peakVramMiB: first.peakVramMiB,
        };
        console.error(`${label} — model ready ${row.modelReadyMs} ms, first token ${row.firstTokenMs} ms`);
        results.push(row);
    }
    console.log(JSON.stringify({...config, revision: baseline.revision, flagsHash, results}, null, 2));
}

main().catch(error => {
    console.error(String(error));
    process.exitCode = 1;
});
