// Exercise startup in isolated processes with a fake loader. Never run the host's llama-server.
import {fakeBin} from "./test-bin.ts";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it, type TestContext} from "node:test";
import {setTimeout as sleep} from "node:timers/promises";

const launcher = `
import childProcess from "node:child_process";
import net from "node:net";
import {EventEmitter} from "node:events";
import {appendFileSync, existsSync, readFileSync} from "node:fs";
import {basename, dirname} from "node:path";
import {syncBuiltinESMExports} from "node:module";

net.connect = () => {
    const socket = new EventEmitter();
    socket.destroy = () => {};
    queueMicrotask(() => {
        if (existsSync("listening")) socket.emit("connect");
        else socket.emit("error", {code: "ECONNREFUSED"});
    });
    return socket;
};
globalThis.fetch = async (url, options) => {
    if (!url.endsWith("/props")) return {ok: existsSync("ready")};
    if (options.redirect !== "error") throw new Error("Unexpected redirect policy");
    if (!options.headers) return {status: existsSync("unprotected") ? 200 : 401};
    const key = readFileSync("harness/settings/llama-api-key", "utf8");
    if (options.headers.Authorization !== "Bearer " + key) throw new Error("Missing test authorization");
    if (existsSync("reject-key")) return {status: 401, ok: false};
    return {ok: true, json: async () => existsSync("unknown") ? {} : {modalities: {vision: existsSync("projector")}}};
};
childProcess.spawn = (cmd, args, options) => {
    if (basename(cmd, ".exe") !== "llama-server") throw new Error("Unexpected command: " + cmd);
    // llama.cpp loads backend libraries from its working directory.
    if (options.cwd !== dirname(cmd)) throw new Error("Host program started in the project");
    appendFileSync("args", JSON.stringify(args));
    appendFileSync("starts", "start\\n");
    const child = new EventEmitter();
    child.pid = process.pid;
    child.exitCode = existsSync("fail") ? 1 : null;
    child.signalCode = null;
    child.unref = () => {};
    child.kill = () => {
        appendFileSync("stops", "stop\\n");
        child.emit("exit", null, "SIGTERM");
    };
    child.ref = () => {
        if (options.detached) throw new Error("Warm server detached from its terminal");
        if (existsSync(".oc-llama-8080.lock")) throw new Error("Still holding startup lock");
        setImmediate(() => {
            if (existsSync("crash")) child.emit("exit", 7, null);
            else process.emit("SIGINT");
        });
    };
    queueMicrotask(() => child.emit("spawn"));
    return child;
};
syncBuiltinESMExports();
const {ensureModelService, warmModel} = await import("./src/runner/llama.ts");
if (process.argv[1] === "warm") process.exitCode = await warmModel(process.argv.slice(2));
else await ensureModelService(existsSync("vision"));
if (existsSync("interrupt")) {
    const signal = readFileSync("interrupt", "utf8");
    // Another handler owns shutdown while a client runs.
    const owner = () => {};
    process.on(signal, owner);
    process.kill(process.pid, signal);
    await new Promise(resolve => setTimeout(resolve, 100));
    console.log("Still running");
    process.off(signal, owner);
    process.kill(process.pid, signal);
    await new Promise(resolve => setTimeout(resolve, 2000));
}
`;

function fixture(t: TestContext) {
    const cwd = mkdtempSync(join(tmpdir(), "oc-loader-"));
    t.after(() => rmSync(cwd, {recursive: true, force: true}));
    cpSync(import.meta.dirname, join(cwd, "src/runner"), {recursive: true});
    mkdirSync(join(cwd, "harness/settings"), {recursive: true});
    writeFileSync(join(cwd, "harness/settings/llama-api-key"), "a".repeat(64), {mode: 0o600});
    const env = {
        ...process.env,
        LLAMA_API_KEY: "",
        LLAMA_ARG_API_KEY_FILE: "",
        PATH: fakeBin(t),
        HOME: cwd,
        USERPROFILE: cwd,
        HF_HUB_CACHE: join(cwd, "model cache"),
        CUSTOM_OC_LLAMA_SOURCE: "auto",
        LLAMA_ARG_HF_FILE: "",
        CUSTOM_OC_LLAMA_MODEL: "fake",
        CUSTOM_OC_LLAMA_INPUT_CONTEXT: "1",
        CUSTOM_OC_LLAMA_TEXT_LOAD_MODE: "",
        CUSTOM_OC_LLAMA_FLAGS: "-np 1 --no-mmproj --jinja",
    };
    const args = ["--input-type=module", "-e", launcher];
    const start = () => spawnSync(process.execPath, args, {cwd, env, encoding: "utf8", timeout: 5000});
    const file = (name: string) => join(cwd, name);
    const warm = (...flags: string[]) =>
        spawnSync(process.execPath, [...args, "warm", ...flags], {cwd, env, encoding: "utf8", timeout: 5000});
    return {start, warm, file, args, cwd, env};
}

it("preloads the same cached text model, releases the lock and stops its child on Ctrl+C", t => {
    const {warm, file, model, launch} = modelFixture(t);
    writeFileSync(model, "GGUF");
    const baseline = launch();
    rmSync(file("stops"));
    const result = warm("--idle-seconds", "600");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Model ready/);
    assert.deepEqual(JSON.parse(readFileSync(file("args"), "utf8")), [...baseline, "--sleep-idle-seconds", "600"]);
    assert.equal(readFileSync(file("stops"), "utf8"), "stop\n");
});

it("leaves existing servers and their idle settings alone, including incompatible modes", t => {
    const {warm, file} = fixture(t);
    writeFileSync(file("listening"), "");
    assert.match(warm().stderr, /Refusing to start another model/);
    writeFileSync(file("ready"), "");
    assert.match(warm("--idle-seconds", "5").stdout, /already has a healthy server/);
    assert.match(warm("--vision").stderr, /text-only mode/);
    assert.ok(!existsSync(file("starts")));
    assert.ok(!existsSync(file("stops")));
});

it("checks vision on preload and reports a later crash without killing an exited child", t => {
    const {warm, file} = fixture(t);
    for (const flag of ["ready", "projector", "crash"]) writeFileSync(file(flag), "");
    const result = warm("--vision");
    assert.equal(result.status, 1);
    assert.match(result.stdout, /Run oc --vision/);
    assert.match(result.stderr, /llama-server exited \(7\)/);
    const flags = JSON.parse(readFileSync(file("args"), "utf8"));
    assert.equal(flags[0], "-hf");
    assert.ok(!flags.includes("--no-mmproj"));
    assert.ok(!flags.includes("--sleep-idle-seconds"));
    assert.ok(!existsSync(file("stops")));
});

it("handles help and rejects bad idle options before spawning", t => {
    const {warm, file, env} = fixture(t);
    assert.match(warm("--help").stdout, /Usage: oc warm/);
    for (const value of ["0", "1.5", "2147484", "1x"]) {
        assert.match(warm("--idle-seconds", value).stderr, /whole number/);
    }
    env.CUSTOM_OC_LLAMA_FLAGS += " --sleep-idle-seconds 300";
    assert.match(warm("--idle-seconds", "60").stderr, /CUSTOM_OC_LLAMA_FLAGS/);
    assert.ok(!existsSync(file("starts")));
    assert.ok(!existsSync(file(".oc-llama-8080.lock")));
});

function modelFixture(t: TestContext) {
    const loader = fixture(t);
    loader.env.CUSTOM_OC_LLAMA_MODEL = "org/model-GGUF:Q4";
    const dir = join(loader.env.HF_HUB_CACHE, "models--org--model-GGUF", "snapshots", "one");
    mkdirSync(dir, {recursive: true});
    writeFileSync(loader.file("ready"), "");
    const model = join(dir, "model-Q4.gguf");
    const launch = () => {
        const result = loader.start();
        assert.equal(result.status, 0, result.stderr);
        const args: string[] = JSON.parse(readFileSync(loader.file("args"), "utf8"));
        rmSync(loader.file("args"));
        return args;
    };
    return {...loader, dir, model, launch};
}

it("uses native resolution on a miss, then opens the exact cached quant directly", t => {
    const {dir, model, launch, env} = modelFixture(t);
    writeFileSync(join(dir, "model-Q4_K_M.gguf"), "GGUF");
    writeFileSync(join(dir, "mmproj-BF16.gguf"), "GGUF");
    const native = launch();
    assert.deepEqual(native.slice(0, 2), ["-hf", env.CUSTOM_OC_LLAMA_MODEL]);
    writeFileSync(model, "version https://git-lfs.github.com/spec/v1");
    assert.deepEqual(launch(), native);
    writeFileSync(model, "GGUF");
    assert.deepEqual(launch(), ["-m", model, ...native.slice(2)]);

    env.CUSTOM_OC_LLAMA_SOURCE = "hf";
    assert.deepEqual(launch(), native);
});

it("keeps native projector discovery and explicit file selection on a cache hit", t => {
    const {env, file, model, launch} = modelFixture(t);
    writeFileSync(model, "GGUF");
    env.LLAMA_ARG_HF_FILE = "chosen.gguf";
    assert.equal(launch()[0], "-hf");
    env.LLAMA_ARG_HF_FILE = "";
    env.CUSTOM_OC_LLAMA_FLAGS = "--hf-file chosen.gguf";
    assert.equal(launch()[0], "-hf");
    env.CUSTOM_OC_LLAMA_FLAGS = "--no-mmproj";
    writeFileSync(file("vision"), "");
    writeFileSync(file("projector"), "");
    const vision = launch();
    assert.equal(vision[0], "-hf");
    assert.ok(!vision.includes("--no-mmproj"));
});

it("rejects incomplete offline weights before spawn and permits retry after cache repair", t => {
    const {dir, file, env, start, launch} = modelFixture(t);
    const first = join(dir, "model-Q4-00001-of-00002.gguf");
    const second = join(dir, "model-Q4-00002-of-00002.gguf");
    writeFileSync(first, "GGUF");
    writeFileSync(second, "");
    assert.equal(launch()[0], "-hf");
    env.CUSTOM_OC_LLAMA_SOURCE = "offline";
    assert.match(start().stderr, /Missing or invalid GGUF: model-Q4-00002/);
    assert.ok(!existsSync(file("args")));
    assert.ok(!existsSync(file(".oc-llama-8080.lock")));
    writeFileSync(second, "GGUF");
    const offline = launch();
    assert.deepEqual(offline.slice(0, 2), ["-m", first]);
    assert.ok(offline.includes("--offline"));
});

it("checks for reuse before cache resolution and rejects a misspelled source", t => {
    const {file, env, start} = modelFixture(t);
    env.CUSTOM_OC_LLAMA_SOURCE = "offline";
    writeFileSync(file("listening"), "");
    assert.equal(start().status, 0);
    rmSync(file("listening"));
    env.CUSTOM_OC_LLAMA_SOURCE = "ofline";
    assert.match(start().stderr, /CUSTOM_OC_LLAMA_SOURCE/);
    assert.ok(!existsSync(file("starts")));
});

it("applies the text load mode once and respects explicit flags and vision", t => {
    const {env, file, model, launch, start} = modelFixture(t);
    writeFileSync(model, "GGUF");
    env.CUSTOM_OC_LLAMA_TEXT_LOAD_MODE = "none";
    assert.deepEqual(launch().slice(-3), ["--load-mode", "none", "--no-mmproj"]);
    for (const flags of ["--load-mode mmap", "-lm auto", "--load-mode=auto", "--no-mmap"]) {
        env.CUSTOM_OC_LLAMA_FLAGS = flags;
        assert.ok(!launch().includes("none"));
    }
    env.CUSTOM_OC_LLAMA_FLAGS = "-np 1";
    env.CUSTOM_OC_LLAMA_TEXT_LOAD_MODE = "none --port 8081";
    assert.match(start().stderr, /single load mode/);
    assert.ok(!existsSync(file("args")));
    env.CUSTOM_OC_LLAMA_TEXT_LOAD_MODE = "none";
    writeFileSync(file("vision"), "");
    writeFileSync(file("projector"), "");
    assert.ok(!launch().includes("--load-mode"));
});

it("uses the same model with a projector only on vision launches", t => {
    const {start, file, env} = fixture(t);
    writeFileSync(file("ready"), "");
    for (const flags of ["-np 1 --no-mmproj --jinja", "-np 1 --jinja"]) {
        env.CUSTOM_OC_LLAMA_FLAGS = flags;
        const result = start();
        assert.equal(result.status, 0, result.stderr);
        const args = JSON.parse(readFileSync(file("args"), "utf8"));
        assert.deepEqual(args.slice(-6), ["--alias", "local", "-np", "1", "--jinja", "--no-mmproj"]);
        rmSync(file("args"));
    }

    env.CUSTOM_OC_LLAMA_FLAGS = "-np 1 --no-mmproj --jinja";
    writeFileSync(file("vision"), "");
    writeFileSync(file("projector"), "");
    const result = start();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(file("args"), "utf8")), [
        "-hf",
        "fake",
        "-c",
        "1",
        "--port",
        "8080",
        "--host",
        "127.0.0.1",
        "--api-key-file",
        file("harness/settings/llama-api-key"),
        "--alias",
        "local",
        "-np",
        "1",
        "--jinja",
    ]);
});

it("stops a new server if vision was requested but no projector loaded", t => {
    const {start, file} = fixture(t);
    writeFileSync(file("ready"), "");
    writeFileSync(file("vision"), "");
    const result = start();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /compatible mmproj/);
    assert.ok(existsSync(file("stops")));
    assert.ok(!existsSync(file(".oc-llama-8080.lock")));
});

it("checks existing server modes without stopping or replacing the listener", t => {
    const {start, file} = fixture(t);
    for (const flag of ["listening", "ready", "vision"]) writeFileSync(file(flag), "");
    assert.match(start().stderr, /text-only mode/);
    writeFileSync(file("projector"), "");
    assert.equal(start().status, 0);
    writeFileSync(file("unknown"), "");
    assert.match(start().stderr, /Cannot verify vision/);
    rmSync(file("vision"));
    assert.equal(start().status, 0);
    rmSync(file("unknown"));
    assert.match(start().stderr, /in vision mode/);
    assert.ok(!existsSync(file("starts")));
    assert.ok(!existsSync(file("stops")));
});

it("blocks a second launch before the first loader binds its port", async t => {
    const {start, file, args, cwd, env} = fixture(t);
    const first = spawn(process.execPath, args, {cwd, env, timeout: 8000});
    const exited = new Promise(resolve => first.once("exit", resolve));
    t.after(() => {
        first.kill();
    });
    for (let i = 0; i < 100 && !existsSync(file("starts")); i++) {
        await sleep(25);
    }
    assert.ok(existsSync(file("starts")));
    const second = start();
    assert.equal(second.status, 1);
    assert.match(second.stderr, /Another oc is starting/);
    writeFileSync(file("ready"), "");
    assert.equal(await exited, 0);
    assert.equal(readFileSync(file("starts"), "utf8"), "start\n");
    assert.equal(readFileSync(file("stops"), "utf8"), "stop\n");
    assert.ok(!existsSync(file(".oc-llama-8080.lock")));
});

it("reuses only a healthy listener and never stops another launcher's server", t => {
    const {start, file} = fixture(t);
    writeFileSync(file("listening"), "");
    assert.match(start().stderr, /Refusing to start another model/);
    writeFileSync(file("ready"), "");
    assert.equal(start().status, 0);
    assert.ok(!existsSync(file("starts")));
    assert.ok(!existsSync(file("stops")));
});

it("recovers a dead owner's lock and releases it after a failed load", t => {
    const {start, file} = fixture(t);
    const lock = file(".oc-llama-8080.lock");
    mkdirSync(lock);
    const dead = spawnSync(process.execPath, ["-e", ""]);
    writeFileSync(join(lock, String(dead.pid)), "");
    writeFileSync(file("fail"), "");
    const result = start();
    assert.match(result.stderr, /exited \(1\) before it became healthy/);
    assert.ok(!existsSync(lock));
});

it("stops its server on a signal between model startup and the client", {skip: process.platform === "win32"}, t => {
    const {start, file} = fixture(t);
    writeFileSync(file("ready"), "");
    for (const [signal, status] of [
        ["SIGINT", 130],
        ["SIGTERM", 143],
        ["SIGHUP", 129],
    ] as const) {
        writeFileSync(file("interrupt"), signal);
        const result = start();
        assert.match(result.stdout, /Still running/);
        assert.equal(result.status, status, result.stderr);
        assert.equal(readFileSync(file("stops"), "utf8"), "stop\n");
        rmSync(file("stops"));
    }
});

it("creates a private server key and passes only its filename, including on warm starts", t => {
    const {file, warm} = fixture(t);
    const path = file("harness/settings/llama-api-key");
    rmSync(path);
    writeFileSync(file("ready"), "");
    const result = warm();
    assert.equal(result.status, 0, result.stderr);
    const key = readFileSync(path, "utf8");
    assert.match(key, /^[a-f0-9]{64}$/);
    const args = JSON.parse(readFileSync(file("args"), "utf8"));
    assert.equal(args[args.indexOf("--api-key-file") + 1], path);
    assert.ok(!(args.join(" ") + result.stdout + result.stderr).includes(key));
});

it("refuses unauthenticated and differently keyed listeners without stopping them", t => {
    const {file, start} = fixture(t);
    for (const flag of ["listening", "ready", "unprotected"]) writeFileSync(file(flag), "");
    assert.match(start().stderr, /Cannot confirm API key protection/);
    rmSync(file("unprotected"));
    writeFileSync(file("reject-key"), "");
    assert.match(start().stderr, /Authenticated .*401/);
    assert.ok(!existsSync(file("starts")));
    assert.ok(!existsSync(file("stops")));
});

it("rejects malformed keys and conflicting server options before spawn", t => {
    const {file, env, start} = fixture(t);
    env.CUSTOM_OC_LLAMA_FLAGS = "--api-key dummy";
    assert.match(start().stderr, /manages the llama API key/);
    env.CUSTOM_OC_LLAMA_FLAGS = "--host=0.0.0.0";
    assert.match(start().stderr, /loopback/);
    env.CUSTOM_OC_LLAMA_FLAGS = "";
    writeFileSync(file("harness/settings/llama-api-key"), "broken");
    assert.match(start().stderr, /unsafe private/);
    assert.ok(!existsSync(file("starts")));
});
