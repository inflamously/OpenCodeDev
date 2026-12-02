// Pattern matching with OpenCode permission semantics.

/**
 * Whole-value wildcard match: `*` is any run of characters (including `/`), `?` is one character.
 * A pattern ending in ` *` also matches the bare command (`git status *` ⊇ `git status`).
 */
export function matches(pattern: string, value: string): boolean {
  if (pattern.endsWith(" *") && matches(pattern.slice(0, -2), value)) return true;
  const re = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${re}$`, "s").test(value);
}
