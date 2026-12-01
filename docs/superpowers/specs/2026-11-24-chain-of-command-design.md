# Chain of Command — System Design Specification

**Date:** 2026-11-24  
**Event:** SEED Hackathon 2026 (*The Age of Autonomy* — Brief 02: Chain of Command)  
**Target Sprint:** Nov 25 – Dec 2, 2026 (Prototyping) · Dec 3 – Dec 7 (Mentorship) · Dec 9 (Grand Finale)  
**Source Commitments:** `/home/meerpi/Seed/abstract.md` (`/home/meerpi/Seed/abstract.pdf`)

---

## 1. Intent & The Why

A single language model handling a large, multi-part task operates inside one attention window. Over long work it drops earlier constraints, contradicts itself across sections, and fills missing facts in the same confident tone used for verified claims. In the SEED Hackathon 2026 Grand Finale, judges connect each team's MCP server to their own assistant using their own API keys and models, then drive it across **five sealed prompts from unrelated domains**. Every response is graded **blind** against the team's own single-agent baseline, **anything asserted without support is marked against it**, and in the **David vs. Goliath** round a network running on a small open-source model competes against a single agent on a top-tier frontier model.

We are building an ambitious, publication-grade, offline-first multi-agent runtime exposed over the Model Context Protocol (MCP) — paired with a polished live Observatory UI — designed specifically to:
1. Beat a single agent on the same model in blind evaluation across arbitrary unseen domains with zero topic hardcoding.
2. Eliminate silent self-contradictions and drive unsupported claims toward zero without collapsing into timid, unhelpful over-hedging.
3. Let small open-source models (7B–30B MoE / dense open weights on Colab Pro GPUs, hosted vLLM/SGLang, or local GPUs) compete head-to-head against a single frontier model via context quarantine, prefix-cache-optimized parallel execution, deterministic code/constraint offloading, and selective verification.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Same-Model Blind Win:** Outperform our own unhandicapped single-agent baseline on the same model across 5+ unrelated domains.
- **Epistemic Precision Under Asymmetric Penalty:** Near-zero unsupported claims and zero internal contradictions; every kept figure traces to the prompt, local workspace files, standard universal constants, deterministic computation, declared assumption, or opt-in search, and every true gap is explicitly marked with decision-grade conditional bounds.
- **True Dynamic Teamwork:** Adaptive lead planning, on-the-fly topic-free specialist creation, genuine concurrent DAG execution, typed any-to-any peer messaging, and real deterministic + context-blind rejection-and-rework loops with dependency-tracked invalidation.
- **Offline-First Full Local Capability:** Runs 100% offline by default (full local workspace file reading and ownership-locked staged editing, plus sandboxed Python/SymPy/Z3 execution), with opt-in pluggable web search disabled unless explicitly enabled.
- **Hardware-Agnostic & Low-Memory Ready:** Runs smoothly for users with limited hardware (4–6 GB VRAM, CPU-only Ollama/`llama.cpp`, or 8–16 GB system RAM) via a dedicated `LOW_MEM` execution profile and lean <150 MB host RAM footprint — while scaling seamlessly up to Google Colab Pro/Pro+ GPUs (L4 22.5 GB, A100 40/80 GB, H100/G4 via a ready-to-run vLLM/SGLang + `cloudflared` notebook) and hosted cloud APIs (OpenAI, Anthropic, Gemini, OpenRouter, Together, Groq).
- **Judge-Proof MCP Interoperability:** Works seamlessly across MCP protocol versions (`2025-03-26`, `2025-11-25`, `2026-07-28`), both `stdio` and Streamable HTTP transports, sync progress heartbeats and async task handles, and 4-layer universal BYOK routing.
- **Standout Polish & Inspectability:** Clean single-voice final answers for blind grading (zero agent-chatter leakage) paired with structured MCP Resources **and** a polished real-time local Observatory Web UI visualizing the live DAG, Fact-Assumption-Decision Graph, peer messages, code proofs, rejection diffs, and symmetric A/B scorecards.

### Non-Goals
- No hardcoded domain/topic libraries (no prebuilt "medical", "legal", or "finance" agents or rubrics).
- No heavy orchestration frameworks (no LangGraph, CrewAI, or AutoGen) that hide prompt construction, bloat contexts, or degrade small open-source models.
- No multi-tenant SaaS auth, billing, or external hosted database dependencies.
- No reliance on MCP `SEP-2577` deprecated callbacks (Sampling, Roots, Logging) for core operation.

### Anti-Goals (Failure Conditions Even If Code Runs)
- **Negative Multi-Agent Scaling:** Splitting tightly coupled sequential reasoning across chatting agents (causing the -39% to -70.0% degradation documented in Kim et al., arXiv:2512.08296).
- **Rubber-Stamping or Infinite Loops:** Reviewers politely agreeing with persuasive wrong drafts (sycophancy / phantom consensus) or oscillating endlessly on stylistic nitpicks.
- **Authority Transfer:** Downstream workers blindly trusting unverified `PROPOSED` peer outputs simply because they arrive in structured JSON.
- **Frankenstein Synthesis Seams:** Final answers leaking internal agent chatter (*"As Specialist 2 noted..."*), repeating introductions, or introducing newly hallucinated figures during synthesis.
- **Small-Model Collapse:** Forcing rigid mid-thought JSON decoding or multi-thousand-token histories onto 7B–14B models.
- **Workspace Corruption or Unintended Repo Reads:** Parallel workers clobbering each other's file edits, or an unconfigured run accidentally reading our own MCP server source tree.
- **Client Timeouts:** Blocking silently for 90+ seconds and tripping an external MCP assistant's tool timeout.

---

## 3. Constraints

- **Offline-First Default:** Zero external network calls required at runtime unless the user explicitly configures a remote LLM endpoint (e.g., API key or Colab Pro tunnel URL) or enables optional web search (`COC_ENABLE_WEB_SEARCH=true` or per-call toggle).
- **Python & Packaging:** Target Python `>=3.11,<3.14` (default `3.12` via `uv`) to guarantee prebuilt wheel compatibility for `z3-solver`, `sympy`, and `mcp`.
- **Strict Per-Run Isolation:** Concurrent judge prompts must never share in-memory graphs, actor registries, staged file buffers, or Python sandbox temp directories. Every run is isolated by a UUID `run_id`.
- **Workspace Path Security Boundary *(Design Call)*:**
  - If server `--workspace-root <dir>` is configured, ALL file tools (and any per-call `workspace_path`) MUST resolve strictly inside `workspace_root` (canonicalized `Path.resolve()`, rejecting symlinks or `..` escapes).
  - If `--workspace-root` is **not** set, a caller-passed `workspace_path` sets the jail root for that single run.
  - If **neither** `--workspace-root` nor per-call `workspace_path` is provided, **all workspace file tools are disabled** for that run (never defaulting to the server's own CWD so a prompt never inspects our server source repo).
- **Low-Memory & Host Footprint Discipline:**
  - **Zero heavyweight ML dependencies** in the MCP server (no `torch`, `transformers`, or local embedding models loaded in-process; target MCP server idle RSS **< 150 MB**).
  - **Subprocess-only `sympy`/`z3-solver` loading:** heavy symbolic libraries are imported *only* inside short-lived sandbox worker subprocesses and freed immediately upon exit.
  - **SQLite-backed state + LRU eviction:** closed runs are flushed from RAM and served directly from SQLite; sandbox temp dirs are cleaned up immediately after each run.
  - **Opt-in Observatory UI:** headless `stdio` mode runs with zero web-server overhead unless `--ui-port` is enabled.
- **Execution Safety:** Python/SymPy/Z3 execution runs in an isolated subprocess (`python -I`, stripped `env={}`) with wall-clock timeout (default `15s`), CPU limit (`RLIMIT_CPU`), safe virtual-memory ceiling (`RLIMIT_AS`: `1536 MB` in `LOW_MEM`, `2048 MB` otherwise so `libz3.so`/C++ virtual arenas never `SIGABRT` on 64-bit Linux) paired with parent-side `/proc/{pid}/status` `VmRSS` enforcement (`256 MB` in `LOW_MEM`, `512 MB` otherwise), lazy `sympy`/`z3` imports, isolated scratch working directory, read-only copies/access to requested workspace inputs, and blocked network/process-spawn APIs (`socket`, `urllib`, `http.client`, `subprocess`, `os.system`, `os.popen`, `os.spawn*`, `os.exec*`, `os.fork`, `ctypes`, `pty`).
- **Zero Topic Hardcoding:** Every specialist charter, verification checklist, and outline must be synthesized dynamically from the prompt and domain-agnostic cognitive methods.

---

## 4. Approaches Considered & Decision

We evaluated three custom Python MCP architectures:

| Approach | Summary | Trade-Offs |
|---|---|---|
| **A. Veritas / Chain of Command Engine *(Selected)*** | Typed Signed Claim-Assumption-Decision Graph (SCADG) + Live ATMS cascading invalidation + deterministic Python/SymPy/Z3 & collision gates + 3 context-blind MARCH auditors + Conformal Progressive Back-Off + selective SLM micro-voting + Observatory UI. | Highest precision under asymmetric unsupported-claim penalties, surgical minimal-change rework, and strongest David-vs-Goliath ceiling. Larger module count (~9 clean modules), kept reliable on small models by keeping all graph/ATMS/Z3 math in deterministic Python while LLMs emit flat records. |
| **B. Ledger-First Pragmatic Swarm** | Four flat versioned tables + wave-barrier re-audits; no ATMS transitive invalidation and no Z3 solver. | Simpler codebase, but weaker on multi-constraint scheduling/allocation prompts and costlier during rework (re-audits full downstream sections instead of only tainted nodes). |
| **C. MAKER-First Ensemble Swarm** | Extreme micro-decomposition with redundant First-to-Ahead-by-$k$ voting across most tasks. | Strong statistical smoothing on very weak 3B–8B models, but 3x–5x token/latency blowup and over-fragmentation losses on stronger models and open-ended prompts. |

**Decision:** Committed to **Approach A** (with selective MAKER red-flagging + micro-voting borrowed from C *only* on high-leverage gates in SLM mode, and flat delta emission borrowed from B so small models never wrestle with complex graph JSON).

---

## 5. Architecture & Technical Design

### 5.1 High-Level Data & Control Flow

```mermaid
flowchart TD
    Client["External MCP Assistant (Judge / User)"] -->|"stdio or Streamable HTTP + 4-Layer BYOK"| MCP["MCP Server (Tasks + Progress + Resources)"]
    MCP --> Orch["Run Orchestrator (run_id isolated + Anytime Budget Governor)"]
    Orch --> Lead["Lead Architect: Decomposability Gate + Contract-First Planner"]
    Lead -->|"Locks Global Invariants + Dynamic DAG"| Graph["Typed SCADG + Live ATMS + OCC Store (SQLite)"]

    Orch --> Sched["Event-Driven Async DAG Scheduler (Per-Node Verification Barrier)"]
    Sched -->|"Prefix-Cached Shared Header + Scoped Brief"| W1["Specialist 1"]
    Sched -->|"Parallel Concurrent Execution"| W2["Specialist 2"]
    Sched -->|"Parallel Concurrent Execution"| W3["Specialist N"]

    W1 <-->|"Typed Any-to-Any Actor Mailboxes (Hop-Bounded)"| W2
    W2 <-->|"QUERY / CONFLICT / INVALIDATION / REWORK"| W3
    W1 <-->|"Typed Any-to-Any Actor Mailboxes"| W3

    W1 --> Tools["Offline Tool Plane: Workspace Read/Staged-Edit + Python/SymPy/Z3 + Opt-In Web"]
    W2 --> Tools
    W3 --> Tools

    W1 -->|"Flat Delta Commit (OCC + Collision Check)"| Graph
    W2 -->|"Flat Delta Commit (OCC + Collision Check)"| Graph
    W3 -->|"Flat Delta Commit (OCC + Collision Check)"| Graph

    Graph --> Det["Stage 3A: Deterministic Gate (AST Figures/Units + Replay + Constraints + Collisions + Links)"]
    Det -->|"Hard Reject (0% Rubber-Stamp)"| Bus["Control Bus -> Surgical Rework + ATMS Invalidation"]
    Det -->|"Pass"| Blind["Stage 3B: 3 Batched Context-Blind MARCH Auditors (Source, Contradiction/Z3, Epistemic/EVSE)"]
    Blind -->|"Falsification Ticket"| Bus
    Blind -->|"Pass or Bounded Conformal Back-Off"| Approved["Approved SCADG + Verified Staged Patches"]

    Approved --> PatchCommit["Atomic Workspace Patch Apply (Mutex + Backup + Rollback)"]
    Approved --> Synth["Single-Voice Evidence-Locked Synthesizer"]
    Synth --> DeltaGate["Post-Synthesis Deterministic Delta Gate"]
    DeltaGate -->|"Unbacked Figure/Claim -> Surgical Patch"| Synth
    DeltaGate -->|"Verified Clean Answer"| MCP

    Graph -.->|"Live SSE Events + SQLite Snapshot"| Obs["Live Observatory Web UI (Read-Only)"]
    Graph -.->|"Structured Audit URIs"| MCP
```

### 5.2 Repository & Package Structure

```text
/home/meerpi/Seed/
├── docs/superpowers/specs/2026-11-24-chain-of-command-design.md
├── pyproject.toml                   # uv project, Python >=3.11,<3.14, ruff/pytest/ty config
├── Dockerfile & docker-compose.yml  # One-command judge/demo deployment
├── notebooks/
│   └── colab_vllm_server.ipynb      # One-click Colab Pro (L4/A100) vLLM/SGLang + APC + cloudflared server
├── src/chain_of_command/
│   ├── __init__.py
│   ├── cli.py                       # CLI: serve (stdio/http), ui, eval, run
│   ├── config.py                    # Settings, 4-layer BYOK resolver, LOW_MEM / DAVID_SLM / STANDARD profiles, budget caps
│   ├── llm/
│   │   ├── client.py                # Unified async httpx BYOK client (OpenAI/Anthropic/Gemini/vLLM/SGLang/Ollama)
│   │   ├── parser.py                # Think-Free -> Parse-Strict extractor + deterministic JSON/block repair
│   │   └── voting.py                # MAKER red-flagging + selective First-to-Ahead-by-k micro-voting
│   ├── graph/
│   │   ├── models.py                # Pydantic schemas for SCADG nodes, constraints, edges, tickets, tasks, envelopes
│   │   ├── store.py                 # SQLite Run Store + append-only Event Log (per run_id)
│   │   ├── scadg.py                 # OCC commit coordinator, entity-attribute collision index, ATMS cascade
│   │   └── projector.py             # Prefix-cache-ordered prompt builder + 300-700 token scoped Markdown briefs
│   ├── messaging/
│   │   └── bus.py                   # Async Actor Mailboxes, priority queue, hop TTL, pair budgets, cycle check
│   ├── tools/
│   │   ├── workspace.py             # Path-jailed read/search + ownership-locked staged edit + mutex apply/rollback
│   │   ├── sandbox.py               # Hardened subprocess Python + SymPy + Z3 executor (no network, rlimits)
│   │   └── web_search.py            # Opt-in pluggable web_search + web_fetch (off by default; DuckDuckGo/SearXNG/Tavily/Brave)
│   ├── agents/
│   │   ├── constitution.py          # Fixed ~200-token Epistemic Constitution + 5 domain-agnostic Meta-Skills
│   │   ├── lead.py                  # Decomposability Gate + Contract-First Planner + Dynamic Specialist Compiler
│   │   ├── specialist.py            # Context-quarantined worker actor (tool loop + P2P + flat delta emission)
│   │   ├── det_gate.py              # Stage 3A Deterministic Gate (AST figures/units/constants + replay + collisions)
│   │   ├── auditors.py              # Stage 3B 3 Batched Context-Blind MARCH Auditors + Trace Inversion + EVSE
│   │   ├── synthesizer.py           # Evidence-Locked Single-Voice Synthesizer + Post-Synthesis Delta Gate
│   │   └── baseline.py              # Fair, unhandicapped Single-Agent Baseline runner (same model & tools)
│   ├── scheduler/
│   │   ├── dag.py                   # Event-driven async DAG scheduler (per-node verification barrier + DyFlow)
│   │   ├── loop_control.py          # Monotonic defect latching, rollback, global cascade cap, Conformal Back-Off
│   │   ├── budget.py                # Anytime wall-clock & LLM-call budget governor
│   │   └── orchestrator.py          # Top-level run lifecycle coordinator + progress event emitter
│   ├── mcp_server/
│   │   └── server.py                # FastMCP server (stdio + Streamable HTTP, Tasks, Progress, Resources, BYOK)
│   └── observatory/
│       ├── app.py                   # Starlette/FastAPI read-only server + SSE live stream + REST API
│       └── static/                  # Polished self-contained HTML/CSS/ESM live DAG, SCADG, P2P & Eval UI
├── eval/
│   ├── worlds/                      # 5 unrelated benchmark prompts + isolated workspace fixtures + rubrics
│   ├── fault_injection/             # Deterministic tests with planted bad figures, contradictions & gaps
│   └── runner.py                    # Automated Same-Model Blind Pairwise + David-vs-Goliath harness
└── tests/                           # Fast unit + integration + MCP protocol test suite
```

---

### 5.3 Core Data Schemas & State Machines

#### A. Signed Claim-Assumption-Decision Graph (SCADG) *(Updated via Builder Check)*
Workers emit compact flat records referencing node IDs (`@P1`, `@E2`, `@D1`), and deterministic Python compiles and checks the SCADG:

- **7 Typed Records (6 Core Nodes + Lightweight Constraint Record):**
  1. `PROMPT_FACT` (`P#`): `{id, quote, span_start, span_end, immutable: true}`
  2. `EVIDENCE` (`E#`): `{id, source_type: "FILE" | "PYTHON_SANDBOX" | "Z3_SOLVER" | "WEB_SEARCH", locator, quote_or_stdout, code, code_hash, verified: true}`
  3. `FIGURE` (`F#`): `{id, entity, metric, value, raw_text, unit, denominator, time_scope, origin: "PROMPT" | "FILE" | "COMPUTED" | "WEB" | "ASSUMPTION" | "STANDARD_CONSTANT", source_ids[], status}`
     - *`STANDARD_CONSTANT` (Design Call):* Deterministic built-in whitelist of universal math/SI/calendar constants (e.g., `365 days/year`, `60 min/hr`, `100%`, `z=1.96`, `π`, SI scale factors) so offline runs never falsely reject universal unit/math constants.
  4. `ASSUMPTION` (`A#`): `{id, statement, parameter_name, assumed_value_or_range, sensitivity_threshold, owner_agent, status}`
  5. `CLAIM` (`C#`): `{id, text, epistemic_tier: "PROMPT_FACT" | "SOURCE_VERIFIED" | "COMPUTED" | "DERIVED" | "PARAMETRIC_PROPOSED" | "PARAMETRIC_VERIFIED" | "EXPLICIT_ASSUMPTION" | "KNOWLEDGE_GAP", supported_by[], status, owner_agent}`
     - *Offline Parametric Path (Design Call):* General domain statements relying on model knowledge (without prompt/file/code sources) enter as `PARAMETRIC_PROPOSED`. Stage 3A allows them through to Stage 3B **only if they contain zero unsourced specific empirical figures/dates/statistics** (any unsourced number STILL hard-fails Stage 3A!). Stage 3B's closed-book EVSE probe promotes `3/3`-consistent domain fundamentals to `PARAMETRIC_VERIFIED` and rejects or backs off anything showing variance or ungrounded specificity. Qualitative `DERIVED` claims must link `supported_by` to valid `PROMPT_FACT`, `EVIDENCE`, `ASSUMPTION`, or `PARAMETRIC_VERIFIED` IDs verified via blind entailment.
  6. `DECISION` (`D#`): `{id, action, rationale_ids[], depends_on[], conditional_on[], owner_agent, status}`
  7. `CONSTRAINT` (`K#`) *(Design Call)*: `{id, description, expression_py, bound_keys[], owner_agent, status}` — optional lightweight executable Python/SymPy assertion emitted by Lead (Global Invariants, e.g., `total_budget <= 2_000_000`) or Specialists, evaluated deterministically in Stage 3A without requiring small models to write raw Z3 SMT syntax upfront.

- **Node Statuses:** `PROPOSED`, `VERIFIED`, `DISPUTED`, `STALE`, `BACKED_OFF`, `REJECTED`, `SUPERSEDED`.
- **5 Typed Directed Edges:** `SUPPORTS (+)`, `DEPENDS_ON` (ATMS lineage), `CONTRADICTS (-)` (attack), `SUPERSEDES` (version history), `CONDITIONAL_ON` (transparent branch binding to an assumption, knowledge gap, or unresolved trade-off).

#### B. DAG Cadence, Conflict Arbitration & ATMS Cascade Rules *(Updated via Builder Check — Design Calls)*
1. **Per-Node Verification Barrier (No Speculative Unverified Execution):** Downstream DAG task `B` (`depends_on: [A]`) waits until parent `A` clears Stage 3A + local Stage 3B (`VERIFIED` or `BACKED_OFF`). This eliminates Authority Transfer (*laundering guesses into facts*) and eliminates mid-flight task cancellation races, while independent branches still execute concurrently in parallel!
2. **Two-Tier Contradiction Detection:**
   - *Incremental OCC Commit Check (0 LLM calls):* Every committed `FIGURE` indexes on normalized `(canonical_entity, canonical_metric, time_scope)` with unit normalization. Disjoint parallel deltas auto-merge cleanly even when the store version incremented while a worker was running (never thrashing on mere version bumps); conflicts trigger only when a referenced dependency mutated since `expected_version` or a semantic/`(canonical_entity, canonical_metric, time_scope)` collision occurs, inserting a `CONTRADICTS (-)` edge and emitting `FLAG_CONFLICT` envelopes.
   - *Per-Wave & Pre-Synthesis Cross-Specialist Barrier Audit:* After each parallel wave of siblings clears local Stage 3A/3B audits (before unlocking downstream waves that depend on them) and again prior to synthesis, the Python/Z3-backed Contradiction Auditor inspects cross-specialist `CLAIM`, `DECISION`, and `CONSTRAINT` sets so conflicts are resolved before downstream nodes burn LLM calls on stale premises.
3. **Conflict Arbitration Hierarchy:**
   - First apply deterministic **Provenance Priority**: `PROMPT_FACT > FILE_VERIFIED / COMPUTED > WEB_VERIFIED > PARAMETRIC_VERIFIED > ASSUMPTION`. Lower-tier colliding nodes are automatically rejected in favor of higher-tier evidence.
   - For **equal-tier collisions** (e.g., two parallel specialists choosing conflicting assumptions or recommendations), `FLAG_CONFLICT` notifies both owners and routes to **centralized adjudication** by the Contradiction Auditor / Lead: either pick one consistent basis (sending a `REWORK_TICKET` to the other) OR preserve both transparently as `CONDITIONAL_ON` branches if it represents a genuine domain trade-off.
4. **Separate Defect vs. ATMS Cascade Budgets + Unresolved Contradiction Fallback:**
   - Each node gets `R_max = 2` rework cycles for its *own* audit defects.
   - When an upstream revision triggers an ATMS `STALE` invalidation on innocent downstream nodes, those downstream re-runs do **NOT** burn the downstream node's `R_max`; instead, the run enforces a **global cascade cap (`C_max = 2` cascade waves per run)** to strictly bound multi-hop propagation.
   - If an equal-tier `CONTRADICTION` still survives after `R_max`/`C_max`, Conformal Back-Off retains **both competing positions transparently as `CONDITIONAL_ON` alternatives** (explicitly stating the conflicting premise) rather than suppressing either side or oscillating.

#### C. Async Actor Mailbox Bus (Any-to-Any Peer Messaging)
- Every active agent (`lead`, `spec_<id>`, `auditor_*`, `synthesizer`) registers an `asyncio.PriorityQueue` mailbox in the run's `MessageBus`.
- **Typed Envelope:** `{msg_id, run_id, from_agent, to_agent, intent, priority, ref_node_ids[], payload, hop_count, max_hops=2, created_at}`.
- **Priority Order:** `1: INVALIDATION`, `2: FLAG_CONFLICT`, `3: REWORK_TICKET`, `4: SHARE_CONSTRAINT`, `5: QUERY_PEER / ANSWER_PEER`, `6: ESCALATE_LEAD`.
- **Storm, Staggered-Exit & Deadlock Safeguards:** Hop cap `<= 2`, max `3` exchanges per `(agent_a, agent_b)` pair per phase, cycle detection on wait-for edges, immutable SQLite + SSE logging. In `LOW_MEM` (`concurrency == 1`), `query_peer` is auto-disabled (no peer is concurrently live; non-blocking async mailbox signals like `FLAG_CONFLICT`/`INVALIDATION` remain active). In parallel modes, `query_peer` checks `SCADG` first for an already-committed answer (0ms fast-path), returns immediately without waiting if the target peer has already exited, and caps live waits at `4s` before falling back cleanly to a declared `ASSUMPTION` or `ESCALATE_LEAD`.

---

### 5.4 Prefix-Cache-Aware Prompting, Lead Planning & Concurrent DAG

#### Prefix-Cache-Ordered Prompt Assembly *(Systems-Level Multiplier)*
To unlock **vLLM Automatic Prefix Caching (APC)**, **SGLang RadixAttention**, and cloud provider prompt caching (Anthropic/OpenAI/Gemini), `graph/projector.py` strictly orders every LLM call as:
1. **`[STATIC PREFIX A]`** Fixed ~200-token Epistemic Constitution (byte-identical across all runs).
2. **`[STATIC PREFIX B]`** User prompt + compact `PROMPT_FACT` index pointers (`@P1: key=value [L3]` — never re-quoting full prompt sentences verbatim) + locked `Global Invariants`. Computed once per run and frozen byte-identically across all specialists, auditors, and micro-votes inside a run (never trimmed per-worker, preserving KV-cache hits).
3. **`[DYNAMIC SUFFIX]`** Role contract + token-budgeted scoped SCADG brief for this specific node (`500–700` tokens in `LOW_MEM`, `700–900` in `DAVID_SLM`, `<= 1,200` in `STANDARD`), budgeted independently from the frozen static prefix.

This guarantees ~70%–85% KV-cache reuse across parallel waves and verification calls — giving multi-fold TTFT and throughput speedups on Colab Pro L4/A100 GPUs and hosted APIs!

#### Adaptive Decomposability Gate + 3-Layer Specialist Compilation
1. **Prompt & Workspace Intake:** Extract immutable `PROMPT_FACT` spans (`P1..Pn`) and (when workspace tools are active) a compact directory tree summary.
2. **Decomposability Scoring:** Split loosely coupled facets into concurrent DAG branches (+80.8% gain regime); keep tightly coupled sequential chains unified inside one specialist with internal Python checkpointing (avoiding the -39% to -70.0% sequential penalty and tool-heavy multi-agent overhead).
3. **3-Layer Specialist Compilation (Zero Hardcoded Topics, Zero Theatrical Personas):**
   - **Layer 1:** Minimal Epistemic Constitution (fixed).
   - **Layer 2:** 5 Domain-Agnostic Cognitive Meta-Skills (`quantitative_modeler`, `constraint_verifier`, `causal_risk_analyst`, `rule_compliance_mapper`, `tradeoff_architect`).
   - **Layer 3:** Dynamically compiled Specialist Contract per sealed prompt: owned sub-questions, **explicit forbidden-overlap list**, prompt-derived Verification Checklist, file-edit ownership globs (if editing), and scoped SCADG brief.

---

### 5.5 Two-Stage Verification Loop, Bounded Rework & Conformal Back-Off

#### Stage 3A: Deterministic Gate (0 LLM Calls, 0% Rubber-Stamping)
1. **Regex/AST Numeric, Unit, Equivalence & URL Extractor (`det_gate.py`):** Extracts every empirical number, percentage, currency, ratio, date, and URL in draft prose while deterministically excluding structural/identifier tokens (`Phase 1`, `Step 3`, `Section 2.1`, `Option 2`, numbered list markers, `HTTP 503`, `ISO 27001`, `RFC 9110`, `Q1–Q4`, semver `v2.1`, ordinals `first–tenth`) and bare small enumerative counts (`<= 12` modifying structural nouns like `steps`/`risks`/`options`/`phases`, never domain measurements or entity counts). Normalizes word-numbers, scale suffixes (`1.2M` ↔ `1,200,000`, `fourteen percent` ↔ `14%` ↔ `0.14`), and display rounding (`14.3%` matching `COMPUTED` `14.285714%` within half-ULP of the displayed decimal precision, plus `~`/`approx` qualifiers) before matching. Every remaining extracted quantity must match a registered `FIGURE` node with origin `PROMPT`, `FILE`, `COMPUTED`, `WEB`, `STANDARD_CONSTANT`, or declared `ASSUMPTION` — with matching unit and denominator; any cited URL must trace directly to `PROMPT_FACT` or a tool-logged `WEB_SEARCH` `EVIDENCE` record from this run (catching fabricated citations cold). Any unbacked number or unverified URL emits an immediate deterministic `UNSOURCED_FIGURE` rejection ticket.
2. **Batched Evidence Replay & Constraint Check:** Deterministically re-verifies `COMPUTED` figures against logged sandbox `EVIDENCE` outputs and evaluates all active SCADG `CONSTRAINT` Python/SymPy assertions in a **single batched subprocess call** (lazy-importing `sympy`/`z3` only when referenced), emitting exact counter-examples on failure.
3. **Link, Collision & Thought-Hesitation Gate:** Checks valid `supported_by` IDs on all `CLAIM` nodes (rejecting unlinked non-parametric claims and rejecting any `PARAMETRIC_PROPOSED` claim containing unsourced specific figures), converts any SCADG `(entity, metric, time_scope)` collisions into deterministic `CONTRADICTION` tickets, and — when a reasoning model emits `<think>` blocks or `logprobs` — runs a **Thought-vs-Output Hesitation Scanner** flagging claims whose `<think>` trace expresses explicit uncertainty/guessing without an `ASSUMPTION` or `KNOWLEDGE_GAP` marker.

#### Stage 3B: Three Batched Context-Blind MARCH Auditors
Auditors run **batched per specialist submission** (not one call per atomic claim!) and NEVER see the worker's identity, persuasive narrative, or confidence framing — ONLY stripped `(cited_evidence_spans, atomic_claims_and_figures, relevant_scadg_slice)`:
1. **Source & Numeric Auditor:** Verifies strict entailment between cited `PROMPT_FACT`/`EVIDENCE` spans and each claim/figure (catching subtle entity swaps, out-of-scope extrapolations, and ratio-denominator mismatches).
2. **Cross-Step Contradiction Auditor (Python/Z3-Backed):** Audits peer `CLAIM`/`DECISION` pairs across specialists and can write + run a targeted Z3/Python constraint script inside the sandbox to prove cross-section numerical/timeline/budget infeasibility (`unsat`).
3. **Epistemic Falsifier (Trace Inversion + Top-K Closed-Book EVSE Probe):**
   - Runs **Trace Inversion** on each specialist's conclusion to detect silent premise shifts or unanswerable sub-questions papered over as answered.
   - In offline mode, runs a tiny, **prompt-free (`thinking_mode="off"`, `max_tokens=128`, no `[STATIC PREFIX B]`) 3-sample blind consistency probe** (Evidential Semantic Entropy proxy) on up to the **top-K (`K=8` default) highest-centrality `PARAMETRIC_PROPOSED` claims** per run so user-prompt phrasing cannot bias the closed-book test: `3/3` agreement on established domain principles promotes to `PARAMETRIC_VERIFIED`; any disagreement rejects/backs off.

#### Rejection Contract, Monotonic Latching & Bounded Conformal Back-Off *(Updated via Builder Check)*
- **Falsification-Proof Rejection Contract:** Tickets missing `(target_node_id, defect_class, concrete_evidence_or_missing_link, required_fix)` are dropped by runtime (eliminating DEFECTBED style false alarms).
- **Monotonic Defect Vector & Rollback:** Track `D = (unsourced_figures, contradictions, unsupported_claims)` + best-so-far snapshot. If a rework cycle fails to strictly reduce `sum(D)` or regresses a cleared item, rollback to best-so-far and trigger **Conformal Progressive Back-Off**.
- **Bounded Conformal Back-Off *(Design Call)*:** Deterministically triggered and strictly capped at **1 targeted LLM micro-call** (immediately re-checked by Stage 3A!) to:
  1. Strip unsourced precision while preserving valid derivable structure; OR
  2. Convert required numeric parameters into declared `ASSUMPTION` nodes with a sandbox-executed Python sensitivity threshold; OR
  3. Convert unverifiable external facts into `KNOWLEDGE_GAP` nodes naming the exact missing fact and single fastest verification action; OR
  4. Surface unresolved equal-tier contradictions as transparent `CONDITIONAL_ON` branches.
  - *Pure-Deterministic Safety Net:* If that 1 micro-call STILL fails Stage 3A, pure Python strips the offending unbacked sentence/figure or inserts a structured `[KNOWLEDGE_GAP]` record directly — mathematically guaranteeing termination.

---

### 5.6 Offline-First Workspace Tools, Staged Editing & Opt-In Web Search

- **Read/Inspect Tools (Concurrent Safe):** `list_files`, `read_file` (line ranges + SHA-256 hashes logged as `FILE_VERIFIED` `EVIDENCE`), `search_files`, strictly path-jailed per §3.
- **Ownership-Locked Staged Editing + Atomic Apply/Rollback *(Design Call)*:**
  - Lead assigns non-overlapping file ownership globs per specialist (or sequences edits to shared files via DAG dependency edges).
  - Workers write ONLY to `run_id`'s isolated staging patch store (`stage_file_edit`). Reviewers audit staged diffs and can execute tests/checks against a temp overlay copy in the sandbox.
  - Once verified, `PatchCommit` acquires a **per-canonical-workspace async mutex**, saves pre-edit backups in the Run Store, and applies approved patches atomically to disk when `apply_patches=true` (**default `true`** so judge assistants get full file-editing capability out of the box; callers can pass `apply_patches=false` to stage-only). Exposes `rollback_patches(run_id)` over MCP to revert any run's file edits cleanly.
  - `eval/runner.py` ALWAYS clones workspace fixtures into isolated temporary directories per run so Team and Baseline never share or mutate each other's files.
- **Python / SymPy / Z3 Sandbox:** Isolated `python -I` subprocess (stripped `env={}` so host API keys never leak) with lazy `sympy`/`z3-solver` imports, batched multi-check execution, blocked network and process-spawn APIs (`socket`, `urllib`, `http.client`, `subprocess`, `os.system`, `os.popen`, `os.spawn*`, `os.exec*`, `os.fork`, `ctypes`, `pty`), `15s` timeout, `RLIMIT_CPU` + safe `RLIMIT_AS` virtual ceiling + `/proc/{pid}/status` `VmRSS` cap, and immutable `(code, stdout, hash)` stored as `EVIDENCE`.
- **Opt-In Web Search & Fetch (`web_search.py`):** Disabled by default; enabled via `COC_ENABLE_WEB_SEARCH=true` or per-call flag. Provides both `web_search` and `web_fetch` (clean page excerpt retrieval so truncated snippets don't hide denominators/dates), automatically recording URL, timestamp, SHA-256 hash, and verbatim quote into immutable `EVIDENCE` (`@E#`) nodes before returning text to the specialist.

---

### 5.7 Single-Voice Synthesis & Post-Synthesis Deterministic Delta Gate

1. **Outline Compilation:** Synthesizer receives ONLY `VERIFIED`, `PARAMETRIC_VERIFIED`, `EXPLICIT_ASSUMPTION`, `CONDITIONAL_ON`, and `KNOWLEDGE_GAP` nodes (zero raw transcripts, zero rejected drafts, zero internal agent names).
2. **Single-Voice Drafting:** Produces one clean, domain-native, blind-grading-ready response — decisive on grounded/computed conclusions, transparent on assumptions + sensitivity thresholds, surgical on open gaps.
3. **Post-Synthesis Deterministic Delta Gate:** Runs `det_gate.py` on the *finished prose* against the Approved SCADG; any newly invented number or unmapped factual claim triggers a single targeted surgical patch pass (re-checked deterministically) before returning to the MCP client.

---

### 5.8 Adaptive Execution Profiles: `LOW_MEM`, `DAVID_SLM` & `STANDARD` (Local Edge to Colab Pro)

Our runtime adapts automatically to the user's hardware and endpoint (overridable via `profile="low_mem" | "slm" | "standard"` or `COC_PROFILE`) so **both constrained local machines and cloud/Colab Pro GPUs run reliably without OOMs or timeouts**:

| Parameter | `LOW_MEM` *(4–6 GB VRAM / CPU / Localhost)* | `DAVID_SLM` *(Colab Pro L4/A100 / Hosted Open Weights)* | `STANDARD` *(Frontier Cloud APIs)* |
|---|---|---|---|
| **Auto-Detect Trigger** | Localhost Ollama/`llama.cpp` (`127.0.0.1` / `:11434` / `:8080`) or `profile="low_mem"` | Remote open-weight small models (`<=32B`, Colab tunnel, vLLM/SGLang) or `profile="slm"` | Frontier cloud APIs (OpenAI, Anthropic, Gemini) or `profile="standard"` |
| **LLM Concurrency** | **`1`** *(zero parallel KV-cache multiplication in VRAM!)* | `4–6` *(continuous batching + APC)* | `6` |
| **Dynamic Suffix / Output Cap** | `<= 700` suffix / `<= 1,536` reasoning (`512` strict) output tokens | `<= 900` suffix / `<= 2,048` reasoning (`512` strict) output tokens | `<= 1,200` suffix / `<= 2,560` output tokens |
| **Stage 3A Deterministic Gate** | **100% Full** *(AST figures/units + collisions + Python/SymPy/Z3)* | **100% Full** | **100% Full** |
| **Stage 3B Blind Audit** | **Merged 1-call batched blind audit** per specialist *(saves ~60% calls)* | **3 separate orthogonal blind auditors** (batched per specialist) | **3 separate orthogonal blind auditors** (batched per specialist) |
| **MAKER Micro-Voting** | Off *(relies on Stage 3A + Python/Z3 + rework)* | On for Lead DAG + borderline verdicts (`k=2`, max 5) | Off by default |
| **Closed-Book EVSE Cap** | Top `K=3` highest-centrality parametric claims | Top `K=8` parametric claims | Top `K=8` parametric claims |
| **Anytime Budget Target** | `max_llm_calls=28`, `time_budget_sec=180` *(typical run: ~12–22 calls)* | `max_llm_calls=80`, `time_budget_sec=300` | `max_llm_calls=80`, `time_budget_sec=300` |

- **Shared Small-Model Armor (`LOW_MEM` & `DAVID_SLM`):**
  1. **Think-Free → Parse-Strict Decoupling & Thinking-Budget Control:** Per-call `thinking_mode` (`"default" | "low" | "off"`) passes provider-native toggles (vLLM/SGLang `chat_template_kwargs={"enable_thinking": False}`, Ollama `think: false`, Anthropic/Gemini thinking budgets) so strict extraction, JSON repair, and EVSE probes never burn output tokens inside `<think>`. Specialist/Lead turns keep thinking enabled with headroom (preserving `<think>` Hesitation Scanning) and trigger a cheap `thinking_mode="off"` parse-repair follow-up if truncated before JSON emission.
  2. **Mandatory Code Offloading:** Every arithmetic expression, table sum, and constraint goes through the Python/SymPy/Z3 sandbox.
  3. **MAKER Red-Flagging:** Discard rambling (>2.5x expected length) or unparseable candidates automatically before committing to SCADG.
- **One-Click Colab Pro Serving (`notebooks/colab_vllm_server.ipynb`):**
  - Launches **vLLM** (or **SGLang**) OpenAI-compatible server on Colab Pro L4 (22.5 GB w/ `--kv-cache-dtype fp8`) or A100 (40/80 GB) with `--enable-prefix-caching` and zero-signup `cloudflared` tunnel, supporting comparable open-weight families (**Qwen3/3.5 8B–27B / MoE**, **Phi-4 14B**, **Gemma 4**, **Llama-3.1/3.3-8B**, **gpt-oss-20b**).
- **Anytime Budget Governor (`scheduler/budget.py`):** When 80% of the active profile's call or time budget is consumed, gracefully skips optional voting and low-centrality EVSE checks while **always** preserving Stage 3A deterministic gates and the Post-Synthesis Delta Audit.

---

### 5.9 MCP Server Specification, Universal BYOK & Symmetric Comparison

- **Transports & Version Compatibility:** Official Python MCP SDK (`FastMCP`), supporting **both `stdio` and Stateless Streamable HTTP** with `auto` negotiation across `2025-03-26`, `2025-11-25`, and `2026-07-28`. All state lives in stdlib `sqlite3` (WAL mode) keyed by `run_id` (zero dependency on `SEP-2577` deprecated Sampling/Roots/Logging or sticky session state). Streamable HTTP wraps the ASGI app in a Starlette middleware that extracts `X-LLM-*` headers into a `contextvars.ContextVar` so tool handlers read per-request HTTP BYOK reliably alongside JSON-RPC `_meta`.
- **4-Layer Universal BYOK Precedence:**
  1. Per-request MCP `_meta` / HTTP headers (`X-LLM-Provider`, `X-LLM-Model`, `X-LLM-API-Key`, `X-LLM-Base-URL`)
  2. Per-call tool arguments (`model`, `provider`, `base_url`, `profile`, `enable_web_search`, `workspace_path`, `apply_patches`)
  3. Runtime `configure_model(...)` MCP tool
  4. Environment variables (`COC_LLM_PROVIDER`, `COC_LLM_MODEL`, `COC_LLM_BASE_URL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OLLAMA_HOST`)
- **MCP Tools:**
  - `solve_task(prompt, workspace_path?, apply_patches=true, profile?, enable_web_search=false, model_override?, blind_output=true)`: Full multi-agent execution streaming `ctx.report_progress(...)` heartbeats; returns pure single-voice prose when `blind_output=true`.
  - `start_task(...)`, `get_task_status(run_id)`, `get_task_result(run_id)`, `cancel_task(run_id)`: Durable async handles (+ native MCP Tasks extension).
  - `rollback_patches(run_id)`: Restores pre-edit workspace backups atomically.
  - `configure_model(provider, model, api_key?, base_url?, profile?, enable_web_search?)`: Zero-restart BYOK switching (including pasting a fresh Colab `trycloudflare.com/v1` URL!).
  - `run_baseline(prompt, workspace_path?, apply_patches=true, enable_web_search=false, model_override?)`: Fair, unhandicapped single-agent baseline with identical model & tools.
  - `compare_runs(team_run_id, baseline_run_id, judge_model?)` *(Updated via Builder Check — Symmetric Scoring)*: Runs the **exact same post-hoc deterministic prose analyzer** on BOTH final answers (`unbacked_figures_count` vs. shared prompt facts & each run's own tool/sandbox logs, explicit gap/assumption markers, latency, LLM calls, tokens, patch status) — never mixing Team's internal SCADG metrics with raw Baseline prose! Optionally runs an anonymized randomized A/B **Blind Judge** when `judge_model` is provided.
- **MCP Resources:** `chain://runs`, `chain://runs/{id}/summary`, `chain://runs/{id}/graph`, `chain://runs/{id}/messages`, `chain://runs/{id}/audit`, `chain://runs/{id}/patches`.

---

### 5.10 Live Observatory Web UI

Served optionally via `coc serve --ui-port 8765` (Starlette/FastAPI + SSE `/api/runs/{id}/stream` + zero-build-dependency vanilla HTML/CSS/ESM frontend):
1. **Command DAG View:** Live parallel specialist lanes, verification barriers, rework loops, and ATMS `STALE` cascades.
2. **SCADG Graph Explorer:** Interactive node/edge graph color-coded by epistemic tier (`PROMPT_FACT`, `FILE/COMPUTED`, `PARAMETRIC_VERIFIED`, `ASSUMPTION`, `KNOWLEDGE_GAP`, `CONTRADICTED`) with clickable provenance & Python/Z3 proof panels.
3. **Peer-to-Peer Comms Stream:** Filterable timeline of every direct agent-to-agent message envelope.
4. **Verification & Rework Diff Inspector:** Stage 3A deterministic catches, Stage 3B blind-auditor tickets, rework diffs, Conformal Back-Off actions, and Post-Synthesis Delta audit.
5. **Symmetric Blind A/B & David-vs-Goliath Scorecard:** Anonymized randomized A/B comparison view + symmetric deterministic & blind-judge metrics.

---

### 5.11 Verification, Fault-Injection & 5-World Evaluation Plan

1. **Automated Unit & Integration Tests (`tests/`):** SCADG OCC collisions, ATMS cascading invalidation + `C_max` cap, `STANDARD_CONSTANT` & `PARAMETRIC_PROPOSED` Stage 3A→3B flow, AST unit/denominator/URL/format-equivalence traps, `<think>` hesitation scanner, Python/SymPy/Z3 sandbox isolation & `RLIMIT_AS` caps, `LOW_MEM` profile auto-detection & merged blind audit budget compliance, host RSS/lazy-import verification (zero in-process `sympy`/`z3` imports), monotonic rework rollback + bounded Conformal Back-Off, workspace path-jailing + mutex apply/rollback, prefix-cache prompt ordering, and MCP `stdio` + Streamable HTTP integration tests.
2. **Adversarial Fault-Injection Suite (`eval/fault_injection/`):** Seeded bad figures, cross-branch numeric contradictions, silent arithmetic errors, and unanswerable factual traps confirming high catch rates and bounded zero-loop convergence.
3. **5-World Blind Benchmark & David-vs-Goliath Suite (`eval/worlds/`):** Five unrelated multi-sided domains with isolated cloned workspace fixtures (Clinical Trial Protocol, Municipal Budget Crisis, Distributed Systems Outage & Redesign, Cross-Border Regulatory Compliance, Multi-Depot Supply-Chain Operations), evaluating Same-Model Team vs. Baseline and David (Colab Pro open-weights) vs. Goliath (Frontier Single Agent) via anonymized randomized blind judging.

---

## 6. Design Calls Made for Your Review & What Is Left to the Builder

### Design Calls Made (Check These While Reading — Easy to Override)
1. **Offline Parametric Grounding Bridge (Q1):** Added `STANDARD_CONSTANT` origin (deterministic math/SI/calendar whitelist) and `PARAMETRIC_PROPOSED → PARAMETRIC_VERIFIED` claim tier (Stage 3A passes non-numeric domain principles to Stage 3B's 3-sample EVSE probe while still hard-rejecting unsourced figures).
2. **Lightweight Executable `CONSTRAINT` Records & Bounded Back-Off (Q2):** Kept worker emissions flat (small-model safe), added optional Python/SymPy `CONSTRAINT` expressions checked in Stage 3A, made Stage 3B's Contradiction Auditor Python/Z3-backed, and bounded Conformal Back-Off to max 1 Stage-3A-rechecked LLM micro-call with pure-deterministic fallback.
3. **Verification Barriers, Provenance Priority & Separate ATMS Cap (Q3):** Downstream DAG nodes wait for parent verification (no speculative unverified reads); collisions resolve via provenance hierarchy (`PROMPT > FILE/COMPUTED > WEB > PARAMETRIC > ASSUMPTION`) then centralized Auditor/Lead adjudication; ATMS `STALE` re-runs use a separate global cap (`C_max=2`) so innocent downstream nodes don't lose their `R_max=2` budget; unresolved equal-tier contradictions surface transparently as `CONDITIONAL_ON` branches.
4. **Workspace Boundary & Auto-Apply with Rollback (Q4):** `--workspace-root` jails all file tools; if unset, caller `workspace_path` sets the run jail; if neither is set, file tools stay disabled. Verified patches auto-apply to disk by default (`apply_patches=true`) behind a per-workspace mutex with automatic backup and `rollback_patches(run_id)`; eval always clones fixtures.
5. **Three-Tier Hardware-Adaptive Profiles (`LOW_MEM` / `DAVID_SLM` / `STANDARD`) (Q5):** First-class `LOW_MEM` profile for constrained local machines (auto-detected on localhost endpoints: `concurrency=1`, 4k KV-safe briefs, merged 1-call blind audit, `K=3` EVSE, ~12–22 calls/prompt, <150 MB MCP server RAM, subprocess-only `sympy`/`z3`), scaling up seamlessly to `DAVID_SLM` (Colab Pro L4/A100 vLLM/SGLang w/ Prefix Caching + `cloudflared` notebook) and `STANDARD` (frontier cloud APIs) under a configurable Anytime Budget Governor.
6. **Scientifically Symmetric `compare_runs` (Q6):** Deterministic comparison runs the identical post-hoc prose/tool analyzer on both Team and Baseline outputs; semantic pairwise grading uses an anonymized external Blind Judge Model.
7. **Package, Python & UI Defaults:** Package `chain-of-command` (`coc` CLI), Python `>=3.11,<3.14` (`3.12` default via `uv`), zero-build-step Starlette+SSE+ESM Observatory UI, `solve_task` defaulting to `blind_output=true`.

### Explicitly Left to the Builder
- Exact SQLite table DDL, indices, and JSON serialization details in `graph/store.py`.
- Exact prompt templates for Constitution, 5 Meta-Skills, Lead, Auditors, and Synthesizer (respecting prefix-cache ordering, contracts, and token budgets above).
- Exact regex/AST numeric/unit/denominator extractor implementation in `det_gate.py`.
- Exact visual styling, SVG graph layout, and CSS design tokens for the Observatory UI (`observatory/static/`).
- Exact HTTP retry/backoff schedules and provider error mapping in `llm/client.py`.
- Exact pytest fixtures and mock LLM transport for deterministic offline CI tests.
