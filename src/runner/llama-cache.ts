// Look only in the configured Hugging Face repository. All cache access is read-only.
import {closeSync, existsSync, openSync, readFileSync, readdirSync, readSync, statSync} from "node:fs";
import {homedir} from "node:os";
import {join, resolve} from "node:path";

export interface CachedModel {
    path: string;
    revision: string;
}

function cacheDirectory() {
    const home = process.env.HF_HOME || join(homedir(), ".cache", "huggingface");
    return resolve(process.env.HF_HUB_CACHE || process.env.HUGGINGFACE_HUB_CACHE || join(home, "hub"));
}

// A snapshot entry can be a dangling symlink, an empty file or a Git LFS pointer.
// Check just the magic bytes. llama-server validates the contents at load time.
function hasGgufHeader(path: string) {
    if (!statSync(path, {throwIfNoEntry: false})?.isFile()) return false;
    const fd = openSync(path, "r");
    try {
        const magic = Buffer.alloc(4);
        return readSync(fd, magic) === 4 && magic.toString() === "GGUF";
    } finally {
        closeSync(fd);
    }
}

// llama-server opens the first shard and finds its siblings by name.
function missingShard(directory: string, first: string) {
    const split = /-00001-of-(\d{5})\.gguf$/i.exec(first);
    const count = split ? Number(split[1]) : 1;
    if (count < 1) return first;

    for (let index = 1; index <= count; index++) {
        const part = String(index).padStart(5, "0");
        const filename = first.replace(/-00001-of-/, `-${part}-of-`);
        if (!hasGgufHeader(join(directory, filename))) return filename;
    }
    return undefined;
}

function orderedSnapshots(repository: string) {
    const snapshots = join(repository, "snapshots");
    if (!existsSync(snapshots)) return [];
    const reference = join(repository, "refs", "main");
    const current = existsSync(reference) ? readFileSync(reference, "utf8").trim() : undefined;
    const folders = [];
    for (const revision of readdirSync(snapshots)) {
        const path = join(snapshots, revision);
        const info = statSync(path, {throwIfNoEntry: false});
        if (info?.isDirectory()) folders.push({revision, path, modified: info.mtimeMs});
    }
    // A hash has no chronological order. Prefer main, then local folder time.
    return folders.sort((a, b) => {
        if (a.revision === current) return -1;
        if (b.revision === current) return 1;
        return b.modified - a.modified || a.revision.localeCompare(b.revision);
    });
}

/** Return a direct -m candidate, or let llama.cpp handle misses and unfamiliar layouts. */
export function cachedModel(model: string, offline: boolean, requested?: string): CachedModel | undefined {
    const match = /^([\w.-]+)\/([\w.-]+)-GGUF:([\w-]+)$/i.exec(model);
    if (!match) {
        if (requested) throw new Error("--revision needs a model named owner/name-GGUF:quant.");
        return;
    }

    const [, owner, name, quant] = match;
    const repository = join(cacheDirectory(), `models--${owner}--${name}-GGUF`);
    const expected = `${name}-${quant}`.toLowerCase();
    const available = [];
    let missing;

    for (const snapshot of orderedSnapshots(repository)) {
        // Unsloth commonly puts split GGUFs in a quant folder and single files at the root.
        for (const directory of [join(snapshot.path, quant!), snapshot.path]) {
            if (!statSync(directory, {throwIfNoEntry: false})?.isDirectory()) continue;
            const first = readdirSync(directory).find(filename => {
                const stem = filename.replace(/(?:-00001-of-\d{5})?\.gguf$/i, "");
                return filename.toLowerCase().endsWith(".gguf") && stem.toLowerCase() === expected;
            });
            if (!first) continue;
            missing = missingShard(directory, first);
            if (missing) continue;
            if (!requested || snapshot.revision === requested) {
                return {revision: snapshot.revision, path: join(directory, first)};
            }
            available.push(snapshot.revision);
            break;
        }
    }

    if (requested) {
        throw new Error(
            `No complete match for --revision ${requested}. Available revisions: ${available.join(", ") || "none"}`,
        );
    }
    if (offline) {
        const reason = missing
            ? `Missing or invalid GGUF: ${missing}.`
            : "No matching first shard or single GGUF found.";
        throw new Error(`No complete cached GGUF for ${model}. ${reason} Check ${join(repository, "snapshots")}`);
    }
    return undefined;
}
