// User config generation from opencode.template.jsonc.

import {existsSync, readdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {envKeys, root, settings, templateKeys, visionAlias} from "./consts.ts";
import {env_flag} from "./env.ts";
import {createHash} from "node:crypto";

/**
 * Create the user's config from the template on first run; never overwrite it afterwards.
 * It lives in harness/settings (a folder mount), so host edits reach the sandbox live.
 */
export function ensureConfig(vision = false): void {
    const templateFilepath = join(root, "opencode.template.jsonc")
    const templateData = readFileSync(templateFilepath, "utf8")
    const templateHash = createHash("sha256").update(templateData).digest("hex")
    const templateHashFilepath = join(root, `${templateHash}.opencode.template.jsonc`)

    console.log("template config check")

    try {
        readFileSync(templateHashFilepath, "utf8")
    } catch (e) {
        // Delete unused template file copies.
        readdirSync(root)
            .filter((f) => f.endsWith(".opencode.template.jsonc"))
            .forEach(cfg => rmSync(join(root, cfg), {force: true}))
        writeFileSync(templateHashFilepath, "", "utf8")
        console.warn("opencode.config.jsonc is outdated.")
    }

    const configFilepath = join(settings, "opencode.config.jsonc");
    if (existsSync(configFilepath)) {
        // Older personal configs predate the second profile. Never regenerate them in place.
        if (vision && !readFileSync(configFilepath, "utf8").includes(`"${visionAlias}"`)) {
            throw new Error(`Add the "${visionAlias}" entry from ${templateFilepath} under providers.llamacpp.models in ${configFilepath}, using your local model's limits.`);
        }
        return;
    }

    writeFileSync(
        configFilepath,
        templateData.replaceAll(
            templateKeys.inputContext,
            env_flag(envKeys.inputContext),
        ).replaceAll(templateKeys.outputContext,
            env_flag(envKeys.outputContext),
        ),
    );
}
