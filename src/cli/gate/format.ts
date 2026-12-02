// Plain-text formatting shared by the gate commands.

import type { Rule } from "../../../harness/settings/lib/gate/index.ts";

/** One rule as a list line, numbered from 1. */
export function formatRule(r: Rule, i: number): string {
  const agent = r.agent ? `  (agent ${r.agent})` : "";
  return `${String(i + 1).padStart(3)}  ${r.effect.padEnd(5)}  ${r.action}  ${JSON.stringify(r.resource)}${agent}`;
}
