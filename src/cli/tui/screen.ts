// Minimal ANSI terminal helpers. Colors only reset their own attribute, so they nest inside inverse rows.

export const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
export const dim = (s: string) => `\x1b[2m${s}\x1b[22m`;
export const inverse = (s: string) => `\x1b[7m${s}\x1b[27m`;
export const green = (s: string) => `\x1b[32m${s}\x1b[39m`;
export const yellow = (s: string) => `\x1b[33m${s}\x1b[39m`;
export const red = (s: string) => `\x1b[31m${s}\x1b[39m`;

/** Pad or truncate plain text (no ANSI codes) to exactly `width` columns. */
export function fit(text: string, width: number): string {
    if (width <= 0) return "";
    if (text.length > width) return width === 1 ? "…" : text.slice(0, width - 1) + "…";
    return text.padEnd(width);
}

/** Switch to the alternate screen with a hidden cursor; returns a function that restores the terminal. */
export function enter(out: NodeJS.WriteStream): () => void {
    out.write("\x1b[?1049h\x1b[?25l");
    return () => out.write("\x1b[?25h\x1b[?1049l");
}

/** Draw a full frame in place (no clear, so no flicker). */
export function draw(out: NodeJS.WriteStream, lines: string[]): void {
    out.write("\x1b[H" + lines.map(l => l + "\x1b[K").join("\r\n") + "\x1b[J");
}
