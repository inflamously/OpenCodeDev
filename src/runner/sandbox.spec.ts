// Tests for sandbox helpers. Run with `node --test src/runner/sandbox.spec.ts`.

import assert from "node:assert/strict";
import {existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it} from "node:test";
import {name} from "./consts.ts";
import {parseSettings} from "./settings.ts";
import {asSandboxPath, hasGitMount, hostPathMountArgs, mountReadOnly, networkPolicyArgs} from "./sandbox.ts";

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

describe("networkPolicyArgs", () => {
    it("allows only the given hosts, for this sandbox only", () => {
        assert.deepEqual(networkPolicyArgs(["localhost:8080", "pypi.org"]), [
            "policy", "allow", "network", "--sandbox", name,
            "localhost:8080,pypi.org",
        ]);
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
