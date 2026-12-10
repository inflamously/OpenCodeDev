// sbx sandbox: create it on first run and launch it.

import {spawnSync} from "node:child_process";
import {statSync} from "node:fs";
import {join, posix, win32} from "node:path";
import {artifacts, name, port, settings} from "./consts.ts";
import type {OcProcessInstance} from "./model.ts";

function testSbxInstance() {
    const ls = spawnSync("sbx", ["ls"], {
        stdio: ["inherit", "pipe", "inherit"],
    })

    if (ls.error) {
        console.error(`Failed to run sbx: ${ls.error.message}`);
        process.exit(1);
    }

    return String(ls.stdout).includes(name);
}

/**
 * Host path → the same path inside the sandbox, as sbx mounts it: `I:\a\b` → `/i/a/b`.
 * Only the drive letter is lowercased (Linux paths are case-sensitive). POSIX paths stay as they are.
 */
export function asSandboxPath(hostPath: string): string {
    const {root} = win32.parse(hostPath); // "I:\" for a drive path; win32 accepts only a letter there
    if (root.length !== 3 || root[1] !== ":") return hostPath;
    const parts = win32.relative(root, hostPath).split(win32.sep);
    return posix.join("/", root[0].toLowerCase(), ...parts);
}

/** Create the sbx sandbox and allow the model port if it does not exist yet. */
export function ensureSandbox(): void {
    if (!testSbxInstance()) {
        const created = sbx(buildSbxArgs());
        if (created.kind === 'sync' && created.status !== 0) process.exit(created.status);

        sbx(["policy", "allow", "network", "--sandbox", name, `localhost:${port}`]);
    }
}

/** Run the sandbox with extra `sbx run` args; the result's status is its exit code. */
export function runSandbox(args: string[]) {
    return sbx(["run", "--name", name, ...args]);
}

/**
 * `oc -p <prompt> [opencode run flags...]`: map to `sbx run ... -- run <prompt> ...` so OpenCode
 * answers without the TUI. Returns undefined when the args are not a prompt run.
 */
export function promptArgs(args: string[]): string[] | undefined {
    if (args[0] !== "-p" && args[0] !== "--prompt") return undefined;
    if (!args[1]) {
        console.error('Usage: oc -p "<prompt>" [opencode run flags...]');
        process.exit(1);
    }
    return ["--", "run", ...args.slice(1)];
}

/** `.git` of the project folder (the workspace). */
export function gitMountPath(): string {
    return join(process.cwd(), ".git");
}

/** True only for a `.git` folder: a missing `.git` or a `.git` file (worktree) has nothing to mount. */
export function hasGitMount(gitPath: string): boolean {
    return statSync(gitPath, {throwIfNoEntry: false})?.isDirectory() ?? false;
}

/** sbx mount spec that puts `.git` read-only on top of the read/write workspace. */
export function mountGit(gitPath: string): string {
    return `${gitPath}:${asSandboxPath(gitPath)}:ro`;
}

/** The read-only `.git` mount, or none with a warning when the project has no `.git` folder. */
function gitMountArgs(): string[] {
    const gitPath = gitMountPath();
    if (hasGitMount(gitPath)) return [mountGit(gitPath)];
    console.error(`No .git folder at ${gitPath}: not mounting it read-only.`);
    return [];
}

function buildSbxArgs(): string[] {
    return [
        "create", "opencode", "--name", name,
        "-e", "OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc", ".",
        `${join(settings, "agents")}:/home/agent/.config/opencode/agents:ro`,
        `${settings}:/home/agent/custom-oc:ro`,
        `${artifacts}:/home/agent/artifacts`,
        ...gitMountArgs(),
    ]
}

/** Run the sbx CLI synchronously, inheriting stdio unless `inherit` is false. */
function sbx(args: string[], inherit = true): OcProcessInstance {
    const process = spawnSync(
        "sbx",
        args,
        {stdio: inherit ? "inherit" : ["inherit", "pipe", "inherit"], encoding: "utf8"}
    );

    return {
        kind: 'sync',
        process,
        pid: process.pid,
        status: process.status ?? 1
    }
}
