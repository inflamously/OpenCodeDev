# AGENTS.md

Notes for coding agents working on this repo. `README.md` is the user's own documentation and contains only a description, usage and hints: do not edit it unless asked. Put internals and agent-facing notes here instead.

## What `oc` does

`oc.ts` runs with Node 22.18+ (native TypeScript, no build step) and is installed with `npm link`. On each run it:

1. Loads `.env` from the repo root.
2. Starts `llama-server` on `127.0.0.1:8080` if nothing is listening there, then polls `/health`. Its log goes to `<tmpdir>/llama-server.log`.
3. Creates the config if missing (see below).
4. On the first run in a folder, creates sandbox `opencode-<folder>` and allows network access to `localhost:8080` only.
5. Runs `sbx run --name opencode-<folder>`, forwarding extra args.

## Layout

```
.
├── src/
│   └── runner/                   # steps of the oc run pipeline
│       ├── consts.ts             # paths, port, sandbox name
│       ├── env.ts                # .env loading, required env vars
│       ├── model.ts              # llama-server start + health check
│       ├── config.ts             # user config from template
│       └── sandbox.ts            # sbx create/run
├── harness/
│   ├── settings/                 # mounted read-only at /home/agent/custom-oc
│   │   ├── AGENTS.md             # global rules
│   │   ├── opencode.config.jsonc # user config (git-ignored, generated once)
│   │   ├── agents/               # contents git-ignored
│   │   ├── rules/                # contents git-ignored
│   │   ├── skills/               # contents git-ignored
│   │   ├── commands/
│   │   └── plugins/
│   └── artifacts/                # agent output back to the host (read/write)
├── .env.example
├── opencode.template.jsonc
├── package.json
└── oc.ts                         # entry point: run pipeline only
```

`oc.ts` stays at the root as the `bin` entry and only wires the steps together; logic lives in `src/runner/`. Imports between `.ts` files must use the explicit `.ts` extension (Node type stripping does not rewrite specifiers).

## Sandbox mounts

| Host | Sandbox | Mode |
| --- | --- | --- |
| current folder | workspace | read/write |
| `harness/settings` | `/home/agent/custom-oc` | read-only |
| `harness/settings/agents` | `/home/agent/.config/opencode/agents` | read-only |
| `harness/artifacts` | `/home/agent/artifacts` | read/write |

## Config

- `opencode.template.jsonc` (tracked) is the template. `__CUSTOM_OC_CTX__` is replaced with `CUSTOM_OC_LLAMA_CONTEXT` from `.env`.
- `src/runner/config.ts` → `ensureConfig()` creates `harness/settings/opencode.config.jsonc` from the template **only if it does not exist**. It is the user's customizable config: git-ignored and never overwritten. Deleting it regenerates it.
- `OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc`. Do not mount the config as a single file: single-file bind mounts go stale when an editor replaces the file (new inode). Keep it inside the folder-mounted `harness/settings`.
- Sandbox mounts and env are fixed at `sbx create`. Changing them requires removing and recreating `opencode-<folder>` sandboxes.

## Rules

OpenCode loads rules from:

- `harness/settings/AGENTS.md`: global rules for every session.
- `harness/settings/rules/*.md`: extra rule files (contents git-ignored). Both are listed under `instructions` in the template.
- `AGENTS.md` in the project folder: picked up by OpenCode automatically. (So this file also applies when `oc` is run inside this repo.)

## Sandbox safety

- `harness/settings` is mounted read-only at `/home/agent/custom-oc`, so the agent cannot edit its config, rules or skills.
- Exception: when `oc` runs inside this repo, the workspace mount is read/write and exposes the whole repo, including `harness/settings`.
