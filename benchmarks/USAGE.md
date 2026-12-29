# Measure OpenCode startup

## Review before running

Apply [the authentication migration](../SECURITY-MIGRATION.md) first. Live runs
use the same protected llama-server as `oc`. They may create the private key
file on first launch. Reuse requires an authenticated `/props` response.
Keep host tools in absolute PATH directories outside the benchmark workspace.
The NVIDIA sampler skips GPU measurements if no trusted executable exists.


1. [startup.ts](startup.ts) reads the repo's `.env`, selects history or live mode,
   and prints JSON. The PowerShell command below redirects that output to a file.
2. [measure.ts](measure.ts) reads `llama-server.log` and calculates timings.
   History mode ends here. It never imports the live launcher.
3. [host.ts](host.ts) starts one Node child per live invocation. With `--memory`
   it also runs and stops its own `nvidia-smi` query.
4. [trial.ts](trial.ts) calls [oc.ts](../oc.ts). The normal launcher can write
   config and logs, download a model, create a sandbox and grant it access to
   port 8080. If the sandbox is ready while a new model is still loading,
   one early plugin query can start the workspace's OpenCode service. The
   service can outlive a failed model load. The launcher checks Gate again
   after granting access and stops its own model server when the child exits.

The prompt asks for no tools. Gate still controls permissions. If OpenCode
uses a tool, the benchmark discards the result after the fact. Run in an
idle workspace because a Gate failure can interrupt other sessions there.

## Run a live benchmark

If a model is already cached, try one bounded run first. Wait for any previous
benchmark to exit before starting it.

```powershell
node benchmarks/startup.ts --offline --model-timeout 60
```

The benchmark runs the same model lookup as ordinary `oc`. Set
`CUSTOM_OC_LLAMA_SOURCE` in the environment or repo `.env` to choose a mode.

| Mode | On a new text server |
| --- | --- |
| `auto` (default) | Open matching cached weights directly. Use llama.cpp's `-hf` on a miss. |
| `hf` | Always use `-hf`. Use this to let llama.cpp check for an updated model. |
| `offline` | Pass `--offline` and fail if the required weights are missing. |

The benchmark's `--offline` switch selects `offline` for one run. A cache
hit in `auto` skips remote update checks. For text models named
`owner/name-GGUF:quant`, the [cache lookup](../src/runner/llama-cache.ts)
checks for the GGUF header in every required file in one snapshot.
It prefers the revision in `refs/main`. If that
reference is missing or incomplete, it picks the most recently modified
complete snapshot directory on this machine. Local timestamps may differ
from the publication order on Hugging Face.

The launcher passes the single file or first shard directly via `-m`.
It prints the selected revision and records it in `config.revision`. To
repeat a measurement, add `--revision` followed by that full ID to the
`--offline` command. An unavailable ID stops the benchmark and lists the
complete revisions. Start with port 8080 free so the selected file is used.
The benchmark cannot verify the revision of an existing server.

Only llama-server validates the full contents. Vision, explicit Hugging
Face file overrides and other model names keep llama.cpp's `-hf` resolver.
The lookup never repairs or deletes cached files.

It leaves `.env` and existing servers alone. OpenCode and the sandbox keep
their normal network settings. Record cache-only results separately.

The benchmark waits up to 120 seconds by default for a new server to pass
`/health`. It reports progress to stderr every ten seconds while waiting.
On timeout it releases the startup lock and stops the server it started.
Increase `--model-timeout` for intentional downloads. The deadline covers
model startup only. Ordinary `oc` keeps its existing behavior.

Run these commands on the host that normally runs `oc`. Use the same workspace,
model, context, flags, hardware and software versions for each comparison.
The examples assume the repository root. From another workspace, pass the
absolute path to `benchmarks/startup.ts` so `oc` uses that workspace's sandbox.

```powershell
node benchmarks/startup.ts --runs 5 --memory > "$env:TEMP\oc-baseline.json"
```

Each trial launches the real headless runner with a fixed prompt and an archived
session. Normal sandbox setup, network policy and Gate checks apply. The model
may download files on first use. Run without other clients for a clean baseline.

- With port 8080 free, each trial starts a server, measures one answer, then
  launches another client against that server. The first launcher stays alive
  through the second answer and stops its own server on exit.
- With a compatible server already running, all trials measure reuse. Confirm
  that server runs the intended model and settings. The report records the
  requested configuration. The launcher checks health and vision mode.
- Add `--vision` for a separate series including projector startup. The prompt
  stays text-only. Run each mode separately.
- A new server can still read from the OS file cache. Keep the first run after
  reboot separate from repeat loads. The benchmark never flushes the OS cache.
  The second answer may also benefit from prompt caching and a warm sandbox.
- `--memory` samples system-wide used RAM and per-device NVIDIA memory every
  250 ms through client exit. Other applications count too. Missing GPU data
  appears as `null`. Use the same sampling mode throughout a comparison.

## Compare llama-server loading flags

With port 8080 free and the original workspace idle, run this on the host.

```powershell
node benchmarks/load-flags.ts --memory
```

[load-flags.ts](load-flags.ts) checks the model, context, prompt and offline
flags against [baseline.json](baseline.json). It pins the saved GGUF revision.
It reads `llama-server --help` and tests only the supported switches below.
Each row uses the live benchmark described above, with a 120-second limit
on model startup. Expect up to five server starts and ten archived answers.

| Row | Change for this server only |
| --- | --- |
| baseline | Original offline settings |
| `--no-warmup` | Skip the empty inference pass. The first prompt may take longer. |
| `--load-mode none` or `--no-mmap` | Read weights without memory mapping. RAM usage may rise. |
| `--no-kv-offload` | Keep the KV cache on the CPU. This may free VRAM and slow prompt processing. |
| baseline | Repeat the original settings after the files and sandbox have been used. |

The script leaves GPU layer selection, context length, cache precision and
your `.env` unchanged. It never flushes the OS file cache. Each row reports
the new server's timings and memory peaks. `reusedMs` measures time to first
token on the second invocation. Compare `modelReadyMs` and `firstTokenMs`
together. A faster health check can move work into `afterGateMs`. If the
baseline rows differ substantially, repeat before picking a setting.

### Windows result on the RTX 5090

These are milliseconds from one comparison using the revision in
`baseline.json` and a 65,536-token context. The first baseline spent
7,943 ms checking Gate. The final baseline spent 301 ms there.

| Setting | Model ready | First token | Reused |
| --- | ---: | ---: | ---: |
| Original, first | 12,802 | 23,498 | 1,012 |
| `--no-warmup` | 10,262 | 13,194 | 1,128 |
| `--load-mode none` | 5,165 | 8,371 | 1,075 |
| `--no-kv-offload` | 10,219 | 15,175 | 1,027 |
| Original, last | 10,236 | 13,155 | 1,268 |

To use the fastest measured setting on a compatible build, add
`CUSTOM_OC_LLAMA_TEXT_LOAD_MODE=none` to the repo's `.env`. Remove that line
to restore llama-server's default. The setting affects new text servers only.
`oc --vision` ignores it. An explicit load mode in `CUSTOM_OC_LLAMA_FLAGS`
takes priority. The comparison temporarily ignores the text preference so
both original rows stay reproducible. A first load after reboot may differ.

## Read the report

All client milestones measure milliseconds from starting the Node launcher.
`serverStartMs` is null for reuse. `modelReadyMs`, `sandboxReadyMs` and
`gateReadyMs` include all earlier work. `clientExitMs` includes the full answer.

- `openCodeWarmup` reports the start and end of the early plugin query, or
  `null` if skipped. Both timestamps use the launcher start as zero. An
  `empty` result means OpenCode had no plugins to report yet. Even an
  `active` result requires a fresh check before the client launches.
- `sandboxReadyMs - modelReadyMs` includes any remaining sandbox setup,
  unfinished warmup and the model access grant. Some work overlaps the
  model load, so adding the full warmup duration would count it twice.
- `gateChecksMs` lists individual query durations during final verification.
  `gateReadyMs - sandboxReadyMs` also includes the 250 ms waits between
  attempts. Compare these with the warmup and `firstTokenMs` to see whether
  the launch got faster overall.

`firstTokenMs` uses the start of the first nonempty reasoning or text part
that OpenCode records. `firstTextMs` uses the first answer text. OpenCode may
buffer tokens before creating a part. Keep the host and sandbox clocks in sync.
The benchmark rejects timestamps outside the client window, errors, tool calls
and missing timed answers. It reports the median and nearest-rank p95 for each
server state. Use at least 20 samples per state to interpret p95.

## Inspect historical server starts

```sh
node benchmarks/startup.ts --history
node benchmarks/startup.ts --history --vision
```

This reads only `llama-server.log` and the model settings. It selects completed
starts matching the model label and slot context. A multimodal load marker
identifies vision runs. Live reports use only new log bytes for each pair.

Server times use the server's own clock. `beforeLoadMs` covers setup and
model resolution, including any download. `loadToThreadpoolMs` combines
weight loading, disk reads, device transfers and initialization. The log cannot
separate overlapping disk and GPU work. `threadpoolToSlotsMs` includes any
projector load. `slotsToListenMs` covers final setup. `listenMs` is the total
server time through listening. Missing thread-pool markers give null splits.
`symlinkFailed` records a file-finalization warning, which alone cannot identify
the cause of a slow start.

### Historical reference, 2026-12-29

Medians from the available Qwen4-35B-A3B UD-Q4_K_XL log with 65,536 tokens
per slot. The log mixes cache states and launch flags. It cannot establish
end-to-end first-token times or measure server reuse.

| Mode | Starts | Before load | Load to thread pool | Thread pool to slots | Slots to listen | Total to listen |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Text | 26 | 466 ms | 8,967 ms | 121 ms | 4 ms | 9,608 ms |
| Vision | 5 | 486 ms | 8,713 ms | 636 ms | 4 ms | 9,889 ms |

The two longest text starts spent 452 and 626 seconds before model loading.
Both logged a Windows symlink failure during file finalization. Compare
cached and offline resolution separately from weight-loading experiments.
