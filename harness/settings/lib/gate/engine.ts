// Pure gate logic: types, wildcard matching and the deny-by-default decision. No I/O.

/** Ordered from weakest to strongest: across resources the strongest effect wins. */
const effects = ["allow", "ask", "deny"] as const;

export type Effect = (typeof effects)[number];

export function isEffect(value: unknown): value is Effect {
  return effects.includes(value as Effect);
}

export interface Rule {
  action: string;
  resource: string;
  effect: Effect;
  /** Agent ID pattern; omitted means every agent. */
  agent?: string;
}

interface Check {
  agent?: string;
  action: string;
  resources: readonly string[];
}

interface Verdict {
  resource: string;
  effect: Effect;
  /** Index into the rules array of the last matching rule; undefined means the default deny. */
  rule?: number;
}

/**
 * Whole-value wildcard match with OpenCode permission semantics: `*` is any run of characters
 * (including `/`), `?` is one character. A trailing ` *` also matches the bare command
 * (`git status *` matches `git status`).
 */
function matches(pattern: string, value: string): boolean {
  const optionalArgs = pattern.endsWith(" *");
  const body = (optionalArgs ? pattern.slice(0, -2) : pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${body}${optionalArgs ? "( .*)?" : ""}$`, "s").test(value);
}

/**
 * Decide a permission check. Per resource the last matching rule wins (default deny);
 * across resources the strongest effect wins (deny > ask > allow).
 */
export function decide(rules: readonly Rule[], check: Check): { effect: Effect; verdicts: Verdict[] } {
  const resources = check.resources.length ? check.resources : ["*"];
  const verdicts = resources.map((resource): Verdict => {
    const rule = rules.findLastIndex(
      (r) =>
        (r.agent === undefined || matches(r.agent, check.agent ?? "")) &&
        matches(r.action, check.action) &&
        matches(r.resource, resource),
    );
    return rule < 0 ? { resource, effect: "deny" } : { resource, effect: rules[rule]!.effect, rule };
  });
  const rank = Math.max(...verdicts.map((v) => effects.indexOf(v.effect)));
  return { effect: effects[rank]!, verdicts };
}
