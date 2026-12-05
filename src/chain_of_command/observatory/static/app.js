/* Chain of Command Observatory — Interactive Verification Client (Zero-Build ESM) */

const ACTIVE_STATES = new Set([
  "PENDING",
  "PLANNING",
  "RUNNING",
  "AUDITING",
  "SYNTHESIZING",
]);

const LIVE_SSE_EVENTS = [
  "run_queued",
  "run_started",
  "plan_created",
  "task_started",
  "task_completed",
  "node_committed",
  "peer_message",
  "audit_rejected",
  "rework_triggered",
  "patch_staged",
  "patches_applied",
  "baseline_tool_call",
  "run_completed",
  "run_failed",
  "run_cancelled",
];

const TERMINAL_SSE_EVENTS = new Set([
  "run_completed",
  "run_failed",
  "run_cancelled",
]);

const state = {
  capabilities: { can_launch: false, can_cancel: false, defaults: {} },
  runs: [],
  gateCodeByRun: new Map(),
  runSearch: "",
  runFilter: "all",
  activeRunId: null,
  activeView: "verdict",
  detail: null,
  nodeIndex: new Map(),
  adjUpstream: new Map(),
  adjDownstream: new Map(),
  inspectedNodeId: null,
  tracedNodeId: null,
  scadgSearch: "",
  scadgKind: "all",
  scadgStatus: "all",
  compareData: null,
  compareRevealed: false,
  compareVote: null,
  sse: null,
  sseTimer: null,
  theme: "light",
  leftRailCollapsed: false,
  rightRailCollapsed: false,
  promptToggledByRun: new Map(),
  highlightedPatchId: null,
};

const $ = (id) => document.getElementById(id);

/* ---------- Safe Escaping & Utilities ---------- */
function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isRunActive(runState) {
  return ACTIVE_STATES.has(String(runState || "").toUpperCase());
}

function formatLatency(sec) {
  const n = Number(sec || 0);
  if (!Number.isFinite(n) || n <= 0) return "--";
  if (n < 60) return `${n.toFixed(1)}s`;
  const totalSec = Math.round(n);
  const m = Math.floor(totalSec / 60);
  const rem = String(totalSec % 60).padStart(2, "0");
  return `${m}m ${rem}s`;
}

function formatNumber(n) {
  const num = Number(n ?? 0);
  return Number.isFinite(num) ? num.toLocaleString("en-US") : "0";
}

function formatShortTime(isoStr) {
  if (!isoStr) return "--:--:--";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr).slice(11, 19) || "--:--:--";
  return d.toTimeString().slice(0, 8);
}

function showToast(message) {
  const region = $("toast-region");
  if (!region) return;
  const el = document.createElement("div");
  el.className = "toast-item";
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

function pulseFlap(el) {
  if (!el) return;
  el.classList.remove("flap-tick");
  void el.offsetWidth;
  el.classList.add("flap-tick");
}

function assignGateCodes(runs) {
  const map = new Map();
  let tIdx = 1;
  let bIdx = 1;
  let fIdx = 1;
  for (const run of runs) {
    const rid = String(run.run_id || "");
    const rtype = String(run.run_type || "team").toLowerCase();
    if (rid.toLowerCase().startsWith("fault")) {
      map.set(rid, `F${String(fIdx++).padStart(2, "0")}`);
    } else if (rtype === "baseline") {
      map.set(rid, `B${String(bIdx++).padStart(2, "0")}`);
    } else {
      map.set(rid, `T${String(tIdx++).padStart(2, "0")}`);
    }
  }
  state.gateCodeByRun = map;
}

function statusTone(runState) {
  const s = String(runState || "").toUpperCase();
  if (s === "COMPLETED" || s === "VERIFIED") return "verified";
  if (s === "FAILED" || s === "REJECTED" || s === "DISPUTED") return "fault";
  if (ACTIVE_STATES.has(s)) return "live";
  if (s === "CANCELLED" || s === "REWORK" || s === "BACKED_OFF" || s === "STALE") return "warn";
  return "muted";
}

function badgeClassForStatus(statusVal) {
  const tone = statusTone(statusVal);
  if (tone === "verified") return "badge badge-verified";
  if (tone === "fault") return "badge badge-fault";
  if (tone === "live") return "badge badge-live";
  if (tone === "warn") return "badge badge-warn";
  return "badge";
}

function syncUrlState() {
  const url = new URL(window.location.href);
  if (state.activeRunId) url.searchParams.set("run", state.activeRunId);
  else url.searchParams.delete("run");
  if (state.activeView && state.activeView !== "verdict") {
    url.searchParams.set("tab", state.activeView);
  } else {
    url.searchParams.delete("tab");
  }
  if (state.inspectedNodeId) url.searchParams.set("node", state.inspectedNodeId);
  else url.searchParams.delete("node");
  window.history.replaceState({}, "", url.toString());
}

/* ---------- Safe Zero-Dependency Markdown Renderer ---------- */
function linkCitations(escapedHtml, nodeIndex) {
  if (!nodeIndex || nodeIndex.size === 0) return escapedHtml;
  return escapedHtml.replace(
    /(?<![A-Za-z0-9_])(\[)?@([PEFACDK](?:_[A-Za-z0-9_]+|[0-9][A-Za-z0-9_\-]*))(\])?/g,
    (match, _l, id) => {
      if (!nodeIndex.has(id)) return match;
      const safeId = escapeHtml(id);
      return `<button type="button" class="cite-chip" data-cite-id="${safeId}" title="Inspect @${safeId}">@${safeId}</button>`;
    },
  );
}

function formatMathExpr(escapedTex) {
  let s = String(escapedTex || "").trim();
  for (let pass = 0; pass < 3; pass += 1) {
    s = s.replace(/\\(?:text|mathrm|mathbf|mathit)\{([^{}]*)\}/g, "$1");
  }
  s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, "($1) / ($2)");
  s = s
    .replace(/\\times/g, "×")
    .replace(/\\cdot/g, "·")
    .replace(/\\ge/g, "≥")
    .replace(/\\le/g, "≤")
    .replace(/\\approx/g, "≈")
    .replace(/\\neq/g, "≠");
  s = s.replace(/_\{([^{}]*)\}/g, "<sub>$1</sub>").replace(/\^\{([^{}]*)\}/g, "<sup>$1</sup>");
  return s.replace(/[{}]/g, "");
}

function renderInlineMd(escapedLine, nodeIndex) {
  const tokens = [];
  const stash = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `%%INLINETOK_${idx}%%`;
  };
  let text = escapedLine.replace(/`([^`]+)`/g, (_m, inner) => stash(`<code>${inner}</code>`));
  text = text.replace(/\$\$([^$\n]+?)\$\$/g, (_m, expr) =>
    stash(`<span class="math-inline">${formatMathExpr(expr)}</span>`),
  );
  text = text.replace(/\$(?!\d[\d,.\s]*\$)([^$\n]*?[\\_^{}=][^$\n]*?)\$/g, (_m, expr) =>
    stash(`<span class="math-inline">${formatMathExpr(expr)}</span>`),
  );
  text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) =>
    stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`),
  );
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
  text = linkCitations(text, nodeIndex);
  text = text.replace(/%%INLINETOK_(\d+)%%/g, (_m, idx) => tokens[Number(idx)] || "");
  return text;
}

function renderMarkdown(rawText, nodeIndex = null) {
  const src = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!src) return "";

  const codeBlocks = [];
  const withPlaceholders = src.replace(/```([A-Za-z0-9_+\-]*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
    return `\n%%CODEBLOCK_${idx}%%\n`;
  });

  const lines = withPlaceholders.split("\n");
  const out = [];
  let inUl = false;
  let inOl = false;
  let i = 0;

  const closeLists = () => {
    if (inUl) {
      out.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      out.push("</ol>");
      inOl = false;
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      closeLists();
      i += 1;
      continue;
    }

    const cbMatch = /^%%CODEBLOCK_(\d+)%%$/.exec(trimmed);
    if (cbMatch) {
      closeLists();
      out.push(codeBlocks[Number(cbMatch[1])] || "");
      i += 1;
      continue;
    }

    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      closeLists();
      out.push('<hr class="md-hr"/>');
      i += 1;
      continue;
    }

    const dispMathMatch = /^\$\$(.+?)\$\$$/.exec(trimmed);
    if (dispMathMatch) {
      closeLists();
      out.push(`<div class="math-display">${formatMathExpr(escapeHtml(dispMathMatch[1]))}</div>`);
      i += 1;
      continue;
    }

    // Markdown table detection
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:\-]+\|[\s:\-|]*$/.test(lines[i + 1].trim())
    ) {
      closeLists();
      const splitCells = (row) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => renderInlineMd(escapeHtml(c.trim()), nodeIndex));
      const headers = splitCells(line);
      const bodyRows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|")) {
        bodyRows.push(splitCells(lines[i]));
        i += 1;
      }
      const thHtml = headers.map((h) => `<th>${h}</th>`).join("");
      const trHtml = bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table>`);
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      closeLists();
      const level = headingMatch[1].length;
      const body = renderInlineMd(escapeHtml(headingMatch[2]), nodeIndex);
      out.push(`<h${level}>${body}</h${level}>`);
      i += 1;
      continue;
    }

    if (trimmed.startsWith("> ")) {
      closeLists();
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith("> ")) {
        quoteLines.push(renderInlineMd(escapeHtml(lines[i].trim().slice(2)), nodeIndex));
        i += 1;
      }
      out.push(`<blockquote>${quoteLines.join("<br/>")}</blockquote>`);
      continue;
    }

    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        out.push("<ul>");
        inUl = true;
      }
      out.push(`<li>${renderInlineMd(escapeHtml(ulMatch[1]), nodeIndex)}</li>`);
      i += 1;
      continue;
    }

    const olMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        out.push("<ol>");
        inOl = true;
      }
      out.push(`<li>${renderInlineMd(escapeHtml(olMatch[1]), nodeIndex)}</li>`);
      i += 1;
      continue;
    }

    closeLists();
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s+|[-*+]\s+|\d+[.)]\s+|>\s+|(?:---|\*\*\*|___)\s*$|\$\$.+\$\$|%%CODEBLOCK_\d+%%)/.test(lines[i].trim())
    ) {
      if (
        lines[i].trim().includes("|") &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:\-]+\|[\s:\-|]*$/.test(lines[i + 1].trim())
      ) {
        break;
      }
      paraLines.push(renderInlineMd(escapeHtml(lines[i].trim()), nodeIndex));
      i += 1;
    }
    out.push(`<p>${paraLines.join(" ")}</p>`);
  }

  closeLists();
  return out.join("\n");
}

/* ---------- Graph Indexing & Proof-Course Adjacency ---------- */
function buildNodeIndex(detail) {
  const index = new Map();
  const up = new Map();
  const down = new Map();
  const snap = detail?.snapshot || {};

  const link = (childId, parentId) => {
    if (!childId || !parentId || childId === parentId) return;
    if (!up.has(childId)) up.set(childId, new Set());
    if (!down.has(parentId)) down.set(parentId, new Set());
    up.get(childId).add(parentId);
    down.get(parentId).add(childId);
  };

  const addGroup = (items, kind, tierDefault) => {
    for (const item of items || []) {
      const id = String(item.id || item.task_id || item.patch_id || "");
      if (!id) continue;
      index.set(id, {
        id,
        kind,
        tier: item.epistemic_tier || tierDefault,
        status: item.status || (item.verified === false ? "DISPUTED" : "VERIFIED"),
        raw: item,
      });
    }
  };

  addGroup(snap.prompt_facts, "prompt_fact", "PROMPT_FACT");
  addGroup(snap.evidence, "evidence", "SOURCE_VERIFIED");
  addGroup(snap.figures, "figure", "COMPUTED");
  addGroup(snap.claims, "claim", "DERIVED");
  addGroup(snap.assumptions, "assumption", "EXPLICIT_ASSUMPTION");
  addGroup(snap.decisions, "decision", "DERIVED");
  addGroup(snap.constraints, "constraint", "SOURCE_VERIFIED");

  for (const t of snap.tasks || []) {
    if (t.task_id) {
      index.set(t.task_id, {
        id: t.task_id,
        kind: "task",
        tier: "TASK",
        status: t.status || "PENDING",
        raw: t,
      });
    }
  }

  for (const fig of snap.figures || []) {
    for (const sid of fig.source_ids || []) link(fig.id, sid);
  }
  for (const claim of snap.claims || []) {
    for (const sid of claim.supported_by || []) link(claim.id, sid);
  }
  for (const dec of snap.decisions || []) {
    for (const sid of dec.supported_by || []) link(dec.id, sid);
    for (const aid of dec.depends_on_assumptions || []) link(dec.id, aid);
  }
  for (const cons of snap.constraints || []) {
    for (const sid of cons.source_ids || []) link(cons.id, sid);
  }
  for (const edge of snap.edges || []) {
    const etype = String(edge.edge_type || "").toUpperCase();
    if (etype === "SUPPORTS") {
      link(edge.target_id, edge.source_id);
    } else {
      link(edge.source_id, edge.target_id);
    }
  }

  state.nodeIndex = index;
  state.adjUpstream = up;
  state.adjDownstream = down;
}

function computeTraceSets(rootId) {
  const upstream = new Set();
  const downstream = new Set();
  if (!rootId) return { upstream, downstream };

  const walk = (start, map, outSet) => {
    const queue = [start];
    const seen = new Set([start]);
    while (queue.length > 0) {
      const cur = queue.shift();
      const neighbors = map.get(cur);
      if (!neighbors) continue;
      for (const nxt of neighbors) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          outSet.add(nxt);
          queue.push(nxt);
        }
      }
    }
  };

  walk(rootId, state.adjUpstream, upstream);
  walk(rootId, state.adjDownstream, downstream);
  return { upstream, downstream };
}

/* ---------- Theme Persistence ---------- */
function applyTheme(themeName) {
  state.theme = themeName === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", state.theme);
  try {
    window.localStorage.setItem("coc_observatory_theme", state.theme);
  } catch {
    // ignore storage failures in private browsing
  }
  const btn = $("btn-theme-toggle");
  const icon = $("theme-icon");
  if (btn && icon) {
    const useEl = icon.querySelector("use");
    if (state.theme === "dark") {
      btn.setAttribute("aria-label", "Switch to Daylight Concourse");
      if (useEl) useEl.setAttribute("href", "#ic-sun");
    } else {
      btn.setAttribute("aria-label", "Switch to Night Split-Flap board");
      if (useEl) useEl.setAttribute("href", "#ic-moon");
    }
  }
  if (state.detail && state.activeView === "dag") {
    renderDagView();
  }
}

/* ---------- Mobile Slide-Over Drawers ---------- */
function closeAllDrawers() {
  $("concourse-rail")?.classList.remove("open");
  $("proof-rail")?.classList.remove("open");
  $("drawer-backdrop")?.setAttribute("hidden", "");
  $("btn-concourse-toggle")?.setAttribute("aria-expanded", "false");
  $("btn-inspector-toggle")?.setAttribute("aria-expanded", "false");
}

function openDrawer(railId, btnId) {
  closeAllDrawers();
  $(railId)?.classList.add("open");
  $("drawer-backdrop")?.removeAttribute("hidden");
  $(btnId)?.setAttribute("aria-expanded", "true");
}

/* ---------- API Layer ---------- */
async function apiJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || `HTTP ${res.status}` };
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function fetchCapabilities() {
  try {
    state.capabilities = await apiJson("/api/capabilities");
    applyLauncherDefaults();
  } catch {
    state.capabilities = { can_launch: false, can_cancel: false, defaults: {} };
  }
}

function applyLauncherDefaults() {
  const d = state.capabilities.defaults || {};
  if ($("launch-provider") && d.provider) $("launch-provider").value = d.provider;
  if ($("launch-model") && d.model) $("launch-model").value = d.model;
  if ($("launch-profile") && d.profile) $("launch-profile").value = d.profile;
  if ($("launch-workspace") && d.workspace_root) $("launch-workspace").value = d.workspace_root;
  if ($("launch-web-search")) $("launch-web-search").checked = Boolean(d.enable_web_search);

  const note = $("launch-unavailable-note");
  const submit = $("btn-launch-submit");
  if (!state.capabilities.can_launch) {
    if (note) {
      note.textContent =
        "Read-only Observatory instance: start via `coc ui` or `coc serve --ui-port` to launch runs directly from the browser.";
      note.removeAttribute("hidden");
    }
    if (submit) submit.disabled = true;
  } else {
    note?.setAttribute("hidden", "");
    if (submit) submit.disabled = false;
  }
}

async function fetchRuns({ autoSelect = false } = {}) {
  const data = await apiJson("/api/runs");
  state.runs = Array.isArray(data.runs) ? data.runs : [];
  assignGateCodes(state.runs);
  renderRunConcourse();
  populateCompareSelects();

  if (autoSelect && state.runs.length > 0) {
    const params = new URLSearchParams(window.location.search);
    const requestedRun = params.get("run");
    const requestedTab = params.get("tab");
    const requestedNode = params.get("node");
    const targetRun =
      requestedRun && state.runs.some((r) => r.run_id === requestedRun)
        ? requestedRun
        : state.runs[0].run_id;
    await selectRun(targetRun, { preserveNode: requestedNode });
    if (
      requestedTab &&
      ["verdict", "dag", "scadg", "comms", "rework", "compare"].includes(requestedTab)
    ) {
      switchView(requestedTab);
    }
  } else if (state.runs.length === 0) {
    renderEmptyState();
  }
}

async function selectRun(runId, { preserveNode = null } = {}) {
  if (!runId) return;
  const switched = state.activeRunId !== runId;
  state.activeRunId = runId;
  if (switched) {
    state.tracedNodeId = null;
    state.inspectedNodeId = preserveNode || null;
  }
  closeAllDrawers();
  renderRunConcourse();
  await loadRunDetail(runId, { animateFlap: switched });
  attachSseIfActive();
  syncUrlState();
}

async function loadRunDetail(runId, { animateFlap = false } = {}) {
  try {
    const detail = await apiJson(`/api/runs/${encodeURIComponent(runId)}`);
    if (state.activeRunId !== runId) return;
    state.detail = detail;
    buildNodeIndex(detail);

    // Ensure inspector never shows stale node from another run
    if (state.inspectedNodeId && !state.nodeIndex.has(state.inspectedNodeId)) {
      state.inspectedNodeId = null;
    }
    if (!state.inspectedNodeId) {
      state.inspectedNodeId = pickLeadProofId(detail);
    }

    renderHeaderAndStages({ animateFlap });
    renderVerdictView();
    renderDagView();
    renderScadgView();
    renderCommsView();
    renderReworkView();
    renderInspector();
  } catch (err) {
    showToast(`Failed to load run: ${err.message}`);
  }
}

function pickLeadProofId(detail) {
  const snap = detail?.snapshot || {};
  const isVerified = (x) => String(x?.status || "").toUpperCase() === "VERIFIED";
  const verifiedComputed = (snap.figures || []).find(
    (f) => isVerified(f) && String(f.origin || "").toUpperCase() === "COMPUTED",
  );
  if (verifiedComputed?.id) return verifiedComputed.id;
  const isRichEvidence = (e) => {
    const out = String(e?.quote_or_stdout || "").trim();
    return Boolean(e?.code || e?.url || (out && out.toLowerCase() !== "sat" && out.length > 10));
  };
  const richVerifiedEv = (snap.evidence || []).find((e) => e.verified !== false && isRichEvidence(e));
  if (richVerifiedEv?.id) return richVerifiedEv.id;
  const verifiedEv = (snap.evidence || []).find((e) => e.verified !== false);
  if (verifiedEv?.id) return verifiedEv.id;
  const verifiedFig = (snap.figures || []).find(isVerified);
  if (verifiedFig?.id) return verifiedFig.id;
  const verifiedClaim = (snap.claims || []).find(isVerified);
  if (verifiedClaim?.id) return verifiedClaim.id;
  if (snap.figures?.[0]?.id) return snap.figures[0].id;
  if (snap.evidence?.[0]?.id) return snap.evidence[0].id;
  if (snap.claims?.[0]?.id) return snap.claims[0].id;
  if (snap.tasks?.[0]?.task_id) return snap.tasks[0].task_id;
  if (snap.prompt_facts?.[0]?.id) return snap.prompt_facts[0].id;
  return null;
}

/* ---------- Live SSE Lifecycle (Only for Active Runs) ---------- */
function closeSse() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  if (state.sseTimer) {
    clearTimeout(state.sseTimer);
    state.sseTimer = null;
  }
}

function updateSseBadge(mode, label) {
  const el = $("sse-indicator");
  const txt = $("sse-text");
  if (!el || !txt) return;
  el.classList.remove("is-live", "is-offline");
  if (mode === "live") el.classList.add("is-live");
  if (mode === "offline") el.classList.add("is-offline");
  txt.textContent = label;
}

function attachSseIfActive() {
  closeSse();
  const status = state.detail?.status;
  const runId = state.activeRunId;
  if (!runId || !status) return;

  const snapVer = state.detail?.snapshot?.version ?? 0;
  if (!isRunActive(status.state)) {
    updateSseBadge("synced", `V${snapVer} · ${status.state}`);
    return;
  }

  updateSseBadge("live", `LIVE · ${status.phase || status.state}`);
  const es = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream`);
  state.sse = es;

  const scheduleRefresh = (isTerminal = false) => {
    if (state.sseTimer) clearTimeout(state.sseTimer);
    state.sseTimer = setTimeout(async () => {
      if (state.activeRunId !== runId) return;
      await loadRunDetail(runId, { animateFlap: false });
      await fetchRuns({ autoSelect: false });
      if (isTerminal) {
        closeSse();
        const latestVer = state.detail?.snapshot?.version ?? 0;
        const latestState = state.detail?.status?.state || "COMPLETED";
        updateSseBadge("synced", `V${latestVer} · ${latestState}`);
      }
    }, 180);
  };

  for (const evType of LIVE_SSE_EVENTS) {
    es.addEventListener(evType, () => {
      const terminal = TERMINAL_SSE_EVENTS.has(evType);
      updateSseBadge("live", `LIVE · ${evType.toUpperCase()}`);
      scheduleRefresh(terminal);
    });
  }

  es.onerror = () => {
    if (!isRunActive(state.detail?.status?.state)) {
      closeSse();
      return;
    }
    updateSseBadge("offline", "RECONNECTING SSE…");
  };
}

/* ---------- Header, Route Strip & Concourse Rendering ---------- */
function renderEmptyState() {
  state.activeRunId = null;
  state.detail = null;
  state.inspectedNodeId = null;
  state.tracedNodeId = null;
  state.nodeIndex = new Map();
  $("header-gate-code").textContent = "--";
  $("header-run-title").textContent = "Chain of Command Observatory";
  $("header-run-meta").textContent = "No runs recorded yet. Click Launch Run to start a verification.";
  const pill = $("header-verdict-pill");
  const pillText = $("header-verdict-text");
  if (pill && pillText) {
    pill.classList.remove("is-verified", "is-fault", "is-live", "is-warn");
    pillText.textContent = "IDLE";
  }
  $("btn-cancel-run")?.setAttribute("hidden", "");
  $("backup-indicator")?.setAttribute("hidden", "");
  $("run-alert-banner")?.setAttribute("hidden", "");
  $("verdict-deliverables")?.setAttribute("hidden", "");
  $("verdict-figures-bar")?.setAttribute("hidden", "");
  $("verdict-audit-summary").textContent = "";
  $("verdict-prompt-body").textContent = "No active run selected.";
  $("verdict-markdown").innerHTML =
    '<div class="empty-bay"><p class="empty-lead">Launch a Multi-Agent Team, Single-Agent Baseline, or Head-to-Head A/B Race using the <strong>Launch Run</strong> button in the top wayfinding band.</p></div>';
  $("count-dag").textContent = "(0)";
  $("count-scadg").textContent = "(0)";
  $("count-comms").textContent = "(0)";
  $("count-rework").textContent = "(0)";
  $("stage-plan-val").textContent = "0 Tasks";
  $("stage-plan-sub").textContent = "DAG schedule";
  $("stage-evidence-val").textContent = "0 Proofs";
  $("stage-evidence-sub").textContent = "Sandbox & files";
  $("stage-audit-val").textContent = "0 Tickets";
  $("stage-audit-sub").textContent = "Rework & patches";
  $("stage-verdict-val").textContent = "--";
  $("stage-verdict-sub").textContent = "Prose grounding";
  renderInspector();
  updateSseBadge("synced", "NO RUNS");
}

function renderRunConcourse() {
  const list = $("run-list");
  const totalEl = $("runs-total-count");
  if (!list) return;

  const q = state.runSearch.trim().toLowerCase();
  const filtered = state.runs.filter((r) => {
    const rtype = String(r.run_type || "team").toLowerCase();
    if (state.runFilter !== "all" && rtype !== state.runFilter) return false;
    if (!q) return true;
    const hay = `${r.run_id} ${r.prompt_preview || ""} ${r.model || ""} ${r.state || ""}`.toLowerCase();
    return hay.includes(q);
  });

  if (totalEl) totalEl.textContent = `(${filtered.length}/${state.runs.length})`;

  if (filtered.length === 0) {
    list.innerHTML = `<li class="empty-bay" style="margin:12px;">No matching runs found.</li>`;
    return;
  }

  list.innerHTML = filtered
    .map((r) => {
      const rid = String(r.run_id);
      const gate = state.gateCodeByRun.get(rid) || "--";
      const isSelected = rid === state.activeRunId;
      const tone = statusTone(r.state);
      const title = r.prompt_preview || `${String(r.run_type || "team").toUpperCase()} Run`;
      const lat = formatLatency(r.latency_sec);
      const calls = `${r.llm_calls ?? 0} calls`;
      return `
        <li>
          <button type="button" class="run-row-btn${isSelected ? " active" : ""}" data-run-id="${escapeHtml(rid)}" aria-current="${isSelected ? "true" : "false"}">
            <span class="run-gate-tile">${escapeHtml(gate)}</span>
            <span class="run-row-body">
              <span class="run-row-title">${escapeHtml(title)}</span>
              <span class="run-row-state">
                <span class="run-type-pill">${String(r.run_type || "").toLowerCase() === "baseline" ? "BASE" : "TEAM"}</span>
                <span class="state-${tone}">${escapeHtml(r.state || "UNKNOWN")}</span>
                <span class="state-muted">${escapeHtml(lat)}</span>
                <span class="state-muted">${escapeHtml(calls)}</span>
              </span>
              <span class="run-row-id">${escapeHtml(rid)} · ${escapeHtml(r.model || "")}</span>
            </span>
          </button>
        </li>`;
    })
    .join("");
}

function syncCompareHeader() {
  const gateEl = $("header-gate-code");
  const titleEl = $("header-run-title");
  const metaEl = $("header-run-meta");
  const pill = $("header-verdict-pill");
  const pillText = $("header-verdict-text");
  const data = state.compareData;

  if (gateEl) gateEl.textContent = "A/B";
  const shared = (data?.prompts?.team || data?.prompts?.baseline || "").replace(/\s+/g, " ").trim();
  if (titleEl) {
    const label = shared || "Blind A/B Verification Gate";
    titleEl.textContent = label;
    titleEl.title = label;
  }
  if (metaEl) {
    metaEl.textContent = data
      ? state.compareRevealed
        ? `Revealed pair · seed #${data.seed} · ${data.team_run_id} vs ${data.baseline_run_id}`
        : `Randomized blind comparison · seed #${data.seed} · identities withheld until reveal`
      : "Select a matched Team and Baseline pair to grade blind";
  }
  if (pill && pillText) {
    pill.classList.remove("is-verified", "is-fault", "is-live", "is-warn");
    pill.classList.add(state.compareRevealed ? "is-verified" : "is-live");
    pillText.textContent = state.compareRevealed ? "IDENTITIES REVEALED" : "BLIND MODE";
  }
  $("btn-cancel-run")?.setAttribute("hidden", "");
  $("backup-indicator")?.setAttribute("hidden", "");
  updateSseBadge(
    "synced",
    data
      ? state.compareRevealed
        ? `REVEALED · #${data.seed}`
        : `BLIND · #${data.seed}`
      : "BLIND GATE",
  );
}

function renderHeaderAndStages({ animateFlap = false } = {}) {
  if (state.activeView === "compare") {
    syncCompareHeader();
    return;
  }
  const detail = state.detail;
  if (!detail) return;
  const status = detail.status || {};
  const snap = detail.snapshot || {};
  const audit = detail.prose_audit || null;
  const rid = detail.run_id;
  const gate = state.gateCodeByRun.get(rid) || "--";

  const gateEl = $("header-gate-code");
  gateEl.textContent = gate;
  if (animateFlap) pulseFlap(gateEl);

  const fullTitle = (detail.prompt ? detail.prompt.replace(/\s+/g, " ").trim() : "") || rid;
  const titleEl = $("header-run-title");
  titleEl.textContent = fullTitle;
  titleEl.title = fullTitle;

  const patchesApplied = (snap.patches || []).filter((p) => p.applied).length;
  const metaBits = [
    rid,
    String(status.run_type || "team").toUpperCase(),
    status.model || "unknown-model",
    status.profile || "standard",
    formatLatency(detail.latency_sec),
    `${status.llm_calls ?? 0} calls`,
  ];
  if (patchesApplied > 0) metaBits.push(`${patchesApplied} patch${patchesApplied > 1 ? "es" : ""} applied`);
  $("header-run-meta").textContent = metaBits.join(" · ");

  // Overhead verdict signal tag
  const pill = $("header-verdict-pill");
  const pillText = $("header-verdict-text");
  pill.classList.remove("is-verified", "is-fault", "is-live", "is-warn");
  const runState = String(status.state || "UNKNOWN").toUpperCase();
  if (isRunActive(runState)) {
    pill.classList.add("is-live");
    pillText.textContent = `${runState} · ${Math.round((status.progress || 0) * 100)}%`;
  } else if (runState === "FAILED") {
    pill.classList.add("is-fault");
    pillText.textContent = "FAILED";
  } else if (runState === "CANCELLED") {
    pill.classList.add("is-warn");
    pillText.textContent = "CANCELLED";
  } else if (audit && (audit.unbacked_figures_count > 0 || audit.unverified_urls_count > 0)) {
    pill.classList.add("is-warn");
    pillText.textContent = `${audit.unbacked_figures_count} UNBACKED`;
  } else {
    pill.classList.add("is-verified");
    pillText.textContent = audit ? "VERIFIED · 0 UNBACKED" : "COMPLETED";
  }

  // Cancel button visibility
  const cancelBtn = $("btn-cancel-run");
  if (cancelBtn) {
    if (isRunActive(runState) && state.capabilities.can_cancel) {
      cancelBtn.removeAttribute("hidden");
    } else {
      cancelBtn.setAttribute("hidden", "");
    }
  }

  // Rollback backup indicator
  const backups = detail.backups || [];
  const backupInd = $("backup-indicator");
  if (backups.length > 0 && backupInd) {
    $("backup-text").textContent = `${backups.length} BACKUP${backups.length > 1 ? "S" : ""}`;
    backupInd.removeAttribute("hidden");
  } else {
    backupInd?.setAttribute("hidden", "");
  }

  // Tab counts
  const totalScadg =
    (snap.prompt_facts?.length || 0) +
    (snap.evidence?.length || 0) +
    (snap.figures?.length || 0) +
    (snap.claims?.length || 0) +
    (snap.assumptions?.length || 0) +
    (snap.decisions?.length || 0) +
    (snap.constraints?.length || 0);
  const totalRework = (snap.rejections?.length || 0) + (snap.patches?.length || 0);

  $("count-dag").textContent = `(${snap.tasks?.length || 0})`;
  $("count-scadg").textContent = `(${totalScadg})`;
  $("count-comms").textContent = `(${detail.messages?.length || 0})`;
  $("count-rework").textContent = `(${totalRework})`;

  // 4-Step Pipeline Route Strip
  const setStage = (valId, subId, valText, subText, toneClass = "") => {
    const v = $(valId);
    const s = $(subId);
    if (v) {
      v.textContent = valText;
      v.className = `route-step-val ${toneClass}`.trim();
      if (animateFlap) pulseFlap(v);
    }
    if (s) s.textContent = subText;
  };

  const tasks = snap.tasks || [];
  const verifiedTasks = tasks.filter((t) => t.status === "VERIFIED").length;
  setStage(
    "stage-plan-val",
    "stage-plan-sub",
    `${tasks.length} Task${tasks.length === 1 ? "" : "s"}`,
    tasks.length > 0 ? `${verifiedTasks}/${tasks.length} verified` : String(status.run_type || "baseline") === "baseline" ? "Single-agent ReAct" : "No DAG tasks",
  );

  const evCount = snap.evidence?.length || 0;
  const figCount = snap.figures?.length || 0;
  setStage(
    "stage-evidence-val",
    "stage-evidence-sub",
    `${evCount + figCount} Anchor${evCount + figCount === 1 ? "" : "s"}`,
    `${evCount} tool output${evCount === 1 ? "" : "s"} · ${figCount} figure${figCount === 1 ? "" : "s"}`,
  );

  const rejCount = snap.rejections?.length || 0;
  const patchCount = snap.patches?.length || 0;
  setStage(
    "stage-audit-val",
    "stage-audit-sub",
    `${rejCount} Caught`,
    `${patchCount} workspace patch${patchCount === 1 ? "" : "es"}`,
    rejCount > 0 ? "state-warn" : "",
  );

  if (isRunActive(runState)) {
    setStage(
      "stage-verdict-val",
      "stage-verdict-sub",
      `${Math.round((status.progress || 0) * 100)}% Live`,
      status.phase || runState,
      "state-live",
    );
  } else if (runState === "FAILED") {
    setStage("stage-verdict-val", "stage-verdict-sub", "Blocked", "See error alert below", "state-fault");
  } else if (audit) {
    const clean = audit.unbacked_figures_count === 0 && audit.unverified_urls_count === 0;
    const figN = audit.extracted_figures_count;
    setStage(
      "stage-verdict-val",
      "stage-verdict-sub",
      clean ? "0 Unbacked" : `${audit.unbacked_figures_count} Unbacked`,
      `${figN} figure${figN === 1 ? "" : "s"} audited`,
      clean ? "state-verified" : "state-fault",
    );
  } else {
    setStage("stage-verdict-val", "stage-verdict-sub", runState, "No final prose emitted", "state-muted");
  }

  // Error or Cancelled Alert Banner
  const alertEl = $("run-alert-banner");
  if (runState === "FAILED" || runState === "CANCELLED") {
    alertEl.className = `alert-band ${runState === "FAILED" ? "alert-error" : "alert-warn"}`;
    alertEl.innerHTML = `
      <div>
        <strong>${escapeHtml(runState)}:</strong> ${escapeHtml(status.error || "Run did not finish cleanly.")}
      </div>
      <button type="button" class="btn-inline-action" id="btn-alert-relaunch">Re-launch Prompt</button>
    `;
    alertEl.removeAttribute("hidden");
    $("btn-alert-relaunch")?.addEventListener("click", () => openLaunchDialog(detail.prompt || ""));
  } else {
    alertEl.setAttribute("hidden", "");
    alertEl.innerHTML = "";
  }
}

/* ---------- VIEW 1: Verdict Bay ---------- */
function renderVerdictView() {
  const detail = state.detail;
  if (!detail) return;
  const status = detail.status || {};
  const snap = detail.snapshot || {};
  const audit = detail.prose_audit;

  $("verdict-prompt-body").textContent = detail.prompt || "(No prompt recorded for this run)";
  const promptBodyEl = $("verdict-prompt-body");
  const promptBtnEl = $("btn-prompt-toggle");
  const promptHintEl = $("prompt-toggle-hint");
  if (promptBodyEl && promptBtnEl) {
    const manualExpanded = state.promptToggledByRun.get(detail.run_id);
    const shouldExpand =
      manualExpanded !== undefined
        ? manualExpanded
        : isRunActive(status.state) || !detail.final_answer || status.state === "FAILED";
    if (shouldExpand) {
      promptBodyEl.removeAttribute("hidden");
      promptBtnEl.setAttribute("aria-expanded", "true");
      if (promptHintEl) promptHintEl.textContent = "Hide";
    } else {
      promptBodyEl.setAttribute("hidden", "");
      promptBtnEl.setAttribute("aria-expanded", "false");
      if (promptHintEl) promptHintEl.textContent = "Show";
    }
  }

  // Live split-flap board when running
  const liveBoard = $("verdict-live-board");
  if (isRunActive(status.state)) {
    const pct = Math.max(4, Math.min(100, Math.round((status.progress || 0) * 100)));
    const tail = (detail.events || []).slice(-6).reverse();
    liveBoard.innerHTML = `
      <div class="flap-header">
        <span>LIVE EXECUTION · ${escapeHtml(status.state)} (${escapeHtml(status.phase || "running")})</span>
        <span>${pct}% · ${formatNumber(status.llm_calls)} CALLS · ${formatNumber(status.input_tokens + status.output_tokens)} TOKENS</span>
      </div>
      <div class="flap-progress-track"><div class="flap-progress-fill" style="width:${pct}%"></div></div>
      <div class="flap-events-tail">
        ${tail
          .map(
            (e) =>
              `<div class="flap-slat-row">[${escapeHtml(formatShortTime(e.created_at))}] <strong>${escapeHtml(e.type)}</strong> — ${escapeHtml(summarizeEvent(e))}</div>`,
          )
          .join("")}
      </div>
    `;
    liveBoard.removeAttribute("hidden");
  } else {
    liveBoard.setAttribute("hidden", "");
    liveBoard.innerHTML = "";
  }

  // Audit metadata line
  const summaryEl = $("verdict-audit-summary");
  if (audit) {
    const fN = audit.extracted_figures_count;
    const aN = audit.assumption_markers;
    const gN = audit.gap_markers;
    summaryEl.textContent = `${fN} figure${fN === 1 ? "" : "s"} · ${audit.unbacked_figures_count} unbacked · ${aN} assumption${aN === 1 ? "" : "s"} · ${gN} gap${gN === 1 ? "" : "s"}`;
  } else {
    summaryEl.textContent = `${formatNumber(status.input_tokens)} in / ${formatNumber(status.output_tokens)} out tokens`;
  }

  // Workspace deliverables strip when file patches were staged/applied
  const delivEl = $("verdict-deliverables");
  const patches = snap.patches || [];
  const diffs = detail.patch_diffs || {};
  if (delivEl) {
    if (patches.length > 0) {
      delivEl.innerHTML = `
        <h3 class="sub-heading">Workspace Deliverables (${patches.length})</h3>
        <div class="anchor-chip-row">
          ${patches
            .map((p) => {
              const d = diffs[p.patch_id] || {};
              const stats = d.additions || d.deletions ? `+${d.additions ?? 0}/-${d.deletions ?? 0}` : "new";
              return `
                <button type="button" class="deliverable-chip" data-jump-patch="${escapeHtml(p.patch_id)}" title="Inspect unified diff for ${escapeHtml(p.relative_path)}">
                  <code>${escapeHtml(p.relative_path)}</code>
                  <span class="mono-meta">${escapeHtml(stats)}</span>
                  <span class="${p.applied ? "badge badge-verified" : "badge badge-warn"}">${p.applied ? "APPLIED" : "STAGED"}</span>
                </button>`;
            })
            .join("")}
        </div>`;
      delivEl.removeAttribute("hidden");
    } else {
      delivEl.setAttribute("hidden", "");
      delivEl.innerHTML = "";
    }
  }

  // Rendered Markdown answer with clickable @citation chips
  const mdEl = $("verdict-markdown");
  if (detail.final_answer) {
    mdEl.innerHTML = renderMarkdown(detail.final_answer, state.nodeIndex);
  } else if (isRunActive(status.state)) {
    mdEl.innerHTML =
      '<p class="state-muted">Verification pipeline is in progress. Final synthesized output will appear here automatically when auditors clear the graph.</p>';
  } else {
    mdEl.innerHTML =
      '<div class="empty-bay"><p class="empty-lead">No final synthesized answer was recorded for this run. Inspect the DAG Corridors or Runtime Event Telemetry to trace where execution halted.</p></div>';
  }

  // Bottom Grounded Quantities & Evidence quick-anchor bar
  const bar = $("verdict-figures-bar");
  const chipList = $("verdict-figures-list");
  const anchors = [
    ...(snap.figures || []).map((f) => ({
      id: f.id,
      label: `${f.raw_text || f.value} ${f.metric || ""}`.trim(),
      tag: f.origin || "FIGURE",
    })),
    ...(snap.evidence || []).map((e) => ({
      id: e.id,
      label: e.locator || e.source_type,
      tag: e.source_type,
    })),
  ];

  if (anchors.length > 0) {
    chipList.innerHTML = anchors
      .map(
        (a) => `
          <button type="button" class="anchor-btn" data-inspect-id="${escapeHtml(a.id)}">
            <code>@${escapeHtml(a.id)}</code>
            <span>${escapeHtml(a.label.slice(0, 46))}</span>
            <span class="badge">${escapeHtml(a.tag)}</span>
          </button>`,
      )
      .join("");
    bar.removeAttribute("hidden");
  } else {
    bar.setAttribute("hidden", "");
    chipList.innerHTML = "";
  }
}

function wrapSvgLines(text, maxChars = 28, maxLines = 2) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines = [];
  let cur = "";
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (candidate.length <= maxChars) {
      cur = candidate;
    } else if (lines.length + 1 < maxLines) {
      if (cur) lines.push(cur);
      cur = word.length > maxChars ? word.slice(0, maxChars - 1) + "…" : word;
    } else {
      const spaceLeft = maxChars - cur.length - (cur ? 2 : 1);
      if (spaceLeft > 2) {
        cur = `${cur ? cur + " " : ""}${word.slice(0, spaceLeft)}…`;
      } else {
        cur = cur.replace(/[.,;:\s]+$/, "") + "…";
      }
      break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

/* ---------- VIEW 2: DAG Corridors ---------- */
function renderDagView() {
  const detail = state.detail;
  const tasks = detail?.snapshot?.tasks || [];
  const svg = $("dag-svg");
  const wrap = $("dag-canvas-wrap");
  const empty = $("dag-empty");

  if (tasks.length === 0) {
    wrap?.setAttribute("hidden", "");
    empty.innerHTML =
      '<p class="empty-lead">No decomposed DAG tasks recorded for this run (single-agent baseline runs execute in a direct ReAct loop without multi-agent decomposition).</p>';
    empty.removeAttribute("hidden");
    return;
  }

  wrap?.removeAttribute("hidden");
  empty.setAttribute("hidden", "");

  // Topological wave assignment
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const waveOf = new Map();
  const getWave = (tid, seen = new Set()) => {
    if (waveOf.has(tid)) return waveOf.get(tid);
    if (seen.has(tid)) return 0;
    seen.add(tid);
    const t = byId.get(tid);
    if (!t || !t.depends_on || t.depends_on.length === 0) {
      waveOf.set(tid, 0);
      return 0;
    }
    let maxParent = 0;
    for (const dep of t.depends_on) {
      if (byId.has(dep)) maxParent = Math.max(maxParent, getWave(dep, seen) + 1);
    }
    waveOf.set(tid, maxParent);
    return maxParent;
  };
  tasks.forEach((t) => getWave(t.task_id));

  const waves = new Map();
  for (const t of tasks) {
    const w = waveOf.get(t.task_id) || 0;
    if (!waves.has(w)) waves.set(w, []);
    waves.get(w).push(t);
  }
  const sortedWaveKeys = [...waves.keys()].sort((a, b) => a - b);

  const boxW = 282;
  const boxH = 104;
  const colGap = 54;
  const rowGap = 20;
  const padX = 16;
  const padY = 38;

  const maxRows = Math.max(...sortedWaveKeys.map((w) => waves.get(w).length), 1);
  const svgW = Math.max(640, padX * 2 + sortedWaveKeys.length * boxW + (sortedWaveKeys.length - 1) * colGap);
  const svgH = Math.max(220, padY + maxRows * boxH + (maxRows - 1) * rowGap + 22);

  const pos = new Map();
  sortedWaveKeys.forEach((w, colIdx) => {
    const list = waves.get(w);
    const x = padX + colIdx * (boxW + colGap);
    list.forEach((t, rowIdx) => {
      const y = padY + rowIdx * (boxH + rowGap);
      pos.set(t.task_id, { x, y, task: t });
    });
  });

  const cs = getComputedStyle(document.documentElement);
  const cInk = cs.getPropertyValue("--ink").trim() || "#0b0b0b";
  const cMuted = cs.getPropertyValue("--ink-muted").trim() || "#4b4b45";
  const cSurface = cs.getPropertyValue("--surface").trim() || "#ffffff";
  const cRule = cs.getPropertyValue("--rule-strong").trim() || "#0b0b0b";
  const toneColors = {
    verified: cs.getPropertyValue("--sig-verified").trim() || "#0b5e58",
    fault: cs.getPropertyValue("--sig-fault").trim() || "#b91c1c",
    live: cs.getPropertyValue("--sig-live").trim() || "#1d4ed8",
    warn: cs.getPropertyValue("--sig-warn").trim() || "#8a4b00",
    muted: cMuted,
  };
  const toneBgs = {
    verified: cs.getPropertyValue("--sig-verified-bg").trim() || "#e6f4f1",
    fault: cs.getPropertyValue("--sig-fault-bg").trim() || "#fdecec",
    live: cs.getPropertyValue("--sig-live-bg").trim() || "#e8f0fe",
    warn: cs.getPropertyValue("--sig-warn-bg").trim() || "#fef3c7",
    muted: cs.getPropertyValue("--surface-alt").trim() || "#ecece6",
  };

  const parts = [];
  parts.push(
    `<defs><marker id="dag-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${cRule}"/></marker></defs>`,
  );

  // Wave column labels
  sortedWaveKeys.forEach((w, colIdx) => {
    const x = padX + colIdx * (boxW + colGap);
    parts.push(
      `<text x="${x}" y="22" fill="${cMuted}" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600">WAVE ${w}</text>`,
    );
  });

  // Orthogonal corridor edges
  for (const t of tasks) {
    const dst = pos.get(t.task_id);
    if (!dst) continue;
    for (const dep of t.depends_on || []) {
      const src = pos.get(dep);
      if (!src) continue;
      const x1 = src.x + boxW;
      const y1 = src.y + boxH / 2;
      const x2 = dst.x - 4;
      const y2 = dst.y + boxH / 2;
      const midX = x1 + (x2 - x1) / 2;
      parts.push(
        `<path d="M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}" fill="none" stroke="${cRule}" stroke-width="2" marker-end="url(#dag-arrow)"/>`,
      );
    }
  }

  // Task nodes (crisp inline status badge + wrapped full title + rework count)
  for (const [tid, { x, y, task }] of pos.entries()) {
    const tone = statusTone(task.status);
    const sigColor = toneColors[tone] || cRule;
    const sigBg = toneBgs[tone] || cSurface;
    const isSel = state.inspectedNodeId === tid;
    const statusLabel = String(task.status || "PENDING");
    const pillW = Math.max(72, statusLabel.length * 7.6 + 14);
    const titleLines = wrapSvgLines(task.title || tid, 27, 2);
    const metaLine = `${String(task.meta_skill || "specialist").slice(0, 24)} · ${task.assigned_agent || "spec"} · rw ${task.rework_count ?? 0}`;
    parts.push(`
      <g class="dag-node-group${isSel ? " selected" : ""}" tabindex="0" role="button" data-inspect-id="${escapeHtml(tid)}" aria-label="Task ${escapeHtml(tid)}: ${escapeHtml(task.title || "")}, status ${escapeHtml(statusLabel)}">
        <rect class="dag-node-box" x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="4" fill="${cSurface}" stroke="${cRule}" stroke-width="${isSel ? "3" : "2"}"/>
        <text x="${x + 12}" y="${y + 24}" fill="${cInk}" font-family="JetBrains Mono, monospace" font-size="12.5" font-weight="700">${escapeHtml(tid)}</text>
        <rect x="${x + boxW - pillW - 10}" y="${y + 10}" width="${pillW}" height="20" rx="3" fill="${sigBg}" stroke="${sigColor}" stroke-width="1.2"/>
        <text x="${x + boxW - pillW / 2 - 10}" y="${y + 23.5}" text-anchor="middle" fill="${sigColor}" font-family="JetBrains Mono, monospace" font-size="10" font-weight="700">${escapeHtml(statusLabel)}</text>
        <text x="${x + 12}" y="${y + 49}" fill="${cInk}" font-family="Barlow, sans-serif" font-size="14" font-weight="700">${escapeHtml(titleLines[0] || "")}</text>
        ${titleLines[1] ? `<text x="${x + 12}" y="${y + 66}" fill="${cInk}" font-family="Barlow, sans-serif" font-size="14" font-weight="700">${escapeHtml(titleLines[1])}</text>` : ""}
        <text x="${x + 12}" y="${y + 90}" fill="${cMuted}" font-family="JetBrains Mono, monospace" font-size="10">${escapeHtml(metaLine)}</text>
      </g>
    `);
  }

  svg.setAttribute("viewBox", `0 0 ${svgW} ${svgH}`);
  svg.setAttribute("width", String(svgW));
  svg.setAttribute("height", String(svgH));
  svg.innerHTML = parts.join("");
}

/* ---------- VIEW 3: SCADG Proofs Ledger (Uncapped + Proof-Course Highlight) ---------- */
function summarizeNode(entry) {
  const r = entry.raw;
  if (entry.kind === "prompt_fact") return r.quote || "";
  if (entry.kind === "evidence") return r.quote_or_stdout || r.url || r.locator || "";
  if (entry.kind === "figure") {
    const label = r.raw_text || `${r.value ?? ""} ${r.unit || ""}`.trim();
    return `${label} — ${r.entity || ""} ${r.metric || ""}`.trim();
  }
  if (entry.kind === "claim") return r.text || "";
  if (entry.kind === "assumption") return `${r.statement || ""} (flip: ${r.sensitivity_threshold || "n/a"})`;
  if (entry.kind === "decision") return `${r.recommendation || ""}${r.condition ? ` [if ${r.condition}]` : ""}`;
  if (entry.kind === "constraint") return `${r.subject || ""}: ${r.rule || ""}`;
  return JSON.stringify(r).slice(0, 120);
}

function renderScadgView() {
  const lanesEl = $("scadg-lanes");
  const discEl = $("scadg-disclosure");
  const activeFilterRow = $("scadg-active-filters");
  const clearTraceBtn = $("btn-clear-trace");
  if (!lanesEl) return;

  const allNodes = [...state.nodeIndex.values()].filter((n) => n.kind !== "task");
  const q = state.scadgSearch.trim().toLowerCase();

  const filtered = allNodes.filter((n) => {
    if (state.scadgKind !== "all" && n.kind !== state.scadgKind) return false;
    if (state.scadgStatus !== "all" && String(n.status || "").toUpperCase() !== state.scadgStatus) {
      return false;
    }
    if (!q) return true;
    const hay = `${n.id} ${n.kind} ${n.tier} ${n.status} ${summarizeNode(n)}`.toLowerCase();
    return hay.includes(q);
  });

  if (discEl) {
    discEl.textContent = `(Showing ${filtered.length} of ${allNodes.length} nodes)`;
  }

  // SVA-style removable active filter chips
  const chips = [];
  if (state.scadgKind !== "all") {
    chips.push({ key: "kind", label: `Kind: ${state.scadgKind}` });
  }
  if (state.scadgStatus !== "all") {
    chips.push({ key: "status", label: `Status: ${state.scadgStatus}` });
  }
  if (q) {
    chips.push({ key: "search", label: `Query: "${state.scadgSearch}"` });
  }
  if (chips.length > 0) {
    activeFilterRow.innerHTML =
      chips
        .map(
          (c) =>
            `<button type="button" class="filter-chip" data-clear-filter="${c.key}"><span>${escapeHtml(c.label)}</span><svg class="ic ic-xs" aria-hidden="true"><use href="#ic-cross"/></svg></button>`,
        )
        .join("") +
      `<button type="button" class="btn-inline-action" data-clear-filter="all">Reset Filters</button>`;
    activeFilterRow.removeAttribute("hidden");
  } else {
    activeFilterRow.setAttribute("hidden", "");
    activeFilterRow.innerHTML = "";
  }

  // Proof-course trace state
  const traceActive = Boolean(state.tracedNodeId && state.nodeIndex.has(state.tracedNodeId));
  const { upstream, downstream } = traceActive
    ? computeTraceSets(state.tracedNodeId)
    : { upstream: new Set(), downstream: new Set() };

  lanesEl.classList.toggle("trace-active", traceActive);
  if (traceActive) clearTraceBtn?.removeAttribute("hidden");
  else clearTraceBtn?.setAttribute("hidden", "");

  if (filtered.length === 0) {
    lanesEl.innerHTML =
      '<div class="empty-bay"><p class="empty-lead">No SCADG nodes match the active filters. Clear filters or switch to a multi-agent team run.</p></div>';
    return;
  }

  const laneSpecs = [
    { key: "prompt_fact", title: "Prompt Facts (@P)" },
    { key: "evidence", title: "Tool & Sandbox Evidence (@E)" },
    { key: "figure", title: "Quantified Figures (@F)" },
    { key: "claim", title: "Claims & Analysis (@C)" },
    { key: "assumption", title: "Explicit Assumptions (@A)" },
    { key: "decision", title: "Decisions & Branches (@D)" },
    { key: "constraint", title: "Constraints (@K)" },
  ];

  const html = [];
  for (const lane of laneSpecs) {
    const items = filtered.filter((n) => n.kind === lane.key);
    if (items.length === 0) continue;
    const cards = items
      .map((n) => {
        const isRoot = traceActive && n.id === state.tracedNodeId;
        const isUp = traceActive && upstream.has(n.id);
        const isDown = traceActive && downstream.has(n.id);
        const cls = [
          "scadg-node-btn",
          isRoot ? "is-traced-root" : "",
          isUp || isDown ? "is-traced-link" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const traceTag = isRoot
          ? '<span class="scadg-trace-tag"><svg class="ic ic-xs" aria-hidden="true"><use href="#ic-check"/></svg><span>ACTIVE ROOT</span></span>'
          : isUp
            ? '<span class="scadg-trace-tag"><svg class="ic ic-xs" aria-hidden="true"><use href="#ic-arrow-up"/></svg><span>UPSTREAM SOURCE</span></span>'
            : isDown
              ? '<span class="scadg-trace-tag"><svg class="ic ic-xs" aria-hidden="true"><use href="#ic-arrow-down"/></svg><span>DOWNSTREAM DEPENDENT</span></span>'
              : "";
        return `
          <button type="button" class="${cls}" data-scadg-id="${escapeHtml(n.id)}">
            <span class="scadg-node-top">
              <span class="scadg-node-id">@${escapeHtml(n.id)}</span>
              <span class="${badgeClassForStatus(n.status)}">${escapeHtml(n.status)}</span>
            </span>
            <span class="scadg-node-text">${escapeHtml(summarizeNode(n))}</span>
            ${traceTag}
          </button>`;
      })
      .join("");

    html.push(`
      <section class="scadg-lane">
        <header class="scadg-lane-head">
          <span>${escapeHtml(lane.title)}</span>
          <span class="inline-count">(${items.length})</span>
        </header>
        <div class="scadg-node-grid">${cards}</div>
      </section>`);
  }

  lanesEl.innerHTML = html.join("");
}

/* ---------- VIEW 4: P2P Comms & Runtime Event Telemetry ---------- */
function summarizeEvent(evt) {
  const p = evt?.payload || {};
  if (typeof p.error === "string" && p.error) return p.error;
  if (typeof p.phase === "string" && p.phase) return `phase=${p.phase}`;
  if (typeof p.task_id === "string" && p.task_id) return `task=${p.task_id} ${p.status || ""}`.trim();
  if (typeof p.node_id === "string" && p.node_id) return `node=@${p.node_id}`;
  if (typeof p.tool === "string" && p.tool) return `tool=${p.tool}`;
  if (Array.isArray(p.applied_patches) && p.applied_patches.length > 0) {
    return `applied patches: ${p.applied_patches.join(", ")}`;
  }
  if (typeof p.model === "string" && p.model) return `${p.run_type || ""} · ${p.model} (${p.profile || ""})`;
  if (typeof p.final_answer === "string") return `final_answer (${p.final_answer.length} chars)`;
  const compact = JSON.stringify(p);
  return compact.length > 140 ? compact.slice(0, 137) + "…" : compact;
}

function renderCommsView() {
  const detail = state.detail;
  const msgs = detail?.messages || [];
  const events = detail?.events || [];
  const profile = detail?.status?.profile || "standard";

  $("comms-disclosure").textContent = `(${msgs.length})`;
  $("events-disclosure").textContent = `(${events.length})`;

  const feed = $("comms-feed");
  if (msgs.length === 0) {
    const why =
      profile === "low_mem"
        ? "In low_mem profile (concurrency = 1), direct live peer waits are automatically disabled and specialists coordinate exclusively through the shared SCADG graph."
        : "All specialist tasks completed without requiring peer-to-peer queries, conflict flags, or escalations.";
    feed.innerHTML = `<div class="empty-bay"><p class="empty-lead"><strong>No P2P mailbox envelopes recorded.</strong> ${escapeHtml(why)}</p></div>`;
  } else {
    feed.innerHTML = msgs
      .map(
        (m) => `
          <article class="comms-item">
            <div class="comms-route">
              <span class="comms-agents">
                <span>${escapeHtml(m.from_agent)}</span>
                <svg class="ic ic-xs" aria-hidden="true"><use href="#ic-arrow-right"/></svg>
                <span>${escapeHtml(m.to_agent)}</span>
              </span>
              <span>
                <span class="badge badge-yellow">${escapeHtml(m.intent)}</span>
                <span class="mono-meta">P${escapeHtml(m.priority ?? 0)} · ${escapeHtml(formatShortTime(m.timestamp))}</span>
              </span>
            </div>
            <div class="comms-payload">${renderInlineMd(escapeHtml(m.payload || ""), state.nodeIndex)}</div>
          </article>`,
      )
      .join("");
  }

  const board = $("events-board");
  if (events.length === 0) {
    board.innerHTML = '<div class="event-line"><span class="event-ts">--:--:--</span><span class="event-type">NO_EVENTS</span><span class="event-summary">No runtime events logged yet.</span></div>';
  } else {
    board.innerHTML = events
      .map(
        (e) => `
          <div class="event-line">
            <span class="event-ts">${escapeHtml(formatShortTime(e.created_at))}</span>
            <span class="event-type">${escapeHtml(e.type)}</span>
            <span class="event-summary">${escapeHtml(summarizeEvent(e))}</span>
          </div>`,
      )
      .join("");
  }
}

/* ---------- VIEW 5: Rework Tickets & Unified Patch Diffs ---------- */
function renderReworkView() {
  const detail = state.detail;
  const rejections = detail?.snapshot?.rejections || [];
  const patches = detail?.snapshot?.patches || [];
  const diffs = detail?.patch_diffs || {};

  $("tickets-disclosure").textContent = `(${rejections.length})`;
  $("patches-disclosure").textContent = `(${patches.length})`;

  const ticketsEl = $("rework-tickets");
  if (rejections.length === 0) {
    ticketsEl.innerHTML =
      '<div class="empty-bay"><p class="empty-lead">Zero Stage 3A/3B rejection tickets fired on this run — every committed figure and claim passed verification on the first pass.</p></div>';
  } else {
    ticketsEl.innerHTML = rejections
      .map((tk) => {
        const targetExists = state.nodeIndex.has(tk.target_node_id);
        return `
          <article class="ticket-card">
            <div class="ticket-top">
              <div>
                <span class="badge badge-fault">${escapeHtml(tk.defect_class)}</span>
                <span class="mono-meta">Auditor: ${escapeHtml(tk.auditor_name)} · Ticket ${escapeHtml(tk.ticket_id)}</span>
              </div>
              <button type="button" class="btn-inline-action" data-jump-node="${escapeHtml(tk.target_node_id)}" ${targetExists ? "" : "disabled"}>
                <span>${targetExists ? `Inspect @${escapeHtml(tk.target_node_id)}` : `Target @${escapeHtml(tk.target_node_id)} (superseded)`}</span>
              </button>
            </div>
            <div><strong>Concrete Evidence:</strong> ${escapeHtml(tk.concrete_evidence || "")}</div>
            <div><strong>Required Fix:</strong> ${escapeHtml(tk.required_fix || "")}</div>
          </article>`;
      })
      .join("");
  }

  const diffList = $("patch-diff-list");
  if (patches.length === 0) {
    diffList.innerHTML =
      '<div class="empty-bay"><p class="empty-lead">No workspace file patches were staged or applied during this run.</p></div>';
  } else {
    diffList.innerHTML = patches
      .map((p) => {
        const d = diffs[p.patch_id] || null;
        const lines = d?.lines || [];
        const rowsHtml =
          lines.length > 0
            ? lines
                .map((ln) => {
                  const rowCls =
                    ln.type === "add"
                      ? "diff-row-add"
                      : ln.type === "del"
                        ? "diff-row-del"
                        : ln.type === "hunk"
                          ? "diff-row-hunk"
                          : "";
                  const sign =
                    ln.type === "add" ? "+" : ln.type === "del" ? "-" : ln.type === "hunk" ? "@@" : " ";
                  return `
                    <tr class="${rowCls}">
                      <td class="diff-ln">${ln.old_ln ?? ""}</td>
                      <td class="diff-ln">${ln.new_ln ?? ""}</td>
                      <td class="diff-sign">${sign}</td>
                      <td class="diff-code">${escapeHtml(ln.text)}</td>
                    </tr>`;
                })
                .join("")
            : `<tr><td colspan="4" class="diff-code" style="padding:12px;">${escapeHtml(p.new_content || "(empty file)")}</td></tr>`;

        const isHighlighted = state.highlightedPatchId && state.highlightedPatchId === p.patch_id;
        return `
          <article id="diff-card-${escapeHtml(p.patch_id)}" class="diff-card${isHighlighted ? " is-highlighted" : ""}">
            <header class="diff-head">
              <div>
                <span class="diff-path">${escapeHtml(p.relative_path)}</span>
                <span class="${p.applied ? "badge badge-verified" : "badge badge-warn"}">${p.applied ? "APPLIED" : "STAGED"}</span>
                ${d?.has_backup ? '<span class="badge">BACKUP SNAPSHOT SAVED</span>' : ""}
              </div>
              <div class="diff-stats">
                <span class="diff-plus">+${d?.additions ?? 0}</span>
                <span class="diff-minus">-${d?.deletions ?? 0}</span>
                <span class="mono-meta">by ${escapeHtml(p.agent_id || "agent")}</span>
              </div>
            </header>
            <div class="diff-table-wrap">
              <table class="diff-table"><tbody>${rowsHtml}</tbody></table>
            </div>
          </article>`;
      })
      .join("");
  }
}

/* ---------- VIEW 6: True Blind A/B Verification Gate ---------- */
function populateCompareSelects() {
  const teamSel = $("compare-team-select");
  const baseSel = $("compare-base-select");
  const pairsBox = $("compare-suggested-pairs");
  if (!teamSel || !baseSel) return;

  const teams = state.runs.filter((r) => String(r.run_type || "team").toLowerCase() === "team");
  const bases = state.runs.filter((r) => String(r.run_type || "").toLowerCase() === "baseline");

  const prevTeam = teamSel.value;
  const prevBase = baseSel.value;

  const optionMarkup = (list, emptyLabel) =>
    list.length === 0
      ? `<option value="">${emptyLabel}</option>`
      : list
          .map((r) => {
            const gate = state.gateCodeByRun.get(r.run_id) || "--";
            const label = `[${gate}] ${(r.prompt_preview || r.run_id).slice(0, 56)} (${r.model || ""})`;
            return `<option value="${escapeHtml(r.run_id)}">${escapeHtml(label)}</option>`;
          })
          .join("");

  teamSel.innerHTML = optionMarkup(teams, "No Team runs recorded");
  baseSel.innerHTML = optionMarkup(bases, "No Baseline runs recorded");

  // Detect exact same-prompt pairs for 1-click blind judging
  const matchedPairs = [];
  for (const t of teams) {
    if (!t.prompt_hash) continue;
    const match = bases.find((b) => b.prompt_hash === t.prompt_hash);
    if (match) {
      matchedPairs.push({ team: t, base: match });
    }
  }

  if (matchedPairs.length > 0 && pairsBox) {
    pairsBox.innerHTML = `
      <strong style="font-size:13px;text-transform:uppercase;letter-spacing:0.04em;">Matched Same-Prompt Pairs Ready for Blind Audit (${matchedPairs.length})</strong>
      <div class="suggested-pairs-row">
        ${matchedPairs
          .slice(0, 6)
          .map((p) => {
            const tg = state.gateCodeByRun.get(p.team.run_id) || "T";
            const bg = state.gateCodeByRun.get(p.base.run_id) || "B";
            const title = (p.team.prompt_preview || p.team.run_id).slice(0, 48);
            return `<button type="button" class="btn-inline-action" data-pair-team="${escapeHtml(p.team.run_id)}" data-pair-base="${escapeHtml(p.base.run_id)}">${escapeHtml(tg)} vs ${escapeHtml(bg)} · ${escapeHtml(title)}</button>`;
          })
          .join("")}
      </div>`;
    pairsBox.removeAttribute("hidden");
  } else {
    pairsBox?.setAttribute("hidden", "");
  }

  if (prevTeam && teams.some((r) => r.run_id === prevTeam)) {
    teamSel.value = prevTeam;
  } else if (matchedPairs[0]) {
    teamSel.value = matchedPairs[0].team.run_id;
  }

  if (prevBase && bases.some((r) => r.run_id === prevBase)) {
    baseSel.value = prevBase;
  } else if (matchedPairs[0]) {
    baseSel.value = matchedPairs[0].base.run_id;
  }
}

async function loadBlindComparison({ freshSeed = true } = {}) {
  const teamId = $("compare-team-select")?.value;
  const baseId = $("compare-base-select")?.value;
  const stage = $("compare-stage");
  if (!teamId || !baseId) {
    stage.innerHTML =
      '<div class="empty-bay" style="grid-column:1/-1;"><p class="empty-lead">Select both a Multi-Agent Team run and a Single-Agent Baseline run — or launch a <strong>Head-to-Head A/B Race</strong> via Launch Run.</p></div>';
    $("compare-ballot-bar")?.setAttribute("hidden", "");
    $("compare-scorecard")?.setAttribute("hidden", "");
    return;
  }

  try {
    const seedParam = freshSeed ? "random" : String(state.compareData?.seed || "random");
    const data = await apiJson(
      `/api/compare?team=${encodeURIComponent(teamId)}&baseline=${encodeURIComponent(baseId)}&seed=${encodeURIComponent(seedParam)}`,
    );
    state.compareData = data;
    state.compareRevealed = false;
    try {
      state.compareVote = window.localStorage.getItem(
        `coc_vote:${data.team_run_id}:${data.baseline_run_id}:${data.seed}`,
      );
    } catch {
      state.compareVote = null;
    }
    renderBlindComparison();
  } catch (err) {
    showToast(`Comparison failed: ${err.message}`);
  }
}

function renderBlindComparison() {
  const data = state.compareData;
  const stage = $("compare-stage");
  const warn = $("compare-warning");
  const promptBox = $("compare-prompt-box");
  const ballotBar = $("compare-ballot-bar");
  const scoreWrap = $("compare-scorecard");

  if (!data) return;

  if (!data.prompt_match) {
    warn.innerHTML =
      "<strong>Prompt Mismatch Warning:</strong> The two selected runs answered different prompts. Pick a matched same-prompt pair above for a fair blind evaluation.";
    warn.removeAttribute("hidden");
  } else {
    warn.setAttribute("hidden", "");
  }

  const sharedPrompt = data.prompts?.team || data.prompts?.baseline || "";
  if (sharedPrompt) {
    promptBox.innerHTML = `<strong>Shared Prompt:</strong> ${escapeHtml(sharedPrompt)}`;
    promptBox.removeAttribute("hidden");
  } else {
    promptBox.setAttribute("hidden", "");
  }

  ballotBar.removeAttribute("hidden");
  document.querySelectorAll(".btn-vote").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.vote === state.compareVote);
  });

  const revealLabel = $("btn-reveal-label");
  if (revealLabel) {
    revealLabel.textContent = state.compareRevealed
      ? "Hide Identities & Scorecard"
      : "Reveal Identities & Scorecard";
  }

  // Render strictly anonymized Response A & Response B (zero metric leakage before reveal!)
  const labelFor = (col) => {
    if (!state.compareRevealed) return `Response ${col}`;
    const role = data.label_mapping?.[col];
    return role === "team" ? `Response ${col} · Multi-Agent Team` : `Response ${col} · Single-Agent Baseline`;
  };

  const badgeFor = (col) => {
    if (!state.compareRevealed) return '<span class="badge">BLIND · IDENTITY HIDDEN</span>';
    const role = data.label_mapping?.[col];
    return role === "team"
      ? '<span class="badge badge-yellow">TEAM</span>'
      : '<span class="badge">BASELINE</span>';
  };

  stage.innerHTML = ["A", "B"]
    .map((col) => {
      const bodyText = data.responses?.[col] || "";
      const bodyHtml = bodyText
        ? renderMarkdown(bodyText, null)
        : '<div class="empty-bay"><p class="empty-lead">No final output was emitted for this response.</p></div>';
      return `
        <article class="compare-col">
          <header class="compare-col-head">
            <h3 class="compare-col-title">${escapeHtml(labelFor(col))}</h3>
            ${badgeFor(col)}
          </header>
          <div class="compare-col-body prose-reading">${bodyHtml}</div>
        </article>`;
    })
    .join("");

  // Scorecard ONLY visible after explicit Reveal!
  if (!state.compareRevealed) {
    scoreWrap.setAttribute("hidden", "");
    scoreWrap.innerHTML = "";
    return;
  }

  const colAKey = data.label_mapping?.A === "team" ? "team" : "baseline";
  const colBKey = data.label_mapping?.B === "team" ? "team" : "baseline";
  const mA = data.report?.[colAKey] || {};
  const mB = data.report?.[colBKey] || {};

  let voteLine = "No blind ballot cast before reveal.";
  if (state.compareVote === "TIE") {
    voteLine = "Your blind ballot: TIE between Multi-Agent Team and Single-Agent Baseline.";
  } else if (state.compareVote === "A" || state.compareVote === "B") {
    const pickedRole = data.label_mapping?.[state.compareVote] === "team" ? "Multi-Agent Team" : "Single-Agent Baseline";
    voteLine = `Your blind ballot preferred Response ${state.compareVote} (${pickedRole}).`;
  }
  syncCompareHeader();

  const rows = [
    ["Run ID", mA.run_id || "--", mB.run_id || "--"],
    ["Extracted Figures", formatNumber(mA.extracted_figures_count), formatNumber(mB.extracted_figures_count)],
    ["Unbacked Figures (Lower Better)", formatNumber(mA.unbacked_figures_count), formatNumber(mB.unbacked_figures_count)],
    ["Unverified URLs (Lower Better)", formatNumber(mA.unverified_urls_count), formatNumber(mB.unverified_urls_count)],
    ["Explicit Assumptions Declared", formatNumber(mA.assumption_markers), formatNumber(mB.assumption_markers)],
    ["Knowledge Gaps Declared", formatNumber(mA.gap_markers), formatNumber(mB.gap_markers)],
    ["Applied Workspace Patches", formatNumber(mA.applied_patches_count), formatNumber(mB.applied_patches_count)],
    ["LLM Calls", formatNumber(mA.llm_calls), formatNumber(mB.llm_calls)],
    ["Tokens (In / Out)", `${formatNumber(mA.input_tokens)} / ${formatNumber(mA.output_tokens)}`, `${formatNumber(mB.input_tokens)} / ${formatNumber(mB.output_tokens)}`],
    ["Latency", formatLatency(mA.latency_sec), formatLatency(mB.latency_sec)],
  ];

  scoreWrap.innerHTML = `
    <div class="scorecard-winner-banner">${escapeHtml(voteLine)} (Randomization Seed #${escapeHtml(data.seed)})</div>
    <table class="scorecard-table">
      <thead>
        <tr>
          <th>Symmetric Audit Metric</th>
          <th>${escapeHtml(labelFor("A"))}</th>
          <th>${escapeHtml(labelFor("B"))}</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(([k, a, b]) => `<tr><td><strong>${escapeHtml(k)}</strong></td><td>${escapeHtml(a)}</td><td>${escapeHtml(b)}</td></tr>`).join("")}
      </tbody>
    </table>
  `;
  scoreWrap.removeAttribute("hidden");
}

/* ---------- Right Rail: Structured Proof Plate Inspector ---------- */
function renderInspector() {
  const titleEl = $("inspector-title");
  const bodyEl = $("inspector-body");
  if (!bodyEl) return;

  const id = state.inspectedNodeId;
  const entry = id ? state.nodeIndex.get(id) : null;

  if (!entry) {
    titleEl.textContent = "Proof Plate Inspector";
    bodyEl.innerHTML =
      '<div class="empty-inspector"><p class="empty-lead">Click any inline citation (<code>@F1</code>, <code>@E_sbx</code>), DAG task, SCADG node, or rejection target to inspect its verbatim evidence plate and trace its proof chain.</p></div>';
    return;
  }

  const r = entry.raw;
  titleEl.textContent = `Proof Plate · ${entry.kind === "task" ? entry.id : "@" + entry.id}`;

  const upIds = [...(state.adjUpstream.get(entry.id) || [])];
  const downIds = [...(state.adjDownstream.get(entry.id) || [])];

  const blocks = [];
  blocks.push(`
    <div class="plate-header">
      <span class="plate-id">${entry.kind === "task" ? "" : "@"}${escapeHtml(entry.id)}</span>
      <span class="${badgeClassForStatus(entry.status)}">${escapeHtml(entry.status)}</span>
    </div>
  `);

  if (entry.kind === "figure") {
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv"><span class="plate-kv-label">Value</span><span class="plate-kv-val">${escapeHtml(r.raw_text || r.value)}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Origin</span><span class="plate-kv-val">${escapeHtml(r.origin || "COMPUTED")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Entity</span><span class="plate-kv-val">${escapeHtml(r.entity || "--")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Metric / Unit</span><span class="plate-kv-val">${escapeHtml(`${r.metric || "--"} ${r.unit ? `(${r.unit})` : ""}`)}</span></div>
      </div>
    `);
    if (r.computation_code) {
      blocks.push(`<h3 class="plate-section-title">Sandbox Verification Code</h3><pre class="plate-code">${escapeHtml(r.computation_code)}</pre>`);
    }
  } else if (entry.kind === "evidence") {
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv"><span class="plate-kv-label">Source Type</span><span class="plate-kv-val">${escapeHtml(r.source_type || "EVIDENCE")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Locator</span><span class="plate-kv-val">${escapeHtml(r.locator || "--")}</span></div>
      </div>
    `);
    if (r.url) {
      const safeHref = /^https?:\/\//i.test(String(r.url)) ? escapeHtml(r.url) : "";
      blocks.push(
        safeHref
          ? `<h3 class="plate-section-title">Verified Source URL</h3><div class="plate-kv"><a class="plate-url-link" href="${safeHref}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.url)}</a></div>`
          : `<h3 class="plate-section-title">Verified Source URL</h3><pre class="plate-code">${escapeHtml(r.url)}</pre>`,
      );
    }
    if (r.code) {
      blocks.push(`<h3 class="plate-section-title">Sandbox Verification Script</h3><pre class="plate-code">${escapeHtml(r.code)}</pre>`);
    }
    if (r.quote_or_stdout) {
      blocks.push(`<h3 class="plate-section-title">Verbatim Quote / Stdout</h3><pre class="plate-code">${escapeHtml(r.quote_or_stdout)}</pre>`);
    }
  } else if (entry.kind === "claim") {
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv"><span class="plate-kv-label">Epistemic Tier</span><span class="plate-kv-val">${escapeHtml(r.epistemic_tier || "DERIVED")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Owner</span><span class="plate-kv-val">${escapeHtml(r.owner_agent || "specialist")}</span></div>
      </div>
      <h3 class="plate-section-title">Claim Statement</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.text || "")}</span></div>
    `);
  } else if (entry.kind === "prompt_fact") {
    blocks.push(`
      <h3 class="plate-section-title">Verbatim Prompt Fact</h3>
      <pre class="plate-code">${escapeHtml(r.quote || "")}</pre>
    `);
  } else if (entry.kind === "assumption") {
    blocks.push(`
      <h3 class="plate-section-title">Explicit Assumption</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.statement || "")}</span></div>
      <h3 class="plate-section-title">Decision Flip / Sensitivity Threshold</h3>
      <div class="plate-kv"><span class="plate-kv-val">${escapeHtml(r.sensitivity_threshold || "Not specified")}</span></div>
    `);
  } else if (entry.kind === "decision") {
    blocks.push(`
      <h3 class="plate-section-title">Recommendation</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.recommendation || "")}</span></div>
      ${r.condition ? `<h3 class="plate-section-title">Condition</h3><div class="plate-kv"><span class="plate-kv-val">${escapeHtml(r.condition)}</span></div>` : ""}
    `);
  } else if (entry.kind === "constraint") {
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv"><span class="plate-kv-label">Subject</span><span class="plate-kv-val">${escapeHtml(r.subject || "--")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Hard Constraint</span><span class="plate-kv-val">${r.is_hard ? "YES" : "NO"}</span></div>
      </div>
      <h3 class="plate-section-title">Constraint Rule</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.rule || "")}</span></div>
    `);
  } else if (entry.kind === "task") {
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv"><span class="plate-kv-label">Meta-Skill</span><span class="plate-kv-val">${escapeHtml(r.meta_skill || "--")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Assigned Agent</span><span class="plate-kv-val">${escapeHtml(r.assigned_agent || "--")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Rework Cycles</span><span class="plate-kv-val">${escapeHtml(r.rework_count ?? 0)}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Depends On</span><span class="plate-kv-val">${escapeHtml((r.depends_on || []).join(", ") || "None")}</span></div>
      </div>
      <h3 class="plate-section-title">Objective</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.objective || r.title || "")}</span></div>
    `);
  }

  // Provenance graph links & SCADG trace action (QUALITY BAR left-pictogram + right-chevron grammar)
  if (entry.kind !== "task") {
    blocks.push(`
      <button type="button" class="btn-sign btn-secondary btn-bar-action" data-trace-in-scadg="${escapeHtml(entry.id)}">
        <span class="btn-bar-left">
          <span class="btn-picto-inline" aria-hidden="true"><svg class="ic ic-sm"><use href="#ic-arrow-right"/></svg></span>
          <span>Trace Proof Chain in SCADG</span>
        </span>
        <svg class="ic ic-sm" aria-hidden="true"><use href="#ic-chevron-right"/></svg>
      </button>
    `);
  }

  if (upIds.length > 0) {
    blocks.push(`
      <div>
        <h3 class="plate-section-title">Supported By (Upstream Sources)</h3>
        <div class="plate-links">
          ${upIds.map((uid) => `<button type="button" class="cite-chip" data-cite-id="${escapeHtml(uid)}">@${escapeHtml(uid)}</button>`).join("")}
        </div>
      </div>
    `);
  }

  if (downIds.length > 0) {
    blocks.push(`
      <div>
        <h3 class="plate-section-title">Cited By (Downstream Nodes)</h3>
        <div class="plate-links">
          ${downIds.map((did) => `<button type="button" class="cite-chip" data-cite-id="${escapeHtml(did)}">@${escapeHtml(did)}</button>`).join("")}
        </div>
      </div>
    `);
  }

  // Show lead workspace patch preview directly inside right bay with semantic +/- diff ink
  const firstPatch = state.detail?.snapshot?.patches?.[0];
  if (firstPatch) {
    const d = state.detail?.patch_diffs?.[firstPatch.patch_id];
    const previewLines = (d?.lines || []).filter((l) => l.type === "add" || l.type === "del").slice(0, 6);
    if (previewLines.length > 0) {
      const coloredLines = previewLines
        .map((l) =>
          l.type === "add"
            ? `<span class="patch-line-add">+ ${escapeHtml(l.text)}</span>`
            : `<span class="patch-line-del">- ${escapeHtml(l.text)}</span>`,
        )
        .join("");
      blocks.push(`
        <div>
          <h3 class="plate-section-title">Run Patch · ${escapeHtml(firstPatch.relative_path)} (${firstPatch.applied ? "APPLIED" : "STAGED"})</h3>
          <pre class="plate-code">${coloredLines}</pre>
          <button type="button" class="btn-sign btn-secondary btn-bar-action" style="margin-top:8px;" data-jump-view="rework">
            <span class="btn-bar-left">
              <span class="btn-picto-inline" aria-hidden="true"><svg class="ic ic-sm"><use href="#ic-arrow-right"/></svg></span>
              <span>Open Full Unified Diff</span>
            </span>
            <svg class="ic ic-sm" aria-hidden="true"><use href="#ic-chevron-right"/></svg>
          </button>
        </div>
      `);
    }
  }

  blocks.push(`
    <details class="raw-json-details">
      <summary>
        <span>Inspect Raw Node JSON</span>
        <svg class="ic ic-xs details-chevron" aria-hidden="true"><use href="#ic-chevron-right"/></svg>
      </summary>
      <pre>${escapeHtml(JSON.stringify(r, null, 2))}</pre>
    </details>
  `);

  bodyEl.innerHTML = blocks.join("");
}

function inspectNode(nodeId, { openMobileDrawer = true } = {}) {
  if (!nodeId || !state.nodeIndex.has(nodeId)) return;
  state.inspectedNodeId = nodeId;
  renderInspector();
  if (state.activeView === "dag") renderDagView();
  if (openMobileDrawer && window.innerWidth <= 1220) {
    openDrawer("proof-rail", "btn-inspector-toggle");
  }
  syncUrlState();
}

/* ---------- View Switching (WAI-ARIA Tabs) ---------- */
function syncWorkbenchLayout() {
  const grid = $("workbench-grid");
  const isCompare = state.activeView === "compare";
  if (!grid) return;
  grid.classList.toggle("wide-bay", isCompare);
  grid.classList.toggle("concourse-collapsed", state.leftRailCollapsed);
  grid.classList.toggle("inspector-collapsed", state.rightRailCollapsed || isCompare);

  const leftBtn = $("btn-desktop-concourse");
  if (leftBtn) {
    leftBtn.classList.toggle("active", state.leftRailCollapsed);
    leftBtn.setAttribute("aria-pressed", state.leftRailCollapsed ? "true" : "false");
  }
  const rightBtn = $("btn-desktop-inspector");
  if (rightBtn) {
    const rightClosed = state.rightRailCollapsed || isCompare;
    rightBtn.classList.toggle("active", rightClosed);
    rightBtn.setAttribute("aria-pressed", rightClosed ? "true" : "false");
    rightBtn.disabled = isCompare;
  }
}

function switchView(viewName) {
  state.activeView = viewName;
  const isCompare = viewName === "compare";
  syncWorkbenchLayout();
  if (isCompare) {
    $("route-strip")?.setAttribute("hidden", "");
    syncCompareHeader();
  } else {
    $("route-strip")?.removeAttribute("hidden");
    renderHeaderAndStages({ animateFlap: false });
    if (state.detail?.status) {
      const snapVer = state.detail?.snapshot?.version ?? 0;
      const st = state.detail.status.state || "COMPLETED";
      updateSseBadge(isRunActive(st) ? "live" : "synced", isRunActive(st) ? `LIVE · ${state.detail.status.phase || st}` : `V${snapVer} · ${st}`);
    }
  }
  document.querySelectorAll(".nav-tab").forEach((tab) => {
    const active = tab.dataset.view === viewName;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.setAttribute("tabindex", active ? "0" : "-1");
  });
  document.querySelectorAll(".bay-panel").forEach((panel) => {
    const active = panel.id === `view-${viewName}`;
    panel.classList.toggle("active", active);
    if (active) panel.removeAttribute("hidden");
    else panel.setAttribute("hidden", "");
  });
  if (viewName === "dag") renderDagView();
  if (isCompare) {
    populateCompareSelects();
    if (!state.compareData) {
      loadBlindComparison({ freshSeed: true });
    } else {
      syncCompareHeader();
    }
  }
  syncUrlState();
}

/* ---------- Launch & Cancel Actions ---------- */
function openLaunchDialog(prefillPrompt = "") {
  const dlg = $("launch-dialog");
  if (!dlg) return;
  applyLauncherDefaults();
  $("launch-error")?.setAttribute("hidden", "");
  if (prefillPrompt && $("launch-prompt")) {
    $("launch-prompt").value = prefillPrompt;
  }
  dlg.showModal();
  $("launch-prompt")?.focus();
}

async function handleLaunchSubmit(event) {
  event.preventDefault();
  const form = $("launch-form");
  const errBox = $("launch-error");
  const submitBtn = $("btn-launch-submit");
  errBox?.setAttribute("hidden", "");

  const fd = new FormData(form);
  const payload = {
    mode: String(fd.get("mode") || "team"),
    prompt: String(fd.get("prompt") || "").trim(),
    provider: String(fd.get("provider") || "").trim() || undefined,
    model: String(fd.get("model") || "").trim() || undefined,
    profile: String(fd.get("profile") || "").trim() || undefined,
    workspace_path: String(fd.get("workspace_path") || "").trim() || undefined,
    apply_patches: Boolean($("launch-apply-patches")?.checked),
    enable_web_search: Boolean($("launch-web-search")?.checked),
  };

  if (!payload.prompt) {
    errBox.textContent = "Please enter a task prompt before dispatching a run.";
    errBox.removeAttribute("hidden");
    return;
  }

  submitBtn.disabled = true;
  try {
    const res = await apiJson("/api/runs/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    $("launch-dialog")?.close();
    showToast(
      res.mode === "ab_pair"
        ? `Dispatched A/B race: ${res.team_run_id} vs ${res.baseline_run_id}`
        : `Dispatched ${res.mode} run: ${res.primary_run_id}`,
    );
    await fetchRuns({ autoSelect: false });
    if (res.primary_run_id) {
      await selectRun(res.primary_run_id);
      switchView("verdict");
    }
  } catch (err) {
    errBox.textContent = err.message;
    errBox.removeAttribute("hidden");
  } finally {
    submitBtn.disabled = !state.capabilities.can_launch;
  }
}

async function handleCancelActiveRun() {
  const runId = state.activeRunId;
  if (!runId) return;
  try {
    const res = await apiJson(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: "POST",
    });
    showToast(res.cancelled ? `Cancelled run ${runId}` : `Run ${runId} is already ${res.state}`);
    await loadRunDetail(runId);
    await fetchRuns({ autoSelect: false });
    attachSseIfActive();
  } catch (err) {
    showToast(`Cancel failed: ${err.message}`);
  }
}

/* ---------- Event Wiring ---------- */
function wireEvents() {
  // Theme switch
  $("btn-theme-toggle")?.addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  // Mobile/Tablet drawers
  $("btn-concourse-toggle")?.addEventListener("click", () => {
    const open = $("concourse-rail")?.classList.contains("open");
    if (open) closeAllDrawers();
    else openDrawer("concourse-rail", "btn-concourse-toggle");
  });
  $("btn-concourse-close")?.addEventListener("click", closeAllDrawers);
  $("btn-inspector-toggle")?.addEventListener("click", () => {
    const open = $("proof-rail")?.classList.contains("open");
    if (open) closeAllDrawers();
    else openDrawer("proof-rail", "btn-inspector-toggle");
  });
  $("btn-inspector-close")?.addEventListener("click", closeAllDrawers);
  $("drawer-backdrop")?.addEventListener("click", closeAllDrawers);

  // Desktop rail toggles + [ / ] keyboard shortcuts
  $("btn-desktop-concourse")?.addEventListener("click", () => {
    state.leftRailCollapsed = !state.leftRailCollapsed;
    syncWorkbenchLayout();
  });
  $("btn-desktop-inspector")?.addEventListener("click", () => {
    if (state.activeView === "compare") return;
    state.rightRailCollapsed = !state.rightRailCollapsed;
    syncWorkbenchLayout();
  });

  // Escape closes slide-over drawers; [ / ] toggle desktop rails outside inputs
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAllDrawers();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = String(e.target?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) {
      return;
    }
    if (e.key === "[") {
      state.leftRailCollapsed = !state.leftRailCollapsed;
      syncWorkbenchLayout();
    } else if (e.key === "]" && state.activeView !== "compare") {
      state.rightRailCollapsed = !state.rightRailCollapsed;
      syncWorkbenchLayout();
    }
  });

  // WAI-ARIA Tabs + Arrow key support
  const tabs = [...document.querySelectorAll(".nav-tab")];
  tabs.forEach((tab, idx) => {
    tab.addEventListener("click", () => switchView(tab.dataset.view));
    tab.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const nxt = tabs[(idx + 1) % tabs.length];
        nxt.focus();
        switchView(nxt.dataset.view);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const prv = tabs[(idx - 1 + tabs.length) % tabs.length];
        prv.focus();
        switchView(prv.dataset.view);
      } else if (e.key === "Home") {
        e.preventDefault();
        tabs[0].focus();
        switchView(tabs[0].dataset.view);
      } else if (e.key === "End") {
        e.preventDefault();
        tabs[tabs.length - 1].focus();
        switchView(tabs[tabs.length - 1].dataset.view);
      }
    });
  });

  // Concourse search & filter pills
  $("run-search")?.addEventListener("input", (e) => {
    state.runSearch = e.target.value;
    renderRunConcourse();
  });
  $("btn-refresh-runs")?.addEventListener("click", async () => {
    await fetchRuns({ autoSelect: false });
    if (state.activeRunId) await loadRunDetail(state.activeRunId);
    showToast("Refreshed concourse runs");
  });
  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.runFilter = pill.dataset.runFilter || "all";
      document.querySelectorAll(".filter-pill").forEach((p) => {
        p.classList.toggle("active", p === pill);
      });
      renderRunConcourse();
    });
  });

  // SCADG filters
  $("scadg-search")?.addEventListener("input", (e) => {
    state.scadgSearch = e.target.value;
    renderScadgView();
  });
  $("scadg-kind-filter")?.addEventListener("change", (e) => {
    state.scadgKind = e.target.value;
    renderScadgView();
  });
  $("scadg-status-filter")?.addEventListener("change", (e) => {
    state.scadgStatus = e.target.value;
    renderScadgView();
  });
  $("btn-clear-trace")?.addEventListener("click", () => {
    state.tracedNodeId = null;
    renderScadgView();
  });

  // Prompt collapse toggle (clean button sibling outside <summary>)
  $("btn-prompt-toggle")?.addEventListener("click", () => {
    const body = $("verdict-prompt-body");
    const btn = $("btn-prompt-toggle");
    const hint = $("prompt-toggle-hint");
    if (!body || !btn) return;
    const isHidden = body.hasAttribute("hidden");
    const nextExpanded = isHidden;
    if (state.activeRunId) state.promptToggledByRun.set(state.activeRunId, nextExpanded);
    if (nextExpanded) {
      body.removeAttribute("hidden");
      btn.setAttribute("aria-expanded", "true");
      if (hint) hint.textContent = "Hide";
    } else {
      body.setAttribute("hidden", "");
      btn.setAttribute("aria-expanded", "false");
      if (hint) hint.textContent = "Show";
    }
  });

  // Copy & Re-run helpers
  $("btn-copy-prompt")?.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (state.detail?.prompt && navigator.clipboard) {
      await navigator.clipboard.writeText(state.detail.prompt);
      showToast("Prompt copied to clipboard");
    }
  });
  $("btn-relaunch-prompt")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openLaunchDialog(state.detail?.prompt || "");
  });
  $("btn-copy-answer")?.addEventListener("click", async () => {
    if (state.detail?.final_answer && navigator.clipboard) {
      await navigator.clipboard.writeText(state.detail.final_answer);
      showToast("Final answer copied to clipboard");
    }
  });

  // Launch & Cancel
  $("btn-launch-open")?.addEventListener("click", () => openLaunchDialog());
  $("btn-launch-close")?.addEventListener("click", () => $("launch-dialog")?.close());
  $("btn-launch-cancel-dialog")?.addEventListener("click", () => $("launch-dialog")?.close());
  $("launch-form")?.addEventListener("submit", handleLaunchSubmit);
  $("btn-cancel-run")?.addEventListener("click", handleCancelActiveRun);

  // Blind A/B controls
  $("btn-load-compare")?.addEventListener("click", () => loadBlindComparison({ freshSeed: true }));
  $("btn-compare-shuffle")?.addEventListener("click", () => loadBlindComparison({ freshSeed: true }));
  $("btn-reveal-identities")?.addEventListener("click", () => {
    state.compareRevealed = !state.compareRevealed;
    renderBlindComparison();
  });

  // Delegated clicks across the entire workbench
  document.addEventListener("click", (e) => {
    const runBtn = e.target.closest("[data-run-id]");
    if (runBtn) {
      selectRun(runBtn.dataset.runId);
      return;
    }

    const citeBtn = e.target.closest("[data-cite-id]");
    if (citeBtn) {
      inspectNode(citeBtn.dataset.citeId);
      return;
    }

    const inspectBtn = e.target.closest("[data-inspect-id]");
    if (inspectBtn) {
      inspectNode(inspectBtn.dataset.inspectId);
      return;
    }

    const scadgBtn = e.target.closest("[data-scadg-id]");
    if (scadgBtn) {
      const nid = scadgBtn.dataset.scadgId;
      state.tracedNodeId = state.tracedNodeId === nid ? null : nid;
      inspectNode(nid, { openMobileDrawer: false });
      renderScadgView();
      return;
    }

    const traceJump = e.target.closest("[data-trace-in-scadg]");
    if (traceJump) {
      const nid = traceJump.dataset.traceInScadg;
      state.tracedNodeId = nid;
      switchView("scadg");
      renderScadgView();
      closeAllDrawers();
      return;
    }

    const jumpNode = e.target.closest("[data-jump-node]");
    if (jumpNode) {
      const nid = jumpNode.dataset.jumpNode;
      state.tracedNodeId = nid;
      inspectNode(nid, { openMobileDrawer: false });
      switchView("scadg");
      renderScadgView();
      return;
    }

    const jumpView = e.target.closest("[data-jump-view]");
    if (jumpView) {
      switchView(jumpView.dataset.jumpView);
      closeAllDrawers();
      return;
    }

    const jumpPatch = e.target.closest("[data-jump-patch]");
    if (jumpPatch) {
      const pid = jumpPatch.dataset.jumpPatch;
      state.highlightedPatchId = pid;
      switchView("rework");
      renderReworkView();
      closeAllDrawers();
      requestAnimationFrame(() => {
        document.getElementById(`diff-card-${pid}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }

    const clearFilter = e.target.closest("[data-clear-filter]");
    if (clearFilter) {
      const key = clearFilter.dataset.clearFilter;
      if (key === "all" || key === "kind") {
        state.scadgKind = "all";
        if ($("scadg-kind-filter")) $("scadg-kind-filter").value = "all";
      }
      if (key === "all" || key === "status") {
        state.scadgStatus = "all";
        if ($("scadg-status-filter")) $("scadg-status-filter").value = "all";
      }
      if (key === "all" || key === "search") {
        state.scadgSearch = "";
        if ($("scadg-search")) $("scadg-search").value = "";
      }
      renderScadgView();
      return;
    }

    const pairBtn = e.target.closest("[data-pair-team]");
    if (pairBtn) {
      if ($("compare-team-select")) $("compare-team-select").value = pairBtn.dataset.pairTeam;
      if ($("compare-base-select")) $("compare-base-select").value = pairBtn.dataset.pairBase;
      loadBlindComparison({ freshSeed: true });
      return;
    }

    const voteBtn = e.target.closest(".btn-vote");
    if (voteBtn && state.compareData) {
      const vote = voteBtn.dataset.vote;
      state.compareVote = vote;
      try {
        window.localStorage.setItem(
          `coc_vote:${state.compareData.team_run_id}:${state.compareData.baseline_run_id}:${state.compareData.seed}`,
          vote,
        );
      } catch {
        // ignore storage errors
      }
      renderBlindComparison();
      showToast(`Recorded blind vote: ${vote === "TIE" ? "Tie" : `Response ${vote}`}`);
    }
  });

  // Keyboard support for SVG DAG nodes (Enter / Space)
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const node = e.target.closest?.(".dag-node-group[data-inspect-id]");
    if (node) {
      e.preventDefault();
      inspectNode(node.dataset.inspectId);
    }
  });
}

/* ---------- Boot ---------- */
async function init() {
  let savedTheme = "light";
  try {
    savedTheme = window.localStorage.getItem("coc_observatory_theme") || "light";
  } catch {
    savedTheme = "light";
  }
  applyTheme(savedTheme);
  if (window.innerWidth <= 820) {
    $("verdict-prompt-body")?.setAttribute("hidden", "");
    $("btn-prompt-toggle")?.setAttribute("aria-expanded", "false");
    if ($("prompt-toggle-hint")) $("prompt-toggle-hint").textContent = "Show";
  }
  wireEvents();
  await fetchCapabilities();
  await fetchRuns({ autoSelect: true });
}

init();
