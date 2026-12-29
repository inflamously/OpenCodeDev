// `oc gate test`: dry-run a permission check against the current rules.

import {decide, defaultEffect, loadRules} from "../../../harness/settings/lib/gate/index.ts";
import {formatRule, quoteField} from "./format.ts";

export function test(args: string[], agent?: string): number {
    const [action, ...resources] = args;
    if (!action) {
        console.error("Usage: oc gate test <action> <resource>... [--agent <id>]");
        return 1;
    }
    const rules = loadRules();
    const decision = decide(rules, {agent, action, resources});
    for (const {effect, resource, rule, reason} of decision.verdicts) {
        let why = effect === defaultEffect ? `default ${defaultEffect}` : "built-in policy";
        if (rule !== undefined) {
            why = `rule ${formatRule(rules[rule]!, rule).trim()}`;
        }
        if (reason) why = reason;
        console.log(`${effect.padEnd(5)}  ${quoteField(resource)}  ← ${why}`);
    }
    console.log(`=> ${decision.effect}`);
    return 0;
}
