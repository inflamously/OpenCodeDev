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

## Threat model

The sandbox and the gate split the work. The sandbox decides what the agent can reach at all.
The gate decides what the agent may do with what it can reach.

### Isolated by sandbox

| Asset | Threat | Control |
| --- | --- | --- |
| Host files outside the mounts | The agent reads or changes them | `sbx` mounts only the workspace, `harness/settings` (read-only), `harness/settings/agents` (read-only) and `harness/artifacts` |
| Agent config, rules, skills and `gates.json` | The agent loosens its own rules | `harness/settings` is mounted read-only. Not when `oc` runs inside this repo: then the workspace mount exposes it read/write |
| Network beyond `localhost:8080` | The agent sends data out or downloads code | The `sbx` network policy allows `localhost:8080` (llama-server) only |
| Host processes and credentials | The agent uses the host's sessions or tokens | The agent runs in its own `sbx` sandbox, not on the host |

### Guarded by gate

| Asset | Threat | Control |
| --- | --- | --- |
| Workspace history in `.git` | The agent rewrites or deletes history, or writes `.git/hooks` and `.git/config`, which git then runs **on the host** | No edit rule allows `.git`. The shell list holds only git commands that read |
| `harness/settings` when `oc` runs inside this repo | The agent edits its own gate rules | No edit rule allows it. The sandbox does not help here |
| `.env` and other secrets in the workspace | The agent reads them and they end up in the model context or a file | Deny rules on `.env`, `*.pem`, `*.key`, SSH keys, `*credentials*`, `*secret*`. `grep` and `glob` are not covered (see Limitation above) |
| Workspace files | The agent deletes or overwrites work | Edit rules. Git can restore committed files |
| `gate.log` and plans in `harness/artifacts` | The agent hides its decisions or changes its own plan | `external_directory` is allowed for `/home/agent/artifacts/plans/*` only |

### Key fact

The gate compares text. An allowed `python *` runs any code, and that code can open `.env`,
write `.git/hooks` or delete files without another check. No string rule can see inside a Python
program. So once a rule allows running code, only the sandbox contains it: the gate rows above
hold only for agents that cannot run arbitrary code.

## Risks

What can go wrong with any set of rules, and where to look. Each profile in `lib/gate/profiles/`
adds the risks of its own commands.

| Risk | Comes from | Pay attention to |
| --- | --- | --- |
| A shell command runs any code | Allowing interpreters, test runners or build tools (`python`, `node`, `make`, `npx`), or flags that start programs (`rg --pre`, `find -exec`, `git -c`) | Allow only commands that cannot start other programs. Check the "Runs any code" column of the profile first |
| An edit rule misses a path form | The same file written as `.git/config`, `./.git/config`, `src/../.git/config` or an absolute path | Test every deny with each path form in `oc gate test`. Rules match text, not files |
| The agent edits its own rules | Running `oc` inside this repo, where `harness/settings` is part of the read/write workspace | Never allow edits to `harness/settings`. Allow no "runs any code" command in this repo |
| `grep` or `glob` print secrets | Their resource is the search pattern, not the files searched | Keep secrets git-ignored, so ripgrep skips them |
| A gate allow overrides OpenCode's own ask | OpenCode asks before reading `.env`, but a gate `allow read *` answers first | Add an explicit deny rule for every file OpenCode would ask about |
| Data leaves the machine | Opening the sandbox network, for example for package installs | Keep the network at `localhost:8080`. Every opened domain is a way out for running code |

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
