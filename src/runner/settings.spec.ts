// Tests for the runner settings. Run with `node --test src/runner/settings.spec.ts`.

import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, it} from "node:test";
import {llamaHost, settings} from "./consts.ts";
import {loadSettings, parseSettings} from "./settings.ts";

const builtIn = {allowedHosts: [llamaHost], protectedFolders: [], protectedFiles: []};

describe("parseSettings", () => {
    it("uses only the configured paths and always includes llama-server", () => {
        assert.deepEqual(parseSettings(JSON.stringify({
            allowedHosts: ["proxy.golang.org", "*.example.com:443", llamaHost],
            protectedFolders: [".zed/", "./tools/hooks", ".zed"],
            protectedFiles: ["lefthook.yml", "./lefthook.yml"],
        })), {
            allowedHosts: [llamaHost, "proxy.golang.org", "*.example.com:443"],
            protectedFolders: [".zed", "tools/hooks"],
            protectedFiles: ["lefthook.yml"],
        });
    });

    it("leaves protected paths empty when lists are empty or missing", () => {
        assert.deepEqual(parseSettings("{}"), builtIn);
        assert.deepEqual(parseSettings('{"allowedHosts": [], "protectedFolders": [], "protectedFiles": []}'), builtIn);
    });

    it("rejects broken JSON, wrong types and unknown keys", () => {
        for (const text of [
            "", "{", "[]", "null", '{"allowedHosts": "pypi.org"}', '{"protectedFiles": [1]}', '{"protectedFolder": [".zed"]}',
            '{"allowedHosts": null}', '{"protectedFolders": null}', '{"protectedFiles": null}',
        ]) assert.throws(() => parseSettings(text), Error, text);
    });

    it("rejects hosts that open everything or smuggle in a second one", () => {
        for (const host of ["", "*", "**", "a.com,b.com", "a.com b.com", "https://pypi.org", "pypi.org/simple",
            "--help", "bad-.org", "pypi.org:0", "pypi.org:65536"]) {
            assert.throws(() => parseSettings(JSON.stringify({allowedHosts: [host]})), Error, host);
        }
    });

    it("rejects paths outside the project, and .git", () => {
        for (const path of ["", ".", "..", "../x", "a/../x", "a/../../x", "/etc", "C:\\x", "C:x", "a\\b",
            ".git", ".GIT/hooks", ".git./hooks", ".. /x", "a\0b"]) {
            for (const key of ["protectedFolders", "protectedFiles"]) {
                assert.throws(() => parseSettings(JSON.stringify({[key]: [path]})), Error, `${key} ${path}`);
            }
        }
    });
});

describe("loadSettings", () => {
    const dir = mkdtempSync(join(tmpdir(), "oc-settings-"));

    it("keeps only llama-server in the settings when the file is missing", () => {
        assert.deepEqual(loadSettings(join(dir, "missing.json")), builtIn);
    });

    it("respects removals when reloading the same settings file", () => {
        const file = join(dir, "editable.json");
        writeFileSync(file, JSON.stringify({protectedFolders: [".claude", ".idea"], protectedFiles: ["CLAUDE.md"]}));
        assert.deepEqual(loadSettings(file).protectedFolders, [".claude", ".idea"]);

        writeFileSync(file, JSON.stringify({protectedFolders: [".idea"], protectedFiles: []}));
        assert.deepEqual(loadSettings(file), {...builtIn, protectedFolders: [".idea"]});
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

    it("loads the tracked example with PyPI, npm and protected tool paths", () => {
        const example = loadSettings(join(settings, "settings.example.json"));
        for (const host of [llamaHost, "pypi.org", "files.pythonhosted.org", "registry.npmjs.org"]) {
            assert.ok(example.allowedHosts.includes(host), host);
        }
        assert.ok(example.protectedFolders.includes(".vscode"));
        assert.ok(example.protectedFiles.includes("opencode.json"));
    });
});
