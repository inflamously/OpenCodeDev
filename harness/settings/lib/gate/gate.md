# Gate permissions

The gate helps prevent mistakes in OpenCode tool requests. Once a command starts,
its code can read, write and connect to anything the sandbox permits.

| Responsibility | What it covers |
| --- | --- |
| Gate | Decides whether to allow, ask about or deny a tool request before it runs. |
| `sbx` | Isolates running code from the host and enforces mounts and network policy. |
| Git review | Shows changes to tracked files. Check untracked and ignored files separately. |

## Answer once in OpenCode

OpenCode passes the request to the gate before showing a prompt. An `allow`
runs the tool immediately. A `deny` blocks it. An `ask` or an unmatched request
gives you one prompt in OpenCode. Your answer covers that request only.
**You never need to open `oc tui` to approve a request.**

The [template](../../../../opencode.template.jsonc) sets OpenCode's base
permission to `allow` and disables saving and replaying approvals through
`experimental.permission.save`. Native denials still block requests before
the plugin runs.

## Gate monitoring

Before opening a session or sending a prompt, `oc` checks the OpenCode service
for an active Gate server plugin from the mounted settings directory.
**If Gate is missing, failed or unverifiable, `oc` exits with status 1.**
The [check](../../../../src/runner/gate.ts) waits up to 15 seconds for an empty
plugin list to populate. It runs on every launch, including sandbox reuse.

During interactive and headless runs, `oc` checks again one second after each
response. A failed check or a three-second timeout stops the client. OpenCode
can keep working after the terminal closes, so `oc` also asks the server to
interrupt **all active sessions in the checked directory**, including other
terminals using that directory. If the service is unreachable, work may
continue and `oc` prints a warning.

Tools can run between checks and completed edits remain on disk. Launching
OpenCode directly skips monitoring. Use the sandbox's `--workdir` option to
select the directory to check. The runner refuses detached runs, private
servers (`--standalone`) and new worktrees (`--worktree`) because it cannot
monitor those sessions through the checked service.

The runner preserves existing `opencode.config.jsonc` files. Older configs can
still show **Always allow**. The gate ignores these sandbox approvals. To
use the new defaults, merge the template's `permissions` and `policies` entries
into your config and restart OpenCode.

## Save a rule for future requests

Open `oc tui` on the host and press `2` for **Requests**. Use ↑ and ↓ to select
a recent check. Press `a` to always allow, `d` to always deny or `x` to hide the
row for this TUI session. No key in this tab answers a running prompt.

The tab groups repeated `ask` checks from the last 200 gate log entries by agent,
action and resource. It hides resources already allowed or denied by gate rules.
The log records checks, including preflight checks, so a row may appear even
when OpenCode never displayed a prompt. It does not record your answer.

Review the full request before saving. Terminal controls and invisible formatting
appear as escape sequences. Saving preserves the original resource text. The log is writable by sandbox code.
Saving appends an exact rule to `harness/settings/gates.json` on the host. It
applies across **all projects** using this harness and to the named agent, or
all agents if none was recorded. Changing models leaves the rule in place.
Use `oc gate list` and `oc gate rm <number>` to undo a saved rule.

## How decisions work

Gate denies resources that explicitly name `gate.log` or invoke `oc gate log`,
even when a user rule allows them. This protects against accidental requests for
sensitive history. Approved scripts and broad directory searches can still read
the shared file. Host history commands and the Requests tab remain available.

The [plugin](../../plugins/gate/index.ts) reads one ordered list on every check.
With a missing file or [empty list](../../gates.example.json), other checks ask.

- Each rule has an `action`, a `resource`, an `effect` (`allow`, `deny` or `ask`)
  and an optional `agent`. The last matching rule wins per resource.
  Denies ignore case to cover Windows-backed mounts. Allows and asks remain
  case-sensitive. Put sensitive denies after broad allows.
- Patterns match the whole value. `*` matches any text, `?` one character and a
  trailing ` *` makes arguments optional. Rules saved from Requests use
  `"exact": true` so wildcard characters stay literal.
- Gate asks before allowing shell commands with expansion, quoting, redirection,
  command separators or control characters. Even an exact allow cannot skip
  this check. Plain arguments like `git diff HEAD~1` still follow the rules.
- Gate also asks for `grep`. OpenCode 2.6.6 passes the expression without the
  searched paths, so Gate cannot apply file restrictions to the actual targets.
  Explicit denials still block these requests. The Requests tab refuses to save
  an allow that could never take effect.
- A denial blocks the entire request. Otherwise, any `ask` requests confirmation.
  A malformed rules file blocks requests. Headless runs cannot answer prompts.

Use `oc gate test <action> <resource>` for a dry run with the same rules. The host commands
`oc gate allow`, `oc gate deny` and `oc gate ask` still accept patterns.

## Threat model

**Workspace edits reach the host immediately.** Review `git diff`, `git diff --cached`
and `git status --ignored` before running changed code or opening the project in
tools that load it automatically. Git cannot recover every uncommitted edit.

- Keep credentials outside shared directories and accessible Git history. Ignored
  files and read-only mounts are still readable.
- The [runner](../../../../src/runner/sandbox.ts) requests read-only mounts for the
  top-level `.git` directory and existing paths in `settings.json`. Missing paths, nested
  repositories and alternate writable paths can remain exposed. Recreate the
  sandbox after changing mounts.
- Keep the harness outside the writable project. Treat shared artifacts and logs
  as editable by sandbox processes.
- The runner requests the local chat completion endpoint automatically. The rule persists. Manage other grants
  directly in `sbx`. Existing and global policies still apply.

The [runner tests](../../../../src/runner/sandbox.spec.ts) check setup and reuse.
A separate Linux mount test confirmed direct edits, readable workspace files and
blocked writes through read-only mounts. Windows mounts and effective network
access still need host verification.
