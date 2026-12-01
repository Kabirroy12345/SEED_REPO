# Chain of Command (`coc`)

**Coordinated Multi-Agent Teams with Shared State and Review Loops over MCP**
*SEED Hackathon 2026 — Brief 02*

An offline-first, topic-free, model-agnostic multi-agent MCP server (`chain-of-command` / `coc`) where a Lead Architect dynamically compiles prompt-specific specialists running concurrently over a typed SQLite **Signed Claim-Assumption-Decision Graph (SCADG)**, agents exchange typed priority messages, deterministic + persuasion-stripped **MARCH** verification loops reject unbacked claims/figures/contradictions with bounded rework & Conformal Progressive Back-Off, and a live Starlette/SSE **Observatory UI** visualizes execution alongside symmetric blind comparison (`compare_runs`).

## Key Documents
- **Submission Abstract:** [abstract.md](abstract.md)
- **System Design Specification:** [docs/superpowers/specs/2026-11-24-chain-of-command-design.md](docs/superpowers/specs/2026-11-24-chain-of-command-design.md)
- **Implementation Plan (13 Tasks):** [docs/superpowers/plans/2026-12-01-chain-of-command.md](docs/superpowers/plans/2026-12-01-chain-of-command.md)
- **Team & Multi-AI Workflow:** [docs/TEAM_WORKFLOW.md](docs/TEAM_WORKFLOW.md)
- **Universal AI Rules:** [AGENTS.md](AGENTS.md)

## Quickstart

```bash
uv sync --frozen
uv run pytest -v
uv run coc --help
```

## Verification Checks

```bash
uv run ruff check .
uv run ruff format --check .
uv run basedpyright
uv run lint-imports
uv run pytest -v
```
