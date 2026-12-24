// Exercise startup in isolated processes with a fake loader. Never run the host's llama-server.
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
import {appendFileSync, existsSync} from "node:fs";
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
globalThis.fetch = async () => ({ok: existsSync("ready")});
childProcess.spawn = () => {
    appendFileSync("starts", "start\\n");
    const child = new EventEmitter();
    child.pid = process.pid;
    child.exitCode = existsSync("fail") ? 1 : null;
    child.signalCode = null;
    child.unref = () => {};
    child.kill = () => appendFileSync("stops", "stop\\n");
    queueMicrotask(() => child.emit("spawn"));
    return child;
};
syncBuiltinESMExports();
const {ensureModelService} = await import("./src/runner/llama.ts");
await ensureModelService();
`;

function fixture(t: TestContext) {
    const cwd = mkdtempSync(join(tmpdir(), "oc-loader-"));
    t.after(() => rmSync(cwd, {recursive: true, force: true}));
    cpSync(import.meta.dirname, join(cwd, "src/runner"), {recursive: true});
    const env = {...process.env, HOME: cwd, USERPROFILE: cwd, CUSTOM_OC_LLAMA_MODEL: "fake", CUSTOM_OC_LLAMA_INPUT_CONTEXT: "1"};
    const args = ["--input-type=module", "-e", launcher];
    const start = () => spawnSync(process.execPath, args, {cwd, env, encoding: "utf8", timeout: 5000});
    const file = (name: string) => join(cwd, name);
    return {start, file, args, cwd, env};
}

it("blocks a second launch before the first loader binds its port", async (t) => {
    const {start, file, args, cwd, env} = fixture(t);
    const first = spawn(process.execPath, args, {cwd, env, timeout: 8000});
    const exited = new Promise(resolve => first.once("exit", resolve));
    t.after(() => { first.kill(); });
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

it("reuses only a healthy listener and never stops another launcher's server", (t) => {
    const {start, file} = fixture(t);
    writeFileSync(file("listening"), "");
    assert.match(start().stderr, /Refusing to start another model/);
    writeFileSync(file("ready"), "");
    assert.equal(start().status, 0);
    assert.ok(!existsSync(file("starts")));
    assert.ok(!existsSync(file("stops")));
});

it("recovers a dead owner's lock and releases it after a failed load", (t) => {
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
