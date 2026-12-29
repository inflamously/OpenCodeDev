// Raw terminal input sequences used by the TUI.

export const keys = {
    ctrlC: "\u0003",
    up: "\u001b[A",
    down: "\u001b[B",
    pageUp: "\u001b[5~",
    pageDown: "\u001b[6~",
    home: "\u001b[H",
    end: "\u001b[F",
} as const;
