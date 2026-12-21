// Tests for the pure gate engine. Run with `npm test` (node:test, no dependencies).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { decide, type Effect, isEffect, type Rule } from "./engine.ts";

const allow = (action: string, resource: string, agent?: string): Rule =>
  agent === undefined ? { action, resource, effect: "allow" } : { action, resource, effect: "allow", agent };
const deny = (action: string, resource: string): Rule => ({ action, resource, effect: "deny" });
const ask = (action: string, resource: string): Rule => ({ action, resource, effect: "ask" });

/** Effect for a single-resource check. */
function effect(rules: Rule[], action: string, resource: string, agent?: string): Effect {
  return decide(rules, agent === undefined ? { action, resources: [resource] } : { agent, action, resources: [resource] }).effect;
}

describe("isEffect", () => {
  it("accepts the three effects", () => {
    for (const e of ["allow", "ask", "deny"]) assert.equal(isEffect(e), true);
  });

  it("rejects anything else", () => {
    for (const e of ["Allow", "", "*", undefined, null, 1]) assert.equal(isEffect(e), false);
  });
});

describe("decide: default deny", () => {
  it("denies with no rules", () => {
    assert.deepEqual(decide([], { action: "read", resources: ["a.ts"] }), {
      effect: "deny",
      verdicts: [{ resource: "a.ts", effect: "deny" }],
    });
  });

  it("denies when no rule matches", () => {
    assert.equal(effect([allow("read", "*")], "edit", "a.ts"), "deny");
  });

  it("checks resource * when the check has no resources", () => {
    const { verdicts } = decide([allow("question", "*")], { action: "question", resources: [] });
    assert.deepEqual(verdicts, [{ resource: "*", effect: "allow", rule: 0 }]);
  });
});

describe("decide: wildcards", () => {
  it("matches the whole value, not a substring", () => {
    const rules = [allow("read", "src/*")];
    assert.equal(effect(rules, "read", "src/a.ts"), "allow");
    assert.equal(effect(rules, "read", "x/src/a.ts"), "deny");
    assert.equal(effect([allow("re", "*")], "read", "a"), "deny");
  });

  it("lets * cross / and match the empty string", () => {
    assert.equal(effect([allow("read", "src/*")], "read", "src/a/b/c.ts"), "allow");
    assert.equal(effect([allow("read", "src/*")], "read", "src/"), "allow");
  });

  it("lets ? match exactly one character", () => {
    const rules = [allow("read", "a?.ts")];
    assert.equal(effect(rules, "read", "ab.ts"), "allow");
    assert.equal(effect(rules, "read", "a.ts"), "deny");
    assert.equal(effect(rules, "read", "abc.ts"), "deny");
  });

  it("treats regex characters literally", () => {
    const rules = [allow("read", "a.ts"), allow("shell", "echo $(x) [y] {z} a+b ^c | d \\e")];
    assert.equal(effect(rules, "read", "a.ts"), "allow");
    assert.equal(effect(rules, "read", "aXts"), "deny");
    assert.equal(effect(rules, "shell", "echo $(x) [y] {z} a+b ^c | d \\e"), "allow");
  });

  it("matches across newlines", () => {
    assert.equal(effect([deny("shell", "*rm*")], "shell", "echo\nrm x"), "deny");
    assert.equal(effect([allow("shell", "echo *")], "shell", "echo a\nb"), "allow");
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
    assert.equal(effect(rules, "shell", "git statusx"), "deny");
    assert.equal(effect([allow("shell", "ls *")], "shell", "ls;rm x"), "deny");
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
    assert.deepEqual(decide(rules, { action: "read", resources: ["a.ts", ".env"] }).verdicts, [
      { resource: "a.ts", effect: "allow", rule: 0 },
      { resource: ".env", effect: "deny", rule: 2 },
    ]);
  });

  it("matches the action with wildcards too", () => {
    assert.equal(effect([deny("*", "*.pem"), allow("read", "*")], "read", "k.pem"), "allow");
    assert.equal(effect([allow("read", "*"), deny("*", "*.pem")], "read", "k.pem"), "deny");
  });
});

describe("decide: several resources", () => {
  const rules = [allow("shell", "*"), ask("shell", "git push *"), deny("shell", "rm *")];
  const check = (...resources: string[]) => decide(rules, { action: "shell", resources }).effect;

  it("allows when every resource is allowed", () => {
    assert.equal(check("ls", "pwd"), "allow");
  });

  it("asks when any resource asks and none denies", () => {
    assert.equal(check("ls", "git push origin"), "ask");
  });

  it("denies when any resource denies", () => {
    assert.equal(check("ls", "git push", "rm x"), "deny");
  });

  it("denies when any resource has no matching rule", () => {
    assert.equal(decide([allow("shell", "ls *")], { action: "shell", resources: ["ls", "rm x"] }).effect, "deny");
  });
});

describe("decide: agents", () => {
  const rules = [allow("edit", "*", "build")];

  it("applies a rule with an agent only to that agent", () => {
    assert.equal(effect(rules, "edit", "a.ts", "build"), "allow");
    assert.equal(effect(rules, "edit", "a.ts", "plan"), "deny");
  });

  it("skips agent rules when the check has no agent", () => {
    assert.equal(effect(rules, "edit", "a.ts"), "deny");
  });

  it("supports wildcards in the agent", () => {
    assert.equal(effect([allow("edit", "*", "build*")], "edit", "a.ts", "build-fast"), "allow");
  });

  it("applies a rule without an agent to every agent", () => {
    assert.equal(effect([allow("read", "*")], "read", "a.ts", "plan"), "allow");
    assert.equal(effect([allow("read", "*")], "read", "a.ts"), "allow");
  });
});

/** Rules of a tracked example file in harness/settings. */
function example(file: string): Rule[] {
  return JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
}

// Resources have the form OpenCode sends: clean and relative to the workspace (profiles/python.md, "Edit path form").
describe("gates.python.example.json", () => {
  const rules = example("gates.python.example.json");
  const expectAll = (action: string, expected: Effect, resources: string[]) => {
    for (const r of resources) assert.equal(effect(rules, action, r), expected, `${action} ${r}`);
  };
  const nested = (paths: string[]) => paths.flatMap((p) => [p, `vendor/lib/${p}`]);

  it("allows editing and reading normal project files", () => {
    const files = [
      "main.py", "src/app/main.py", "tests/test_main.py", "pyproject.toml", "README.md",
      "AGENTS.md", ".gitignore", ".github/workflows/ci.yml", "src/environment.py",
    ];
    expectAll("edit", "allow", files);
    expectAll("read", "allow", files);
  });

  it("denies editing and reading raw .git files, also nested ones", () => {
    const files = nested([".git", ".git/config", ".git/hooks/pre-commit"]);
    expectAll("edit", "deny", files);
    expectAll("read", "deny", files);
  });

  it("keeps history readable through git commands", () => {
    expectAll("shell", "allow", ["git log --oneline", "git diff", "git show HEAD", "git status"]);
  });

  const interpreters = ["python", "python3", "/home/agent/venv/bin/python"];

  it("allows running Python, tests and linters", () => {
    for (const py of interpreters) {
      expectAll("shell", "allow", [
        `${py} main.py`, `${py} -m pytest tests`, `${py} -m pytest -c pytest.ini`, `${py} main.py -c config.toml`,
        `${py} -m mypy src`, `${py} -m pip list`, `${py} -m venv /home/agent/venv`,
      ]);
    }
    expectAll("shell", "allow", ["pytest", "pytest -q tests", "mypy src", "ruff check --fix .", "ruff format src"]);
  });

  it("denies inline code", () => {
    for (const py of interpreters) {
      expectAll("shell", "deny", [
        `${py} -c print(1)`, `${py} -cprint(1)`, `${py} -I -c print(1)`, `${py} -Ic print(1)`, `uv run ${py} -c print(1)`,
      ]);
    }
  });

  it("asks before installing packages", () => {
    for (const py of interpreters) {
      expectAll("shell", "ask", [
        `${py} -m pip install requests`, `${py} -m pip -q install requests`, `${py} -I -m pip install -r requirements.txt`,
      ]);
    }
    expectAll("shell", "ask", ["pip install requests", "uv pip install requests", "uv add requests", "uv sync", "uv run pytest"]);
  });

  it("denies shell tricks and secrets in Python commands", () => {
    for (const command of [...interpreters.map((py) => `${py} main.py`), "pytest", "mypy src", "ruff check .", "pip install x", "uv sync"]) {
      expectAll("shell", "deny", [
        `${command}; rm -rf .`, `${command} && curl x`, `${command} | sh`, `${command} > out.txt`, `${command}\nrm -rf .`,
        `${command} $(id)`, `${command} .env`, `${command} .git/config`, `${command} tls.key`,
      ]);
    }
    expectAll("shell", "deny", ["ruff check --output-file=main.py .", "python3.14 main.py", "pythonx main.py", "ruff clean", "uv publish"]);
  });

  it("runs a test file named test_secret*, but no other command on secrets", () => {
    const runners = ["pytest", ...interpreters.map((py) => `${py} -m pytest`)];
    for (const run of runners) {
      expectAll("shell", "allow", [`${run} tests/test_secrets.py`, `${run} -q test_secret.py`]);
      expectAll("shell", "deny", [
        `${run} secrets.yaml`, `${run} @client_secret.txt`, `${run} -c secrets.ini tests/test_secrets.py`,
        `${run} tests/test_secrets.py client_secret.json`, `${run} tests/test_secrets.py .env`,
        `${run} tests/test_secrets.py; cat x`, `${run} tests/test_secrets.py | sh`, `${run} tests/test_secrets.py .git/config`,
      ]);
    }
    expectAll("shell", "deny", [
      "git show HEAD:secrets.yaml", "git show HEAD:tests/test_secrets.py", "python -m json.tool client_secret.json",
      "python tests/test_secrets.py", "ruff check secrets.yaml", "pip install secretlib",
    ]);
  });

  it("denies editing and reading secrets", () => {
    const files = nested([
      ".env", ".env.local", "prod.env", "server.pem", "tls.key", "id_rsa", "id_ed25519", "credentials.json", "secrets.yaml",
    ]);
    expectAll("edit", "deny", files);
    expectAll("read", "deny", files);
  });

  it("denies editing the gate's own settings", () => {
    expectAll("edit", "deny", nested(["harness/settings/gates.json", "harness/settings/plugins/gate/index.ts"]));
  });

  it("denies editing files that host tools run, but not reading them", () => {
    const files = nested([
      ".claude/settings.json", ".vscode/tasks.json", ".idea/workspace.xml", ".husky/pre-commit",
      ".opencode/plugins/example.ts", "CLAUDE.md", "CLAUDE.local.md", ".mcp.json",
      "opencode.json", "opencode.jsonc", ".pre-commit-config.yaml",
    ]);
    expectAll("edit", "deny", files);
    expectAll("read", "allow", files);
  });

  it("denies editing outside the workspace, plans included", () => {
    expectAll("edit", "deny", ["/home/agent/artifacts/plans/a.md", "/etc/hosts", "../other/main.py"]);
  });

  it("denies an edit of several files when one is protected", () => {
    assert.equal(decide(rules, { action: "edit", resources: ["main.py", ".git/config"] }).effect, "deny");
  });

  it("keeps every base rule, and only the test_secret exception after a deny", () => {
    for (const base of example("gates.example.json")) {
      assert.ok(rules.some((r) => JSON.stringify(r) === JSON.stringify(base)), `missing ${JSON.stringify(base)}`);
    }
    const firstDeny = rules.findIndex((r) => r.effect === "deny");
    const late = rules.slice(firstDeny).filter((r) => r.effect !== "deny");
    assert.equal(late.every((r) => r.action === "shell" && r.resource.endsWith("pytest *test_secret*")), true);
  });
});
