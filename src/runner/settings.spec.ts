// Tests for the runner settings. Run with `node --test src/runner/settings.spec.ts`.

import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it} from "node:test";
import {settings} from "./consts.ts";
import {loadSettings, parseSettings} from "./settings.ts";

const empty = {protectedFolders: [], protectedFiles: []};

describe("parseSettings", () => {
    it("normalizes and deduplicates protected paths", () => {
        assert.deepEqual(
            parseSettings(
                JSON.stringify({
                    protectedFolders: [".zed/", "./tools/hooks", ".zed"],
                    protectedFiles: ["lefthook.yml", "./lefthook.yml"],
                }),
            ),
            {
                protectedFolders: [".zed", "tools/hooks"],
                protectedFiles: ["lefthook.yml"],
            },
        );
    });

    it("leaves protected paths empty when lists are empty or missing", () => {
        assert.deepEqual(parseSettings("{}"), empty);
        assert.deepEqual(parseSettings('{"protectedFolders": [], "protectedFiles": []}'), empty);
    });

    it("rejects broken JSON and wrong types", () => {
        for (const text of [
            "",
            "{",
            "[]",
            "null",
            '{"protectedFiles": [1]}',
            '{"protectedFolders": ".zed"}',
            '{"protectedFolders": null}',
            '{"protectedFiles": null}',
        ]) {
            assert.throws(() => parseSettings(text), Error, text);
        }
    });

    it("ignores unknown keys without losing protected paths", () => {
        assert.deepEqual(parseSettings('{"extra":true,"protectedFolders":["tools"]}'), {
            protectedFolders: ["tools"],
            protectedFiles: [],
        });
    });

    it("rejects paths outside the project, and .git", () => {
        for (const path of [
            "",
            ".",
            "..",
            "../x",
            "a/../x",
            "a/../../x",
            "/etc",
            "C:\\x",
            "C:x",
            "a\\b",
            ".git",
            ".GIT/hooks",
            ".git./hooks",
            ".. /x",
            "a\0b",
        ]) {
            for (const key of ["protectedFolders", "protectedFiles"]) {
                assert.throws(() => parseSettings(JSON.stringify({[key]: [path]})), Error, `${key} ${path}`);
            }
        }
    });
});

describe("loadSettings", () => {
    const dir = mkdtempSync(join(tmpdir(), "oc-settings-"));

    it("uses empty path lists when the file is missing", () => {
        assert.deepEqual(loadSettings(join(dir, "missing.json")), empty);
    });

    it("respects removals when reloading the same settings file", () => {
        const file = join(dir, "editable.json");
        writeFileSync(file, JSON.stringify({protectedFolders: [".claude", ".idea"], protectedFiles: ["CLAUDE.md"]}));
        assert.deepEqual(loadSettings(file).protectedFolders, [".claude", ".idea"]);

        writeFileSync(file, JSON.stringify({protectedFolders: [".idea"], protectedFiles: []}));
        assert.deepEqual(loadSettings(file), {...empty, protectedFolders: [".idea"]});
    });

    it("stops with an error that names a broken file", () => {
        const file = join(dir, "broken.json");
        writeFileSync(file, "{");
        const code = `import {loadSettings} from ${JSON.stringify(new URL("./settings.ts", import.meta.url).href)};
            loadSettings(${JSON.stringify(file)}); console.log("still running");`;
        const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], {encoding: "utf8"});
        assert.equal(run.status, 1);
        assert.ok(run.stderr.includes(file));
        assert.equal(run.stdout, "");
    });

    it("loads protected tool paths from the tracked example", () => {
        const example = loadSettings(join(settings, "settings.example.json"));
        assert.ok(example.protectedFolders.includes(".vscode"));
        assert.ok(example.protectedFiles.includes("opencode.json"));
        assert.ok(example.protectedFiles.includes("AGENTS.md"));
    });
});
