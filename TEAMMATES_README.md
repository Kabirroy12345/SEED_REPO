# Teammate Onboarding and AI Guide (Kabir and Tejas)

Welcome to the repository for SEED Hackathon 2026, Brief 02 (`chain-of-command` / `coc`). This guide states what you must do during the sprint, what files you own, and how to use AI coding assistants without causing schema drift or merge conflicts.

The core spine is already frozen on `main`. Read [AGENTS.md](AGENTS.md), [docs/superpowers/specs/2026-11-24-chain-of-command-design.md](docs/superpowers/specs/2026-11-24-chain-of-command-design.md), and [docs/superpowers/plans/2026-12-01-chain-of-command.md](docs/superpowers/plans/2026-12-01-chain-of-command.md) before writing code.

---

## 1. Repository Layout and Lane Ownership

The codebase separates into a frozen contract spine and three disjoint developer lanes. Each developer edits only their assigned paths.

| Developer | Lane | Exclusive Code Paths | Plan Tasks |
|---|---|---|---|
| Ari (`@meerpi`) | Lane 1 (Lead + Core) | `src/chain_of_command/config.py`, `contracts.py`, `llm/`, `graph/`, `messaging/`, `agents/{lead,specialist,synthesizer}.py`, `scheduler/{dag,orchestrator}.py`, `tests/fakes.py` | Spine + Tasks 1, 2, 3, 4, 5, 9 |
| Kabir | Lane 2 (Tools + Verification) | `src/chain_of_command/tools/`, `agents/{constitution,det_gate,auditors}.py`, `scheduler/{loop_control,budget}.py` | Tasks 6, 7, 8 |
| Tejas | Lane 3 (MCP, UI + Evals) | `src/chain_of_command/agents/baseline.py`, `src/chain_of_command/{eval,mcp_server,observatory}/`, `cli.py`, `eval/`, `notebooks/` | Tasks 10, 11, 12, 13 |

### Frozen Files

The following paths are locked on `main`:

- `src/chain_of_command/config.py`, `src/chain_of_command/contracts.py`, `src/chain_of_command/graph/models.py`
- `pyproject.toml`, `uv.lock`, `.python-version`
- `.github/`, `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/`, `tests/contracts/`

All shared Pydantic schemas inherit from `StrictModel` with `extra="forbid"`. If an AI misspells a field name or adds an unknown key, Pydantic raises `ValidationError` at runtime instead of accepting silent mistakes. Cross-lane interactions run through the `@runtime_checkable` interfaces in [src/chain_of_command/contracts.py](src/chain_of_command/contracts.py) and the official mocks in [tests/fakes.py](tests/fakes.py).

---

## 2. Mandatory Setup and Daily Workflow

### Initial Setup

Clone the repository and synchronize the locked Python 3.12 environment:

```bash
git clone git@github.com:meerpi/Seed_Hackathon_Ari_kab_tej.git
cd Seed_Hackathon_Ari_kab_tej
uv sync --frozen
uv run pytest -v
```

### Branch and Pull Request Rules

1. **Never push directly to `main`.** Branch protection enforces pull requests, CI checks, and review approval.
2. **Use your lane branch prefix for every branch.** Kabir creates `lane2/<short-task>` (for example, `lane2/task6-sandbox`), and Tejas creates `lane3/<short-task>` (for example, `lane3/task10-baseline`). Branches without `lane1/`, `lane2/`, or `lane3/` fail CI whenever they modify exclusive code paths.
3. **Keep PRs small and short-lived.** Aim for one task or sub-task every 2 to 4 hours. Merge via squash commits.
4. **Rebase onto `main` before opening or updating a PR:**

   ```bash
   git fetch origin
   git rebase origin/main
   ```

5. **Run all five local checks before every push:**

   ```bash
   uv run ruff check .
   uv run ruff format --check .
   uv run basedpyright
   uv run lint-imports
   uv run pytest -v
   ```

6. **Never edit frozen files or dependencies on a feature branch.** If you need a new field in `models.py`, a new method in `contracts.py`, or a package in `pyproject.toml`, ask Ari first. Ari merges a small `[CONTRACT]` PR (`contract-change` label) or `[DEPS]` PR (`deps-approved` label) on `main`, after which everyone rebases.

---

## 3. Practical Guide: Using Your AI Coding Tools Safely

The repository configures [AGENTS.md](AGENTS.md) at the root alongside tool adapters in [CLAUDE.md](CLAUDE.md), [.cursor/rules/project.mdc](.cursor/rules/project.mdc), and [.github/copilot-instructions.md](.github/copilot-instructions.md). Antigravity, Claude Code, Cursor, Codex, and GitHub Copilot all load the same engineering constraints.

### Six Practices That Prevent Breakage

1. **Start one fresh AI session per task or sub-task.** Long chats suffer context decay. When a thread exceeds one task, open a new session so instructions stay sharp.
2. **Paste the standard lane prompt first.** Ready-to-use prompts for Ari, Kabir, and Tejas live in [docs/TEAM_WORKFLOW.md](docs/TEAM_WORKFLOW.md). Point the model directly to [AGENTS.md](AGENTS.md), [contracts.py](src/chain_of_command/contracts.py), [models.py](src/chain_of_command/graph/models.py), [tests/fakes.py](tests/fakes.py), and your assigned task in [2026-12-01-chain-of-command.md](docs/superpowers/plans/2026-12-01-chain-of-command.md).
3. **Read and lock tests before asking the AI to write implementation.** Ask the AI to write failing `pytest` assertions against `tests/fakes.py` first. Inspect those assertions yourself to confirm they check exact outputs rather than trivial truthiness, then instruct the AI to pass them.
4. **Restrict scope explicitly.** State both the allowed files and the forbidden directories in your prompt. Do not let an AI "clean up" neighboring modules outside your lane.
5. **Never let an AI bypass a failing check.** If `basedpyright`, `import-linter`, or a contract test fails, fix the implementation against the contract. Do not add `@pytest.mark.skip`, `@pytest.mark.xfail`, or bare `# type: ignore` comments.
6. **Run an independent AI review pass before opening your PR.** Open a new chat and pass `git diff origin/main`. Ask the reviewer model to check strictly for schema mismatches, security edge cases, missing assertions, and spec violations.

### Four Failure Modes to Watch For

| AI Failure Mode | What Fails Automatically | What You Should Do |
|---|---|---|
| Invents or renames schema fields | `ValidationError` (`extra="forbid"`) or `basedpyright` | Inspect `graph/models.py` and fix field names |
| Imports `sympy`, `z3`, `torch`, or `transformers` at host top level | `import-linter` and `tests/contracts/test_contracts.py` | Keep `sympy`/`z3` imports strictly inside `tools/sandbox.py` child scripts |
| Weakens tests or omits `# reason:` on `# type: ignore` | `.github/scripts/check_pr_guard.py` in CI | Remove skips/xfails and fix the underlying types |
| Edits a frozen file or another teammate's directory | `.github/scripts/check_pr_guard.py` in CI | Revert out-of-lane edits or ask Ari for a labeled contract PR |

---

## 4. Technical Guardrails by Teammate

### For Kabir (Lane 2: Tasks 6, 7, 8)

- **Linux Sandbox Memory Caps (`tools/sandbox.py`):** On 64-bit Linux, `RLIMIT_AS=256MB` causes `libz3.so` to abort with `MemoryError` or `SIGABRT` on import. Keep the virtual ceiling at `RLIMIT_AS=1536MB` (`low_mem`) or `2048MB` (`slm`/`standard`). Enforce actual RSS limits (`256 MB` / `512 MB`) by polling `/proc/{pid}/status` `VmRSS` from the parent process alongside `RLIMIT_CPU` and wall-clock timeouts.
- **Sandbox Hardening and Batching (`tools/sandbox.py`):** Spawn `sys.executable -I` with stripped `env={}` so host API keys never leak into sandboxed code. Lazy-import `sympy` and `z3` only when the snippet references them. Block `socket`, `urllib`, `http.client`, `subprocess`, `os.system`, `os.popen`, `os.spawn*`, `os.exec*`, `os.fork`, `ctypes`, and `pty`. Expose `execute_batch(...)` so Stage 3A replays and constraint checks run in one subprocess spawn.
- **Stage 3A False-Positive Protection (`agents/det_gate.py`):** Exclude structural and standard identifiers (`Phase 1`, `Step 3`, `Section 2.1`, `HTTP 503`, `ISO 27001`, `Q1-Q4`, semver, ordinals). Also exempt small integer counts (`<= 12`) attached to structural nouns (`steps`, `risks`, `options`, `phases`), and allow half-ULP display rounding against `COMPUTED` values (`14.3%` matching `14.285714%`). Reject any URL not found verbatim in `PROMPT_FACT` or tool-logged `WEB_SEARCH` / `WEB_FETCH` evidence.
- **Prompt-Free EVSE and Topic Neutrality (`agents/constitution.py`, `agents/auditors.py`):** Keep `constitution.py` strictly free of domain personas or topic rubrics. Run `run_evse_probe(claim)` with `thinking_mode="off"`, `max_tokens=128`, and zero `[STATIC PREFIX B]` prompt context so prompt phrasing cannot bias closed-book consistency checks.

### For Tejas (Lane 3: Tasks 10, 11, 12, 13)

- **Fair Baseline and Symmetric Scoring (`agents/baseline.py`, `eval/metrics.py`):** Give `SingleAgentBaseline` identical models, temperatures, and sandbox/workspace/web tools. In `compare_runs`, apply `analyze_prose` identically to both final answers against prompt facts and each run's logged evidence. Never mix Team-internal SCADG node counts with raw Baseline prose.
- **HTTP BYOK Middleware (`mcp_server/server.py`):** Wrap the Starlette Streamable HTTP app in an ASGI middleware. Copy `X-LLM-*` request headers into a `contextvars.ContextVar`, then merge them with JSON-RPC `_meta` before calling `resolve_config`.
- **Read-Only Observatory UI (`observatory/app.py`, `static/`):** `import-linter` forbids `observatory` from importing `agents`, `scheduler`, `tools`, or `llm`. Read exclusively from `RunStoreProtocol` and `SymmetricComparator`, and stream updates over `/api/runs/{run_id}/stream`.
- **Isolated Eval Fixtures (`eval/runner.py`):** Clone `eval/worlds/fixtures/` into fresh temporary directories for every Team and Baseline run so runs never mutate committed fixtures or contaminate each other.

---

## 5. Diagnosing CI Failures Locally

When a pull request fails the `ci` workflow, run the matching check locally and apply the fix listed below:

| Failing CI Step | Local Command to Reproduce | Common Fix |
|---|---|---|
| PR Guardrail (`check_pr_guard.py`) | Verify `git diff --name-only origin/main...HEAD` | Use a `lane2/` or `lane3/` branch; revert edits to frozen/other-lane files; remove skips or bare `type: ignore` |
| Ruff lint | `uv run ruff check .` | Fix lint issues or run `uv run ruff check --fix .` |
| Ruff format | `uv run ruff format --check .` | Run `uv run ruff format .` |
| Type check (`basedpyright`) | `uv run basedpyright` | Match signatures and Pydantic types in `contracts.py` and `graph/models.py` |
| Architecture (`import-linter`) | `uv run lint-imports` | Remove forbidden cross-layer imports or move `sympy`/`z3` imports into sandbox child scripts |
| Tests (`pytest`) | `uv run pytest -v` | Check test failures against `tests/fakes.py` and contract definitions |
