import {createReadStream} from "node:fs";
import {createInterface} from "node:readline";
import type {CachedModel} from "../src/runner/llama-cache.ts";
import {stripVTControlCharacters} from "node:util";

export function stats(values: (number | null)[]) {
    const sorted = values.filter(value => value !== null).sort((a, b) => a - b);
    const count = sorted.length;
    if (count === 0) return null;

    const middle = Math.floor(count / 2);
    let median = sorted[middle]!;
    if (count % 2 === 0) {
        median = (sorted[middle - 1]! + median) / 2;
    }
    const p95 = sorted[Math.ceil(count * 0.95) - 1]!;
    return {count, median: Math.round(median), p95};
}

// The launcher timestamps and OpenCode part starts use Unix milliseconds.
export interface Milestones {
    serverStart: number | null;
    selected?: CachedModel | null;
    modelReady: number;
    warmupStart: number | null;
    warmupEnd: number | null;
    warmupResult: "active" | "empty" | null;
    sandboxReady: number;
    gateChecksMs: number[];
    gateReady: number;
}

export function trialTimings(marks: Milestones, response: ResponseTimes, start: number, end: number) {
    const gateReadyMs = Math.round(marks.gateReady - start);
    return {
        server: marks.serverStart === null ? "reused" : "started",
        serverStartMs: marks.serverStart === null ? null : Math.round(marks.serverStart - start),
        modelReadyMs: Math.round(marks.modelReady - start),
        openCodeWarmup:
            marks.warmupStart === null || marks.warmupEnd === null
                ? null
                : {
                      startMs: Math.round(marks.warmupStart - start),
                      endMs: Math.round(marks.warmupEnd - start),
                      result: marks.warmupResult,
                  },
        sandboxReadyMs: Math.round(marks.sandboxReady - start),
        gateChecksMs: marks.gateChecksMs,
        gateReadyMs,
        ...response.elapsed(start, gateReadyMs, end),
        clientExitMs: end - start,
    };
}

// OpenCode emits completed parts. Their start timestamps tell us when content
// arrived. Keep only the timestamps, never the answer or reasoning text.
export class ResponseTimes {
    private reasoningStart?: number;
    private textStart?: number;
    private failed = false;

    observe(raw: string) {
        const line = stripVTControlCharacters(raw).trim();
        if (!line.startsWith("{")) return;
        let event;
        try {
            event = JSON.parse(line);
        } catch {
            return; // unrelated launcher output
        }

        if (event.type === "error" || event.type === "tool_use") {
            this.failed = true;
            return;
        }
        if (event.type !== "text" && event.type !== "reasoning") return;

        const part = event.part;
        if (typeof part?.text !== "string" || !part.text.length) return;
        if (!Number.isSafeInteger(part.time?.start)) {
            this.failed = true;
            return;
        }
        if (event.type === "reasoning") this.reasoningStart ??= part.time.start;
        if (event.type === "text") this.textStart ??= part.time.start;
    }

    elapsed(start: number, gateMs: number, end: number) {
        if (this.failed || this.textStart === undefined) {
            throw new Error("Missing timed OpenCode answer, tool use or error. Discarding trial.");
        }
        const firstToken = Math.min(this.reasoningStart ?? this.textStart, this.textStart);
        const firstTokenMs = firstToken - start;
        if (firstTokenMs < gateMs || this.textStart > end) {
            throw new Error("Invalid part timestamps. Check host and sandbox clock synchronization.");
        }
        return {firstTokenMs, firstTextMs: this.textStart - start};
    }
}

// llama-server records elapsed minutes.seconds.milliseconds.microseconds.
function logEntry(line: string) {
    const match = /^(\d+)\.(\d{2})\.(\d{3})\.(\d{3})\s+\w\s+(.+)$/.exec(line);
    if (!match) return;
    const [, minutes, seconds, millis, micros, message] = match;
    const time = Number(minutes) * 60000 + Number(seconds) * 1000 + Number(millis) + Number(micros) / 1000;
    return {time, message: message!};
}

interface ServerLaunch {
    loadStart?: number;
    threadpoolReady?: number;
    slotsReady?: number;
    vision: boolean;
    symlinkFailed: boolean;
}

function loadTimings(launch: ServerLaunch, listen: number) {
    const {loadStart, threadpoolReady, slotsReady} = launch;
    if (loadStart === undefined || slotsReady === undefined) return;
    if (loadStart > slotsReady || slotsReady > listen) return;

    // Some server builds omit the thread-pool marker. Leave both intervals unknown.
    let loadToThreadpoolMs = null;
    let threadpoolToSlotsMs = null;
    if (threadpoolReady !== undefined && threadpoolReady >= loadStart && threadpoolReady <= slotsReady) {
        loadToThreadpoolMs = Math.round(threadpoolReady - loadStart);
        threadpoolToSlotsMs = Math.round(slotsReady - threadpoolReady);
    }
    return {
        vision: launch.vision,
        symlinkFailed: launch.symlinkFailed,
        beforeLoadMs: Math.round(loadStart),
        loadToThreadpoolMs,
        threadpoolToSlotsMs,
        slotsToListenMs: Math.round(listen - slotsReady),
        listenMs: Math.round(listen),
    };
}

export async function serverLoads(path: string, model: string, context: number, start = 0) {
    const loads = [];
    let launch: ServerLaunch | undefined;

    // Read llama-server.log one line at a time, starting at the requested byte.
    const input = createReadStream(path, {start});
    for await (const raw of createInterface({input, crlfDelay: Infinity})) {
        const line = stripVTControlCharacters(raw);
        if (line.includes("llama_server: initializing")) {
            // Drop any unfinished launch, even if the new timestamp is malformed.
            launch = logEntry(line) ? {vision: false, symlinkFailed: false} : undefined;
            continue;
        }
        if (!launch) continue;
        const entry = logEntry(line);
        if (!entry) continue;
        const {message, time} = entry;

        if (message.includes("finalize_file: failed to create symlink")) {
            launch.symlinkFailed = true;
        }
        if (message.includes("load_model: loading model")) {
            // Skip other models and overlapping launches that share the same log.
            if (launch.loadStart !== undefined || !message.includes(`loading model '${model}'`)) {
                launch = undefined;
                continue;
            }
            launch.loadStart = time;
        }
        if (launch.loadStart === undefined) continue;

        if (message.includes("llama threadpool init")) launch.threadpoolReady = time;
        if (message.includes("loaded multimodal model")) launch.vision = true;
        if (message.includes("load_model: initializing")) {
            const slotContext = /n_ctx_slot = (\d+)/.exec(message);
            if (Number(slotContext?.[1]) === context) launch.slotsReady = time;
        }
        if (message.includes("server_on_li: listening on")) {
            const timings = loadTimings(launch, time);
            if (timings) loads.push(timings);
            launch = undefined;
        }
    }
    return loads;
}
