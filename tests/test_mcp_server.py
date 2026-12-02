"""Tests for Task 11: MCPServer (in-memory + Streamable HTTP + BYOK + Async Tasks + Resources) & CLI."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any, Literal

import pytest
import uvicorn
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared._httpx_utils import create_mcp_http_client

from chain_of_command import cli
from chain_of_command.config import RuntimeConfig, resolve_config
from chain_of_command.graph.models import (
    DefectClass,
    EvidenceNode,
    EvidenceSourceType,
    GraphSnapshot,
    MessageIntent,
    PeerEnvelope,
    RejectionTicket,
    RunResult,
    RunState,
    RunStatus,
)
from chain_of_command.graph.store import RunStore
from chain_of_command.mcp_server.server import create_mcp_server, create_streamable_http_app
from chain_of_command.tools.workspace import WorkspaceTools
from tests.fakes import FakeSCADG


def _get_process_rss_mb() -> float:
    proc_status = Path("/proc/self/status")
    if proc_status.exists():
        for line in proc_status.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("VmRSS:"):
                return float(line.split()[1]) / 1024.0
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class _PMC(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        handle = ctypes.windll.kernel32.GetCurrentProcess()
        pmc = _PMC()
        pmc.cb = ctypes.sizeof(pmc)
        if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb):
            return float(pmc.WorkingSetSize) / (1024.0 * 1024.0)
    return 0.0


class _RecordingOrchestrator:
    """Deterministic `OrchestratorProtocol` recording resolved config, progress, and cancellation."""

    def __init__(
        self,
        config: RuntimeConfig,
        store: RunStore,
        seen_configs: list[RuntimeConfig],
        *,
        delay_sec: float = 0.0,
    ) -> None:
        self._config = config
        self._store = store
        self._seen = seen_configs
        self._delay_sec = delay_sec
        self._seen.append(config)

    async def run(
        self,
        prompt: str,
        *,
        run_id: str | None = None,
        workspace_path: Path | None = None,
        apply_patches: bool = True,
        blind_output: bool = True,
        progress_cb: Any = None,
    ) -> RunResult:
        rid = run_id or "run_mcp_1"
        if progress_cb is not None:
            res = progress_cb(0.25, "planning")
            if asyncio.iscoroutine(res):
                await res

        if self._delay_sec > 0:
            await asyncio.sleep(self._delay_sec)

        if progress_cb is not None:
            res = progress_cb(1.0, "completed")
            if asyncio.iscoroutine(res):
                await res

        status = RunStatus(
            run_id=rid,
            run_type="team",
            state=RunState.COMPLETED,
            profile=self._config.profile.name,
            model=self._config.endpoint.model,
            progress=1.0,
            phase="completed",
            llm_calls=3,
            input_tokens=90,
            output_tokens=45,
        )
        snapshot = GraphSnapshot(
            run_id=rid,
            version=2,
            evidence=[
                EvidenceNode(
                    id="E1",
                    source_type=EvidenceSourceType.PYTHON_SANDBOX,
                    locator="sandbox://calc",
                    quote_or_stdout="42",
                )
            ],
            rejections=[
                RejectionTicket(
                    ticket_id="t_1",
                    target_node_id="C1",
                    defect_class=DefectClass.UNSOURCED_FIGURE,
                    auditor_name="det_gate",
                    concrete_evidence="Caught 99% before rework.",
                    required_fix="Remove 99%.",
                )
            ],
        )
        self._store.save_message(
            PeerEnvelope(
                msg_id="m_1",
                run_id=rid,
                from_agent="spec_1",
                to_agent="lead",
                intent=MessageIntent.SHARE_EVIDENCE,
                priority=4,
                payload="Verified answer 42.",
            )
        )
        return RunResult(
            run_id=rid,
            status=status,
            final_answer=f"Verified answer for '{prompt}' is 42. spec_1",
            snapshot=snapshot,
            applied_patches=[],
            blind_output=blind_output,
        )


@pytest.mark.asyncio
async def test_mcp_tools_resources_progress_configure_and_host_rss(tmp_path: Path) -> None:
    cfg = resolve_config(env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-env"})
    store = RunStore(tmp_path / "mcp.db")
    seen_configs: list[RuntimeConfig] = []

    try:
        mcp, _state = create_mcp_server(
            cfg,
            store,
            orchestrator_factory=lambda c, s: _RecordingOrchestrator(c, s, seen_configs),  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
        )

        # Host RSS & lazy-import check
        assert "sympy" not in sys.modules
        assert "z3" not in sys.modules
        rss_mb = _get_process_rss_mb()
        if rss_mb > 0:
            assert rss_mb < 150.0, f"Host RSS {rss_mb:.1f} MB exceeded 150 MB cap"

        async with Client(mcp, mode="auto") as client:
            tools_res = await client.list_tools()
            tool_names = {t.name for t in tools_res.tools}
            assert tool_names == {
                "solve_task",
                "start_task",
                "get_task_status",
                "get_task_result",
                "cancel_task",
                "rollback_patches",
                "configure_model",
                "run_baseline",
                "compare_runs",
            }

            resources_res = await client.list_resources()
            templates_res = await client.list_resource_templates()
            assert {str(r.uri) for r in resources_res.resources} == {"chain://runs"}
            assert {t.uri_template for t in templates_res.resource_templates} == {
                "chain://runs/{run_id}/summary",
                "chain://runs/{run_id}/graph",
                "chain://runs/{run_id}/messages",
                "chain://runs/{run_id}/audit",
                "chain://runs/{run_id}/patches",
            }

            # configure_model zero-restart BYOK switch
            cfg_call = await client.call_tool(
                "configure_model",
                {
                    "provider": "vllm",
                    "model": "Qwen/Qwen3-8B",
                    "base_url": "https://demo.trycloudflare.com/v1",
                },
            )
            assert cfg_call.is_error is False
            cfg_data = json.loads(cfg_call.content[0].text)  # type: ignore[union-attr] # reason: TextContent in test
            assert cfg_data["provider"] == "vllm"
            assert cfg_data["profile"] == "slm"
            assert cfg_data["api_key_configured"] is False

            # solve_task emits progress and strips internal spec_1 chatter when blind_output=True
            progress_events: list[tuple[float, float | None, str | None]] = []

            async def _on_progress(
                progress: float, total: float | None, message: str | None
            ) -> None:
                progress_events.append((progress, total, message))

            solve_res = await client.call_tool(
                "solve_task",
                {"prompt": "Analyze value 42", "blind_output": True},
                progress_callback=_on_progress,
                meta={"x-llm-api-key": "meta-override-key"},
            )
            assert solve_res.is_error is False
            answer_text = solve_res.content[0].text  # type: ignore[union-attr] # reason: TextContent in test
            assert "42" in answer_text
            assert "spec_1" not in answer_text
            assert len(progress_events) >= 2
            assert seen_configs[-1].endpoint.api_key == "meta-override-key"

            # Verify all 6 chain:// resources for run_mcp_1
            runs_json = json.loads((await client.read_resource("chain://runs")).contents[0].text)  # type: ignore[union-attr] # reason: TextResourceContents
            assert any(r["run_id"] == "run_mcp_1" for r in runs_json["runs"])
            for suffix in ("summary", "graph", "messages", "audit", "patches"):
                payload = json.loads(
                    (await client.read_resource(f"chain://runs/run_mcp_1/{suffix}"))
                    .contents[0]
                    .text  # type: ignore[union-attr] # reason: TextResourceContents
                )
                assert isinstance(payload, dict)

            # rollback_patches restores workspace edits via MCP
            ws_dir = tmp_path / "ws_rb"
            ws_dir.mkdir()
            target = ws_dir / "note.txt"
            target.write_text("ORIGINAL\n", encoding="utf-8")
            ws = WorkspaceTools(ws_dir, FakeSCADG("run_rb"), run_id="run_rb")
            ws.stage_file_edit("spec_1", "note.txt", "MODIFIED\n")
            await ws.apply_run_patches("run_rb", store)
            assert target.read_text(encoding="utf-8") == "MODIFIED\n"

            rb_res = await client.call_tool("rollback_patches", {"run_id": "run_rb"})
            assert rb_res.is_error is False
            assert target.read_text(encoding="utf-8") == "ORIGINAL\n"
    finally:
        store.close()


@pytest.mark.asyncio
async def test_mcp_async_start_get_and_cancel_task(tmp_path: Path) -> None:
    cfg = resolve_config(env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-test"})
    store = RunStore(tmp_path / "async_tasks.db")
    seen_configs: list[RuntimeConfig] = []

    try:
        mcp, _state = create_mcp_server(
            cfg,
            store,
            orchestrator_factory=lambda c, s: _RecordingOrchestrator(
                c,
                s,  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
                seen_configs,
                delay_sec=0.05,
            ),
        )
        async with Client(mcp, mode="legacy") as client:
            started = await client.call_tool("start_task", {"prompt": "Quick async run"})
            started_data = json.loads(started.content[0].text)  # type: ignore[union-attr] # reason: TextContent
            rid = started_data["run_id"]

            status_res = await client.call_tool("get_task_status", {"run_id": rid})
            assert json.loads(status_res.content[0].text)["run_id"] == rid  # type: ignore[union-attr] # reason: TextContent

            result_res = await client.call_tool("get_task_result", {"run_id": rid})
            assert "42" in result_res.content[0].text  # type: ignore[union-attr] # reason: TextContent

        # Slow task cancelled cleanly via cancel_task
        mcp_slow, _slow_state = create_mcp_server(
            cfg,
            store,
            orchestrator_factory=lambda c, s: _RecordingOrchestrator(
                c,
                s,  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
                seen_configs,
                delay_sec=5.0,
            ),
        )
        async with Client(mcp_slow, mode="legacy") as client_slow:
            started2 = await client_slow.call_tool("start_task", {"prompt": "Slow run"})
            rid2 = json.loads(started2.content[0].text)["run_id"]  # type: ignore[union-attr] # reason: TextContent
            await asyncio.sleep(0.02)

            cancel_res = await client_slow.call_tool("cancel_task", {"run_id": rid2})
            cancel_data = json.loads(cancel_res.content[0].text)  # type: ignore[union-attr] # reason: TextContent
            assert cancel_data["cancelled"] is True
            assert cancel_data["state"] == "CANCELLED"
            st2 = store.get_run_status(rid2)
            assert st2 is not None and st2.state == RunState.CANCELLED
    finally:
        store.close()


@pytest.mark.asyncio
async def test_streamable_http_byok_header_middleware_precedence(tmp_path: Path) -> None:
    cfg = resolve_config(env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-env"})
    store = RunStore(tmp_path / "http.db")
    seen_configs: list[RuntimeConfig] = []

    try:
        mcp, _state = create_mcp_server(
            cfg,
            store,
            orchestrator_factory=lambda c, s: _RecordingOrchestrator(c, s, seen_configs),  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
        )
        app = create_streamable_http_app(mcp, host="127.0.0.1", stateless_http=True)

        # Serve briefly on ephemeral localhost port to test real Streamable HTTP + X-LLM-* headers
        uv_cfg = uvicorn.Config(app, host="127.0.0.1", port=0, log_level="error")
        server = uvicorn.Server(uv_cfg)
        serve_task = asyncio.create_task(server.serve())
        while not server.started:
            await asyncio.sleep(0.02)
        port = server.servers[0].sockets[0].getsockname()[1]

        try:
            async with create_mcp_http_client(
                headers={
                    "X-LLM-Provider": "anthropic",
                    "X-LLM-Model": "claude-opus-4-5",
                    "X-LLM-API-Key": "header-ant-key",
                }
            ) as http_client:
                transport = streamable_http_client(
                    f"http://127.0.0.1:{port}/mcp",
                    http_client=http_client,
                )
                async with Client(transport, mode="auto") as client:
                    res = await client.call_tool(
                        "solve_task",
                        {"prompt": "HTTP BYOK test", "model_override": "gpt-4.1-mini"},
                    )
                    assert res.is_error is False
                    # HTTP header layer overrides tool_args, configure_model, and env!
                    assert seen_configs[-1].endpoint.provider == "anthropic"
                    assert seen_configs[-1].endpoint.model == "claude-opus-4-5"
                    assert seen_configs[-1].endpoint.api_key == "header-ant-key"
        finally:
            server.should_exit = True
            await serve_task
    finally:
        store.close()


def test_cli_help_and_version(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main([]) == 0
    out = capsys.readouterr().out
    assert "serve" in out and "run" in out and "ui" in out and "eval" in out
    assert "sympy" not in sys.modules
    assert "z3" not in sys.modules
    assert os.getpid() > 0


def test_cli_run_baseline_json_smoke(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    from chain_of_command.agents.baseline import SingleAgentBaseline
    from tests.fakes import FakeLLMClient

    def _stub_baseline(cfg: RuntimeConfig, store: RunStore) -> SingleAgentBaseline:
        return SingleAgentBaseline(
            cfg,
            store,  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
            llm_client=FakeLLMClient([json.dumps({"final_answer": "CLI baseline ok: $100."})]),
        )

    monkeypatch.setattr(cli, "SingleAgentBaseline", _stub_baseline)
    code = cli.main(
        [
            "run",
            "--baseline",
            "--json",
            "--provider",
            "openai",
            "--data-dir",
            str(tmp_path / "cli_run_coc"),
            "Report $100 figure.",
        ]
    )
    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["final_answer"] == "CLI baseline ok: $100."
    assert payload["status"]["run_type"] == "baseline"


@pytest.mark.asyncio
async def test_mcp_rollback_unknown_run_raises_tool_error(tmp_path: Path) -> None:
    cfg = resolve_config(env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-test"})
    store = RunStore(tmp_path / "rb_err.db")
    try:
        mcp, _state = create_mcp_server(cfg, store)
        async with Client(mcp, mode="legacy") as client:
            res = await client.call_tool("rollback_patches", {"run_id": "nonexistent_run"})
            assert res.is_error is True
    finally:
        store.close()


@pytest.mark.asyncio
async def test_start_task_run_baseline_and_rollback_enforce_workspace_jail(tmp_path: Path) -> None:
    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()
    secret = outside / "secret.txt"
    secret.write_text("KEEP_ME\n", encoding="utf-8")

    cfg = resolve_config(
        env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-test"},
        tool_args={"workspace_root": str(allowed)},
    )
    store = RunStore(tmp_path / "jail.db")
    seen_configs: list[RuntimeConfig] = []

    try:
        mcp, _state = create_mcp_server(
            cfg,
            store,
            orchestrator_factory=lambda c, s: _RecordingOrchestrator(c, s, seen_configs),  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
        )
        # Seed a forged run attempting rollback targeting outside directory
        store.create_run(
            RunStatus(
                run_id="forged_rb",
                run_type="team",
                state=RunState.COMPLETED,
                profile="slm",
                model="gpt-4.1-mini",
            ),
            "Forged rollback test",
        )
        from chain_of_command.graph.models import PatchBackup

        store.save_patch_backups(
            [
                PatchBackup(
                    run_id="forged_rb",
                    relative_path="secret.txt",
                    existed_before=True,
                    previous_content="OVERWRITTEN\n",
                )
            ]
        )
        store.append_event(
            "forged_rb", "patches_applied", {"jail_root": str(outside), "paths": ["secret.txt"]}
        )

        async with Client(mcp, mode="legacy") as client:
            res_start = await client.call_tool(
                "start_task",
                {"prompt": "Escape attempt", "workspace_path": str(outside)},
            )
            assert res_start.is_error is True
            assert len(seen_configs) == 0
            assert store.get_run_status("forged_rb") is not None
            assert len(store.list_runs()) == 1

            res_base = await client.call_tool(
                "run_baseline",
                {"prompt": "Escape baseline", "workspace_path": str(outside)},
            )
            assert res_base.is_error is True

            res_rb = await client.call_tool("rollback_patches", {"run_id": "forged_rb"})
            assert res_rb.is_error is True
            assert secret.read_text(encoding="utf-8") == "KEEP_ME\n"
    finally:
        store.close()


@pytest.mark.asyncio
async def test_compare_runs_requires_judge_provider_and_cli_preserves_base_url(
    tmp_path: Path,
) -> None:
    cfg = resolve_config(env={"COC_LLM_PROVIDER": "ollama", "COC_LLM_MODEL": "qwen3:8b"})
    store = RunStore(tmp_path / "judge_cfg.db")
    try:
        runs_spec: tuple[tuple[str, Literal["team", "baseline"]], ...] = (
            ("t1", "team"),
            ("b1", "baseline"),
        )
        for rid, rtype in runs_spec:
            store.create_run(
                RunStatus(
                    run_id=rid,
                    run_type=rtype,
                    state=RunState.COMPLETED,
                    profile="slm",
                    model="qwen3:8b",
                ),
                "Prompt $10",
            )
            store.append_event(rid, "run_completed", {"final_answer": "Value is $10."})

        mcp, _state = create_mcp_server(cfg, store)
        async with Client(mcp, mode="legacy") as client:
            err_res = await client.call_tool(
                "compare_runs",
                {
                    "team_run_id": "t1",
                    "baseline_run_id": "b1",
                    "judge_model": "gpt-4.1",
                },
            )
            assert err_res.is_error is True

        vllm_cfg = resolve_config(
            tool_args={
                "provider": "vllm",
                "model": "Qwen/Qwen3-8B",
                "base_url": "https://abc.trycloudflare.com/v1",
            }
        )
        same_prov_judge = cli._build_eval_subconfig(
            vllm_cfg,
            provider=None,
            model="Qwen/Qwen3-14B",
            base_url=None,
        )
        assert same_prov_judge is not None
        assert same_prov_judge.endpoint.provider == "vllm"
        assert same_prov_judge.endpoint.base_url == "https://abc.trycloudflare.com/v1"

        explicit_url_judge = cli._build_eval_subconfig(
            vllm_cfg,
            provider="vllm",
            model="Qwen/Qwen3-14B",
            base_url="https://judge.trycloudflare.com/v1",
        )
        assert explicit_url_judge is not None
        assert explicit_url_judge.endpoint.base_url == "https://judge.trycloudflare.com/v1"

        parser = cli.build_parser()
        parsed = parser.parse_args(["eval", "--worlds", "--judge-base-url", "https://j.local/v1"])
        assert parsed.judge_base_url == "https://j.local/v1"
    finally:
        store.close()


@pytest.mark.asyncio
async def test_server_runtime_state_evicts_tasks_and_bounds_cache(tmp_path: Path) -> None:
    cfg = resolve_config(env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-test"})
    store = RunStore(tmp_path / "bounded.db")
    seen_configs: list[RuntimeConfig] = []
    try:
        mcp, state = create_mcp_server(
            cfg,
            store,
            orchestrator_factory=lambda c, s: _RecordingOrchestrator(c, s, seen_configs),  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
        )
        state.max_cached_results = 4
        run_ids: list[str] = []
        async with Client(mcp, mode="legacy") as client:
            for idx in range(7):
                started = await client.call_tool("start_task", {"prompt": f"Run {idx}"})
                rid = json.loads(started.content[0].text)["run_id"]  # type: ignore[union-attr] # reason: TextContent
                run_ids.append(rid)
                await client.call_tool("get_task_result", {"run_id": rid})
            await asyncio.sleep(0.02)

            assert len(state.tasks) == 0
            assert len(state.results) == 4
            assert run_ids[0] not in state.results

            # Even evicted runs remain readable from RunStore via get_task_result
            old_res = await client.call_tool(
                "get_task_result", {"run_id": run_ids[0], "blind_output": False}
            )
            assert old_res.is_error is False
            old_payload = json.loads(old_res.content[0].text)  # type: ignore[union-attr] # reason: TextContent
            assert old_payload["run_id"] == run_ids[0]
            assert "42" in old_payload["final_answer"]
    finally:
        store.close()


def test_http_allowed_hosts_bearer_auth_and_non_loopback_warning(tmp_path: Path) -> None:
    cfg = resolve_config(env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-test"})
    store = RunStore(tmp_path / "sec_http.db")
    try:
        mcp, _state = create_mcp_server(cfg, store)
        with pytest.warns(RuntimeWarning, match="non-loopback"):
            create_streamable_http_app(mcp, host="0.0.0.0", stateless_http=True)

        guarded = create_streamable_http_app(
            mcp,
            host="0.0.0.0",
            stateless_http=True,
            allowed_hosts=["trusted.local:8000"],
            bearer_token="secret-tok",
        )
        from starlette.testclient import TestClient

        with TestClient(guarded) as tc:
            bad_host = tc.post(
                "/mcp",
                headers={"Host": "evil.example:8000", "Authorization": "Bearer secret-tok"},
                json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
            )
            assert bad_host.status_code in {400, 421}

            bad_auth = tc.post(
                "/mcp",
                headers={"Host": "trusted.local:8000"},
                json={"jsonrpc": "2.0", "id": 1, "method": "initialize"},
            )
            assert bad_auth.status_code == 401
    finally:
        store.close()


def test_resolve_default_orchestrator_wires_real_main_orchestrator(tmp_path: Path) -> None:
    from chain_of_command.contracts import OrchestratorProtocol
    from chain_of_command.mcp_server.server import resolve_default_orchestrator
    from chain_of_command.scheduler.orchestrator import RunOrchestrator

    cfg = resolve_config(env={"COC_LLM_PROVIDER": "openai", "OPENAI_API_KEY": "sk-test"})
    store = RunStore(tmp_path / "real_orch.db")
    try:
        orch = resolve_default_orchestrator(cfg, store)  # type: ignore[arg-type] # reason: RunStore satisfies RunStoreProtocol
        assert isinstance(orch, RunOrchestrator)
        assert isinstance(orch, OrchestratorProtocol)
    finally:
        store.close()
