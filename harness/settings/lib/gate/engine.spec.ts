// Tests for the pure gate engine. Run with `npm test` (node:test, no dependencies).

import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {decide, type Effect, isEffect, type Rule} from "./engine.ts";

const allow = (action: string, resource: string, agent?: string): Rule =>
    agent === undefined ? {action, resource, effect: "allow"} : {action, resource, effect: "allow", agent};
const deny = (action: string, resource: string): Rule => ({action, resource, effect: "deny"});
const ask = (action: string, resource: string): Rule => ({action, resource, effect: "ask"});

/** Effect for a single-resource check. */
function effect(rules: Rule[], action: string, resource: string, agent?: string): Effect {
    return decide(rules, {agent, action, resources: [resource]}).effect;
}

describe("isEffect", () => {
    it("accepts the three effects", () => {
        for (const e of ["allow", "ask", "deny"]) assert.equal(isEffect(e), true);
    });

    it("rejects anything else", () => {
        for (const e of ["Allow", "", "*", undefined, null, 1]) assert.equal(isEffect(e), false);
    });
});

describe("decide: default ask", () => {
    it("asks with no rules", () => {
        assert.deepEqual(decide([], {action: "read", resources: ["a.ts"]}), {
            effect: "ask",
            verdicts: [{resource: "a.ts", effect: "ask"}],
        });
    });

    it("asks when no rule matches", () => {
        assert.equal(effect([allow("read", "*")], "edit", "a.ts"), "ask");
    });

    it("checks resource * when the check has no resources", () => {
        const {verdicts} = decide([allow("question", "*")], {action: "question", resources: []});
        assert.deepEqual(verdicts, [{resource: "*", effect: "allow", rule: 0}]);
    });
});

describe("decide: private gate history", () => {
    const rules = [allow("*", "*")];

    it("denies explicit log paths even with a matching allow", () => {
        for (const path of [
            "gate.log",
            "./gate.log",
            "harness/artifacts/gate.log",
            "/home/agent/artifacts/gate.log",
            "I:\\project\\harness\\artifacts\\GATE.LOG",
        ]) {
            assert.equal(effect([], "read", path), "deny");
            assert.equal(effect(rules, "read", path, "build"), "deny");
        }
    });

    it("rejects a whole request that includes a history command", () => {
        for (const command of [
            "cat '/home/agent/artifacts/gate.log'",
            'tail "gate.log"',
            "head <gate.log",
            "oc gate log 10",
            "node ./oc.ts gate log | head",
        ]) {
            const result = decide(rules, {action: "shell", resources: ["pwd", command]});
            assert.equal(result.effect, "deny");
            assert.deepEqual(result.verdicts, [
                {resource: "pwd", effect: "allow", rule: 0},
                {resource: command, effect: "deny"},
            ]);
        }
    });

    it("leaves other filenames and commands to user rules", () => {
        for (const resource of ["aggregate.log", "gate.log.ts", "src/cli/gate/log.ts", "oc gate list"]) {
            assert.equal(effect(rules, "shell", resource), "allow");
            assert.equal(effect([], "read", resource), "ask");
        }
    });
});

describe("decide: wildcards", () => {
    it("matches the whole value, not a substring", () => {
        const rules = [allow("read", "src/*")];
        assert.equal(effect(rules, "read", "src/a.ts"), "allow");
        assert.equal(effect(rules, "read", "x/src/a.ts"), "ask");
        assert.equal(effect([allow("re", "*")], "read", "a"), "ask");
    });

    it("lets * cross / and match the empty string", () => {
        assert.equal(effect([allow("read", "src/*")], "read", "src/a/b/c.ts"), "allow");
        assert.equal(effect([allow("read", "src/*")], "read", "src/"), "allow");
    });

    it("lets ? match exactly one character", () => {
        const rules = [allow("read", "a?.ts")];
        assert.equal(effect(rules, "read", "ab.ts"), "allow");
        assert.equal(effect(rules, "read", "a.ts"), "ask");
        assert.equal(effect(rules, "read", "abc.ts"), "ask");
    });

    it("treats regex characters literally", () => {
        const rules = [allow("read", "a.ts"), allow("read", "echo $(x) [y] {z} a+b ^c | d \\e")];
        assert.equal(effect(rules, "read", "a.ts"), "allow");
        assert.equal(effect(rules, "read", "aXts"), "ask");
        assert.equal(effect(rules, "read", "echo $(x) [y] {z} a+b ^c | d \\e"), "allow");
    });

    it("matches across newlines", () => {
        assert.equal(effect([deny("shell", "*rm*")], "shell", "echo\nrm x"), "deny");
        assert.equal(effect([allow("shell", "echo *")], "shell", "echo a\nb"), "ask");
    });
});

describe("decide: trailing ' *'", () => {
    const rules = [allow("shell", "git status *")];

    it("matches the bare command", () => {
        assert.equal(effect(rules, "shell", "git status"), "allow");
    });

    it("matches the command with arguments", () => {
        assert.equal(effect(rules, "shell", "git status --short"), "allow");
    });

    it("needs a space before the arguments", () => {
        assert.equal(effect(rules, "shell", "git statusx"), "ask");
        assert.equal(effect([allow("shell", "ls *")], "shell", "ls;rm x"), "ask");
    });

    it("does not apply to a * without a space", () => {
        assert.equal(effect([allow("shell", "ls*")], "shell", "lsblk"), "allow");
    });
});

describe("decide: rule order", () => {
    it("lets the last matching rule win", () => {
        assert.equal(effect([allow("read", "*"), deny("read", ".env")], "read", ".env"), "deny");
        assert.equal(effect([deny("read", ".env"), allow("read", "*")], "read", ".env"), "allow");
    });

    it("reports the index of the winning rule", () => {
        const rules = [allow("read", "*"), deny("edit", "*"), deny("read", ".env")];
        assert.deepEqual(decide(rules, {action: "read", resources: ["a.ts", ".env"]}).verdicts, [
            {resource: "a.ts", effect: "allow", rule: 0},
            {resource: ".env", effect: "deny", rule: 2},
        ]);
    });

    it("matches the action with wildcards too", () => {
        assert.equal(effect([deny("*", "*.pem"), allow("read", "*")], "read", "k.pem"), "allow");
        assert.equal(effect([allow("read", "*"), deny("*", "*.pem")], "read", "k.pem"), "deny");
    });
});

describe("decide: several resources", () => {
    const rules = [allow("shell", "*"), ask("shell", "git push *"), deny("shell", "rm *")];
    const check = (...resources: string[]) => decide(rules, {action: "shell", resources}).effect;

    it("allows when every resource is allowed", () => {
        assert.equal(check("ls", "pwd"), "allow");
    });

    it("asks when any resource asks and none denies", () => {
        assert.equal(check("ls", "git push origin"), "ask");
    });

    it("denies when any resource denies", () => {
        assert.equal(check("ls", "git push", "rm x"), "deny");
    });

    it("asks when a resource has no matching rule and none are denied", () => {
        assert.equal(decide([allow("shell", "ls *")], {action: "shell", resources: ["ls", "rm x"]}).effect, "ask");
    });
});

describe("decide: agents", () => {
    const rules = [allow("edit", "*", "build")];

    it("applies a rule with an agent only to that agent", () => {
        assert.equal(effect(rules, "edit", "a.ts", "build"), "allow");
        assert.equal(effect(rules, "edit", "a.ts", "plan"), "ask");
    });

    it("skips agent rules when the check has no agent", () => {
        assert.equal(effect(rules, "edit", "a.ts"), "ask");
    });

    it("supports wildcards in the agent", () => {
        assert.equal(effect([allow("edit", "*", "build*")], "edit", "a.ts", "build-fast"), "allow");
    });

    it("applies a rule without an agent to every agent", () => {
        assert.equal(effect([allow("read", "*")], "read", "a.ts", "plan"), "allow");
        assert.equal(effect([allow("read", "*")], "read", "a.ts"), "allow");
    });
});

describe("saved requests", () => {
    it("asks for each unmatched resource even if OpenCode allowed the whole request", () => {
        const request = {action: "read", resources: ["a.txt", "b.txt"], effect: "allow"};
        assert.deepEqual(decide([allow("read", "a.txt")], request), {
            effect: "ask",
            verdicts: [
                {resource: "a.txt", effect: "allow", rule: 0},
                {resource: "b.txt", effect: "ask"},
            ],
        });
    });

    it("distinguishes literal requests from user-written patterns", () => {
        const rule = {...allow("read", "ls *.ts ?"), exact: true};
        assert.equal(effect([rule], "read", "ls *.ts ?"), "allow");
        assert.equal(effect([rule], "read", "ls a.ts b"), "ask");
        assert.equal(effect([rule, deny("read", "ls *")], "read", "ls *.ts ?"), "deny");
    });
});

describe("approval limits", () => {
    it("folds case only for denies, including exact rules", () => {
        for (const exact of [true, false]) {
            assert.equal(effect([allow("read", "*"), {...deny("read", ".env"), exact}], "read", ".ENV"), "deny");
            assert.equal(effect([{...allow("read", ".env"), exact}], "read", ".ENV"), "ask");
        }
    });

    it("asks on shell expansion even with exact approvals and keeps explicit denies", () => {
        const rules = [allow("shell", "git diff *"), deny("shell", "*.env")];
        for (const arg of [".en?", ".e*", "[ab]", "{x,y}", "~/file", "$HOME", "$(pwd)", "'abc'", "a; b", "a|b"]) {
            const command = "git diff " + arg;
            assert.equal(effect(rules, "shell", command), "ask");
            assert.equal(effect([{...allow("shell", command), exact: true}], "shell", command), "ask");
        }
        assert.equal(effect(rules, "shell", "git diff *.ENV"), "deny");
        assert.equal(effect(rules, "shell", "git diff HEAD~1"), "allow");
    });

    it("stays fast on text built to exhaust a wildcard matcher", () => {
        const start = performance.now();
        assert.equal(effect([deny("read", "*a".repeat(18) + "*b")], "read", "a".repeat(100_000)), "ask");
        assert.ok(performance.now() - start < 1000);
    });

    it("requires review when grep omits its target paths", () => {
        assert.equal(effect([allow("*", "*")], "grep", "example"), "ask");
        assert.equal(effect([deny("*", "*")], "grep", "example"), "deny");
    });
});
