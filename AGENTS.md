# AGENTS.md — Chain of Command (`coc`)

Universal instructions for all AI coding agents (Antigravity, Claude Code, Cursor, Copilot, Codex, Windsurf) and human developers working on **SEED Hackathon 2026 — Brief 02: Chain of Command**.

Read [2026-11-24-chain-of-command-design.md](docs/superpowers/specs/2026-11-24-chain-of-command-design.md) and [2026-12-01-chain-of-command.md](docs/superpowers/plans/2026-12-01-chain-of-command.md) before writing code.

---

## Setup & Mandatory Verification Commands

Always use `uv` with the committed lockfile (`Python 3.12`):

```bash
uv sync --frozen
uv run ruff check .
uv run ruff format --check .
uv run basedpyright
uv run lint-imports
uv run pytest -v
```

Every PR must pass **all 5 commands above** locally before push and green in `.github/workflows/ci.yml` before merging to `main`.

---

## 3-Lane Ownership Map (Disjoint Files = Zero Merge Conflicts)

Use short-lived branches named with your lane prefix: `lane1/<task>`, `lane2/<task>`, or `lane3/<task>`.

| Lane | Owner | Exclusive Files | Plan Tasks |
|---|---|---|---|
| **Lane 1** | **Ari (`@meerpi`)** | `src/chain_of_command/config.py`, `contracts.py`, `llm/`, `graph/`, `messaging/`, `agents/{lead,specialist,synthesizer}.py`, `scheduler/{dag,orchestrator}.py` | Spine + Tasks 1, 2, 3, 4, 5, 9 |
| **Lane 2** | **Kabir** | `src/chain_of_command/tools/`, `agents/{constitution,det_gate,auditors}.py`, `scheduler/{loop_control,budget}.py` | Tasks 6, 7, 8 |
| **Lane 3** | **Tejas** | `src/chain_of_command/agents/baseline.py`, `src/chain_of_command/{eval,mcp_server,observatory}/`, `cli.py`, `eval/`, `notebooks/` | Tasks 10, 11, 12, 13 |

Code strictly against the frozen interfaces in `src/chain_of_command/contracts.py` and Pydantic schemas in `src/chain_of_command/graph/models.py`. Use `tests/fakes.py` for unit tests across lane seams instead of inventing incompatible ad-hoc mocks.

---

## Boundaries (Always / Ask First / Never)

- **Always:**
  - Validate cross-module inputs/outputs against `contracts.py` and `graph/models.py` (`StrictModel`, `extra="forbid"`).
  - Run `ruff`, `basedpyright`, `lint-imports`, and `pytest` after every change.
  - Use stdlib `sqlite3` (WAL mode + `asyncio.Lock` / `asyncio.to_thread`) — no `aiosqlite`.
  - Keep all agent prompts/meta-skills **100% topic-free** (zero hardcoded domain personas or domain rubrics).

- **Ask First (Requires Lead `[CONTRACT]` / `[DEPS]` PR on `main`):**
  - Changing any schema, enum, or `Protocol` in `graph/models.py` or `contracts.py`.
  - Adding, removing, or upgrading dependencies in `pyproject.toml` / `uv.lock`.

- **Never:**
  - Modify frozen files (`contracts.py`, `graph/models.py`, `.github/`, `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/`, `tests/contracts/`) or files outside your lane on a feature branch — CI's PR guard fails automatically.
  - Import `sympy`, `z3`, `torch`, or `transformers` inside `src/chain_of_command/` host code (ONLY inside the child script executed by `tools/sandbox.py`!). `import-linter` and `tests/contracts/test_contracts.py` fail CI if violated.
  - Add `@pytest.mark.skip`, `pytest.skip(`, `@pytest.mark.xfail`, delete contract tests, or add bare `# type: ignore` without `# reason: ...`.
  - Make outbound network calls by default (`enable_web_search` MUST default to `False`).

---

## Non-Negotiable Architecture Invariants

1. **Sandbox limits on 64-bit Linux:** Keep virtual ceiling `RLIMIT_AS=1536MB` (`low_mem`) / `2048MB` (`slm`/`standard`) so `libz3.so` does not `SIGABRT`; enforce true RSS (`256MB`/`512MB`) via `/proc/{pid}/status` `VmRSS` polling, stripped `env={}`, lazy `sympy`/`z3` imports, batched `execute_batch(...)`, and blocked `socket`/`subprocess`/`os.system`/`os.popen`/`ctypes`/`pty`.
2. **Stage 3A tolerance:** Exclude structural/ordinal/standard identifiers (`Phase 1`, `Step 3`, `HTTP 503`, `ISO 27001`), small structural noun counts (`<= 12`), and half-ULP display rounding vs `COMPUTED` values; hard-reject forged URLs not verbatim in prompt/logged web `EVIDENCE`.
3. **Thinking budget control:** Use `thinking_mode="off"` on strict JSON repair and EVSE probes; preserve thinking + `HesitationFlag` scanning on specialist/lead turns.
4. **Staggered P2P & `LOW_MEM`:** Auto-disable `query_peer` when `concurrency == 1`; check SCADG first; return immediately on `EXITED` peers; cap live waits at `4s`.
5. **KV-cache stability:** Never trim `[STATIC PREFIX A + B]`; apply suffix budgets strictly to `[DYNAMIC SUFFIX]`.
6. **EVSE purity:** `run_evse_probe(claim)` is prompt-free (`thinking_mode="off"`, zero `[STATIC PREFIX B]`).
7. **HTTP BYOK:** Extract `X-LLM-*` headers in Starlette ASGI middleware into a `contextvars.ContextVar` merged with `_meta`.
