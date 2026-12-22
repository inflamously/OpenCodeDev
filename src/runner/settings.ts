// The user's runner settings (harness/settings/settings.json): protected workspace paths.

import {lstatSync, readFileSync} from "node:fs";
import {join, posix} from "node:path";
import {settings} from "./consts.ts";

export interface RunnerSettings {
    /** Workspace folders mounted read-only; created when missing. */
    protectedFolders: string[];
    /** Workspace files mounted read-only when they exist. */
    protectedFiles: string[];
}

export const settingsFile = join(settings, "settings.json");

const patterns = {
    trailingSlash: /\/$/,
    invalidPathChar: /[\\:\0]/,
    trailingDotOrSpace: /[. ]$/,
} as const;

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

/** Read the two protected path lists and ignore other settings. */
export function parseSettings(text: string): RunnerSettings {
    const data: unknown = JSON.parse(text);
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new Error("must be a JSON object");
    }

    const list = (key: keyof RunnerSettings): string[] => {
        let values: unknown = [];
        if (Object.hasOwn(data, key)) {
            values = (data as Record<string, unknown>)[key];
        }
        if (!Array.isArray(values) || !values.every((v) => typeof v === "string")) {
            throw new Error(`"${key}" must be a list of strings`);
        }
        return [...new Set(values.map(parsePath))];
    };
    return {
        protectedFolders: list("protectedFolders"),
        protectedFiles: list("protectedFiles"),
    };
}

/** Read settings.json: a missing file means no extra mounts, a broken one stops `oc`. */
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
