// OpenCode V2 server plugin: every permission check goes through the gate (ask by default).
// Rules live in /home/agent/custom-oc/gates.json and are re-read on each check; manage them with `oc gate` on the host.
// OpenCode skips this hook for native denials. The gate replaces every incoming allow or ask.

import {decide, loadRules, log} from "../../lib/gate/index.ts";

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

function evaluate(event: PermissionEvaluation): void {
    const {sessionID, agent, action, resources} = event;
    const entry = {sessionID, agent, action, resources};
    try {
        const {effect, verdicts} = decide(loadRules(), event);
        event.effect = effect;
        if (effect === "deny") {
            const blocked = verdicts.filter(v => v.effect === "deny").map(v => v.resource);
            event.message = `Blocked by gate: ${action} ${blocked.join(", ")}`;
        }
        log({...entry, effect});
    } catch (e) {
        const error = (e as Error).message;
        event.effect = "deny";
        event.message = `Gate error, denied: ${error}`;
        log({...entry, effect: "deny", error});
    }
}

export default {
    id: "gate",
    async setup(ctx: Context) {
        await ctx.permission.hook("evaluate", evaluate);
    },
};
