// Gate policy engine, shared by the OpenCode gate plugin (in the sandbox) and `oc` (on the host).
// Unknown requests always ask, including when OpenCode has a saved approval.
// Keep this folder dependency-free and erasable-syntax only: it runs under Node type stripping and in OpenCode.
// engine.ts holds the pure logic; this file adds the files: gates.json and the decision log.

import {appendFileSync, closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {type Effect, isEffect, type Rule} from "./engine.ts";

export {decide, defaultEffect, isEffect, type Effect, type Rule} from "./engine.ts";

// Resolved relative to this file so they work on both sides:
//   host:    harness/settings/gates.json        harness/artifacts/gate.log
//   sandbox: /home/agent/custom-oc/gates.json   /home/agent/artifacts/gate.log
const settings = join(import.meta.dirname, "..", "..");
export const gatesFile = join(settings, "gates.json");
export const logFile = join(settings, "..", "artifacts", "gate.log");

export interface LogEntry {
    time: string;
    sessionID?: string;
    agent?: string | undefined;
    action: string;
    resources?: readonly string[];
    effect: Effect;
    error?: string;
}

/** File contents, or undefined if the file does not exist. */
function readIfExists(file: string): string | undefined {
    try {
        return readFileSync(file, "utf8");
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
            return undefined;
        }
        throw e;
    }
}

function isRule(r: Partial<Rule> | null): r is Rule {
    return (
        typeof r?.action === "string" &&
        typeof r.resource === "string" &&
        isEffect(r.effect) &&
        (r.agent === undefined || typeof r.agent === "string") &&
        (r.exact === undefined || typeof r.exact === "boolean")
    );
}

/** A missing file means no rules. A malformed file throws. */
export function loadRules(): Rule[] {
    const rules: unknown = JSON.parse(readIfExists(gatesFile) ?? "[]");

    if (!Array.isArray(rules)) {
        throw new Error(`${gatesFile} must contain a JSON array of rules`);
    }

    const invalid = rules.findIndex(r => !isRule(r));
    if (invalid !== -1) {
        throw new Error(`${gatesFile}: invalid rule ${invalid + 1}`);
    }

    return rules;
}

export function saveRules(rules: readonly Rule[]): void {
    writeFileSync(gatesFile, JSON.stringify(rules, null, 2) + "\n");
}

/** Append one decision; never throws, so logging cannot break a permission check. */
export function log(entry: Omit<LogEntry, "time">): void {
    try {
        appendFileSync(logFile, JSON.stringify({time: new Date().toISOString(), ...entry}) + "\n");
    } catch {
        // ignore
    }
}

// Sandbox code can grow the log without limit. Hosts only need its end.
const maxLogBytes = 1024 * 1024;

function logTail(): string {
    let fd: number;
    try {
        fd = openSync(logFile, "r");
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
            return "";
        }
        throw e;
    }
    try {
        const {size} = fstatSync(fd);
        // Include the preceding byte so a newline immediately before the cutoff
        // preserves the first complete record in the window.
        const start = Math.max(0, size - maxLogBytes - 1);
        const buffer = Buffer.alloc(size - start);
        const end = readSync(fd, buffer, {position: start});
        if (size <= maxLogBytes) return buffer.toString("utf8", 0, end);
        const newline = buffer.indexOf("\n");
        return newline === -1 ? "" : buffer.toString("utf8", newline + 1, end);
    } finally {
        closeSync(fd);
    }
}

/** Return the last `n` decisions, oldest first; unparsable lines are skipped. */
export function readLog(n: number): LogEntry[] {
    return logTail()
        .split("\n")
        .filter(Boolean)
        .slice(-n)
        .flatMap(line => {
            try {
                return [JSON.parse(line) as LogEntry];
            } catch {
                return [];
            }
        });
}
