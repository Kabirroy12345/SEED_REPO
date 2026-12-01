# Team AI Workflow Guide (Ari, Kabir, Tejas)

How all three developers use **any** AI coding tool (Antigravity, Claude Code, Cursor, Copilot, Codex) in parallel without schema drift, broken merges, or conflicting code.

---

## 1. First-Time Setup (All 3 Teammates)

```bash
git clone git@github.com:meerpi/Seed_Hackathon_Ari_kab_tej.git
cd Seed_Hackathon_Ari_kab_tej
uv sync --frozen
uv run pytest -v
```

Never push directly to `main`. Always branch per task using your lane prefix:
- **Ari (Lane 1):** `git checkout -b lane1/task2-llm-client`
- **Kabir (Lane 2):** `git checkout -b lane2/task6-sandbox-workspace`
- **Tejas (Lane 3):** `git checkout -b lane3/task10-baseline-metrics`

Sync frequently so branches stay tiny (2–4 hour PR cycle):
```bash
git fetch origin
git rebase origin/main
```

---

## 2. Lane Assignments (Zero Overlapping Files)

| Teammate | Lane | Exclusive Code Paths | Plan Tasks |
|---|---|---|---|
| **Ari (`@meerpi`)** | **Lane 1** *(Repo Lead + Core)* | `config.py`, `contracts.py`, `llm/`, `graph/`, `messaging/`, `agents/{lead,specialist,synthesizer}.py`, `scheduler/{dag,orchestrator}.py` | Spine + Tasks 1, 2, 3, 4, 5, 9 |
| **Kabir** | **Lane 2** *(Tools & Verification)* | `tools/`, `agents/{constitution,det_gate,auditors}.py`, `scheduler/{loop_control,budget}.py` | Tasks 6, 7, 8 |
| **Tejas** | **Lane 3** *(MCP, UI & Evals)* | `src/chain_of_command/agents/baseline.py`, `src/chain_of_command/{eval,mcp_server,observatory}/`, `cli.py`, `eval/`, `notebooks/` | Tasks 10, 11, 12, 13 |

---

## 3. Standard Copy-Paste AI Starter Prompts

Paste the prompt for your lane at the start of every new AI chat/session:

### For Ari (Lane 1)
> Read `AGENTS.md`, `docs/superpowers/specs/2026-11-24-chain-of-command-design.md`, and `docs/superpowers/plans/2026-12-01-chain-of-command.md`. You are working strictly on **Lane 1, Task <N>** on branch `lane1/<name>`. Only edit files owned by Lane 1 (do NOT touch Lane 2/3 files or add dependencies unless this is an explicit `[CONTRACT]` PR). Implement cleanly against `src/chain_of_command/contracts.py` and `src/chain_of_command/graph/models.py`, write tests in `tests/`, and verify `uv run ruff check . && uv run ruff format --check . && uv run basedpyright && uv run lint-imports && uv run pytest -v`.

### For Kabir (Lane 2)
> Read `AGENTS.md`, `docs/superpowers/specs/2026-11-24-chain-of-command-design.md`, and `docs/superpowers/plans/2026-12-01-chain-of-command.md`. You are working strictly on **Lane 2, Task <6|7|8>** on branch `lane2/<name>`. Only edit files inside `src/chain_of_command/tools/`, `src/chain_of_command/agents/{constitution,det_gate,auditors}.py`, `src/chain_of_command/scheduler/{loop_control,budget}.py`, and your tests in `tests/`. Do NOT modify `contracts.py`, `graph/models.py`, `pyproject.toml`, `uv.lock`, or `.github/`. Test cross-lane calls using `tests/fakes.py`. Verify `uv run ruff check . && uv run ruff format --check . && uv run basedpyright && uv run lint-imports && uv run pytest -v`.

### For Tejas (Lane 3)
> Read `AGENTS.md`, `docs/superpowers/specs/2026-11-24-chain-of-command-design.md`, and `docs/superpowers/plans/2026-12-01-chain-of-command.md`. You are working strictly on **Lane 3, Task <10|11|12|13>** on branch `lane3/<name>`. Only edit files inside `src/chain_of_command/agents/baseline.py`, `src/chain_of_command/{eval,mcp_server,observatory}/`, `src/chain_of_command/cli.py`, `eval/`, `notebooks/`, and your tests in `tests/`. Do NOT modify `contracts.py`, `graph/models.py`, `pyproject.toml`, `uv.lock`, or `.github/`. Test cross-lane calls using `tests/fakes.py`. Verify `uv run ruff check . && uv run ruff format --check . && uv run basedpyright && uv run lint-imports && uv run pytest -v`.

---

## 4. Contract / Dependency Change Protocol (2-Minute Rule)
If your AI needs a new field on a schema in `graph/models.py`, a method change in `contracts.py`, or a new library in `pyproject.toml`:
1. **Do NOT** edit those files inside your feature PR (CI will block it).
2. Ping **Ari** with the exact field/method/package needed.
3. Ari merges a tiny labeled PR (`contract-change` or `deps-approved`) directly to `main`.
4. All 3 teammates run `git fetch origin && git rebase origin/main` and continue cleanly.
