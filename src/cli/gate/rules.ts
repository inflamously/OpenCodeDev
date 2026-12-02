// `oc gate list | allow | ask | deny | rm`.

import { type Effect, loadRules, saveRules } from "../../../harness/settings/lib/gate/index.ts";
import { formatRule } from "./format.ts";

export function list(): number {
  const rules = loadRules();
  if (!rules.length) console.log("No rules: everything is denied.");
  rules.forEach((r, i) => console.log(formatRule(r, i)));
  return 0;
}

export function add(effect: Effect, rest: string[], agent?: string): number {
  const [action, resource] = rest;
  if (!action || !resource || rest.length > 2) {
    console.error(`Usage: oc gate ${effect} <action> <resource> [--agent <id>]  (quote resources with spaces)`);
    return 1;
  }
  const rules = loadRules();
  rules.push(agent ? { action, resource, effect, agent } : { action, resource, effect });
  saveRules(rules);
  console.log(`Added: ${formatRule(rules.at(-1)!, rules.length - 1).trim()}`);
  return 0;
}

export function rm(rest: string[]): number {
  const n = Number(rest[0]);
  const rules = loadRules();
  if (!Number.isInteger(n) || n < 1 || n > rules.length) {
    console.error(`Usage: oc gate rm <n>  (1-${rules.length || 1}, see oc gate list)`);
    return 1;
  }
  const [removed] = rules.splice(n - 1, 1);
  saveRules(rules);
  console.log(`Removed: ${formatRule(removed, n - 1).trim()}`);
  return 0;
}
