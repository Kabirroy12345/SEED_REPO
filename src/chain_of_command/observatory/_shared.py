"""Agents-free shared store, blind-output scrubbing, and symmetric quantity helpers.

Owned by Lane 3 (Tejas). Lives inside `chain_of_command.observatory` with zero
imports from `agents`, `scheduler`, `tools`, or `llm` so `import-linter` keeps
the Observatory read-only isolation contract intact while sharing identical logic
with `eval/metrics.py`, `eval/runner.py`, and `mcp_server/server.py`.
"""

from __future__ import annotations

import difflib
import hashlib
import math
import re
from typing import Any

from chain_of_command.contracts import RunStoreProtocol
from chain_of_command.graph.models import (
    GraphSnapshot,
    PatchBackup,
    RunStatus,
    StagedPatch,
    StrictModel,
)

AGENT_LEAK_SCRUB_RE = re.compile(
    r"\b(?:spec|specialist|worker|agent)[_\-\s]?\d+\b|\[REDACTED_OWNER\]",
    re.IGNORECASE,
)
_SCADG_REF_SCRUB_RE = re.compile(
    r"(?<![A-Za-z0-9_])(?:\[\s*)?@[PEFACDK](?:_[A-Za-z0-9_]+|[0-9][A-Za-z0-9_\-]*)(?:\s*\])?",
)
_SCADG_BARE_ID_RE = re.compile(
    r"(?<![A-Za-z0-9_])(?:\[\s*)?(?:E_(?:sbx|file|web|fetch)_[A-Za-z0-9_]+|[FCADK]_[A-Za-z0-9_]+)(?:\s*\])?(?![A-Za-z0-9_])",
)
_INTERNAL_STAGE_TAG_RE = re.compile(
    r"(?:#\s*)?\[(?:COMPUTED|PROMPT_FACT|EVIDENCE|DERIVED|SCADG|"
    r"SOURCE_VERIFIED|PARAMETRIC_VERIFIED|PARAMETRIC_PROPOSED|"
    r"CONDITIONAL_BRANCH|CONDITIONAL_ON(?:\s+[^\]]*|\s*)?)\]",
    re.IGNORECASE,
)

ASSUMPTION_MARKER_RE = re.compile(
    r"(?:\[(?:EXPLICIT_)?ASSUMPTION\]|\[CONDITIONAL(?:_BRANCH)?\]|"
    r"\b(?:explicit\s+assumption|assumed|assuming|assumption\s*:|"
    r"sensitivity\s+threshold|decision\s+flips?\s+(?:at|above|below|if)|"
    r"conditional\s+on)\b)",
    re.IGNORECASE,
)

GAP_MARKER_RE = re.compile(
    r"(?:\[KNOWLEDGE_GAP\]|"
    r"\b(?:knowledge\s+gap|missing\s+(?:fact|data|information)|"
    r"cannot\s+(?:be\s+)?verif(?:y|ied)|insufficient\s+(?:data|evidence)|"
    r"requires\s+(?:primary[- ]source\s+)?verification|"
    r"not\s+(?:provided|specified)\s+in\s+(?:the\s+)?(?:prompt|files|evidence)|"
    r"unverifiable|open\s+question)\b)",
    re.IGNORECASE,
)


_INTERNAL_LEAK_EXTRA_RE = re.compile(
    r"\bGLOBAL_INVARIANTS?\b|@?A_backoff_[A-Za-z0-9_]+\b|\bE_(?:sbx|file|web|fetch|prompt)_[A-Za-z0-9_]+\b"
)
_MD_TABLE_SEP_RE = re.compile(r"^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?\s*\|?)?\s*$")
_EMPTY_COL_HEADER_RE = re.compile(
    r"\b(?:source|sources|ref|refs|reference|references|citation|citations|"
    r"evidence|scadg|node|nodes|id|ids|provenance)\b",
    re.IGNORECASE,
)


def _split_md_row(line: str) -> list[str]:
    trimmed = line.strip()
    if trimmed.startswith("|"):
        trimmed = trimmed[1:]
    if trimmed.endswith("|"):
        trimmed = trimmed[:-1]
    return [cell.strip() for cell in trimmed.split("|")]


def _drop_empty_markdown_table_columns(text: str) -> str:
    """Remove Markdown table columns left completely empty after citation scrubbing."""
    lines = text.splitlines()
    out: list[str] = []
    i = 0
    n = len(lines)
    while i < n:
        if i + 1 < n and "|" in lines[i] and _MD_TABLE_SEP_RE.match(lines[i + 1]):
            header = _split_md_row(lines[i])
            sep = _split_md_row(lines[i + 1])
            ncol = len(header)
            if ncol >= 2 and len(sep) == ncol:
                j = i + 2
                body: list[list[str]] = []
                valid = True
                while j < n and "|" in lines[j] and lines[j].strip():
                    row = _split_md_row(lines[j])
                    if len(row) != ncol:
                        valid = False
                        break
                    body.append(row)
                    j += 1
                if valid and body:
                    empty_cols = {
                        c
                        for c in range(ncol)
                        if all(re.fullmatch(r"[\s,;:]*", row[c]) for row in body)
                    }
                    kept = [
                        c
                        for c in range(ncol)
                        if c not in empty_cols
                        or (
                            len(empty_cols) >= ncol - 1
                            and not _EMPTY_COL_HEADER_RE.search(header[c])
                        )
                    ]
                    if 1 <= len(kept) < ncol:
                        out.append("| " + " | ".join(header[c] for c in kept) + " |")
                        out.append("| " + " | ".join(sep[c] for c in kept) + " |")
                        for row in body:
                            out.append("| " + " | ".join(row[c] for c in kept) + " |")
                        i = j
                        continue
        out.append(lines[i])
        i += 1
    return "\n".join(out)


def scrub_blind_output(text: str) -> str:
    """Strip internal worker/specialist identifiers & SCADG citations without altering prose numbers."""
    cleaned = AGENT_LEAK_SCRUB_RE.sub("", text)
    cleaned = _INTERNAL_STAGE_TAG_RE.sub("", cleaned)
    cleaned = _SCADG_REF_SCRUB_RE.sub("", cleaned)
    cleaned = _SCADG_BARE_ID_RE.sub("", cleaned)
    cleaned = _INTERNAL_LEAK_EXTRA_RE.sub("", cleaned)
    # Remove empty parenthetical/bracket remnants, dangling prepositions, and orphaned punctuation.
    cleaned = re.sub(
        r"\(\s*(?:via|per|from|see|citing|based on|satisfying|grounded in|ref\.?)?\s*[,;:\.]*\s*\)",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"\[\s*(?:[,;:]\s*)*\]", "", cleaned)
    cleaned = re.sub(r"\([ \t]*[,;]+[ \t]*", "(", cleaned)
    cleaned = re.sub(r"[ \t]*[,;]+[ \t]*\)", ")", cleaned)
    cleaned = re.sub(r"(?<=\|)[ \t]*[,;:]+[ \t]*(?=\|)", "", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"[ \t]+([,.;:!?])", r"\1", cleaned)
    cleaned = re.sub(r"([,;])(?:[ \t]*[,;])+", r"\1", cleaned)
    cleaned = re.sub(r"[,;]+[ \t]*([.;:!?])", r"\1", cleaned)
    cleaned = _drop_empty_markdown_table_columns(cleaned)
    return cleaned.strip()


def extract_prompt_preview(prompt: str, max_len: int = 128) -> str:
    """Return a clean single-line preview of a run's user prompt."""
    collapsed = " ".join(prompt.split())
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max_len - 1].rstrip() + "…"


def compute_prompt_hash(prompt: str) -> str:
    """Return a stable normalized short hash for matching Team/Baseline prompt pairs."""
    normalized = " ".join(prompt.lower().split())
    if not normalized:
        return ""
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:12]


def build_patch_diffs(
    patches: list[StagedPatch],
    backups: list[PatchBackup],
) -> dict[str, dict[str, Any]]:
    """Build structured line-numbered unified diffs comparing staged patches to backups."""
    backup_by_path: dict[str, PatchBackup] = {}
    for backup in backups:
        # Earliest backup represents pre-run baseline state for that file.
        backup_by_path.setdefault(backup.relative_path, backup)

    diffs: dict[str, dict[str, Any]] = {}
    for patch in patches:
        backup = backup_by_path.get(patch.relative_path)
        old_text = (
            backup.previous_content
            if backup is not None and backup.existed_before and backup.previous_content is not None
            else ""
        )
        old_lines = old_text.splitlines()
        new_lines = patch.new_content.splitlines()
        raw_diff = list(
            difflib.unified_diff(
                old_lines,
                new_lines,
                fromfile=f"a/{patch.relative_path}",
                tofile=f"b/{patch.relative_path}",
                lineterm="",
                n=3,
            )
        )
        structured_lines: list[dict[str, Any]] = []
        additions = 0
        deletions = 0
        old_ln = 0
        new_ln = 0
        for line in raw_diff:
            if line.startswith("---") or line.startswith("+++"):
                continue
            if line.startswith("@@"):
                hunk_match = re.match(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@", line)
                if hunk_match:
                    old_ln = int(hunk_match.group(1))
                    new_ln = int(hunk_match.group(2))
                structured_lines.append(
                    {"type": "hunk", "old_ln": None, "new_ln": None, "text": line}
                )
            elif line.startswith("+"):
                additions += 1
                structured_lines.append(
                    {"type": "add", "old_ln": None, "new_ln": new_ln, "text": line[1:]}
                )
                new_ln += 1
            elif line.startswith("-"):
                deletions += 1
                structured_lines.append(
                    {"type": "del", "old_ln": old_ln, "new_ln": None, "text": line[1:]}
                )
                old_ln += 1
            else:
                text_val = line[1:] if line.startswith(" ") else line
                structured_lines.append(
                    {"type": "context", "old_ln": old_ln, "new_ln": new_ln, "text": text_val}
                )
                old_ln += 1
                new_ln += 1

        diffs[patch.patch_id] = {
            "patch_id": patch.patch_id,
            "relative_path": patch.relative_path,
            "existed_before": bool(backup.existed_before) if backup is not None else False,
            "has_backup": backup is not None,
            "applied": patch.applied,
            "additions": additions,
            "deletions": deletions,
            "lines": structured_lines,
        }
    return diffs


def read_store_events(store: RunStoreProtocol, run_id: str) -> list[dict[str, Any]]:
    """Read immutable event records from `RunStoreProtocol` or in-memory test fakes."""
    list_events_fn = getattr(store, "list_events", None)
    if callable(list_events_fn):
        raw = list_events_fn(run_id)
        if isinstance(raw, list):
            return [item for item in raw if isinstance(item, dict)]
    events_map = getattr(store, "events", None)
    if isinstance(events_map, dict):
        raw = events_map.get(run_id, [])
        if isinstance(raw, list):
            return [item for item in raw if isinstance(item, dict)]
    return []


def read_store_prompt(
    store: RunStoreProtocol,
    run_id: str,
    events: list[dict[str, Any]] | None = None,
    snapshot: GraphSnapshot | None = None,
) -> str:
    """Resolve user prompt from RunStore metadata, events, or prompt-fact fallback."""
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
    for evt in events or ():
        payload = evt.get("payload")
        if (
            isinstance(payload, dict)
            and isinstance(payload.get("prompt"), str)
            and payload["prompt"]
        ):
            return payload["prompt"]
    if snapshot is not None and snapshot.prompt_facts:
        return "\n".join(pf.quote for pf in snapshot.prompt_facts if pf.quote)
    return ""


def read_final_answer(events: list[dict[str, Any]]) -> str:
    """Extract the latest emitted `final_answer` from run events."""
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


def extract_verified_evidence_texts(snapshot: GraphSnapshot | None) -> list[str]:
    """Collect both stdout/quote snippets and URLs from verified `EvidenceNode`s."""
    evidence_texts: list[str] = []
    if snapshot is None:
        return evidence_texts
    for ev in snapshot.evidence:
        if not ev.verified:
            continue
        if ev.quote_or_stdout:
            evidence_texts.append(ev.quote_or_stdout)
        if ev.url:
            evidence_texts.append(ev.url)
    return evidence_texts


def ensure_run_persisted(
    store: RunStoreProtocol,
    run_id: str,
    status: RunStatus,
    prompt: str,
    final_answer: str,
    *,
    run_type: str,
    applied_patches: list[str] | None = None,
    snapshot: GraphSnapshot | None = None,
    extra_payload: dict[str, Any] | None = None,
) -> None:
    """Ensure run status, optional snapshot, and `run_completed` event exist in `store`."""
    if store.get_run_status(run_id) is None:
        store.create_run(status, prompt)
    else:
        store.update_run_status(status)
    if snapshot is not None:
        store.save_graph_snapshot(snapshot)
    existing_types = {str(e.get("type", "")) for e in read_store_events(store, run_id)}
    if "run_completed" not in existing_types:
        payload: dict[str, Any] = {
            "run_type": run_type,
            "prompt": prompt,
            "final_answer": final_answer,
            "applied_patches": list(applied_patches or ()),
        }
        if extra_payload:
            payload.update(extra_payload)
        store.append_event(run_id, "run_completed", payload)


# ---------------------------------------------------------------------------
# Agents-free lightweight prose matcher aligned with `det_gate.NumericMatcher`
# ---------------------------------------------------------------------------

_URL_RE = re.compile(r"https?://[^\s<>\"'`\)\]\},;]+", re.IGNORECASE)
_NODE_REF_RE = re.compile(r"\[?@[PEFACDK][A-Za-z0-9_\-]*\]?")

_STRUCTURAL_ID_RES: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"\b(?:phase|step|stage|section|option|tier|layer|level|wave|cycle|part|"
        r"table|figure|fig\.?|appendix|item|rule|task|branch|track|chapter|clause|"
        r"article|art\.?|criterion|pillar)\s+\d+(?:\.\d+)*[A-Za-z]?\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:HTTP[/\s]?|HTTPS[/\s]?|ISO[-\s]?|RFC[-\s]?|IEEE[-\s]?|CVE-\d{4}-|SOC[-\s]?|"
        r"SHA-?|UTF-?|IPv|TLS\s+|OAuth\s+|SQL-?|WCAG\s+|ANSI[-\s]?|FIPS[-\s]?|"
        r"NIST[-\s]?SP\s+|EC|S)\d+(?:[\.\-/]\d+)*\b",
        re.IGNORECASE,
    ),
    re.compile(r"\bQ[1-4](?:\s*[-–—]\s*Q[1-4])?\b", re.IGNORECASE),
    re.compile(r"\bv\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9\.]+)?\b"),
    re.compile(r"\b\d+\.\d+\.\d+\b"),
    re.compile(r"(?m)^\s*\d+[\.\)]\s+"),
    re.compile(r"\b\d+(?:st|nd|rd|th)\b", re.IGNORECASE),
    re.compile(
        r"(?<![\$€£¥\.\d\-])\b(?:1[0-2]|[1-9])\b"
        r"(?!(?:\s*%|\s*percent|\s*(?:k|m|b|t|thousand|million|billion|trillion)\b|"
        r"\s*(?:usd|eur|gbp|jpy|ms|sec|secs|second|seconds|s|min|mins|minute|minutes|"
        r"hr|hrs|hours?|days?|weeks?|months?|years?|kg|g|mg|ml|l|gb|mb|kb|tb|gib|mib|kib|bytes?|bits?|pages?|mw|kw|bps)\b))"
        r"\s+(?:[A-Za-z\-]+\s+){0,2}"
        r"(?:steps?|risks?|options?|phases?|stages?|criteria|pillars?|tracks?|layers?|"
        r"recommendations?|scenarios?|factors?|categories|category|branches?|priorities|"
        r"priority|controls?|safeguards?|hypotheses|gaps?|assumptions?|trade-?offs?|"
        r"constraints?|findings?|actions?|sections?|deliverables?|milestones?|objectives?|"
        r"principles?|components?|dimensions?|reasons?|alternatives?|approaches?|issues?|"
        r"items?|themes?|checks?|gates?|auditors?|modes?|levels?|tiers?|rules?|paths?|"
        r"points?|questions?|areas?|goals?|tasks?)\b",
        re.IGNORECASE,
    ),
)

_SCALE_MAP: dict[str, float] = {
    "k": 1e3,
    "thousand": 1e3,
    "m": 1e6,
    "mm": 1e6,
    "mn": 1e6,
    "million": 1e6,
    "b": 1e9,
    "bn": 1e9,
    "billion": 1e9,
    "t": 1e12,
    "tn": 1e12,
    "trillion": 1e12,
}

_CURRENCY_SYMBOL_MAP: dict[str, str] = {"$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY"}
_CURRENCY_CODES: frozenset[str] = frozenset(
    {"USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "INR"}
)
_WORD_ONES: dict[str, int] = {
    "zero": 0,
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "eleven": 11,
    "twelve": 12,
    "thirteen": 13,
    "fourteen": 14,
    "fifteen": 15,
    "sixteen": 16,
    "seventeen": 17,
    "eighteen": 18,
    "nineteen": 19,
}
_WORD_TENS: dict[str, int] = {
    "twenty": 20,
    "thirty": 30,
    "forty": 40,
    "fifty": 50,
    "sixty": 60,
    "seventy": 70,
    "eighty": 80,
    "ninety": 90,
}

_UNIVERSAL_UNIT_PAIRS: tuple[tuple[float, frozenset[str]], ...] = (
    (
        60.0,
        frozenset(
            {
                "s",
                "sec",
                "secs",
                "second",
                "seconds",
                "min",
                "mins",
                "minute",
                "minutes",
                "s/min",
                "sec/min",
                "seconds/min",
                "seconds/minute",
                "min/h",
                "min/hr",
                "mins/hr",
                "minutes/hr",
                "minutes/hour",
            }
        ),
    ),
    (
        24.0,
        frozenset(
            {"h", "hr", "hrs", "hour", "hours", "h/d", "hr/d", "hr/day", "hrs/day", "hours/day"}
        ),
    ),
    (7.0, frozenset({"d", "day", "days", "d/wk", "day/wk", "days/week"})),
    (365.0, frozenset({"d", "day", "days", "days/yr", "days/year"})),
    (366.0, frozenset({"d", "day", "days", "days/yr", "days/year"})),
    (365.25, frozenset({"d", "day", "days", "days/yr", "days/year"})),
    (52.0, frozenset({"wk", "wks", "week", "weeks", "wk/yr", "wks/yr", "weeks/year"})),
    (12.0, frozenset({"mo", "mos", "month", "months", "mo/yr", "mos/yr", "months/year"})),
    (8760.0, frozenset({"h", "hr", "hrs", "hour", "hours", "hr/yr", "hrs/yr", "hours/year"})),
    (
        86400.0,
        frozenset(
            {
                "s",
                "sec",
                "secs",
                "second",
                "seconds",
                "s/d",
                "s/day",
                "sec/day",
                "secs/day",
                "seconds/day",
            }
        ),
    ),
    (
        3600.0,
        frozenset(
            {
                "s",
                "sec",
                "secs",
                "second",
                "seconds",
                "s/h",
                "s/hr",
                "sec/hr",
                "secs/hr",
                "seconds/hour",
            }
        ),
    ),
    (
        1024.0,
        frozenset(
            {
                "b",
                "byte",
                "bytes",
                "kb",
                "mb",
                "gb",
                "kib",
                "mib",
                "gib",
                "bytes/kb",
                "bytes/kib",
                "kb/mb",
                "kib/mib",
                "mb/gb",
                "mib/gib",
            }
        ),
    ),
    (1_048_576.0, frozenset({"b", "byte", "bytes", "mb", "mib", "bytes/mb", "bytes/mib"})),
    (1_073_741_824.0, frozenset({"b", "byte", "bytes", "gb", "gib", "bytes/gb", "bytes/gib"})),
    (8.0, frozenset({"bit", "bits", "bits/byte"})),
    (360.0, frozenset({"deg", "degree", "degrees", "°"})),
    (180.0, frozenset({"deg", "degree", "degrees", "°"})),
    (90.0, frozenset({"deg", "degree", "degrees", "°"})),
    (273.15, frozenset({"k", "kelvin"})),
    (9.80665, frozenset({"m/s2", "m/s^2"})),
)

_UNAMBIGUOUS_BARE_SCALES: frozenset[float] = frozenset(
    {1024.0, 1_048_576.0, 1_073_741_824.0, 3600.0, 86400.0, 8760.0}
)

_APPROX_PREFIX_RE = r"(?:(?:~|≈|approx\.?\s*|approximately\s+|roughly\s+|about\s+|around\s+))?"
_ISO_DATE_RE = re.compile(
    r"\b(?P<y>(?:19|20)\d{2})-(?P<m>0[1-9]|1[0-2])-(?P<d>0[1-9]|[12]\d|3[01])\b"
)
_RATIO_RE = re.compile(
    r"(?<![A-Za-z\d:])\b(?P<a>\d+(?:\.\d+)?)\s*:\s*(?P<b>\d+(?:\.\d+)?)\b(?![\d:])"
)
_CURRENCY_NUM_RE = re.compile(
    _APPROX_PREFIX_RE
    + r"(?:(?<![A-Za-z\d])(?P<neg>-))?"
    + r"(?:(?P<sym>[\$€£¥])[ \t]*|(?P<code>USD|EUR|GBP|JPY|CAD|AUD|CHF|INR)[ \t]+)"
    + r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    + r"(?:[ \t]*(?P<scale>thousand|million|billion|trillion|mm|mn|bn|tn|[KMBT])\b)?",
    re.IGNORECASE,
)
_NUM_UNIT_RE = re.compile(
    _APPROX_PREFIX_RE
    + r"(?<![A-Za-z\d\.])"
    + r"(?P<neg>(?<![A-Za-z\d\.%])-)?"
    + r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    + r"(?:"
    + r"[ \t]*(?P<pct>%|percent\b|pct\b)"
    + r"|[ \t]*(?P<scale>thousand|million|billion|trillion)\b"
    + r"|(?P<unit_tight>(?:ms|sec|secs|min|mins|hr|hrs|kg|mg|ml|"
    + r"gb|mb|kb|tb|gib|mib|kib|tib|bytes?|bits?|mw|kw|bps|rps|qps|"
    + r"hz|khz|mhz|ghz|deg|degrees?|x)"
    + r"(?:/(?:sec|secs|second|seconds|s|min|mins|minute|minutes|hr|hrs|hour|hours|h|"
    + r"day|days|d|wk|wks|week|weeks|yr|yrs|year|years|tx|op|ops|req|reqs|requests?|query|queries))?)\b"
    + r"|(?P<short_scale>[KMBT])\b"
    + r"|[ \t\-]+(?P<unit>(?:USD|EUR|GBP|JPY|ms|sec|secs|second|seconds|min|mins|minute|minutes|"
    + r"hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years|"
    + r"kg|g|mg|ml|l|gb|mb|kb|tb|gib|mib|kib|tib|bytes?|bits?|(?:database[ \t]+)?pages?(?:/tx)?|"
    + r"mw|kw|w|bps|basis[ \t]+points?|percentage[ \t]+points?|rps|qps|hz|khz|mhz|ghz|deg|degrees?|°)"
    + r"(?:/(?:sec|secs|second|seconds|s|min|mins|minute|minutes|hr|hrs|hour|hours|h|"
    + r"day|days|d|wk|wks|week|weeks|yr|yrs|year|years|tx|op|ops|req|reqs|requests?|query|queries))?"
    + r"|(?:(?:write|read)[ \t]+)?(?:transactions?|requests?|reqs?|ops?|tx|queries)/(?:sec|secs|second|seconds|s|min|mins|minute|minutes|hr|hrs|hour|hours|h))\b"
    + r")",
    re.IGNORECASE,
)
_WORD_NUM_TOKEN = (
    r"(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
    r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|"
    r"twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)"
)
_WORD_QUANTITY_RE = re.compile(
    _APPROX_PREFIX_RE
    + rf"\b(?P<words>{_WORD_NUM_TOKEN}(?:[ \t\-]+(?:and[ \t]+)?{_WORD_NUM_TOKEN})*)"
    + r"(?:[ \t]+point[ \t]+(?P<frac>(?:zero|one|two|three|four|five|six|seven|eight|nine)"
    + r"(?:[ \t]+(?:zero|one|two|three|four|five|six|seven|eight|nine))*))?"
    + r"[ \t]+(?P<tail>percent|%|thousand|million|billion|trillion)\b",
    re.IGNORECASE,
)
_STANDALONE_NUM_RE = re.compile(
    _APPROX_PREFIX_RE
    + r"(?<![A-Za-z\d\.\-/])(?<!\d,)"
    + r"(?P<neg>-)?"
    + r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d{2,})"
    + r"(?!(?:[A-Za-z\d]|,\d|/\d|-\d|\.\d))",
    re.IGNORECASE,
)


def _is_universal_unit_constant(value: float, unit: str = "", raw_text: str = "") -> bool:
    norm_unit = unit.strip().lower()
    raw_lower = raw_text.strip().lower()
    if math.isclose(value, 100.0, abs_tol=1e-9) and (
        norm_unit in {"%", "percent"} or "%" in raw_lower
    ):
        return True
    if math.isclose(value, 0.0, abs_tol=1e-9) and norm_unit in {"", "%"}:
        return True
    if any(
        math.isclose(value, z_val, rel_tol=1e-3, abs_tol=1e-4) for z_val in (1.645, 1.96, 2.576)
    ) and ("z" in raw_lower or norm_unit == "z"):
        return True
    if (
        norm_unit == ""
        and not any(ch in raw_lower for ch in ("$", "€", "£", "¥", "%"))
        and (
            math.isclose(value, math.pi, rel_tol=1e-3, abs_tol=1e-4)
            or any(
                math.isclose(value, s, rel_tol=1e-9, abs_tol=1e-9) for s in _UNAMBIGUOUS_BARE_SCALES
            )
        )
    ):
        return True
    if norm_unit:
        for const_val, units in _UNIVERSAL_UNIT_PAIRS:
            if norm_unit in units and math.isclose(value, const_val, rel_tol=1e-3, abs_tol=1e-6):
                return True
    return False


def _normalize_value_and_unit(value: float, unit: str = "") -> tuple[float, str]:
    raw_u = unit.strip()
    if not raw_u:
        return value, ""
    lower_u = raw_u.lower()
    if lower_u in {"%", "percent", "pct"}:
        return value, "%"
    if lower_u in {"bps", "basis_points", "basis points"}:
        return value / 100.0, "%"
    m_compound = re.match(
        r"^(?P<cur>\$|€|£|¥|usd|eur|gbp|jpy|cad|aud|chf|inr)[_\s\-]*(?P<sc>k|m|mm|mn|b|bn|t|thousand|million|billion|trillion)$",
        lower_u,
    )
    if m_compound:
        cur = m_compound.group("cur")
        base_cur = _CURRENCY_SYMBOL_MAP.get(cur, cur.upper())
        return value * _SCALE_MAP[m_compound.group("sc")], base_cur
    m_rev = re.match(
        r"^(?P<sc>k|m|mm|mn|b|bn|t|thousand|million|billion|trillion)[_\s\-]*(?P<cur>\$|€|£|¥|usd|eur|gbp|jpy)$",
        lower_u,
    )
    if m_rev:
        cur = m_rev.group("cur")
        base_cur = _CURRENCY_SYMBOL_MAP.get(cur, cur.upper())
        return value * _SCALE_MAP[m_rev.group("sc")], base_cur
    if raw_u in _CURRENCY_SYMBOL_MAP:
        return value, _CURRENCY_SYMBOL_MAP[raw_u]
    if raw_u.upper() in _CURRENCY_CODES:
        return value, raw_u.upper()
    _data_size_bytes: dict[str, float] = {
        "byte": 1.0,
        "bytes": 1.0,
        "kib": 1024.0,
        "mib": 1024.0**2,
        "gib": 1024.0**3,
        "tib": 1024.0**4,
        "kb": 1_000.0,
        "mb": 1_000_000.0,
        "gb": 1_000_000_000.0,
        "tb": 1_000_000_000_000.0,
    }
    _rate_den_seconds: dict[str, float] = {
        "s": 1.0,
        "min": 60.0,
        "h": 3600.0,
        "days": 86400.0,
        "weeks": 604800.0,
        "years": 31536000.0,
    }
    if "/" in raw_u:
        num_part, den_part = raw_u.split("/", 1)
        num_val, num_norm = _normalize_value_and_unit(value, num_part.strip())
        _, den_norm = _normalize_value_and_unit(1.0, den_part.strip())
        if num_norm and den_norm:
            if den_norm in _rate_den_seconds:
                return num_val / _rate_den_seconds[den_norm], f"{num_norm}/s"
            return num_val, f"{num_norm}/{den_norm}"
    if lower_u in _data_size_bytes:
        return value * _data_size_bytes[lower_u], "bytes"
    if raw_u in {"K", "M", "B", "T"} or (len(lower_u) > 1 and lower_u in _SCALE_MAP):
        return value * _SCALE_MAP[lower_u], ""
    aliases = {
        "sec": "s",
        "secs": "s",
        "second": "s",
        "seconds": "s",
        "mins": "min",
        "minute": "min",
        "minutes": "min",
        "hr": "h",
        "hrs": "h",
        "hour": "h",
        "hours": "h",
        "day": "days",
        "wk": "weeks",
        "wks": "weeks",
        "week": "weeks",
        "mo": "months",
        "mos": "months",
        "month": "months",
        "yr": "years",
        "yrs": "years",
        "year": "years",
        "reqs": "req",
        "requests": "req",
        "request": "req",
        "queries": "query",
        "byte": "bytes",
        "bit": "bits",
        "page": "pages",
        "database page": "pages",
        "database pages": "pages",
        "transaction": "tx",
        "transactions": "tx",
        "write transaction": "tx",
        "write transactions": "tx",
        "read transaction": "tx",
        "read transactions": "tx",
        "degree": "deg",
        "degrees": "deg",
        "°": "deg",
        "rps": "req/s",
        "qps": "query/s",
    }
    return value, aliases.get(lower_u, lower_u)


def _units_compatible(unit_a: str, unit_b: str) -> bool:
    ua, ub = unit_a.strip(), unit_b.strip()
    if ua == ub:
        return True
    if not ua or not ub:
        return True
    if (ua == "%" and ub in {"ratio", "fraction"}) or (ub == "%" and ua in {"ratio", "fraction"}):
        return True
    return ua.lower() == ub.lower()


def _parse_word_number(words: str, frac_words: str | None = None) -> float | None:
    total, current, seen = 0, 0, False
    for tok in re.split(r"[\s\-]+", words.strip().lower()):
        if tok in {"", "and"}:
            continue
        if tok in _WORD_ONES:
            current += _WORD_ONES[tok]
            seen = True
        elif tok in _WORD_TENS:
            current += _WORD_TENS[tok]
            seen = True
        elif tok == "hundred":
            current = (current or 1) * 100
            seen = True
        else:
            return None
    if not seen:
        return None
    val = float(total + current)
    if frac_words:
        digits: list[str] = []
        for ftok in frac_words.strip().lower().split():
            if ftok in _WORD_ONES and _WORD_ONES[ftok] < 10:
                digits.append(str(_WORD_ONES[ftok]))
            else:
                return None
        val += float(f"0.{''.join(digits)}")
    return val


class LightweightQuantity(StrictModel):
    """Agents-free quantity model aligned with `det_gate.ExtractedQuantity`."""

    raw_text: str
    value: float
    unit: str = ""
    normalized_value: float
    normalized_unit: str = ""
    scale_factor: float = 1.0
    precision_decimals: int = 0
    is_approximate: bool = False
    span_start: int = 0
    span_end: int = 0


class LightweightProseMatcher:
    """Agents-free quantity & URL matcher for isolated Observatory fallback scoring."""

    def extract_urls(self, text: str) -> list[str]:
        urls: list[str] = []
        for m in _URL_RE.finditer(text):
            cleaned = m.group(0).rstrip(".,;:!?)]}\"'`")
            if cleaned:
                urls.append(cleaned)
        return urls

    @staticmethod
    def _mask_excluded_spans(text: str) -> str:
        chars = list(text)

        def _blank(start: int, end: int) -> None:
            for idx in range(start, end):
                if chars[idx] != "\n":
                    chars[idx] = " "

        for m in _URL_RE.finditer(text):
            _blank(m.start(), m.end())
        for m in _NODE_REF_RE.finditer(text):
            _blank(m.start(), m.end())
        for pat in _STRUCTURAL_ID_RES:
            for m in pat.finditer(text):
                _blank(m.start(), m.end())
        return "".join(chars)

    def extract_quantities(self, text: str) -> list[LightweightQuantity]:
        masked = self._mask_excluded_spans(text)
        occupied: list[tuple[int, int]] = []
        results: list[LightweightQuantity] = []

        def _overlaps(start: int, end: int) -> bool:
            return any(not (end <= s or start >= e) for s, e in occupied)

        def _record(item: LightweightQuantity) -> None:
            occupied.append((item.span_start, item.span_end))
            results.append(item)

        for m in _ISO_DATE_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            val = float(f"{m.group('y')}{m.group('m')}{m.group('d')}")
            _record(
                LightweightQuantity(
                    raw_text=text[m.start() : m.end()].strip(),
                    value=val,
                    unit="date",
                    normalized_value=val,
                    normalized_unit="date",
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        for m in _RATIO_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            b_val = float(m.group("b"))
            if b_val == 0.0:
                continue
            ratio_val = float(m.group("a")) / b_val
            _record(
                LightweightQuantity(
                    raw_text=text[m.start() : m.end()].strip(),
                    value=ratio_val,
                    unit="ratio",
                    normalized_value=ratio_val,
                    normalized_unit="ratio",
                    precision_decimals=4,
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        for m in _CURRENCY_NUM_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            num_str = m.group("num")
            val = (-1.0 if m.group("neg") else 1.0) * float(num_str.replace(",", ""))
            scale = _SCALE_MAP.get((m.group("scale") or "").strip().lower(), 1.0)
            sym, code = m.group("sym"), m.group("code")
            unit = _CURRENCY_SYMBOL_MAP.get(sym, "") if sym else (code.upper() if code else "")
            _record(
                LightweightQuantity(
                    raw_text=raw,
                    value=val,
                    unit=unit,
                    normalized_value=val * scale,
                    normalized_unit=unit,
                    scale_factor=scale,
                    precision_decimals=len(num_str.split(".", 1)[1]) if "." in num_str else 0,
                    is_approximate=bool(
                        re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE)
                    ),
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        for m in _WORD_QUANTITY_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            parsed_val = _parse_word_number(m.group("words"), m.group("frac"))
            if parsed_val is None:
                continue
            raw = text[m.start() : m.end()].strip()
            tail = m.group("tail").strip().lower()
            unit = "%" if tail in {"percent", "%"} else ""
            scale = 1.0 if unit == "%" else _SCALE_MAP.get(tail, 1.0)
            _record(
                LightweightQuantity(
                    raw_text=raw,
                    value=parsed_val,
                    unit=unit,
                    normalized_value=parsed_val * scale,
                    normalized_unit=unit,
                    scale_factor=scale,
                    precision_decimals=len((m.group("frac") or "").split())
                    if m.group("frac")
                    else 0,
                    is_approximate=bool(
                        re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE)
                    ),
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        for m in _NUM_UNIT_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            num_str = m.group("num")
            val = (-1.0 if m.group("neg") else 1.0) * float(num_str.replace(",", ""))
            pct = m.group("pct")
            scale_word = (m.group("scale") or m.group("short_scale") or "").strip().lower()
            unit_raw = (m.group("unit_tight") or m.group("unit") or "").strip()
            if pct:
                norm_val, norm_unit, scale, unit = val, "%", 1.0, "%"
            elif scale_word:
                scale = _SCALE_MAP.get(scale_word, 1.0)
                norm_val, norm_unit, unit = val * scale, "", ""
            else:
                unit = unit_raw
                norm_val, norm_unit = _normalize_value_and_unit(val, unit_raw)
                scale = abs(norm_val / val) if val != 0.0 and norm_val != val else 1.0
            _record(
                LightweightQuantity(
                    raw_text=raw,
                    value=val,
                    unit=unit,
                    normalized_value=norm_val,
                    normalized_unit=norm_unit,
                    scale_factor=scale,
                    precision_decimals=len(num_str.split(".", 1)[1]) if "." in num_str else 0,
                    is_approximate=bool(
                        re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE)
                    ),
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        for m in _STANDALONE_NUM_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            num_str = m.group("num")
            val = (-1.0 if m.group("neg") else 1.0) * float(num_str.replace(",", ""))
            _record(
                LightweightQuantity(
                    raw_text=raw,
                    value=val,
                    normalized_value=val,
                    precision_decimals=len(num_str.split(".", 1)[1]) if "." in num_str else 0,
                    is_approximate=bool(
                        re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE)
                    ),
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        results.sort(key=lambda item: item.span_start)
        return results

    def values_match(
        self,
        extracted: LightweightQuantity,
        target_value: float,
        target_unit: str = "",
        target_raw: str = "",
    ) -> bool:
        if extracted.normalized_unit == "date" and target_raw:
            if extracted.raw_text.strip() == target_raw.strip():
                return True
        norm_val, norm_unit = _normalize_value_and_unit(target_value, target_unit)
        ext_val, ext_unit = extracted.normalized_value, extracted.normalized_unit
        if ext_unit and norm_unit and not _units_compatible(ext_unit, norm_unit):
            return False
        base_eps = 1e-6 * max(1.0, abs(norm_val))
        if extracted.precision_decimals >= 1:
            raw_half = 0.5 * (10.0 ** (-extracted.precision_decimals)) * extracted.scale_factor
            half_ulp = (
                min(raw_half, 0.005 * abs(norm_val)) + base_eps
                if extracted.scale_factor > 1.0
                else raw_half + base_eps
            )
        else:
            half_ulp = base_eps
        tol = max(half_ulp, 0.015 * abs(norm_val)) if extracted.is_approximate else half_ulp
        if abs(ext_val - norm_val) <= tol:
            return True
        if (
            not ext_unit
            and extracted.scale_factor == 1.0
            and target_unit.strip()
            and norm_unit not in _CURRENCY_CODES
            and (norm_unit == "bytes" or "/" in norm_unit)
        ):
            u_eps = 1e-6 * max(1.0, abs(target_value))
            u_half = (
                0.5 * (10.0 ** (-extracted.precision_decimals)) + u_eps
                if extracted.precision_decimals >= 1
                else u_eps
            )
            u_tol = max(u_half, 0.015 * abs(target_value)) if extracted.is_approximate else u_half
            if abs(ext_val - target_value) <= u_tol:
                return True
        if (
            not norm_unit
            and ext_unit
            and extracted.value != ext_val
            and ext_unit not in _CURRENCY_CODES
            and (ext_unit == "bytes" or "/" in ext_unit)
        ):
            src_eps = 1e-6 * max(1.0, abs(target_value))
            src_half = (
                0.5 * (10.0 ** (-extracted.precision_decimals)) + src_eps
                if extracted.precision_decimals >= 1
                else src_eps
            )
            src_tol = (
                max(src_half, 0.015 * abs(target_value)) if extracted.is_approximate else src_half
            )
            if abs(extracted.value - target_value) <= src_tol:
                return True
        if ext_unit == "%" and norm_unit in {"", "ratio", "fraction"}:
            if abs(ext_val - (norm_val * 100.0)) <= tol:
                return True
        if norm_unit == "%" and ext_unit in {"", "ratio", "fraction"}:
            r_half = (
                0.5 * (10.0 ** (-extracted.precision_decimals)) * 100.0
                if extracted.precision_decimals >= 1
                else 0.0
            )
            r_tol = max(r_half + 1e-4, 0.015 * abs(norm_val) if extracted.is_approximate else 0.0)
            if abs((ext_val * 100.0) - norm_val) <= r_tol:
                return True
        return False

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
    ) -> dict[str, Any]:
        """Compute symmetric unbacked figure/URL stats identically to `SymmetricComparator`."""
        backed_qtys: list[LightweightQuantity] = []
        allowed_urls: set[str] = set()
        for src in (prompt, *evidence_texts):
            if not src:
                continue
            backed_qtys.extend(self.extract_quantities(src))
            allowed_urls.update(self.extract_urls(src))

        out_qtys = self.extract_quantities(output_text)
        unbacked_figures: list[str] = []
        for qty in out_qtys:
            if _is_universal_unit_constant(qty.value, qty.unit, qty.raw_text):
                continue
            if any(
                self.values_match(qty, bq.normalized_value, bq.normalized_unit, bq.raw_text)
                or (
                    bool(bq.unit)
                    and bq.normalized_unit not in _CURRENCY_CODES
                    and bq.value != bq.normalized_value
                    and self.values_match(qty, bq.value, bq.unit, bq.raw_text)
                )
                for bq in backed_qtys
            ):
                continue
            unbacked_figures.append(qty.raw_text)

        out_urls = self.extract_urls(output_text)
        unverified_urls_count = sum(1 for url in out_urls if url not in allowed_urls)
        return {
            "run_id": run_id,
            "extracted_figures_count": len(out_qtys),
            "unbacked_figures_count": len(unbacked_figures),
            "unbacked_figures": unbacked_figures,
            "unverified_urls_count": unverified_urls_count,
            "llm_calls": llm_calls,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "latency_sec": latency_sec,
            "applied_patches_count": applied_patches_count,
        }


__all__ = [
    "AGENT_LEAK_SCRUB_RE",
    "ASSUMPTION_MARKER_RE",
    "GAP_MARKER_RE",
    "LightweightProseMatcher",
    "LightweightQuantity",
    "build_patch_diffs",
    "compute_prompt_hash",
    "ensure_run_persisted",
    "extract_prompt_preview",
    "extract_verified_evidence_texts",
    "read_final_answer",
    "read_store_events",
    "read_store_prompt",
    "scrub_blind_output",
]
