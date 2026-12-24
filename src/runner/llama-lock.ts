// Coordinate model startup across oc processes using the same port.
import {mkdirSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import {port} from "./consts.ts";

const lockDir = join(homedir(), `.oc-llama-${port}.lock`);

function processExists(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
            return false;
        }
        throw error;
    }
}

/** A detached loader can outlive oc. Reclaim only a marker whose process has exited. */
function clearStaleLock(): void {
    const [owner] = readdirSync(lockDir);
    if (!owner || !/^[1-9]\d*$/.test(owner) || processExists(Number(owner))) {
        throw new Error(`Another oc is starting llama-server. Wait for it to finish. Lock: ${lockDir}`);
    }
    // Only the launcher that removes this specific marker can reclaim the directory.
    releaseStartup(join(lockDir, owner));
}

function releaseStartup(marker: string): void {
    unlinkSync(marker);
    rmdirSync(lockDir);
}

export function claimStartup() {
    try {
        mkdirSync(lockDir, {mode: 0o700});
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
            throw error;
        }
        clearStaleLock();
        mkdirSync(lockDir, {mode: 0o700});
    }
    let marker = join(lockDir, String(process.pid));
    writeFileSync(marker, "", {flag: "wx"});
    return {
        track(pid: number) {
            const next = join(lockDir, String(pid));
            renameSync(marker, next);
            marker = next;
        },
        release: () => releaseStartup(marker),
    };
}
