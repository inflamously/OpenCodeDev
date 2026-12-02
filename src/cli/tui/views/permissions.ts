// Permissions tab: the gate rules from gates.json, live-reloaded when the file changes.

import { unwatchFile, watchFile } from "node:fs";
import { type Effect, gatesFile, loadRules, type Rule } from "../../../../harness/settings/lib/gate/index.ts";
import { keys } from "../keys.ts";
import { dim, fit, green, inverse, red, yellow } from "../screen.ts";
import type { Redraw, View } from "../view.ts";

const colors: Record<Effect, (s: string) => string> = { allow: green, ask: yellow, deny: red };

export class PermissionsView implements View {
  readonly title = "Permissions";
  readonly hints = "↑↓ move · r reload";

  private rules: Rule[] = [];
  private error: string | undefined;
  private selected = 0;
  private scroll = 0;
  private readonly redraw: Redraw;

  constructor(redraw: Redraw) {
    this.redraw = redraw;
    this.reload();
    watchFile(gatesFile, { interval: 500 }, () => {
      this.reload();
      this.redraw();
    });
  }

  dispose(): void {
    unwatchFile(gatesFile);
  }

  status(): string {
    if (this.error) return red(`gates.json error: ${this.error}`);
    const n = this.rules.length;
    return `${n} rule${n === 1 ? "" : "s"} · default deny · gates.json`;
  }

  key(key: string, height: number): boolean {
    const page = Math.max(1, this.rowsHeight(height) - 1);
    const last = Math.max(0, this.rules.length - 1);
    const before = this.selected;
    if (key === keys.up || key === "k") this.selected--;
    else if (key === keys.down || key === "j") this.selected++;
    else if (key === keys.pageUp) this.selected -= page;
    else if (key === keys.pageDown) this.selected += page;
    else if (key === keys.home || key === "g") this.selected = 0;
    else if (key === keys.end || key === "G") this.selected = last;
    else if (key === "r") {
      this.reload();
      return true;
    } else return false;
    this.selected = Math.min(Math.max(this.selected, 0), last);
    return this.selected !== before;
  }

  render(width: number, height: number): string[] {
    const rows = this.rules;
    const actionW = clamp(Math.max(6, ...rows.map((r) => r.action.length)), 6, 18);
    const agentW = clamp(Math.max(5, ...rows.map((r) => (r.agent ?? "*").length)), 5, 14);
    const fixed = 4 + 1 + 6 + 1 + actionW + 1 + agentW + 1;
    const resW = Math.max(8, width - fixed);

    const line = (n: string, effect: string, action: string, agent: string, resource: string) =>
      [fit(n, 4), fit(effect, 6), fit(action, actionW), fit(agent, agentW), fit(resource, resW)].join(" ");

    const out = [dim(line("  #", "EFFECT", "ACTION", "AGENT", "RESOURCE"))];
    if (this.error) return [...out, red(fit(`Cannot read rules: ${this.error}`, width))];

    const visible = this.rowsHeight(height);
    if (this.selected < this.scroll) this.scroll = this.selected;
    if (this.selected >= this.scroll + visible) this.scroll = this.selected - visible + 1;

    rows.slice(this.scroll, this.scroll + visible).forEach((r, k) => {
      const i = this.scroll + k;
      const effect = colors[r.effect](fit(r.effect, 6));
      const cells = [fit(String(i + 1).padStart(3), 4), effect, fit(r.action, actionW), fit(r.agent ?? "*", agentW), fit(r.resource, resW)];
      const text = cells.join(" ");
      out.push(i === this.selected ? inverse(text) : text);
    });

    out.push(dim(line("", "deny", "*", "*", rows.length ? "* (no rule matches)" : "* (no rules: everything is denied)")));
    return out;
  }

  /** Rule rows that fit: body height minus the column header and the default-deny row. */
  private rowsHeight(height: number): number {
    return Math.max(1, height - 2);
  }

  private reload(): void {
    try {
      this.rules = loadRules();
      this.error = undefined;
    } catch (e) {
      this.error = (e as Error).message;
    }
    this.selected = Math.min(this.selected, Math.max(0, this.rules.length - 1));
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}
