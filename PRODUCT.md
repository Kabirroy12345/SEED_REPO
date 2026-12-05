# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **SEED Hackathon 2026 Grand Finale Judges:** Connect Chain of Command's MCP server to their own assistant with their own API keys and models (or open the Observatory directly), run five sealed prompts from unrelated domains, inspect how the team answered and proved its claims, and grade responses blind against the team's own single-agent baseline (including David vs. Goliath small open-source network vs. single frontier model).
- **Engineers & Builders Operating Multi-Agent Runs:** Launch and cancel runs directly from the Observatory UI, monitor real-time DAG task waves, SCADG provenance commits, P2P actor envelopes, deterministic + blind audit rejections, rework loops, and workspace file patches/rollbacks, and diagnose failed or degraded runs.

## Product Purpose

Chain of Command (`coc`) solves single-agent failure modes on large, many-sided tasks: forgetting earlier decisions, silently contradicting itself across sections, and filling missing knowledge with confident hallucinations. It dynamically assembles a topic-free team of specialists led by a Lead Architect, coordinates them around a shared Signed Claim-Assumption-Decision Graph (`SCADG`), forces every claim and figure through deterministic (`Stage 3A`) and persuasion-stripped blind (`Stage 3B`) verification gates with bounded rework and Conformal Back-Off, and compiles a single-voice verified answer. Success is measured by one question: **on the same prompt and the same model, does the verified team beat a single agent working alone — with unsupported claims and silent contradictions driven toward zero?**

## Positioning

Unlike opaque single-agent chats or hardcoded domain workflows, Chain of Command pairs **zero-topic-hardcoding dynamic team assembly** with a **live, inspectable epistemic proof graph** — where every reported figure, file quote, Python/SymPy/Z3 calculation, assumption threshold, knowledge gap, rejection ticket, workspace patch diff, and randomized symmetric blind A/B grading result is auditable end to end.

## Operating Context

- Served locally via `coc ui` or `coc serve --ui-port <port>` using Starlette + SSE (`/api/runs/{id}/stream`) backed by per-run SQLite WAL persistence (`RunStore`).
- Used during timed 60–90 second hackathon judge evaluations and live multi-agent debugging sessions across desktop, laptop, and narrow viewports.
- Core workflows:
  1. Launch or cancel Team, Baseline, or head-to-head A/B runs directly from the UI (with prompt, BYOK provider/model/profile, optional workspace path).
  2. Triage runs in the archive, immediately read the prompt and rendered final answer, and trace any claim or number directly to its backing prompt fact, file excerpt, or Python/SymPy/Z3 sandbox output.
  3. Inspect live and post-mortem orchestration: Command DAG task waves, Epistemic Provenance Graph (`SCADG`), Peer-to-Peer actor mailbox envelopes, Stage 3A/3B rejection tickets, Conformal Back-Off actions, and workspace patch diffs/backups.
  4. Conduct genuine randomized Blind A/B grading comparing Team vs. Single-Agent Baseline on the same prompt before revealing identities and symmetric prose-audit metrics.

## Capabilities and Constraints

- **Frontend Stack:** Zero-build vanilla HTML, CSS, and ES Modules served directly from `src/chain_of_command/observatory/static/` by Starlette (avoid Vite/Node build dependencies unless strictly necessary; replace the existing Observatory implementation directly on `main`).
- **Offline-First Default:** Zero outbound network calls at runtime unless the user configures a remote LLM endpoint or explicitly enables opt-in web search. Any typography assets must be self-hosted locally or system-safe with zero runtime CDN calls.
- **Run Launch & Cancellation from UI:** The Observatory supports launching and cancelling runs directly from the UI (via dependency-injected server hooks or updated architecture boundaries while respecting workspace path jails and per-run isolation).
- **Zero Topic Hardcoding:** All views, labels, and filters must work identically across arbitrary unseen domains (clinical trials, municipal budgets, distributed outages, legal contracts, supply-chain logistics, etc.).
- **Strict Per-Run & Workspace Safety:** Concurrent runs never share state; workspace operations stay strictly jailed inside configured `workspace_root`; workspace patches support backup inspection and rollback.
- **Blind Grading Integrity:** Blind A/B evaluation must randomize A/B slot assignment per comparison, scrub internal agent/markup fingerprints cleanly without corrupting numbers, and withhold Team vs. Baseline attribution until explicit Reveal.

## Brand Commitments

- **Product Name:** Chain of Command (`coc`) — Observatory.
- **User-Pinned Study References:** Study and learn structural, typographic, and archival-craft principles from **Fonts In Use** (`fontsinuse.com`) and the **SVA Milton Glaser Design Study Center and Archives** (`archives.sva.edu`) — aiming for refined, authored editorial clarity rather than generic developer-dashboard boilerplate.

## Evidence on Hand

- Live SQLite `RunStore` telemetry in `.coc/e2e-data/coc.db` containing 14 real runs across Team, Single-Agent Baseline, `world1_clinical`, `world3_outage`, `world4_contract`, `world5_supply_chain`, adversarial hallucination-bait prompts, workspace patch/rollback runs (`run_8e2d802e11a3`), and 4 deterministic fault-injection runs (`fault_1`–`fault_4`).
- Full architectural specification at `docs/superpowers/specs/2026-11-24-chain-of-command-design.md` and implementation plan at `docs/superpowers/plans/2026-12-01-chain-of-command.md`.
- Baseline Impeccable critique snapshot at `.impeccable/critique/2026-12-02T08-47-27Z__src-chain-of-command-observatory-static-index-html.md` (`11/40`, documenting every defect the rebuild replaces).

## Product Principles

1. **Answer & Proof First:** A judge or engineer should grasp the question, read the answer, and click straight to any figure's verifiable evidence within seconds — never hunt behind raw JSON dumps.
2. **Epistemic Honesty Over Visual Polish:** Never silently truncate data (such as hidden nodes or clipped run IDs), never misrepresent finished runs as live, and always surface failures, assumptions, and knowledge gaps explicitly.
3. **Every Identifier Is a Live Pivot:** Prompt facts, figures, sandbox proofs, rejection tickets, DAG tasks, and workspace diffs form one cross-linked provenance web, not isolated tabs.
4. **True Scientific Blindness:** Blind A/B grading must protect randomization and hide identities and Team/Baseline labels until the evaluator explicitly reveals them.
5. **Operate with Archival Calm:** High information density stays legible through disciplined hierarchy, clear states, keyboard accessibility, and restraint rather than ornamental chrome.

## Accessibility & Inclusion

- Target **WCAG 2.1 AA** (`≥ 4.5:1` contrast across all text, status badges, and SVG graph elements in every theme), full keyboard operability (WAI-ARIA tabs, focusable graph nodes, visible `:focus-visible` rings, skip-to-content navigation), `prefers-reduced-motion` compliance, and usable layouts down to narrow tablet/mobile viewports with `≥ 44px` touch targets.
