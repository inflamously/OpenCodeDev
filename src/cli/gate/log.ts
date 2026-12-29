// `oc gate log`: show recent gate decisions.

import {escapeField, quoteField} from "./format.ts";
import {isEffect, logFile, readLog} from "../../../harness/settings/lib/gate/index.ts";

export function showLog(args: string[]): number {
    const n = Number(args[0] ?? 20);
    if (!Number.isInteger(n) || n < 1) {
        console.error("Usage: oc gate log [n]");
        return 1;
    }
    const entries = readLog(n);
    if (!entries.length) console.log(`No decisions logged yet (${escapeField(logFile)}).`);
    for (const e of entries) {
        if (
            !isEffect(e?.effect) ||
            typeof e.time !== "string" ||
            typeof e.action !== "string" ||
            (e.agent !== undefined && typeof e.agent !== "string") ||
            (e.error !== undefined && typeof e.error !== "string") ||
            (e.resources !== undefined && (!Array.isArray(e.resources) || e.resources.some(r => typeof r !== "string")))
        ) {
            continue;
        }
        const fields = [
            escapeField(e.time),
            e.effect.padEnd(5),
            escapeField(e.agent ?? "-"),
            escapeField(e.action),
            (e.resources ?? []).map(quoteField).join(" "),
        ];
        if (e.error) fields.push("ERROR " + escapeField(e.error));
        console.log(fields.join("  "));
    }
    return 0;
}
