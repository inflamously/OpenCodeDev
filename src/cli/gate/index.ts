// `oc gate`: manage and test the gate rules used by the OpenCode gate plugin.

import {defaultEffect, gatesFile} from "../../../harness/settings/lib/gate/index.ts";
import {escapeField} from "./format.ts";
import {showLog} from "./log.ts";
import {add, list, rm} from "./rules.ts";
import {test} from "./test.ts";

const usage = `Usage: oc gate <command>

  list                                   Show rules (default command)
  allow|ask|deny <action> <resource>     Append a rule (last match wins)
  rm <n>                                 Remove rule n (from list)
  test <action> <resource>...            Show what the gate decides
  log [n]                                Show the last n decisions (default 20, from the last 1 MiB)

Options: --agent <id>   Limit a rule / test to one agent (wildcards allowed)

Unmatched requests default to ${defaultEffect}. Patterns: * = anything, ? = one char.
Actions: shell, read, edit, glob, grep, webfetch, websearch, subagent, skill, question, ... or *
Rules: ${gatesFile}`;

/** Run `oc gate` with its args and return the exit code. */
export function gate(argv: string[]): number {
    try {
        const {args, agent} = parse(argv);
        const [cmd = "list", ...commandArgs] = args;
        switch (cmd) {
            case "list":
                return list();
            case "allow":
            case "ask":
            case "deny":
                return add(cmd, commandArgs, agent);
            case "rm":
                return rm(commandArgs);
            case "test":
                return test(commandArgs, agent);
            case "log":
                return showLog(commandArgs);
            case "help":
            case "--help":
            case "-h":
                console.log(usage);
                return 0;
            default:
                console.error(`Unknown command: ${escapeField(cmd)}\n\n${usage}`);
                return 1;
        }
    } catch (e) {
        console.error(escapeField((e as Error).message));
        return 1;
    }
}

/** Split out `--agent <id>`; everything else stays positional. */
function parse(argv: string[]) {
    const args: string[] = [];
    let agent: string | undefined;
    const tokens = argv.values();
    for (const arg of tokens) {
        if (arg === "--agent") {
            agent = tokens.next().value;
            // Without this check the rule would silently apply to every agent.
            if (!agent) throw new Error("--agent needs an agent ID.");
        } else {
            args.push(arg);
        }
    }
    return {args, agent};
}
