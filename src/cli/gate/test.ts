// `oc gate test`: dry-run a permission check against the current rules.

import { decide, loadRules } from "../../../harness/settings/lib/gate/index.ts";
import { formatRule } from "./format.ts";

export function test(rest: string[], agent?: string): number {
  const [action, ...resources] = rest;
  if (!action) {
    console.error("Usage: oc gate test <action> <resource>... [--agent <id>]");
    return 1;
  }
  const rules = loadRules();
  const { effect, verdicts } = decide(rules, { agent, action, resources });
  for (const v of verdicts) {
    const why = v.rule === undefined ? "default deny" : `rule ${formatRule(rules[v.rule], v.rule).trim()}`;
    console.log(`${v.effect.padEnd(5)}  ${JSON.stringify(v.resource)}  ← ${why}`);
  }
  console.log(`=> ${effect}`);
  return 0;
}
