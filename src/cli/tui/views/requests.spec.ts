// Exercise the host UI and plugin against disposable rules and a synthetic sandbox log.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { root } from "../../../runner/consts.ts";
import type { RequestsView } from "./requests.ts";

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

const request = {agent: "build", action: "shell", resources: ["ls *.ts"], effect: "ask"};

it("reviews repeated requests once, saves only on demand and preserves unrelated rules", async (t) => {
  const {view, file, history} = await fixture(t, [request, request, null, {...request, resources: 5}]);
  const before = readFileSync(history, "utf8");
  assert.equal(view.status(), "1 recent");
  assert.ok(view.render(90, 12).join("").includes("ls *.ts"));
  assert.ok(!existsSync(file));
  const existing = {action: "edit", resource: "*", effect: "deny"};
  writeFileSync(file, JSON.stringify([existing]));
  view.key("a");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), [
    existing, {action: "shell", resource: "ls *.ts", agent: "build", effect: "allow", exact: true},
  ]);
  assert.equal(readFileSync(history, "utf8"), before);
  assert.ok(view.render(90, 12).join("").includes("No recent"));
});

it("dismisses without saving and denies only the selected resource", async (t) => {
  const {view, file} = await fixture(t, [
    {...request, effect: "allow"}, {...request, effect: "deny"},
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

it("never overrides a new deny or a broken file while reviewing stale history", async (t) => {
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

it("escapes terminal controls and refuses to save a partially displayed command", async (t) => {
  const {view, file} = await fixture(t, [{...request, resources: ["\x1b[2J" + "x".repeat(300)]}]);
  const screen = view.render(60, 3).join("");
  assert.ok(!screen.includes("\x1b[2J"));
  view.key("a");
  assert.ok(!existsSync(file));
});

it("saves a wrapped request only after the full selection is visible", async (t) => {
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

it("blocks explicit history reads while continuing to log checks", async (t) => {
  const {dir, file, history} = await fixture(t);
  rmSync(history);
  writeFileSync(file, JSON.stringify([{action: "*", resource: "*", effect: "allow"}]));
  const check = await loadPluginCheck(dir);
  assert.equal(check(), "allow");
  assert.equal(check("allow", {...request, action: "read", resources: [history]}), "deny");
  const entries = readFileSync(history, "utf8").trim().split("\n");
  assert.deepEqual(entries.map(line => JSON.parse(line).effect), ["allow", "deny"]);
});

it("ignores native approvals and applies only current host rules on every check", async (t) => {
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
