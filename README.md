# OpenCodeDev

A custom [OpenCode](https://opencode.ai) harness that runs the agent inside a Docker sandbox (`sbx`) and talks to a local model served by `llama-server`. The sandbox is the wall: the agent only sees the current project folder plus a few read-only config mounts.

## What `oc` does

Run `oc` inside any project folder and it will:

1. **Start the model** – launches `llama-server` on `127.0.0.1:8080` if nothing is listening there yet, then waits until `/health` responds.
2. **Create the sandbox** – on first run in a folder, creates a sandbox named `opencode-<folder>` with the mounts listed below and allows it network access to `localhost:8080` only.
3. **Run OpenCode** – starts `sbx run` for that sandbox, passing through any extra arguments.

Later runs in the same folder reuse the existing sandbox.

## Requirements

- Docker with the `sbx` CLI
- `llama-server` (llama.cpp) on your `PATH`
- PowerShell (Windows) or bash (Linux, macOS, WSL)
- `curl` for the bash version

## Setup

1. Clone the repo.
2. Create your env file and set the model:

   ```bash
   cp .env.example .env
   ```

   | Variable | Meaning |
   | --- | --- |
   | `CUSTOM_OC_LLAMA_MODEL` | Hugging Face model reference passed to `llama-server -hf` |
   | `CUSTOM_OC_LLAMA_CONTEXT` | Context size passed to `llama-server -c` |

3. If you don't have an `opencode.jsonc` yet, copy `opencode.jsonc.example` to `opencode.jsonc` and adjust it. The model is served under the alias `qwen3.8`.
4. Load the `oc` function in your shell:

   **PowerShell** – add to your `$PROFILE`:

   ```powershell
   . I:\Programming\OpenCodeDev\oc.ps1
   ```

   `oc.ps1` has the repo path hardcoded in `$root`; change it if you cloned somewhere else.

   **bash** – add to your `~/.bashrc`:

   ```bash
   source /path/to/OpenCodeDev/oc.sh
   ```

   `oc.sh` finds the repo from its own location. Under Git Bash on Windows, set `MSYS_NO_PATHCONV=1` so container paths aren't rewritten.

## Usage

```bash
cd ~/code/my-project
oc
```

Anything after `oc` is forwarded to `sbx run`.

To start over with a fresh sandbox, remove `opencode-<folder>` with `sbx` and run `oc` again. This is also needed after changing the mounts, since they are fixed when the sandbox is created.

## Layout

```
.
├── harness/
│   ├── settings/
│   │   ├── agents/      # your agent definitions (contents git-ignored)
│   │   └── skills/      # your skills (contents git-ignored)
│   └── artifacts/       # files the agent writes back to the host
├── .env.example
├── opencode.jsonc.example
├── opencode.jsonc
├── oc.ps1
└── oc.sh
```

## Sandbox mounts

| Host | Sandbox | Mode |
| --- | --- | --- |
| current folder | workspace | read/write |
| `opencode.jsonc` | `/home/agent/oc-config.jsonc` | read-only |
| `harness/settings` | `/home/agent/custom-oc` | read-only |
| `harness/settings/agents` | `/home/agent/.config/opencode/agents` | read-only |
| `harness/artifacts` | `/home/agent/artifacts` | read/write |

`OPENCODE_CONFIG` points at the mounted config file, so the agent cannot change its own configuration.

## Agents and skills

The contents of `harness/settings/agents` and `harness/settings/skills` are git-ignored, so personal agents and skills stay out of the repo. A `.gitkeep` in each keeps the empty folders in git.

## Notes

- The port (`8080`) and the `llama-server` flags (`-ngl 99`, flash attention, `q8_0` KV cache) are set in the scripts; edit them there.
- The bash version writes the server log to `/tmp/llama-server.log`.
- `llama-server` keeps running after you exit `oc`; stop it yourself when you want the VRAM back.