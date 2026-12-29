// Optional history on the host. OpenCode owns the live permission prompt.
import {
    decide,
    gatesFile,
    loadRules,
    logFile,
    readLog,
    type Rule,
    saveRules,
} from "../../../../harness/settings/lib/gate/index.ts";
import {asciiField, escapeField} from "../../gate/format.ts";
import {keys} from "../keys.ts";
import {dim, fit, inverse, red} from "../screen.ts";
import {type Redraw, type View, watchFiles} from "../view.ts";

type Request = Pick<Rule, "action" | "resource" | "agent">;

// Wide or look-alike characters could hide part of the request or disguise it. Show them as escapes.
function describeRequest(row: Request): string {
    const agent = row.agent === undefined ? "all agents" : asciiField(row.agent);
    return [agent.padEnd(12), asciiField(row.action).padEnd(12), asciiField(row.resource)].join(" ");
}

/** Only wrap the selected request. Bound the work even for very long log entries. */
function wrapRequest(row: Request, width: number, available: number) {
    const detail = describeRequest(row);
    const cols = Math.max(width, 1);
    const size = Math.ceil(detail.length / cols);
    const lines = Array.from({length: Math.min(size, available)}, (_, i) =>
        inverse(fit(detail.slice(i * cols, (i + 1) * cols), width)),
    );
    return {lines, complete: size <= available};
}

function stillAsks(rules: Rule[], request: Request): boolean {
    return decide(rules, {...request, resources: [request.resource]}).effect === "ask";
}

// Store common fields once, even when a single log entry lists many resources.
type ResourceGroups = Map<string, Set<string>>;

function groupKey({action, agent}: {action: string; agent?: string | undefined}) {
    return JSON.stringify([action, agent]);
}

function group(groups: ResourceGroups, key: string) {
    let resources = groups.get(key);
    if (!resources) {
        resources = new Set<string>();
        groups.set(key, resources);
    }
    return resources;
}

function recentRequests(dismissed: ResourceGroups): Request[] {
    const rules = loadRules();
    const seen: ResourceGroups = new Map();
    const requests: Request[] = [];
    for (const entry of readLog(200).reverse()) {
        if (entry?.effect !== "ask" || !Array.isArray(entry.resources)) continue;
        const {action, agent, resources} = entry;
        if (typeof action !== "string" || !action || (agent !== undefined && typeof agent !== "string")) continue;
        const key = groupKey(entry);
        const checked = group(seen, key);
        const hidden = dismissed.get(key);
        for (const resource of resources) {
            if (typeof resource !== "string" || !resource || hidden?.has(resource) || checked.has(resource)) continue;
            checked.add(resource);
            // The log is sandbox-writable. Only copy the displayed fields into a new rule.
            const request = agent === undefined ? {action, resource} : {action, resource, agent};
            if (!stillAsks(rules, request)) continue;
            requests.push(request);
            if (requests.length === 1000) return requests;
        }
    }
    return requests;
}

export class RequestsView implements View {
    readonly title = "Requests";
    readonly hints = "↑↓ move · a allow · d deny · x dismiss";

    private rows: Request[] = [];
    private selected = 0;
    private dismissed: ResourceGroups = new Map();
    private visible: Request | undefined;
    private notice = "";
    private error = "";
    readonly dispose: () => void;

    constructor(redraw: Redraw) {
        this.reload();
        this.dispose = watchFiles([logFile, gatesFile], () => {
            this.reload();
            redraw();
        });
    }

    status(): string {
        return this.notice || `${this.rows.length} recent`;
    }

    private reload(): void {
        const current = this.rows[this.selected];
        try {
            this.rows = recentRequests(this.dismissed);
            this.error = "";
            const index = this.rows.findIndex(
                row =>
                    current &&
                    row.action === current.action &&
                    row.agent === current.agent &&
                    row.resource === current.resource,
            );
            this.selected = index >= 0 ? index : Math.max(0, Math.min(this.selected, this.rows.length - 1));
        } catch (error) {
            this.rows = [];
            this.error = escapeField(String(error));
        }
    }

    key(input: string): boolean {
        const key = input.toLowerCase();
        this.notice = "";
        const row = this.rows[this.selected];
        if (!row) {
            return false;
        }
        if (input === keys.up || key === "k") {
            this.selected = Math.max(0, this.selected - 1);
        } else if (input === keys.down || key === "j") {
            this.selected = Math.min(this.rows.length - 1, this.selected + 1);
        } else if (key === "x") {
            group(this.dismissed, groupKey(row)).add(row.resource);
            this.reload();
        } else if (key === "a" || key === "d") {
            this.save(row, key === "a" ? "allow" : "deny");
        } else {
            return false;
        }
        return true;
    }

    private save(row: Request, effect: "allow" | "deny"): void {
        if (row !== this.visible) {
            this.notice = "Enlarge the terminal to see the full rule";
            return;
        }
        try {
            const rules = loadRules();
            const decision = decide(rules, {...row, resources: [row.resource]});
            const reason = decision.verdicts[0]?.reason;
            if (effect === "allow" && reason) {
                this.notice = "Cannot save allow: " + reason;
                return;
            }
            if (decision.effect === "ask") {
                saveRules([...rules, {...row, exact: true, effect}]);
                this.notice = `Saved ${effect} for future checks`;
            } else {
                this.notice = "Already covered by another rule";
            }
            this.reload();
        } catch (error) {
            this.notice = red(escapeField(String(error)));
        }
    }

    render(width: number, height: number): string[] {
        this.visible = undefined;
        const selected = this.rows[this.selected];
        if (this.error) {
            return [red(fit(this.error, width))];
        }
        if (!selected) {
            return [dim(fit("No recent requests to review. Answer live prompts in OpenCode.", width))];
        }
        const heading = "Recent asks · Save exact rules for ALL projects";
        const header = [dim(fit(heading, width)), dim(fit("AGENT        ACTION       RESOURCE", width))];
        const available = Math.max(0, height - header.length);
        const {lines, complete} = wrapRequest(selected, width, available);
        if (complete && width >= heading.length) {
            this.visible = selected;
        }

        const remaining = available - lines.length;
        const start = Math.max(0, this.selected - remaining);
        const end = start + remaining + 1;
        const summary = (row: Request) => fit(describeRequest(row), width);
        return [
            ...header.slice(0, height),
            ...this.rows.slice(start, this.selected).map(summary),
            ...lines,
            ...this.rows.slice(this.selected + 1, end).map(summary),
        ];
    }
}
