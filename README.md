# OpenCodeDev

A custom [OpenCode](https://opencode.ai) harness that runs the agent inside a Docker sandbox (`sbx`) and talks to a local model served by `llama-server`. The sandbox is the wall: the agent only sees the current project folder plus a few read-only config mounts.

## Usage

**Requirements:** Docker with the `sbx` CLI, `llama-server` (llama.cpp) on your `PATH`, Node.js 22.18+.

**Setup** (once):

```bash
cp .env.example .env   # set CUSTOM_OC_LLAMA_MODEL, CUSTOM_OC_LLAMA_CONTEXT, optional CUSTOM_OC_LLAMA_FLAGS
npm link               # installs the `oc` command globally
```

**Run** inside any project folder:

```bash
cd ~/code/my-project
oc
```

This starts the model if needed, creates a sandbox `opencode-<folder>` on first run, and opens OpenCode in it.

**Customize** in `harness/settings/`:

| What | Where |
| --- | --- |
| OpenCode config | `opencode.config.jsonc` (created on first run) |
| Rules for every session | `AGENTS.md`, `rules/*.md` |
| Agents | `agents/` |
| Skills | `skills/` |

Rules for a single project go in an `AGENTS.md` in that project's folder.

## Hints

- Anything after `oc` is forwarded to `sbx run`.
- Config and rule changes apply the next time OpenCode starts; no new sandbox needed.
- Delete `harness/settings/opencode.config.jsonc` to regenerate it from `opencode.template.jsonc`, e.g. after changing the context size.
- To start over with a fresh sandbox, remove `opencode-<folder>` with `sbx` and run `oc` again.
- Your config, rules, agents and skills are git-ignored, so they stay out of the repo.
- Files the agent should hand back to you go to `harness/artifacts/`.
- `llama-server` keeps running after you exit `oc`; stop it yourself when you want the VRAM back. Its log is `llama-server.log` in your temp folder.
- The port (`8080`) and default `llama-server` flags are set in `oc.ts`.
