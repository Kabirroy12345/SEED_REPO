Title: Coordinated Multi-Agent Teams with Shared State and Review Loops over MCP

Abstract:

A single language model on a large, multi-part task often forgets earlier decisions, contradicts itself, and fills gaps in the same confident tone used for verified claims. Under The Age of Autonomy, this project answers Brief 02: Chain of Command. We build an offline-first, model-agnostic multi-agent network over the Model Context Protocol (MCP). A lead plans parallel specialist work on a shared dependency graph, code checks and blind reviewers return faulty claims, and unbacked specifics are cut or marked before output.

Introduction:

On long, multi-sided tasks, fluent prose hides serious errors. A plan that drops a constraint, miscalculates a total, or invents a number misleads anyone acting on it. Splitting work across agents avoids single-context overload, yet unmanaged groups multiply errors or accept flawed peer premises. Reliable autonomous work needs structured task division, explicit shared state, and verification before output leaves the system.

Problem Statement:

Chain of Command asks whether a team beats a single agent on the same model across unfamiliar domains. Three failures make this hard.

1. Decisions drift: Over long outputs, one attention window drops earlier definitions, constraints, and trade-offs. Passing chat logs between agents repeats that decay.
2. Contradictions survive: Later steps conflict with earlier numbers, timelines, or recommendations. Peers accept confident errors rather than check them, and unverified pipelines multiply mistakes.
3. Unmarked guesswork: When a model lacks a fact or figure, it fills the gap without marking uncertainty. Readers cannot separate verified claims from invention.

Proposed Solution:

Our system runs dynamic agent teams in four parts, with nothing hard-coded to a topic.

1. Adaptive Planning and Dependency Graph: A lead splits independent tasks from sequential steps, parallelizing loosely coupled tracks while keeping linked steps together to avoid coordination loss. It locks shared units, definitions, and prompt facts upfront, then spawns specialists using domain-agnostic methods (quantitative modeling, constraint checking, risk analysis, compliance mapping) and prompt-derived checklists. Facts, file excerpts, computations, figures (unit, denominator, scope), assumptions, and decisions sit in a typed dependency graph. Each worker gets a compact brief from that graph, and any agent can message any other via typed envelopes (queries, conflict flags, revision requests) with hop limits.
2. Code Checks and Blind Review: Verbal self-review misses math slips and accepts persuasive drafts. Code extracts numbers and units, flags cross-worker entity collisions, checks source links, and runs math or constraints in an offline Python sandbox with SymPy and Z3. Three reviewers then audit unsupported claims, unsourced figures, and cross-step contradictions without seeing the worker's justification. Rejections cite node IDs and defect types. Changing a decision marks only dependent downstream nodes stale for rework; a defect counter and fixed cap stop loops.
3. Support Boundaries and Audited Synthesis: Every claim or figure must trace to the prompt, local files, computation, or optional search. Unsourced precision is cut to what can be derived. Needed inputs become declared assumptions with sensitivity thresholds; missing facts become open gaps. Synthesis writes one response from approved entries; a post-synthesis diff checks every figure and claim against the graph.
4. Offline-First, Model-Agnostic MCP Server: The server exposes MCP endpoints (stdio and Streamable HTTP) with progress updates and async tasks so any assistant can connect with its own keys or local models. File reading, ownership-locked staged editing, and code execution run offline; web search stays off unless enabled. Across small open-source and larger models, tight contexts, decoupled reasoning and extraction, code-backed math, and selective voting on planning and review gates sustain accuracy.

Implementation Plan:

Three phases:

1. Phase 1: Core Network, Graph and MCP Server
   - Build the lead planner, parallel runner, peer messaging, dependency graph, offline file and Python/SymPy/Z3 tools, and MCP server for remote keys and local models.
   - Run a multi-part task from an external assistant we did not write and inspect the graph and message log.
2. Phase 2: Review Loops, Invalidation and Support Gate
   - Add numeric and collision checks, blind reviewers for all three defect classes, dependent-node invalidation, bounded rework with assumption and gap fallback, and post-synthesis diffing.
   - Run fault tests with planted bad figures, contradictions, and unanswerable gaps to confirm defects are caught without loops.
3. Phase 3: Benchmarks and Model Comparison
   - Grade blind against our single-agent baseline across five unrelated domains with zero topic rules.
   - Compare small open-source and frontier models on blind win rate, contradiction rate, and unsupported-claim rate.

Expected Outcomes:

What we expect to show:

- Stronger blind answers than our single-agent baseline on the same model across five domains via an external MCP assistant.
- Zero internal contradictions and near-zero unsupported claims, with figures traced to sources, files, calculations, or assumptions and gaps marked.
- Competitive David vs. Goliath results, with a small open-source network challenging a single frontier model.

Conclusion:

More agents alone do not make answers reliable. Reliability comes from holding decisions as editable dependency state, checking figures and constraints with code before prose review, rerunning only affected work after a change, and marking unknowns plainly. Exposing this network over MCP lets any assistant hand off complex work and get consistent, checkable answers.

References:

1. Cemri et al. (2025), "Why Do Multi-Agent LLM Systems Fail?" (arXiv:2503.13657): Found 41% to 86.7% failure rates across seven frameworks (1,600+ traces) from specification gaps, misalignment, and weak verification.
2. Kim et al. (2025/2026), "Towards a Science of Scaling Agent Systems" (arXiv:2512.08296): Across 260 configurations, parallelism gained up to +80.8% on decomposable work and lost up to 70.0% on sequential planning. Centralized verification cut error amplification from 17.2x to 4.4x.
3. Kamoi et al. (2024), "When Can LLMs Actually Correct Their Own Mistakes?" (TACL, Vol. 12): Showed prompt-only self-correction fails without external feedback.
4. Snell et al. (2025), "Scaling LLM Test-Time Compute Optimally" (ICLR 2025): Showed test-time verification lets smaller models beat single-pass models up to 14x larger.

Keywords: Multi-Agent Systems, Model Context Protocol, Fact Verification, Dependency Graph, Chain of Command, SEED Hackathon 2026.
