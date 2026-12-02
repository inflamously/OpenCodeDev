#!/usr/bin/env node
// Cross-platform launcher for the OpenCode sandbox harness.
// Requires Node >= 22.18 (runs .ts natively). Usage: oc [sbx run args...]

import { spawn, spawnSync } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = import.meta.dirname;
const settings = join(root, "harness", "settings");
const artifacts = join(root, "harness", "artifacts");
const port = 8080;
const name = `opencode-${basename(process.cwd())}`;

function env_flag(key: string): string {
  const v = process.env[key];
  if (!v) {
    console.error(`Missing ${key} (set it in ${join(root, ".env")})`);
    process.exit(1);
  }
  return v;
}

function llamaRunning(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ port, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

async function healthy(): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/health`)).ok;
  } catch {
    return false;
  }
}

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

function sbx(args: string[], inherit = true): ReturnType<typeof spawnSync> {
  return spawnSync("sbx", args, { stdio: inherit ? "inherit" : ["inherit", "pipe", "inherit"], encoding: "utf8" });
}

function ensureSandbox(): void {
  const ls = sbx(["ls"], false);
  if (ls.error) {
    console.error(`Failed to run sbx: ${ls.error.message}`);
    process.exit(1);
  }
  if (String(ls.stdout).includes(name)) return;

  // Render the config template with the context size
  const config = join(root, "oc-config.jsonc");
  writeFileSync(
    config,
    readFileSync(join(root, "opencode.template.jsonc"), "utf8").replaceAll(
      "__CUSTOM_OC_CTX__",
      env_flag("CUSTOM_OC_LLAMA_CONTEXT"),
    ),
  );

  const created = sbx([
    "create", "opencode", "--name", name,
    "-e", "OPENCODE_CONFIG=/home/agent/oc-config.jsonc", ".",
    `${config}:/home/agent/oc-config.jsonc:ro`,
    `${join(settings, "agents")}:/home/agent/.config/opencode/agents:ro`,
    `${settings}:/home/agent/custom-oc:ro`,
    `${artifacts}:/home/agent/artifacts`,
  ]);
  if (created.status !== 0) process.exit(created.status ?? 1);

  sbx(["policy", "allow", "network", "--sandbox", name, `localhost:${port}`]);
}

const envFile = join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile); // built-in .env parser (Node >= 20.12)
await ensureModel();
ensureSandbox();
process.exit(sbx(["run", "--name", name, ...process.argv.slice(2)]).status ?? 1);
