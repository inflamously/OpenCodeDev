import assert from "node:assert/strict";
import {symlinkSync} from "node:fs";
import {delimiter, join} from "node:path";
import {it} from "node:test";
import {findExecutable} from "./executable.ts";
import {fakeBin} from "./test-bin.ts";

it("ignores workspace and relative PATH entries even when they come first", t => {
    const workspace = fakeBin(t);
    const trusted = fakeBin(t);
    const search = ["", ".", "bin", workspace, '"' + trusted + '"'].join(delimiter);
    for (const program of ["sbx", "llama-server", "nvidia-smi"] as const) {
        assert.equal(
            findExecutable(program, search, workspace),
            join(trusted, program + (process.platform === "win32" ? ".exe" : "")),
        );
        assert.equal(findExecutable(program, workspace, workspace), undefined);
    }
});

it("rejects a directory link into the workspace", t => {
    const workspace = fakeBin(t);
    const link = join(fakeBin(t), "linked");
    symlinkSync(workspace, link, process.platform === "win32" ? "junction" : "dir");
    assert.equal(findExecutable("sbx", link, workspace), undefined);
});
