# Profile: Python

What each Python command does once the gate allows it. The gate rules for this profile are built
from this table. "Runs any code" means the command can run code the agent wrote, so no string
rule can limit it: only the sandbox does (see Threat model in `gate.md`).

| Command | Example | Read-only | Writes files | Needs network | Runs any code |
| --- | --- | --- | --- | --- | --- |
| `python <file>` | `python main.py` | n | y | n | y |
| `python -m pytest` | `python -m pytest tests` | n | y | n | y |
| `ruff check` | `ruff check .` | y | cache only | n | n |
| `ruff check --fix`, `ruff format` | `ruff format src` | n | y | n | n |
| `mypy` | `mypy src` | n | y | n | y |
| `python -m venv` | `python -m venv .venv` | n | y | n | n |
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
  `setup.py` or build backend, which is any code. The sandbox reaches `localhost:8080` only, so
  installs fail today.

## Risks

What can go wrong once a "runs any code" command is allowed, and where to look. The gate cannot
stop these: the code runs past it, inside the sandbox.

| Risk | Comes from | Pay attention to |
| --- | --- | --- |
| Code reads `.env` or keys | Any "runs any code" command. The gate's secret rules check the agent's tool calls, not what its code opens | Keep secrets out of the workspace. If one must stay, expect the agent can read it |
| Code writes `.git/hooks` or `.git/config`, and git runs it on the host | Any "runs any code" command. `.git` is inside the workspace mount | New files in `.git/hooks` and changes in `.git/config` before you run git on the host |
| Code edits the gate rules | Running `oc` inside this repo, where `harness/settings` is writable | Do not allow "runs any code" commands in this repo |
| A safe command starts running code | Edits to `conftest.py`, `mypy.ini`, `pyproject.toml` or `setup.py` | Diffs of these files, even when the agent only ran `pytest` or `mypy` |
| Code sends data out | Opening the network for package installs | Keep the network closed. Preinstall packages instead (open question) |
