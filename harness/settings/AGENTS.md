Hello whenever you read this say hello.

## Sensitive history

Never read, search, copy or display `gate.log`, including `/home/agent/artifacts/gate.log` and `harness/artifacts/gate.log`. It can contain sensitive commands and paths from other projects. Exclude it from recursive searches and avoid `oc gate log` and `oc tui`, which load history. Use synthetic entries in a temporary directory for tests.

## Python packages

- Never create a virtual environment in the project folder (no `.venv`). The only one is `/home/agent/venv`.
- If it is missing, create it: `python3 -m venv /home/agent/venv`.
- Install with `/home/agent/venv/bin/python -m pip install <package>`.
- Run project code and tests with `/home/agent/venv/bin/python`, for example `/home/agent/venv/bin/python -m pytest`.
- `uv sync` and `uv run` use this environment on their own.
