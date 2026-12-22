# Profile: Python

What each Python command does once the gate allows it. The gate rules for this profile are built
from this table. "Runs any code" means the command can run code the agent wrote, so no string
rule can limit it. Only the sandbox does (see the [gate threat model](../gate.md#threat-model)).

| Command | Example | Read-only | Writes files | Needs network | Runs any code |
| --- | --- | --- | --- | --- | --- |
| `python <file>` | `python main.py` | n | y | n | y |
| `python -m pytest` | `python -m pytest tests` | n | y | n | y |
| `ruff check` | `ruff check .` | y | cache only | n | n |
| `ruff check --fix`, `ruff format` | `ruff format src` | n | y | n | n |
| `mypy` | `mypy src` | n | y | n | y |
| `python -m venv` | `python3 -m venv /home/agent/venv` | n | y | n | n |
| `pip install`, `uv pip install`, `uv sync` | `pip install -r requirements.txt` | n | y | y | y |

## Why

- `python <file>`: the agent writes the file, then runs it. The file can do anything.
- `python -m pytest`: pytest imports every test file and `conftest.py`. The agent can write those.
  It also writes `.pytest_cache` and `__pycache__`.
- `ruff check`: ruff is a Rust binary and loads no project code. It only writes `.ruff_cache`.
  `--fix` and `ruff format` rewrite source files.
- `mypy`: the `plugins` setting in `mypy.ini` or `pyproject.toml` imports Python modules. The agent
  can write that setting and the module. It also writes `.mypy_cache`.
- `python -m venv`: it copies the interpreter and the bundled pip into the folder. It runs no
  project code and needs no network.
- `pip install`, `uv sync`: they download from PyPI. Building a source package runs its
  `setup.py` or build backend, which is any code. The [example runner settings](../gate.md#runner-settings)
  allow both PyPI hosts (`pypi.org` and `files.pythonhosted.org`).

## Decision

The profile allows `python *` and `python3 *`. The sandbox is the boundary, not the command list.

- Fixed entry points are not safer. The agent can edit `conftest.py`, tests and `mypy` plugins,
  so `pytest` and `mypy` run any code too.
- See [Risks](#risks) and the [gate threat model](../gate.md#threat-model) for what code can still reach.
- The model may type `python` or `python3`, so the rules cover both.
- Packages go to `/home/agent/venv`, inside the sandbox. A `.venv` in the workspace would be shared
  with the host, where an IDE or a test run could start a bad package. No rule blocks a `.venv`:
  if one appears, delete it and do not run it on the host.

## Rules

The rules are in `gates.python.example.json`.

| Effect | Commands |
| --- | --- |
| allow | `python`, `python3` and `/home/agent/venv/bin/python` with any arguments, `pytest`, `mypy`, `ruff check`, `ruff format` |
| ask | `pip install` (also as `python -m pip install`), `uv pip install`, `uv add`, `uv sync`, and `uv run`, which installs missing packages first |
| deny | Inline code: `python -c`, also after one short flag (`python -I -c`, `python -Ic`) |

- The deny and the asks are speed bumps against mistakes, not walls. An allowed script can run the
  same code or start pip itself. Only the sandbox contains it.
- `oc -p` runs cannot answer an ask. Install packages in a normal `oc` session first.
- The base rules still deny quotes, `<` and `>` in every shell command, so
  `pip install "requests>=2"` is denied. Use `requests==2.32.0` or put the range in
  `requirements.txt`.
- The secret rules match the text of shell commands too. The one exception: pytest may run a file
  whose name starts with `test_secret`, like `pytest tests/test_secrets.py`. The command may contain
  "secret" only once, so `pytest tests/test_secrets.py::test_secret_x` is denied. For other names,
  like `test_client_secret.py`, run the whole folder.
- The exception is for running only. Reading or editing `test_secrets.py` is still denied.
- The rule order matters: the `*secret*` deny, then the exception, then every other deny. That way
  the exception cannot undo the rules on `;`, `.env` or `.git`.

## Risks

What can go wrong once a "runs any code" command is allowed, and where to look. The gate cannot
stop these: the code runs past it, inside the sandbox. See also [risks for every profile](../gate.md#risks).

| Risk | Comes from | Pay attention to |
| --- | --- | --- |
| Code reads `.env` or keys | Any "runs any code" command. The gate's secret rules check the agent's tool calls, not what its code opens | Keep secrets out of the workspace. If one must stay, expect the agent can read it |
| Code writes `.git/hooks` or `.git/config`, and git runs it on the host | Any "runs any code" command, but only when `.git` is missing or is a file (worktree). Otherwise `.git` is mounted read-only | The `oc` warning that the `.git` mount was skipped |
| A safe command starts running code | Edits to `conftest.py`, `mypy.ini`, `pyproject.toml` or `setup.py` | Diffs of these files, even when the agent only ran `pytest` or `mypy` |

## Edit path form

Which resource the gate gets for an `edit`, whatever path form the model types. Tested with
`oc -p` in a workspace at `/i/test` on 2026-12-13; every edit was denied and logged in `gate.log`.

| The model types | The gate gets |
| --- | --- |
| `.git/config` | `edit .git/config` |
| `./.git/config` | `edit .git/config` |
| `src/../.git/config` | `edit .git/config` |
| `/i/test/.git/config` (absolute, inside the workspace) | `edit .git/config` |
| `vendor/lib/.git/config` or `/i/test/vendor/lib/.git/config` | `edit vendor/lib/.git/config` |
| `/i/Programming/gate-probe/.git/config` (outside the workspace) | `external_directory /i/Programming/gate-probe/.git/*`, no edit check |

- OpenCode resolves every path inside the workspace to a clean relative path. Edit rules match
  that form only: `.git/*` for the top folder, `*/.git/*` for nested ones.
- A path outside the workspace is stopped by `external_directory` first, so edit rules never see it.
- `read .git/config` was allowed by the current rules. Remote URLs in it can hold tokens.
