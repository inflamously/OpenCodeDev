// `oc gate`: manage and test the gate rules used by the OpenCode gate plugin.

import { gatesFile } from "../../../harness/settings/lib/gate/index.ts";
import { showLog } from "./log.ts";
import { add, list, rm } from "./rules.ts";
import { test } from "./test.ts";

const usage = `Usage: oc gate <command>

  list                                   Show rules (default command)
  allow|ask|deny <action> <resource>     Append a rule (last match wins)
  rm <n>                                 Remove rule n (from list)
  test <action> <resource>...            Show what the gate decides
  log [n]                                Show the last n decisions (default 20)

Options: --agent <id>   Limit a rule / test to one agent (wildcards allowed)

Everything is denied unless a rule allows it. Patterns: * = anything, ? = one char.
Actions: shell, read, edit, glob, grep, webfetch, websearch, subagent, skill, question, ... or *
Rules: ${gatesFile}`;

/** Run `oc gate` with its args and return the exit code. */
export function gate(argv: string[]): number {
  const { args, agent } = parse(argv);
  const [cmd = "list", ...rest] = args;
  try {
    switch (cmd) {
      case "list":
        return list();
      case "allow":
      case "ask":
      case "deny":
        return add(cmd, rest, agent);
      case "rm":
        return rm(rest);
      case "test":
        return test(rest, agent);
      case "log":
        return showLog(rest);
      case "help":
      case "--help":
      case "-h":
        console.log(usage);
        return 0;
      default:
        console.error(`Unknown command: ${cmd}\n\n${usage}`);
        return 1;
    }
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
}

/** Split out `--agent <id>`; everything else stays positional. */
function parse(argv: string[]): { args: string[]; agent?: string } {
  const args: string[] = [];
  let agent: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--agent") agent = argv[++i];
    else args.push(argv[i]);
  }
  return { args, agent };
}
