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
    /** Index of the user rule that decided this resource, if any. */
    rule?: number;
    reason?: string;
}

/** Backtrack only to the last `*`. A regular expression can take exponential time on hostile text. */
function wildcard(pattern: string, value: string): boolean {
    let p = 0;
    let v = 0;
    let star = -1;
    let retry = 0;
    while (v < value.length) {
        if (pattern[p] === "*") {
            star = p++;
            retry = v;
        } else if (pattern[p] === "?" || pattern[p] === value[v]) {
            p++;
            v++;
        } else if (star !== -1) {
            p = star + 1;
            v = ++retry;
        } else {
            return false;
        }
    }
    while (pattern[p] === "*") p++;
    return p === pattern.length;
}

/**
 * Whole-value wildcard match with OpenCode permission semantics: `*` is any run of characters
 * (including `/`), `?` is one character. A trailing ` *` also matches the bare command
 * (`git status *` matches `git status`).
 */
function matches(pattern: string, value: string, exact = false, ignoreCase = false): boolean {
    if (ignoreCase) {
        pattern = pattern.toLowerCase();
        value = value.toLowerCase();
    }
    if (exact) {
        return pattern === value;
    }
    return wildcard(pattern, value) || (pattern.endsWith(" *") && wildcard(pattern.slice(0, -2), value));
}

// Match explicit filenames, including quoted paths in commands. Gate sees request text,
// so it cannot detect every file an approved command might open.
const gateLog = /(?:^|[\\/\s"'=<>|;&(])gate\.log(?=$|[\s"'<>|;&):])/i;
const showHistory = /(?:^|[\\/\s"'|;&(])oc(?:\.ts)?\s+gate\s+log(?=$|[\s"'<>|;&)])/i;

// We see shell source before expansion. Only simple commands can be auto-approved.
// A tilde inside a revision such as HEAD~1 is literal. Quoting also changes the parsed text.
const shellSyntax = /[\x00-\x1f\x7f*?[\]{}$\x60\\'"|&;()<>]|(?:^|[\s=:])~/;

function reviewReason(action: string, resource: string): string | undefined {
    if (action === "shell" && shellSyntax.test(resource)) return "shell syntax needs review";
    // OpenCode 2.6.6 passes the search expression without the target paths.
    if (action === "grep") return "grep does not report the files it searches";
    return undefined;
}

function decideResource(rules: readonly Rule[], check: Check, resource: string): Verdict {
    if (gateLog.test(resource) || showHistory.test(resource)) {
        return {resource, effect: "deny"};
    }
    const rule = rules.findLastIndex(r => {
        const deny = r.effect === "deny";
        return (
            (r.agent === undefined || matches(r.agent, check.agent ?? "", r.exact, deny)) &&
            matches(r.action, check.action, r.exact, deny) &&
            matches(r.resource, resource, r.exact, deny)
        );
    });
    const effect = rule === -1 ? defaultEffect : rules[rule]!.effect;
    if (effect !== "deny") {
        const reason = reviewReason(check.action.toLowerCase(), resource);
        if (reason) return {resource, effect: "ask", reason};
    }
    return rule === -1 ? {resource, effect} : {resource, effect, rule};
}

function strongestEffect(verdicts: readonly Verdict[]): Effect {
    if (verdicts.some(v => v.effect === "deny")) {
        return "deny";
    }
    return verdicts.some(v => v.effect === "ask") ? "ask" : "allow";
}

/** After the built-in denial, the last match wins per resource. Deny wins over ask, then allow. */
export function decide(rules: readonly Rule[], check: Check): {effect: Effect; verdicts: Verdict[]} {
    const resources = check.resources.length ? check.resources : ["*"];
    const verdicts = resources.map(resource => decideResource(rules, check, resource));
    return {effect: strongestEffect(verdicts), verdicts};
}
