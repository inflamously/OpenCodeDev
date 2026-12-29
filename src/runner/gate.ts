import childProcess from "node:child_process";
import {posix} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {parseArgs, promisify} from "node:util";
import {name} from "./consts.ts";
import {executable} from "./executable.ts";

const gatePath = "/home/agent/custom-oc/plugins/gate";
const checkInterval = 1000;
const requestTimeout = 3000;
const startupTimeout = 15_000;
type Target = ReturnType<typeof gateTarget>;

interface ApiOptions {
    timeout?: number;
    signal?: AbortSignal | undefined;
    sessionID?: string;
}

interface Plugin {
    id?: string;
    source?: {type?: string; path?: string};
    features?: {server?: boolean};
    state?: {status?: string};
}

/** sbx and OpenCode both accept -w, with different meanings on either side of --. */
function parseLaunchArgs(args: string[]) {
    const sandbox = parseArgs({
        args,
        strict: false,
        options: {workdir: {type: "string", short: "w"}, name: {type: "string"}, detach: {type: "boolean", short: "d"}},
    }).values;
    const separator = args.indexOf("--");
    const agent = parseArgs({
        args: separator === -1 ? [] : args.slice(separator + 1),
        strict: false,
        options: {server: {type: "string"}, standalone: {type: "boolean"}, worktree: {type: "boolean", short: "w"}},
    }).values;
    return {sandbox, agent};
}

/** Follow sbx's working directory and OpenCode's server selection for the check. */
function gateTarget(workspace: string, args: string[]) {
    const {sandbox, agent} = parseLaunchArgs(args);
    if (sandbox.name !== undefined && sandbox.name !== name) {
        throw new Error("Cannot verify Gate in a different sandbox");
    }
    if (sandbox.detach) {
        throw new Error("Cannot monitor Gate during a detached run");
    }
    if (agent.standalone || agent.worktree) {
        throw new Error("Cannot verify Gate before OpenCode creates a private server or a new worktree");
    }
    if (typeof sandbox.workdir === "boolean" || typeof agent.server === "boolean") {
        throw new Error("Missing working directory or server address");
    }
    return {
        directory: posix.resolve(workspace, sandbox.workdir ?? "."),
        server: agent.server ? ["--server", agent.server] : [],
    };
}

async function api({directory, server}: Target, operation: string, options: ApiOptions = {}) {
    const {timeout = requestTimeout, signal, sessionID} = options;
    const args = [
        "exec",
        "--no-progress",
        "--workdir",
        directory,
        name,
        "opencode",
        "api",
        operation,
        "--header",
        `x-opencode-directory:${encodeURIComponent(directory)}`,
        ...server,
    ];
    if (sessionID !== undefined) {
        args.push("--param", `sessionID=${sessionID}`);
    }
    const {stdout} = await promisify(childProcess.execFile)(executable("sbx"), args, {
        timeout,
        signal,
        killSignal: "SIGKILL",
    });
    return JSON.parse(stdout);
}

/** A cold OpenCode service initially lists no plugins. */
async function gateActive(target: Target, timeout: number, signal?: AbortSignal): Promise<boolean> {
    const response: {location?: {directory?: string}; data?: Plugin[]} = await api(target, "plugin.list", {
        timeout,
        signal,
    });
    const plugins = response?.data;
    if (response?.location?.directory !== target.directory || !Array.isArray(plugins)) {
        throw new Error("Invalid OpenCode plugin list or wrong workspace");
    }
    if (!plugins.length) {
        return false;
    }
    const gate = plugins.find(plugin => plugin?.source?.type === "local" && plugin.source.path === gatePath);
    if (gate?.id !== "gate" || gate.features?.server !== true || gate.state?.status !== "active") {
        throw new Error(
            `Expected an active server plugin at ${gatePath} (status: ${gate?.state?.status ?? "missing"})`,
        );
    }
    return true;
}

/** Start workspace initialization with one request. An empty list is normal here.
 * Only requireGate can authorize launch, with a fresh check after model access is granted.
 */
export async function warmOpenCode(workspace: string, args: string[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const target = gateTarget(workspace, args);
    performance.mark("oc:opencode-warmup-start");
    try {
        const active = await gateActive(target, startupTimeout, signal);
        performance.mark("oc:opencode-warmup-end", {detail: active ? "active" : "empty"});
    } catch (error) {
        throw new Error(`Gate check failed during OpenCode warmup in ${name}. ${error}`);
    }
}

export async function requireGate(workspace: string, args: string[]): Promise<Target> {
    try {
        const target = gateTarget(workspace, args);
        const deadline = Date.now() + startupTimeout;
        while (true) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                throw new Error("Timed out waiting for OpenCode plugins");
            }
            const start = performance.now();
            const active = await gateActive(target, remaining);
            performance.measure("oc:gate-check", {start});
            if (active) return target;
            await sleep(250);
        }
    } catch (error) {
        throw new Error(`Refusing to start OpenCode in ${name}. Gate check failed. ${error}`);
    }
}

/** Once a session starts, even an empty inventory means Gate is no longer verified. */
export async function monitorGate(target: Target, signal: AbortSignal): Promise<never> {
    while (true) {
        await sleep(checkInterval, undefined, {signal});
        if (!(await gateActive(target, requestTimeout, signal))) {
            throw new Error("OpenCode no longer reports any active plugins");
        }
    }
}

async function interruptSession(target: Target, sessionID: string): Promise<void> {
    const session = await api(target, "session.get", {sessionID});
    if (session.data.location.directory !== target.directory) {
        return;
    }
    const result = await api(target, "session.interrupt", {sessionID});
    if (typeof result.interrupted !== "boolean") {
        throw new Error("Invalid session interrupt response");
    }
}

/** Closing the terminal leaves server-side work running. Wait for every interruption attempt. */
export async function interruptWorkspace(target: Target): Promise<void> {
    const {data} = await api(target, "session.active");
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Invalid active session list");
    }
    const attempts = Object.keys(data).map(sessionID => interruptSession(target, sessionID));
    const results = await Promise.allSettled(attempts);
    const failure = results.find(result => result.status === "rejected");
    if (failure) {
        throw failure.reason;
    }
}
