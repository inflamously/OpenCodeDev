// Load and save gates.json.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { gatesFile } from "./paths.ts";
import { effects, type Rule } from "./types.ts";

/** Read the rules; a missing file means no rules (deny everything). Throws on a malformed file. */
export function loadRules(): Rule[] {
  if (!existsSync(gatesFile)) return [];
  const data: unknown = JSON.parse(readFileSync(gatesFile, "utf8"));
  if (!Array.isArray(data)) throw new Error(`${gatesFile} must contain a JSON array of rules`);
  data.forEach((r, i) => {
    if (typeof r?.action !== "string" || typeof r?.resource !== "string" || !effects.includes(r?.effect)) {
      throw new Error(`${gatesFile}: rule ${i + 1} needs string "action", "resource" and "effect" allow|ask|deny`);
    }
  });
  return data as Rule[];
}

export function saveRules(rules: Rule[]): void {
  writeFileSync(gatesFile, JSON.stringify(rules, null, 2) + "\n");
}
