"""Read-only Starlette/SSE Observatory backend (`import-linter` isolated from agents/tools/llm).

Owned by Lane 3 (Tejas). Reads exclusively from `RunStoreProtocol` and `ComparatorProtocol`
(using an injected `SymmetricComparator` or a pure read-only fallback comparator).
"""

from __future__ import annotations

import asyncio
import json
import random
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from chain_of_command.contracts import ComparatorProtocol, RunStoreProtocol
from chain_of_command.graph.models import ComparisonReport, GraphSnapshot, ProseAuditMetrics

STATIC_DIR = Path(__file__).resolve().parent / "static"

_URL_RE = re.compile(r"https?://[^\s<>\"'\)\]\},;]+", re.IGNORECASE)
_NUM_RE = re.compile(r"(?<![A-Za-z0-9_.])[-+]?\d{1,3}(?:,\d{3})*(?:\.\d+)?%?")
_ASSUMPTION_RE = re.compile(
    r"(?:\[(?:EXPLICIT_)?ASSUMPTION\]|\[CONDITIONAL(?:_BRANCH)?\]|"
    r"\b(?:assumed|assuming|explicit\s+assumption|sensitivity\s+threshold|conditional\s+on)\b)",
    re.IGNORECASE,
)
_GAP_RE = re.compile(
    r"(?:\[KNOWLEDGE_GAP\]|\b(?:knowledge\s+gap|missing\s+(?:fact|data)|unverifiable|cannot\s+verify)\b)",
    re.IGNORECASE,
)
_SCRUB_RE = re.compile(
    r"\b(?:spec|specialist|worker)[_\-\s]?\d+\b|\[REDACTED_OWNER\]", re.IGNORECASE
)


def _read_events(store: RunStoreProtocol, run_id: str) -> list[dict[str, Any]]:
    list_fn = getattr(store, "list_events", None)
    if callable(list_fn):
        raw = list_fn(run_id)
        if isinstance(raw, list):
            return [e for e in raw if isinstance(e, dict)]
    events_map = getattr(store, "events", None)
    if isinstance(events_map, dict):
        raw = events_map.get(run_id, [])
        if isinstance(raw, list):
            return [e for e in raw if isinstance(e, dict)]
    return []


def _read_prompt(
    store: RunStoreProtocol,
    run_id: str,
    events: list[dict[str, Any]],
    snapshot: GraphSnapshot | None,
) -> str:
    get_prompt_fn = getattr(store, "get_run_prompt", None)
    if callable(get_prompt_fn):
        res = get_prompt_fn(run_id)
        if isinstance(res, str) and res:
            return res
    prompts_map = getattr(store, "prompts", None)
    if isinstance(prompts_map, dict):
        res = prompts_map.get(run_id)
        if isinstance(res, str) and res:
            return res
    for evt in events:
        payload = evt.get("payload")
        if (
            isinstance(payload, dict)
            and isinstance(payload.get("prompt"), str)
            and payload["prompt"]
        ):
            return payload["prompt"]
    if snapshot and snapshot.prompt_facts:
        return "\n".join(pf.quote for pf in snapshot.prompt_facts if pf.quote)
    return ""


def _read_final_answer(events: list[dict[str, Any]]) -> str:
    final_answer = ""
    for evt in events:
        etype = str(evt.get("type", ""))
        payload = evt.get("payload")
        if not isinstance(payload, dict):
            continue
        if etype in {"run_completed", "synthesis_completed", "final_answer"} and isinstance(
            payload.get("final_answer"), str
        ):
            final_answer = payload["final_answer"]
    return final_answer


class _ReadOnlyFallbackComparator:
    """Self-contained read-only comparator used when no external ComparatorProtocol is injected."""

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
        backed_tokens: set[str] = set()
        allowed_urls: set[str] = set()
        for src in (prompt, *evidence_texts):
            backed_tokens.update(m.group(0).replace(",", "") for m in _NUM_RE.finditer(src))
            allowed_urls.update(u.rstrip(".,;:!?)]}\"'") for u in _URL_RE.findall(src))

        out_nums = [m.group(0) for m in _NUM_RE.finditer(output_text)]
        unbacked = [n for n in out_nums if n.replace(",", "") not in backed_tokens]
        out_urls = [u.rstrip(".,;:!?)]}\"'") for u in _URL_RE.findall(output_text)]
        unverified_urls = sum(1 for u in out_urls if u not in allowed_urls)

        return ProseAuditMetrics(
            run_id=run_id,
            extracted_figures_count=len(out_nums),
            unbacked_figures_count=len(unbacked),
            unbacked_figures=unbacked,
            unverified_urls_count=unverified_urls,
            assumption_markers=len(_ASSUMPTION_RE.findall(output_text)),
            gap_markers=len(_GAP_RE.findall(output_text)),
            llm_calls=llm_calls,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_sec=latency_sec,
            applied_patches_count=applied_patches_count,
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
            events = _read_events(store, rid)
            snap = store.load_graph_snapshot(rid)
            prompt = _read_prompt(store, rid, events, snap)
            answer = _read_final_answer(events)
            ev_texts = (
                [e.quote_or_stdout for e in snap.evidence if e.verified and e.quote_or_stdout]
                if snap
                else []
            )
            latency = (
                max(0.0, (status.finished_at - status.started_at).total_seconds())
                if status.finished_at
                else 0.0
            )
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
) -> Starlette:
    """Create the read-only Starlette Observatory API + SSE + static UI application."""
    comp = comparator or _ReadOnlyFallbackComparator()

    async def index(_request: Request) -> Response:
        index_file = STATIC_DIR / "index.html"
        return HTMLResponse(index_file.read_text(encoding="utf-8"))

    async def health(_request: Request) -> Response:
        return JSONResponse({"status": "ok"})

    async def list_runs(_request: Request) -> Response:
        runs = [r.model_dump(mode="json") for r in store.list_runs(limit=100)]
        return JSONResponse({"runs": runs})

    async def get_run_detail(request: Request) -> Response:
        run_id = str(request.path_params["run_id"])
        status = store.get_run_status(run_id)
        snapshot = store.load_graph_snapshot(run_id)
        if status is None and snapshot is None:
            return JSONResponse({"error": f"Run '{run_id}' not found"}, status_code=404)

        events = _read_events(store, run_id)
        prompt = _read_prompt(store, run_id, events, snapshot)
        final_answer = _read_final_answer(events)
        messages = [m.model_dump(mode="json") for m in store.list_messages(run_id)]
        backups = [b.model_dump(mode="json") for b in store.load_patch_backups(run_id)]
        resolved_snap = snapshot or GraphSnapshot(run_id=run_id)

        return JSONResponse(
            {
                "run_id": run_id,
                "status": status.model_dump(mode="json") if status is not None else None,
                "prompt": prompt,
                "final_answer": final_answer,
                "snapshot": resolved_snap.model_dump(mode="json"),
                "messages": messages,
                "events": events,
                "backups": backups,
            }
        )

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
        seed_raw = request.query_params.get("seed", "42")
        try:
            seed = int(seed_raw)
        except ValueError:
            seed = 42

        if store.get_run_status(team_id) is None:
            return JSONResponse({"error": f"Team run '{team_id}' not found."}, status_code=404)
        if store.get_run_status(baseline_id) is None:
            return JSONResponse(
                {"error": f"Baseline run '{baseline_id}' not found."}, status_code=404
            )

        report = comp.compare_runs(team_id, baseline_id, store)
        team_events = _read_events(store, team_id)
        base_events = _read_events(store, baseline_id)
        team_text = _SCRUB_RE.sub("", _read_final_answer(team_events)).strip()
        base_text = _SCRUB_RE.sub("", _read_final_answer(base_events)).strip()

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
                "label_mapping": label_mapping,
                "responses": responses,
                "report": report_with_map.model_dump(mode="json"),
            }
        )

    routes: list[Route | Mount] = [
        Route("/", endpoint=index, methods=["GET"]),
        Route("/api/health", endpoint=health, methods=["GET"]),
        Route("/api/runs", endpoint=list_runs, methods=["GET"]),
        Route("/api/runs/{run_id}", endpoint=get_run_detail, methods=["GET"]),
        Route("/api/runs/{run_id}/stream", endpoint=stream_run, methods=["GET"]),
        Route("/api/compare", endpoint=compare_runs, methods=["GET"]),
    ]
    if STATIC_DIR.exists():
        routes.append(Mount("/static", app=StaticFiles(directory=str(STATIC_DIR)), name="static"))

    return Starlette(routes=routes)


__all__ = ["STATIC_DIR", "create_observatory_app"]
