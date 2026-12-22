// Tests for sandbox helpers. Run with `node --test src/runner/sandbox.spec.ts`.

import assert from "node:assert/strict";
import childProcess from "node:child_process";
import {cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it, type TestContext} from "node:test";
import {name, sandboxName} from "./consts.ts";
import {parseSettings} from "./settings.ts";
import {asSandboxPath, hasGitMount, hostPathMountArgs, mountReadOnly, sandboxExists} from "./sandbox.ts";

describe("sandboxName", () => {
    it("separates same-named projects and reuses a project through a directory alias", (t) => {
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

    it("keeps long and non-ASCII folder names within sbx naming limits", (t) => {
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
    it("requests only names and matches a full line with Windows line endings", (t) => {
        const spawn = t.mock.method(childProcess, "spawnSync", () => ({
            status: 0, stdout: `other\r\n${name}\r\n`,
        }));
        assert.equal(sandboxExists(), true);
        assert.deepEqual(spawn.mock.calls[0]?.arguments.slice(0, 2), ["sbx", ["ls", "--quiet"]]);
    });

    it("ignores partial matches and folder-only legacy names", (t) => {
        t.mock.method(childProcess, "spawnSync", () => ({
            status: 0, stdout: `${name}-other\nother-${name}\nopencode-app\n`,
        }));
        assert.equal(sandboxExists(), false);
    });

    it("rejects unsuccessful discovery even if it printed a matching name", (t) => {
        t.mock.method(childProcess, "spawnSync", () => ({status: 9, stdout: name}));
        assert.throws(sandboxExists, /sbx ls failed.*9/);
    });

    it("reports startup errors when sbx cannot run", (t) => {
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

    it("does not create or mount paths omitted from the settings", (t) => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        t.after(() => rmSync(dir, {recursive: true, force: true}));
        writeFileSync(join(dir, "CLAUDE.md"), "");
        assert.deepEqual(hostPathMountArgs(dir, parseSettings("{}")), []);
        assert.equal(existsSync(join(dir, ".claude")), false);
    });

    it("creates missing folders and mounts each of them read-only", () => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        const mounts = hostPathMountArgs(dir, paths);
        for (const folder of paths.protectedFolders) {
            assert.ok(existsSync(join(dir, folder)), `${folder} was not created`);
            assert.ok(mounts.includes(mountReadOnly(join(dir, folder))), `${folder} is not mounted`);
        }
    });

    it("mounts only the files that exist, and creates none", () => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        writeFileSync(join(dir, "CLAUDE.md"), "# rules\n");
        const mounts = hostPathMountArgs(dir, paths);
        assert.ok(mounts.includes(mountReadOnly(join(dir, "CLAUDE.md"))));
        assert.equal(existsSync(join(dir, ".mcp.json")), false);
        assert.equal(mounts.length, paths.protectedFolders.length + 1);
    });

    it("skips a folder name that is taken by a file", () => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        writeFileSync(join(dir, ".vscode"), "not a folder\n");
        const mounts = hostPathMountArgs(dir, paths);
        assert.equal(mounts.includes(mountReadOnly(join(dir, ".vscode"))), false);
        assert.equal(mounts.length, paths.protectedFolders.length - 1);
    });

    it("mounts nested paths, creating only the folders", () => {
        const dir = mkdtempSync(join(tmpdir(), "oc-host-"));
        writeFileSync(join(dir, "lefthook.yml"), "");
        assert.deepEqual(hostPathMountArgs(dir, {
            protectedFolders: ["tools/hooks"], protectedFiles: ["lefthook.yml", "missing.yml"],
        }), [mountReadOnly(join(dir, "tools/hooks")), mountReadOnly(join(dir, "lefthook.yml"))]);
        assert.ok(existsSync(join(dir, "tools/hooks")));
        assert.equal(existsSync(join(dir, "missing.yml")), false);
    });

    it("refuses linked folders before creating or mounting anything through them", (t) => {
        const base = mkdtempSync(join(tmpdir(), "oc-links-"));
        t.after(() => rmSync(base, {recursive: true, force: true}));
        const dir = join(base, "project");
        const outside = join(base, "outside");
        mkdirSync(dir);
        mkdirSync(outside);
        writeFileSync(join(outside, "config"), "");
        symlinkSync(outside, join(dir, "tools"), "junction");

        for (const paths of [
            {protectedFolders: ["tools"], protectedFiles: []},
            {protectedFolders: ["tools/hooks"], protectedFiles: []},
            {protectedFolders: [], protectedFiles: ["tools/config"]},
        ]) assert.throws(() => hostPathMountArgs(dir, paths), /tools/);
        assert.equal(existsSync(join(outside, "hooks")), false);
    });
});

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

        const id = sandboxName(project);
        const policy = ["policy", "allow", "network", "--sandbox", id, "localhost:8080"];
        const launch = ["run", "--name", id];
        function start(existing: boolean, policyStatus: number | null = 0) {
            const code = `
                import childProcess from "node:child_process";
                import {ensureSandbox, runSandbox} from "../src/runner/sandbox.ts";
                import {name} from "../src/runner/consts.ts";
                childProcess.spawnSync = (command, args) => {
                    console.log(JSON.stringify(args));
                    if (args[0] === "ls" && ${existing}) {
                        return {status: 0, stdout: name};
                    }
                    if (args[0] === "policy") {
                        return {status: ${policyStatus}};
                    }
                    return {status: 0, stdout: ""};
                };
                ensureSandbox();
                runSandbox([]);
            `;
            const result = childProcess.spawnSync(process.execPath, ["--input-type=module", "-e", code], {
                cwd: project, env: {...process.env, HOME: home, USERPROFILE: home}, encoding: "utf8",
            });
            const calls: string[][] = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
            return {status: result.status, stderr: result.stderr, calls};
        }
        return {project, settings, artifacts, id, policy, launch, start};
    }

    it("shares the project directly and overlays Git, settings and configured paths read-only", (t) => {
        const {project, settings, artifacts, id, policy, launch, start} = fixture(t);
        writeFileSync(join(project, "config.json"), "{}");
        writeFileSync(join(settings, "settings.json"), JSON.stringify({
            protectedFolders: ["tools/hooks"], protectedFiles: ["config.json", "missing.json"],
        }));

        const result = start(false);
        assert.equal(result.status, 0, result.stderr);
        const create = result.calls[1];
        assert.ok(create);
        assert.deepEqual(result.calls, [["ls", "--quiet"], create, policy, launch]);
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
        assert.ok(!existsSync(join(project, "missing.json")));
    });

    it("keeps the original mounts on reuse until the sandbox is recreated", (t) => {
        const {project, settings, policy, launch, start} = fixture(t);
        const config = join(settings, "settings.json");
        const file = join(project, "later.json");
        const folder = join(project, "new-tools");
        writeFileSync(config, JSON.stringify({protectedFiles: ["later.json"]}));
        const first = start(false);
        assert.equal(first.status, 0, first.stderr);
        assert.equal(first.calls[1]?.includes(mountReadOnly(file)), false);

        writeFileSync(file, "{}");
        writeFileSync(config, JSON.stringify({protectedFiles: ["later.json"], protectedFolders: ["new-tools"]}));
        const reused = start(true);
        assert.equal(reused.status, 0, reused.stderr);
        assert.deepEqual(reused.calls, [["ls", "--quiet"], policy, launch]);
        assert.ok(!existsSync(folder));

        const fresh = start(false);
        assert.equal(fresh.status, 0, fresh.stderr);
        assert.ok(fresh.calls[1]?.includes(mountReadOnly(file)));
        assert.ok(fresh.calls[1]?.includes(mountReadOnly(folder)));
    });

    it("requests only llama-server on creation and reuse, stopping on policy errors", (t) => {
        const {id, policy, launch, start} = fixture(t);
        const first = start(false, 7);
        assert.equal(first.status, 7, first.stderr);
        assert.ok(first.stderr.includes(id));
        assert.deepEqual(first.calls.map(args => args[0]), ["ls", "create", "policy"]);
        assert.deepEqual(first.calls[2], policy);

        const failed = start(true, null);
        assert.equal(failed.status, 1, failed.stderr);
        assert.deepEqual(failed.calls, [["ls", "--quiet"], policy]);

        const retry = start(true, 0);
        assert.equal(retry.status, 0, retry.stderr);
        assert.deepEqual(retry.calls, [["ls", "--quiet"], policy, launch]);
    });
});

describe("hasGitMount", () => {
    const dir = mkdtempSync(join(tmpdir(), "oc-git-"));

    it("is true for a .git folder", () => {
        mkdirSync(join(dir, "repo", ".git"), {recursive: true});
        assert.equal(hasGitMount(join(dir, "repo", ".git")), true);
    });

    it("is false for a .git file (worktree)", () => {
        mkdirSync(join(dir, "worktree"));
        writeFileSync(join(dir, "worktree", ".git"), "gitdir: elsewhere\n");
        assert.equal(hasGitMount(join(dir, "worktree", ".git")), false);
    });

    it("is false when .git is missing", () => {
        assert.equal(hasGitMount(join(dir, "missing", ".git")), false);
    });

    it("refuses a linked .git directory", (t) => {
        const link = join(dir, ".git");
        const target = join(dir, "target");
        mkdirSync(target);
        symlinkSync(target, link, "junction");
        t.after(() => rmSync(link, {recursive: true, force: true}));
        assert.throws(() => hasGitMount(link), /symbolic link/);
    });
});
