// Decision log: one JSON object per line in gate.log.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { logFile } from "./paths.ts";
import type { LogEntry } from "./types.ts";

/** Append one entry; never throws, so logging cannot break a permission check. */
export function log(entry: Omit<LogEntry, "time">): void {
  try {
    appendFileSync(logFile, JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    // ignore
  }
}

/** Return the last `n` entries, oldest first; unparsable lines are skipped. */
export function readLog(n: number): LogEntry[] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, "utf8")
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
