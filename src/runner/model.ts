import type {ChildProcess, SpawnSyncReturns} from "node:child_process";

type OcProcessInstanceBase = {
    pid: number;
};

type OcProcessInstanceSync = {
    kind: "sync";
    process: SpawnSyncReturns<unknown>;
    status: number;
};

type OcProcessInstanceAsync = {
    kind: "async";
    process: ChildProcess;
};

export type OcProcessInstance = (OcProcessInstanceSync | OcProcessInstanceAsync) & OcProcessInstanceBase;
