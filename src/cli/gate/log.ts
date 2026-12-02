// `oc gate log`: show recent gate decisions.

import { logFile, readLog } from "../../../harness/settings/lib/gate/index.ts";

export function showLog(rest: string[]): number {
  const n = Number(rest[0] ?? 20);
  if (!Number.isInteger(n) || n < 1) {
    console.error("Usage: oc gate log [n]");
    return 1;
  }
  const entries = readLog(n);
  if (!entries.length) console.log(`No decisions logged yet (${logFile}).`);
  for (const e of entries) {
    const res = (e.resources ?? []).map((r) => JSON.stringify(r)).join(" ");
    console.log(`${e.time}  ${e.effect.padEnd(5)}  ${e.agent ?? "-"}  ${e.action}  ${res}${e.error ? `  ERROR ${e.error}` : ""}`);
  }
  return 0;
}
