"""Frozen schema, protocol compliance, serialization, and lazy-import guard tests.

FROZEN CONTRACT TESTS: Do not edit or delete on feature branches without a
`[CONTRACT]` PR carrying the `contract-change` label.
"""

from __future__ import annotations

import ast
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

from chain_of_command.contracts import (
    DeterministicGateProtocol,
    LLMClientProtocol,
    MessageBusProtocol,
    OrchestratorProtocol,
    RunStoreProtocol,
    SandboxProtocol,
    SCADGProtocol,
)
from chain_of_command.graph.models import (
    ClaimNode,
    ComparisonReport,
    EpistemicTier,
    EvidenceNode,
    EvidenceSourceType,
    ExecutionPlan,
    FigureNode,
    FigureOrigin,
    GraphSnapshot,
    PromptFactNode,
    ProseAuditMetrics,
    RunResult,
    RunState,
    RunStatus,
    TaskNode,
)
from tests.fakes import (
    FakeDeterministicGate,
    FakeLLMClient,
    FakeMessageBus,
    FakeOrchestrator,
    FakeRunStore,
    FakeSandbox,
    FakeSCADG,
)


def test_official_fakes_satisfy_frozen_protocols() -> None:
    assert isinstance(FakeLLMClient(), LLMClientProtocol)
    assert isinstance(FakeRunStore(), RunStoreProtocol)
    assert isinstance(FakeSCADG(), SCADGProtocol)
    assert isinstance(FakeMessageBus(), MessageBusProtocol)
    assert isinstance(FakeSandbox(), SandboxProtocol)
    assert isinstance(FakeDeterministicGate(), DeterministicGateProtocol)
    assert isinstance(FakeOrchestrator(), OrchestratorProtocol)


def test_strict_models_reject_unknown_or_misspelled_fields() -> None:
    with pytest.raises(ValidationError):
        FigureNode(
            id="F1",
            entity="acme",
            metric="revenue",
            val=120.0,  # type: ignore[call-arg] # reason: intentional negative test for extra="forbid"
            raw_text="$120",
            origin=FigureOrigin.PROMPT,
        )

    with pytest.raises(ValidationError):
        PromptFactNode(
            id="P1",
            quote="Budget is $2M",
            unexpected_flag=True,  # type: ignore[call-arg] # reason: intentional negative test for extra="forbid"
        )


def test_json_roundtrip_core_artifacts() -> None:
    snapshot = GraphSnapshot(
        run_id="run_roundtrip",
        version=3,
        prompt_facts=[PromptFactNode(id="P1", quote="Budget cap is $2M")],
        evidence=[
            EvidenceNode(
                id="E1",
                source_type=EvidenceSourceType.PYTHON_SANDBOX,
                locator="sandbox://1",
                quote_or_stdout="2000000",
            )
        ],
        figures=[
            FigureNode(
                id="F1",
                entity="project",
                metric="budget",
                value=2_000_000.0,
                raw_text="$2M",
                unit="USD",
                origin=FigureOrigin.PROMPT,
                source_ids=["P1"],
            )
        ],
        claims=[
            ClaimNode(
                id="C1",
                text="Budget cap equals $2M.",
                epistemic_tier=EpistemicTier.PROMPT_FACT,
                supported_by=["P1", "F1"],
                owner_agent="spec_1",
            )
        ],
    )
    assert snapshot.all_node_ids() == {"P1", "E1", "F1", "C1"}
    restored_snap = GraphSnapshot.model_validate_json(snapshot.model_dump_json())
    assert restored_snap == snapshot

    plan = ExecutionPlan(
        run_id="run_roundtrip",
        decomposable=True,
        decomposability_rationale="Two disjoint tracks",
        global_invariants=["total_cost <= 2000000"],
        tasks=[
            TaskNode(
                task_id="T1",
                title="Cost Model",
                objective="Compute cost breakdown",
                meta_skill="quantitative_modeler",
                assigned_agent="spec_1",
            )
        ],
    )
    assert ExecutionPlan.model_validate_json(plan.model_dump_json()) == plan

    run_res = RunResult(
        run_id="run_roundtrip",
        status=RunStatus(
            run_id="run_roundtrip",
            run_type="team",
            state=RunState.COMPLETED,
            profile="low_mem",
            model="qwen2.5:7b-instruct",
            progress=1.0,
        ),
        final_answer="Done.",
        snapshot=snapshot,
    )
    assert RunResult.model_validate_json(run_res.model_dump_json()) == run_res

    report = ComparisonReport(
        team=ProseAuditMetrics(run_id="team_1", unbacked_figures_count=0),
        baseline=ProseAuditMetrics(run_id="base_1", unbacked_figures_count=2),
        blind_winner="team",
        label_mapping={"A": "team", "B": "baseline"},
    )
    assert ComparisonReport.model_validate_json(report.model_dump_json()) == report


def test_host_process_forbids_heavy_imports() -> None:
    forbidden = {"sympy", "z3", "torch", "transformers"}
    for mod in forbidden:
        assert mod not in sys.modules

    src_root = Path(__file__).resolve().parents[2] / "src" / "chain_of_command"
    for py_file in src_root.rglob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names = {alias.name.split(".")[0] for alias in node.names}
                overlap = names & forbidden
                assert not overlap, f"Forbidden host import {overlap} in {py_file}"
            elif isinstance(node, ast.ImportFrom) and node.module:
                root_mod = node.module.split(".")[0]
                assert root_mod not in forbidden, f"Forbidden host import {root_mod} in {py_file}"
