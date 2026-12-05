"""Starlette/SSE Observatory backend (`import-linter` isolated from agents/tools/llm).

Owned by Lane 3 (Tejas). Reads from `RunStoreProtocol` and `ComparatorProtocol`, and
accepts optional dependency-injected `run_launcher` / `run_canceller` callbacks from
`cli.py` so Observatory stays 100% isolated from `agents`, `scheduler`, `tools`, and `llm`.
"""

from __future__ import annotations

import asyncio
import json
import random
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from chain_of_command.contracts import ComparatorProtocol, RunStoreProtocol
from chain_of_command.graph.models import ComparisonReport, GraphSnapshot, ProseAuditMetrics
from chain_of_command.observatory._shared import (
    LightweightProseMatcher,
    build_patch_diffs,
    compute_prompt_hash,
    extract_prompt_preview,
    extract_verified_evidence_texts,
    read_final_answer,
    read_store_events,
    read_store_prompt,
    scrub_blind_output,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"

RunLauncher = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]
RunCanceller = Callable[[str], Awaitable[dict[str, Any]]]

_FAVICON_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
    '<rect width="32" height="32" rx="4" fill="#FFCC00"/>'
    '<rect x="3" y="3" width="26" height="26" rx="2" fill="none" stroke="#0B0B0B" stroke-width="2.5"/>'
    '<path d="M9 16h13m-5-5 5 5-5 5" fill="none" stroke="#0B0B0B" stroke-width="2.8" '
    'stroke-linecap="square" stroke-linejoin="miter"/>'
    "</svg>"
)

_ASSUMPTION_RE = re.compile(
    r"(?:\[(?:EXPLICIT_)?ASSUMPTION\]|\[CONDITIONAL(?:_BRANCH)?\]|"
    r"\b(?:assumed|assuming|explicit\s+assumption|sensitivity\s+threshold|conditional\s+on)\b)",
    re.IGNORECASE,
)
_GAP_RE = re.compile(
    r"(?:\[KNOWLEDGE_GAP\]|\b(?:knowledge\s+gap|missing\s+(?:fact|data)|unverifiable|cannot\s+verify)\b)",
    re.IGNORECASE,
)


def _compute_latency(status: Any) -> float:
    if status is None or status.finished_at is None or status.started_at is None:
        return 0.0
    return round(max(0.0, (status.finished_at - status.started_at).total_seconds()), 3)


class _ReadOnlyFallbackComparator:
    """Self-contained read-only comparator aligned cleanly with `SymmetricComparator`."""

    def __init__(self) -> None:
        self._matcher = LightweightProseMatcher()

    def analyze_prose(
        self,
        prompt: str,
        output_text: str,
        evidence_texts: list[str],
        *,
        run_id: str,
        llm_calls: int = 0,
        input_tokens: int = 0,
        output_tokens: int = 0,
        latency_sec: float = 0.0,
        applied_patches_count: int = 0,
    ) -> ProseAuditMetrics:
        stats = self._matcher.analyze_prose(
            prompt,
            output_text,
            evidence_texts,
            run_id=run_id,
            llm_calls=llm_calls,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_sec=latency_sec,
            applied_patches_count=applied_patches_count,
        )
        return ProseAuditMetrics(
            **stats,
            assumption_markers=len(_ASSUMPTION_RE.findall(output_text)),
            gap_markers=len(_GAP_RE.findall(output_text)),
        )

    def compare_runs(
        self,
        team_run_id: str,
        baseline_run_id: str,
        store: RunStoreProtocol,
    ) -> ComparisonReport:
        metrics: list[ProseAuditMetrics] = []
        for rid in (team_run_id, baseline_run_id):
            status = store.get_run_status(rid)
            if status is None:
                raise ValueError(f"Run '{rid}' not found.")
            events = read_store_events(store, rid)
            snap = store.load_graph_snapshot(rid)
            prompt = read_store_prompt(store, rid, events, snap)
            answer = read_final_answer(events)
            ev_texts = extract_verified_evidence_texts(snap)
            latency = _compute_latency(status)
            patches = sum(1 for p in snap.patches if p.applied) if snap else 0
            metrics.append(
                self.analyze_prose(
                    prompt,
                    answer,
                    ev_texts,
                    run_id=rid,
                    llm_calls=status.llm_calls,
                    input_tokens=status.input_tokens,
                    output_tokens=status.output_tokens,
                    latency_sec=round(latency, 4),
                    applied_patches_count=patches,
                )
            )
        return ComparisonReport(team=metrics[0], baseline=metrics[1])


def create_observatory_app(
    store: RunStoreProtocol,
    *,
    comparator: ComparatorProtocol | Any = None,
    run_launcher: RunLauncher | None = None,
    run_canceller: RunCanceller | None = None,
    runtime_defaults: dict[str, Any] | None = None,
) -> Starlette:
    """Create the Starlette Observatory API + SSE + static UI application."""
    comp = comparator or _ReadOnlyFallbackComparator()
    defaults = dict(runtime_defaults or {})
    sys_rng = random.SystemRandom()

    async def index(_request: Request) -> Response:
        index_file = STATIC_DIR / "index.html"
        return HTMLResponse(index_file.read_text(encoding="utf-8"))

    async def favicon(_request: Request) -> Response:
        return Response(
            _FAVICON_SVG,
            media_type="image/svg+xml",
            headers={"Cache-Control": "public, max-age=86400"},
        )

    async def health(_request: Request) -> Response:
        return JSONResponse({"status": "ok"})

    async def capabilities(_request: Request) -> Response:
        return JSONResponse(
            {
                "can_launch": run_launcher is not None,
                "can_cancel": run_canceller is not None,
                "defaults": defaults,
            }
        )

    async def list_runs(_request: Request) -> Response:
        raw_runs = store.list_runs(limit=100)
        enriched: list[dict[str, Any]] = []
        for r in raw_runs:
            item = r.model_dump(mode="json")
            prompt = read_store_prompt(store, r.run_id)
            item["prompt_preview"] = extract_prompt_preview(prompt) if prompt else ""
            item["prompt_hash"] = compute_prompt_hash(prompt) if prompt else ""
            item["latency_sec"] = _compute_latency(r)
            enriched.append(item)
        return JSONResponse({"runs": enriched})

    async def get_run_detail(request: Request) -> Response:
        run_id = str(request.path_params["run_id"])
        status = store.get_run_status(run_id)
        snapshot = store.load_graph_snapshot(run_id)
        if status is None and snapshot is None:
            return JSONResponse({"error": f"Run '{run_id}' not found"}, status_code=404)

        events = read_store_events(store, run_id)
        prompt = read_store_prompt(store, run_id, events, snapshot)
        final_answer = read_final_answer(events)
        messages = [m.model_dump(mode="json") for m in store.list_messages(run_id)]
        raw_backups = store.load_patch_backups(run_id)
        backups = [b.model_dump(mode="json") for b in raw_backups]
        resolved_snap = snapshot or GraphSnapshot(run_id=run_id)
        patch_diffs = build_patch_diffs(resolved_snap.patches, raw_backups)
        latency_sec = _compute_latency(status)

        prose_audit: dict[str, Any] | None = None
        if final_answer:
            ev_texts = extract_verified_evidence_texts(resolved_snap)
            applied_patches_count = sum(1 for p in resolved_snap.patches if p.applied)
            audit_metrics = comp.analyze_prose(
                prompt,
                final_answer,
                ev_texts,
                run_id=run_id,
                llm_calls=status.llm_calls if status is not None else 0,
                input_tokens=status.input_tokens if status is not None else 0,
                output_tokens=status.output_tokens if status is not None else 0,
                latency_sec=latency_sec,
                applied_patches_count=applied_patches_count,
            )
            prose_audit = audit_metrics.model_dump(mode="json")

        return JSONResponse(
            {
                "run_id": run_id,
                "status": status.model_dump(mode="json") if status is not None else None,
                "prompt": prompt,
                "prompt_hash": compute_prompt_hash(prompt) if prompt else "",
                "final_answer": final_answer,
                "latency_sec": latency_sec,
                "prose_audit": prose_audit,
                "snapshot": resolved_snap.model_dump(mode="json"),
                "messages": messages,
                "events": events,
                "backups": backups,
                "patch_diffs": patch_diffs,
            }
        )

    async def launch_run(request: Request) -> Response:
        if run_launcher is None:
            return JSONResponse(
                {
                    "error": (
                        "Run launching is unavailable in read-only mode. "
                        "Start via `coc ui` or `coc serve --ui-port` to enable live launches."
                    )
                },
                status_code=501,
            )
        try:
            body = await request.json()
        except Exception:
            return JSONResponse({"error": "Invalid JSON request body."}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({"error": "Request body must be a JSON object."}, status_code=400)

        prompt = str(body.get("prompt") or "").strip()
        if not prompt:
            return JSONResponse({"error": "Field 'prompt' is required."}, status_code=400)

        mode = str(body.get("mode") or "team").strip().lower()
        if mode not in {"team", "baseline", "ab_pair"}:
            return JSONResponse(
                {"error": "Field 'mode' must be 'team', 'baseline', or 'ab_pair'."},
                status_code=400,
            )

        payload = dict(body)
        payload["prompt"] = prompt
        payload["mode"] = mode

        try:
            launched = await run_launcher(payload)
        except PermissionError as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except Exception as exc:
            return JSONResponse(
                {"error": f"{type(exc).__name__}: {exc}"},
                status_code=500,
            )
        return JSONResponse(launched, status_code=202)

    async def cancel_run(request: Request) -> Response:
        if run_canceller is None:
            return JSONResponse(
                {
                    "error": (
                        "Run cancellation is unavailable in read-only mode. "
                        "Start via `coc ui` or `coc serve --ui-port`."
                    )
                },
                status_code=501,
            )
        run_id = str(request.path_params["run_id"])
        if store.get_run_status(run_id) is None:
            return JSONResponse({"error": f"Run '{run_id}' not found."}, status_code=404)
        try:
            res = await run_canceller(run_id)
        except KeyError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except Exception as exc:
            return JSONResponse({"error": f"{type(exc).__name__}: {exc}"}, status_code=500)
        return JSONResponse(res, status_code=200)

    async def stream_run(request: Request) -> Response:
        run_id = str(request.path_params["run_id"])
        status = store.get_run_status(run_id)
        snapshot = store.load_graph_snapshot(run_id)
        if status is None and snapshot is None:
            return JSONResponse({"error": f"Run '{run_id}' not found"}, status_code=404)

        once_param = request.query_params.get("once")
        max_events_raw = request.query_params.get("max_events")
        max_events = int(max_events_raw) if max_events_raw and max_events_raw.isdigit() else None
        queue = store.subscribe(run_id)

        async def _event_stream() -> AsyncIterator[bytes]:
            sent_count = 0
            try:
                init_payload = {
                    "type": "snapshot_sync",
                    "payload": {
                        "run_id": run_id,
                        "status": status.model_dump(mode="json") if status is not None else None,
                        "snapshot_version": snapshot.version if snapshot is not None else 0,
                    },
                }
                yield f"event: snapshot_sync\ndata: {json.dumps(init_payload)}\n\n".encode()
                if once_param == "1":
                    return

                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        event = await asyncio.wait_for(queue.get(), timeout=10.0)
                    except TimeoutError:
                        yield b": keepalive\n\n"
                        continue

                    etype = str(event.get("type", "message"))
                    yield f"event: {etype}\ndata: {json.dumps(event)}\n\n".encode()
                    sent_count += 1
                    if max_events is not None and sent_count >= max_events:
                        break
                    if max_events is None and etype in {
                        "run_completed",
                        "run_failed",
                        "run_cancelled",
                    }:
                        break
            except asyncio.CancelledError:
                return
            finally:
                unsub = getattr(store, "unsubscribe", None)
                if callable(unsub):
                    unsub(run_id, queue)

        return StreamingResponse(
            _event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    async def compare_runs(request: Request) -> Response:
        team_id = request.query_params.get("team", "").strip()
        baseline_id = request.query_params.get("baseline", "").strip()
        if not team_id or not baseline_id:
            return JSONResponse(
                {"error": "Query parameters 'team' and 'baseline' are required."},
                status_code=400,
            )
        seed_raw = (request.query_params.get("seed") or "").strip()
        if not seed_raw or seed_raw.lower() == "random":
            seed = sys_rng.randint(1, 999_999)
        else:
            try:
                seed = int(seed_raw)
            except ValueError:
                seed = sys_rng.randint(1, 999_999)

        if store.get_run_status(team_id) is None:
            return JSONResponse({"error": f"Team run '{team_id}' not found."}, status_code=404)
        if store.get_run_status(baseline_id) is None:
            return JSONResponse(
                {"error": f"Baseline run '{baseline_id}' not found."}, status_code=404
            )

        report = comp.compare_runs(team_id, baseline_id, store)
        team_events = read_store_events(store, team_id)
        base_events = read_store_events(store, baseline_id)
        team_snap = store.load_graph_snapshot(team_id)
        base_snap = store.load_graph_snapshot(baseline_id)
        team_prompt = read_store_prompt(store, team_id, team_events, team_snap)
        base_prompt = read_store_prompt(store, baseline_id, base_events, base_snap)
        prompt_match = bool(
            team_prompt
            and base_prompt
            and compute_prompt_hash(team_prompt) == compute_prompt_hash(base_prompt)
        )

        team_text = scrub_blind_output(read_final_answer(team_events))
        base_text = scrub_blind_output(read_final_answer(base_events))

        rng = random.Random(seed)
        if rng.random() < 0.5:
            label_mapping = {"A": "team", "B": "baseline"}
            responses = {"A": team_text, "B": base_text}
        else:
            label_mapping = {"A": "baseline", "B": "team"}
            responses = {"A": base_text, "B": team_text}

        report_with_map = report.model_copy(update={"label_mapping": label_mapping})
        return JSONResponse(
            {
                "team_run_id": team_id,
                "baseline_run_id": baseline_id,
                "seed": seed,
                "prompt_match": prompt_match,
                "prompts": {"team": team_prompt, "baseline": base_prompt},
                "label_mapping": label_mapping,
                "responses": responses,
                "report": report_with_map.model_dump(mode="json"),
            }
        )

    routes: list[Route | Mount] = [
        Route("/", endpoint=index, methods=["GET"]),
        Route("/favicon.ico", endpoint=favicon, methods=["GET"]),
        Route("/api/health", endpoint=health, methods=["GET"]),
        Route("/api/capabilities", endpoint=capabilities, methods=["GET"]),
        Route("/api/runs", endpoint=list_runs, methods=["GET"]),
        Route("/api/runs/launch", endpoint=launch_run, methods=["POST"]),
        Route("/api/runs/{run_id}", endpoint=get_run_detail, methods=["GET"]),
        Route("/api/runs/{run_id}/cancel", endpoint=cancel_run, methods=["POST"]),
        Route("/api/runs/{run_id}/stream", endpoint=stream_run, methods=["GET"]),
        Route("/api/compare", endpoint=compare_runs, methods=["GET"]),
    ]
    if STATIC_DIR.exists():
        routes.append(Mount("/static", app=StaticFiles(directory=str(STATIC_DIR)), name="static"))

    return Starlette(routes=routes)


__all__ = ["STATIC_DIR", "RunCanceller", "RunLauncher", "create_observatory_app"]
