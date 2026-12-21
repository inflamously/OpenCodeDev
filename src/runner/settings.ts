// The user's runner settings (harness/settings/settings.json): network hosts and extra protected paths.

import {lstatSync, readFileSync} from "node:fs";
import {join, posix} from "node:path";
import {hostFiles, hostFolders, llamaHost, settings} from "./consts.ts";

export interface RunnerSettings {
    /** Everything the sandbox may reach. Every host here is also a way out for code the agent runs. */
    allowedHosts: string[];
    /** Workspace folders mounted read-only; created when missing. */
    protectedFolders: string[];
    /** Workspace files mounted read-only when they exist. */
    protectedFiles: string[];
}

export const settingsFile = join(settings, "settings.json");

/** What applies without settings.json. The file adds to these and cannot remove any. */
const builtIn: Readonly<Record<keyof RunnerSettings, readonly string[]>> = {
    allowedHosts: [llamaHost],
    protectedFolders: hostFolders,
    protectedFiles: hostFiles,
};

const patterns = {
    wildcardPrefix: /^\*\./,
    hostLabel: /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i,
    portDigits: /^\d+$/,
    trailingSlash: /\/$/,
    invalidPathChar: /[\\:\0]/,
    trailingDotOrSpace: /[. ]$/,
} as const;

/** A host name, optionally with a leading `*.` and a port. No bare `*`: that would open everything. */
function parseHost(host: string): string {
    const [hostname, port, extra] = host.replace(patterns.wildcardPrefix, "").split(":");
    const validName = hostname && hostname.length <= 253 && hostname.split(".").every(label => patterns.hostLabel.test(label));
    const validPort = port === undefined || (patterns.portDigits.test(port) && Number(port) >= 1 && Number(port) <= 65535);
    if (!validName || !validPort || extra !== undefined) {
        throw new Error(`"${host}" is not a host like "pypi.org" or "*.example.com:443"`);
    }
    return host;
}

/** A clean path inside the workspace. `.git` has its own mount, which must not create the folder. */
function parsePath(path: string): string {
    const clean = posix.normalize(path).replace(patterns.trailingSlash, "");
    const parts = clean.split("/");
    // Check '..' before normalization. Windows also strips trailing dots and spaces.
    if (patterns.invalidPathChar.test(path) || path.split("/").includes("..") || posix.isAbsolute(path)
        || parts.some(part => patterns.trailingDotOrSpace.test(part))) {
        throw new Error(`"${path}" must be a path inside the project, relative and with forward slashes`);
    }
    if (parts[0]!.toLowerCase() === ".git") {
        throw new Error(`"${path}" is already protected`);
    }
    return clean;
}

/** Built-in values plus the ones in `text`. Throws on anything unexpected, so a typo cannot drop protection. */
export function parseSettings(text: string): RunnerSettings {
    const data: unknown = JSON.parse(text);
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new Error("must be a JSON object");
    }

    const unknown = Object.keys(data).find((key) => !Object.hasOwn(builtIn, key));
    if (unknown !== undefined) {
        throw new Error(`unknown key "${unknown}" (known: ${Object.keys(builtIn).join(", ")})`);
    }

    const list = (key: keyof RunnerSettings, parse: (value: string) => string): string[] => {
        let values: unknown = [];
        if (Object.hasOwn(data, key)) {
            values = (data as Record<string, unknown>)[key];
        }
        if (!Array.isArray(values) || !values.every((v) => typeof v === "string")) {
            throw new Error(`"${key}" must be a list of strings`);
        }
        return [...new Set([...builtIn[key], ...values.map(parse)])];
    };
    return {
        allowedHosts: list("allowedHosts", parseHost),
        protectedFolders: list("protectedFolders", parsePath),
        protectedFiles: list("protectedFiles", parsePath),
    };
}

/** Read settings.json: a missing file means built-in values only, a broken one stops `oc`. */
export function loadSettings(file = settingsFile): RunnerSettings {
    try {
        if (!lstatSync(file, {throwIfNoEntry: false})) {
            return parseSettings("{}");
        }
        return parseSettings(readFileSync(file, "utf8"));
    } catch (e) {
        let message = e;
        if (e instanceof Error) {
            message = e.message;
        }
        console.error(`Cannot use ${file}: ${message}`);
        process.exit(1);
    }
}
