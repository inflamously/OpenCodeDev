// `oc tui`: terminal UI to check on the harness. Tabs are views (see view.ts); switch with 1-9 or Tab.

import { keys } from "./keys.ts";
import { bold, dim, draw, enter, fit, inverse } from "./screen.ts";
import type { View } from "./view.ts";
import { PermissionsView } from "./views/permissions.ts";

/** Run the TUI until the user quits; resolves with the exit code. */
export function tui(): Promise<number> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) {
    console.error("oc tui needs an interactive terminal.");
    return Promise.resolve(1);
  }

  const views: View[] = [new PermissionsView(() => render())];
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
    const view = views[active];
    const tabs = views.map((v, i) => {
      const label = ` ${i + 1} ${v.title} `;
      return i === active ? inverse(bold(label)) : dim(label);
    });
    const body = view.render(width, bodyHeight());
    while (body.length < bodyHeight()) body.push("");
    const hints = `${view.hints} · 1-${views.length} tab · q quit`;
    const status = view.status();
    const footer = `${status}  ${dim(fit(hints, Math.max(0, width - visible(status) - 2)))}`;
    draw(stdout, [`${bold(" oc harness ")} ${tabs.join(" ")}`, "", ...body.slice(0, bodyHeight()), footer]);
  }

  return new Promise((resolve) => {
    const onResize = () => render();

    function quit(): void {
      stdin.off("data", onKey);
      stdout.off("resize", onResize);
      views.forEach((v) => v.dispose());
      stdin.setRawMode(false);
      stdin.pause();
      leave();
      resolve(0);
    }

    function onKey(key: string): void {
      if (key === "q" || key === keys.ctrlC) return quit();
      if (key === "\t") {
        active = (active + 1) % views.length;
        return render();
      }
      const n = Number(key);
      if (Number.isInteger(n) && n >= 1 && n <= views.length) {
        active = n - 1;
        return render();
      }
      if (views[active].key(key, bodyHeight())) render();
    }

    stdin.on("data", onKey);
    stdout.on("resize", onResize);
    render();
  });
}

/** Visible length of a string, ignoring ANSI escape codes. */
function visible(s: string): number {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").length;
}
