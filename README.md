# Chain of Command (`coc`)

**Coordinated Multi-Agent Teams with Shared State and Review Loops over MCP**
*SEED Hackathon 2026, Brief 02*

**New teammates (Kabir and Tejas): read [TEAMMATES_README.md](TEAMMATES_README.md) first** for setup steps, branch rules, lane ownership, and AI workflow instructions.

Chain of Command is an offline-first, topic-free, model-agnostic multi-agent MCP server (`chain-of-command` / `coc`). A Lead Architect compiles prompt-specific specialists that execute concurrently over a typed SQLite Signed Claim-Assumption-Decision Graph (`SCADG`). Agents exchange typed priority messages, and blind auditors verify submissions with bounded rework and Conformal Back-Off. An optional Starlette/SSE Observatory UI inspects runs alongside symmetric blind evaluation (`compare_runs`).

## Key Documents
- **Teammate Onboarding and AI Guide:** [TEAMMATES_README.md](TEAMMATES_README.md)
- **Team Workflow and Copy-Paste Prompts:** [docs/TEAM_WORKFLOW.md](docs/TEAM_WORKFLOW.md)
- **Universal AI Rules:** [AGENTS.md](AGENTS.md)
- **System Design Specification:** [docs/superpowers/specs/2026-11-24-chain-of-command-design.md](docs/superpowers/specs/2026-11-24-chain-of-command-design.md)
- **Implementation Plan (13 Tasks):** [docs/superpowers/plans/2026-12-01-chain-of-command.md](docs/superpowers/plans/2026-12-01-chain-of-command.md)
- **Submission Abstract:** [abstract.md](abstract.md)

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
