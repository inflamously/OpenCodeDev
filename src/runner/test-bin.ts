// Empty placeholders only. Launcher tests intercept child process calls before execution.
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {TestContext} from "node:test";

export function fakeBin(t: TestContext) {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "oc-bin-")));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    for (const program of ["sbx", "llama-server", "nvidia-smi"]) {
        writeFileSync(join(dir, program + (process.platform === "win32" ? ".exe" : "")), "", {mode: 0o700});
    }
    return dir;
}
