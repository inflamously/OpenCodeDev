// Exercise the host UI and plugin against disposable rules and a synthetic sandbox log.
import assert from "node:assert/strict";
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it, type TestContext} from "node:test";
import {pathToFileURL} from "node:url";
import {root} from "../../../runner/consts.ts";
import type {RequestsView} from "./requests.ts";

async function fixture(t: TestContext, entries: unknown[] = []) {
    const dir = mkdtempSync(join(tmpdir(), "oc-requests-"));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    for (const path of ["src/cli", "harness/settings/lib/gate", "harness/settings/plugins/gate"]) {
        cpSync(join(root, path), join(dir, path), {recursive: true});
    }
    mkdirSync(join(dir, "harness/artifacts"));
    const file = join(dir, "harness/settings/gates.json");
    const history = join(dir, "harness/artifacts/gate.log");
    writeFileSync(history, entries.map(row => JSON.stringify(row)).join("\n") + "\n");
    const module = await import(pathToFileURL(join(dir, "src/cli/tui/views/requests.ts")).href);
    const view: RequestsView = new module.RequestsView(() => {});
    t.after(view.dispose);
    return {dir, view, file, history};
}

const request = {agent: "build", action: "shell", resources: ["ls example.ts"], effect: "ask"};

it("reviews repeated requests once, saves only on demand and preserves unrelated rules", async t => {
    const {view, file, history} = await fixture(t, [request, request, null, {...request, resources: 5}]);
    const before = readFileSync(history, "utf8");
    assert.equal(view.status(), "1 recent");
    assert.ok(view.render(90, 12).join("").includes("ls example.ts"));
    assert.ok(!existsSync(file));
    const existing = {action: "edit", resource: "*", effect: "deny"};
    writeFileSync(file, JSON.stringify([existing]));
    view.key("a");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), [
        existing,
        {action: "shell", resource: "ls example.ts", agent: "build", effect: "allow", exact: true},
    ]);
    assert.equal(readFileSync(history, "utf8"), before);
    assert.ok(view.render(90, 12).join("").includes("No recent"));
});

it("dismisses without saving and denies only the selected resource", async t => {
    const {view, file} = await fixture(t, [
        {...request, effect: "allow"},
        {...request, effect: "deny"},
        {...request, resources: ["first", "second"], exact: false, other: "ignored"},
    ]);
    assert.equal(view.status(), "2 recent");
    view.key("x");
    assert.ok(!existsSync(file));
    view.render(90, 12);
    view.key("d");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), [
        {action: "shell", resource: "second", agent: "build", effect: "deny", exact: true},
    ]);
});

it("deduplicates and dismisses repeated resources only for the same action and agent", async t => {
    const {view, file} = await fixture(t, [
        {...request, agent: "plan", resources: ["repeat"]},
        {...request, action: "read", resources: ["repeat"]},
        {...request, resources: Array(1000).fill("repeat")},
    ]);
    assert.equal(view.status(), "3 recent");
    view.key("x");
    assert.equal(view.status(), "2 recent");
    const screen = view.render(90, 8).join("");
    assert.match(screen, /"plan" +"shell"/);
    assert.match(screen, /"build" +"read"/);
    assert.ok(!existsSync(file));
});

it("counts only pending requests toward the 1,000 row limit", async t => {
    const resources = Array.from({length: 1001}, (_, i) => "item " + i);
    const {view, file} = await fixture(t, [request, {...request, resources}]);
    assert.equal(view.status(), "1000 recent");
    writeFileSync(file, JSON.stringify([{action: "shell", resource: "item *", effect: "deny"}]));
    view.key("x");
    assert.equal(view.status(), "1 recent");
    assert.match(view.render(90, 8).join(""), /ls example.ts/);
});

it("never overrides a new deny or a broken file while reviewing stale history", async t => {
    const {view, file} = await fixture(t, [request]);
    view.render(90, 12);
    writeFileSync(file, "{");
    view.key("a");
    assert.equal(readFileSync(file, "utf8"), "{");
    const deny = JSON.stringify([{action: "shell", resource: "*", effect: "deny"}]);
    writeFileSync(file, deny);
    view.key("a");
    assert.equal(readFileSync(file, "utf8"), deny);
});

it("escapes terminal controls and refuses to save a partially displayed command", async t => {
    const {view, file} = await fixture(t, [{...request, resources: ["\x1b[2J" + "x".repeat(300)]}]);
    const screen = view.render(60, 3).join("");
    assert.ok(!screen.includes("\x1b[2J"));
    view.key("a");
    assert.ok(!existsSync(file));
});

it("saves a wrapped request only after the full selection is visible", async t => {
    const command = "echo " + "x".repeat(55);
    const {view, file} = await fixture(t, [{...request, resources: ["first", command, "last"]}]);
    view.render(60, 5);
    view.key("j");
    view.key("a");
    assert.ok(!existsSync(file));
    const lines = view.render(60, 5);
    assert.equal(lines.length, 5);
    assert.match(lines[2]!, /first/);
    assert.match(lines[3]!, /echo/);
    view.key("a");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), [
        {action: "shell", resource: command, agent: "build", effect: "allow", exact: true},
    ]);
});

it("refuses to save a request that wide characters would push off the screen", async t => {
    const command = "curl http://example.test # " + "\u6f22".repeat(500) + " git status";
    const {view, file} = await fixture(t, [{...request, resources: [command]}]);
    const small = view.render(80, 22);
    // One printable ASCII character is one column. Only our own heading and ellipsis are exceptions.
    assert.match(
        small
            .slice(2)
            .join("")
            .replace(/\x1b\[\d+m|\u2026/g, ""),
        /^[\x20-\x7e]+$/,
    );
    view.key("a");
    assert.ok(!existsSync(file));
    const large = view.render(80, 60).join("");
    assert.ok(large.includes("curl http://example.test"));
    assert.ok(large.includes("\\u6f22"));
    view.key("a");
    assert.equal(JSON.parse(readFileSync(file, "utf8"))[0].resource, command);
});

it("reads only the end of an oversized log", async t => {
    const {dir, history} = await fixture(t);
    const old = JSON.stringify({...request, resources: ["old"]}) + "\n";
    writeFileSync(history, old + "x".repeat(2 * 1024 * 1024) + "\n" + JSON.stringify(request) + "\n");
    const {readLog} = await import(pathToFileURL(join(dir, "harness/settings/lib/gate/index.ts")).href);
    assert.deepEqual(readLog(10), [request]);
});

it("keeps a full first record at the byte limit and skips a partial one", async t => {
    const {dir, history} = await fixture(t);
    const {readLog} = await import(pathToFileURL(join(dir, "harness/settings/lib/gate/index.ts")).href);
    const line = JSON.stringify(request) + "\n";
    const tail = line.padStart(1024 * 1024, " ");
    writeFileSync(history, line + tail);
    assert.deepEqual(readLog(2), [request]);
    writeFileSync(history, line + " " + tail);
    assert.deepEqual(readLog(2), []);
});

it("sizes permission columns using escaped action and agent names", async t => {
    const {dir, file} = await fixture(t);
    writeFileSync(
        file,
        JSON.stringify(
            ["ä", "å"].map(agent => ({
                action: "réad",
                resource: "*",
                agent,
                effect: "deny",
            })),
        ),
    );
    const {PermissionsView} = await import(pathToFileURL(join(dir, "src/cli/tui/views/permissions.ts")).href);
    const permissions = new PermissionsView(() => {});
    t.after(() => permissions.dispose());
    const lines = permissions.render(90, 8);
    assert.ok(lines[1].includes("r\\u00e9ad \\u00e4"));
    assert.ok(lines[2].includes("r\\u00e9ad \\u00e5"));
});

it("rejects --agent without an ID instead of saving a rule for every agent", async t => {
    const {dir, file} = await fixture(t);
    const {gate} = await import(pathToFileURL(join(dir, "src/cli/gate/index.ts")).href);
    const errors = t.mock.method(console, "error", () => {});
    for (const agent of [["--agent"], ["--agent", ""]]) assert.equal(gate(["allow", "read", "*", ...agent]), 1);
    assert.equal(errors.mock.callCount(), 2);
    assert.ok(!existsSync(file));
});

async function loadPluginCheck(dir: string) {
    const plugin = await import(pathToFileURL(join(dir, "harness/settings/plugins/gate/index.ts")).href);
    let evaluate!: (event: typeof request & {sessionID: string; message?: string}) => void;
    async function hook(name: string, callback: typeof evaluate) {
        assert.equal(name, "evaluate");
        evaluate = callback;
    }
    await plugin.default.setup({permission: {hook}});
    return (effect = "allow", check = request) => {
        const event = {...check, sessionID: "test", effect};
        evaluate(event);
        return event.effect;
    };
}

it("blocks explicit history reads while continuing to log checks", async t => {
    const {dir, file, history} = await fixture(t);
    rmSync(history);
    writeFileSync(file, JSON.stringify([{action: "*", resource: "*", effect: "allow"}]));
    const check = await loadPluginCheck(dir);
    assert.equal(check(), "allow");
    assert.equal(check("allow", {...request, action: "read", resources: [history]}), "deny");
    const entries = readFileSync(history, "utf8").trim().split("\n");
    assert.deepEqual(
        entries.map(line => JSON.parse(line).effect),
        ["allow", "deny"],
    );
});

it("ignores native approvals and applies only current host rules on every check", async t => {
    const {dir, file, view} = await fixture(t, [request]);
    const check = await loadPluginCheck(dir);
    assert.equal(check(), "ask");
    assert.ok(!existsSync(file));
    writeFileSync(file, "[]");
    assert.equal(check(), "ask");
    view.render(90, 12);
    view.key("d");
    assert.equal(check(), "deny");
    writeFileSync(file, JSON.stringify([{action: "shell", resource: "*", effect: "allow"}]));
    assert.equal(check("ask"), "allow");
    writeFileSync(file, JSON.stringify([{action: "shell", resource: "*", effect: "ask"}]));
    assert.equal(check(), "ask");
    writeFileSync(file, "{");
    assert.equal(check(), "deny");
    writeFileSync(file, JSON.stringify([{action: "shell", resource: "*", effect: "allow", exact: 1}]));
    assert.equal(check(), "deny");
});

it("never saves an ineffective shell expansion approval", async t => {
    const {view, file} = await fixture(t, [{...request, resources: ["ls *.ts"]}]);
    view.render(100, 8);
    view.key("a");
    assert.match(view.status(), /needs review/);
    assert.ok(!existsSync(file));
    view.key("d");
    assert.equal(JSON.parse(readFileSync(file, "utf8"))[0].effect, "deny");
});

it("escapes untrusted display fields across Gate commands and both views, preserving saved text", async t => {
    const raw = "test\x1b[2J\x7f\x9b\u202e\u200b\u2066";
    const {dir, file, view} = await fixture(t, [
        null,
        {time: "x", effect: 3},
        {time: "x", action: "read", effect: "deny", resources: [null]},
        {time: raw, action: raw, effect: "ask", agent: raw, resources: [raw], error: raw},
    ]);
    const check = (text: string) => {
        assert.doesNotMatch(text, /\x1b\[2J|[\x7f\x9b\u202e\u200b\u2066]/);
        assert.ok(text.includes("\\u202e"));
    };
    check(view.render(200, 8).join(""));
    view.key("a");
    assert.equal(JSON.parse(readFileSync(file, "utf8"))[0].resource, raw);
    const {PermissionsView} = await import(pathToFileURL(join(dir, "src/cli/tui/views/permissions.ts")).href);
    const permissions = new PermissionsView(() => {});
    t.after(() => permissions.dispose());
    check(permissions.render(200, 8).join(""));
    const {gate} = await import(pathToFileURL(join(dir, "src/cli/gate/index.ts")).href);
    const output: string[] = [];
    t.mock.method(console, "log", (text: string) => output.push(text));
    for (const args of [["log"], ["list"], ["test", raw, raw]]) {
        assert.equal(gate(args), 0);
        check(output.splice(0).join(""));
    }
    assert.equal(gate(["test", "shell", "ls *.ts"]), 0);
    assert.match(output.join(""), /shell syntax needs review/);
});
