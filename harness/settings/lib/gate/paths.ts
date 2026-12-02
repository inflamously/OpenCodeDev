// Gate file locations, resolved relative to this file so they work on both sides:
//   host:    harness/settings/gates.json        harness/artifacts/gate.log
//   sandbox: /home/agent/custom-oc/gates.json   /home/agent/artifacts/gate.log

import { join } from "node:path";

const settings = join(import.meta.dirname, "..", "..");

export const gatesFile = join(settings, "gates.json");
export const logFile = join(settings, "..", "artifacts", "gate.log");
