# Gate rules

`gates.json` decides what OpenCode agents may do. **Everything is denied unless a rule allows it.**

`gates.json` is git-ignored, so each setup keeps its own rules. `gates.example.json` is a safe
read-only starting point: agents can look at the project but not change it. To use it:

```sh
cp harness/settings/gates.example.json harness/settings/gates.json
```

Without a `gates.json` there are no rules, so everything is denied.

## Rule format

```json
{ "action": "read", "resource": "src/*", "effect": "allow", "agent": "build" }
```

| Field | Meaning |
| --- | --- |
| `action` | Tool or permission: `read`, `edit`, `glob`, `grep`, `shell`, `webfetch`, `websearch`, `subagent`, `skill`, `question`, `external_directory`, ... or `*` |
| `resource` | What the action targets: a file path, a shell command, a URL, a search pattern |
| `effect` | `allow`, `ask` (prompt the user) or `deny` |
| `agent` | Optional. Limits the rule to one agent; omitted means every agent |

## How a check is decided

1. Patterns match the **whole** value. `*` is any text (including `/` and spaces), `?` is one character.
2. A pattern ending in ` *` also matches the bare command: `git status *` matches `git status`.
3. Per resource, the **last** matching rule wins. Put broad allows first and narrow denies after them.
4. No matching rule means deny.
5. If a check has several resources, any deny denies, then any ask asks, otherwise allow.

### How patterns become regexes

Patterns are not regexes. `matches()` in `lib/gate/engine.ts` converts each one, step by step:

| In the pattern | Becomes | Why |
| --- | --- | --- |
| `.` `+` `^` `$` `{` `}` `(` `)` `\|` `[` `]` `\` | escaped, e.g. `\.` | taken literally: `a.ts` matches only `a.ts` |
| `*` | `.*` | any text, including `/` and spaces |
| `?` | `.` | exactly one character |
| trailing ` *` | `( .*)?` | arguments are optional: `git log *` also matches `git log` |
| the whole pattern | `^…$` | must match the whole value, not just part of it |
| (flag) | `s` | `.` also matches newlines in multi-line shell commands |

Examples (all with the `s` flag):

| Pattern | Regex | Matches | Does not match |
| --- | --- | --- | --- |
| `git log *` | `^git log( .*)?$` | `git log`, `git log --oneline` | `git logx` |
| `src/*` | `^src/.*$` | `src/a.ts`, `src/a/b.ts` | `x/src/a.ts` |
| `a?.ts` | `^a.\.ts$` | `ab.ts` | `a.ts`, `abc.ts` |
| `*.env` | `^.*\.env$` | `.env`, `app/.env` | `.env.local` |

## What the example rules do

| Allowed | Denied |
| --- | --- |
| Read files, `glob`, `grep`, ask the user questions | Edit or write files |
| Read plans in `/home/agent/artifacts/plans/` (for `oc -p`) | Anything else outside the workspace |
| Shell: `pwd`, `ls` | Any other shell command, including `cat`, `head`, `wc`, `rg` (use the `read` and `grep` tools) |
| Shell: `git status`, `git diff`, `git log`, `git show`, bare `git branch` | Web access, subagents, skills |
| | Shell commands containing a newline or `;` `&` `\|` `>` `<` `` ` `` `$` `'` `"` `\` |
| | Shell commands containing `--output`, `--ext-diff` or `--no-index` |
| | Anything touching `.env`, `*.pem`, `*.key`, SSH keys, `*credentials*`, `*secret*` |

Why the shell list is so short: the gate compares text, but the shell interprets it. Quotes
(`cat '.env'`), wildcards (`cat .en?`), variables (`$HOME`), process substitution (`<(…)`) and
tool flags (`rg --pre=sh`) change what a command does without changing the words a rule sees.
Even harmless-looking tools can read files: `wc --files0-from .en?` prints `.env` in its error
message, and GNU tools accept any unique prefix of a long flag (`--f`), so the flag cannot be
denied by name. So file reading goes through the `read` tool, whose resource is the plain path,
and the shell only gets commands that cannot run other programs, write files or read file
contents. A deny rule cannot target a literal `*` either, because `*` in a pattern is always a
wildcard.

Limitation: for `grep` and `glob` the resource is the search pattern, not the files searched,
so the secret rules cannot stop a search from printing lines out of `.env`. ripgrep skips
git-ignored files by default, which usually covers it.

## Changing rules

Use `oc gate` on the host. Changes apply right away, also in running sessions.

```sh
oc gate list                              # show rules, numbered
oc gate allow shell "npm test *"          # append a rule (last match wins)
oc gate deny read "*.sqlite"
oc gate allow edit "*" --agent build      # only for the build agent
oc gate rm 5                              # remove rule 5
oc gate test shell "rm -rf ."             # dry-run: what would happen?
oc gate log                               # recent decisions
```

`oc tui` shows the rules live as well.
