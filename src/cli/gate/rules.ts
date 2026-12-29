// `oc gate list | allow | ask | deny | rm`.

import {defaultEffect, type Effect, loadRules, saveRules} from "../../../harness/settings/lib/gate/index.ts";
import {formatRule} from "./format.ts";

export function list(): number {
    const rules = loadRules();
    if (!rules.length) {
        console.log(`No rules. Unmatched requests default to ${defaultEffect}.`);
    }
    rules.forEach((r, i) => console.log(formatRule(r, i)));
    return 0;
}

export function add(effect: Effect, args: string[], agent?: string): number {
    const [action, resource] = args;
    if (!action || !resource || args.length > 2) {
        console.error(`Usage: oc gate ${effect} <action> <resource> [--agent <id>]  (quote resources with spaces)`);
        return 1;
    }
    const rules = loadRules();
    const rule = agent ? {action, resource, effect, agent} : {action, resource, effect};
    saveRules([...rules, rule]);
    console.log(`Added: ${formatRule(rule, rules.length).trim()}`);
    return 0;
}

export function rm(args: string[]): number {
    const n = Number(args[0]);
    const rules = loadRules();
    const index = n - 1;
    const removed = rules[index];
    if (!Number.isInteger(n) || !removed) {
        console.error(`Usage: oc gate rm <n>  (1-${rules.length || 1}, see oc gate list)`);
        return 1;
    }
    saveRules(rules.toSpliced(index, 1));
    console.log(`Removed: ${formatRule(removed, index).trim()}`);
    return 0;
}
