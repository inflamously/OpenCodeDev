// Gate policy engine, shared by the OpenCode gate plugin (in the sandbox) and `oc` (on the host).
// Deny by default: an action is only allowed when a rule in gates.json allows it.
// Keep this folder dependency-free and erasable-syntax only: it runs under Node type stripping and in OpenCode.

export type * from "./types.ts";
export { effects } from "./types.ts";
export { gatesFile, logFile } from "./paths.ts";
export { loadRules, saveRules } from "./rules.ts";
export { matches } from "./match.ts";
export { decide } from "./decide.ts";
export { log, readLog } from "./log.ts";
