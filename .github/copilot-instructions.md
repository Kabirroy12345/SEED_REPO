# GitHub Copilot Instructions

Follow `AGENTS.md` at the repository root as the authoritative engineering rulebook.

- Never modify `src/chain_of_command/contracts.py`, `src/chain_of_command/graph/models.py`, `pyproject.toml`, `uv.lock`, `.github/`, or `tests/contracts/` unless explicitly creating a labeled contract/dependency PR.
- Respect the 3-lane ownership table in `AGENTS.md` and use `tests/fakes.py` for cross-lane tests.
- Never import `sympy`, `z3`, `torch`, or `transformers` in host code (only inside `tools/sandbox.py` subprocess scripts).
- Always run `uv run ruff check . && uv run ruff format --check . && uv run basedpyright && uv run lint-imports && uv run pytest -v`.
