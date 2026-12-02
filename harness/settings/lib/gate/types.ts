// Gate data types.

export type Effect = "allow" | "ask" | "deny";

export const effects: readonly Effect[] = ["allow", "ask", "deny"];

export interface Rule {
  action: string;
  resource: string;
  effect: Effect;
  /** Agent ID pattern; omitted means every agent. */
  agent?: string;
}

export interface Check {
  agent?: string;
  action: string;
  resources: readonly string[];
}

export interface Verdict {
  resource: string;
  effect: Effect;
  /** Index into the rules array of the last matching rule; undefined means the default deny. */
  rule?: number;
}

export interface Decision {
  effect: Effect;
  verdicts: Verdict[];
}

export interface LogEntry {
  time: string;
  sessionID?: string;
  agent?: string;
  action: string;
  resources?: string[];
  effect: Effect;
  error?: string;
}
