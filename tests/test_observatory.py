"""Tests for Task 12: Read-only Starlette/SSE Observatory backend and 5-view web UI."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest
from starlette.testclient import TestClient

from chain_of_command.eval.metrics import SymmetricComparator
from chain_of_command.graph.models import (
    ClaimNode,
    DefectClass,
    EdgeType,
    EpistemicTier,
    EvidenceNode,
    EvidenceSourceType,
    FigureNode,
    FigureOrigin,
    GraphEdge,
    GraphSnapshot,
    MessageIntent,
    NodeStatus,
    PeerEnvelope,
    PromptFactNode,
    RejectionTicket,
    RunState,
    RunStatus,
    StagedPatch,
    TaskNode,
    TaskStatus,
)
from chain_of_command.graph.store import RunStore
from chain_of_command.observatory.app import create_observatory_app


def _seed_store(store: RunStore) -> None:
    store.create_run(
        RunStatus(
            run_id="run_team_obs",
            run_type="team",
            state=RunState.COMPLETED,
            profile="slm",
            model="Qwen/Qwen3-8B",
            progress=1.0,
            phase="completed",
            llm_calls=6,
            input_tokens=300,
            output_tokens=150,
        ),
        "Analyze latency and $1.2M cap.",
    )
    store.save_graph_snapshot(
        GraphSnapshot(
            run_id="run_team_obs",
            version=3,
            prompt_facts=[PromptFactNode(id="P1", quote="Budget cap is $1.2M.")],
            evidence=[
                EvidenceNode(
                    id="E1",
                    source_type=EvidenceSourceType.PYTHON_SANDBOX,
                    locator="sandbox://1",
                    quote_or_stdout="1200000",
                )
            ],
            figures=[
                FigureNode(
                    id="F1",
                    entity="ops",
                    metric="budget",
                    value=1.2,
                    raw_text="$1.2M",
                    unit="USD_M",
                    origin=FigureOrigin.PROMPT,
                    source_ids=["P1"],
                    status=NodeStatus.VERIFIED,
                )
            ],
            claims=[
                ClaimNode(
                    id="C1",
                    text="Budget cap is $1.2M.",
                    epistemic_tier=EpistemicTier.PROMPT_FACT,
                    supported_by=["P1"],
                    owner_agent="spec_1",
                    status=NodeStatus.VERIFIED,
                )
            ],
            edges=[GraphEdge(source_id="C1", target_id="P1", edge_type=EdgeType.DEPENDS_ON)],
            tasks=[
                TaskNode(
                    task_id="T1",
                    title="Budget Model",
                    objective="Verify $1.2M cap",
                    meta_skill="quantitative_modeler",
                    assigned_agent="spec_1",
                    status=TaskStatus.VERIFIED,
                )
            ],
            rejections=[
                RejectionTicket(
                    ticket_id="tk1",
                    target_node_id="C_old",
                    defect_class=DefectClass.UNSOURCED_FIGURE,
                    auditor_name="det_gate",
                    concrete_evidence="Removed unbacked 40%.",
                    required_fix="Compute or drop.",
                )
            ],
            patches=[
                StagedPatch(
                    patch_id="p1",
                    run_id="run_team_obs",
                    agent_id="spec_1",
                    relative_path="cfg.json",
                    new_content='{"cap": 1200000}\n',
                    applied=True,
                )
            ],
        )
    )
    store.save_message(
        PeerEnvelope(
            msg_id="msg_1",
            run_id="run_team_obs",
            from_agent="spec_1",
            to_agent="lead",
            intent=MessageIntent.SHARE_EVIDENCE,
            priority=4,
            payload="Shared @E1.",
        )
    )
    store.append_event(
        "run_team_obs",
        "run_completed",
        {"final_answer": "Budget cap remains $1.2M."},
    )

    store.create_run(
        RunStatus(
            run_id="run_base_obs",
            run_type="baseline",
            state=RunState.COMPLETED,
            profile="slm",
            model="Qwen/Qwen3-8B",
            progress=1.0,
            phase="completed",
            llm_calls=2,
            input_tokens=150,
            output_tokens=90,
        ),
        "Analyze latency and $1.2M cap.",
    )
    store.save_graph_snapshot(GraphSnapshot(run_id="run_base_obs", version=1))
    store.append_event(
        "run_base_obs",
        "run_completed",
        {"final_answer": "Budget cap is $1.2M with 35% estimated overhead."},
    )


def test_observatory_html_runs_compare_and_404(tmp_path: Path) -> None:
    store = RunStore(tmp_path / "obs.db")
    try:
        _seed_store(store)
        app = create_observatory_app(store, comparator=SymmetricComparator())

        with TestClient(app) as client:
            home = client.get("/")
            assert home.status_code == 200
            html = home.text
            for view_id in ("view-dag", "view-scadg", "view-comms", "view-rework", "view-compare"):
                assert view_id in html

            assert client.get("/static/styles.css").status_code == 200
            assert client.get("/static/app.js").status_code == 200

            detail = client.get("/api/runs/run_team_obs")
            assert detail.status_code == 200
            body = detail.json()
            assert body["snapshot"]["version"] == 3
            assert len(body["snapshot"]["tasks"]) == 1
            assert len(body["messages"]) == 1
            assert len(body["snapshot"]["rejections"]) == 1
            assert len(body["snapshot"]["patches"]) == 1

            missing = client.get("/api/runs/does_not_exist")
            assert missing.status_code == 404

            cmp_res = client.get("/api/compare?team=run_team_obs&baseline=run_base_obs&seed=7")
            assert cmp_res.status_code == 200
            cmp_data = cmp_res.json()
            assert set(cmp_data["label_mapping"].keys()) == {"A", "B"}
            assert set(cmp_data["label_mapping"].values()) == {"team", "baseline"}
            assert cmp_data["report"]["team"]["unbacked_figures_count"] == 0
            assert cmp_data["report"]["baseline"]["unbacked_figures_count"] == 1
    finally:
        store.close()


@pytest.mark.asyncio
async def test_observatory_sse_streams_live_events(tmp_path: Path) -> None:
    store = RunStore(tmp_path / "sse.db")
    try:
        _seed_store(store)
        app = create_observatory_app(store)

        async def _emit_later() -> None:
            await asyncio.sleep(0.05)
            store.append_event("run_team_obs", "node_committed", {"node_id": "C_live"})

        emitter = asyncio.create_task(_emit_later())
        chunks: list[str] = []
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://127.0.0.1",
        ) as client:
            async with client.stream(
                "GET",
                "/api/runs/run_team_obs/stream?max_events=1",
            ) as resp:
                assert resp.status_code == 200
                async for line in resp.aiter_lines():
                    if line:
                        chunks.append(line)

        await emitter
        joined = "\n".join(chunks)
        assert "event: snapshot_sync" in joined
        assert "event: node_committed" in joined
        assert "C_live" in joined
        assert (
            json.loads([c[6:] for c in chunks if c.startswith("data: ") and "C_live" in c][0])[
                "payload"
            ]["node_id"]
            == "C_live"
        )
    finally:
        store.close()
