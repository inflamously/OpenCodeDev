// sbx sandbox: create it on first run and launch it.

import childProcess from "node:child_process";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {lstatSync, readFileSync, renameSync, type Stats, writeFileSync} from "node:fs";
import {constants, homedir} from "node:os";
import {join, posix, win32} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {promisify} from "node:util";
import {artifacts, llamaHost, name, sandboxVenv, settings} from "./consts.ts";
import {executable} from "./executable.ts";
import {interruptWorkspace, monitorGate, requireGate} from "./gate.ts";
import type {OcProcessInstance} from "./model.ts";
import {loadSettings, type RunnerSettings, settingsFile} from "./settings.ts";

/** Only a successful names-only listing can establish that a sandbox is missing. */
export function sandboxExists(): boolean {
    const ls = childProcess.spawnSync(executable("sbx"), ["ls", "--quiet"], {
        stdio: ["inherit", "pipe", "inherit"],
        encoding: "utf8",
    });

    if (ls.error) {
        throw new Error(`sbx ls failed: ${ls.error.message}`);
    }
    if (ls.status !== 0) {
        throw new Error(`sbx ls failed (${ls.signal ?? ls.status})`);
    }

    return listedSandbox(ls.stdout);
}

function listedSandbox(output: string): boolean {
    return output.split("\n").some(line => line.trim() === name);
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

/** Keep health checks and the model deadline running during a slow sbx create. */
export async function prepareSandboxWhileLoading(config: RunnerSettings, signal: AbortSignal): Promise<void> {
    const exec = promisify(childProcess.execFile);
    try {
        const listing = await exec(executable("sbx"), ["ls", "--quiet"], {signal});
        if (listing.stderr) process.stderr.write(listing.stderr);
        if (listedSandbox(listing.stdout)) return;

        signal.throwIfAborted();
        // Keep setup messages separate from the client's JSON output.
        const args = buildSbxArgs(config);
        const creation = exec(executable("sbx"), args, {signal});
        creation.child?.stdin?.end();
        creation.child?.stdout?.pipe(process.stderr, {end: false});
        creation.child?.stderr?.pipe(process.stderr, {end: false});
        await creation;
        rememberMounts(args);
    } catch (e) {
        const message = e instanceof Error ? e.message : e;
        throw new Error(`Cannot prepare sandbox ${name} with ${settingsFile}: ${message}`);
    }
}

/** With a healthy server already running, prepare the sandbox directly. */
export function ensureSandbox(config = loadSettings()): void {
    if (!sandboxExists()) {
        const args = buildSbxArgs(config);
        const created = sbx(args);
        if (created.status !== 0) process.exit(created.status);
        rememberMounts(args);
    }
    allowModelAccess();
}

/** Grant access only once the server has passed its health and mode checks. */
export function allowModelAccess(): void {
    // This provider uses the OpenAI chat endpoint. Do not grant the whole port.
    const allowed = sbx([
        "policy",
        "allow",
        "network",
        "--sandbox",
        name,
        llamaHost,
        "--method",
        "POST",
        "--path",
        "/v1/chat/completions",
    ]);
    if (allowed.status !== 0) {
        console.error(`Could not allow llama-server at ${llamaHost} for ${name}.`);
        process.exit(allowed.status);
    }
}

async function stopClient(client: childProcess.ChildProcess, exited: Promise<unknown>): Promise<void> {
    client.kill();
    const force = setTimeout(() => client.kill("SIGKILL"), 1000);
    try {
        await exited;
    } finally {
        clearTimeout(force);
    }
}

// A disconnected TUI can leave mouse and focus reports flowing into the shell as keystrokes.
// Send each mode separately for terminals that only handle one DEC mode per sequence.
const restoreTerminal = [
    "\x1b[?2026l", // end synchronized output
    "\x1b[?1049l", // leave the alternate screen
    "\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l", // mouse tracking
    "\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1016l", // mouse encodings
    "\x1b[?1004l\x1b[?2004l", // focus reports and bracketed paste
    "\x1b[0m\x1b[?25h", // normal attributes and visible cursor
].join("");

async function waitForClient(
    client: childProcess.ChildProcess,
    args: string[],
    onInterrupt: () => void,
): Promise<number> {
    const exited = once(client, "exit");
    const separator = args.indexOf("--");
    const prompt = separator !== -1 && args[separator + 1] === "run";
    const interactive = !prompt && process.stdout.isTTY && process.stdin.isTTY && client.pid;

    // Stay alive for the final mount review. Console Ctrl+C can reach both processes,
    // so give sbx time to exit before forwarding it. Windows kill() is always abrupt.
    let interrupted: number | undefined;
    let forward: NodeJS.Timeout | undefined;
    let force: NodeJS.Timeout | undefined;
    const interrupt = (signal: NodeJS.Signals) => {
        if (interrupted !== undefined) return;
        interrupted = 128 + constants.signals[signal];
        onInterrupt();
        force = setTimeout(() => client.kill("SIGKILL"), 1000);
        if (process.platform === "win32") return;
        if (signal === "SIGINT") {
            forward = setTimeout(() => client.kill(signal), 250);
        } else {
            client.kill(signal);
        }
    };
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const handlers = signals.map(signal => [signal, () => interrupt(signal)] as const);
    for (const [signal, handler] of handlers) process.on(signal, handler);
    try {
        const [status] = await exited;
        return interrupted ?? status ?? 1;
    } finally {
        clearTimeout(forward);
        clearTimeout(force);
        if (interactive) {
            await new Promise<void>(resolve => process.stdout.write(restoreTerminal, () => resolve()));
        }
        for (const [signal, handler] of handlers) process.off(signal, handler);
    }
}

/** Both interactive and prompt runs must use the checked OpenCode service. */
export async function runSandbox(args: string[], config = loadSettings()): Promise<number> {
    const check = mountReview(config);
    check();
    try {
        return await runWithGate(args);
    } finally {
        check();
    }
}

async function runWithGate(args: string[]): Promise<number> {
    const target = await requireGate(asSandboxPath(process.cwd()), args);
    performance.mark("oc:gate-ready");
    const client = childProcess.spawn(executable("sbx"), ["run", "--name", name, ...args], {stdio: "inherit"});
    const controller = new AbortController();
    const exited = waitForClient(client, args, () => controller.abort());
    try {
        return await Promise.race([exited, monitorGate(target, controller.signal)]);
    } catch (error) {
        if (!client.pid) {
            throw error;
        }
        // Console Ctrl+C also kills a running check, sometimes before our own handler runs.
        if (!controller.signal.aborted) await sleep(50);
        if (controller.signal.aborted) return await exited;
        const stopped = stopClient(client, exited);
        const interrupted = interruptWorkspace(target).catch(
            failure => `Could not confirm OpenCode stopped work in ${target.directory}. ${failure}`,
        );
        // Wait for the client to restore the terminal before printing the failure.
        await stopped;
        console.error(`Gate check failed in ${name}. Stopped the OpenCode client. ${error}`);
        const warning = await interrupted;
        if (warning) {
            console.error(warning);
        }
        return 1;
    } finally {
        controller.abort();
    }
}

/**
 * `oc -p <prompt> [opencode run flags...]`: map to `sbx run ... -- run <prompt> ...` so OpenCode
 * answers without the TUI. Returns undefined when the args are not a prompt run.
 */
export function promptArgs(args: string[]): string[] | undefined {
    if (args[0] !== "-p" && args[0] !== "--prompt") {
        return undefined;
    }
    if (!args[1]) {
        throw new Error('Usage: oc [--vision] -p "<prompt>" [opencode run flags...]');
    }
    return ["--", "run", ...args.slice(1)];
}

/** Only consume a leading --vision. Keep sbx arguments before -- and OpenCode options after it. */
export function launchArgs(args: string[]) {
    const vision = args[0] === "--vision";
    const rest = vision ? args.slice(1) : args;
    return {vision, runArgs: promptArgs(rest) ?? rest};
}

/** `.git` of the project folder (the workspace). */
export function gitMountPath(): string {
    return join(process.cwd(), ".git");
}

/** A worktree has a `.git` file. Protect it too, since changing it can redirect Git on the host. */
export function hasGitMount(gitPath: string): boolean {
    const stat = mountStat(gitPath);
    return stat !== undefined && (stat.isDirectory() || stat.isFile());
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

/** Check each component before a mount can follow a link outside the workspace. */
function protectedPath(dir: string, relative: string) {
    let path = dir;
    let stat: Stats | undefined;
    for (const part of relative.split("/")) {
        path = join(path, part);
        stat = mountStat(path);
    }
    return {path, stat};
}

/** The read-only `.git` mount, or none with a warning when the project has no `.git`. */
function gitMountArgs(): string[] {
    const gitPath = gitMountPath();
    if (hasGitMount(gitPath)) {
        return [mountReadOnly(gitPath)];
    }
    console.error(`No .git at ${gitPath}: not mounting it read-only.`);
    return [];
}

/** Read-only mounts for existing workspace paths listed in settings.json. */
export function hostPathMountArgs(dir: string, {protectedFolders, protectedFiles}: RunnerSettings): string[] {
    const mounts: string[] = [];
    for (const folder of protectedFolders) {
        const {path, stat} = protectedPath(dir, folder);

        if (!stat) {
            continue;
        }
        if (!stat.isDirectory()) {
            console.error(`${path} is not a folder: not mounting it read-only.`);
            continue;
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

// Keep a record of what we actually requested, outside the shared project.
// We cannot reconstruct the original mounts of an older sandbox from today's files.
const mountRecord = join(homedir(), `.${name}.mounts.json`);

function rememberMounts(args: string[]) {
    const mounts = args.filter(arg => arg.endsWith(":ro"));
    // Replace our record atomically without writing through a preexisting link.
    const temp = mountRecord + "." + randomUUID();
    writeFileSync(temp, JSON.stringify(mounts), {mode: 0o600, flag: "wx"});
    renameSync(temp, mountRecord);
}

function mountReview(config: RunnerSettings) {
    let mounted = new Set<string>();
    try {
        const saved: unknown = JSON.parse(readFileSync(mountRecord, "utf8"));
        if (!Array.isArray(saved) || !saved.every(item => typeof item === "string")) throw new Error();
        mounted = new Set(saved);
    } catch {
        console.error(
            `Cannot verify original read-only mounts for ${name}. Review existing paths before trusting them.`,
        );
    }
    const paths = new Set([".git", "AGENTS.md", ...config.protectedFolders, ...config.protectedFiles]);
    const warned = new Set<string>();
    // Sandbox output can leave concealed text or another character set active. Undo that first.
    const visible = process.stderr.isTTY ? "\x1b[!p\x1b[0m" : "";
    return () => {
        for (const relative of paths) {
            if (warned.has(relative)) continue;
            try {
                const {path, stat} = protectedPath(process.cwd(), relative);
                if (!stat || mounted.has(mountReadOnly(path))) continue;
            } catch {
                // A new symlink or an inaccessible parent also needs review. Never follow it.
            }
            console.error(
                `${visible}Review ${JSON.stringify(relative)} before using it on the host. Read-only mount unverified in ${name}.`,
            );
            warned.add(relative);
        }
    };
}

function buildSbxArgs(config: RunnerSettings): string[] {
    return [
        "create",
        "opencode",
        "--name",
        name,
        "-e",
        "OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc",
        "-e",
        `UV_PROJECT_ENVIRONMENT=${sandboxVenv}`,
        ".",
        `${join(settings, "agents")}:/home/agent/.config/opencode/agents:ro`,
        `${settings}:/home/agent/custom-oc:ro`,
        `${artifacts}:/home/agent/artifacts`,
        ...gitMountArgs(),
        ...hostPathMountArgs(process.cwd(), config),
    ];
}

/** Run the sbx CLI synchronously, inheriting stdio. */
function sbx(args: string[]) {
    const process = childProcess.spawnSync(executable("sbx"), args, {stdio: "inherit", encoding: "utf8"});

    return {
        kind: "sync",
        process,
        pid: process.pid,
        status: process.status ?? 1,
    } satisfies OcProcessInstance;
}
