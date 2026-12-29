// Live benchmark processes. trial.ts runs oc. Optional nvidia-smi reads GPU usage.
import {fork, spawn} from "node:child_process";
import {once} from "node:events";
import {freemem, totalmem} from "node:os";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {findExecutable, trustedCwd} from "../src/runner/executable.ts";
import {ResponseTimes, trialTimings, type Milestones} from "./measure.ts";

export async function runPair(args: string[], memory: boolean, timeoutSeconds: number, revision?: string) {
    const trialArgs = [String(timeoutSeconds), revision ?? "", ...args];
    const first = await launch(trialArgs, memory);
    let warm;

    try {
        // An existing server already gives us a warm measurement.
        if (first.startedServer) {
            console.error("Running the warm measurement on the same llama-server.");
            warm = await launch(trialArgs, memory);
            await warm.release();
            if (warm.startedServer) {
                throw new Error("Server restarted during the warm trial.");
            }
        }
    } finally {
        // Also release our server if the second launch fails.
        await first.release();
    }

    // Both output pipes have drained. The last text event can now be counted.
    return {first: first.result(), warm: warm?.result(), selected: first.selected};
}

async function launch(trialArgs: string[], memory: boolean) {
    const response = new ResponseTimes();
    const start = Date.now();

    // Start a fresh Node process for this invocation. Read OpenCode JSON from
    // stdout and leave errors visible in the terminal. No shell is involved.
    const child = fork(join(import.meta.dirname, "trial.ts"), trialArgs, {
        stdio: ["ignore", "pipe", "inherit", "ipc"],
    });
    const output = createInterface({input: child.stdout!, crlfDelay: Infinity});
    output.on("line", line => {
        if (line.startsWith("Waiting for model...")) {
            console.error(`Benchmark started llama-server on port 8080. Startup limit: ${trialArgs[0]}s.`);
        } else if (line.includes("load_model: loading model")) {
            console.error("llama-server is attempting to open the model.");
        } else if (line.includes("failed to load model ''")) {
            console.error("llama-server received an empty model path.");
        }
        response.observe(line);
    });

    const closed = once(child, "close");
    let marks: Milestones;
    const memoryMonitor = memory ? startMemoryMonitor() : undefined;
    let end: number;
    try {
        // A successful client sends its milestones and waits for release.
        // A failed client exits without sending any milestones.
        const [message] = await Promise.race([once(child, "message"), closed]);
        if (!message || typeof message !== "object") {
            throw new Error(`oc failed (${message ?? "interrupted"}).`);
        }
        marks = message;
        end = Date.now();
    } finally {
        memoryMonitor?.stop();
    }
    const peaks = memoryMonitor?.peaks();

    async function release() {
        // Ask this child to exit normally so the launcher's cleanup runs.
        if (child.connected) child.send("release");
        await closed;
    }

    function result() {
        return {...trialTimings(marks, response, start, end), ...peaks};
    }

    return {startedServer: marks.serverStart !== null, selected: marks.selected ?? undefined, release, result};
}

function usedRamMiB() {
    return Math.round((totalmem() - freemem()) / 1048576);
}

function startMemoryMonitor() {
    // All readings include other applications on the host.
    const intervalMs = 250;
    let peakRamMiB = usedRamMiB();
    const timer = setInterval(() => {
        peakRamMiB = Math.max(peakRamMiB, usedRamMiB());
    }, intervalMs);

    // Query only device numbers and memory usage. Missing NVIDIA tools are OK.
    const monitor = findExecutable("nvidia-smi");
    const gpu = monitor
        ? spawn(
              monitor,
              ["--query-gpu=index,memory.used", "--format=csv,noheader,nounits", "-lms", String(intervalMs)],
              {cwd: trustedCwd(monitor), windowsHide: true, stdio: ["ignore", "pipe", "ignore"]},
          )
        : undefined;

    const peakByDevice: Record<string, number> = {};
    gpu?.on("error", () => {}); // no readings gives a null VRAM result
    const readings = gpu && createInterface({input: gpu.stdout});
    readings?.on("line", line => {
        const match = /^(\d+),\s*(\d+)$/.exec(line);
        if (!match) return;
        const device = match[1]!;
        const usedMiB = Number(match[2]);
        peakByDevice[device] = Math.max(peakByDevice[device] ?? 0, usedMiB);
    });

    function stop() {
        clearInterval(timer);
        readings?.close();
        // Stop only this monitor's nvidia-smi child.
        if (gpu?.pid && gpu.exitCode === null) gpu.kill();
    }

    function peaks() {
        const peakVramMiB = Object.keys(peakByDevice).length ? peakByDevice : null;
        return {peakRamMiB, peakVramMiB};
    }

    return {stop, peaks};
}
