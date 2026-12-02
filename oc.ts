#!/usr/bin/env node
// Cross-platform launcher for the OpenCode sandbox harness.
// Requires Node >= 22.18 (runs .ts natively). Usage: oc [sbx run args...]

// ---------------------------------------------------------------- imports

import { spawn, spawnSync } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// ----------------------------------------------------------------- consts

const root = import.meta.dirname;
const settings = join(root, "harness", "settings");
const artifacts = join(root, "harness", "artifacts");
const port = 8080;
const name = `opencode-${basename(process.cwd())}`;

// --------------------------------------------------------- functions: core

/** Start llama-server in the background if needed and wait until it is healthy. */
async function ensureModel(): Promise<void> {
  if (await llamaRunning()) return;

  const log = openSync(join(tmpdir(), "llama-server.log"), "a");
  const extra = (process.env.CUSTOM_OC_LLAMA_FLAGS ?? "").split(/\s+/).filter(Boolean);
  const args = [
    "-hf", env_flag("CUSTOM_OC_LLAMA_MODEL"),
    "--alias", "local", "--jinja", "-ngl", "99",
    "-c", env_flag("CUSTOM_OC_LLAMA_CONTEXT"),
    "--host", "127.0.0.1", "--port", String(port),
    ...extra,
  ];
  spawn("llama-server", args, { detached: true, stdio: ["ignore", log, log], windowsHide: true })
    .on("error", (e) => {
      console.error(`Failed to start llama-server: ${e.message}`);
      process.exit(1);
    })
    .unref();

  console.log("Waiting for model...");
  while (!(await healthy())) await sleep(2000);
}

/** Create the sbx sandbox and allow the model port if it does not exist yet. */
function ensureSandbox(): void {
  const ls = sbx(["ls"], false);
  if (ls.error) {
    console.error(`Failed to run sbx: ${ls.error.message}`);
    process.exit(1);
  }
  if (String(ls.stdout).includes(name)) return;

  const created = sbx([
    "create", "opencode", "--name", name,
    "-e", "OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc", ".",
    `${join(settings, "agents")}:/home/agent/.config/opencode/agents:ro`,
    `${settings}:/home/agent/custom-oc:ro`,
    `${artifacts}:/home/agent/artifacts`,
  ]);
  if (created.status !== 0) process.exit(created.status ?? 1);

  sbx(["policy", "allow", "network", "--sandbox", name, `localhost:${port}`]);
}

// --------------------------------------------------------- functions: utils

/**
 * Create the user's config from the template on first run; never overwrite it afterwards.
 * It lives in harness/settings (a folder mount), so host edits reach the sandbox live.
 */
function ensureConfig(): void {
  const config = join(settings, "opencode.config.jsonc");
  if (existsSync(config)) return;
  writeFileSync(
    config,
    readFileSync(join(root, "opencode.template.jsonc"), "utf8").replaceAll(
      "__CUSTOM_OC_CTX__",
      env_flag("CUSTOM_OC_LLAMA_CONTEXT"),
    ),
  );
}

/** Return a required env var or exit with an error. */
function env_flag(key: string): string {
  const v = process.env[key];
  if (!v) {
    console.error(`Missing ${key} (set it in ${join(root, ".env")})`);
    process.exit(1);
  }
  return v;
}

/** Resolve true if something accepts TCP connections on the llama port. */
function llamaRunning(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ port, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

/** Resolve true if llama-server's /health endpoint reports ok. */
async function healthy(): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/health`)).ok;
  } catch {
    return false;
  }
}

/** Run the sbx CLI synchronously, inheriting stdio unless `inherit` is false. */
function sbx(args: string[], inherit = true): ReturnType<typeof spawnSync> {
  return spawnSync("sbx", args, { stdio: inherit ? "inherit" : ["inherit", "pipe", "inherit"], encoding: "utf8" });
}

// ------------------------------------------------------------------- main

const envFile = join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile); // built-in .env parser (Node >= 20.12)
await ensureModel();
ensureConfig();
ensureSandbox();
process.exit(sbx(["run", "--name", name, ...process.argv.slice(2)]).status ?? 1);
