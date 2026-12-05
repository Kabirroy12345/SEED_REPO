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
    PatchBackup,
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


@pytest.mark.asyncio
async def test_fallback_comparator_matches_symmetric_and_streams_peer_message(
    tmp_path: Path,
) -> None:
    from chain_of_command.messaging.bus import MessageBus

    store = RunStore(tmp_path / "obs_fallback.db")
    try:
        prompt = "Growth was 14.2857% to $1200000."
        store.create_run(
            RunStatus(
                run_id="t_fb",
                run_type="team",
                state=RunState.COMPLETED,
                profile="slm",
                model="Qwen/Qwen3-8B",
            ),
            prompt,
        )
        store.save_graph_snapshot(
            GraphSnapshot(
                run_id="t_fb",
                evidence=[
                    EvidenceNode(
                        id="E_url",
                        source_type=EvidenceSourceType.WEB_FETCH,
                        locator="fetch://q4",
                        url="https://example.com/q4",
                        quote_or_stdout="Q4 release archive",
                    )
                ],
            )
        )
        store.append_event(
            "t_fb",
            "run_completed",
            {
                "final_answer": (
                    "Revenue rose 14.3% to $1.2M across 3 regions; see https://example.com/q4."
                )
            },
        )
        store.create_run(
            RunStatus(
                run_id="b_fb",
                run_type="baseline",
                state=RunState.COMPLETED,
                profile="slm",
                model="Qwen/Qwen3-8B",
            ),
            prompt,
        )
        store.append_event("b_fb", "run_completed", {"final_answer": "Growth was 14.3%."})

        # Fallback comparator (comparator=None) matches SymmetricComparator cleanly!
        app_fallback = create_observatory_app(store, comparator=None)
        app_sym = create_observatory_app(store, comparator=SymmetricComparator())
        with TestClient(app_fallback) as tc_fb, TestClient(app_sym) as tc_sym:
            fb_json = tc_fb.get("/api/compare?team=t_fb&baseline=b_fb&seed=5").json()
            sym_json = tc_sym.get("/api/compare?team=t_fb&baseline=b_fb&seed=5").json()
            assert fb_json["report"]["team"]["unbacked_figures_count"] == 0
            assert fb_json["report"]["team"]["unverified_urls_count"] == 0
            assert (
                fb_json["report"]["team"]["unbacked_figures_count"]
                == sym_json["report"]["team"]["unbacked_figures_count"]
            )
            assert (
                fb_json["report"]["team"]["unverified_urls_count"]
                == sym_json["report"]["team"]["unverified_urls_count"]
            )

            app_js = tc_fb.get("/static/app.js").text
            assert """.replaceAll('"', "&quot;")""" in app_js
            assert """.replaceAll("'", "&#39;")""" in app_js
            assert "setTimeout(" in app_js
            assert '"peer_message"' in app_js
            assert '"run_queued"' in app_js
            assert '"run_started"' in app_js
            assert '"baseline_tool_call"' in app_js

        # Verify real MessageBus `peer_message` event streams cleanly over Observatory SSE!
        bus = MessageBus("t_fb", store)
        bus.register("lead")

        async def _send_peer() -> None:
            await asyncio.sleep(0.05)
            await bus.send(
                PeerEnvelope(
                    msg_id="m_live",
                    run_id="t_fb",
                    from_agent="spec_1",
                    to_agent="lead",
                    intent=MessageIntent.SHARE_EVIDENCE,
                    priority=4,
                    payload="Live bus update",
                )
            )

        sender = asyncio.create_task(_send_peer())
        sse_lines: list[str] = []
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app_fallback),
            base_url="http://127.0.0.1",
        ) as client:
            async with client.stream("GET", "/api/runs/t_fb/stream?max_events=1") as resp:
                assert resp.status_code == 200
                async for line in resp.aiter_lines():
                    if line:
                        sse_lines.append(line)
        await sender
        assert "event: peer_message" in "\n".join(sse_lines)
    finally:
        store.close()


def test_observatory_launch_cancel_diffs_blind_scrub_and_offline_fonts(tmp_path: Path) -> None:
    store = RunStore(tmp_path / "obs_controls.db")
    try:
        _seed_store(store)
        store.save_patch_backups(
            [
                PatchBackup(
                    run_id="run_team_obs",
                    relative_path="cfg.json",
                    existed_before=True,
                    previous_content='{"cap": 900000}\n',
                )
            ]
        )
        store.append_event(
            "run_team_obs",
            "run_completed",
            {"final_answer": "Budget cap remains $1.2M [@F1] # [COMPUTED] per spec_1."},
        )

        # 1. Read-only mode reports capabilities=False and returns 501 on launch/cancel
        ro_app = create_observatory_app(store, comparator=SymmetricComparator())
        with TestClient(ro_app) as ro_client:
            assert ro_client.get("/favicon.ico").status_code == 200
            assert ro_client.get("/static/fonts/barlow-700.woff2").status_code == 200
            assert ro_client.get("/static/fonts/jetbrains-mono-500.woff2").status_code == 200
            assert ro_client.get("/api/capabilities").json()["can_launch"] is False
            assert ro_client.post("/api/runs/launch", json={"prompt": "test"}).status_code == 501
            assert ro_client.post("/api/runs/run_team_obs/cancel").status_code == 501

            runs_payload = ro_client.get("/api/runs").json()["runs"]
            assert any(r["prompt_preview"] for r in runs_payload)
            assert any(r["prompt_hash"] for r in runs_payload)

            detail = ro_client.get("/api/runs/run_team_obs").json()
            assert "view-verdict" in ro_client.get("/").text
            assert detail["prose_audit"]["unbacked_figures_count"] == 0
            p1_diff = detail["patch_diffs"]["p1"]
            assert p1_diff["has_backup"] is True
            assert p1_diff["additions"] == 1
            assert p1_diff["deletions"] == 1

            # Blind comparison scrubs @F1, # [COMPUTED], and spec_1 while keeping $1.2M intact
            cmp_data = ro_client.get("/api/compare?team=run_team_obs&baseline=run_base_obs").json()
            assert cmp_data["prompt_match"] is True
            team_col = "A" if cmp_data["label_mapping"]["A"] == "team" else "B"
            team_blind = cmp_data["responses"][team_col]
            assert "$1.2M" in team_blind
            assert "@F1" not in team_blind
            assert "[COMPUTED]" not in team_blind
            assert "spec_1" not in team_blind

        # 2. Wired launch/cancel callbacks work cleanly while preserving import isolation
        launched_payloads: list[dict[str, object]] = []
        cancelled_ids: list[str] = []

        async def _fake_launcher(payload: dict[str, object]) -> dict[str, object]:
            if payload.get("workspace_path") == "/etc":
                raise PermissionError("Escapes workspace_root")
            launched_payloads.append(payload)
            return {
                "mode": payload["mode"],
                "run_ids": ["run_new_123"],
                "primary_run_id": "run_new_123",
            }

        async def _fake_canceller(run_id: str) -> dict[str, object]:
            cancelled_ids.append(run_id)
            return {"run_id": run_id, "cancelled": True, "state": "CANCELLED"}

        live_app = create_observatory_app(
            store,
            comparator=SymmetricComparator(),
            run_launcher=_fake_launcher,
            run_canceller=_fake_canceller,
            runtime_defaults={"provider": "gemini", "model": "gemini-3.5-flash-lite"},
        )
        with TestClient(live_app) as client:
            caps = client.get("/api/capabilities").json()
            assert caps["can_launch"] is True
            assert caps["can_cancel"] is True

            assert client.post("/api/runs/launch", json={"prompt": "   "}).status_code == 400
            assert (
                client.post(
                    "/api/runs/launch",
                    json={"prompt": "hello", "mode": "invalid"},
                ).status_code
                == 400
            )
            assert (
                client.post(
                    "/api/runs/launch",
                    json={"prompt": "hello", "workspace_path": "/etc"},
                ).status_code
                == 403
            )

            ok = client.post(
                "/api/runs/launch",
                json={"prompt": "Verify 2+2", "mode": "ab_pair"},
            )
            assert ok.status_code == 202
            assert ok.json()["primary_run_id"] == "run_new_123"
            assert launched_payloads[0]["mode"] == "ab_pair"

            cancel_ok = client.post("/api/runs/run_team_obs/cancel")
            assert cancel_ok.status_code == 200
            assert cancel_ok.json()["cancelled"] is True
            assert cancelled_ids == ["run_team_obs"]
            assert client.post("/api/runs/missing_id/cancel").status_code == 404
    finally:
        store.close()
