// sbx sandbox: create it on first run and launch it.

import {spawnSync} from "node:child_process";
import {join} from "node:path";
import {artifacts, name, port, settings} from "./consts.ts";
import type {OcProcessInstance} from "./model.ts";

function testSbxInstance() {
    const ls = spawnSync("sbx", ["ls"], {
        stdio: ["inherit", "pipe", "inherit"],
    })

    if (ls.error) {
        console.error(`Failed to run sbx: ${ls.error.message}`);
        process.exit(1);
    }

    return String(ls.stdout).includes(name);
}

/** Create the sbx sandbox and allow the model port if it does not exist yet. */
export function ensureSandbox(): void {
    if (!testSbxInstance()) {
        const created = sbx(buildSbxArgs());
        if (created.kind === 'sync' && created.status !== 0) process.exit(created.status);

        sbx(["policy", "allow", "network", "--sandbox", name, `localhost:${port}`]);
    }
}

/** Run the sandbox with extra `sbx run` args; the result's status is its exit code. */
export function runSandbox(args: string[]) {
    return sbx(["run", "--name", name, ...args]);
}

function buildSbxArgs() {
    return [
        "create", "opencode", "--name", name,
        "-e", "OPENCODE_CONFIG=/home/agent/custom-oc/opencode.config.jsonc", ".",
        `${join(settings, "agents")}:/home/agent/.config/opencode/agents:ro`,
        `${settings}:/home/agent/custom-oc:ro`,
        `${artifacts}:/home/agent/artifacts`,
    ]
}

/** Run the sbx CLI synchronously, inheriting stdio unless `inherit` is false. */
function sbx(args: string[], inherit = true): OcProcessInstance {
    const process = spawnSync(
        "sbx",
        args,
        {stdio: inherit ? "inherit" : ["inherit", "pipe", "inherit"], encoding: "utf8"}
    );

    return {
        kind: 'sync',
        process,
        pid: process.pid,
        status: process.status ?? 1
    }
}
