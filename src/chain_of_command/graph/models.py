"""Frozen SCADG, verification, messaging, orchestration, and evaluation data schemas.

FROZEN SPINE FILE (Lane 1 — Ari): Teammates must not modify on feature branches
without a `[CONTRACT]` PR (`contract-change` label).
"""

from __future__ import annotations

from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from chain_of_command.config import ProfileName


def _utc_now() -> datetime:
    return datetime.now(UTC)


class StrictModel(BaseModel):
    """Strict Pydantic v2 base rejecting unknown/misspelled fields immediately."""

    model_config = ConfigDict(extra="forbid")


class EvidenceSourceType(StrEnum):
    FILE = "FILE"
    PYTHON_SANDBOX = "PYTHON_SANDBOX"
    Z3_SOLVER = "Z3_SOLVER"
    WEB_SEARCH = "WEB_SEARCH"
    WEB_FETCH = "WEB_FETCH"


class FigureOrigin(StrEnum):
    PROMPT = "PROMPT"
    FILE = "FILE"
    COMPUTED = "COMPUTED"
    WEB = "WEB"
    ASSUMPTION = "ASSUMPTION"
    STANDARD_CONSTANT = "STANDARD_CONSTANT"


class EpistemicTier(StrEnum):
    PROMPT_FACT = "PROMPT_FACT"
    SOURCE_VERIFIED = "SOURCE_VERIFIED"
    COMPUTED = "COMPUTED"
    DERIVED = "DERIVED"
    PARAMETRIC_PROPOSED = "PARAMETRIC_PROPOSED"
    PARAMETRIC_VERIFIED = "PARAMETRIC_VERIFIED"
    EXPLICIT_ASSUMPTION = "EXPLICIT_ASSUMPTION"
    KNOWLEDGE_GAP = "KNOWLEDGE_GAP"


class NodeStatus(StrEnum):
    PROPOSED = "PROPOSED"
    VERIFIED = "VERIFIED"
    DISPUTED = "DISPUTED"
    STALE = "STALE"
    BACKED_OFF = "BACKED_OFF"
    REJECTED = "REJECTED"
    SUPERSEDED = "SUPERSEDED"


class EdgeType(StrEnum):
    SUPPORTS = "SUPPORTS"
    DEPENDS_ON = "DEPENDS_ON"
    CONTRADICTS = "CONTRADICTS"
    SUPERSEDES = "SUPERSEDES"
    CONDITIONAL_ON = "CONDITIONAL_ON"


class DefectClass(StrEnum):
    UNSOURCED_FIGURE = "UNSOURCED_FIGURE"
    CONTRADICTION = "CONTRADICTION"
    UNSUPPORTED_CLAIM = "UNSUPPORTED_CLAIM"
    CONSTRAINT_VIOLATION = "CONSTRAINT_VIOLATION"
    HESITATION_FLAG = "HESITATION_FLAG"
    CITATION_FORGERY = "CITATION_FORGERY"
    UNIT_MISMATCH = "UNIT_MISMATCH"


class MessageIntent(StrEnum):
    INVALIDATION = "INVALIDATION"
    FLAG_CONFLICT = "FLAG_CONFLICT"
    REWORK_TICKET = "REWORK_TICKET"
    SHARE_CONSTRAINT = "SHARE_CONSTRAINT"
    SHARE_EVIDENCE = "SHARE_EVIDENCE"
    QUERY_PEER = "QUERY_PEER"
    ANSWER_PEER = "ANSWER_PEER"
    ESCALATE_LEAD = "ESCALATE_LEAD"


class TaskStatus(StrEnum):
    PENDING = "PENDING"
    READY = "READY"
    RUNNING = "RUNNING"
    AUDITING = "AUDITING"
    REWORK = "REWORK"
    STALE = "STALE"
    VERIFIED = "VERIFIED"
    BACKED_OFF = "BACKED_OFF"
    FAILED = "FAILED"


class RunState(StrEnum):
    PENDING = "PENDING"
    PLANNING = "PLANNING"
    RUNNING = "RUNNING"
    AUDITING = "AUDITING"
    SYNTHESIZING = "SYNTHESIZING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"


class LoopActionType(StrEnum):
    ACCEPT = "ACCEPT"
    REWORK = "REWORK"
    CONFORMAL_BACKOFF = "CONFORMAL_BACKOFF"
    BRANCH_CONDITIONAL = "BRANCH_CONDITIONAL"
    ROLLBACK_AND_BACKOFF = "ROLLBACK_AND_BACKOFF"


class LLMResponse(StrictModel):
    """Normalized LLM provider response."""

    text: str
    thinking: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    logprobs: list[dict[str, Any]] | None = None
    model: str = ""
    finish_reason: str | None = None


class ParsedOutput(StrictModel):
    """Structured extraction result from Think-Free -> Parse-Strict pipeline."""

    reasoning: str = ""
    thinking: str | None = None
    payload: dict[str, Any] | None = None
    parse_error: str | None = None


class HesitationFlag(StrictModel):
    """Detected mismatch between `<think>`/logprob uncertainty and confident output."""

    node_id: str
    claim_text: str
    matched_phrase: str
    evidence_snippet: str = ""
    severity: Literal["hard", "soft"] = "hard"


class PromptFactNode(StrictModel):
    """Immutable span pointer from the user prompt (`@P#`)."""

    id: str
    quote: str
    key: str = ""
    value: str = ""
    span_start: int = 0
    span_end: int = 0
    line_ref: str = ""
    immutable: bool = True


class EvidenceNode(StrictModel):
    """Immutable tool-logged observation (`@E#`)."""

    id: str
    source_type: EvidenceSourceType
    locator: str
    quote_or_stdout: str
    code: str | None = None
    code_hash: str | None = None
    url: str | None = None
    retrieved_at: str | None = None
    owner_agent: str = "system"
    verified: bool = True


class FigureNode(StrictModel):
    """Structured quantitative measurement/date/ratio (`@F#`)."""

    id: str
    entity: str
    metric: str
    value: float
    raw_text: str
    unit: str = ""
    denominator: str = "total"
    time_scope: str = "unspecified"
    origin: FigureOrigin
    source_ids: list[str] = Field(default_factory=list)
    owner_agent: str = "system"
    status: NodeStatus = NodeStatus.PROPOSED


class AssumptionNode(StrictModel):
    """Explicit assumption with sandbox-checked sensitivity (`@A#`)."""

    id: str
    statement: str
    parameter_name: str
    assumed_value_or_range: str
    sensitivity_threshold: str = ""
    owner_agent: str
    status: NodeStatus = NodeStatus.PROPOSED


class ClaimNode(StrictModel):
    """Atomic qualitative or derived assertion (`@C#`)."""

    id: str
    text: str
    epistemic_tier: EpistemicTier
    supported_by: list[str] = Field(default_factory=list)
    owner_agent: str
    status: NodeStatus = NodeStatus.PROPOSED
    centrality: float = 0.5


class DecisionNode(StrictModel):
    """Actionable recommendation/decision bound to lineage (`@D#`)."""

    id: str
    action: str
    rationale_ids: list[str] = Field(default_factory=list)
    depends_on: list[str] = Field(default_factory=list)
    conditional_on: list[str] = Field(default_factory=list)
    owner_agent: str
    status: NodeStatus = NodeStatus.PROPOSED


class ConstraintNode(StrictModel):
    """Executable Python/SymPy assertion enforced deterministically in Stage 3A (`@K#`)."""

    id: str
    description: str
    expression_py: str
    bound_keys: list[str] = Field(default_factory=list)
    owner_agent: str = "lead"
    status: NodeStatus = NodeStatus.PROPOSED


class GraphEdge(StrictModel):
    """Typed directed dependency/conflict edge between SCADG nodes."""

    source_id: str
    target_id: str
    edge_type: EdgeType
    reason: str = ""


class GraphDelta(StrictModel):
    """Flat delta payload emitted by Lead or a Specialist for OCC SCADG commit."""

    agent_id: str
    task_id: str
    prompt_facts: list[PromptFactNode] = Field(default_factory=list)
    evidence: list[EvidenceNode] = Field(default_factory=list)
    figures: list[FigureNode] = Field(default_factory=list)
    assumptions: list[AssumptionNode] = Field(default_factory=list)
    claims: list[ClaimNode] = Field(default_factory=list)
    decisions: list[DecisionNode] = Field(default_factory=list)
    constraints: list[ConstraintNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)


class CollisionRecord(StrictModel):
    """Detected numeric/metric collision on `(entity, metric, time_scope)`."""

    node_a: str
    node_b: str
    entity: str
    metric: str
    time_scope: str
    winning_node_id: str | None = None
    losing_node_id: str | None = None
    equal_tier: bool = False
    reason: str = ""


class CommitResult(StrictModel):
    """Outcome of an OCC SCADG delta commit."""

    accepted: bool
    new_version: int
    committed_node_ids: list[str] = Field(default_factory=list)
    collisions: list[CollisionRecord] = Field(default_factory=list)
    stale_node_ids: list[str] = Field(default_factory=list)
    conflict_reason: str | None = None


class RejectionTicket(StrictModel):
    """Falsification-proof rejection ticket emitted by Stage 3A or Stage 3B."""

    ticket_id: str
    target_node_id: str
    defect_class: DefectClass
    auditor_name: str
    concrete_evidence: str
    required_fix: str
    severity: Literal["hard", "soft"] = "hard"


class AuditVerdict(StrictModel):
    """Combined Stage 3A/3B verdict for a specialist submission or wave."""

    task_id: str
    passed: bool
    tickets: list[RejectionTicket] = Field(default_factory=list)
    promoted_node_ids: list[str] = Field(default_factory=list)
    auditor_calls_used: int = 0


class PeerEnvelope(StrictModel):
    """Typed priority message between any two agents in a run."""

    msg_id: str
    run_id: str
    from_agent: str
    to_agent: str
    intent: MessageIntent
    priority: int
    ref_node_ids: list[str] = Field(default_factory=list)
    payload: str
    hop_count: int = 0
    max_hops: int = 2
    correlation_id: str | None = None
    created_at: datetime = Field(default_factory=_utc_now)


class TaskNode(StrictModel):
    """DAG unit executed by a dynamically compiled specialist."""

    task_id: str
    title: str
    objective: str
    meta_skill: str
    depends_on: list[str] = Field(default_factory=list)
    forbidden_overlap: list[str] = Field(default_factory=list)
    verification_checklist: list[str] = Field(default_factory=list)
    owner_globs: list[str] = Field(default_factory=list)
    assigned_agent: str
    status: TaskStatus = TaskStatus.PENDING
    rework_count: int = 0


class ExecutionPlan(StrictModel):
    """Lead Architect's initial decomposed DAG and locked invariants."""

    run_id: str
    decomposable: bool
    decomposability_rationale: str
    global_invariants: list[str] = Field(default_factory=list)
    tasks: list[TaskNode] = Field(default_factory=list)
    constraints: list[ConstraintNode] = Field(default_factory=list)
    prompt_facts: list[PromptFactNode] = Field(default_factory=list)


class StagedPatch(StrictModel):
    """Pending or applied file edit staged inside `run_id`'s workspace isolation."""

    patch_id: str
    run_id: str
    agent_id: str
    relative_path: str
    new_content: str
    original_sha256: str | None = None
    applied: bool = False


class PatchBackup(StrictModel):
    """Pre-edit snapshot persisted in RunStore for atomic rollback_patches(run_id)."""

    run_id: str
    relative_path: str
    existed_before: bool
    previous_content: str | None = None


class SandboxResult(StrictModel):
    """Result of an isolated Python/SymPy/Z3 subprocess run."""

    ok: bool
    stdout: str = ""
    stderr: str = ""
    exit_code: int = 0
    duration_ms: float = 0.0
    peak_rss_mb: float = 0.0
    timed_out: bool = False
    error: str | None = None


class GraphSnapshot(StrictModel):
    """Serializable full state snapshot of a run's SCADG, tasks, rejections, and patches."""

    run_id: str
    version: int = 0
    prompt_facts: list[PromptFactNode] = Field(default_factory=list)
    evidence: list[EvidenceNode] = Field(default_factory=list)
    figures: list[FigureNode] = Field(default_factory=list)
    assumptions: list[AssumptionNode] = Field(default_factory=list)
    claims: list[ClaimNode] = Field(default_factory=list)
    decisions: list[DecisionNode] = Field(default_factory=list)
    constraints: list[ConstraintNode] = Field(default_factory=list)
    edges: list[GraphEdge] = Field(default_factory=list)
    tasks: list[TaskNode] = Field(default_factory=list)
    rejections: list[RejectionTicket] = Field(default_factory=list)
    patches: list[StagedPatch] = Field(default_factory=list)

    def all_node_ids(self) -> set[str]:
        """Return every registered node ID across all 7 SCADG node collections."""
        ids: set[str] = set()
        for coll in (
            self.prompt_facts,
            self.evidence,
            self.figures,
            self.assumptions,
            self.claims,
            self.decisions,
            self.constraints,
        ):
            ids.update(item.id for item in coll)
        return ids


class RunStatus(StrictModel):
    """Lifecycle status & resource telemetry for a team or baseline run."""

    run_id: str
    run_type: Literal["team", "baseline"]
    state: RunState
    profile: ProfileName
    model: str
    progress: float = 0.0
    phase: str = ""
    llm_calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    started_at: datetime = Field(default_factory=_utc_now)
    finished_at: datetime | None = None
    error: str | None = None


class RunResult(StrictModel):
    """Final returned artifact for an orchestrated multi-agent run."""

    run_id: str
    status: RunStatus
    final_answer: str
    snapshot: GraphSnapshot
    applied_patches: list[str] = Field(default_factory=list)
    blind_output: bool = True
    degraded_mode: bool = False


class BaselineResult(StrictModel):
    """Final returned artifact for a fair single-agent baseline run."""

    run_id: str
    status: RunStatus
    final_answer: str
    evidence: list[EvidenceNode] = Field(default_factory=list)
    applied_patches: list[str] = Field(default_factory=list)


class ProseAuditMetrics(StrictModel):
    """Symmetric post-hoc prose metrics computed identically for Team and Baseline."""

    run_id: str
    extracted_figures_count: int = 0
    unbacked_figures_count: int = 0
    unbacked_figures: list[str] = Field(default_factory=list)
    unverified_urls_count: int = 0
    assumption_markers: int = 0
    gap_markers: int = 0
    llm_calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    latency_sec: float = 0.0
    applied_patches_count: int = 0


class ComparisonReport(StrictModel):
    """Side-by-side symmetric evaluation & optional blind-judge verdict."""

    team: ProseAuditMetrics
    baseline: ProseAuditMetrics
    blind_winner: Literal["team", "baseline", "tie"] | None = None
    judge_rationale: str | None = None
    label_mapping: dict[str, str] = Field(default_factory=dict)


class LoopDecision(StrictModel):
    """Result from Monotonic LoopController determining next rework/back-off step."""

    action: LoopActionType
    reason: str
    defect_vector: tuple[int, int, int]
    target_node_ids: list[str] = Field(default_factory=list)
    rollback_version: int | None = None
