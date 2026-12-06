"""Stage 3A Deterministic Gate: numeric/unit/denominator/URL/constraint/hesitation checks.

Owned by Lane 2 (Kabir). Implements `DeterministicGateProtocol` from `contracts.py` and
exposes `NumericMatcher` / `ExtractedQuantity` for symmetric post-hoc auditing (Lane 3).
Zero LLM calls, zero rubber-stamping.
"""

from __future__ import annotations

import ast
import math
import re
import uuid
from typing import Any

from chain_of_command.agents.constitution import is_universal_unit_constant
from chain_of_command.contracts import SandboxProtocol, WorkspaceToolsProtocol
from chain_of_command.graph.models import (
    CommitResult,
    DefectClass,
    EdgeType,
    EpistemicTier,
    EvidenceSourceType,
    FigureNode,
    FigureOrigin,
    GraphDelta,
    GraphSnapshot,
    HesitationFlag,
    NodeStatus,
    RejectionTicket,
    SandboxResult,
    StrictModel,
)
from chain_of_command.llm.parser import scan_thought_hesitation as _scan_claims_hesitation

_INACTIVE_STATUSES: frozenset[NodeStatus] = frozenset(
    {
        NodeStatus.REJECTED,
        NodeStatus.SUPERSEDED,
        NodeStatus.STALE,
        NodeStatus.DISPUTED,
    }
)

_URL_RE = re.compile(r"https?://[^\s<>\"'`\)\]\},;]+", re.IGNORECASE)
_NODE_REF_RE = re.compile(
    r"\[?@[PEFACDK][A-Za-z0-9_\-]*\]?"
    r"|\b(?:E_(?:sbx|file|web|fetch|prompt)|[FCADK]_T\d+|A_backoff)_[A-Za-z0-9_]+\b"
)

_SMALL_LITERAL_WORDS: tuple[str, ...] = (
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
)
_PRIMARY_EVIDENCE_TYPES: frozenset[EvidenceSourceType] = frozenset({EvidenceSourceType.FILE})

# Structural / protocol / standard identifiers excluded from empirical quantity checks.
_STRUCTURAL_ID_RES: tuple[re.Pattern[str], ...] = (
    # Phase 1, Step 3, Stage 3A, Section 2.1, Option 2, Tier 1, Layer 3, Table 2, etc.
    re.compile(
        r"\b(?:phase|step|stage|section|option|tier|layer|level|wave|cycle|part|"
        r"table|figure|fig\.?|appendix|item|rule|task|branch|track|chapter|clause|"
        r"article|art\.?|criterion|pillar)\s+\d+(?:\.\d+)*[A-Za-z]?\b",
        re.IGNORECASE,
    ),
    # Standards, protocols & status/error codes: HTTP 503, HTTP/2, ISO 27001, RFC 9110, IEEE 802.11, CVE-2024-1234
    re.compile(
        r"\b(?:HTTP[/\s]?|HTTPS[/\s]?|ISO[-\s]?|RFC[-\s]?|IEEE[-\s]?|CVE-\d{4}-|SOC[-\s]?|"
        r"SHA-?|UTF-?|IPv|TLS\s+|OAuth\s+|SQL-?|WCAG\s+|ANSI[-\s]?|FIPS[-\s]?|"
        r"NIST[-\s]?SP\s+|EC|S)\d+(?:[\.\-/]\d+)*\b",
        re.IGNORECASE,
    ),
    # Quarters: Q1, Q2, Q3, Q4, Q1-Q4
    re.compile(r"\bQ[1-4](?:\s*[-–—]\s*Q[1-4])?\b", re.IGNORECASE),
    # Semver: v2.1, v1.2.3, 3.12.0
    re.compile(r"\bv\d+\.\d+(?:\.\d+)?(?:-[A-Za-z0-9\.]+)?\b"),
    re.compile(r"\b\d+\.\d+\.\d+\b"),
    # Numbered list markers at line start: "1. Foo", "2) Bar"
    re.compile(r"(?m)^\s*\d+[\.\)]\s+"),
    # Numeric ordinals: 1st, 2nd, 3rd, 4th ...
    re.compile(r"\b\d+(?:st|nd|rd|th)\b", re.IGNORECASE),
    # Bare small integer counts (<= 12) before structural nouns (never domain measurements/entities)
    re.compile(
        r"(?<![\$€£¥\.\d\-])\b(?:1[0-2]|[1-9])\b"
        r"(?!(?:\s*%|\s*percent|\s*(?:k|m|b|t|thousand|million|billion|trillion)\b|"
        r"\s*(?:usd|eur|gbp|jpy|ms|sec|secs|second|seconds|s|min|mins|minute|minutes|"
        r"hr|hrs|hours?|days?|weeks?|months?|years?|kg|g|mg|ml|l|gb|mb|kb|tb|gib|mib|kib|bytes?|bits?|pages?|mw|kw|bps|"
        r"(?:basis|percentage)\s+points?)\b))"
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

_CURRENCY_SYMBOL_MAP: dict[str, str] = {
    "$": "USD",
    "€": "EUR",
    "£": "GBP",
    "¥": "JPY",
}

_CURRENCY_CODES: frozenset[str] = frozenset(
    {"USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "INR"}
)
_SMALL_WORD_DISALLOWED_UNITS: frozenset[str] = (
    frozenset({"%", "bytes", "sec", "date", "ratio"}) | _CURRENCY_CODES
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

_APPROX_PREFIX_RE = r"(?:(?:~|≈|approx\.?\s*|approximately\s+|roughly\s+|about\s+|around\s+))?"

# ISO dates: 2026-08-15 (CVE-YYYY-NNNN is already masked before extraction)
_ISO_DATE_RE = re.compile(
    r"\b(?P<y>(?:19|20)\d{2})-(?P<m>0[1-9]|1[0-2])-(?P<d>0[1-9]|[12]\d|3[01])\b"
)

# Ratios: 3:1, 4.5:2 (excluding HH:MM:SS timestamps)
_RATIO_RE = re.compile(
    r"(?<![A-Za-z\d:])\b(?P<a>\d+(?:\.\d+)?)\s*:\s*(?P<b>\d+(?:\.\d+)?)\b(?![\d:])"
)

# Currency + number + optional scale: $1.2 million, -$1,200,000, $40M, USD 40B, €500k
_CURRENCY_NUM_RE = re.compile(
    _APPROX_PREFIX_RE
    + r"(?:(?<![A-Za-z\d])(?P<neg>-))?"
    + r"(?:(?P<sym>[\$€£¥])[ \t]*|(?P<code>USD|EUR|GBP|JPY|CAD|AUD|CHF|INR)[ \t]+)"
    + r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    + r"(?:[ \t]*(?P<scale>thousand|million|billion|trillion|mm|mn|bn|tn|[KMBT])\b)?",
    re.IGNORECASE,
)

# Number + percent / scale / unit: 14%, -39%, 14.3%, 14 percent, 1.2M, 12ms, 64GB, 100x, 25 basis points, 2,048,000 bytes/sec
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

# Word-number + percent / scale: "fourteen percent", "two million", "twenty-five percent"
_WORD_NUM_TOKEN = (
    r"(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
    r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|"
    r"twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)"
)
_WORD_QUANTITY_RE = re.compile(
    _APPROX_PREFIX_RE
    + rf"\b(?P<words>{_WORD_NUM_TOKEN}(?:[ \t\-]+(?:and[ \t]+)?{_WORD_NUM_TOKEN})*)"
    + r"(?:[ \t]+point[ \t]+(?P<frac>(?:zero|one|two|three|four|five|six|seven|eight|nine)(?:[ \t]+(?:zero|one|two|three|four|five|six|seven|eight|nine))*))?"
    + r"[ \t]+(?P<tail>percent|%|thousand|million|billion|trillion)\b",
    re.IGNORECASE,
)

# Standalone empirical numbers (decimals, comma-grouped, or bare integers >= 2 digits)
_STANDALONE_NUM_RE = re.compile(
    _APPROX_PREFIX_RE
    + r"(?<![A-Za-z\d\.\-/])(?<!\d,)"
    + r"(?P<neg>-)?"
    + r"(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d{2,})"
    + r"(?!(?:[A-Za-z\d]|,\d|/\d|-\d|\.\d))",
    re.IGNORECASE,
)


def _parse_word_number(words: str, frac_words: str | None = None) -> float | None:
    tokens = re.split(r"[\s\-]+", words.strip().lower())
    total = 0
    current = 0
    seen = False
    for tok in tokens:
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
    total += current
    val = float(total)
    if frac_words:
        digits: list[str] = []
        for ftok in frac_words.strip().lower().split():
            if ftok in _WORD_ONES and _WORD_ONES[ftok] < 10:
                digits.append(str(_WORD_ONES[ftok]))
            else:
                return None
        val += float(f"0.{''.join(digits)}")
    return val


def normalize_value_and_unit(value: float, unit: str = "") -> tuple[float, str]:
    """Normalize a numeric figure's scale suffix encoded in its unit (e.g., USD_M -> USD * 1e6)."""
    raw_u = unit.strip()
    if not raw_u:
        return value, ""

    lower_u = raw_u.lower()
    if lower_u in {"%", "percent", "pct"}:
        return value, "%"
    if lower_u in {"bps", "basis_points", "basis points", "basis_point", "basis point"}:
        return value / 100.0, "%"

    # Handle patterns like USD_M, USD_K, USD_B, $M, $B, M USD, EUR_M
    m_compound = re.match(
        r"^(?P<cur>\$|€|£|¥|usd|eur|gbp|jpy|cad|aud|chf|inr)[_\s\-]*(?P<sc>k|m|mm|mn|b|bn|t|thousand|million|billion|trillion)$",
        lower_u,
    )
    if m_compound:
        cur = m_compound.group("cur")
        base_cur = _CURRENCY_SYMBOL_MAP.get(cur, cur.upper())
        mult = _SCALE_MAP[m_compound.group("sc")]
        return value * mult, base_cur

    m_rev = re.match(
        r"^(?P<sc>k|m|mm|mn|b|bn|t|thousand|million|billion|trillion)[_\s\-]*(?P<cur>\$|€|£|¥|usd|eur|gbp|jpy)$",
        lower_u,
    )
    if m_rev:
        cur = m_rev.group("cur")
        base_cur = _CURRENCY_SYMBOL_MAP.get(cur, cur.upper())
        mult = _SCALE_MAP[m_rev.group("sc")]
        return value * mult, base_cur

    if raw_u in _CURRENCY_SYMBOL_MAP:
        return value, _CURRENCY_SYMBOL_MAP[raw_u]
    if raw_u.upper() in _CURRENCY_CODES:
        return value, raw_u.upper()
    # Time/mass/data canonical aliases & byte-prefix multipliers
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
        num_val, num_norm = normalize_value_and_unit(value, num_part.strip())
        _, den_norm = normalize_value_and_unit(1.0, den_part.strip())
        if num_norm and den_norm:
            if den_norm in _rate_den_seconds:
                return num_val / _rate_den_seconds[den_norm], f"{num_norm}/s"
            return num_val, f"{num_norm}/{den_norm}"

    if lower_u in _data_size_bytes:
        return value * _data_size_bytes[lower_u], "bytes"

    # Keep lowercase SI single-letter units ('m' meters, 'b' bytes, 't' tonnes) distinct from K/M/B/T scales.
    if raw_u in {"K", "M", "B", "T"} or (len(lower_u) > 1 and lower_u in _SCALE_MAP):
        return value * _SCALE_MAP[lower_u], ""

    alias_map = {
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
        "req": "req",
        "reqs": "req",
        "request": "req",
        "requests": "req",
        "query": "query",
        "queries": "query",
        "percentage point": "pp",
        "percentage points": "pp",
    }
    return value, alias_map.get(lower_u, lower_u)


def _units_compatible(unit_a: str, unit_b: str) -> bool:
    ua = unit_a.strip()
    ub = unit_b.strip()
    if ua == ub:
        return True
    if not ua or not ub:
        # Allow unitless match EXCEPT currency vs percent mismatch
        other = ua or ub
        return other not in _CURRENCY_CODES or not (ua and ub)
    if ua == "%" and ub in {"ratio", "fraction"}:
        return True
    if ub == "%" and ua in {"ratio", "fraction"}:
        return True
    if "/" in ua and "/" not in ub:
        num_a, den_a = ua.split("/", 1)
        if num_a == ub and den_a in {"days", "weeks", "months", "years"}:
            return True
    if "/" in ub and "/" not in ua:
        num_b, den_b = ub.split("/", 1)
        if num_b == ua and den_b in {"days", "weeks", "months", "years"}:
            return True
    return ua.lower() == ub.lower()


def _count_decimals(num_str: str) -> int:
    if "." not in num_str:
        return 0
    return len(num_str.split(".", 1)[1])


def _sanitize_ident(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_]+", "_", name.strip().lower()).strip("_")
    if not cleaned or cleaned[0].isdigit():
        return f"v_{cleaned}"
    return cleaned


class _FloatEqRewriter(ast.NodeTransformer):
    """Rewrite single `a == b` comparisons to tolerance-safe `_coc_eq(a, b)` for IEEE-754 floats."""

    def visit_Compare(self, node: ast.Compare) -> ast.AST:
        self.generic_visit(node)
        if len(node.ops) == 1 and isinstance(node.ops[0], ast.Eq):
            return ast.copy_location(
                ast.Call(
                    func=ast.Name(id="_coc_eq", ctx=ast.Load()),
                    args=[node.left, node.comparators[0]],
                    keywords=[],
                ),
                node,
            )
        return node


def _rewrite_constraint_float_eq(expr_ast: ast.Expression) -> tuple[str, bool]:
    """Return compiled Python source with IEEE-754 float `==` tolerance and whether `_coc_eq` is used."""
    used = any(
        isinstance(n, ast.Compare) and len(n.ops) == 1 and isinstance(n.ops[0], ast.Eq)
        for n in ast.walk(expr_ast)
    )
    if not used:
        return ast.unparse(expr_ast), False
    rewritten = _FloatEqRewriter().visit(ast.Expression(body=expr_ast.body))
    ast.fix_missing_locations(rewritten)
    return ast.unparse(rewritten), True


class ExtractedQuantity(StrictModel):
    """Normalized quantitative token extracted from prose or evidence."""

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


class NumericMatcher:
    """Deterministic quantity and URL extractor with format & display-rounding equivalence."""

    def extract_urls(self, text: str) -> list[str]:
        """Extract all http/https URLs verbatim, stripping trailing punctuation."""
        urls: list[str] = []
        for match in _URL_RE.finditer(text):
            cleaned = match.group(0).rstrip(".,;:!?)]}\"'`")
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
        for pattern in _STRUCTURAL_ID_RES:
            for m in pattern.finditer(text):
                _blank(m.start(), m.end())
        return "".join(chars)

    def extract_quantities(self, text: str) -> list[ExtractedQuantity]:
        """Extract empirical quantities while excluding structural IDs, URLs, and small structural counts."""
        masked = self._mask_excluded_spans(text)
        occupied: list[tuple[int, int]] = []
        results: list[ExtractedQuantity] = []

        def _overlaps(start: int, end: int) -> bool:
            return any(not (end <= s or start >= e) for s, e in occupied)

        def _record(item: ExtractedQuantity) -> None:
            occupied.append((item.span_start, item.span_end))
            results.append(item)

        # 0. ISO dates (YYYY-MM-DD) and explicit ratios (a:b)
        for m in _ISO_DATE_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            val = float(f"{m.group('y')}{m.group('m')}{m.group('d')}")
            _record(
                ExtractedQuantity(
                    raw_text=raw,
                    value=val,
                    unit="date",
                    normalized_value=val,
                    normalized_unit="date",
                    scale_factor=1.0,
                    precision_decimals=0,
                    is_approximate=False,
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        for m in _RATIO_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            a_val = float(m.group("a"))
            b_val = float(m.group("b"))
            if b_val == 0.0:
                continue
            raw = text[m.start() : m.end()].strip()
            ratio_val = a_val / b_val
            _record(
                ExtractedQuantity(
                    raw_text=raw,
                    value=ratio_val,
                    unit="ratio",
                    normalized_value=ratio_val,
                    normalized_unit="ratio",
                    scale_factor=1.0,
                    precision_decimals=4,
                    is_approximate=False,
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        # 1. Currency quantities ($1.2 million, -$1,200,000, $40B, USD 40M)
        for m in _CURRENCY_NUM_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            num_str = m.group("num")
            sign = -1.0 if m.group("neg") else 1.0
            val = sign * float(num_str.replace(",", ""))
            scale_raw = (m.group("scale") or "").strip().lower()
            scale = _SCALE_MAP.get(scale_raw, 1.0)
            sym = m.group("sym")
            code = m.group("code")
            unit = _CURRENCY_SYMBOL_MAP.get(sym, "") if sym else (code.upper() if code else "")
            is_approx = bool(re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE))
            _record(
                ExtractedQuantity(
                    raw_text=raw,
                    value=val,
                    unit=unit,
                    normalized_value=val * scale,
                    normalized_unit=unit,
                    scale_factor=scale,
                    precision_decimals=_count_decimals(num_str),
                    is_approximate=is_approx,
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        # 2. Word-numbers with percent or scale ("fourteen percent", "two million")
        for m in _WORD_QUANTITY_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            parsed_val = _parse_word_number(m.group("words"), m.group("frac"))
            if parsed_val is None:
                continue
            tail = m.group("tail").strip().lower()
            is_approx = bool(re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE))
            if tail in {"percent", "%"}:
                unit = "%"
                scale = 1.0
            else:
                unit = ""
                scale = _SCALE_MAP.get(tail, 1.0)
            _record(
                ExtractedQuantity(
                    raw_text=raw,
                    value=parsed_val,
                    unit=unit,
                    normalized_value=parsed_val * scale,
                    normalized_unit=unit,
                    scale_factor=scale,
                    precision_decimals=len((m.group("frac") or "").split())
                    if m.group("frac")
                    else 0,
                    is_approximate=is_approx,
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        # 3. Numeric + percent / scale / unit (14%, -39%, 14.3%, 1.2M, 40 ms)
        for m in _NUM_UNIT_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            num_str = m.group("num")
            sign = -1.0 if m.group("neg") else 1.0
            val = sign * float(num_str.replace(",", ""))
            is_approx = bool(re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE))
            pct = m.group("pct")
            scale_word = (m.group("scale") or m.group("short_scale") or "").strip().lower()
            unit_raw = (m.group("unit_tight") or m.group("unit") or "").strip()

            if pct:
                norm_val, norm_unit = val, "%"
                scale = 1.0
                unit = "%"
            elif scale_word:
                scale = _SCALE_MAP.get(scale_word, 1.0)
                norm_val, norm_unit = val * scale, ""
                unit = ""
            else:
                unit = unit_raw
                norm_val, norm_unit = normalize_value_and_unit(val, unit_raw)
                scale = abs(norm_val / val) if val != 0.0 and norm_val != val else 1.0

            _record(
                ExtractedQuantity(
                    raw_text=raw,
                    value=val,
                    unit=unit,
                    normalized_value=norm_val,
                    normalized_unit=norm_unit,
                    scale_factor=scale,
                    precision_decimals=_count_decimals(num_str),
                    is_approximate=is_approx,
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        # 4. Standalone empirical numbers
        for m in _STANDALONE_NUM_RE.finditer(masked):
            if _overlaps(m.start(), m.end()):
                continue
            raw = text[m.start() : m.end()].strip()
            num_str = m.group("num")
            sign = -1.0 if m.group("neg") else 1.0
            val = sign * float(num_str.replace(",", ""))
            is_approx = bool(re.match(r"^(?:~|≈|approx|roughly|about|around)", raw, re.IGNORECASE))
            _record(
                ExtractedQuantity(
                    raw_text=raw,
                    value=val,
                    unit="",
                    normalized_value=val,
                    normalized_unit="",
                    scale_factor=1.0,
                    precision_decimals=_count_decimals(num_str),
                    is_approximate=is_approx,
                    span_start=m.start(),
                    span_end=m.end(),
                )
            )

        results.sort(key=lambda item: item.span_start)
        return results

    def values_match(
        self,
        extracted: ExtractedQuantity,
        target_value: float,
        target_unit: str = "",
        target_raw: str = "",
    ) -> bool:
        """Check whether an extracted prose quantity matches a registered figure within half-ULP rounding."""
        if extracted.normalized_unit == "date" and target_raw:
            if extracted.raw_text.strip() == target_raw.strip():
                return True

        norm_target_val, norm_target_unit = normalize_value_and_unit(target_value, target_unit)
        ext_val = extracted.normalized_value
        ext_unit = extracted.normalized_unit

        # Reject explicit unit incompatibilities (e.g., USD vs EUR, USD vs %, ms vs s)
        if ext_unit and norm_target_unit and not _units_compatible(ext_unit, norm_target_unit):
            return False

        # Compute tight half-ULP display-rounding tolerance.
        # Only apply half-ULP when precision_decimals >= 1, and cap scaled units (K/M/B/T)
        # at <= 0.5% relative so coarse numbers like "$1B" never match "$600M".
        base_eps = 1e-6 * max(1.0, abs(norm_target_val))
        if extracted.precision_decimals >= 1:
            raw_half_ulp = 0.5 * (10.0 ** (-extracted.precision_decimals)) * extracted.scale_factor
            if extracted.scale_factor > 1.0:
                rel_cap = 0.005 * abs(norm_target_val)
                half_ulp = min(raw_half_ulp, rel_cap) + base_eps
            else:
                half_ulp = raw_half_ulp + base_eps
        else:
            half_ulp = base_eps

        tol = max(half_ulp, 0.015 * abs(norm_target_val)) if extracted.is_approximate else half_ulp

        if abs(ext_val - norm_target_val) <= tol:
            return True

        # Unannotated sandbox/table prints (e.g., "MiB/min: 117.1875") record the raw numeric value
        # without an inline unit suffix on the number itself; match raw unscaled value for non-currency byte/rate units.
        if (
            not ext_unit
            and extracted.scale_factor == 1.0
            and target_unit.strip()
            and norm_target_unit not in _CURRENCY_CODES
            and (norm_target_unit == "bytes" or "/" in norm_target_unit)
        ):
            unscaled_eps = 1e-6 * max(1.0, abs(target_value))
            unscaled_half = (
                0.5 * (10.0 ** (-extracted.precision_decimals)) + unscaled_eps
                if extracted.precision_decimals >= 1
                else unscaled_eps
            )
            unscaled_tol = (
                max(unscaled_half, 0.015 * abs(target_value))
                if extracted.is_approximate
                else unscaled_half
            )
            if abs(ext_val - target_value) <= unscaled_tol:
                return True

        # Symmetric case: prose includes a scaled byte/rate unit (e.g., "1.66015625 MB/sec", "5.84 GiB/hour")
        # backed by an unannotated sandbox stdout print (e.g., "throughput_mb_sec: 1.66015625").
        if (
            not norm_target_unit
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

        # Handle percentage <-> decimal ratio equivalence (14% <-> 0.14)
        if ext_unit == "%" and norm_target_unit in {"", "ratio", "fraction"}:
            if abs(ext_val - (norm_target_val * 100.0)) <= tol:
                return True
        if norm_target_unit == "%" and ext_unit in {"", "ratio", "fraction"}:
            ratio_half_ulp = (
                0.5 * (10.0 ** (-extracted.precision_decimals)) * 100.0
                if extracted.precision_decimals >= 1
                else 0.0
            )
            ratio_tol = max(
                ratio_half_ulp + 1e-4,
                0.015 * abs(norm_target_val) if extracted.is_approximate else 0.0,
            )
            if abs((ext_val * 100.0) - norm_target_val) <= ratio_tol:
                return True

        return False


class _TransientSCADG:
    """Read-only lightweight SCADG wrapper used for transient sandbox verification checks."""

    def __init__(self, snapshot: GraphSnapshot) -> None:
        self._snapshot = snapshot

    async def commit_delta(
        self,
        delta: GraphDelta,
        expected_version: int | None = None,
    ) -> CommitResult:
        return CommitResult(accepted=True, new_version=self._snapshot.version)

    async def invalidate_dependents(self, node_ids: list[str], reason: str) -> list[str]:
        return []

    async def resolve_provenance_collision(self, node_a: str, node_b: str) -> str | None:
        return None

    async def lookup_entity_summary(
        self,
        target_agent: str,
        ref_ids: list[str] | None = None,
    ) -> str | None:
        return None

    def get_snapshot(self) -> GraphSnapshot:
        return self._snapshot


def scan_thought_hesitation(
    thinking: str | None,
    delta: GraphDelta,
    logprobs: list[dict[str, Any]] | None = None,
) -> list[HesitationFlag]:
    """Delegate hesitation scanning to the canonical `llm.parser.scan_thought_hesitation`."""
    return _scan_claims_hesitation(thinking, delta.claims, logprobs=logprobs)


def strip_unbacked_tokens(text: str, matcher: NumericMatcher | None = None) -> str:
    """Deterministically redact empirical figures and URLs from unverified prose."""
    active_matcher = matcher or NumericMatcher()
    cleaned = text
    for url in active_matcher.extract_urls(cleaned):
        cleaned = cleaned.replace(url, "[unverified-url-removed]")
    for qty in reversed(active_matcher.extract_quantities(cleaned)):
        cleaned = (
            cleaned[: qty.span_start] + "[unverified-figure-removed]" + cleaned[qty.span_end :]
        )
    return re.sub(r"[ \t]{2,}", " ", cleaned).strip()


_UNIT_IDENT_ALIASES: dict[str, frozenset[str]] = {
    "ms": frozenset({"ms", "msec", "millis", "milliseconds"}),
    "s": frozenset({"s", "sec", "secs", "second", "seconds"}),
    "sec": frozenset({"s", "sec", "secs", "second", "seconds"}),
    "secs": frozenset({"s", "sec", "secs", "second", "seconds"}),
    "second": frozenset({"s", "sec", "secs", "second", "seconds"}),
    "seconds": frozenset({"s", "sec", "secs", "second", "seconds"}),
    "min": frozenset({"min", "mins", "minute", "minutes"}),
    "mins": frozenset({"min", "mins", "minute", "minutes"}),
    "minute": frozenset({"min", "mins", "minute", "minutes"}),
    "minutes": frozenset({"min", "mins", "minute", "minutes"}),
    "hr": frozenset({"hr", "hrs", "hour", "hours"}),
    "hrs": frozenset({"hr", "hrs", "hour", "hours"}),
    "hour": frozenset({"hr", "hrs", "hour", "hours"}),
    "hours": frozenset({"hr", "hrs", "hour", "hours"}),
    "day": frozenset({"day", "days"}),
    "days": frozenset({"day", "days"}),
}


def _ident_encodes_raw_unit(ident: str, raw_unit: str) -> bool:
    """Return True when a constraint variable name explicitly declares the figure's raw unit."""
    unit_head = re.split(r"[/\s]+", raw_unit.strip().lower())[0]
    if not unit_head:
        return False
    tokens = set(ident.lower().split("_"))
    aliases = _UNIT_IDENT_ALIASES.get(unit_head, frozenset({unit_head}))
    return bool(tokens & aliases)


class DeterministicGate:
    """Stage 3A deterministic verification gate (0 LLM calls, 0% rubber-stamping)."""

    def __init__(
        self,
        sandbox: SandboxProtocol,
        matcher: NumericMatcher | None = None,
        *,
        workspace: WorkspaceToolsProtocol | None = None,
    ) -> None:
        self._sandbox = sandbox
        self._matcher = matcher or NumericMatcher()
        self._workspace = workspace

    @staticmethod
    def _make_ticket(
        *,
        target_node_id: str,
        defect_class: DefectClass,
        concrete_evidence: str,
        required_fix: str,
    ) -> RejectionTicket:
        return RejectionTicket(
            ticket_id=f"det_{uuid.uuid4().hex[:8]}",
            target_node_id=target_node_id,
            defect_class=defect_class,
            auditor_name="det_gate",
            concrete_evidence=concrete_evidence,
            required_fix=required_fix,
            severity="hard",
        )

    def _collect_allowed_urls(
        self,
        snapshot: GraphSnapshot,
        delta: GraphDelta | None = None,
    ) -> set[str]:
        allowed: set[str] = set()
        prompt_facts = list(snapshot.prompt_facts) + (list(delta.prompt_facts) if delta else [])
        evidence_nodes = list(snapshot.evidence) + (list(delta.evidence) if delta else [])

        for pf in prompt_facts:
            allowed.update(self._matcher.extract_urls(pf.quote))
            if pf.value:
                allowed.update(self._matcher.extract_urls(pf.value))

        for ev in evidence_nodes:
            if ev.source_type in {EvidenceSourceType.WEB_SEARCH, EvidenceSourceType.WEB_FETCH}:
                if ev.url:
                    allowed.add(ev.url.rstrip(".,;:!?)]}\"'"))
                allowed.update(self._matcher.extract_urls(ev.quote_or_stdout))
        return allowed

    def _collect_evidence_texts(
        self,
        snapshot: GraphSnapshot,
        delta: GraphDelta | None = None,
        source_types: frozenset[EvidenceSourceType] | None = None,
    ) -> list[str]:
        allowed_types = source_types or {
            EvidenceSourceType.PYTHON_SANDBOX,
            EvidenceSourceType.Z3_SOLVER,
            EvidenceSourceType.FILE,
            EvidenceSourceType.WEB_FETCH,
            EvidenceSourceType.WEB_SEARCH,
        }
        nodes = list(snapshot.evidence) + (list(delta.evidence) if delta is not None else [])
        return [
            e.quote_or_stdout
            for e in nodes
            if e.verified and e.quote_or_stdout and e.source_type in allowed_types
        ]

    def _collect_assumption_texts(
        self,
        snapshot: GraphSnapshot,
        delta: GraphDelta | None = None,
        superseded_ids: set[str] | frozenset[str] = frozenset(),
    ) -> list[str]:
        """Extract text from active AssumptionNodes and EXPLICIT_ASSUMPTION claims."""
        assumptions = [
            a
            for a in snapshot.assumptions
            if a.status not in _INACTIVE_STATUSES and a.id not in superseded_ids
        ]
        claims = [
            c
            for c in snapshot.claims
            if c.status not in _INACTIVE_STATUSES
            and c.id not in superseded_ids
            and c.epistemic_tier == EpistemicTier.EXPLICIT_ASSUMPTION
        ]
        if delta is not None:
            assumptions.extend(a for a in delta.assumptions if a.status not in _INACTIVE_STATUSES)
            claims.extend(
                c
                for c in delta.claims
                if c.status not in _INACTIVE_STATUSES
                and c.epistemic_tier == EpistemicTier.EXPLICIT_ASSUMPTION
            )
        texts: list[str] = []
        for a in assumptions:
            for field in (a.assumed_value_or_range, a.statement, a.sensitivity_threshold):
                if field:
                    texts.append(field)
        texts.extend(c.text for c in claims if c.text)
        return texts

    def _matches_extracted(self, qty: ExtractedQuantity, ref: ExtractedQuantity) -> bool:
        if self._matcher.values_match(qty, ref.normalized_value, ref.normalized_unit, ref.raw_text):
            return True
        if (
            bool(ref.unit)
            and ref.normalized_unit not in _CURRENCY_CODES
            and ref.value != ref.normalized_value
        ):
            return self._matcher.values_match(qty, ref.value, ref.unit, ref.raw_text)
        return False

    def _matches_small_literal_source(
        self,
        src_text: str,
        fig: FigureNode,
        norm_unit: str,
    ) -> bool:
        """Allow explicitly cited small integers (0..9) or 'zero'..'twelve' in a cited source."""
        if not math.isfinite(fig.value) or fig.value < 0 or fig.value > 12:
            return False
        n = int(fig.value)
        if fig.value != float(n):
            return False
        if n > 0 and norm_unit in _SMALL_WORD_DISALLOWED_UNITS:
            return False
        masked = self._matcher._mask_excluded_spans(src_text)
        if n <= 9 and re.search(
            rf"(?<![A-Za-z\d\.\-/$€£¥])(?<!\d,){n}(?!(?:[A-Za-z\d%]|,\d|/\d|-\d|\.\d))",
            masked,
        ):
            return True
        word = _SMALL_LITERAL_WORDS[n]
        return bool(re.search(rf"\b{word}\b", masked, re.IGNORECASE))

    def _match_quantity_against_figures(
        self,
        qty: ExtractedQuantity,
        active_figures: list[FigureNode],
        assumption_qtys: list[ExtractedQuantity],
        backing_qtys: list[ExtractedQuantity] | None = None,
        inactive_figures: list[FigureNode] | None = None,
        primary_backing_qtys: list[ExtractedQuantity] | None = None,
    ) -> bool:
        if is_universal_unit_constant(qty.value, qty.unit, qty.raw_text):
            return True

        for fig in active_figures:
            if self._matcher.values_match(qty, fig.value, fig.unit, fig.raw_text):
                return True

        for a_qty in assumption_qtys:
            if self._matches_extracted(qty, a_qty):
                return True

        # Primary PromptFact / FILE quantities remain valid even if a downstream task backed off
        # and turned its own FigureNodes STALE; only an actively DISPUTED figure overrides them.
        if primary_backing_qtys:
            disputed_conflict = any(
                fig.status == NodeStatus.DISPUTED
                and self._matcher.values_match(qty, fig.value, fig.unit, fig.raw_text)
                for fig in (inactive_figures or ())
            )
            if not disputed_conflict:
                for p_qty in primary_backing_qtys:
                    if self._matches_extracted(qty, p_qty):
                        return True

        # Allow verified tool evidence outputs (e.g., sandbox stdout, fetched documentation quotes)
        # unless contradicted by a DISPUTED or STALE figure.
        if backing_qtys:
            blocked_by_conflict = any(
                fig.status in {NodeStatus.DISPUTED, NodeStatus.STALE}
                and self._matcher.values_match(qty, fig.value, fig.unit, fig.raw_text)
                for fig in (inactive_figures or ())
            )
            if not blocked_by_conflict:
                for b_qty in backing_qtys:
                    if self._matches_extracted(qty, b_qty):
                        return True
        return False

    def _audit_figure_provenance_and_collisions(
        self,
        snapshot: GraphSnapshot,
        delta: GraphDelta,
        all_ids: set[str],
        superseded_ids: set[str],
    ) -> list[RejectionTicket]:
        tickets: list[RejectionTicket] = []
        updated_fig_ids = {f.id for f in delta.figures}
        figure_by_id: dict[str, FigureNode] = {
            f.id: f
            for f in list(snapshot.figures) + list(delta.figures)
            if f.status not in _INACTIVE_STATUSES
        }
        prompt_by_id = {p.id: p for p in list(snapshot.prompt_facts) + list(delta.prompt_facts)}
        ev_by_id = {e.id: e for e in list(snapshot.evidence) + list(delta.evidence)}

        # Index existing active snapshot figures (excluding figures superseded/updated by this delta)
        existing_index: dict[tuple[str, str, str], list[FigureNode]] = {}
        for f in snapshot.figures:
            if f.status in _INACTIVE_STATUSES or f.id in superseded_ids or f.id in updated_fig_ids:
                continue
            key = (f.entity.strip().lower(), f.metric.strip().lower(), f.time_scope.strip().lower())
            existing_index.setdefault(key, []).append(f)

        for fig in delta.figures:
            norm_val, norm_unit = normalize_value_and_unit(fig.value, fig.unit)

            # 1. Origin & source_ids validation
            if fig.id in fig.source_ids:
                tickets.append(
                    self._make_ticket(
                        target_node_id=fig.id,
                        defect_class=DefectClass.UNSOURCED_FIGURE,
                        concrete_evidence=f"Figure '{fig.id}' self-cites its own ID in source_ids={fig.source_ids}.",
                        required_fix="Cite independent upstream PROMPT_FACT, EVIDENCE, or FIGURE node IDs.",
                    )
                )
                continue
            if fig.origin == FigureOrigin.STANDARD_CONSTANT:
                if not is_universal_unit_constant(fig.value, fig.unit, fig.raw_text):
                    tickets.append(
                        self._make_ticket(
                            target_node_id=fig.id,
                            defect_class=DefectClass.UNSOURCED_FIGURE,
                            concrete_evidence=(
                                f"Figure '{fig.raw_text}' ({fig.value} {fig.unit}) claims STANDARD_CONSTANT "
                                "origin but is not a valid unit-qualified universal constant."
                            ),
                            required_fix="Cite verified source evidence or mark as EXPLICIT_ASSUMPTION.",
                        )
                    )
                    continue
            elif fig.origin == FigureOrigin.ASSUMPTION:
                missing_srcs = [sid for sid in fig.source_ids if sid not in all_ids]
                if missing_srcs:
                    tickets.append(
                        self._make_ticket(
                            target_node_id=fig.id,
                            defect_class=DefectClass.UNSOURCED_FIGURE,
                            concrete_evidence=f"Assumption figure '{fig.id}' references missing IDs: {missing_srcs}.",
                            required_fix="Link to an existing AssumptionNode ID.",
                        )
                    )
            else:
                if not fig.source_ids:
                    tickets.append(
                        self._make_ticket(
                            target_node_id=fig.id,
                            defect_class=DefectClass.UNSOURCED_FIGURE,
                            concrete_evidence=f"Figure '{fig.id}' ({fig.raw_text}) has origin={fig.origin} with empty source_ids.",
                            required_fix="Attach valid PROMPT_FACT, EVIDENCE, or FIGURE source_ids.",
                        )
                    )
                    continue
                missing_srcs = [sid for sid in fig.source_ids if sid not in all_ids]
                if missing_srcs:
                    tickets.append(
                        self._make_ticket(
                            target_node_id=fig.id,
                            defect_class=DefectClass.UNSOURCED_FIGURE,
                            concrete_evidence=f"Figure '{fig.id}' references unknown source_ids: {missing_srcs}.",
                            required_fix="Cite only registered SCADG node IDs.",
                        )
                    )
                    continue

            # 2. Check against referenced source figures/evidence for unit & denominator mismatches
            for sid in fig.source_ids:
                src_fig = figure_by_id.get(sid)
                if src_fig is not None and fig.origin != FigureOrigin.COMPUTED:
                    src_norm_val, src_norm_unit = normalize_value_and_unit(
                        src_fig.value, src_fig.unit
                    )
                    if fig.denominator.strip().lower() != src_fig.denominator.strip().lower():
                        tickets.append(
                            self._make_ticket(
                                target_node_id=fig.id,
                                defect_class=DefectClass.UNIT_MISMATCH,
                                concrete_evidence=(
                                    f"Denominator mismatch on '{fig.id}': '{fig.denominator}' "
                                    f"vs source '{sid}' denominator '{src_fig.denominator}'."
                                ),
                                required_fix="Align figure denominator with its source or compute an explicit conversion.",
                            )
                        )
                    elif not _units_compatible(norm_unit, src_norm_unit):
                        tickets.append(
                            self._make_ticket(
                                target_node_id=fig.id,
                                defect_class=DefectClass.UNIT_MISMATCH,
                                concrete_evidence=(
                                    f"Unit mismatch on '{fig.id}': '{fig.unit}' ({norm_unit}) "
                                    f"vs source '{sid}' unit '{src_fig.unit}' ({src_norm_unit})."
                                ),
                                required_fix="Use the exact unit of the cited source or run a Python unit conversion.",
                            )
                        )
                    elif not math.isclose(norm_val, src_norm_val, rel_tol=0.01, abs_tol=1e-4):
                        tickets.append(
                            self._make_ticket(
                                target_node_id=fig.id,
                                defect_class=DefectClass.UNIT_MISMATCH,
                                concrete_evidence=(
                                    f"Scale/value mismatch on '{fig.id}': normalized {norm_val} {norm_unit} "
                                    f"({fig.raw_text}) != source '{sid}' normalized {src_norm_val} {src_norm_unit} ({src_fig.raw_text})."
                                ),
                                required_fix="Correct the unit scale (e.g. M vs B) to match the cited source.",
                            )
                        )
                    continue

                src_text: str | None = None
                if sid in prompt_by_id:
                    src_text = prompt_by_id[sid].quote
                elif sid in ev_by_id:
                    src_text = ev_by_id[sid].quote_or_stdout

                if src_text is not None and fig.origin != FigureOrigin.COMPUTED:
                    src_qtys = self._matcher.extract_quantities(src_text)
                    matched_src = False
                    if src_qtys:
                        lower_src = src_text.lower()
                        fig_unit_low = fig.unit.strip().lower()
                        matched_src = any(
                            self._matcher.values_match(sq, fig.value, fig.unit, fig.raw_text)
                            or (
                                fig_unit_low == "pages/tx"
                                and sq.normalized_unit == "pages"
                                and math.isclose(sq.normalized_value, fig.value, rel_tol=1e-4)
                                and ("transaction" in lower_src or "tx" in lower_src)
                            )
                            for sq in src_qtys
                        )
                    if (
                        not matched_src
                        and not any(
                            math.isclose(sq.value, fig.value, abs_tol=1e-9) for sq in src_qtys
                        )
                        and self._matches_small_literal_source(src_text, fig, norm_unit)
                    ):
                        matched_src = True
                    if not src_qtys and not matched_src:
                        tickets.append(
                            self._make_ticket(
                                target_node_id=fig.id,
                                defect_class=DefectClass.UNSOURCED_FIGURE,
                                concrete_evidence=(
                                    f"Figure '{fig.id}' ({fig.raw_text}) cites source '{sid}' "
                                    "which contains no extractable numeric quantities."
                                ),
                                required_fix="Cite a source containing the figure or declare an EXPLICIT_ASSUMPTION.",
                            )
                        )
                    elif not matched_src:
                        tickets.append(
                            self._make_ticket(
                                target_node_id=fig.id,
                                defect_class=DefectClass.UNIT_MISMATCH,
                                concrete_evidence=(
                                    f"Figure '{fig.id}' ({fig.raw_text}, normalized {norm_val} {norm_unit}) "
                                    f"does not match quantities in cited source '{sid}': "
                                    f"{[sq.raw_text for sq in src_qtys]}."
                                ),
                                required_fix="Match the exact numeric magnitude and unit in the cited source.",
                            )
                        )

            # 3. Check (entity, metric, time_scope) collisions against existing snapshot figures
            key = (
                fig.entity.strip().lower(),
                fig.metric.strip().lower(),
                fig.time_scope.strip().lower(),
            )
            for other in existing_index.get(key, []):
                if other.id == fig.id:
                    continue
                other_val, other_unit = normalize_value_and_unit(other.value, other.unit)
                if fig.denominator.strip().lower() != other.denominator.strip().lower():
                    tickets.append(
                        self._make_ticket(
                            target_node_id=fig.id,
                            defect_class=DefectClass.UNIT_MISMATCH,
                            concrete_evidence=(
                                f"Denominator mismatch for {key}: '{fig.id}' ({fig.denominator}) "
                                f"conflicts with '{other.id}' ({other.denominator})."
                            ),
                            required_fix="Reconcile denominators or distinguish metrics explicitly.",
                        )
                    )
                elif not _units_compatible(norm_unit, other_unit):
                    tickets.append(
                        self._make_ticket(
                            target_node_id=fig.id,
                            defect_class=DefectClass.UNIT_MISMATCH,
                            concrete_evidence=(
                                f"Unit collision for {key}: '{fig.id}' ({norm_unit}) "
                                f"conflicts with '{other.id}' ({other_unit})."
                            ),
                            required_fix="Standardize units across figures for the same metric.",
                        )
                    )
                elif not math.isclose(norm_val, other_val, rel_tol=0.01, abs_tol=1e-4):
                    tickets.append(
                        self._make_ticket(
                            target_node_id=fig.id,
                            defect_class=DefectClass.CONTRADICTION,
                            concrete_evidence=(
                                f"Value collision on {key}: '{fig.id}'={norm_val} {norm_unit} "
                                f"contradicts '{other.id}'={other_val} {other_unit}."
                            ),
                            required_fix="Resolve contradiction via provenance priority or FLAG_CONFLICT.",
                        )
                    )
            existing_index.setdefault(key, []).append(fig)

        return tickets

    async def _run_batched_replay_and_constraints(
        self,
        snapshot: GraphSnapshot,
        delta: GraphDelta,
        active_figures: list[FigureNode],
    ) -> list[RejectionTicket]:
        tickets: list[RejectionTicket] = []
        replay_checks: dict[str, str] = {}
        constraint_checks: dict[str, str] = {}
        check_meta: dict[str, tuple[str, str, DefectClass]] = {}

        ev_by_id = {e.id: e for e in list(snapshot.evidence) + list(delta.evidence)}

        # 1. COMPUTED figure replay checks (must cite at least one verified sandbox/Z3 evidence node)
        for fig in delta.figures:
            if fig.origin != FigureOrigin.COMPUTED:
                continue
            has_sandbox_source = False
            for sid in fig.source_ids:
                ev = ev_by_id.get(sid)
                if ev and ev.source_type in {
                    EvidenceSourceType.PYTHON_SANDBOX,
                    EvidenceSourceType.Z3_SOLVER,
                }:
                    has_sandbox_source = True
                    if ev.code:
                        cid = f"replay_{fig.id}"
                        replay_checks[cid] = ev.code
                        check_meta[cid] = (
                            fig.id,
                            f"Replay of COMPUTED figure '{fig.id}' via {sid}",
                            DefectClass.UNSOURCED_FIGURE,
                        )
                    else:
                        out_qtys = self._matcher.extract_quantities(ev.quote_or_stdout or "")
                        if (
                            not ev.verified
                            or not out_qtys
                            or not any(
                                self._matcher.values_match(oq, fig.value, fig.unit, fig.raw_text)
                                for oq in out_qtys
                            )
                        ):
                            tickets.append(
                                self._make_ticket(
                                    target_node_id=fig.id,
                                    defect_class=DefectClass.UNSOURCED_FIGURE,
                                    concrete_evidence=(
                                        f"COMPUTED figure '{fig.id}' ({fig.raw_text}) does not match "
                                        f"logged sandbox stdout in '{sid}': {(ev.quote_or_stdout or '<empty>')[:200]}"
                                    ),
                                    required_fix="Print the computed numeric value in sandbox stdout and match the FIGURE value to it.",
                                )
                            )
                    break
            if not has_sandbox_source:
                tickets.append(
                    self._make_ticket(
                        target_node_id=fig.id,
                        defect_class=DefectClass.UNSOURCED_FIGURE,
                        concrete_evidence=(
                            f"COMPUTED figure '{fig.id}' ({fig.raw_text}) cites no PYTHON_SANDBOX "
                            f"or Z3_SOLVER evidence in source_ids={fig.source_ids}."
                        ),
                        required_fix=(
                            "Execute the calculation in PythonSandbox and cite the resulting "
                            "PYTHON_SANDBOX/Z3_SOLVER EvidenceNode ID."
                        ),
                    )
                )

        # 2. Active CONSTRAINT evaluation checks (avoid ambiguous bare-metric overwrites across entities)
        bindings: dict[str, float] = {}
        metric_counts: dict[str, int] = {}
        for fig in active_figures:
            m_ident = _sanitize_ident(fig.metric)
            metric_counts[m_ident] = metric_counts.get(m_ident, 0) + 1
        for fig in active_figures:
            norm_val, _ = normalize_value_and_unit(fig.value, fig.unit)
            m_ident = _sanitize_ident(fig.metric)
            em_ident = _sanitize_ident(f"{fig.entity}_{fig.metric}")
            if metric_counts[m_ident] == 1:
                bindings[m_ident] = (
                    fig.value if _ident_encodes_raw_unit(m_ident, fig.unit) else norm_val
                )
            bindings[em_ident] = (
                fig.value if _ident_encodes_raw_unit(em_ident, fig.unit) else norm_val
            )

        constraints = [
            c
            for c in list(snapshot.constraints) + list(delta.constraints)
            if c.status not in _INACTIVE_STATUSES
        ]
        seen_constraints: set[str] = set()
        for con in constraints:
            if con.id in seen_constraints:
                continue
            seen_constraints.add(con.id)
            try:
                expr_ast = ast.parse(con.expression_py, mode="eval")
            except SyntaxError as exc:
                tickets.append(
                    self._make_ticket(
                        target_node_id=con.id,
                        defect_class=DefectClass.CONSTRAINT_VIOLATION,
                        concrete_evidence=f"Constraint '{con.id}' has invalid Python expression: {exc}",
                        required_fix="Provide a valid Python boolean expression for ConstraintNode.expression_py.",
                    )
                )
                continue

            ignored_names = {
                "abs",
                "min",
                "max",
                "round",
                "sum",
                "int",
                "float",
                "bool",
                "len",
                "pow",
                "all",
                "any",
                "sorted",
                "range",
                "True",
                "False",
                "math",
                "sympy",
            }
            referenced_names = {
                node.id
                for node in ast.walk(expr_ast)
                if isinstance(node, ast.Name) and node.id not in ignored_names
            }
            required_keys = set(con.bound_keys) | referenced_names
            if not required_keys.issubset(bindings.keys()):
                continue

            bound_subset = {k: bindings[k] for k in sorted(required_keys)}
            compiled_expr, uses_eq = _rewrite_constraint_float_eq(expr_ast)
            preamble: list[str] = []
            if uses_eq or "math" in con.expression_py:
                preamble.append("import math")
            if uses_eq:
                preamble.append(
                    "_coc_eq = lambda a, b: (a == b) or ("
                    "isinstance(a, (int, float)) and isinstance(b, (int, float)) "
                    "and not isinstance(a, bool) and not isinstance(b, bool) "
                    "and math.isclose(float(a), float(b), rel_tol=1e-9, abs_tol=1e-9))"
                )
            assign_lines = preamble + [f"{k} = {repr(v)}" for k, v in bound_subset.items()]
            fail_msg = f"Constraint {con.id} ({con.expression_py}) failed with {bound_subset}"
            snippet = (
                "\n".join(assign_lines)
                + f"\n_result = bool({compiled_expr})\n"
                + "if not _result:\n"
                + f"    raise AssertionError({repr(fail_msg)})\n"
                + "print('CONSTRAINT_PASS')\n"
            )
            cid = f"constraint_{con.id}"
            constraint_checks[cid] = snippet
            check_meta[cid] = (con.id, con.expression_py, DefectClass.CONSTRAINT_VIOLATION)

        if not replay_checks and not constraint_checks:
            return tickets

        ro_ws = getattr(self._workspace, "jail_root", None) if self._workspace is not None else None
        transient_scadg = _TransientSCADG(snapshot)
        batch_results: dict[str, SandboxResult] = {}
        # Isolate untrusted specialist replay scripts from trusted Lead constraint checks.
        if replay_checks:
            batch_results.update(
                await self._sandbox.execute_batch(
                    replay_checks,
                    transient_scadg,
                    "det_gate",
                    ro_workspace=ro_ws,
                )
            )
        if constraint_checks:
            batch_results.update(
                await self._sandbox.execute_batch(
                    constraint_checks,
                    transient_scadg,
                    "det_gate",
                    ro_workspace=ro_ws,
                )
            )

        fig_by_id = {f.id: f for f in delta.figures}
        for cid, res in batch_results.items():
            target_id, desc, defect_cls = check_meta[cid]
            if cid.startswith("replay_"):
                fig = fig_by_id[target_id]
                if not res.ok:
                    tickets.append(
                        self._make_ticket(
                            target_node_id=target_id,
                            defect_class=DefectClass.UNSOURCED_FIGURE,
                            concrete_evidence=f"{desc} failed during sandbox replay: {res.error or res.stderr}",
                            required_fix="Re-run valid Python code and update the COMPUTED figure to match stdout.",
                        )
                    )
                else:
                    replayed_qtys = self._matcher.extract_quantities(res.stdout)
                    if not replayed_qtys or not any(
                        self._matcher.values_match(rq, fig.value, fig.unit, fig.raw_text)
                        for rq in replayed_qtys
                    ):
                        tickets.append(
                            self._make_ticket(
                                target_node_id=target_id,
                                defect_class=DefectClass.UNSOURCED_FIGURE,
                                concrete_evidence=(
                                    f"COMPUTED figure '{fig.id}' ({fig.raw_text}) does not match "
                                    f"replayed sandbox stdout: {(res.stdout.strip() or '<empty>')[:200]}"
                                ),
                                required_fix="Print the computed numeric value in sandbox stdout and update the FIGURE to match.",
                            )
                        )
            elif not res.ok:
                tickets.append(
                    self._make_ticket(
                        target_node_id=target_id,
                        defect_class=defect_cls,
                        concrete_evidence=f"Constraint failed ({desc}): {res.error or res.stderr.strip()}",
                        required_fix="Revise figures or decisions so the active constraint evaluates to True.",
                    )
                )

        return tickets

    async def audit_submission(
        self,
        snapshot: GraphSnapshot,
        delta: GraphDelta,
        draft_text: str,
        agent_id: str,
        thinking: str | None = None,
        logprobs: list[dict[str, Any]] | None = None,
    ) -> list[RejectionTicket]:
        """Run all Stage 3A deterministic checks against a specialist submission."""
        tickets: list[RejectionTicket] = []
        all_ids = snapshot.all_node_ids()
        for coll in (
            delta.prompt_facts,
            delta.evidence,
            delta.figures,
            delta.assumptions,
            delta.claims,
            delta.decisions,
            delta.constraints,
        ):
            all_ids.update(item.id for item in coll)

        superseded_ids = {e.target_id for e in delta.edges if e.edge_type == EdgeType.SUPERSEDES}
        updated_fig_ids = {f.id for f in delta.figures}
        active_figures = [
            f
            for f in snapshot.figures
            if f.status not in _INACTIVE_STATUSES
            and f.id not in superseded_ids
            and f.id not in updated_fig_ids
        ] + [f for f in delta.figures if f.status not in _INACTIVE_STATUSES]
        assumption_texts = self._collect_assumption_texts(snapshot, delta, superseded_ids)
        inactive_figures = [
            f
            for f in snapshot.figures
            if f.status in _INACTIVE_STATUSES
            and f.id not in superseded_ids
            and f.id not in updated_fig_ids
        ] + [f for f in delta.figures if f.status in _INACTIVE_STATUSES]
        prompt_texts = [
            p.quote for p in list(snapshot.prompt_facts) + list(delta.prompt_facts) if p.quote
        ]
        evidence_texts = self._collect_evidence_texts(snapshot, delta)
        assumption_qtys = [
            q for text in assumption_texts for q in self._matcher.extract_quantities(text)
        ]
        backing_qtys = [
            q
            for text in (*prompt_texts, *evidence_texts)
            for q in self._matcher.extract_quantities(text)
        ]

        # 1. Forged URL check across draft prose and delta claims/decisions
        allowed_urls = self._collect_allowed_urls(snapshot, delta)
        texts_to_check_urls: list[tuple[str, str]] = [(delta.task_id, draft_text)]
        texts_to_check_urls.extend((c.id, c.text) for c in delta.claims)
        texts_to_check_urls.extend((d.id, d.action) for d in delta.decisions)
        for target_id, text_blob in texts_to_check_urls:
            for url in self._matcher.extract_urls(text_blob):
                if url not in allowed_urls:
                    tickets.append(
                        self._make_ticket(
                            target_node_id=target_id,
                            defect_class=DefectClass.CITATION_FORGERY,
                            concrete_evidence=(
                                f"Unverified URL '{url}' not found verbatim in PROMPT_FACT "
                                "or tool-logged WEB_SEARCH/WEB_FETCH evidence."
                            ),
                            required_fix="Remove the unverified URL or retrieve it via enabled web tools.",
                        )
                    )

        # 2. Figure provenance, unit/denominator mismatch, and collision checks
        tickets.extend(
            self._audit_figure_provenance_and_collisions(snapshot, delta, all_ids, superseded_ids)
        )

        # 3. Draft prose quantity verification (deduplicated per unique normalized quantity)
        seen_draft_unsourced: set[tuple[float, str]] = set()
        for qty in self._matcher.extract_quantities(draft_text):
            if not self._match_quantity_against_figures(
                qty, active_figures, assumption_qtys, backing_qtys, inactive_figures
            ):
                dedup_key = (round(qty.normalized_value, 6), qty.normalized_unit)
                if dedup_key in seen_draft_unsourced:
                    continue
                seen_draft_unsourced.add(dedup_key)
                tickets.append(
                    self._make_ticket(
                        target_node_id=delta.task_id,
                        defect_class=DefectClass.UNSOURCED_FIGURE,
                        concrete_evidence=(
                            f"Unsourced empirical figure '{qty.raw_text}' in draft prose has no "
                            "matching PROMPT, FILE, COMPUTED, WEB, STANDARD_CONSTANT, or ASSUMPTION FIGURE."
                        ),
                        required_fix=(
                            "Register a grounded FIGURE node backed by evidence/computation, "
                            "declare an explicit ASSUMPTION, or remove the unbacked number."
                        ),
                    )
                )

        # 4. Claim & decision empirical quantity gate + claim lineage verification
        updated_active_ids = {
            n.id
            for coll in (delta.figures, delta.assumptions, delta.claims, delta.decisions)
            for n in coll
            if n.status not in _INACTIVE_STATUSES
        }
        rejected_ids = (
            {
                n.id
                for coll in (
                    snapshot.figures,
                    snapshot.assumptions,
                    snapshot.claims,
                    snapshot.decisions,
                )
                for n in coll
                if n.status in _INACTIVE_STATUSES
            }
            - updated_active_ids
        ) | superseded_ids
        for claim in delta.claims:
            if claim.epistemic_tier not in {
                EpistemicTier.EXPLICIT_ASSUMPTION,
                EpistemicTier.KNOWLEDGE_GAP,
            }:
                for qty in self._matcher.extract_quantities(claim.text):
                    if not self._match_quantity_against_figures(
                        qty, active_figures, assumption_qtys, backing_qtys, inactive_figures
                    ):
                        tickets.append(
                            self._make_ticket(
                                target_node_id=claim.id,
                                defect_class=DefectClass.UNSOURCED_FIGURE,
                                concrete_evidence=(
                                    f"{claim.epistemic_tier.value} claim '{claim.id}' contains "
                                    f"unsourced empirical figure '{qty.raw_text}'."
                                ),
                                required_fix=(
                                    "Register a verified FIGURE node, downgrade to "
                                    "EXPLICIT_ASSUMPTION, or remove the unbacked figure."
                                ),
                            )
                        )
            if claim.id in claim.supported_by:
                tickets.append(
                    self._make_ticket(
                        target_node_id=claim.id,
                        defect_class=DefectClass.UNSUPPORTED_CLAIM,
                        concrete_evidence=(
                            f"Claim '{claim.id}' self-cites its own ID in "
                            f"supported_by={claim.supported_by}."
                        ),
                        required_fix="Link claim.supported_by only to upstream SCADG node IDs.",
                    )
                )
            elif claim.epistemic_tier in {
                EpistemicTier.PROMPT_FACT,
                EpistemicTier.SOURCE_VERIFIED,
                EpistemicTier.COMPUTED,
                EpistemicTier.DERIVED,
            }:
                bad_links = [
                    sid for sid in claim.supported_by if sid not in all_ids or sid in rejected_ids
                ]
                if not claim.supported_by or bad_links:
                    tickets.append(
                        self._make_ticket(
                            target_node_id=claim.id,
                            defect_class=DefectClass.UNSUPPORTED_CLAIM,
                            concrete_evidence=(
                                f"Claim '{claim.id}' ({claim.epistemic_tier}) has missing or "
                                f"invalid supported_by links: {claim.supported_by} (bad={bad_links})."
                            ),
                            required_fix="Link claim.supported_by to valid active SCADG node IDs.",
                        )
                    )

        for dec in delta.decisions:
            for qty in self._matcher.extract_quantities(dec.action):
                if not self._match_quantity_against_figures(
                    qty, active_figures, assumption_qtys, backing_qtys, inactive_figures
                ):
                    tickets.append(
                        self._make_ticket(
                            target_node_id=dec.id,
                            defect_class=DefectClass.UNSOURCED_FIGURE,
                            concrete_evidence=(
                                f"Decision '{dec.id}' contains unsourced empirical figure "
                                f"'{qty.raw_text}'."
                            ),
                            required_fix=(
                                "Back the figure with a verified FIGURE or EXPLICIT_ASSUMPTION "
                                "before committing the decision."
                            ),
                        )
                    )

        # 5. Single-subprocess batched COMPUTED replay & active CONSTRAINT check
        tickets.extend(
            await self._run_batched_replay_and_constraints(snapshot, delta, active_figures)
        )

        # 6. <think> and logprobs hesitation scanner
        for flag in scan_thought_hesitation(thinking, delta, logprobs=logprobs):
            tickets.append(
                self._make_ticket(
                    target_node_id=flag.node_id,
                    defect_class=DefectClass.HESITATION_FLAG,
                    concrete_evidence=(
                        f"Thought hesitation '{flag.matched_phrase}' contradicts confident claim "
                        f"'{flag.node_id}': {flag.evidence_snippet}"
                    ),
                    required_fix=(
                        "Downgrade claim to EXPLICIT_ASSUMPTION (with sensitivity threshold) or "
                        "KNOWLEDGE_GAP, or verify via sandbox/evidence."
                    ),
                )
            )

        return tickets

    async def audit_synthesis_prose(
        self,
        snapshot: GraphSnapshot,
        final_text: str,
    ) -> list[RejectionTicket]:
        """Post-Synthesis Deterministic Delta Gate checking final prose against Approved SCADG."""
        tickets: list[RejectionTicket] = []
        allowed_urls = self._collect_allowed_urls(snapshot)
        active_figures = [f for f in snapshot.figures if f.status not in _INACTIVE_STATUSES]
        assumption_texts = self._collect_assumption_texts(snapshot)
        inactive_figures = [f for f in snapshot.figures if f.status in _INACTIVE_STATUSES]
        prompt_texts = [p.quote for p in snapshot.prompt_facts if p.quote]
        primary_evidence_texts = self._collect_evidence_texts(
            snapshot, source_types=_PRIMARY_EVIDENCE_TYPES
        )
        evidence_texts = self._collect_evidence_texts(snapshot)

        assumption_qtys = [
            q for text in assumption_texts for q in self._matcher.extract_quantities(text)
        ]
        primary_backing_qtys = [
            q
            for text in (*prompt_texts, *primary_evidence_texts)
            for q in self._matcher.extract_quantities(text)
        ]
        backing_qtys = [
            q
            for text in (*prompt_texts, *evidence_texts)
            for q in self._matcher.extract_quantities(text)
        ]

        for url in self._matcher.extract_urls(final_text):
            if url not in allowed_urls:
                tickets.append(
                    self._make_ticket(
                        target_node_id="synthesis",
                        defect_class=DefectClass.CITATION_FORGERY,
                        concrete_evidence=(
                            f"Synthesis introduced unverified URL '{url}' not in PROMPT_FACT or "
                            "logged web evidence."
                        ),
                        required_fix="Strip the unverified URL from final synthesis prose.",
                    )
                )

        for qty in self._matcher.extract_quantities(final_text):
            if not self._match_quantity_against_figures(
                qty,
                active_figures,
                assumption_qtys,
                backing_qtys,
                inactive_figures,
                primary_backing_qtys=primary_backing_qtys,
            ):
                tickets.append(
                    self._make_ticket(
                        target_node_id="synthesis",
                        defect_class=DefectClass.UNSOURCED_FIGURE,
                        concrete_evidence=(
                            f"Synthesis introduced unbacked figure '{qty.raw_text}' absent from "
                            "the Approved SCADG."
                        ),
                        required_fix="Remove or replace the hallucinated figure with approved SCADG figures.",
                    )
                )

        return tickets


__all__ = [
    "DeterministicGate",
    "ExtractedQuantity",
    "NumericMatcher",
    "normalize_value_and_unit",
    "scan_thought_hesitation",
    "strip_unbacked_tokens",
]
