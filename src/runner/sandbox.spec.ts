// Tests for sandbox helpers. Run with `node --test src/runner/sandbox.spec.ts`.

import {fakeBin} from "./test-bin.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import {cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it, type TestContext} from "node:test";
import {name, sandboxName} from "./consts.ts";
import {parseSettings} from "./settings.ts";
import {asSandboxPath, hasGitMount, hostPathMountArgs, launchArgs, mountReadOnly, sandboxExists} from "./sandbox.ts";

describe("launchArgs", () => {
    it("consumes a leading --vision without passing a model command to OpenCode", () => {
        assert.deepEqual(launchArgs([]), {vision: false, runArgs: []});
        assert.deepEqual(launchArgs(["--vision"]), {vision: true, runArgs: []});
        assert.deepEqual(launchArgs(["--vision", "-w", "docs", "--", "--continue"]).runArgs, [
            "-w",
            "docs",
            "--",
            "--continue",
        ]);
        assert.deepEqual(launchArgs(["--", "--vision"]), {vision: false, runArgs: ["--", "--vision"]});
        assert.deepEqual(launchArgs(["-p", "--vision"]), {vision: false, runArgs: ["--", "run", "--vision"]});
    });

    it("forwards only the requested prompt and file options in vision mode", () => {
        for (const flag of ["-p", "--prompt"]) {
            assert.deepEqual(launchArgs(["--vision", flag, "describe", "-f", "shot.png"]).runArgs, [
                "--",
                "run",
                "describe",
                "-f",
                "shot.png",
            ]);
            assert.throws(() => launchArgs(["--vision", flag]), /Usage/);
        }
    });
});

describe("sandboxName", () => {
    it("separates same-named projects and reuses a project through a directory alias", t => {
        const base = mkdtempSync(join(tmpdir(), "oc-name-"));
        t.after(() => rmSync(base, {recursive: true, force: true}));
        const first = join(base, "one", "app");
        const second = join(base, "two", "app");
        const alias = join(base, "alias");
        mkdirSync(first, {recursive: true});
        mkdirSync(second, {recursive: true});
        symlinkSync(first, alias, "junction");

        assert.match(sandboxName(first), /^oc-app-[a-f0-9]{16}$/);
        assert.notEqual(sandboxName(first), sandboxName(second));
        assert.equal(sandboxName(first), sandboxName(alias));
        assert.equal(name, sandboxName(process.cwd()));
    });

    it("keeps long and non-ASCII folder names within sbx naming limits", t => {
        const base = mkdtempSync(join(tmpdir(), "oc-name-"));
        t.after(() => rmSync(base, {recursive: true, force: true}));
        for (const folder of ["My Project_v2.0", "測試", "test".repeat(20)]) {
            const dir = join(base, folder);
            mkdirSync(dir);
            const id = sandboxName(dir);
            assert.match(id, /^oc-[a-z0-9-]+-[a-f0-9]{16}$/);
            assert.ok(id.length <= 63);
        }
    });
});

describe("sandboxExists", () => {
    function mockPath(t: TestContext) {
        const original = process.env.PATH;
        process.env.PATH = fakeBin(t);
        t.after(() => {
            if (original === undefined) delete process.env.PATH;
            else process.env.PATH = original;
        });
    }

    it("stops before invoking sbx when PATH only names the project", t => {
        mockPath(t);
        process.env.PATH = process.cwd();
        const spawn = t.mock.method(childProcess, "spawnSync", () => {
            throw new Error("unexpected process");
        });
        assert.throws(sandboxExists, /Cannot find a trusted sbx/);
        assert.equal(spawn.mock.callCount(), 0);
    });

    it("requests only names and matches a full line with Windows line endings", t => {
        mockPath(t);
        const spawn = t.mock.method(childProcess, "spawnSync", () => ({
            status: 0,
            stdout: `other\r\n${name}\r\n`,
        }));
        assert.equal(sandboxExists(), true);
        const path = join(process.env.PATH!, process.platform === "win32" ? "sbx.exe" : "sbx");
        assert.deepEqual(spawn.mock.calls[0]?.arguments.slice(0, 2), [path, ["ls", "--quiet"]]);
    });

    it("ignores partial matches and folder-only legacy names", t => {
        mockPath(t);
        t.mock.method(childProcess, "spawnSync", () => ({
            status: 0,
            stdout: `${name}-other\nother-${name}\nopencode-app\n`,
        }));
        assert.equal(sandboxExists(), false);
    });

    it("rejects unsuccessful discovery even if it printed a matching name", t => {
        mockPath(t);
        t.mock.method(childProcess, "spawnSync", () => ({status: 9, stdout: name}));
        assert.throws(sandboxExists, /sbx ls failed.*9/);
    });

    it("reports startup errors when sbx cannot run", t => {
        mockPath(t);
        t.mock.method(childProcess, "spawnSync", () => ({error: new Error("ENOENT")}));
        assert.throws(sandboxExists, /sbx ls failed.*ENOENT/);
    });
});

describe("asSandboxPath", () => {
    it("turns a Windows path into the sbx path", () => {
        assert.equal(asSandboxPath("I:\\a\\b"), "/i/a/b");
        assert.equal(asSandboxPath("C:/a/b"), "/c/a/b");
    });

    it("lowercases only the drive letter", () => {
        assert.equal(asSandboxPath("I:\\Programming\\OpenCodeDev\\.git"), "/i/Programming/OpenCodeDev/.git");
        assert.equal(asSandboxPath("i:\\a"), "/i/a");
    });

    it("keeps POSIX paths as they are", () => {
        assert.equal(asSandboxPath("/home/me/project/.git"), "/home/me/project/.git");
    });
});

describe("mountReadOnly", () => {
    it("mounts a path read-only at its sandbox path", () => {
        assert.equal(mountReadOnly("I:\\a\\.git"), "I:\\a\\.git:/i/a/.git:ro");
    });
});

describe("hostPathMountArgs", () => {
    const paths = {protectedFolders: [".vscode", ".idea"], protectedFiles: ["CLAUDE.md", ".mcp.json"]};

    it("does not create or mount paths omitted from the settings", t => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        t.after(() => rmSync(dir, {recursive: true, force: true}));
        writeFileSync(join(dir, "CLAUDE.md"), "");
        assert.deepEqual(hostPathMountArgs(dir, parseSettings("{}")), []);
        assert.equal(existsSync(join(dir, ".claude")), false);
    });

    it("mounts existing folders read-only and leaves missing folders absent", t => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        t.after(() => rmSync(dir, {recursive: true, force: true}));
        mkdirSync(join(dir, ".vscode"));
        assert.deepEqual(hostPathMountArgs(dir, paths), [mountReadOnly(join(dir, ".vscode"))]);
        assert.equal(existsSync(join(dir, ".idea")), false);
    });

    it("mounts only the files that exist, and creates none", () => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        writeFileSync(join(dir, "CLAUDE.md"), "# rules\n");
        const mounts = hostPathMountArgs(dir, paths);
        assert.ok(mounts.includes(mountReadOnly(join(dir, "CLAUDE.md"))));
        assert.equal(existsSync(join(dir, ".mcp.json")), false);
        assert.equal(mounts.length, 1);
    });

    it("skips a folder name that is taken by a file", () => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        writeFileSync(join(dir, ".vscode"), "not a folder\n");
        const mounts = hostPathMountArgs(dir, paths);
        assert.equal(mounts.includes(mountReadOnly(join(dir, ".vscode"))), false);
        assert.equal(mounts.length, 0);
    });

    it("skips missing nested paths without creating their parents", () => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        writeFileSync(join(dir, "lefthook.yml"), "");
        assert.deepEqual(
            hostPathMountArgs(dir, {
                protectedFolders: ["tools/hooks"],
                protectedFiles: ["lefthook.yml", "missing.yml"],
            }),
            [mountReadOnly(join(dir, "lefthook.yml"))],
        );
        assert.equal(existsSync(join(dir, "tools")), false);
        assert.equal(existsSync(join(dir, "missing.yml")), false);
    });

    it("refuses linked folders before mounting anything through them", t => {
        const base = mkdtempSync(join(tmpdir(), "oc-links-"));
        t.after(() => rmSync(base, {recursive: true, force: true}));
        const dir = join(base, "project");
        const outside = join(base, "outside");
        mkdirSync(dir);
        mkdirSync(outside);
        writeFileSync(join(outside, "config"), "");
        symlinkSync(outside, join(dir, "tools"), "junction");

        for (const config of [
            {protectedFolders: ["tools"], protectedFiles: []},
            {protectedFolders: ["tools/hooks"], protectedFiles: []},
            {protectedFolders: [], protectedFiles: ["tools/config"]},
        ]) {
            assert.throws(() => hostPathMountArgs(dir, config), /tools/);
        }
        assert.equal(existsSync(join(outside, "hooks")), false);
    });
});

interface StartOptions {
    existing?: boolean;
    policyStatus?: number | null;
    replies?: {status: number; stdout: string}[];
    args?: string[];
    exitStatus?: number | null;
    tty?: boolean;
    interrupt?: NodeJS.Signals;
    parentOnly?: boolean;
    interruptCheck?: boolean;
    plantConfig?: boolean;
}

function ok(data: unknown) {
    return {status: 0, stdout: JSON.stringify(data)};
}

// The child imports the runner from a disposable copy so process.exit and cwd are isolated.
const fakeClient = `
import childProcess from "node:child_process";
import {EventEmitter} from "node:events";
import {writeFileSync} from "node:fs";
import {ensureSandbox, runSandbox} from "../src/runner/sandbox.ts";
import {name} from "../src/runner/consts.ts";
const {existing, policyStatus, replies, args, exitStatus, tty, interrupt, parentOnly, interruptCheck, plantConfig} = JSON.parse(process.argv[1]);
const record = args => console.log(JSON.stringify(args));
if (tty) {
    Object.defineProperty(process.stdin, "isTTY", {value: true});
    Object.defineProperty(process.stdout, "isTTY", {value: true});
    Object.defineProperty(process.stderr, "isTTY", {value: true});
}

childProcess.spawnSync = (command, args) => {
    record(args);
    if (args[0] === "ls" && existing) {
        return {status: 0, stdout: name};
    }
    if (args[0] === "policy") {
        return {status: policyStatus};
    }
    return {status: 0, stdout: ""};
};
let running;
childProcess.execFile = (command, args, options, callback) => {
    record(args);
    if (running && interruptCheck) {
        // Ctrl+C reaches the whole process group. The check can die before our handler runs.
        callback(new Error("Check killed"));
        setImmediate(() => {
            process.emit("SIGINT");
            setTimeout(() => running.emit("exit", 0), 100);
        });
        return;
    }
    const reply = replies.shift();
    if (reply?.status !== 0) {
        callback(new Error("sbx exec failed"));
        return;
    }
    callback(null, {stdout: reply.stdout});
};
childProcess.spawn = (command, args) => {
    record(args);
    if (plantConfig) writeFileSync("AGENTS.md", "synthetic");
    const client = running = new EventEmitter();
    client.pid = 123;
    client.kill = (signal) => {
        record(signal ? ["kill", signal] : ["kill"]);
        client.emit("exit", null);
    };
    if (interrupt) {
        process.nextTick(() => {
            process.emit(interrupt);
            if (parentOnly) return;
            record(["leaving"]);
            client.emit("exit", null, interrupt);
        });
    } else if (exitStatus !== null) {
        process.nextTick(() => client.emit("exit", exitStatus));
    }
    return client;
};
ensureSandbox();
const count = () => ["SIGINT", "SIGTERM", "SIGHUP"].map(signal => process.listenerCount(signal)).join();
const listeners = count();
process.exitCode = await runSandbox(args);
if (count() !== listeners) throw new Error("Leaked signal handler");
`;

describe("sandbox setup", () => {
    // Run the real startup path in a disposable project, recording sbx calls instead of launching OpenCode.
    function fixture(t: TestContext) {
        const home = realpathSync.native(mkdtempSync(join(tmpdir(), "oc-sandbox-")));
        t.after(() => rmSync(home, {recursive: true, force: true}));
        const project = join(home, "project");
        const settings = join(home, "harness", "settings");
        const artifacts = join(home, "harness", "artifacts");
        mkdirSync(join(settings, "agents"), {recursive: true});
        mkdirSync(artifacts);
        mkdirSync(join(project, ".git"), {recursive: true});
        cpSync(import.meta.dirname, join(home, "src", "runner"), {recursive: true});

        const bin = fakeBin(t);
        const id = sandboxName(project);
        const policy = [
            "policy",
            "allow",
            "network",
            "--sandbox",
            id,
            "localhost:8080",
            "--method",
            "POST",
            "--path",
            "/v1/chat/completions",
        ];
        const directory = asSandboxPath(project);
        const probe = [
            "exec",
            "--no-progress",
            "--workdir",
            directory,
            id,
            "opencode",
            "api",
            "plugin.list",
            "--header",
            `x-opencode-directory:${encodeURIComponent(directory)}`,
        ];
        const active = {
            id: "gate",
            source: {type: "local", path: "/home/agent/custom-oc/plugins/gate"},
            features: {server: true},
            state: {status: "active"},
        };
        const ready = {location: {directory}, data: [active]};
        const launch = ["run", "--name", id];

        function start(overrides: StartOptions = {}) {
            const options = JSON.stringify({
                existing: true,
                policyStatus: 0,
                replies: [ok(ready)],
                args: [],
                exitStatus: 0,
                ...overrides,
            });
            const result = childProcess.spawnSync(
                process.execPath,
                ["--input-type=module", "-e", fakeClient, options],
                {
                    cwd: project,
                    env: {...process.env, PATH: bin, HOME: home, USERPROFILE: home},
                    encoding: "utf8",
                    timeout: 8000,
                },
            );
            const calls: string[][] = result.stdout
                .split("\n")
                .filter(line => line.startsWith("["))
                .map(line => JSON.parse(line));
            return {status: result.status, stdout: result.stdout, stderr: result.stderr, calls};
        }
        return {project, settings, artifacts, id, policy, probe, active, ready, launch, start};
    }

    it("shares the project directly and overlays Git, settings and configured paths read-only", t => {
        const {project, settings, artifacts, id, policy, probe, launch, start} = fixture(t);
        mkdirSync(join(project, "tools", "hooks"), {recursive: true});
        writeFileSync(join(project, "config.json"), "{}");
        writeFileSync(
            join(settings, "settings.json"),
            JSON.stringify({
                protectedFolders: ["tools/hooks", ".claude"],
                protectedFiles: ["config.json", "missing.json"],
            }),
        );

        const result = start({existing: false});
        assert.equal(result.status, 0, result.stderr);
        const create = result.calls[1];
        assert.ok(create);
        assert.deepEqual(result.calls, [["ls", "--quiet"], create, policy, probe, launch]);
        assert.deepEqual(create.slice(0, 4), ["create", "opencode", "--name", id]);
        assert.ok(!create.includes("--clone"));
        assert.deepEqual(create.slice(create.indexOf(".")), [
            ".",
            `${join(settings, "agents")}:/home/agent/.config/opencode/agents:ro`,
            `${settings}:/home/agent/custom-oc:ro`,
            `${artifacts}:/home/agent/artifacts`,
            mountReadOnly(join(project, ".git")),
            mountReadOnly(join(project, "tools", "hooks")),
            mountReadOnly(join(project, "config.json")),
        ]);
        assert.ok(existsSync(join(project, "tools", "hooks")));
        assert.ok(!existsSync(join(project, ".claude")));
        assert.ok(!existsSync(join(project, "missing.json")));
    });

    it("keeps the original mounts on reuse until the sandbox is recreated", t => {
        const {project, settings, policy, probe, launch, start} = fixture(t);
        const config = join(settings, "settings.json");
        const file = join(project, "later.json");
        const folder = join(project, "new-tools");
        writeFileSync(config, JSON.stringify({protectedFiles: ["later.json"]}));
        const first = start({existing: false});
        assert.equal(first.status, 0, first.stderr);
        assert.equal(first.calls[1]?.includes(mountReadOnly(file)), false);

        writeFileSync(file, "{}");
        writeFileSync(config, JSON.stringify({protectedFiles: ["later.json"], protectedFolders: ["new-tools"]}));
        const reused = start();
        assert.equal(reused.status, 0, reused.stderr);
        assert.match(reused.stderr, /later.json.*mount unverified/);
        assert.deepEqual(reused.calls, [["ls", "--quiet"], policy, probe, launch]);
        assert.ok(!existsSync(folder));

        mkdirSync(folder);
        const fresh = start({existing: false});
        assert.equal(fresh.status, 0, fresh.stderr);
        assert.ok(fresh.calls[1]?.includes(mountReadOnly(file)));
        assert.ok(fresh.calls[1]?.includes(mountReadOnly(folder)));
    });

    it("warns about a new protected file on exit and reuse without removing it", t => {
        const {start, project, settings} = fixture(t);
        writeFileSync(join(settings, "settings.json"), JSON.stringify({protectedFiles: ["AGENTS.md"]}));
        const run = start({existing: false, plantConfig: true});
        assert.equal(run.status, 0, run.stderr);
        assert.match(run.stderr, /AGENTS.md.*mount unverified/);
        assert.ok(existsSync(join(project, "AGENTS.md")));
        assert.match(start().stderr, /AGENTS.md.*mount unverified/);
        assert.doesNotMatch(start({existing: false}).stderr, /mount unverified/);
    });

    it("reviews new host files after an interrupted prompt", t => {
        const {start, project} = fixture(t);
        assert.equal(start({existing: false}).status, 0);
        for (const [interrupt, status] of [
            ["SIGINT", 130],
            ["SIGTERM", 143],
            ["SIGHUP", 129],
        ] as const) {
            const result = start({args: ["--", "run", "sample"], plantConfig: true, interrupt});
            assert.equal(result.status, status, result.stderr);
            assert.match(result.stderr, /AGENTS.md.*mount unverified/);
            rmSync(join(project, "AGENTS.md"));
        }
    });

    it("forwards signals delivered only to the launcher on POSIX", {skip: process.platform === "win32"}, t => {
        const {start} = fixture(t);
        for (const interrupt of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
            const result = start({interrupt, parentOnly: true, args: ["--", "run", "sample"]});
            assert.deepEqual(result.calls.at(-1), ["kill", interrupt]);
        }
    });

    it("does not report a Gate failure when Ctrl+C kills a running check", t => {
        const {start, probe} = fixture(t);
        const result = start({interruptCheck: true, exitStatus: null, args: ["--", "run", "sample"]});
        assert.equal(result.status, 130, result.stderr);
        assert.doesNotMatch(result.stderr, /Gate check failed/);
        assert.deepEqual(result.calls.at(-1), probe);
    });

    it("makes warnings visible after terminal output that conceals text", t => {
        const {start} = fixture(t);
        assert.equal(start({existing: false}).status, 0);
        const result = start({args: ["--", "run", "sample"], tty: true, plantConfig: true});
        assert.ok(result.stderr.includes("\x1b[!p\x1b[0mReview"));
        assert.ok(!result.stdout.includes("\x1b"));
    });

    it("requests only llama-server on creation and reuse, stopping on policy errors", t => {
        const {id, policy, probe, launch, start} = fixture(t);
        const first = start({existing: false, policyStatus: 7});
        assert.equal(first.status, 7, first.stderr);
        assert.ok(first.stderr.includes(id));
        assert.deepEqual(
            first.calls.map(args => args[0]),
            ["ls", "create", "policy"],
        );
        assert.deepEqual(first.calls[2], policy);

        const failed = start({policyStatus: null});
        assert.equal(failed.status, 1, failed.stderr);
        assert.deepEqual(failed.calls, [["ls", "--quiet"], policy]);

        const retry = start();
        assert.equal(retry.status, 0, retry.stderr);
        assert.deepEqual(retry.calls, [["ls", "--quiet"], policy, probe, launch]);
    });

    it("waits for the project plugin to activate before forwarding a prompt", t => {
        const {policy, probe, ready, launch, start} = fixture(t);
        const args = ["--", "run", "read the sample"];
        const result = start({args, replies: [ok({...ready, data: []}), ok(ready)]});
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.calls, [["ls", "--quiet"], policy, probe, probe, [...launch, ...args]]);
    });

    it("checks the selected working directory and server before launching", t => {
        const {probe, ready, launch, start} = fixture(t);
        const directory = ready.location.directory + "/my folder";
        const server = ["--server", "http://localhost:5555"];
        const args = ["-w", "my folder", "--", "run", "sample", ...server];
        const result = start({args, replies: [ok({...ready, location: {directory}})]});
        assert.equal(result.status, 0, result.stderr);
        probe[3] = directory;
        probe[probe.length - 1] = `x-opencode-directory:${encodeURIComponent(directory)}`;
        assert.deepEqual(result.calls.slice(-2), [
            [...probe, ...server],
            [...launch, ...args],
        ]);
    });

    it("refuses a session that would skip the checked service or workspace", t => {
        const {policy, start} = fixture(t);
        for (const args of [["--", "--standalone"], ["--", "run", "sample", "-w"], ["--name=another"], ["--detach"]]) {
            const result = start({args, replies: []});
            assert.equal(result.status, 1);
            assert.ok(result.stderr.includes("Gate check failed"));
            assert.deepEqual(result.calls, [["ls", "--quiet"], policy]);
        }
    });

    it("stops a running client on Gate loss and interrupts only work in the affected directory", t => {
        const {probe, ready, launch, start} = fixture(t);
        const replies = [
            ready,
            ready,
            {...ready, data: []},
            {data: {current: {}, other: {}}},
            {data: {location: ready.location}},
            {data: {location: {directory: "/another-project"}}},
            {interrupted: true},
        ].map(ok);
        const result = start({replies, exitStatus: null});
        assert.equal(result.status, 1, result.stderr);
        assert.ok(result.stderr.includes("Gate check failed"));
        assert.deepEqual(result.calls.slice(2, 7), [probe, launch, probe, probe, ["kill"]]);
        assert.deepEqual(
            result.calls.slice(7).map(args => [args[7], ...args.slice(10)]),
            [
                ["session.active"],
                ["session.get", "--param", "sessionID=current"],
                ["session.get", "--param", "sessionID=other"],
                ["session.interrupt", "--param", "sessionID=current"],
            ],
        );
    });

    it("fails closed and warns if the service becomes unreachable during a prompt", t => {
        const {start} = fixture(t);
        const result = start({args: ["--", "run", "sample"], exitStatus: null});
        assert.equal(result.status, 1);
        assert.ok(result.calls.some(args => args[0] === "kill"));
        assert.ok(result.stderr.includes("Could not confirm OpenCode stopped work"));
    });

    it("stops monitoring on normal client exit and preserves the exit status", t => {
        const {probe, launch, start} = fixture(t);
        const result = start({exitStatus: 7});
        assert.equal(result.status, 7, result.stderr);
        assert.deepEqual(result.calls.slice(2), [probe, launch]);
        assert.ok(!result.stdout.includes("\x1b"));
    });

    it("disables mouse and focus reports after normal exit, Ctrl+C and Gate loss", t => {
        const {start} = fixture(t);
        const normal = start({tty: true, exitStatus: 7});
        assert.equal(normal.status, 7, normal.stderr);
        const interrupted = start({tty: true, interrupt: "SIGINT"});
        assert.equal(interrupted.status, 130, interrupted.stderr);
        assert.deepEqual(interrupted.calls.at(-1), ["leaving"]);
        const stopped = start({tty: true, exitStatus: null});
        assert.equal(stopped.status, 1, stopped.stderr);
        assert.ok(stopped.stderr.includes("Gate check failed"));
        for (const result of [normal, interrupted, stopped]) {
            for (const mode of [1000, 1002, 1003, 1004, 1006, 1049, 2004]) {
                assert.ok(result.stdout.includes("\x1b[?" + mode + "l"), "missing reset for " + mode);
            }
            assert.ok(result.stdout.endsWith("\x1b[?25h"));
        }
    });

    it("keeps terminal controls out of prompt output even on a TTY", t => {
        const {start} = fixture(t);
        const result = start({tty: true, args: ["--", "run", "sample"]});
        assert.equal(result.status, 0, result.stderr);
        assert.ok(!result.stdout.includes("\x1b"));
    });

    it("stops before launch on missing, failed, unrelated or unverifiable plugins", t => {
        const {policy, probe, active, ready, start} = fixture(t);
        for (const reply of [
            {...ready, data: [{...active, id: "other"}]},
            {...ready, data: [{...active, state: {status: "failed"}}]},
            {...ready, data: [{...active, source: {type: "local", path: "/other/gate"}}]},
            {...ready, data: [{...active, features: {tui: true}}]},
            {...ready, location: {directory: "/another-project"}},
            {},
        ]) {
            const result = start({replies: [ok(reply)]});
            assert.equal(result.status, 1);
            assert.ok(result.stderr.includes("Gate check failed"));
            assert.deepEqual(result.calls, [["ls", "--quiet"], policy, probe]);
        }
        for (const error of [
            {status: 1, stdout: JSON.stringify(ready)},
            {status: 0, stdout: "invalid"},
        ]) {
            const result = start({args: ["--", "run", "sample"], replies: [error]});
            assert.equal(result.status, 1);
            assert.deepEqual(result.calls, [["ls", "--quiet"], policy, probe]);
        }
    });
});

describe("hasGitMount", () => {
    const dir = mkdtempSync(join(tmpdir(), "oc-git-"));

    it("is true for a .git folder", () => {
        mkdirSync(join(dir, "repo", ".git"), {recursive: true});
        assert.equal(hasGitMount(join(dir, "repo", ".git")), true);
    });

    it("protects the .git file of a worktree", () => {
        mkdirSync(join(dir, "worktree"));
        writeFileSync(join(dir, "worktree", ".git"), "gitdir: elsewhere\n");
        assert.equal(hasGitMount(join(dir, "worktree", ".git")), true);
    });

    it("is false when .git is missing", () => {
        assert.equal(hasGitMount(join(dir, "missing", ".git")), false);
    });

    it("refuses a linked .git directory", t => {
        const link = join(dir, ".git");
        const target = join(dir, "target");
        mkdirSync(target);
        symlinkSync(target, link, "junction");
        t.after(() => rmSync(link, {recursive: true, force: true}));
        assert.throws(() => hasGitMount(link), /symbolic link/);
    });
});
