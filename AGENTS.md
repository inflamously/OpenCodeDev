# AGENTS.md

Notes for coding agents working on this repo. `README.md` is the user's own documentation and contains only a description, usage and hints: do not edit it unless asked. Put internals and agent-facing notes here instead.

## What `oc` does

`oc.ts` runs with Node 22.18+ (native TypeScript, no build step) and is installed with `npm link`. On each run it:

1. Loads `.env` from the repo root.
2. Starts `llama-server` on `127.0.0.1:8080` if nothing is listening there, then polls `/health`. Its output goes to `llama-server.log` in the repo root (git-ignored); while waiting, `oc` prints new log lines and exits if llama-server dies before it is healthy.
3. Creates the config if missing (see below).
4. On the first run in a folder, creates sandbox `opencode-<folder>` and allows network access to the hosts in `settings.json` only (see Network).
5. Runs `sbx run --name opencode-<folder>`, forwarding extra args.

`oc -p "<prompt>" [opencode run flags...]` does the same, but runs `sbx run --name opencode-<folder> -- run <prompt> ...` (`promptArgs()` in `src/runner/sandbox.ts`): `sbx` passes everything after `--` to the agent, and `opencode run` answers without the TUI. Hand-off flow: Claude Code writes a plan to `harness/artifacts/plans/<name>.md`, then `oc -p "Follow the plan in /home/agent/artifacts/plans/<name>.md"`. The example gate rules allow `external_directory` for that folder only. Headless runs cannot answer `ask`, so automated rules should only allow or deny.

Subcommands skip all of the above:

- `oc gate <command>`: manage and test the gate rules (see Gate).
- `oc tui`: terminal UI to check on the harness (see TUI).

## Layout

```
.
├── src/
│   ├── cli/
│   │   ├── gate/                 # `oc gate`
│   │   │   ├── index.ts          # dispatch, usage, --agent parsing
│   │   │   ├── rules.ts          # list, allow|ask|deny, rm
│   │   │   ├── test.ts           # dry-run a check
│   │   │   ├── log.ts            # recent decisions
│   │   │   └── format.ts
│   │   └── tui/                  # `oc tui`
│   │       ├── index.ts          # app loop: tabs, keys, frame
│   │       ├── view.ts           # View interface (one per tab)
│   │       ├── screen.ts         # ANSI helpers
│   │       ├── keys.ts
│   │       └── views/
│   │           └── permissions.ts
│   └── runner/                   # steps of the oc run pipeline
│       ├── consts.ts             # paths, port, sandbox name
│       ├── env.ts                # .env loading, required env vars
│       ├── llama.ts              # llama-server start + health check
│       ├── settings.ts           # settings.json: hosts, extra protected paths
│       ├── model.ts              # shared process result type
│       ├── config.ts             # user config from template
│       └── sandbox.ts            # sbx create/run
├── harness/
│   ├── settings/                 # mounted read-only at /home/agent/custom-oc
│   │   ├── AGENTS.md             # global rules
│   │   ├── opencode.config.jsonc # user config (git-ignored, generated once)
│   │   ├── settings.json         # runner settings: allowed hosts, extra protected paths
│   │   ├── gates.json            # gate rules (git-ignored, written by `oc gate`)
│   │   ├── gates.example.json    # safe read-only rules to copy to gates.json
│   │   ├── gate.md               # gate rules explained for humans
│   │   ├── lib/
│   │   │   └── gate/             # gate engine, shared by plugin, CLI and TUI
│   │   │       ├── index.ts      # public API + file I/O: paths, gates.json, decision log
│   │   │       ├── engine.ts     # pure logic: types, wildcard matching, decision
│   │   │       └── engine.spec.ts # node:test specs, run with `npm test`
│   │   ├── agents/               # contents git-ignored
│   │   ├── rules/                # contents git-ignored
│   │   ├── skills/               # contents git-ignored
│   │   ├── commands/
│   │   └── plugins/
│   │       └── gate/index.ts     # OpenCode V2 plugin: permission "evaluate" hook
│   └── artifacts/                # agent output back to the host (read/write)
├── .env.example
├── opencode.template.jsonc
├── package.json
└── oc.ts                         # entry point: subcommand dispatch + run pipeline
```

`oc.ts` stays at the root as the `bin` entry and only wires things together; logic lives in `src/runner/` and `src/cli/`. Imports between `.ts` files must use the explicit `.ts` extension (Node type stripping does not rewrite specifiers).

## Sandbox mounts

| Host | Sandbox | Mode |
| --- | --- | --- |
| current folder | workspace | read/write |
| `harness/settings` | `/home/agent/custom-oc` | read-only |
| `harness/settings/agents` | `/home/agent/.config/opencode/agents` | read-only |
| `harness/artifacts` | `/home/agent/artifacts` | read/write |
| current folder's `.git` | same path inside the workspace (`I:\a\.git` → `/i/a/.git`) | read-only |
| current folder's host-run paths (built in: `hostFolders`, `hostFiles` in `src/runner/consts.ts`; extra: `settings.json`) | same path inside the workspace | read-only |

The `.git` mount sits on top of the read/write workspace (`gitMountArgs()` in `src/runner/sandbox.ts`). Git commands that read (log, diff, status) still work; any write to `.git` fails, also from code the agent runs, so it cannot plant hooks or change config. It is skipped with a warning when `.git` is missing or is a file (worktree). Sandboxes created before this mount must be recreated.

Host-run paths (`hostPathMountArgs()` in `src/runner/sandbox.ts`) are files and folders that host tools run or load later: `.claude/`, `.vscode/`, `.idea/`, `.husky/`, `.opencode/`, `CLAUDE.md`, `.mcp.json`, `opencode.json(c)`, `.pre-commit-config.yaml`. They are mounted read-only so the agent cannot plant hooks, tasks or instructions that run on the host. At `sbx create`, missing folders are created on the host (empty, so git ignores them) and mounted too, which blocks new files inside them. Missing files are not created, because an empty one changes how the host tool behaves; the gate's edit rules must cover them. Nested `.git` folders are not mounted. Single-file mounts go stale when a host editor replaces the file (see Config), so the agent may see an older `CLAUDE.md` until the sandbox is recreated.

## Network

The sandbox reaches `localhost:8080` (llama-server, built in as `llamaHost` in `src/runner/consts.ts`) and the `allowedHosts` in `harness/settings/settings.json`: `pypi.org` and `files.pythonhosted.org` (PyPI), `registry.npmjs.org` (npm). `ensureSandbox()` allows them once, right after `sbx create`, for that sandbox only. Sandboxes created before a change must be recreated, or allowed by hand with `sbx policy allow network --sandbox opencode-<folder> <hosts>`.

A bad package may harm the sandbox but must not reach the host, so installed packages stay out of the shared workspace where possible:

- Python: the venv is `/home/agent/venv` (`sandboxVenv`), inside the sandbox. `UV_PROJECT_ENVIRONMENT` points uv there; `harness/settings/AGENTS.md` tells the agent to use it with pip. This is an instruction, not a block: the agent can still create a `.venv` in the workspace. Removing the sandbox removes the venv.
- npm: `node_modules` has to sit in the workspace. Never run one the agent installed on the host: delete it and reinstall there.

## Runner settings

`harness/settings/settings.json` (tracked) holds the policy a user may want to change. `src/runner/settings.ts` reads it at the start of `ensureSandbox()`.

| Key | Adds to |
| --- | --- |
| `allowedHosts` | hosts the sandbox may reach; llama-server is built in |
| `protectedFolders` | folders mounted read-only, created when missing |
| `protectedFiles` | files mounted read-only when they exist |

- The file only adds to the built-in values; it cannot remove a protected path or llama-server.
- Missing file: built-in values only. Broken JSON, a wrong type, an unknown key or an invalid entry: `oc` stops and names the file.
- Use project-relative paths with forward slashes. The runner rejects `..` components and names ending in a dot or space.
- At sandbox creation, `oc` refuses symlinks and junctions in protected paths, including `.git`. This prevents a linked parent from redirecting folder creation or a mount outside the project.
- Hosts are names like `pypi.org` or `*.example.com:443`. Ports range from 1 to 65535. A bare `*` is refused.
- The settings apply to every project, so each `protectedFolders` entry is created in every project `oc` opens.
- Extra protected paths need matching edit denies in the gate rules, above all files: a file that does not exist yet is not mounted.
- Changes apply at `sbx create`: recreate existing sandboxes.
- The port is not a setting: `opencode.template.jsonc` has 8080 hard-coded too.

## Config

- `opencode.template.jsonc` (tracked) is the template. `__CUSTOM_OC_INPUT_CTX__` / `__CUSTOM_OC_OUTPUT_CTX__` are replaced with `CUSTOM_OC_LLAMA_INPUT_CONTEXT` / `CUSTOM_OC_LLAMA_OUTPUT_CONTEXT` from `.env`. Placeholder and key names live in `templateKeys` / `envKeys` in `src/runner/consts.ts`.
- `src/runner/config.ts` → `ensureConfig()` creates `harness/settings/opencode.config.jsonc` from the template **only if it does not exist**. It is the user's customizable config: git-ignored and never overwritten. Deleting it regenerates it.
- `OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc`. Do not mount the config as a single file: single-file bind mounts go stale when an editor replaces the file (new inode). Keep it inside the folder-mounted `harness/settings`.
- Sandbox mounts and env are fixed at `sbx create`. Changing them requires removing and recreating `opencode-<folder>` sandboxes.

## Rules

OpenCode loads rules from:

- `harness/settings/AGENTS.md`: global rules for every session.
- `harness/settings/rules/*.md`: extra rule files (contents git-ignored). Both are listed under `instructions` in the template.
- `AGENTS.md` in the project folder: picked up by OpenCode automatically. (So this file also applies when `oc` is run inside this repo.)

## Gate

Deny-by-default control over what agents may do, built on OpenCode V2 permissions.

- The config's base permission rule is `* * ask`. OpenCode runs plugin `evaluate` hooks for `allow` and `ask` decisions (a configured `deny` is final and skips hooks), so every check reaches the gate. If the plugin fails to load, everything falls back to asking the user.
- `harness/settings/plugins/gate/index.ts` registers `ctx.permission.hook("evaluate")` and sets the effect from `decide()`. Errors (e.g. malformed `gates.json`) deny. Denials carry a message the model sees.
- `harness/settings/lib/gate/` is the single engine: rule loading, matching, decision, logging. It lives under `harness/settings` so the sandbox can import it; the host CLI and TUI import it from there too (via `index.ts`). It must stay dependency-free and use erasable TS only (no enums, namespaces or constructor parameter properties).
- Rules: `harness/settings/gates.json` (git-ignored; `gates.example.json` is a tracked read-only starting point), an array of `{ action, resource, effect, agent? }`. Same semantics as OpenCode permissions: whole-value `*`/`?` wildcards, trailing ` *` also matches the bare command, last match wins per resource, any deny across resources denies. No match → deny. Missing file → no rules. Re-read on every check, so `oc gate` edits apply live.
- Decision log: JSON lines in `harness/artifacts/gate.log` (`/home/agent/artifacts/gate.log` in the sandbox). Paths in `lib/gate/index.ts` resolve relative to the file so they work on both sides.
- A gate `allow` overrides OpenCode's own `ask` defaults (e.g. `.env` reads); add explicit deny rules for those.

## TUI

`oc tui` is a dependency-free terminal UI (raw stdin, ANSI, alternate screen). It needs a TTY.

- Each tab is a `View` (`src/cli/tui/view.ts`): `render(width, height)` returns body lines that already fit, `key()` returns whether to redraw, `status()`/`hints` feed the footer, `dispose()` releases watchers. Register new views in the `views` array in `src/cli/tui/index.ts`.
- Global keys: `1-9`/Tab switch tabs, `q`/Ctrl-C quit. View keys are listed in its `hints`.
- Permissions view: rules from `gates.json` with the implicit default deny as the last row; watches the file and redraws on change; shows parse errors instead of rules.
- Color helpers in `screen.ts` reset only their own attribute so they nest inside the inverse selection row; `fit()` works on plain text, so pad/truncate before coloring.

## Sandbox safety

- `harness/settings` is mounted read-only at `/home/agent/custom-oc`, so the agent cannot edit its config, rules or skills.
- Exception: when `oc` runs inside this repo, the workspace mount is read/write and exposes the whole repo, including `harness/settings`.
