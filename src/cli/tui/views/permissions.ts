// Permissions tab: the gate rules from gates.json, live-reloaded when the file changes.

import {
    defaultEffect,
    type Effect,
    gatesFile,
    loadRules,
    type Rule,
} from "../../../../harness/settings/lib/gate/index.ts";
import {asciiField, escapeField} from "../../gate/format.ts";
import {keys} from "../keys.ts";
import {dim, fit, green, inverse, red, yellow} from "../screen.ts";
import {type Redraw, type View, watchFiles} from "../view.ts";

const colors: Record<Effect, (s: string) => string> = {allow: green, ask: yellow, deny: red};

export class PermissionsView implements View {
    readonly title = "Permissions";
    readonly hints = "↑↓ move · r reload";

    private rules: Rule[] = [];
    private error: string | undefined;
    private selected = 0;
    private scroll = 0;
    readonly dispose: () => void;

    constructor(redraw: Redraw) {
        this.reload();
        this.dispose = watchFiles([gatesFile], () => {
            this.reload();
            redraw();
        });
    }

    status(): string {
        if (this.error) {
            return red(`gates.json error: ${this.error}`);
        }
        const n = this.rules.length;
        return `${n} ${n === 1 ? "rule" : "rules"} · default ${defaultEffect} · gates.json`;
    }

    key(key: string, height: number): boolean {
        if (key === "r") {
            this.reload();
            return true;
        }
        const page = Math.max(1, this.rowsHeight(height) - 1);
        const last = Math.max(0, this.rules.length - 1);
        const before = this.selected;
        if (key === keys.up || key === "k") {
            this.selected--;
        } else if (key === keys.down || key === "j") {
            this.selected++;
        } else if (key === keys.pageUp) {
            this.selected -= page;
        } else if (key === keys.pageDown) {
            this.selected += page;
        } else if (key === keys.home || key === "g") {
            this.selected = 0;
        } else if (key === keys.end || key === "G") {
            this.selected = last;
        } else {
            return false;
        }
        this.selected = clamp(this.selected, 0, last);
        return this.selected !== before;
    }

    render(width: number, height: number): string[] {
        const line = ruleFormatter(this.rules, width);
        const out = [dim(line("  #", "EFFECT", "ACTION", "AGENT", "RESOURCE"))];
        if (this.error) {
            return [...out, red(fit(`Cannot read rules: ${this.error}`, width))];
        }

        const visible = this.rowsHeight(height);
        this.scroll = clamp(this.scroll, this.selected - visible + 1, this.selected);

        this.rules.slice(this.scroll, this.scroll + visible).forEach((r, k) => {
            const i = this.scroll + k;
            const number = String(i + 1).padStart(3);
            const resource = (r.exact ? "[exact] " : "") + plain(r.resource);
            const text = line(number, r.effect, plain(r.action), plain(r.agent ?? "*"), resource, colors[r.effect]);
            out.push(i === this.selected ? inverse(text) : text);
        });

        out.push(dim(line("", defaultEffect, "*", "*", "* (no rule matches)")));
        return out;
    }

    /** Rule rows that fit: body height minus the column header and the default row. */
    private rowsHeight(height: number): number {
        return Math.max(1, height - 2);
    }

    private reload(): void {
        try {
            this.rules = loadRules();
            this.error = undefined;
        } catch (e) {
            this.error = escapeField((e as Error).message);
        }
        this.selected = Math.min(this.selected, Math.max(0, this.rules.length - 1));
    }
}

function plain(value: string): string {
    return asciiField(value).slice(1, -1);
}

function clamp(n: number, min: number, max: number): number {
    return Math.min(Math.max(n, min), max);
}

function ruleFormatter(rules: Rule[], width: number) {
    const actionW = clamp(Math.max(...rules.map(r => plain(r.action).length)), 6, 18);
    const agentW = clamp(Math.max(...rules.map(r => plain(r.agent ?? "*").length)), 5, 14);
    const fixed = 4 + 6 + actionW + agentW + 4; // number, effect, action, agent and four spaces
    const resW = Math.max(8, width - fixed);
    return (n: string, effect: string, action: string, agent: string, resource: string, color = (s: string) => s) =>
        [fit(n, 4), color(fit(effect, 6)), fit(action, actionW), fit(agent, agentW), fit(resource, resW)].join(" ");
}
