// `oc tui`: terminal UI to check on the harness. Tabs are views (see view.ts); switch with 1-9 or Tab.

import {keys} from "./keys.ts";
import {bold, dim, draw, enter, fit, inverse} from "./screen.ts";
import type {View} from "./view.ts";
import {PermissionsView} from "./views/permissions.ts";
import {RequestsView} from "./views/requests.ts";

function tabBar(views: View[], active: number): string {
    const tabs = views.map((view, i) => {
        const label = ` ${i + 1} ${view.title} `;
        return i === active ? inverse(bold(label)) : dim(label);
    });
    return `${bold(" oc harness ")} ${tabs.join(" ")}`;
}

function footer(view: View, tabCount: number, width: number): string {
    const status = view.status();
    const hints = `${view.hints} · 1-${tabCount} tab · q quit`;
    return `${status}  ${dim(fit(hints, width - visible(status) - 2))}`;
}

/** Run the TUI until the user quits; resolves with the exit code. */
export function tui(): Promise<number> {
    const {stdin, stdout} = process;
    if (!stdin.isTTY || !stdout.isTTY) {
        console.error("oc tui needs an interactive terminal.");
        return Promise.resolve(1);
    }

    const views: View[] = [new PermissionsView(render), new RequestsView(render)];
    let active = 0;

    const leave = enter(stdout);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();

    function bodyHeight(): number {
        return Math.max(1, stdout.rows - 3); // tab bar, blank line, footer
    }

    function render(): void {
        const width = stdout.columns;
        const height = bodyHeight();
        const view = views[active]!;
        const body = view.render(width, height).slice(0, height);
        while (body.length < height) {
            body.push("");
        }
        draw(stdout, [tabBar(views, active), "", ...body, footer(view, views.length, width)]);
    }

    return new Promise(resolve => {
        function quit(): void {
            stdin.off("data", onKey);
            stdout.off("resize", render);
            views.forEach(v => v.dispose());
            stdin.setRawMode(false);
            stdin.pause();
            leave();
            resolve(0);
        }

        function onKey(key: string): void {
            if (key === "q" || key === keys.ctrlC) {
                return quit();
            }
            const n = Number(key);
            if (key === "\t") {
                active = (active + 1) % views.length;
            } else if (Number.isInteger(n) && n >= 1 && n <= views.length) {
                active = n - 1;
            } else if (!views[active]!.key(key, bodyHeight())) {
                return;
            }
            render();
        }

        stdin.on("data", onKey);
        stdout.on("resize", render);
        render();
    });
}

/** Visible length of a string, ignoring ANSI escape codes. */
function visible(s: string): number {
    return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").length;
}
