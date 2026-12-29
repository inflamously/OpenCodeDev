import {unwatchFile, watchFile} from "node:fs";

// Contract for a TUI tab. Add a view by implementing this and listing it in index.ts.

export interface View {
    /** Tab label. */
    readonly title: string;
    /** Body lines for the given size; each line must already fit `width`. */
    render(width: number, height: number): string[];
    /** Short status for the footer, e.g. counts or errors. */
    status(): string;
    /** Extra key hints for the footer, e.g. "r reload". */
    readonly hints: string;
    /** Handle a key; return true if it changed something and needs a redraw. */
    key(key: string, height: number): boolean;
    /** Release watchers when the TUI exits. */
    dispose(): void;
}

/** Called by a view when its data changed on its own (e.g. a watched file). */
export type Redraw = () => void;

/** Multiple views can watch the same file. Remove only this view's listener. */
export function watchFiles(files: string[], refresh: Redraw): () => void {
    for (const file of files) {
        watchFile(file, {interval: 500}, refresh);
    }
    return () => {
        for (const file of files) {
            unwatchFile(file, refresh);
        }
    };
}
