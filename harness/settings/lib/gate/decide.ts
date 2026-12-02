// Permission decision: deny by default.

import { matches } from "./match.ts";
import type { Check, Decision, Effect, Rule, Verdict } from "./types.ts";

/**
 * Decide a permission check. Per resource the last matching rule wins (default deny);
 * across resources any deny denies, otherwise any ask asks, otherwise allow.
 */
export function decide(rules: readonly Rule[], check: Check): Decision {
  const resources = check.resources.length ? check.resources : ["*"];
  const verdicts = resources.map((resource): Verdict => {
    for (let i = rules.length - 1; i >= 0; i--) {
      const r = rules[i];
      if (r.agent !== undefined && !matches(r.agent, check.agent ?? "")) continue;
      if (matches(r.action, check.action) && matches(r.resource, resource)) return { resource, effect: r.effect, rule: i };
    }
    return { resource, effect: "deny" };
  });
  const effect: Effect = verdicts.some((v) => v.effect === "deny")
    ? "deny"
    : verdicts.some((v) => v.effect === "ask")
      ? "ask"
      : "allow";
  return { effect, verdicts };
}
