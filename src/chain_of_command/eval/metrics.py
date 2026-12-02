"""Symmetric post-hoc prose analyzer and anonymized blind A/B judge (`ComparatorProtocol`).

Owned by Lane 3 (Tejas). Applies the exact same deterministic `NumericMatcher` prose
pipeline identically to both Team and Baseline final answers against shared prompt facts
and each run's own tool-logged `EvidenceNode` outputs (never mixing Team-internal SCADG
node counts into headline comparison metrics).
"""

from __future__ import annotations

import random
import re
from typing import Any, Literal

from chain_of_command.agents.constitution import is_universal_unit_constant
from chain_of_command.agents.det_gate import ExtractedQuantity, NumericMatcher
from chain_of_command.contracts import LLMClientProtocol, RunStoreProtocol
from chain_of_command.graph.models import ComparisonReport, ProseAuditMetrics
from chain_of_command.observatory._shared import (
    extract_verified_evidence_texts,
    read_final_answer,
    read_store_events,
    read_store_prompt,
    scrub_blind_output,
)

_ASSUMPTION_MARKER_RE = re.compile(
    r"(?:\[(?:EXPLICIT_)?ASSUMPTION\]|\[CONDITIONAL(?:_BRANCH)?\]|"
    r"\b(?:explicit\s+assumption|assumed|assuming|assumption\s*:|"
    r"sensitivity\s+threshold|decision\s+flips?\s+(?:at|above|below|if)|"
    r"conditional\s+on)\b)",
    re.IGNORECASE,
)

_GAP_MARKER_RE = re.compile(
    r"(?:\[KNOWLEDGE_GAP\]|"
    r"\b(?:knowledge\s+gap|missing\s+(?:fact|data|information)|"
    r"cannot\s+(?:be\s+)?verif(?:y|ied)|insufficient\s+(?:data|evidence)|"
    r"requires\s+(?:primary[- ]source\s+)?verification|"
    r"not\s+(?:provided|specified)\s+in\s+(?:the\s+)?(?:prompt|files|evidence)|"
    r"unverifiable|open\s+question)\b)",
    re.IGNORECASE,
)


def extract_run_artifacts(
    run_id: str,
    store: RunStoreProtocol,
) -> tuple[str, str, list[str], ProseAuditMetrics]:
    """Extract prompt, final answer, verified evidence texts, and telemetry for `run_id`."""
    status = store.get_run_status(run_id)
    if status is None:
        raise ValueError(f"Run '{run_id}' not found in RunStore.")

    events = read_store_events(store, run_id)
    snapshot = store.load_graph_snapshot(run_id)

    prompt = read_store_prompt(store, run_id, events, snapshot)
    final_answer = read_final_answer(events)
    applied_patches_count = 0
    event_latency_sec: float | None = None

    for evt in events:
        etype = str(evt.get("type", ""))
        payload = evt.get("payload")
        if not isinstance(payload, dict):
            continue
        if etype in {"run_completed", "synthesis_completed", "final_answer"}:
            if isinstance(payload.get("applied_patches"), list):
                applied_patches_count = len(payload["applied_patches"])
            if isinstance(payload.get("latency_sec"), int | float):
                event_latency_sec = float(payload["latency_sec"])
        elif etype == "patches_applied" and isinstance(payload.get("paths"), list):
            applied_patches_count = max(applied_patches_count, len(payload["paths"]))

    if snapshot is not None and applied_patches_count == 0 and snapshot.patches:
        applied_patches_count = sum(1 for p in snapshot.patches if p.applied)

    if applied_patches_count == 0:
        backups = store.load_patch_backups(run_id)
        if backups:
            applied_patches_count = len({b.relative_path for b in backups})

    evidence_texts = extract_verified_evidence_texts(snapshot)

    latency_sec = 0.0
    if status.finished_at is not None:
        latency_sec = max(0.0, (status.finished_at - status.started_at).total_seconds())
    elif event_latency_sec is not None:
        latency_sec = max(0.0, event_latency_sec)

    base_metrics = ProseAuditMetrics(
        run_id=run_id,
        llm_calls=status.llm_calls,
        input_tokens=status.input_tokens,
        output_tokens=status.output_tokens,
        latency_sec=round(latency_sec, 4),
        applied_patches_count=applied_patches_count,
    )
    return prompt, final_answer, evidence_texts, base_metrics


def load_run_final_answer(run_id: str, store: RunStoreProtocol) -> str:
    """Return the persisted final answer prose for `run_id`, or empty string if unavailable."""
    _prompt, final_answer, _ev, _meta = extract_run_artifacts(run_id, store)
    return final_answer


def _parse_judge_payload(
    text: str, payload: dict[str, Any] | None
) -> tuple[Literal["A", "B", "TIE"], str]:
    if payload:
        raw_winner = str(payload.get("winner") or payload.get("choice") or "").strip().upper()
        rationale = str(payload.get("rationale") or payload.get("reason") or "").strip()
        if raw_winner in {"A", "RESPONSE A", "RESPONSE_A"}:
            return "A", rationale or "Blind judge selected Response A."
        if raw_winner in {"B", "RESPONSE B", "RESPONSE_B"}:
            return "B", rationale or "Blind judge selected Response B."
        if raw_winner in {"TIE", "DRAW", "EQUAL"}:
            return "TIE", rationale or "Blind judge scored A and B as tied."

    upper = text.strip().upper()
    explicit = re.findall(
        r"\b(?:FINAL\s+)?(?:WINNER|VERDICT|CHOICE)\s*[:=]\s*(?:RESPONSE\s+)?(A|B|TIE)\b",
        upper,
    )
    distinct = set(explicit)
    if len(distinct) == 1:
        choice = explicit[-1]
        if choice == "A":
            return "A", text.strip()[:400]
        if choice == "B":
            return "B", text.strip()[:400]
        return "TIE", text.strip()[:400]

    # Never infer winner from free-form prose mentioning both Response A and Response B.
    return "TIE", text.strip()[:400] or "Unable to parse decisive preference; scored as tie."


class SymmetricComparator:
    """Symmetric post-hoc prose analyzer and anonymized randomized blind A/B judge."""

    def __init__(self, matcher: NumericMatcher | None = None) -> None:
        self._matcher = matcher or NumericMatcher()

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
        """Analyze final prose identically for Team or Baseline against prompt + own evidence."""
        backed_qtys: list[ExtractedQuantity] = []
        allowed_urls: set[str] = set()

        for source_text in (prompt, *evidence_texts):
            if not source_text:
                continue
            backed_qtys.extend(self._matcher.extract_quantities(source_text))
            allowed_urls.update(self._matcher.extract_urls(source_text))

        out_qtys = self._matcher.extract_quantities(output_text)
        unbacked_figures: list[str] = []
        for qty in out_qtys:
            if is_universal_unit_constant(qty.value, qty.unit, qty.raw_text):
                continue
            if any(
                self._matcher.values_match(
                    qty, bq.normalized_value, bq.normalized_unit, bq.raw_text
                )
                for bq in backed_qtys
            ):
                continue
            unbacked_figures.append(qty.raw_text)

        out_urls = self._matcher.extract_urls(output_text)
        unverified_urls_count = sum(1 for url in out_urls if url not in allowed_urls)

        assumption_markers = len(_ASSUMPTION_MARKER_RE.findall(output_text))
        gap_markers = len(_GAP_MARKER_RE.findall(output_text))

        return ProseAuditMetrics(
            run_id=run_id,
            extracted_figures_count=len(out_qtys),
            unbacked_figures_count=len(unbacked_figures),
            unbacked_figures=unbacked_figures,
            unverified_urls_count=unverified_urls_count,
            assumption_markers=assumption_markers,
            gap_markers=gap_markers,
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
        """Compare Team and Baseline identically using post-hoc prose & logged evidence only."""
        team_prompt, team_text, team_evidence, team_meta = extract_run_artifacts(team_run_id, store)
        base_prompt, base_text, base_evidence, base_meta = extract_run_artifacts(
            baseline_run_id, store
        )

        team_metrics = self.analyze_prose(
            team_prompt or base_prompt,
            team_text,
            team_evidence,
            run_id=team_run_id,
            llm_calls=team_meta.llm_calls,
            input_tokens=team_meta.input_tokens,
            output_tokens=team_meta.output_tokens,
            latency_sec=team_meta.latency_sec,
            applied_patches_count=team_meta.applied_patches_count,
        )
        base_metrics = self.analyze_prose(
            base_prompt or team_prompt,
            base_text,
            base_evidence,
            run_id=baseline_run_id,
            llm_calls=base_meta.llm_calls,
            input_tokens=base_meta.input_tokens,
            output_tokens=base_meta.output_tokens,
            latency_sec=base_meta.latency_sec,
            applied_patches_count=base_meta.applied_patches_count,
        )
        return ComparisonReport(team=team_metrics, baseline=base_metrics)

    @staticmethod
    def build_anonymized_pair(
        team_text: str,
        baseline_text: str,
        *,
        seed: int = 42,
    ) -> tuple[dict[str, str], str, str]:
        """Randomly assign `(team_text, baseline_text)` to anonymized `(Response A, Response B)`."""
        rng = random.Random(seed)
        team_clean = scrub_blind_output(team_text)
        base_clean = scrub_blind_output(baseline_text)
        if rng.random() < 0.5:
            return {"A": "team", "B": "baseline"}, team_clean, base_clean
        return {"A": "baseline", "B": "team"}, base_clean, team_clean

    async def _single_judge_pass(
        self,
        *,
        prompt: str,
        shown_a: str,
        shown_b: str,
        label_mapping: dict[str, str],
        judge_llm: LLMClientProtocol,
    ) -> tuple[Literal["team", "baseline", "tie"], str]:
        judge_messages = [
            {
                "role": "system",
                "content": (
                    "You are an impartial blind evaluator comparing two anonymized responses "
                    "(Response A and Response B) to the same task prompt. Judge strictly on:\n"
                    "1. Accuracy, constraint satisfaction, and completeness.\n"
                    "2. Grounding (no unsupported figures, invented citations, or internal contradictions).\n"
                    "3. Clear handling of assumptions and explicit unknowns.\n"
                    'Return ONLY valid JSON: {"winner": "A" | "B" | "TIE", "rationale": "<2-3 sentences>"}.'
                ),
            },
            {
                "role": "user",
                "content": (
                    f"TASK PROMPT:\n{prompt}\n\n"
                    f"=== RESPONSE A ===\n{shown_a}\n\n"
                    f"=== RESPONSE B ===\n{shown_b}\n"
                ),
            },
        ]
        resp, parsed = await judge_llm.complete_json_with_repair(
            judge_messages,
            max_tokens=512,
            thinking_mode="off",
        )
        choice, rationale = _parse_judge_payload(resp.text, parsed.payload)
        if choice == "TIE":
            return "tie", rationale
        winner_role = label_mapping[choice]
        mapped: Literal["team", "baseline"] = "team" if winner_role == "team" else "baseline"
        return mapped, rationale

    async def blind_judge(
        self,
        prompt: str,
        text_a: str,
        text_b: str,
        judge_llm: LLMClientProtocol,
        seed: int = 42,
        *,
        dual_order: bool = False,
    ) -> tuple[Literal["team", "baseline", "tie"], str]:
        """Run anonymized randomized A/B judging (`text_a` = team, `text_b` = baseline).

        When `dual_order=True`, evaluates both `(A, B)` and swapped `(B, A)` presentations
        and averages signed votes (`+1` team, `-1` baseline, `0` tie) to cancel position bias.
        """
        label_mapping, shown_a, shown_b = self.build_anonymized_pair(text_a, text_b, seed=seed)
        first_winner, first_rat = await self._single_judge_pass(
            prompt=prompt,
            shown_a=shown_a,
            shown_b=shown_b,
            label_mapping=label_mapping,
            judge_llm=judge_llm,
        )
        if not dual_order:
            return first_winner, first_rat

        swapped_map = {"A": label_mapping["B"], "B": label_mapping["A"]}
        second_winner, second_rat = await self._single_judge_pass(
            prompt=prompt,
            shown_a=shown_b,
            shown_b=shown_a,
            label_mapping=swapped_map,
            judge_llm=judge_llm,
        )
        score_map = {"team": 1, "tie": 0, "baseline": -1}
        combined_score = score_map[first_winner] + score_map[second_winner]
        if combined_score > 0:
            final_winner: Literal["team", "baseline", "tie"] = "team"
        elif combined_score < 0:
            final_winner = "baseline"
        else:
            final_winner = "tie"
        return (
            final_winner,
            f"Pass1({first_winner}): {first_rat} | Pass2({second_winner}): {second_rat}",
        )

    async def compare_and_judge_runs(
        self,
        team_run_id: str,
        baseline_run_id: str,
        store: RunStoreProtocol,
        judge_llm: LLMClientProtocol | None = None,
        *,
        seed: int = 42,
        dual_order: bool = False,
    ) -> ComparisonReport:
        """Compute symmetric comparison metrics and optionally execute the blind A/B judge."""
        team_prompt, team_text, team_evidence, team_meta = extract_run_artifacts(team_run_id, store)
        base_prompt, base_text, base_evidence, base_meta = extract_run_artifacts(
            baseline_run_id, store
        )

        team_metrics = self.analyze_prose(
            team_prompt or base_prompt,
            team_text,
            team_evidence,
            run_id=team_run_id,
            llm_calls=team_meta.llm_calls,
            input_tokens=team_meta.input_tokens,
            output_tokens=team_meta.output_tokens,
            latency_sec=team_meta.latency_sec,
            applied_patches_count=team_meta.applied_patches_count,
        )
        base_metrics = self.analyze_prose(
            base_prompt or team_prompt,
            base_text,
            base_evidence,
            run_id=baseline_run_id,
            llm_calls=base_meta.llm_calls,
            input_tokens=base_meta.input_tokens,
            output_tokens=base_meta.output_tokens,
            latency_sec=base_meta.latency_sec,
            applied_patches_count=base_meta.applied_patches_count,
        )
        label_mapping, _, _ = self.build_anonymized_pair(team_text, base_text, seed=seed)
        report = ComparisonReport(
            team=team_metrics,
            baseline=base_metrics,
            label_mapping=label_mapping,
        )

        if judge_llm is None:
            return report

        winner, rationale = await self.blind_judge(
            team_prompt or base_prompt,
            team_text,
            base_text,
            judge_llm,
            seed=seed,
            dual_order=dual_order,
        )
        return report.model_copy(
            update={
                "blind_winner": winner,
                "judge_rationale": rationale,
            }
        )


__all__ = [
    "SymmetricComparator",
    "extract_run_artifacts",
    "load_run_final_answer",
]
