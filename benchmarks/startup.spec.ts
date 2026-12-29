import {fakeBin} from "../src/runner/test-bin.ts";
import {strict as assert} from "node:assert";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it, type TestContext} from "node:test";
import {ResponseTimes, serverLoads, stats} from "./measure.ts";

function workspace(t: TestContext) {
    // The test owns this temporary folder. Remove only that folder after the test.
    const dir = mkdtempSync(join(tmpdir(), "oc-benchmark-"));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    return dir;
}

const log = `0.00.002.000 I srv  llama_server: initializing ...
0.00.450.010 I srv    load_model: loading model 'fake'
0.09.112.010 I cmn          init: llama threadpool init, n_threads = 16
0.09.580.000 I srv    load_model: loaded multimodal model, 'local'
0.09.600.000 I srv    load_model: initializing, n_slots = 1, n_ctx_slot = 65536, kv_unified = 'false'
0.09.604.000 I srv  server_run_i: model loaded
0.09.604.005 I srv  server_on_li: listening on http://127.0.0.1:8080
`;

it("keeps complete matching loads only, handles minute rollover and ignores previous bytes", async t => {
    const file = join(workspace(t), "llama-server.log");
    const partial = log.slice(0, log.indexOf("0.09.604"));
    const slow = log
        .replace("0.09.604.005", "1.01.000.000")
        .replace("0.00.450", "0.00.449.000 W finalize_file: failed to create symlink\n0.00.450");
    writeFileSync(
        file,
        log +
            partial +
            log.replace("'fake'", "'other'") +
            log.replace("65536", "8192") +
            slow.replaceAll("\n", "\r\n") +
            partial,
    );
    assert.deepEqual(await serverLoads(file, "fake", 65536, Buffer.byteLength(log)), [
        {
            vision: true,
            symlinkFailed: true,
            beforeLoadMs: 450,
            loadToThreadpoolMs: 8662,
            threadpoolToSlotsMs: 488,
            slotsToListenMs: 51400,
            listenMs: 61000,
        },
    ]);
    assert.deepEqual(stats([900, 100, 200, 300]), {count: 4, median: 250, p95: 900});
    assert.equal(stats([]), null);
});

it("uses the first nonempty part start, rejecting clock skew, errors and tools", () => {
    const times = new ResponseTimes();
    const part = (type: string, start: number, text = "OK") =>
        JSON.stringify({type, timestamp: 900, part: {text, time: {start, end: 900}}});
    for (const line of [
        "Waiting for model...",
        "{malformed",
        part("step_start", 10),
        part("text", 20, ""),
        part("reasoning", 300),
        part("text", 500),
        part("text", 600),
    ]) {
        times.observe(line);
    }
    assert.deepEqual(times.elapsed(100, 100, 950), {firstTokenMs: 200, firstTextMs: 400});
    assert.throws(() => times.elapsed(100, 250, 950), /clock/);
    for (const type of ["tool_use", "error"]) {
        const failed = new ResponseTimes();
        failed.observe(part(type, 400));
        failed.observe(part("text", 500));
        assert.throws(() => failed.elapsed(100, 100, 950), /Discarding/);
    }
});

// Isolate the real launcher, lock, IPC and cleanup. No host model, sandbox or Gate history.
const stub = `
import cp from "node:child_process";
import {EventEmitter} from "node:events";
import {appendFileSync, existsSync, rmSync, writeFileSync} from "node:fs";
import {basename, dirname} from "node:path";
import {syncBuiltinESMExports} from "node:module";
import net from "node:net";
import {Readable} from "node:stream";

net.connect = () => {
    const socket = new EventEmitter();
    socket.destroy = () => {};
    queueMicrotask(() => existsSync("resident") ? socket.emit("connect") :
        socket.emit("error", {code: "ECONNREFUSED"}));
    return socket;
};
globalThis.fetch = async (url, options) => {
    if (url.endsWith("/props") && !options.headers) return {status: 401};
    // Hold model readiness until the first plugin request. This proves overlap without timing races.
    if (existsSync("hold-model") && !existsSync("probes")) return {ok: false};
    if (existsSync("disconnect-loading")) {
        // Close the benchmark IPC channel while the launcher is polling /health.
        if (process.connected) {
            process.disconnect();
            setTimeout(() => process.exit(99), 2000); // bound a broken cleanup path
        }
        return {ok: false};
    }
    return {ok: !existsSync("unhealthy"), json: async () => ({modalities: {vision: false}})};
};
cp.spawnSync = (command, args) => {
    if (args[0] === "create") writeFileSync("created", "");
    if (args[0] === "policy") writeFileSync("granted", "");
    return {status: 0, stdout: ""};
};
cp.execFileSync = (command, args, options) => {
    if (options.cwd !== dirname(command)) throw new Error("Host program started in the project");
    if (basename(command, ".exe") !== "llama-server" || args.join() !== "--help") throw new Error("Unexpected host command");
    return existsSync("legacy") ? "--no-mmap" :
        "--no-warmup --load-mode MODE\\n- none: no special loading mode\\n--no-kv-offload";
};
cp.execFile = (command, args, opts, callback) => {
    // Let an immediately healthy model finish before sandbox discovery returns.
    if (args[0] === "ls") return setImmediate(() => callback(null, {stdout: ""}));
    if (args[0] === "create") {
        writeFileSync("created", "");
        return callback(null, {stdout: ""});
    }
    if (args[0] !== "exec" || !existsSync("created")) throw new Error("Unexpected sandbox call");
    const early = !existsSync("granted");
    appendFileSync("probes", JSON.stringify({early, args}) + "\\n");
    if (early && existsSync("hang")) {
        opts.signal.addEventListener("abort", () => {
            writeFileSync("cancelled", "");
            callback(new Error("Cancelled"));
        });
        return;
    }
    const failed = existsSync("fail") || (existsSync("fail-warm") && existsSync("clients")) ||
        (!early && existsSync("fail-final"));
    const plugin = {id: "gate", source: {type: "local", path: "/home/agent/custom-oc/plugins/gate"},
        features: {server: true}, state: {status: failed ? "disabled" : "active"}};
    const data = early && existsSync("empty") ? [] : [plugin];
    callback(null, {stdout: JSON.stringify({location: {directory: args[3]}, data})});
};
cp.spawn = (cmd, args, options) => {
    if (basename(cmd, ".exe") !== "sbx") {
        if (options.cwd !== dirname(cmd)) throw new Error("Host program started in the project");
    }
    const child = new EventEmitter();
    child.pid = process.pid;
    if (basename(cmd, ".exe") === "nvidia-smi") {
        child.exitCode = null;
        child.stdout = Readable.from(["0, 1234\\n"]);
        child.kill = () => {};
        return child;
    }
    if (basename(cmd, ".exe") === "llama-server") {
        writeFileSync("resident", "owned");
        writeFileSync("server-args", JSON.stringify(args));
        appendFileSync("launches", JSON.stringify(args) + "\\n");
        child.exitCode = null;
        child.signalCode = null;
        const startup = ${JSON.stringify(log.replace("loaded multimodal model", "text only"))};
        appendFileSync("llama-server.log", startup.replace("'fake'", "'" + args[1] + "'"));
        child.unref = () => {};
        child.kill = () => rmSync("resident");
        queueMicrotask(() => child.emit("spawn"));
    } else {
        appendFileSync("clients", JSON.stringify(args) + "\\n");
        setTimeout(() => {
            console.log(JSON.stringify({type: "text", part: {text: "OK", time: {start: Date.now()}}}));
            child.emit("exit", 0);
        }, 15);
    }
    return child;
};
syncBuiltinESMExports();
`;

function fixture(t: TestContext, live = true, model = "fake") {
    const cwd = workspace(t);
    const bin = fakeBin(t);
    const file = (name: string) => join(cwd, name);
    const files = ["benchmarks/startup.ts", "benchmarks/measure.ts"];
    if (live) {
        files.push(
            "benchmarks/host.ts",
            "benchmarks/trial.ts",
            "benchmarks/load-flags.ts",
            "oc.ts",
            "src",
            "opencode.template.jsonc",
            "harness/settings/lib/gate/engine.ts",
            "harness/settings/lib/gate/index.ts",
        );
        // Replace process and network calls in the disposable launcher only.
        writeFileSync(file("stub.mjs"), stub);
    } else {
        files.push("src/runner/consts.ts", "src/runner/env.ts");
    }
    for (const path of files) {
        cpSync(join(import.meta.dirname, "..", path), file(path), {recursive: true});
    }

    if (live) writeFileSync(file("harness/settings/llama-api-key"), "b".repeat(64), {mode: 0o600});
    // Run the copied CLI with a temporary home and synthetic model settings.
    function runCli(script: string, ...args: string[]) {
        return spawnSync(process.execPath, [script, ...args], {
            cwd,
            timeout: 10000,
            encoding: "utf8",
            env: {
                ...process.env,
                PATH: bin,
                HOME: cwd,
                USERPROFILE: cwd,
                NODE_OPTIONS: live ? "--import=./stub.mjs" : "",
                HF_HUB_CACHE: file("model cache"),
                CUSTOM_OC_LLAMA_MODEL: model,
                CUSTOM_OC_LLAMA_SOURCE: "auto",
                LLAMA_ARG_HF_FILE: "",
                LLAMA_API_KEY: "",
                LLAMA_ARG_API_KEY_FILE: "",
                CUSTOM_OC_LLAMA_FLAGS: "-np 1",
                CUSTOM_OC_LLAMA_INPUT_CONTEXT: "65536",
                CUSTOM_OC_LLAMA_OUTPUT_CONTEXT: "10",
            },
        });
    }
    const run = (...args: string[]) => runCli("benchmarks/startup.ts", ...args);
    const compare = () => runCli("benchmarks/load-flags.ts");
    const launch = (...args: string[]) => runCli("oc.ts", ...args);
    return {file, run, compare, launch};
}

function flagFixture(t: TestContext) {
    const model = "org/model-GGUF:Q4";
    const {file, compare} = fixture(t, true, model);
    const modelFile = "model-Q4.gguf";
    const config = {
        model,
        context: 65536,
        vision: false,
        revision: "saved",
        modelFile,
        prompt: "Reply with only the word OK. Do not use any tools.",
        flagsHash: createHash("sha256").update("-np 1 --offline").digest("hex"),
    };
    writeFileSync(file("benchmarks/baseline.json"), JSON.stringify({config}));
    const repo = file("model cache/models--org--model-GGUF");
    for (const revision of ["saved", "newer"]) {
        const folder = join(repo, "snapshots", revision);
        mkdirSync(folder, {recursive: true});
        writeFileSync(join(folder, modelFile), "GGUF");
    }
    mkdirSync(join(repo, "refs"));
    writeFileSync(join(repo, "refs/main"), "newer");
    return {file, compare, config};
}

it("compares one supported flag at a time against the same cached baseline", t => {
    const {file, compare} = flagFixture(t);
    const preference = "CUSTOM_OC_LLAMA_TEXT_LOAD_MODE=none\n";
    writeFileSync(file(".env"), preference);
    const result = compare();
    assert.equal(result.status, 0, result.stderr + result.error);
    const rows = JSON.parse(result.stdout).results;
    const labels = ["baseline", "--no-warmup", "--load-mode none", "--no-kv-offload", "baseline"];
    assert.deepEqual(
        rows.map((row: {flags: string}) => row.flags),
        labels,
    );
    const launches = readFileSync(file("launches"), "utf8").trim().split("\n");
    assert.equal(launches.length, labels.length);
    for (const [index, launch] of launches.entries()) {
        const args = JSON.parse(launch);
        assert.ok(args[1].endsWith(join("saved", "model-Q4.gguf")));
        const extra = labels[index] === "baseline" ? [] : labels[index]!.split(" ");
        assert.deepEqual(args.slice(args.indexOf("-np")), ["-np", "1", "--offline", ...extra, "--no-mmproj"]);
        assert.equal(rows[index].loadToThreadpoolMs, 8662);
    }
    assert.ok(!existsSync(file("resident")));
    assert.equal(readFileSync(file(".env"), "utf8"), preference);
});

it("fingerprints the text load mode used by ordinary offline trials", t => {
    const {file, run} = fixture(t);
    writeFileSync(file(".env"), "CUSTOM_OC_LLAMA_TEXT_LOAD_MODE=none\n");
    const result = run("--offline");
    assert.equal(result.status, 0, result.stderr);
    const expected = "-np 1 --offline --load-mode none";
    const args = JSON.parse(readFileSync(file("server-args"), "utf8"));
    assert.deepEqual(args.slice(-6), [...expected.split(" "), "--no-mmproj"]);
    assert.equal(JSON.parse(result.stdout).config.flagsHash, createHash("sha256").update(expected).digest("hex"));
});

it("uses the older mmap switch and skips unavailable switches", t => {
    const {file, compare} = flagFixture(t);
    writeFileSync(file("legacy"), "");
    const result = compare();
    assert.equal(result.status, 0, result.stderr);
    const rows = JSON.parse(result.stdout).results;
    assert.deepEqual(
        rows.map((row: {flags: string}) => row.flags),
        ["baseline", "--no-mmap", "baseline"],
    );
});

it("rejects a running server or changed baseline before any comparison prompt", t => {
    const {file, compare, config} = flagFixture(t);
    writeFileSync(file("resident"), "someone else");
    assert.match(compare().stderr, /free port/);
    assert.equal(readFileSync(file("resident"), "utf8"), "someone else");
    config.flagsHash = "changed";
    writeFileSync(file("benchmarks/baseline.json"), JSON.stringify({config}));
    assert.match(compare().stderr, /do not match/);
    assert.ok(!existsSync(file("clients")));
    assert.ok(!existsSync(file("launches")));
});

it("reads history without the launcher, host process code or a GPU monitor", t => {
    const {file, run} = fixture(t, false);
    writeFileSync(file("llama-server.log"), log);
    const history = run("--history", "--vision", "--memory");
    assert.equal(history.status, 0, history.stderr);
    assert.equal(JSON.parse(history.stdout).summary.listenMs.median, 9604);
    assert.equal(readFileSync(file("llama-server.log"), "utf8"), log);
});

it("starts one server, measures reuse and releases it", t => {
    const {file, run} = fixture(t);
    const pair = run();
    assert.equal(pair.status, 0, pair.stderr + pair.error);
    const report = JSON.parse(pair.stdout);
    assert.equal(report.results[0].load.listenMs, 9604);
    assert.ok(!(pair.stdout + pair.stderr).includes("b".repeat(64)));
    assert.equal(report.results[0].openCodeWarmup, null);
    assert.equal(report.firstTokenMs.started.count, 1);
    assert.equal(report.firstTokenMs.reused.count, 1);
    assert.match(readFileSync(file("clients"), "utf8"), /"--format","json","--thinking"/);
    assert.ok(!existsSync(file("resident")));
    assert.doesNotMatch(readFileSync(file("server-args"), "utf8"), /--offline/);
});

it("warms a cold workspace during loading and checks Gate again on both launches", t => {
    const {file, run} = fixture(t);
    writeFileSync(file("hold-model"), "");
    writeFileSync(file("empty"), "");
    const pair = run("--model-timeout", "2");
    assert.equal(pair.status, 0, pair.stderr);
    const [cold, reused] = JSON.parse(pair.stdout).results;
    assert.equal(cold.openCodeWarmup.result, "empty");
    assert.ok(cold.openCodeWarmup.startMs < cold.modelReadyMs);
    assert.ok(cold.openCodeWarmup.endMs <= cold.sandboxReadyMs);
    assert.equal(reused.openCodeWarmup, null);
    assert.equal(cold.gateChecksMs.length, 1);
    assert.equal(reused.gateChecksMs.length, 1);
    const probes = readFileSync(file("probes"), "utf8")
        .trim()
        .split("\n")
        .map(line => JSON.parse(line));
    assert.deepEqual(
        probes.map(p => p.early),
        [true, false, false],
    );
});

it("never authorizes a client from an early active Gate response", t => {
    const {file, launch} = fixture(t);
    writeFileSync(file("hold-model"), "");
    writeFileSync(file("fail-final"), "");
    const result = launch("-w", "docs", "--", "--server", "http://localhost:9000");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Gate check failed/);
    const probes = readFileSync(file("probes"), "utf8")
        .trim()
        .split("\n")
        .map(line => JSON.parse(line));
    assert.deepEqual(
        probes.map(p => p.early),
        [true, false],
    );
    assert.deepEqual(probes[0].args, probes[1].args);
    assert.match(probes[0].args[3], /\/docs$/);
    assert.deepEqual(probes[0].args.slice(-2), ["--server", "http://localhost:9000"]);
    assert.ok(!existsSync(file("clients")));
    assert.ok(!existsSync(file("resident")));
});

it("stops a failed early Gate check before granting access or launching a client", t => {
    const {file, run} = fixture(t);
    writeFileSync(file("hold-model"), "");
    writeFileSync(file("fail"), "");
    const result = run("--model-timeout", "2");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Gate check failed during OpenCode warmup/);
    for (const name of ["granted", "clients", "resident", ".oc-llama-8080.lock"]) {
        assert.ok(!existsSync(file(name)), name);
    }
});

it("reads GPU memory without starting the monitor in the project", t => {
    const result = fixture(t).run("--memory");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).results[0].peakVramMiB, {0: 1234});
});

it("preserves existing flags when requesting a cache-only server", t => {
    const {file, run} = fixture(t);
    const result = run("--offline");
    assert.equal(result.status, 0, result.stderr);
    const args = JSON.parse(readFileSync(file("server-args"), "utf8"));
    assert.deepEqual(args.slice(-4), ["-np", "1", "--offline", "--no-mmproj"]);
    assert.ok(!existsSync(file(".env")));
});

it("passes the first cached shard directly only when both parts exist in one snapshot", t => {
    const model = "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL";
    const {file, run} = fixture(t, true, model);
    const repo = file("model cache/models--unsloth--Qwen4-35B-A3B-GGUF");
    const folder = join(repo, "snapshots", "revision", "UD-Q4_K_XL");
    const first = join(folder, "Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf");
    const second = join(folder, "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf");
    mkdirSync(folder, {recursive: true});
    writeFileSync(first, "GGUF");
    const incomplete = run("--offline");
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /No complete cached GGUF/);
    assert.match(incomplete.stderr, /00002-of-00002\.gguf/);
    assert.ok(!existsSync(file("server-args")));

    writeFileSync(second, "GGUF");
    const complete = run("--offline");
    assert.equal(complete.status, 0, complete.stderr);
    const args = JSON.parse(readFileSync(file("server-args"), "utf8"));
    assert.deepEqual(args.slice(0, 2), ["-m", first]);
    assert.ok(!args.includes("-hf"));
    assert.equal(JSON.parse(complete.stdout).results[0].load.listenMs, 9604);
    assert.ok(!complete.stdout.includes("model cache"));

    const automatic = run();
    assert.equal(automatic.status, 0, automatic.stderr);
    assert.deepEqual(JSON.parse(readFileSync(file("server-args"), "utf8")).slice(0, 2), ["-m", first]);
    assert.equal(JSON.parse(automatic.stdout).config.revision, "revision");
});

it("selects a complete snapshot by explicit ID, refs/main, then local modification time", t => {
    const {file, run} = fixture(t, true, "org/model-GGUF:Q4");
    const repo = file("model cache/models--org--model-GGUF");
    const reference = join(repo, "refs", "main");
    mkdirSync(join(repo, "refs"), {recursive: true});
    for (const [revision, timestamp] of [
        ["a", 100],
        ["b", 200],
        ["c", 300],
    ] as const) {
        const folder = join(repo, "snapshots", revision);
        mkdirSync(folder, {recursive: true});
        const filename = revision === "c" ? "model-Q4-00001-of-00002.gguf" : "model-Q4.gguf";
        writeFileSync(join(folder, filename), "GGUF");
        utimesSync(folder, timestamp, timestamp);
    }

    function check(expected: string, ...args: string[]) {
        const result = run("--offline", ...args);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).config.revision, expected);
        const serverArgs = JSON.parse(readFileSync(file("server-args"), "utf8"));
        assert.equal(serverArgs[1], join(repo, "snapshots", expected, "model-Q4.gguf"));
    }
    check("b");
    writeFileSync(reference, "c");
    check("b");
    writeFileSync(reference, "\uFEFFa\r\n");
    check("a");
    check("b", "--revision", "b");
    const invalid = run("--offline", "--revision", "c");
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Available revisions: .*a.*b/);
    assert.equal(readFileSync(reference, "utf8"), "\uFEFFa\r\n");
});

it("times out an unready server and releases the lock before a retry", t => {
    const {file, run} = fixture(t);
    writeFileSync(file("unhealthy"), "");
    writeFileSync(file("hang"), "");
    const result = run("--model-timeout", "1");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Model startup timed out/);
    assert.ok(existsSync(file("cancelled")));
    assert.ok(!existsSync(file("granted")));
    assert.ok(!existsSync(file("resident")));
    assert.ok(!existsSync(file(".oc-llama-8080.lock")));
    assert.ok(!existsSync(file("clients")));
    rmSync(file("unhealthy"));
    rmSync(file("hang"));
    assert.equal(run().status, 0);
});

it("leaves an existing listener alone", t => {
    const {file, run} = fixture(t);
    writeFileSync(file("resident"), "someone else");
    const warm = run();
    assert.equal(warm.status, 0, warm.stderr);
    assert.equal(JSON.parse(warm.stdout).firstTokenMs.started, null);
    assert.equal(readFileSync(file("resident"), "utf8"), "someone else");
});

it("releases the loading server when the benchmark parent disconnects", t => {
    const {file, run} = fixture(t);
    writeFileSync(file("disconnect-loading"), "");
    const result = run();
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /oc failed \(130\)/);
    assert.ok(!existsSync(file("resident")));
    assert.ok(!existsSync(file("clients")));
});

it("never replaces or stops an unhealthy listener on 8080", t => {
    const {file, run} = fixture(t);
    writeFileSync(file("resident"), "someone else");
    writeFileSync(file("unhealthy"), "");
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Port 8080 is in use/);
    assert.equal(readFileSync(file("resident"), "utf8"), "someone else");
});

for (const failure of ["fail", "fail-warm"]) {
    const phase = failure === "fail" ? "first" : "warm";
    it(`releases its server and discards results if Gate fails on the ${phase} launch`, t => {
        const {file, run} = fixture(t);
        writeFileSync(file(failure), "");
        const failed = run();
        assert.equal(failed.status, 1);
        assert.match(failed.stderr, /Gate check failed/);
        assert.equal(failed.stdout, "");
        assert.ok(!existsSync(file("resident")));
    });
}

it("reports an authentication migration without overwriting an older personal config", t => {
    const {file, launch} = fixture(t);
    const path = file("harness/settings/opencode.config.jsonc");
    const previous = '{"model":"llamacpp/local"}';
    writeFileSync(path, previous);
    const result = launch();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /providers.llamacpp.settings/);
    assert.equal(readFileSync(path, "utf8"), previous);
    assert.ok(!existsSync(file("launches")));
});
