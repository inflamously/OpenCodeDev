// Optional history on the host. OpenCode owns the live permission prompt.
import {
  decide, gatesFile, loadRules, type LogEntry, logFile, readLog, type Rule, saveRules,
} from "../../../../harness/settings/lib/gate/index.ts";
import { asciiField, escapeField } from "../../gate/format.ts";
import { keys } from "../keys.ts";
import { dim, fit, inverse, red } from "../screen.ts";
import { type Redraw, type View, watchFiles } from "../view.ts";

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
  const lines = Array.from({ length: Math.min(size, available) }, (_, i) =>
    inverse(fit(detail.slice(i * cols, (i + 1) * cols), width))
  );
  return { lines, complete: size <= available };
}

function stillAsks(rules: Rule[], request: Request): boolean {
  return decide(rules, { ...request, resources: [request.resource] }).effect === "ask";
}

/** The log is sandbox-writable. Only copy the displayed fields into a new rule. */
function requestsFrom(entry: LogEntry): Request[] {
  if (entry?.effect !== "ask" || !Array.isArray(entry.resources)) {
    return [];
  }
  const { action, agent, resources } = entry;
  if (typeof action !== "string" || !action || (agent !== undefined && typeof agent !== "string")) {
    return [];
  }
  return resources
    .filter((resource) => typeof resource === "string" && resource.length > 0)
    .map((resource) => agent === undefined ? { action, resource } : { action, resource, agent });
}

function recentRequests(dismissed: Set<string>): Request[] {
  const rules = loadRules();
  const requests = new Map<string, Request>();
  // One log entry can hold any number of resources. Bound the work on every reload.
  for (const request of readLog(200).reverse().flatMap(requestsFrom).slice(0, 1000)) {
    const id = JSON.stringify(request);
    if (!dismissed.has(id) && !requests.has(id) && stillAsks(rules, request)) {
      requests.set(id, request);
    }
  }
  return [...requests.values()];
}

export class RequestsView implements View {
  readonly title = "Requests";
  readonly hints = "↑↓ move · a allow · d deny · x dismiss";

  private rows: Request[] = [];
  private selected = 0;
  private dismissed = new Set<string>();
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
    const current = JSON.stringify(this.rows[this.selected]);
    try {
      this.rows = recentRequests(this.dismissed);
      this.error = "";
      const index = this.rows.findIndex((row) => JSON.stringify(row) === current);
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
      this.dismissed.add(JSON.stringify(row));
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
      const decision = decide(rules, { ...row, resources: [row.resource] });
      const reason = decision.verdicts[0]?.reason;
      if (effect === "allow" && reason) {
        this.notice = "Cannot save allow: " + reason;
        return;
      }
      if (decision.effect === "ask") {
        saveRules([...rules, { ...row, exact: true, effect }]);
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
    const header = [
      dim(fit(heading, width)),
      dim(fit("AGENT        ACTION       RESOURCE", width)),
    ];
    const available = Math.max(0, height - header.length);
    const { lines, complete } = wrapRequest(selected, width, available);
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
