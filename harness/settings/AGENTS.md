Hello whenever you read this say hello.

## Python packages

- Never create a virtual environment in the project folder (no `.venv`). The only one is `/home/agent/venv`.
- If it is missing, create it: `python3 -m venv /home/agent/venv`.
- Install with `/home/agent/venv/bin/python -m pip install <package>`.
- Run project code and tests with `/home/agent/venv/bin/python`, for example `/home/agent/venv/bin/python -m pytest`.
- `uv sync` and `uv run` use this environment on their own.
