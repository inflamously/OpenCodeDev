// Gate policy engine, shared by the OpenCode gate plugin (in the sandbox) and `oc` (on the host).
// Deny by default: an action is only allowed when a rule in gates.json allows it.
// Keep this folder dependency-free and erasable-syntax only: it runs under Node type stripping and in OpenCode.
// engine.ts holds the pure logic; this file adds the files: gates.json and the decision log.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Effect, isEffect, type Rule } from "./engine.ts";

export { decide, type Effect, type Rule } from "./engine.ts";

// Resolved relative to this file so they work on both sides:
//   host:    harness/settings/gates.json        harness/artifacts/gate.log
//   sandbox: /home/agent/custom-oc/gates.json   /home/agent/artifacts/gate.log
const settings = join(import.meta.dirname, "..", "..");
export const gatesFile = join(settings, "gates.json");
export const logFile = join(settings, "..", "artifacts", "gate.log");

interface LogEntry {
  time: string;
  sessionID?: string;
  agent?: string;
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
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** Read the rules; a missing file means no rules (deny everything). Throws on a malformed file. */
export function loadRules(): Rule[] {
  const text = readIfExists(gatesFile);
  if (text === undefined) return [];
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error(`${gatesFile} must contain a JSON array of rules`);
  data.forEach((r, i) => {
    if (typeof r?.action !== "string" || typeof r?.resource !== "string" || !isEffect(r?.effect)) {
      throw new Error(`${gatesFile}: rule ${i + 1} needs string "action", "resource" and "effect" allow|ask|deny`);
    }
  });
  return data;
}

export function saveRules(rules: readonly Rule[]): void {
  writeFileSync(gatesFile, JSON.stringify(rules, null, 2) + "\n");
}

/** Append one decision; never throws, so logging cannot break a permission check. */
export function log(entry: Omit<LogEntry, "time">): void {
  try {
    appendFileSync(logFile, JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    // ignore
  }
}

/** Return the last `n` decisions, oldest first; unparsable lines are skipped. */
export function readLog(n: number): LogEntry[] {
  return (readIfExists(logFile) ?? "")
    .split("\n")
    .filter(Boolean)
    .slice(-n)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as LogEntry];
      } catch {
        return [];
      }
    });
}
