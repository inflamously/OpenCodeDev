// Pure gate logic: types, wildcard matching and permission decisions. No I/O.

const effects = ["allow", "ask", "deny"] as const;

export type Effect = (typeof effects)[number];
export const defaultEffect = "ask";

export function isEffect(value: unknown): value is Effect {
  return effects.includes(value as Effect);
}

export interface Rule {
  action: string;
  resource: string;
  effect: Effect;
  /** Agent ID pattern; omitted means every agent. */
  agent?: string;
  /** A request saved from history matches literal text, including * and ?. */
  exact?: boolean;
}

interface Check {
  agent?: string | undefined;
  action: string;
  resources: readonly string[];
}

interface Verdict {
  resource: string;
  effect: Effect;
  /** Index into the rules array of the last matching rule; undefined means no matching rule. */
  rule?: number;
}

/**
 * Whole-value wildcard match with OpenCode permission semantics: `*` is any run of characters
 * (including `/`), `?` is one character. A trailing ` *` also matches the bare command
 * (`git status *` matches `git status`).
 */
function matches(pattern: string, value: string, exact = false): boolean {
  if (exact) {
    return pattern === value;
  }
  const optionalArgs = pattern.endsWith(" *");
  const suffix = optionalArgs ? "( .*)?" : "";
  const body = (optionalArgs ? pattern.slice(0, -2) : pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
    .replaceAll("?", ".");
  return new RegExp(`^${body}${suffix}$`, "s").test(value);
}

function decideResource(rules: readonly Rule[], check: Check, resource: string): Verdict {
  const rule = rules.findLastIndex((r) =>
    (r.agent === undefined || matches(r.agent, check.agent ?? "", r.exact)) &&
    matches(r.action, check.action, r.exact) &&
    matches(r.resource, resource, r.exact)
  );
  if (rule === -1) {
    return { resource, effect: defaultEffect };
  }
  return { resource, effect: rules[rule]!.effect, rule };
}

function strongestEffect(verdicts: readonly Verdict[]): Effect {
  if (verdicts.some((v) => v.effect === "deny")) {
    return "deny";
  }
  return verdicts.some((v) => v.effect === "ask") ? "ask" : "allow";
}

/** The last match wins per resource. Across resources, deny wins over ask, then allow. */
export function decide(rules: readonly Rule[], check: Check): { effect: Effect; verdicts: Verdict[] } {
  const resources = check.resources.length ? check.resources : ["*"];
  const verdicts = resources.map((resource) => decideResource(rules, check, resource));
  return { effect: strongestEffect(verdicts), verdicts };
}
