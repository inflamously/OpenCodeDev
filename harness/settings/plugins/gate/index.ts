// OpenCode V2 server plugin: every permission check goes through the gate (deny by default).
// Rules live in /home/agent/custom-oc/gates.json and are re-read on each check; manage them with `oc gate` on the host.
// The config's base rule is `* * ask`, so OpenCode routes every check here; configured denies stay final.

import { decide, loadRules, log } from "../../lib/gate/index.ts";

/** Subset of OpenCode's PermissionEvaluation used here. */
interface PermissionEvaluation {
  readonly sessionID: string;
  readonly agent?: string;
  readonly action: string;
  readonly resources: readonly string[];
  effect: "allow" | "ask" | "deny";
  message?: string;
}

interface Context {
  permission: {
    hook(name: "evaluate", cb: (event: PermissionEvaluation) => void | Promise<void>): Promise<unknown>;
  };
}

export default {
  id: "gate",
  async setup(ctx: Context) {
    await ctx.permission.hook("evaluate", (event) => {
      const { sessionID, agent, action, resources } = event;
      try {
        const { effect, verdicts } = decide(loadRules(), event);
        event.effect = effect;
        if (effect !== "allow") {
          const blocked = verdicts.filter((v) => v.effect !== "allow").map((v) => v.resource);
          event.message =
            `Blocked by gate: ${action} ${blocked.join(", ")}. ` +
            `Ask the user to allow it on the host with: oc gate allow ${action} "<pattern>"`;
        }
        log({ sessionID, agent, action, resources, effect });
      } catch (e) {
        event.effect = "deny";
        event.message = `Gate error, denied: ${(e as Error).message}`;
        log({ sessionID, agent, action, resources, effect: "deny", error: (e as Error).message });
      }
    });
  },
};
