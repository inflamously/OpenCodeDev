// `oc gate test`: dry-run a permission check against the current rules.

import { decide, defaultEffect, loadRules } from "../../../harness/settings/lib/gate/index.ts";
import { formatRule } from "./format.ts";

export function test(args: string[], agent?: string): number {
  const [action, ...resources] = args;
  if (!action) {
    console.error("Usage: oc gate test <action> <resource>... [--agent <id>]");
    return 1;
  }
  const rules = loadRules();
  const { effect, verdicts } = decide(rules, { agent, action, resources });
  for (const { effect, resource, rule } of verdicts) {
    let why = effect === defaultEffect ? `default ${defaultEffect}` : "built-in policy";
    if (rule !== undefined) {
      why = `rule ${formatRule(rules[rule]!, rule).trim()}`;
    }
    console.log(`${effect.padEnd(5)}  ${JSON.stringify(resource)}  ← ${why}`);
  }
  console.log(`=> ${effect}`);
  return 0;
}
