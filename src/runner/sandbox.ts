// sbx sandbox: create it on first run and launch it.

import childProcess from "node:child_process";
import {lstatSync, mkdirSync, type Stats} from "node:fs";
import {join, posix, win32} from "node:path";
import {artifacts, name, sandboxVenv, settings} from "./consts.ts";
import type {OcProcessInstance} from "./model.ts";
import {loadSettings, type RunnerSettings, settingsFile} from "./settings.ts";

/** Only a successful names-only listing can establish that a sandbox is missing. */
export function sandboxExists(): boolean {
    const ls = childProcess.spawnSync("sbx", ["ls", "--quiet"], {
        stdio: ["inherit", "pipe", "inherit"],
        encoding: "utf8",
    });

    if (ls.error) {
        throw new Error(`sbx ls failed: ${ls.error.message}`);
    }
    if (ls.status !== 0) {
        throw new Error(`sbx ls failed (${ls.signal ?? ls.status})`);
    }

    return ls.stdout.split("\n").some(line => line.trim() === name);
}

/**
 * Host path → the same path inside the sandbox, as sbx mounts it: `I:\a\b` → `/i/a/b`.
 * Only the drive letter is lowercased (Linux paths are case-sensitive). POSIX paths stay as they are.
 */
export function asSandboxPath(hostPath: string): string {
    const {root} = win32.parse(hostPath); // "I:\" for a drive path; win32 accepts only a letter there
    if (root.length !== 3 || root[1] !== ":") {
        return hostPath;
    }
    const parts = win32.relative(root, hostPath).split(win32.sep);
    return posix.join("/", root.charAt(0).toLowerCase(), ...parts);
}

/** Create the sbx sandbox and allow its network hosts if it does not exist yet. */
export function ensureSandbox(): void {
    const config = loadSettings(); // also when the sandbox exists, so a broken file shows up right away
    let args: string[];
    try {
        if (sandboxExists()) {
            return;
        }
        args = buildSbxArgs(config);
    } catch (e) {
        let message = e;
        if (e instanceof Error) {
            message = e.message;
        }
        console.error(`Cannot prepare sandbox ${name} with ${settingsFile}: ${message}`);
        process.exit(1);
    }
    const created = sbx(args);
    if (created.kind === 'sync' && created.status !== 0) {
        process.exit(created.status);
    }

    const policyArgs = networkPolicyArgs(config.allowedHosts);
    const allowed = sbx(policyArgs);
    if (allowed.kind === 'sync' && allowed.status !== 0) {
        console.error(`Could not set the network policy. Run it yourself: sbx ${policyArgs.join(" ")}`);
    }
}

/** sbx args that allow `hosts` for this sandbox only. */
export function networkPolicyArgs(hosts: readonly string[]): string[] {
    return ["policy", "allow", "network", "--sandbox", name, hosts.join(",")];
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
    return mountStat(gitPath)?.isDirectory() ?? false;
}

/** sbx mount spec that puts a host path read-only on top of the read/write workspace. */
export function mountReadOnly(hostPath: string): string {
    return `${hostPath}:${asSandboxPath(hostPath)}:ro`;
}

function mountStat(path: string): Stats | undefined {
    const stat = lstatSync(path, {throwIfNoEntry: false});
    if (stat?.isSymbolicLink()) {
        throw new Error(`Protected path crosses a symbolic link or junction at ${path}`);
    }
    return stat;
}

/** Check each component before mkdir or mount can follow a link outside the workspace. */
function protectedPath(dir: string, relative: string) {
    let path = dir;
    let stat: Stats | undefined;
    for (const part of relative.split("/")) {
        path = join(path, part);
        stat = mountStat(path);
    }
    return {path, stat};
}

/** The read-only `.git` mount, or none with a warning when the project has no `.git` folder. */
function gitMountArgs(): string[] {
    const gitPath = gitMountPath();
    if (hasGitMount(gitPath)) {
        return [mountReadOnly(gitPath)];
    }
    console.error(`No .git folder at ${gitPath}: not mounting it read-only.`);
    return [];
}

/**
 * Read-only mounts for the workspace paths listed in settings.json.
 * Creates missing folders in `dir`. A folder name taken by a file is skipped with a warning.
 */
export function hostPathMountArgs(
    dir: string,
    {protectedFolders, protectedFiles}: Pick<RunnerSettings, "protectedFolders" | "protectedFiles">,
): string[] {
    const mounts: string[] = [];
    for (const folder of protectedFolders) {
        const {path, stat} = protectedPath(dir, folder);

        if (stat && !stat.isDirectory()) {
            console.error(`${path} is not a folder: not mounting it read-only.`);
            continue;
        }

        if (!stat) {
            mkdirSync(path, {recursive: true});
        }

        mounts.push(mountReadOnly(path));
    }
    for (const file of protectedFiles) {
        const {path, stat} = protectedPath(dir, file);
        if (stat?.isFile()) {
            mounts.push(mountReadOnly(path));
        }
    }
    return mounts;
}

function buildSbxArgs(config: RunnerSettings): string[] {
    return [
        "create", "opencode", "--name", name,
        "-e", "OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc",
        "-e", `UV_PROJECT_ENVIRONMENT=${sandboxVenv}`, ".",
        `${join(settings, "agents")}:/home/agent/.config/opencode/agents:ro`,
        `${settings}:/home/agent/custom-oc:ro`,
        `${artifacts}:/home/agent/artifacts`,
        ...gitMountArgs(),
        ...hostPathMountArgs(process.cwd(), config),
    ]
}

/** Run the sbx CLI synchronously, inheriting stdio unless `inherit` is false. */
function sbx(args: string[], inherit = true): OcProcessInstance {
    const process = childProcess.spawnSync(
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
