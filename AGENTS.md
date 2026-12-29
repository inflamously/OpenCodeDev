# AGENTS.md

Notes for coding agents working on this repo. `README.md` is the user's own documentation and contains only a description, usage and hints: do not edit it unless asked. Put internals and agent-facing notes here instead.

## Sensitive history

Never read, search, copy or display the real `gate.log`. It can contain sensitive commands and paths from other projects. Exclude it from recursive searches and avoid `oc gate log` and `oc tui`, which load history. Use synthetic entries in a temporary directory for tests.

## Host security

Read [SECURITY-MIGRATION.md](SECURITY-MIGRATION.md) before upgrading an existing installation. Keep the launcher and its settings outside writable project mounts. A sandbox running in this repository can change the host launcher itself.

Use [executable.ts](src/runner/executable.ts) for host programs. Only canonical absolute executables from trusted PATH directories outside the project and shared artifacts are eligible. On Windows the resolver requires a drive-qualified PATH directory and an `.exe`. Keep commands run inside the sandbox separate from host executable resolution. Start `llama-server` and `nvidia-smi` with `trustedCwd()`: official llama.cpp builds load any matching `ggml-*.dll` from their working directory, so the project must never be it. Relative paths in `CUSTOM_OC_LLAMA_FLAGS` therefore resolve next to `llama-server`. Use absolute paths. `sbx` still starts in the project because `sbx create` mounts `.`.

The regression suite uses disposable fixtures. Run `node --test "src/**/*.spec.ts" "benchmarks/*.spec.ts" "harness/settings/lib/gate/*.spec.ts"` to include launcher, benchmark, Gate and TUI tests.

Run `npm run lint` and `npm run format:check` before finishing a change. `npm run format` fixes formatting. The linter is oxlint because typescript-eslint does not support TypeScript 7. Its size and complexity warnings mark code worth splitting. `--max-warnings` in `package.json` holds the current count: lower it after a cleanup and never raise it to get a change through. Keep `opencode.template.jsonc` out of the formatter: `ensureConfig()` compares its hash.

## What `oc` does

`oc.ts` runs with Node 22.18+ (native TypeScript, no build step) and is installed with `npm link`. On each run it:

1. Loads `.env` from the repo root.
2. Creates the config if missing (see below).
3. Reuses a healthy, authenticated `llama-server` on `127.0.0.1:8080` or starts one if the port is free. The per-user startup lock `~/.oc-llama-8080.lock` prevents concurrent launches from loading multiple models before the port opens. It tracks the launcher PID, then the server PID, until `/health` succeeds. A later launch can reclaim a dead process's lock. While waiting, `oc` prints new lines from `llama-server.log` in the repo root (git-ignored) and exits if the server dies.
4. Creates sandbox `oc-<folder>-<path-hash>` if missing and requests access to llama-server on each launch (see Network).
5. Checks the workspace's OpenCode service for the active Gate server plugin. An unsuccessful check exits with status 1 before launching a session.
6. Runs `sbx run --name oc-<folder>-<path-hash>`, forwarding extra args and monitoring Gate until the client exits.

`oc -p "<prompt>" [opencode run flags...]` does the same, but runs `sbx run --name oc-<folder>-<path-hash> -- run <prompt> ...` (`promptArgs()` in `src/runner/sandbox.ts`): `sbx` passes everything after `--` to the agent, and `opencode run` answers without the TUI. Hand-off flow: Claude Code writes a plan to `harness/artifacts/plans/<name>.md`, then `oc -p "Follow the plan in /home/agent/artifacts/plans/<name>.md"`. For this handoff, configure the necessary plan directory and read permissions. Headless runs cannot answer `ask`, so automated rules should only allow or deny.

Use `oc --vision` or `oc --vision -p "Describe this screenshot" -f screenshot.png` with a file in the project. Both modes use the configured `llamacpp/local` profile and server alias `local`. OpenCode always advertises image input. Plain `oc` disables the projector with `--no-mmproj`. Vision removes that flag for this launch so `-hf` can fetch the matching projector for the same model. Vision requires `/props` to report `modalities.vision: true`. Close the session that owns port 8080 before switching modes. The launcher leaves other processes alone. In vision mode llama-server downloads `http(s)` image URLs from chat requests. Sandbox code can use this to reach the web through the host, outside `sbx` network rules. Use `--vision` only for projects where that is acceptable.

[llama-auth.ts](src/runner/llama-auth.ts) creates a private random `harness/settings/llama-api-key` under the startup lock. It passes only the path via `--api-key-file`. Health is public. Both new and reused servers must reject anonymous `/props` and accept the local key before launch. OpenCode reads the same file via the read-only settings mount. Keep key contents out of logs, prompts, argv and reports. All sandboxes with that mount can read this key.

### Model lifetime

Ordinary `oc` stops its own server on exit, including after Ctrl+C at any point in startup. To preload a model across sessions, run `oc warm [--vision] [--idle-seconds N]` in a separate terminal. This starts only llama-server with the usual model settings and startup lock. Wait for “Model ready” before launching matching `oc` clients. Each client still prepares its sandbox and checks Gate. If a compatible server already exists, `oc warm` reports it and exits without taking ownership.

The warm server can retain GPU memory until Ctrl+C in its terminal. On builds with `--sleep-idle-seconds`, `--idle-seconds 600` lets llama-server unload the model after ten idle minutes. The port stays occupied and the next inference reloads the weights. Finish active requests before stopping the owner to switch modes or run a fresh-start benchmark.

These management commands skip model and sandbox startup:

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
│   │           ├── permissions.ts
│   │           └── requests.ts
│   └── runner/                   # steps of the oc run pipeline
│       ├── consts.ts             # paths, port, sandbox name
│       ├── env.ts                # .env loading, required env vars
│       ├── llama.ts              # llama-server start + health check
│       ├── settings.ts           # protected paths from settings.json
│       ├── model.ts              # shared process result type
│       ├── config.ts             # user config from template
│       ├── gate.ts               # check Gate at startup and while the client runs
│       └── sandbox.ts            # sbx create/run
├── harness/
│   ├── settings/                 # mounted read-only at /home/agent/custom-oc
│   │   ├── AGENTS.md             # global rules
│   │   ├── opencode.config.jsonc # user config (git-ignored, generated once)
│   │   ├── settings.example.json # starter protected paths
│   │   ├── settings.json         # personal runner settings (git-ignored)
│   │   ├── gates.json            # gate rules (git-ignored, written by `oc gate`)
│   │   ├── gates.example.json    # empty list, default ask
│   │   ├── lib/
│   │   │   └── gate/             # gate engine, shared by plugin, CLI and TUI
│   │   │       ├── gate.md       # gate rules explained for humans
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

## Sandbox identity

`sandboxName()` in `src/runner/consts.ts` resolves the project directory with `realpathSync.native()`. It uses a lowercase folder label and the first 16 hexadecimal digits of the absolute path's SHA-256 hash. The label is at most 43 characters so the full name fits the 63-character limit. Different projects named `app` get distinct names. Directory aliases resolve to the same project. Moving a project changes its name.

`sandboxExists()` in `src/runner/sandbox.ts` matches one complete line from `sbx ls --quiet`. Discovery errors stop startup. The runner uses the same name for creation, network policy and launch. The name identifies a path. Reusing the same path for a different checkout or changing settings can still require a fresh sandbox.

The first run after upgrading creates a new sandbox. Legacy `opencode-<folder>` sandboxes and their private files remain intact. Reinstall sandbox-local dependencies in the new sandbox as needed. Use `sbx ls --quiet` to see the actual names.

## Sandbox mounts

| Host | Sandbox | Mode |
| --- | --- | --- |
| current folder | workspace | read/write |
| `harness/settings` | `/home/agent/custom-oc` | read-only |
| `harness/settings/agents` | `/home/agent/.config/opencode/agents` | read-only |
| `harness/artifacts` | `/home/agent/artifacts` | read/write |
| current folder's `.git` | same path inside the workspace (`I:\a\.git` → `/i/a/.git`) | read-only |
| existing workspace paths in `settings.json` (`protectedFolders` and `protectedFiles`) | same path inside the workspace | read-only |

The `.git` mount sits on top of the read/write workspace (`gitMountArgs()` in `src/runner/sandbox.ts`). Git commands that read (log, diff, status) still work; any write to `.git` fails, also from code the agent runs, so it cannot plant hooks or change config. The `.git` file of a worktree is mounted the same way. The mount is skipped with a warning when `.git` is missing. Sandboxes created before this mount must be recreated.

The paths in `settings.example.json` cover files and folders that Claude Code, IDEs, Git hooks and OpenCode load on the host. At `sbx create`, `hostPathMountArgs()` in `src/runner/sandbox.ts` mounts only existing configured paths read-only. Missing paths stay absent and can be created later in the writable workspace. Nested `.git` folders are not mounted. Single-file mounts go stale when a host editor replaces the file (see Config), so the agent may see an older `CLAUDE.md` until the sandbox is recreated.

At creation the launcher stores requested read-only mounts in `~/.<sandbox-name>.mounts.json`. Before and after the client runs, including after Ctrl+C, it warns about existing configured paths, `AGENTS.md` and `.git` without a recorded mount. An older sandbox may have no record. These warnings do not enforce permissions or verify the daemon's current mounts. Never delete a newly appeared file automatically.

## Network

Before each `sbx run`, `allowModelAccess()` requests only HTTP `POST /v1/chat/completions` on `localhost:8080` for that sandbox. The rule persists. Earlier grants to the whole port can still apply. If the policy command fails, `oc` stops. The next launch requests the same rule again.

Manage all other network permissions directly in `sbx`, including package registries such as PyPI and npm. Existing grants remain in effect until removed in `sbx`. Global, kit and organization policies also affect access.

A bad package may harm the sandbox but must not reach the host, so installed packages stay out of the shared workspace where possible:

- Python: the venv is `/home/agent/venv` (`sandboxVenv`), inside the sandbox. `UV_PROJECT_ENVIRONMENT` points uv there; `harness/settings/AGENTS.md` tells the agent to use it with pip. This is an instruction, not a block: the agent can still create a `.venv` in the workspace. Removing the sandbox removes the venv.
- npm: `node_modules` has to sit in the workspace. Never run one the agent installed on the host: delete it and reinstall there.

## Runner settings

`src/runner/settings.ts` reads the git-ignored `harness/settings/settings.json` at the start of `ensureSandbox()`. To use the tracked example on a fresh checkout, copy it before the first run. Keep any existing personal settings.

```sh
cp -n harness/settings/settings.example.json harness/settings/settings.json
```

| Key | Controls |
| --- | --- |
| `protectedFolders` | folders mounted read-only when they exist |
| `protectedFiles` | files mounted read-only when they exist |

- Add or remove tool paths in the two protection lists. The runner handles the workspace `.git` directory and llama-server separately.
- A missing list is empty. Without `settings.json`, the runner mounts no extra tool paths.
- The runner ignores unknown keys, including misspellings. Broken JSON, a wrong type for a supported setting or an invalid path makes `oc` stop and name the file.
- Use project-relative paths with forward slashes. The runner rejects `..` components and names ending in a dot or space.
- At sandbox creation, `oc` refuses symlinks and junctions in protected paths, including `.git`. This prevents a linked parent from redirecting a mount outside the project.
- The mount lists and gate rules are independent. Add matching edit denies, especially for files that may be absent at sandbox creation.
- Changes apply at `sbx create`: recreate existing sandboxes.
- The port is not a setting: `opencode.template.jsonc` has 8080 hard-coded too.

## Config

- `opencode.template.jsonc` (tracked) is the template. `__CUSTOM_OC_INPUT_CTX__` / `__CUSTOM_OC_OUTPUT_CTX__` are replaced with `CUSTOM_OC_LLAMA_INPUT_CONTEXT` / `CUSTOM_OC_LLAMA_OUTPUT_CONTEXT` from `.env`. Placeholder and key names live in `templateKeys` / `envKeys` in `src/runner/consts.ts`.
- `src/runner/config.ts` → `ensureConfig()` creates `harness/settings/opencode.config.jsonc` from the template **only if it does not exist**. It is the user's customizable config: git-ignored and never overwritten. Deleting it regenerates it.
- For an older personal config, set `providers.llamacpp.models.local.capabilities.input` to `["text", "image"]`. Keep `llamacpp/local` as the default. The OpenCode CLI in the sandbox rejects a top-level `--model` argument.
- `OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc`. Do not mount the config as a single file: single-file bind mounts go stale when an editor replaces the file (new inode). Keep it inside the folder-mounted `harness/settings`.
- Sandbox mounts and env are fixed at `sbx create`. Recreate the affected sandbox to apply changes.

## Rules

OpenCode loads rules from:

- `harness/settings/AGENTS.md`: global rules for every session.
- `harness/settings/rules/*.md`: extra rule files (contents git-ignored). Both are listed under `instructions` in the template.
- `AGENTS.md` in the project folder: picked up by OpenCode automatically. (So this file also applies when `oc` is run inside this repo.)

## Gate

OpenCode owns the live permission prompt. The host manages one personal rule file.

- The template sets OpenCode's base permission to `allow` and denies `experimental.permission.save` to disable native approval storage and replay. Native denials skip the hook.
- Before each launch, [requireGate](src/runner/gate.ts) uses `sbx exec` to query `opencode api plugin.list` for the working directory. Require an active local server plugin named `gate` at `/home/agent/custom-oc/plugins/gate`. The [plugin](harness/settings/plugins/gate/index.ts) must await permission hook registration during setup. An empty inventory during startup gets up to 15 seconds.
- During a run, `monitorGate` checks again one second after each response. A failed check, empty inventory or three-second timeout ends the client with an error. Because the service can outlive a client, `interruptWorkspace` also requests interruption of all active sessions in the checked directory. It reports failures if the service cannot confirm the interruption. Polling leaves a window for unchecked calls. Direct OpenCode launches skip monitoring.
- The plugin replaces incoming allows and asks with the gate decision. Unmatched requests always ask, including with older configs and saved project approvals. Invalid rules deny.
- The [gate library](harness/settings/lib/gate/) is shared by the plugin, CLI and TUI. Keep it dependency-free and use erasable TypeScript.
- The plugin reads `harness/settings/gates.json` on every check. A missing file means no rules. Each entry has `action`, `resource`, `effect` and optional `agent` and `exact` fields. The last matching rule wins per resource. Deny rules ignore case. Gate requires review for grep and shell syntax even on an allow. Across resources, deny takes priority over ask, then allow.
- The CLI and TUI escape terminal controls and invisible formatting before displaying untrusted text. Saved rules keep the original text. The CLI and TUI use the same default of `ask`. The [gate guide](harness/settings/lib/gate/gate.md) explains patterns and saved rules.
- The plugin logs checks to `harness/artifacts/gate.log` (`/home/agent/artifacts/gate.log` in the sandbox). Gate denies explicit requests for this history before evaluating user rules. Approved code can still access shared files. Never use a log entry alone as approval.

## TUI

`oc tui` is a dependency-free terminal UI (raw stdin, ANSI, alternate screen). It needs a TTY.

- Each tab is a `View` (`src/cli/tui/view.ts`): `render(width, height)` returns body lines that already fit, `key()` returns whether to redraw, `status()`/`hints` feed the footer, `dispose()` releases watchers. Register new views in the `views` array in `src/cli/tui/index.ts`.
- Global keys: `1-9`/Tab switch tabs, `q`/Ctrl-C quit. View keys are listed in its `hints`.
- Permissions shows live rules and the default ask. Requests lets the user optionally save an exact allow or deny for future checks across projects. Neither tab answers a live prompt.
- Color helpers in `screen.ts` reset only their own attribute so they nest inside the inverse selection row; `fit()` works on plain text, so pad/truncate before coloring.

## Sandbox safety

- `harness/settings` is mounted read-only at `/home/agent/custom-oc`, so the agent cannot edit its config, rules or skills.
- Exception: when `oc` runs inside this repo, the workspace mount is read/write and exposes the whole repo, including `harness/settings`.
