@AGENTS.md

## Claude Code Reminder
Before declaring any task finished, run:
```bash
uv run ruff check . && uv run ruff format --check . && uv run basedpyright && uv run lint-imports && uv run pytest -v
```
