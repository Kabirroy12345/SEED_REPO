# Chain of Command Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an offline-first, model-agnostic, topic-free multi-agent MCP server (`chain-of-command` / `coc`) with a typed fact-assumption-decision dependency graph, deterministic + context-blind verification loops, small-model test-time compute optimizations, a live Observatory Web UI, and a 5-world blind benchmark suite.

**Architecture:** Dual-View Memory stores immutable prompt facts, tool evidence, structured figures, assumptions, decisions, and executable constraints in a per-run SQLite Signed Claim-Assumption-Decision Graph (`SCADG`) with Optimistic Concurrency Control and ATMS cascading invalidation, while projecting prefix-cache-ordered `<= 700`-token working briefs to concurrent specialists over an async Actor Mailbox bus. Every submission passes deterministic numeric/unit/URL/constraint gates (`Stage 3A`) and three persuasion-stripped blind auditors (`Stage 3B`) with monotonic defect latching and bounded Conformal Progressive Back-Off before single-voice synthesis and post-synthesis diff auditing.

**Tech Stack:** Python `>=3.11,<3.14` (`3.12` via `uv`), `mcp` (`FastMCP`), `pydantic>=2`, `httpx`, stdlib `sqlite3` (WAL mode + `asyncio.to_thread` / serialized lock), `starlette` + `uvicorn`, `sympy` & `z3-solver` (subprocess-only), `pytest` + `pytest-asyncio` + `ruff`.

**Spec:** `docs/superpowers/specs/2026-11-24-chain-of-command-design.md`

---

## Global Constraints

- **Python & Packaging:** Python `>=3.11,<3.14` (pin `3.12` in `.python-version` via `uv`); package `chain-of-command`, CLI `coc`.
- **Offline-First Default:** Zero external network calls unless a remote LLM `base_url`/API key is configured or `enable_web_search=true` (`COC_ENABLE_WEB_SEARCH=true`).
- **Low-Memory Host Discipline:** Zero `torch`, `transformers`, or local embeddings; `sympy` and `z3` must NEVER be imported in the MCP host process (subprocess-only in `tools/sandbox.py`, safe virtual ceiling `RLIMIT_AS=1536MB` in `low_mem` / `2048MB` otherwise so `libz3.so` virtual arenas never `SIGABRT`, paired with parent-side `/proc/{pid}/status` `VmRSS` enforcement at `256MB` in `low_mem` / `512MB` otherwise; idle host RSS `< 150 MB`); closed runs flush to SQLite.
- **Zero Topic Hardcoding:** Zero hardcoded domain personas, topics, or static domain rubrics anywhere in prompts or code.
- **Workspace Jail:** If `--workspace-root` is set, all file operations must resolve strictly inside it; if unset, per-call `workspace_path` sets the run jail; if neither is set, disable all workspace file tools.
- **MCP Spec & Transports:** Support both `stdio` and Streamable HTTP (`2025-03-26`, `2025-11-25`, `2026-07-28`), zero reliance on `SEP-2577` deprecated Sampling/Roots/Logging or sticky session state, `solve_task` defaults to `blind_output=true` and `apply_patches=true`.
- **Bounded Rework & Messaging:** Defaults `R_max=2` defect cycles/node, `C_max=2` ATMS cascade waves/run, `max_hops=2`, max `3` peer exchanges/pair/phase, max `8` dynamic specialists/run, `15s` sandbox timeout, `4s` live `query_peer` timeout (SCADG-first, immediate return if peer exited, auto-disabled when `concurrency == 1`).

## Review Focus

1. **Numeric Format Equivalence vs. Forged URLs (`det_gate.py`, Task 7):** When an agent converts `"$1.2 million"` or `"fourteen percent"` from `@E1` into `"$1,200,000"` or `"14%"`, `det_gate.py` must accept the format-equivalent figure, while hard-rejecting any cited URL not found verbatim in `PROMPT_FACT` or tool-logged `WEB_SEARCH` `EVIDENCE`.
2. **Wait-For Cycles & Deadlocked Peer Queries (`messaging/bus.py`, Task 5):** When Agent A sends `QUERY_PEER` to Agent B while Agent B simultaneously awaits `QUERY_PEER` from Agent A (or Agent B has already exited), the bus must detect the cycle / timeout (`<=12s`) without blocking the DAG scheduler.
3. **Hostile Path Escape & Concurrent Workspace Patch Race (`tools/workspace.py`, Task 6):** Traversal paths (`../../etc/passwd`), out-of-jail symlinks, and two concurrent runs patching the same target file must fail path validation before disk I/O or serialize safely behind the canonical workspace mutex with clean backups and rollback.
4. **Malformed Small-Model Output & Unbalanced `<think>` Hesitation (`llm/parser.py`, Task 2):** Unclosed `<think>` tags, truncated or trailing-comma JSON extraction blocks from 7B–14B models, and confident claims paired with `<think>` hedging (`"I'm guessing ~40%"`) must parse gracefully, trigger MAKER red-flagging cleanly, and surface `HesitationFlag` alerts.
5. **Cancelled / Timed-Out Run Cleanup (`scheduler/orchestrator.py` + `mcp_server/server.py`, Tasks 9 & 11):** Cancelling an async task or hitting the 80% Anytime Budget wall mid-run must cancel active workers, clean temporary sandbox directories, release workspace locks, flush terminal status to SQLite, and still execute final deterministic safety checks on completed outputs.

---

## File Structure

| Path | Responsibility |
|---|---|
| `pyproject.toml`, `.python-version`, `.gitignore` | `uv` project metadata, dependencies, `coc` script, ruff/pytest settings |
| `Dockerfile`, `docker-compose.yml` | Reproducible containerized Streamable HTTP + Observatory deployment |
| `src/chain_of_command/config.py` | 4-layer BYOK resolver, `LOW_MEM`/`DAVID_SLM`/`STANDARD` profile auto-detection & budgets |
| `src/chain_of_command/llm/client.py` | Async `httpx` universal adapter (OpenAI-compat/vLLM/SGLang/Ollama/OpenRouter, Anthropic, Gemini) |
| `src/chain_of_command/llm/parser.py` | Think-Free -> Parse-Strict extractor, JSON repair, `<think>` hesitation scanner |
| `src/chain_of_command/llm/voting.py` | MAKER red-flagging filter + First-to-Ahead-by-$k$ micro-voting |
| `src/chain_of_command/graph/models.py` | Pydantic schemas for SCADG nodes, constraints, edges, tickets, tasks, envelopes, patches |
| `src/chain_of_command/graph/store.py` | Per-run SQLite store + append-only event log + SSE subscriber queue |
| `src/chain_of_command/graph/scadg.py` | OCC delta commits, unit-normalized entity-attribute collision index, ATMS invalidation |
| `src/chain_of_command/graph/projector.py` | Prefix-cache-ordered prompt assembly + scoped Markdown brief & audit slice projection |
| `src/chain_of_command/messaging/bus.py` | Async priority mailboxes, hop TTL, pair budget, wait-for cycle check, timeout fallback |
| `src/chain_of_command/tools/workspace.py` | Path-jailed read/search, ownership globs, staged patch store, mutex apply & rollback |
| `src/chain_of_command/tools/sandbox.py` | Hardened subprocess Python/SymPy/Z3 runner (no sockets, rlimits, evidence capture) |
| `src/chain_of_command/tools/web_search.py` | Opt-in DuckDuckGo/Tavily/Brave/SearXNG search + clean `web_fetch` excerpt logger |
| `src/chain_of_command/agents/constitution.py` | Fixed ~200-token Epistemic Constitution, `STANDARD_CONSTANT` table, 5 cognitive meta-skills |
| `src/chain_of_command/agents/det_gate.py` | Stage 3A numeric/unit/denominator/URL/format gate, replay, constraint & hesitation checks |
| `src/chain_of_command/agents/auditors.py` | Stage 3B 3 blind MARCH auditors (plus merged `LOW_MEM` mode), Trace Inversion, Top-K EVSE |
| `src/chain_of_command/scheduler/loop_control.py` | Monotonic defect latching, best-so-far rollback, cascade cap, bounded Conformal Back-Off |
| `src/chain_of_command/scheduler/budget.py` | Anytime wall-clock and LLM-call budget governor |
| `src/chain_of_command/agents/lead.py` | Intake, Decomposability Gate, Global Invariants lock, dynamic specialist compiler |
| `src/chain_of_command/agents/specialist.py` | Context-quarantined worker actor loop (tools, P2P messages, flat delta emission) |
| `src/chain_of_command/agents/synthesizer.py` | Single-voice evidence-locked writer + Post-Synthesis Deterministic Delta Gate |
| `src/chain_of_command/scheduler/dag.py` | Event-driven async DAG ready-queue scheduler with verification barriers & DyFlow mutations |
| `src/chain_of_command/scheduler/orchestrator.py` | Top-level run lifecycle, cancellation cleanup, progress callbacks, patch commit |
| `src/chain_of_command/agents/baseline.py` | Fair unhandicapped single-agent baseline runner (same model & tools) |
| `src/chain_of_command/eval/metrics.py` | Symmetric post-hoc prose analyzer + anonymized randomized blind judge |
| `src/chain_of_command/mcp_server/server.py` | FastMCP server (`stdio` & Streamable HTTP, async tasks, progress, BYOK, 6 `chain://` resources) |
| `src/chain_of_command/cli.py` | `coc serve`, `coc run`, `coc ui`, `coc eval` CLI entrypoint |
| `src/chain_of_command/observatory/app.py` & `static/` | Read-only Starlette/SSE API + interactive zero-build HTML/CSS/ESM Observatory UI |
| `notebooks/colab_vllm_server.ipynb` | One-click Colab Pro L4/A100 vLLM/SGLang + APC + `cloudflared` notebook |
| `eval/fault_injection/*`, `eval/worlds/*`, `eval/runner.py` | Automated adversarial fault suite + 5 unrelated world prompts & David-vs-Goliath runner |

---

### Task 1: Project Scaffold, Config, 4-Layer BYOK & Adaptive Profiles

**Files:**
- Create: `pyproject.toml`, `.python-version`, `.gitignore`, `Dockerfile`, `docker-compose.yml`
- Create: `src/chain_of_command/__init__.py`, `src/chain_of_command/config.py`
- Test: `tests/test_config.py`

**Interfaces:**
- Produces: `ProfileName`, `ModelEndpointConfig`, `ProfileSettings`, `RuntimeConfig`, `resolve_config(env=..., stored=..., tool_args=..., request_meta=...) -> RuntimeConfig`, `detect_profile(base_url: str | None, model: str) -> ProfileName`

- [ ] **Step 1: Initialize repo & write failing config/BYOK/profile tests**
Initialize git in `/home/meerpi/Seed` (keeping existing abstract/PDF/docs untouched). Create `tests/test_config.py` asserting:
1. 4-layer BYOK precedence (`request_meta/headers > tool_args > stored config > env`), preserving higher-priority fields only when non-None.
2. Profile auto-detection: `http://127.0.0.1:11434/v1` -> `"low_mem"` (`concurrency=1`, `max_llm_calls=28`, `evse_top_k=3`, `merged_blind_audit=True`); `https://xyz.trycloudflare.com/v1` + `"Qwen/Qwen2.5-7B-Instruct"` -> `"slm"` (`concurrency=6`, `enable_voting=True`, `evse_top_k=8`); OpenAI `"gpt-4.1"` -> `"standard"`.
3. `enable_web_search` defaults to `False`.

- [ ] **Step 2: Run test to verify it fails**
Run: `uv run pytest tests/test_config.py -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'chain_of_command'`).

- [ ] **Step 3: Create `pyproject.toml`, `.python-version`, `Dockerfile`, `docker-compose.yml`, and implement `config.py`**
Pin `requires-python = ">=3.11,<3.14"`, `.python-version` = `3.12`, dependencies (`mcp>=1.2`, `pydantic>=2.9`, `httpx>=0.27`, `starlette>=0.40`, `uvicorn>=0.32`, `sympy>=1.13`, `z3-solver>=4.13`, `pyyaml>=6`), dev deps (`pytest`, `pytest-asyncio`, `ruff`). Implement `detect_profile` and `resolve_config` in `src/chain_of_command/config.py` with explicit profile parameter tables matching Spec §5.8 and workspace security defaults (`workspace_root: Path | None = None`). Create `Dockerfile` (`python:3.12-slim` + `uv`) and `docker-compose.yml` exposing Streamable HTTP + Observatory port.

- [ ] **Step 4: Run test & host-import safety check**
Run: `uv run pytest tests/test_config.py -v && uv run python -c "import sys, chain_of_command.config; assert 'sympy' not in sys.modules and 'z3' not in sys.modules"`
Expected: PASS (all tests green, neither `sympy` nor `z3` imported).

- [ ] **Step 5: Commit**
```bash
git init && git add .python-version .gitignore pyproject.toml Dockerfile docker-compose.yml src/chain_of_command/__init__.py src/chain_of_command/config.py tests/test_config.py
git commit -m "feat: scaffold uv project, config profiles, and 4-layer BYOK resolver"
```

---

### Task 2: Async Universal LLM Client, Parser, Hesitation Scanner & MAKER Voting

**Files:**
- Create: `src/chain_of_command/llm/__init__.py`, `src/chain_of_command/llm/client.py`, `src/chain_of_command/llm/parser.py`, `src/chain_of_command/llm/voting.py`
- Test: `tests/test_llm.py`

**Interfaces:**
- Consumes: `ModelEndpointConfig`, `ProfileSettings` (Task 1)
- Produces:
  - `LLMResponse(text: str, thinking: str | None, input_tokens: int, output_tokens: int, logprobs: list[dict] | None, model: str)`
  - `LLMClient.complete(messages: list[dict], *, temperature: float = 0.2, max_tokens: int = 1536, expect_logprobs: bool = False, thinking_mode: Literal["default", "low", "off"] = "default", thinking_budget: int | None = None) -> LLMResponse`
  - `LLMClient.complete_json_with_repair(messages: list[dict], *, max_tokens: int = 1536, thinking_mode: Literal["default", "low", "off"] = "default") -> tuple[LLMResponse, ParsedOutput]` (if a reasoning call truncates inside `<think>` or misses the JSON block, runs a cheap `thinking_mode="off"`, `max_tokens=512` extraction repair call instead of wasting a full specialist rework cycle)
  - `extract_thought_and_payload(response: LLMResponse) -> ParsedOutput(reasoning: str, thinking: str | None, payload: dict | None, parse_error: str | None)`
  - `scan_thought_hesitation(thinking: str | None, claims: list[dict], logprobs: list[dict] | None = None) -> list[dict]`
  - `is_red_flagged(response: LLMResponse, max_expected_tokens: int, require_valid_payload: bool = True) -> tuple[bool, str | None]`
  - `first_to_ahead_by_k(candidates: list[str], k: int = 2) -> str | None`

- [ ] **Step 1: Write failing tests for BYOK client adapters, Think-Free parser repair, `<think>` hesitation & MAKER voting**
In `tests/test_llm.py` (using `httpx.MockTransport` — zero network):
1. Verify OpenAI-compatible (`/chat/completions`), Anthropic (`/v1/messages`), and Gemini (`generateContent`) request payload shaping + response parsing (including `reasoning_content` / `<think>` extraction).
2. **(Review Focus #4)** Test `extract_thought_and_payload` on (a) unclosed `<think>Wait, let me check...` before a fenced JSON block, (b) trailing commas + single quotes inside ` ```json ` block, and (c) truncated block returning non-crashing `parse_error`.
3. **(Review Focus #4)** Test `scan_thought_hesitation` detects `"I'm guessing roughly 40%"` in `thinking` when final claim asserts `40%` as `DERIVED` without `ASSUMPTION`/`KNOWLEDGE_GAP`, and ignores hesitation when properly typed as `ASSUMPTION`.
4. Test `is_red_flagged` rejects >2.5x expected token length or malformed output, and `first_to_ahead_by_k` returns winner only once lead >= `k`.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_llm.py -v`
Expected: FAIL (`ModuleNotFoundError`).

- [ ] **Step 3: Implement `client.py`, `parser.py`, and `voting.py`**
- `client.py`: Async `httpx.AsyncClient` supporting `openai`, `anthropic`, `gemini`, `openrouter`, `ollama`, `vllm`, `sglang` (with exponential backoff on `429`/`5xx`, zero hidden SDK overhead). Translates `thinking_mode` / `thinking_budget` cleanly per provider (vLLM/SGLang `chat_template_kwargs={"enable_thinking": False}`, Ollama `think: false`, Anthropic `thinking.budget_tokens`, Gemini `thinkingConfig.thinkingBudget`) and implements `complete_json_with_repair(...)`.
- `parser.py`: Splits `<think>...</think>` (or unbalanced `<think>...` up to first structured delimiter/JSON fence), extracts delimited JSON (`===JSON===` or ` ```json ` or outermost `{...}`), repairs trailing commas/smart quotes safely, and implements regex hesitation phrase + number-token matching against `thinking` and low-margin `logprobs`.
- `voting.py`: Implements MAKER red-flagging + First-to-Ahead-by-$k$ ballot counter.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_llm.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/llm/ tests/test_llm.py
git commit -m "feat: add async BYOK LLM client, think/json parser, hesitation scanner, and MAKER voting"
```

---

### Task 3: SCADG Models, SQLite Run Store, OCC Collisions & ATMS Engine

**Files:**
- Create: `src/chain_of_command/graph/__init__.py`, `src/chain_of_command/graph/models.py`, `src/chain_of_command/graph/store.py`, `src/chain_of_command/graph/scadg.py`
- Test: `tests/test_scadg.py`

**Interfaces:**
- Consumes: `ProfileName` (Task 1)
- Produces:
  - `EpistemicTier`, `NodeStatus`, `EdgeType`, `DefectClass`, `PromptFactNode`, `EvidenceNode`, `FigureNode`, `AssumptionNode`, `ClaimNode`, `DecisionNode`, `ConstraintNode`, `GraphEdge`, `GraphDelta`, `RejectionTicket`, `PeerEnvelope`, `TaskNode`, `StagedPatch`, `RunStatus`
  - `RunStore(db_path: Path)`: `create_run(...)`, `update_run_status(...)`, `append_event(run_id, event_type, payload)`, `save_graph_snapshot(...)`, `load_graph_snapshot(run_id)`, `save_message(...)`, `list_messages(run_id)`, `subscribe(run_id) -> asyncio.Queue`, `flush_and_evict(run_id)`
  - `SCADGEngine`: `commit_delta(delta: GraphDelta, expected_version: int | None = None) -> CommitResult`, `invalidate_dependents(node_ids: list[str], reason: str) -> list[str]`, `resolve_provenance_collision(node_a: str, node_b: str) -> str | None`, `get_snapshot() -> GraphSnapshot`

- [ ] **Step 1: Write failing tests for SCADG OCC commits, unit-normalized collisions, provenance priority & ATMS cascade**
In `tests/test_scadg.py`:
1. Two parallel workers commit `FIGURE` nodes for `("acme", "annual_budget", "2026")`: Worker 1 commits `2.0` unit `USD_M` (`PROMPT`), Worker 2 commits `3_500_000` unit `USD` (`ASSUMPTION`). Assert both commit cleanly (OCC), normalized values detect mismatch (`2_000_000` vs `3_500_000`), a `CONTRADICTS` edge is inserted, and provenance priority (`PROMPT > ASSUMPTION`) automatically identifies Worker 2's node as colliding/lower-priority. Also assert two parallel workers committing **disjoint** facets against the same `expected_version=v_n` auto-merge cleanly without version-bump thrashing (conflicts only fire on dependency mutations since `expected_version` or entity/metric/time_scope collisions).
2. Equal-tier collision (`ASSUMPTION` vs `ASSUMPTION`) leaves both open for centralized adjudication + `FLAG_CONFLICT`.
3. `CLAIM C1 -> DEPENDS_ON -> A1` and `DECISION D1 -> DEPENDS_ON -> C1`; rejecting/superseding `A1` transitively marks `C1` and `D1` as `STALE` and returns `["C1", "D1"]` while leaving unrelated `C_other` `VERIFIED`.
4. `RunStore` persists and reloads full graph + events to/from SQLite cleanly and pushes SSE events to active subscribers.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_scadg.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `models.py`, `store.py`, and `scadg.py`**
Define all Pydantic schemas (including `STANDARD_CONSTANT`, `PARAMETRIC_PROPOSED`, `PARAMETRIC_VERIFIED`, `ConstraintNode`), SQLite DDL + WAL mode + SSE broadcaster + LRU run eviction in `store.py`, and `SCADGEngine` in `scadg.py` with unit scale normalization (`k`, `m`, `b`, `%`, currency multipliers) and BFS/DFS ATMS transitive invalidation.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_scadg.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/graph/__init__.py src/chain_of_command/graph/models.py src/chain_of_command/graph/store.py src/chain_of_command/graph/scadg.py tests/test_scadg.py
git commit -m "feat: add SCADG schemas, SQLite run store, OCC collision detector, and ATMS engine"
```

---

### Task 4: Prefix-Cache Prompt Projector, Epistemic Constitution & Meta-Skills

**Files:**
- Create: `src/chain_of_command/agents/__init__.py`, `src/chain_of_command/agents/constitution.py`, `src/chain_of_command/graph/projector.py`
- Test: `tests/test_projector.py`

**Interfaces:**
- Consumes: `GraphSnapshot`, `TaskNode` (`graph/models.py`), `ProfileSettings` (`config.py`)
- Produces:
  - `EPISTEMIC_CONSTITUTION: str` (~200 tokens, static)
  - `META_SKILLS: dict[str, str]` (exact 5 domain-agnostic methods from Spec §5.4)
  - `STANDARD_CONSTANTS: dict[str, float]` (math/SI/calendar/statistical z-score constants)
  - `PromptProjector`: `build_static_prefix(user_prompt: str, prompt_facts: list[PromptFactNode], invariants: list[str]) -> str` (uses compact `@P#` index/span pointers instead of re-quoting full prompt sentences verbatim; frozen immutable per run), `compile_worker_brief(snapshot: GraphSnapshot, task: TaskNode, suffix_budget_tokens: int) -> str` (budgets ONLY the dynamic suffix so Prefix A+B is never mutated), `compile_audit_slice(snapshot: GraphSnapshot, target_node_ids: list[str]) -> str`, `compile_synthesis_outline(snapshot: GraphSnapshot) -> str`

- [ ] **Step 1: Write failing tests for prefix-cache stability, brief token budgets & persuasion stripping**
In `tests/test_projector.py`:
1. Assert two different specialist briefs for the same run share a **byte-identical** immutable `[STATIC PREFIX A + B]` even on a long 1,200-token user prompt (unlocking vLLM/cloud KV prefix caching), and `PROMPT_FACT` lines use compact index pointers rather than duplicating prompt paragraphs.
2. Assert `compile_worker_brief` enforces `suffix_budget_tokens` strictly on the dynamic suffix (`<= 700` tokens in `low_mem`, `<= 900` in `slm`) and excludes unrelated `REJECTED`/`STALE` nodes and raw tool dumps.
3. Assert `compile_audit_slice` strips worker names/owner agent IDs and narrative prose, containing ONLY claim/figure records and exact cited `PROMPT_FACT`/`EVIDENCE` spans.
4. Assert zero topic-specific keywords (e.g., medical/legal/finance boilerplate) exist in `constitution.py`.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_projector.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `constitution.py` and `projector.py`**
Encode the exact ~200-token Epistemic Constitution, 5 domain-agnostic `META_SKILLS`, deterministic `STANDARD_CONSTANTS`, and token-budgeted `PromptProjector` with approximate token estimator (`len(text) // 4`) + priority pruning.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_projector.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/agents/__init__.py src/chain_of_command/agents/constitution.py src/chain_of_command/graph/projector.py tests/test_projector.py
git commit -m "feat: add epistemic constitution, 5 cognitive meta-skills, and prefix-cache prompt projector"
```

---

### Task 5: Async Actor Mailbox Bus (`Any-to-Any P2P`)

**Files:**
- Create: `src/chain_of_command/messaging/__init__.py`, `src/chain_of_command/messaging/bus.py`
- Test: `tests/test_bus.py`

**Interfaces:**
- Consumes: `PeerEnvelope` (`graph/models.py`), `RunStore` (`graph/store.py`)
- Produces: `MessageBus(run_id: str, store: RunStore, scadg: SCADGEngine | None = None, query_timeout_sec: float = 4.0)`: `register(agent_id: str)`, `unregister(agent_id: str)`, `mark_exited(agent_id: str)`, `send(envelope: PeerEnvelope) -> bool`, `receive(agent_id: str, timeout: float = 0.05) -> PeerEnvelope | None`, `query_peer(from_agent: str, to_agent: str, question: str, ref_ids: list[str] = []) -> PeerEnvelope | None`, `reply(request: PeerEnvelope, payload: str)`

- [ ] **Step 1: Write failing tests for priority ordering, hop/pair caps & deadlock cycle break**
In `tests/test_bus.py`:
1. Priority delivery: enqueue `QUERY_PEER (5)` then `INVALIDATION (1)` -> `receive()` pops `INVALIDATION` first.
2. Hop limit & pair cap: `hop_count > max_hops (2)` or >3 `QUERY_PEER` messages between `(spec_1, spec_2)` are rejected cleanly with `False`.
3. **(Review Focus #2)** Simultaneous mutual `query_peer(spec_1 -> spec_2)` and `query_peer(spec_2 -> spec_1)` (plus querying an exited agent): wait-for graph cycle detection immediately aborts one edge (returning `None` within `<0.5s`); querying an `EXITED` peer resolves via SCADG lookup or returns immediately (`<0.1s`, never hanging `4s`).

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_bus.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `messaging/bus.py`**
Implement per-agent `asyncio.PriorityQueue`, wait-for edge tracking + cycle DFS detector (`would_deadlock(from_agent, to_agent)`), hop/pair counters, timeout future cleanup, and automatic `store.save_message(...)` logging.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_bus.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/messaging/ tests/test_bus.py
git commit -m "feat: add async priority actor mailbox bus with cycle detection and hop budgets"
```

---

### Task 6: Offline-First Tool Plane — Workspace Read/Staged-Edit, Hardened Python/SymPy/Z3 Sandbox & Opt-In Web Search/Fetch

**Files:**
- Create: `src/chain_of_command/tools/__init__.py`, `src/chain_of_command/tools/workspace.py`, `src/chain_of_command/tools/sandbox.py`, `src/chain_of_command/tools/web_search.py`
- Test: `tests/test_tools.py`

**Interfaces:**
- Consumes: `EvidenceNode`, `StagedPatch` (`graph/models.py`), `SCADGEngine` (`graph/scadg.py`)
- Produces:
  - `WorkspaceTools(jail_root: Path | None, scadg: SCADGEngine, owner_globs: dict[str, list[str]] | None = None)` with `list_files()`, `read_file(path, start_line=1, end_line=200)`, `search_files(pattern)`, `stage_file_edit(agent_id, path, new_content)`, `overlay_dir(run_id) -> Path`, `apply_run_patches(run_id, store)`, and `@classmethod rollback_run_patches(cls, run_id: str, store: RunStore) -> list[str]` (reads pre-edit backup paths + contents straight from `RunStore` so closed runs roll back cleanly across restarts)
  - `PythonSandbox(timeout_sec: int = 15, rss_limit_mb: int = 256, vmem_limit_mb: int = 1536)` with `async execute(code: str, scadg: SCADGEngine, agent_id: str, ro_workspace: Path | None = None) -> tuple[EvidenceNode, SandboxResult]` and `async execute_batch(checks: dict[str, str], scadg: SCADGEngine, agent_id: str) -> dict[str, SandboxResult]` (single subprocess for all `COMPUTED` replays & `CONSTRAINT`s with lazy `sympy`/`z3` imports)
  - `WebTools(enabled: bool, provider: str)` with `async web_search(query, scadg)` and `async web_fetch(url, scadg)`

- [ ] **Step 1: Write failing tests for path jailing, concurrent patch mutex/rollback, sandbox isolation & opt-in web provenance**
In `tests/test_tools.py`:
1. **(Review Focus #3)** Path jail tests: `jail_root=None` disables all file tools cleanly; `../../etc/passwd` and an outside-pointing symlink raise `PermissionError` before reading disk; valid `read_file` automatically commits a `FILE` `EvidenceNode` with SHA-256 hash.
2. **(Review Focus #3)** Ownership & concurrent apply/rollback: `spec_1` (`src/a.py`) cannot stage `src/b.py`; two concurrent `apply_run_patches` calls on the same `workspace_root` serialize via per-canonical-root async mutex; `rollback_run_patches` restores byte-exact original files.
3. Sandbox tests: executes `sympy` equation + `z3` constraint check in subprocess without crashing under `RLIMIT_AS=1536MB` (`assert "sympy" not in sys.modules and "z3" not in sys.modules` in test runner host!); `execute_batch` runs multiple checks in one spawn; `import socket; socket.socket()`, `import subprocess; subprocess.run(...)`, and `os.system(...)` all fail with blocked security error; host `os.environ` secrets are NOT visible inside sandbox; `while True: pass` terminates at timeout; logs immutable `EvidenceNode`.
4. Web tools: `enabled=False` raises disabled error; `enabled=True` (mocked `httpx`) logs `WEB_SEARCH` `EvidenceNode` with URL, timestamp, and verbatim excerpt before returning to caller.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_tools.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `workspace.py`, `sandbox.py`, and `web_search.py`**
- `workspace.py`: Canonicalize jail root + `os.path.commonpath` checks; process-wide `dict[Path, asyncio.Lock]` mutex registry keyed by resolved `workspace_root`; atomic temp-write + backup JSON/blobs in RunStore.
- `sandbox.py`: Runs `sys.executable -I` child script with stripped `env={}`, `resource.RLIMIT_AS` (safe virtual ceiling `1536MB`/`2048MB`), `resource.RLIMIT_CPU`, parent-side `/proc/{pid}/status` `VmRSS` monitor (`256MB`/`512MB`), lazy `sympy`/`z3` import only when referenced in snippet, and `sys.meta_path` + monkeypatch blocklist for `socket`, `urllib`, `http.client`, `subprocess`, `os.system`, `os.popen`, `os.spawn*`, `os.exec*`, `os.fork`, `ctypes`, `pty` before `exec(user_code)`.
- `web_search.py`: Supports DuckDuckGo HTML/Instant/Tavily/Brave/SearXNG adapters + clean HTML-to-text `web_fetch` excerpt extractor; strictly disabled unless `enabled=True`.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_tools.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/tools/ tests/test_tools.py
git commit -m "feat: add path-jailed workspace staged editing, isolated sympy/z3 sandbox, and opt-in web tools"
```

---

### Task 7: Stage 3A Deterministic Gate (`det_gate.py`)

**Files:**
- Create: `src/chain_of_command/agents/det_gate.py`
- Test: `tests/test_det_gate.py`

**Interfaces:**
- Consumes: `GraphSnapshot`, `GraphDelta`, `RejectionTicket`, `PythonSandbox`, `STANDARD_CONSTANTS`, `scan_thought_hesitation`
- Produces:
  - `NumericMatcher`: `extract_quantities(text: str) -> list[ExtractedQuantity]`, `extract_urls(text: str) -> list[str]`
  - `DeterministicGate(sandbox: PythonSandbox)`: `async audit_submission(snapshot: GraphSnapshot, delta: GraphDelta, draft_text: str, agent_id: str, thinking: str | None = None, logprobs: list[dict] | None = None) -> list[RejectionTicket]`, `audit_synthesis_prose(snapshot: GraphSnapshot, final_text: str) -> list[RejectionTicket]`

- [ ] **Step 1: Write failing tests for all Stage 3A catches & format equivalence**
In `tests/test_det_gate.py`:
1. **(Review Focus #1)** Evidence `@E1` says `"revenue grew fourteen percent to $1.2 million"` and `COMPUTED` `@E2` prints `14.285714%`. Prose says `"In Phase 1 (Step 3), following ISO 27001 and HTTP 503 safeguards, 3 core risks remain while revenue shows 14% growth ($1,200,000) and a 14.3% margin"` with matching `FIGURE` nodes -> **0 tickets** (accepts format/word/suffix equivalence, display rounding `14.3%` <-> `14.285714%`, structural/code identifiers `Phase 1`/`Step 3`/`ISO 27001`/`HTTP 503`, and bare structural counts `"3 core risks"`!).
2. Prose says `"34.7% latency reduction"` with no matching `PROMPT`/`FILE`/`COMPUTED`/`WEB`/`ASSUMPTION` `FIGURE` -> emits `UNSOURCED_FIGURE` ticket.
3. **(Review Focus #1)** Prose cites `"https://fake-study.org/2026"` not present in `PROMPT_FACT` or `WEB_SEARCH` `EVIDENCE` -> emits `UNSOURCED_FIGURE` / citation forgery ticket.
4. `FIGURE` unit mismatch (`$40M` vs `$40B`) or denominator mismatch (`per_capita` vs `total`) against source `FIGURE` -> rejects.
5. Active `CONSTRAINT` `"total_cost <= 100000"` fails against `COMPUTED` values -> emits `CONTRADICTION` ticket with Python counter-example.
6. Non-numeric `PARAMETRIC_PROPOSED` claim passes Stage 3A; `PARAMETRIC_PROPOSED` containing an unbacked statistic `"78%"` fails Stage 3A; `<think>` hesitation mismatch emits `UNSUPPORTED_CLAIM`.
7. `audit_synthesis_prose` catches a newly hallucinated `"22%"` introduced during synthesis prose writing.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_det_gate.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `agents/det_gate.py`**
Build deterministic regex + number-word parser (`one`..`billion`, `K/M/B/%`, currency, ISO dates, ratios) with structural/identifier allowlist (`Phase/Step/Section/Option/Tier/Layer N`, numbered lists, `HTTP/RFC/ISO/IEEE/CVE`, `Q1–Q4`, semver, ordinals), bare small-integer structural-count exemption (`<= 12` before structural nouns, never domain measurements/entity counts), half-ULP display-rounding tolerance against `COMPUTED`/`EVIDENCE` figures, URL extractor, SCADG provenance & link verifier, single-subprocess batched `COMPUTED` replay + `CONSTRAINT` evaluation via `PythonSandbox.execute_batch`, collision ticket conversion, and `scan_thought_hesitation` bridge.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_det_gate.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/agents/det_gate.py tests/test_det_gate.py
git commit -m "feat: add Stage 3A deterministic figure/unit/URL/constraint/hesitation gate"
```

---

### Task 8: Stage 3B Blind MARCH Auditors, Monotonic Loop Controller, Conformal Back-Off & Budget Governor

**Files:**
- Create: `src/chain_of_command/agents/auditors.py`, `src/chain_of_command/scheduler/__init__.py`, `src/chain_of_command/scheduler/loop_control.py`, `src/chain_of_command/scheduler/budget.py`
- Test: `tests/test_verification_loop.py`

**Interfaces:**
- Consumes: `LLMClient`, `PromptProjector`, `SCADGEngine`, `PythonSandbox`, `DeterministicGate`, `ProfileSettings`
- Produces:
  - `BudgetGovernor(profile: ProfileSettings)`: `record_call(tokens_in, tokens_out)`, `is_degraded_mode() -> bool`, `allow_voting() -> bool`, `allow_evse() -> bool`, `has_time_remaining() -> bool`, `exhausted() -> bool`
  - `BlindAuditors(llm: LLMClient, projector: PromptProjector, sandbox: PythonSandbox, budget: BudgetGovernor)`: `async audit_specialist(snapshot, task_id, node_ids, merged: bool) -> AuditVerdict`, `async audit_cross_step(snapshot) -> list[RejectionTicket]`, `async run_evse_probe(claim: ClaimNode) -> bool` (prompt-free `thinking_mode="off"`, `max_tokens=128`, never inheriting `[STATIC PREFIX B]`)
  - `LoopController(r_max: int = 2, c_max: int = 2)`: `evaluate_rework(task_id: str, new_tickets: list[RejectionTicket], snapshot: GraphSnapshot) -> LoopAction`, `validate_rejection_contract(ticket: RejectionTicket) -> bool`, `async apply_conformal_backoff(scadg: SCADGEngine, llm: LLMClient, det_gate: DeterministicGate, sandbox: PythonSandbox, tickets: list[RejectionTicket]) -> list[str]`

- [ ] **Step 1: Write failing tests for blind auditing, EVSE promotion/rejection, falsification filtering & monotonic loop termination**
In `tests/test_verification_loop.py` (mock `LLMClient` + real `PythonSandbox`/`DeterministicGate`):
1. `validate_rejection_contract` drops style-only/vague tickets lacking `target_node_id` or `concrete_evidence` (preventing DEFECTBED false alarms).
2. `audit_specialist` sends ONLY stripped audit slice (zero worker name/prose), verifies `merged=True` (`LOW_MEM`) uses 1 LLM call while `merged=False` runs the 3 orthogonal auditors concurrently.
3. `run_evse_probe`: `3/3` consistent answers promote `PARAMETRIC_PROPOSED -> PARAMETRIC_VERIFIED`; `2/3` conflicting answers reject with `UNSUPPORTED_CLAIM`.
4. Contradiction Auditor executes a real Z3 script in `PythonSandbox` catching two conflicting schedule durations across workers (`unsat`).
5. Monotonic latching + rollback + bounded Conformal Back-Off: Cycle 1 introduces 2 defects, Cycle 2 fixes 1 but regresses a cleared node -> controller rolls back to best snapshot and runs bounded Conformal Back-Off (at most 1 LLM micro-call; if that call STILL fails Stage 3A, pure-deterministic fallback strips/downgrades stubborn claims -> terminates guaranteed with 0 loops!).
6. `BudgetGovernor` flips `is_degraded_mode()` at 80% call/time budget, disabling optional voting and EVSE while keeping Stage 3A active.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_verification_loop.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `auditors.py`, `loop_control.py`, and `budget.py`**
Implement batched context-blind Source/Contradiction/Epistemic auditors + merged `LOW_MEM` prompt, Trace Inversion check, Top-K EVSE probe, falsification-proof rejection validator, monotonic defect vector `(unsourced_figs, contradictions, unsupported_claims)` latching + `C_max` cascade tracker, 1-shot LLM + pure-deterministic Conformal Back-Off (`STRIP_PRECISION | PROMOTE_ASSUMPTION_WITH_THRESHOLD | MARK_KNOWLEDGE_GAP | BRANCH_CONDITIONAL`), and `BudgetGovernor`.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_verification_loop.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/agents/auditors.py src/chain_of_command/scheduler/__init__.py src/chain_of_command/scheduler/loop_control.py src/chain_of_command/scheduler/budget.py tests/test_verification_loop.py
git commit -m "feat: add blind MARCH auditors, Trace Inversion, EVSE probe, monotonic loop control, and budget governor"
```

---

### Task 9: Lead Architect, Specialist Actor, Concurrent DAG Scheduler, Synthesizer & Run Orchestrator

**Files:**
- Create: `src/chain_of_command/agents/lead.py`, `src/chain_of_command/agents/specialist.py`, `src/chain_of_command/agents/synthesizer.py`, `src/chain_of_command/scheduler/dag.py`, `src/chain_of_command/scheduler/orchestrator.py`
- Test: `tests/test_orchestrator.py`

**Interfaces:**
- Consumes: Tasks 1–8
- Produces:
  - `LeadArchitect.plan_run(prompt, workspace, budget) -> ExecutionPlan` (extracts `PROMPT_FACT` spans, scores decomposability, locks `Global Invariants` & `CONSTRAINT`s, compiles max-8 disjoint `TaskNode` specialists with Layer 1–3 contracts + optional MAKER vote in `slm`)
  - `SpecialistRunner.execute_task(task, brief, rework_tickets=...) -> SpecialistResult` (Think-Free -> Parse-Strict tool loop with sandbox, workspace, opt-in web, and P2P `MessageBus`)
  - `Synthesizer.compile_final_answer(snapshot, det_gate, budget) -> tuple[str, list[RejectionTicket]]` (single-voice compile + Post-Synthesis Delta Gate + max-1 surgical drift patch)
  - `DAGScheduler.run(...)` (ready-queue async DAG with per-node verification barriers, per-wave Cross-Specialist Consistency Barrier before unlocking downstream waves, `LOW_MEM` `concurrency==1` auto-disable of `query_peer`, and DyFlow ATMS re-enqueue)
  - `RunOrchestrator(config, store)`: `async run(prompt, *, run_id=..., workspace_path=..., apply_patches=..., blind_output=..., progress_cb=...) -> RunResult`

- [ ] **Step 1: Write failing end-to-end orchestration, rework, ATMS cascade & cancellation tests**
In `tests/test_orchestrator.py` (deterministic scripted mock LLM transport + real SQLite/SCADG/Sandbox/Bus):
1. Full 2-parallel + 1-downstream-dependent DAG run: upstream `spec_1` submits an unsourced figure `"42%"` -> Stage 3A rejects -> `spec_1` reworks with sandbox Python computation -> passes Stage 3A/3B -> downstream `spec_2` unblocks only after `spec_1` verifies -> `Synthesizer` runs -> Post-Synthesis Delta Gate catches and strips a synthetic hallucinated number in draft synthesis -> returns clean single-voice answer (zero `"spec_1"` or `"Agent"` leaks).
2. Mid-run ATMS invalidation: `spec_3` edits an assumption `A1` referenced by completed `D2` -> `D2` becomes `STALE` and re-runs cleanly respecting `C_max=2`.
3. **(Review Focus #5)** Cancellation test: cancel `orchestrator.run(...)` mid-execution via `asyncio.Task.cancel()` -> asserts SQLite status transitions to `CANCELLED`, temp sandbox directories removed, workspace locks released, no orphaned tasks left running.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_orchestrator.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `lead.py`, `specialist.py`, `synthesizer.py`, `dag.py`, and `orchestrator.py`**
Wire the complete end-to-end pipeline with prefix-cache static header sharing, `asyncio.Semaphore(profile.concurrency)`, progress callbacks at every phase transition, `try/finally` resource cleanup, and atomic `PatchCommit` when `apply_patches=True`.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_orchestrator.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/agents/lead.py src/chain_of_command/agents/specialist.py src/chain_of_command/agents/synthesizer.py src/chain_of_command/scheduler/dag.py src/chain_of_command/scheduler/orchestrator.py tests/test_orchestrator.py
git commit -m "feat: implement Lead planner, concurrent DAG scheduler, specialist actors, synthesizer, and orchestrator"
```

---

### Task 10: Fair Single-Agent Baseline & Symmetric Post-Hoc Comparison Analyzer

**Files:**
- Create: `src/chain_of_command/agents/baseline.py`, `src/chain_of_command/eval/__init__.py`, `src/chain_of_command/eval/metrics.py`
- Test: `tests/test_baseline_and_metrics.py`

**Interfaces:**
- Consumes: `RuntimeConfig`, `LLMClient`, `WorkspaceTools`, `PythonSandbox`, `WebTools`, `RunStore`, `NumericMatcher`
- Produces:
  - `SingleAgentBaseline(config, store)`: `async run(prompt, *, run_id=..., workspace_path=..., apply_patches=...) -> BaselineResult` (multi-step single-agent tool loop using exact same model, temperature, and sandbox/file/web tools — unhandicapped!)
  - `SymmetricComparator`: `analyze_prose(prompt: str, output_text: str, evidence_texts: list[str]) -> ProseAuditMetrics`, `compare_runs(team_run_id: str, baseline_run_id: str, store: RunStore) -> ComparisonReport`, `async blind_judge(prompt: str, text_a: str, text_b: str, judge_llm: LLMClient) -> BlindJudgment` (coin-flips A/B order, strips metadata, averages dual-order if tie-breaking).

- [ ] **Step 1: Write failing tests for fair baseline & symmetric scoring**
In `tests/test_baseline_and_metrics.py`:
1. `SingleAgentBaseline` can call `read_file` and `PythonSandbox` in a multi-turn ReAct loop and persists `run_type="baseline"` in `RunStore`.
2. `SymmetricComparator.compare_runs` applies the **exact same** `analyze_prose` function to both Team and Baseline final answers against prompt facts + each run's logged `EvidenceNode` spans (asserting Team's internal SCADG counts are NOT mixed into the headline comparison!).
3. `blind_judge` randomizes `(A, B)` assignment deterministically via seed and maps the judge's choice back to `"team" | "baseline" | "tie"`.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_baseline_and_metrics.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `baseline.py` and `eval/metrics.py`**
- `SingleAgentBaseline`: executes an unhandicapped multi-turn ReAct tool loop (`read_file`, `search_files`, `list_files`, `python_sandbox`, opt-in `web_search`/`web_fetch`, `stage_file_edit` + `apply_run_patches`) up to `max_turns=10` using the exact same `LLMClient` and `workspace_path`, storing `EvidenceNode`s and `run_type="baseline"` in `RunStore`.
- `SymmetricComparator`: reuses `NumericMatcher` identically on both Team and Baseline final prose (zero SCADG privilege!) to compute `unbacked_figures`, `unverified_urls`, `assumption_markers`, `gap_markers`, `latency_sec`, `llm_calls`, and token totals; `blind_judge` sends shuffled `Response A` / `Response B` with metadata stripped and maps the verdict cleanly back to `"team" | "baseline" | "tie"`.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_baseline_and_metrics.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/agents/baseline.py src/chain_of_command/eval/__init__.py src/chain_of_command/eval/metrics.py tests/test_baseline_and_metrics.py
git commit -m "feat: add fair single-agent baseline and symmetric post-hoc A/B comparator"
```

---

### Task 11: MCP Server (`FastMCP`, `stdio` + Streamable HTTP, Async Tasks, Progress, Resources) & CLI

**Files:**
- Create: `src/chain_of_command/mcp_server/__init__.py`, `src/chain_of_command/mcp_server/server.py`, `src/chain_of_command/cli.py`
- Test: `tests/test_mcp_server.py`

**Interfaces:**
- Consumes: `resolve_config`, `RunStore`, `RunOrchestrator`, `SingleAgentBaseline`, `SymmetricComparator`, `WorkspaceTools`
- Produces:
  - `create_mcp_server(base_config: RuntimeConfig, store: RunStore) -> FastMCP` exposing all 9 MCP tools (`solve_task`, `start_task`, `get_task_status`, `get_task_result`, `cancel_task`, `rollback_patches`, `configure_model`, `run_baseline`, `compare_runs`) and all 6 `chain://` Resources (`chain://runs`, `chain://runs/{run_id}/summary`, `.../graph`, `.../messages`, `.../audit`, `.../patches`)
  - `coc` CLI (`serve --transport stdio|http --host --port --ui-port --workspace-root`, `run`, `ui`, `eval`)

- [ ] **Step 1: Write failing MCP protocol tests (`stdio` + Streamable HTTP + BYOK + Async Tasks + Resources)**
In `tests/test_mcp_server.py` (using official MCP Python client test harness over in-memory/stdio & Streamable HTTP ASGI client):
1. Lists all 9 tools and 6 resource templates cleanly.
2. `configure_model` updates runtime BYOK; `solve_task(..., blind_output=True)` emits `progress` notifications and returns pure single-voice prose (no internal agent IDs).
3. `start_task` returns `run_id` immediately; `get_task_status` -> `get_task_result` retrieves output; `cancel_task` cleanly cancels an in-flight run **(Review Focus #5)**.
4. Per-request HTTP headers / `_meta` BYOK override takes precedence over `configure_model` and env.
5. Reading `chain://runs/{run_id}/graph`, `/messages`, `/audit`, `/patches` returns valid JSON audit telemetry.
6. Host RSS & lazy-import check: importing and creating `create_mcp_server` keeps process RSS `< 150 MB` and `"sympy" not in sys.modules and "z3" not in sys.modules`.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_mcp_server.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `mcp_server/server.py` and `cli.py`**
Wire `FastMCP` (`stateless_http=True` option for `2026-07-28` horizontal compatibility + `auto` negotiation for `2025-03-26`/`2025-11-25`, enabling native MCP Tasks protocol hooks if present in the installed `mcp` SDK alongside explicit `start_task`/`get_task_status`/`get_task_result`/`cancel_task` tools), background task registry with clean shutdown hook, explicit Starlette ASGI middleware pushing `X-LLM-*` HTTP headers into a `contextvars.ContextVar` merged with JSON-RPC `_meta` BYOK extraction, `ctx.report_progress(...)` callback bridge, and `WorkspaceTools.rollback_run_patches(run_id, store)` for `rollback_patches`. In `cli.py`, when `coc serve --ui-port` is passed alongside `--transport http|stdio`, run the Starlette Observatory server on `--ui-port` inside the same `asyncio` event loop sharing the exact same `RunStore` instance so SSE updates stream live.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_mcp_server.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/mcp_server/ src/chain_of_command/cli.py tests/test_mcp_server.py
git commit -m "feat: add FastMCP server (stdio + Streamable HTTP, async tasks, BYOK, resources) and coc CLI"
```

---

### Task 12: Polished Live Observatory Web UI

**Files:**
- Create: `src/chain_of_command/observatory/__init__.py`, `src/chain_of_command/observatory/app.py`, `src/chain_of_command/observatory/static/index.html`, `src/chain_of_command/observatory/static/styles.css`, `src/chain_of_command/observatory/static/app.js`
- Test: `tests/test_observatory.py`

**Interfaces:**
- Consumes: `RunStore`, `SymmetricComparator`
- Produces: `create_observatory_app(store: RunStore) -> Starlette` serving `/`, `/static/*`, `/api/runs`, `/api/runs/{run_id}`, `/api/runs/{run_id}/stream` (SSE), `/api/compare?team=...&baseline=...`, and optional mount on `coc serve --ui-port`.

- [ ] **Step 1: Write failing tests for Observatory API & SSE live stream**
In `tests/test_observatory.py` (using Starlette `TestClient` / `httpx.AsyncClient` ASGI):
1. `GET /` returns HTTP 200 HTML containing the 5 view containers (Command DAG, SCADG Graph, P2P Comms, Rework Inspector, Blind A/B Scorecard).
2. `GET /api/runs/{run_id}` returns full snapshot JSON (nodes, edges, tasks, messages, rejections, patches); `GET /api/runs/missing` returns 404.
3. `GET /api/runs/{run_id}/stream` emits live SSE events when `store.append_event(...)` fires.
4. `GET /api/compare` returns anonymized A/B payload (shuffled labels with reveal toggle) + symmetric metrics.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_observatory.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `observatory/app.py` and refined zero-build frontend (`static/`)**
Build a crisp, dark/light-capable, responsive HTML/CSS/vanilla-ESM UI (zero npm build needed) featuring:
- Interactive layered SVG **Command DAG** with live node states (`PENDING/READY/RUNNING/AUDITING/REWORK/STALE/VERIFIED`) and ATMS pulse highlights.
- Interactive **SCADG Graph Explorer** color-coded by epistemic tier with side-drawer showing Python/Z3 proofs, source spans, and `CONTRADICTS` edges.
- Filterable **P2P Message Stream**, **Rejection & Rework Diff Inspector** (including Post-Synthesis Delta check), and **Blind A/B Scorecard** with reveal toggle.

- [ ] **Step 4: Run tests**
Run: `uv run pytest tests/test_observatory.py -v`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/chain_of_command/observatory/ tests/test_observatory.py
git commit -m "feat: add read-only Starlette SSE Observatory backend and interactive 5-view web UI"
```

---

### Task 13: Colab Pro vLLM/SGLang Serving Notebook, Fault-Injection Suite & 5-World Blind Eval Harness

**Files:**
- Create: `notebooks/colab_vllm_server.ipynb`
- Create: `eval/fault_injection/suite.py`, `eval/worlds/prompts.json`, `eval/worlds/fixtures/` (workspace files for engineering/finance fixtures), `eval/runner.py`
- Test: `tests/test_eval_and_faults.py`

**Interfaces:**
- Consumes: `RunOrchestrator`, `SingleAgentBaseline`, `SymmetricComparator`, `RuntimeConfig`
- Produces:
  - `notebooks/colab_vllm_server.ipynb`: runnable Colab Pro cell launching vLLM (with `--enable-prefix-caching`, optional `--kv-cache-dtype fp8` on L4, model picker for `Qwen3/3.5`, `Phi-4`, `Gemma 4`, `gpt-oss-20b`) + `cloudflared` tunnel outputting ready-to-paste `configure_model` payload.
  - `run_fault_injection_suite(store) -> FaultReport`: 4 deterministic fault scenarios (planted unbacked stat `47.3%`, conflicting parallel budget `$2.0M` vs `$3.5M`, wrong Python-checkable arithmetic roll-up, unanswerable external datum) proving 100% defect catch and 0-loop termination.
  - `run_5_world_eval(...) -> EvalSummary`: clones fixture workspaces per run, runs Team vs. Baseline (and David vs. Goliath when `--goliath-model` is passed), reports Blind Win Rate, Unsupported Claim Rate, Contradiction Rate, Gap Rate, Latency, and Tokens.

- [ ] **Step 1: Write failing tests for fault-injection suite & 5-world eval runner**
In `tests/test_eval_and_faults.py`:
1. `run_fault_injection_suite` executes all 4 seeded adversarial cases offline against scripted LLM mocks and asserts `4/4` defects caught (`unsupported_leaked == 0`, `contradictions_leaked == 0`, `infinite_loops == 0`).
2. `eval/worlds/prompts.json` validates 5 genuinely unrelated worlds (Clinical Trial Protocol, Municipal Budget Crisis, Distributed Systems Outage w/ fixture logs, Cross-Border Regulatory Contract w/ fixture clauses, Quantitative Supply-Chain Logistics).
3. `run_5_world_eval` clones workspace fixtures into isolated temp dirs per run (verifying original `eval/worlds/fixtures/` stays clean) and produces a valid `EvalSummary`.
4. `notebooks/colab_vllm_server.ipynb` is valid JSON nbformat 4 containing `--enable-prefix-caching` and `cloudflared`.

- [ ] **Step 2: Run tests to verify failure**
Run: `uv run pytest tests/test_eval_and_faults.py -v`
Expected: FAIL.

- [ ] **Step 3: Implement `colab_vllm_server.ipynb`, `eval/fault_injection/suite.py`, `eval/worlds/`, and `eval/runner.py`**
- `notebooks/colab_vllm_server.ipynb`: 4-cell nbformat-4 notebook (install `vllm` + `cloudflared`, model/VRAM preset selector for `Qwen3/3.5`, `Phi-4`, `Gemma 4`, `gpt-oss-20b` with L4 `--kv-cache-dtype fp8` option, launch OpenAI server w/ `--enable-prefix-caching`, expose via `cloudflared` and print ready-to-paste `configure_model` JSON).
- `eval/fault_injection/suite.py`: executes all 4 seeded fault traps against `RunOrchestrator` + scripted deterministic mocks and checks catch rate & bounded termination.
- `eval/worlds/`: `prompts.json` (5 unrelated domain specs + gold checklists) + offline workspace fixture files under `eval/worlds/fixtures/world3_outage/` (logs + service config) and `eval/worlds/fixtures/world4_contract/` (vendor clauses + policy rules).
- `eval/runner.py`: clones fixture dirs to isolated `tempfile` workspaces per run, runs `RunOrchestrator` vs. `SingleAgentBaseline` (and optional `--goliath-model`), and writes JSON + Markdown scorecard reports.

- [ ] **Step 4: Run full project verification suite**
Run: `uv run ruff check src tests eval && uv run pytest -v`
Expected: 0 lint errors and 100% pytest tests PASS.

- [ ] **Step 5: Commit**
```bash
git add notebooks/ eval/ tests/test_eval_and_faults.py
git commit -m "feat: add Colab Pro vLLM notebook, adversarial fault-injection suite, and 5-world blind eval harness"
```
