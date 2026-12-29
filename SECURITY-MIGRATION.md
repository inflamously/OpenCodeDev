# Upgrading an existing Windows installation

Keep the launcher in a trusted directory outside projects shared with untrusted
code. Keep private settings and the model key out of Git. These steps preserve
your existing configuration. No sandbox or personal file needs to be deleted.

## 1. Connect OpenCode to the authenticated server

In `harness/settings/opencode.config.jsonc`, under
`providers.llamacpp.settings`, add this line **before** the existing `baseURL`
line. Keep the braces in the value exactly as shown.

```jsonc
"apiKey": "{file:/home/agent/custom-oc/llama-api-key}",
```

This is a file reference. Never paste an actual key into the config. Only use
this reference with your own local llama.cpp provider. Keep its URL at
`http://host.docker.internal:8080/v1`. See [the template](opencode.template.jsonc).
Existing configs stay untouched by the launcher. Ordinary sessions and live
benchmarks stop with a migration message when the reference is missing.

Finish any active requests. If you have an older `oc warm` terminal, use Ctrl+C
there. For an older session you started, close that session normally. Leave
unrecognized processes on port 8080 alone. Start `oc` from your usual trusted
project. The first server launch creates `harness/settings/llama-api-key`.
The server must support `--api-key-file` and a protected `/props` endpoint.
Remove conflicting key, host or port overrides from custom llama flags.
If an existing OpenCode service still has the old config cached, restart that
service after its clients have exited.

The key protects inference from clients without the key. Health stays public.
All sandboxes with the settings mount can read the key. Windows inherits file
permissions from the settings directory. Keep that folder private to your
Windows account. Use the key only for this local service.

## 2. Check host programs and workspace protections

Keep `sbx.exe`, `llama-server.exe` and optional `nvidia-smi.exe` in trusted
absolute PATH directories outside the shared project and shared artifacts.
The launcher ignores relative directories and linked executables that resolve
inside those locations. It refuses to run an untrusted required tool.

`llama-server` now starts in its own folder, so a planted `ggml-*.dll` in the
project is not loaded. Use absolute paths in `CUSTOM_OC_LLAMA_FLAGS`.

`cmd.exe` looks for `node.exe` in the current folder before `PATH`, which the
launcher cannot prevent. Start `oc` from PowerShell, or run this once and open a
new terminal:

```powershell
setx NoDefaultCurrentDirectoryInExePath 1
```

Add `"AGENTS.md"` to the existing `protectedFiles` array in
`harness/settings/settings.json`. Preserve the other entries. This affects
new sandbox mounts. Keep any existing sandbox until you have saved its
private work and are ready to recreate it. Missing paths can still appear
later. Review warnings before running host tools or trusting newly added files.

## 3. Review previous network grants and Gate behavior

New sandbox access requests cover only HTTP `POST /v1/chat/completions` at
`localhost:8080`. Use a version of `sbx` that supports HTTP method and path
rules. Rules persist after a session. An older, broader grant can still apply.
Use `sbx ls --quiet` to identify the relevant workspace and review its local
policy when idle. Remove only grants you recognize and no longer need.
The launcher leaves existing grants in place because other clients can share them.

To replace an old grant for the whole port, close the sessions of that sandbox
and run this command. The next `oc` adds the narrow rule again.

```powershell
sbx policy rm network --sandbox <sandbox-name> --resource localhost:8080
```

`--vision` weakens network isolation: llama-server fetches image URLs that
sandbox code sends to it. Avoid it for projects with untrusted code.

Reload the Gate plugin by restarting the affected OpenCode service when idle.
Case-insensitive deny matching, shell review and grep review may cause more
prompts. Headless runs cannot approve them. Check the [Gate guide](harness/settings/lib/gate/gate.md)
before changing saved rules.
