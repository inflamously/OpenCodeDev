// Tests for sandbox helpers. Run with `node --test src/runner/sandbox.spec.ts`.

import assert from "node:assert/strict";
import {mkdirSync, mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it} from "node:test";
import {asSandboxPath, hasGitMount, mountGit} from "./sandbox.ts";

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

describe("mountGit", () => {
    it("mounts .git read-only at its sandbox path", () => {
        assert.equal(mountGit("I:\\a\\.git"), "I:\\a\\.git:/i/a/.git:ro");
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
});
