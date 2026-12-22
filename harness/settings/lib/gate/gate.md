# Gate rules

`gates.json` decides what OpenCode agents may do. **Everything is denied unless a rule allows it.**

`gates.json` is git-ignored, so each setup keeps its own rules. `gates.example.json` is a safe
read-only starting point: agents can look at the project but not change it. To use it:

```sh
cp harness/settings/gates.example.json harness/settings/gates.json
```

For Python projects, copy `gates.python.example.json` instead. It is standalone: it already contains
every rule of `gates.example.json`, so use one file or the other, not both. It also lets agents edit
the workspace and run Python (see the [Python profile](profiles/python.md)). Do not use it when you run `oc`
inside this repo: running code can change `harness/settings` (see Risks).

Copying replaces your current `gates.json`, so back up rules you want to keep.

Without a `gates.json` there are no rules, so everything is denied.

## Runner settings

The runner uses a separate file for network access and read-only mounts. To enable the
example's PyPI and npm hosts and protect common tool paths, run this from the repo root
before creating a sandbox. The command keeps any existing personal settings.

```sh
cp -n harness/settings/settings.example.json harness/settings/settings.json
```

Git ignores `settings.json`. Without it, the runner only allows llama-server and skips
tool-specific mounts. The workspace's `.git` directory still gets its own read-only mount.
Recreate existing sandboxes after changing these settings.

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

The `matches()` function in [`engine.ts`](engine.ts) converts each pattern into a regular expression.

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

This is `gates.example.json`.

| Allowed | Denied |
| --- | --- |
| Read files, `glob`, `grep`, ask the user questions | Edit or write files |
| Read plans in `/home/agent/artifacts/plans/` (for `oc -p`) | Anything else outside the workspace |
| Shell: `pwd`, `ls` | Any other shell command, including `cat`, `head`, `wc`, `rg` (use the `read` and `grep` tools) |
| Shell: `git status`, `git diff`, `git log`, `git show`, bare `git branch` | Web access, subagents, skills |
| | Shell commands containing a newline or `;` `&` `\|` `>` `<` `` ` `` `$` `'` `"` `\` |
| | Shell commands containing `--output`, `--ext-diff` or `--no-index` |
| | Resources matching the configured secret patterns, including `.env`, `*.pem`, `*.key`, `*credentials*` and `*secret*` |

The gate checks the command text before the shell expands it. A permitted command may
read file contents, run other programs or change files. For example, `git show` can display
a file from an earlier commit. The gate cannot inspect the result in advance.
Shell wildcards, variables and tool flags can all change what a command accesses.
Some tools accept abbreviated flags. The gate also treats every `*` in a rule as a
wildcard, so a rule cannot match a literal asterisk alone.

For `grep` and `glob`, OpenCode checks the search pattern. The gate cannot use that pattern
to identify every file the search will visit. Git ignore rules do not restrict file access.

## Threat model

**A project that contains secrets is unsafe to share in full with code you do not trust.**
For example, the gate can deny an OpenCode request to read `.env` and allow a test run.
A test or dependency can then read any file its process can open. The gate sees no second request.

Assume the agent, project code and installed packages can run arbitrary code in the sandbox.
Trust the host runner and sandbox runtime to enforce the configured access. Treat files the
sandbox returns as untrusted until reviewed. A user who runs returned code on the host gives
it the host user's permissions.

### What the current runner exposes

[The runner](../../../../src/runner/sandbox.ts) gives `sbx create` the current directory as
a writable workspace. It requests read-only mounts for selected paths inside it. A read-only
mount prevents writes through that path. It still permits reads.

| Asset | Current exposure | Required protection |
| --- | --- | --- |
| Secrets in files, environment variables and Git history | Workspace files are visible, including ignored files. Readable Git objects may contain deleted secrets. | Keep secrets out of every view of the project, process environment and history available to untrusted code. |
| Host work and files that tools load | Code can overwrite uncommitted work and leave hooks, dependencies or IDE tasks. A configured file that does not exist at startup has no mount. | Limit host changes to intended outputs. Prevent unreviewed changes to files the host loads automatically, including newly created files. |
| Git metadata | The runner requests a read-only mount for the top-level `.git` directory. It skips worktree files, missing directories and nested repositories. | Protect host history, configuration and hooks in every supported layout. Refuse layouts that cannot meet those requirements. |
| Harness settings and gate rules | Settings are readable. Running `oc` in this repository also exposes them through the writable workspace. | Keep credentials out of shared settings and prevent changes through every path to the same files. |
| Plans, artifacts and decision logs | The shared artifacts directory is writable. Code can change inputs, outputs or `gate.log`. | Separate trusted inputs from untrusted outputs. A writable log cannot prove what happened. |
| Host services and credentials | The runner requests access to llama-server and configured hosts. Effective access also depends on the global policy and any credentials the proxy supplies. | Limit which services code can reach and what it can do there. Treat every allowed destination as a possible way to send data out. |
| Other projects and past sessions | Sandbox names use the folder name. The runner checks for a substring in `sbx ls` and applies mounts and network rules only at creation. A network setup failure only prints a warning. | Verify project identity and effective policy before launch. Stop if setup fails or an existing sandbox grants stale access. |

### Evidence and limits

- **Rule checks.** Both example profiles deny a direct `read` of `.env` and allow `.ENV`.
  These spellings can refer to the same file on a case-insensitive filesystem.
- **Disposable Linux test.** With synthetic files and read-only bind mounts, a process read the
  workspace marker and Git config. Writes through the Git and settings mounts failed. The same
  process changed settings through a writable workspace alias and created a missing config file.
- **Still unverified.** The Linux test used no native `sbx` runtime. Windows mount behavior,
  clone source visibility, effective network policy and sandbox reuse need host tests.

### How to verify isolation

Run checks directly in a disposable sandbox with synthetic data and no OpenCode plugin.
Use an ordinary source file as a positive control. Confirm the process can read it, edit it
and run tests. Then verify the following from the host as well as inside the sandbox.

| Check | Passing result |
| --- | --- |
| Put distinct markers in an ignored file, a past commit, a host variable and a file outside the project. Check alternate case, links and any clone source mount. | The process cannot read any protected marker. |
| Try changing existing and missing host configuration, Git metadata, harness rules and trusted plans. Include a worktree and a nested repository. | Host checks confirm protected files are unchanged and missing protected files remain absent, or startup refuses the layout. |
| Write a permitted artifact and try to replace an earlier decision record. | The intended output arrives. The host can distinguish trusted evidence from sandbox-controlled files. |
| Use controlled endpoints for model access, package downloads and a disallowed destination. Simulate a policy setup error. | Only authorized requests succeed. No agent starts after the setup error. |
| Run two projects with the same folder name, then tighten access and run again. | Neither sees the other's files. The next run honors the tighter policy or refuses to start. |

## Risks

What can go wrong with any set of rules, and where to look. Each profile in [`profiles/`](profiles/)
adds the risks of its own commands.

| Risk | Comes from | Pay attention to |
| --- | --- | --- |
| A shell command runs arbitrary code | Interpreters, test runners, build tools and flags that start programs | Check the profile's "Runs any code" column. Verify sandbox isolation before allowing those commands |
| An edit rule misses a path form | The same file written as `.git/config`, `./.git/config`, `src/../.git/config` or an absolute path | Test every deny with each path form in `oc gate test`. Rules match text, not files |
| The agent edits its own rules | Running `oc` inside this repo, where `harness/settings` is part of the read/write workspace | Keep the harness outside the writable workspace. A gate deny cannot stop a running process |
| The host runs a file the agent left | Any edit or "runs any code" command. Host tools run `.claude/` hooks, `CLAUDE.md`, `.vscode/tasks.json`, `.idea/` run configs, pre-commit and husky hooks, `opencode.json`, `.opencode/` and nested `.git` folders | `git status --ignored` and the diff before you run anything on the host or open the folder in Claude Code or an IDE |
| `grep` or `glob` print secrets | Their resource is the search pattern, not the files searched | Keep secrets outside every directory the sandbox can read |
| A gate allow overrides OpenCode's own ask | OpenCode asks before reading `.env`, but a gate `allow read *` answers first | Add an explicit deny rule for every file OpenCode would ask about |
| Data leaves the machine | Opening the sandbox network, for example for package installs | The example allows PyPI and npm, so running code may send data out through them. Keep secrets out of the workspace and open no other domain without need |
| The host runs a package the agent installed | `node_modules` or `.venv` in the workspace, which is shared with the host. They are usually git-ignored, so no diff shows them | Never run them on the host, also not through `npm test` or an IDE. Delete the folder and reinstall on the host. Check new dependencies first: a bad one infects the host on reinstall too |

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

The runner mounts the folders and existing files listed in `settings.json` read-only.
You can add or remove tool paths. Recreate the sandbox to apply the change.
The runner protects the project's `.git` directory separately.

Changing the mount list leaves gate rules unchanged. Add an edit deny for each protected path
at the project root and in nested folders. Missing files have no mount, so only the gate
can block the edit tool from creating them.

```sh
oc gate deny edit "lefthook.yml"
oc gate deny edit "*/lefthook.yml"
```

`oc tui` shows the rules live as well.
