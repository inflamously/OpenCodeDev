// sbx sandbox: create it on first run and launch it.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { artifacts, name, port, settings } from "./consts.ts";

/** Create the sbx sandbox and allow the model port if it does not exist yet. */
export function ensureSandbox(): void {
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

/** Run the sandbox with extra `sbx run` args and return its exit code. */
export function runSandbox(args: string[]): number {
  return sbx(["run", "--name", name, ...args]).status ?? 1;
}

/** Run the sbx CLI synchronously, inheriting stdio unless `inherit` is false. */
function sbx(args: string[], inherit = true): ReturnType<typeof spawnSync> {
  return spawnSync("sbx", args, { stdio: inherit ? "inherit" : ["inherit", "pipe", "inherit"], encoding: "utf8" });
}
