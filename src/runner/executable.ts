// Windows can search the current project before PATH when given a bare name.
// Supply only canonical, absolute executables from outside sandbox-writable directories.
import {accessSync, constants, realpathSync, statSync} from "node:fs";
import {delimiter, dirname, isAbsolute, join, relative, sep} from "node:path";
import {artifacts} from "./consts.ts";

// Second layer for programs that start helpers by bare name themselves. Children inherit it.
process.env.NoDefaultCurrentDirectoryInExePath = "1";

type Program = "sbx" | "llama-server" | "nvidia-smi";

function inside(base: string, file: string): boolean {
    const path = relative(base, file);
    return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export function findExecutable(program: Program, searchPath = process.env.PATH ?? "", workspace = process.cwd()) {
    const blocked = [realpathSync.native(workspace), artifacts];
    if (statSync(artifacts, {throwIfNoEntry: false})) blocked.push(realpathSync.native(artifacts));
    const windows = process.platform === "win32";
    const filename = windows ? program + ".exe" : program;
    for (const entry of searchPath.split(delimiter)) {
        const dir = entry.replace(/^"(.*)"$/, "$1");
        // A rooted Windows path without a drive still depends on the current drive.
        if (!isAbsolute(dir) || (windows && !/^[a-z]:[\\/]/i.test(dir))) continue;
        const candidate = join(dir, filename);
        if (blocked.some(base => inside(base, candidate))) continue;
        try {
            const file = realpathSync.native(candidate);
            if (blocked.some(base => inside(base, file))) continue;
            if (windows && !file.toLowerCase().endsWith(".exe")) continue;
            if (!statSync(file).isFile()) continue;
            accessSync(file, constants.X_OK);
            return file;
        } catch {
            // Missing or inaccessible PATH entry. Keep looking, never fall back to the bare name.
        }
    }
    return undefined;
}

/**
 * Some programs also load libraries from their working directory. Official llama.cpp builds load
 * every matching ggml-*.dll there. Never start them in the sandbox-writable project.
 */
export function trustedCwd(file: string): string {
    return dirname(file);
}

export function executable(program: Program): string {
    const file = findExecutable(program);
    if (!file) {
        throw new Error(`Cannot find a trusted ${program}. Install it on an absolute PATH outside the workspace.`);
    }
    return file;
}
