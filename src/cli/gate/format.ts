// Plain-text formatting shared by the gate commands.

import type {Rule} from "../../../harness/settings/lib/gate/index.ts";

/** JSON handles C0 controls. Also reveal invisible formatting and terminal C1 controls. */
export function quoteField(value: string): string {
    return JSON.stringify(value).replace(/[\x7f-\x9f\u2028\u2029\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, char =>
        char
            .split("")
            .map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
            .join(""),
    );
}

/** Printable ASCII only, so one character is one terminal column. Use where the layout decides what is visible. */
export function asciiField(value: string): string {
    return JSON.stringify(value).replace(
        /[^\x20-\x7e]/g,
        unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"),
    );
}

/** Escape terminal controls without the surrounding JSON quotes. */
export function escapeField(value: string): string {
    return quoteField(value).slice(1, -1);
}

/** One rule as a list line, numbered from 1. */
export function formatRule(r: Rule, i: number): string {
    const number = String(i + 1).padStart(3);
    const agent = r.agent ? `  (agent ${escapeField(r.agent)})` : "";
    const exact = r.exact ? "  (exact)" : "";
    return `${number}  ${r.effect.padEnd(5)}  ${escapeField(r.action)}  ${quoteField(r.resource)}${agent}${exact}`;
}
