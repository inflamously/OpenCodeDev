// Plain-text formatting shared by the gate commands.

import type { Rule } from "../../../harness/settings/lib/gate/index.ts";

/** Escape terminal controls without the surrounding JSON quotes. */
export function escapeField(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

/** One rule as a list line, numbered from 1. */
export function formatRule(r: Rule, i: number): string {
  const number = String(i + 1).padStart(3);
  const agent = r.agent ? `  (agent ${escapeField(r.agent)})` : "";
  const exact = r.exact ? "  (exact)" : "";
  return `${number}  ${r.effect.padEnd(5)}  ${escapeField(r.action)}  ${JSON.stringify(r.resource)}${agent}${exact}`;
}
