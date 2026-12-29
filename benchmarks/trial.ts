import {main as runOpenCode} from "../oc.ts";

// host.ts starts this child with a private Node message channel.
if (!process.send) throw new Error("Run benchmarks/startup.ts instead.");

// Listen before startup. The parent can disappear while /health is still
// pending. Exiting here runs oc's cleanup for the server this trial started.
const cancel = () => process.exit(130);
process.once("disconnect", cancel);
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);

function timestamp(name: string) {
    const [mark] = performance.getEntriesByName(name, "mark");
    if (!mark) return null;
    return performance.timeOrigin + mark.startTime;
}

function currentStage() {
    if (timestamp("oc:gate-ready")) return "Waiting for the OpenCode answer";
    if (timestamp("oc:sandbox-ready")) return "Checking Gate";
    if (timestamp("oc:opencode-warmup-start") && !timestamp("oc:opencode-warmup-end")) {
        return timestamp("oc:model-ready") ? "Warming OpenCode" : "Loading the model and warming OpenCode";
    }
    if (timestamp("oc:model-ready")) return "Preparing the sandbox";
    return "Waiting for llama-server /health";
}

// This is the real oc launcher. Only its new-server health wait has a deadline.
const [timeoutSeconds, revision, ...ocArgs] = process.argv.slice(2);
const modelTimeoutMs = Number(timeoutSeconds) * 1000;
const progress = setInterval(() => {
    console.error(`${Math.floor(performance.now() / 1000)}s — ${currentStage()}`);
}, 10000);
try {
    const status = await runOpenCode(ocArgs, modelTimeoutMs, revision || undefined);
    if (status !== 0 || !process.connected) process.exit(status);
} catch (error) {
    console.error(String(error));
    process.exit(1);
} finally {
    clearInterval(progress);
}

// A normal release arrives after the warm client finishes.
process.once("message", () => process.exit(0));
const [serverStart] = performance.getEntriesByName("oc:server-start", "mark");
const [warmupEnd] = performance.getEntriesByName("oc:opencode-warmup-end", "mark");
process.send({
    serverStart: timestamp("oc:server-start"),
    selected: serverStart instanceof PerformanceMark ? serverStart.detail : undefined,
    modelReady: timestamp("oc:model-ready"),
    warmupStart: timestamp("oc:opencode-warmup-start"),
    warmupEnd: timestamp("oc:opencode-warmup-end"),
    warmupResult: warmupEnd instanceof PerformanceMark ? warmupEnd.detail : null,
    sandboxReady: timestamp("oc:sandbox-ready"),
    gateChecksMs: performance.getEntriesByName("oc:gate-check", "measure").map(entry => Math.round(entry.duration)),
    gateReady: timestamp("oc:gate-ready"),
});
