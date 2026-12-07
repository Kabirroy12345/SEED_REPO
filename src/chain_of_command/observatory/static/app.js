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
  "planning_started",
  "plan_compiled",
  "plan_created",
  "task_started",
  "task_completed",
  "task_failed",
  "node_committed",
  "peer_message",
  "audit_rejected",
  "rework_dispatched",
  "rework_triggered",
  "atms_invalidation",
  "patch_staged",
  "patches_applied",
  "patches_rolled_back",
  "synthesis_completed",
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
  liveClockTimer: null,
  livePollTimer: null,
  theme: "dark",
  leftRailCollapsed: false,
  rightRailCollapsed: false,
  promptToggledByRun: new Map(),
  highlightedPatchId: null,
  pendingDeleteRunId: null,
  pendingDeleteTimer: null,
  panelMode: "user",
  userMode: "team",
  userRoadmapCollapsed: false,
  userRoadPin: null,
  userProofNodeId: null,
  userPairedBaselineId: null,
  landingTimer: null,
  landingMesh: null,
  userMesh: null,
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
  if (state.panelMode === "admin") url.searchParams.set("panel", "admin");
  else url.searchParams.delete("panel");
  if (state.activeRunId) url.searchParams.set("run", state.activeRunId);
  else url.searchParams.delete("run");
  if (state.panelMode === "admin" && state.activeView && state.activeView !== "verdict") {
    url.searchParams.set("tab", state.activeView);
  } else {
    url.searchParams.delete("tab");
  }
  if (state.panelMode === "admin" && state.inspectedNodeId) {
    url.searchParams.set("node", state.inspectedNodeId);
  } else {
    url.searchParams.delete("node");
  }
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
  let text = escapedLine.replace(/`([^`]+)`/g, (_m, inner) => {
    const trimmed = String(inner || "").trim();
    const citeMatch = trimmed.match(/^@([PEFACDK](?:_[A-Za-z0-9_]+|[0-9][A-Za-z0-9_\-]*))$/);
    if (citeMatch && nodeIndex && nodeIndex.has(citeMatch[1])) {
      const safeId = escapeHtml(citeMatch[1]);
      return stash(
        `<button type="button" class="cite-chip" data-cite-id="${safeId}" title="Inspect @${safeId}">@${safeId}</button>`,
      );
    }
    return stash(`<code>${inner}</code>`);
  });
  text = text.replace(/\$\$([^$\n]+?)\$\$/g, (_m, expr) =>
    stash(`<span class="math-inline">${formatMathExpr(expr)}</span>`),
  );
  text = text.replace(
    /\$(?!\s)(?!\d[\d,.]*[KMBTkmbt]?(?:\s|\$|\/|\*\*|\)|,|;|:))((?:(?!%%INLINETOK_)[^$\n])*?[\\_^{}=](?:(?!%%INLINETOK_)[^$\n])*?)(?<!\s)\$/g,
    (_m, expr) => stash(`<span class="math-inline">${formatMathExpr(expr)}</span>`),
  );
  text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) =>
    stash(`<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`),
  );
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
  text = linkCitations(text, nodeIndex);
  for (let pass = 0; pass < 3 && text.includes("%%INLINETOK_"); pass += 1) {
    text = text.replace(/%%INLINETOK_(\d+)%%/g, (_m, idx) => tokens[Number(idx)] || "");
  }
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
    for (const sid of dec.rationale_ids || dec.supported_by || []) link(dec.id, sid);
    for (const did of dec.depends_on || []) link(dec.id, did);
    for (const cid of dec.conditional_on || dec.depends_on_assumptions || []) {
      if (index.has(cid)) link(dec.id, cid);
    }
  }
  for (const cons of snap.constraints || []) {
    for (const sid of cons.bound_keys || cons.source_ids || []) {
      if (index.has(sid)) link(cons.id, sid);
    }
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
  if (state.detail && state.panelMode === "user") {
    renderUserPanel();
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
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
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

  if ($("user-provider") && d.provider) $("user-provider").value = d.provider;
  if ($("user-model") && d.model) $("user-model").value = d.model;
  if ($("user-profile") && d.profile) $("user-profile").value = d.profile;
  if ($("user-workspace") && d.workspace_root) $("user-workspace").value = d.workspace_root;
  if ($("user-web-search")) $("user-web-search").checked = Boolean(d.enable_web_search);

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
  renderUserRecentRuns();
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
    state.scadgKind = "all";
    state.scadgStatus = "all";
    state.scadgSearch = "";
    if ($("scadg-kind-filter")) $("scadg-kind-filter").value = "all";
    if ($("scadg-status-filter")) $("scadg-status-filter").value = "all";
    if ($("scadg-search")) $("scadg-search").value = "";
  }
  closeAllDrawers();
  renderRunConcourse();
  renderUserRecentRuns();
  await loadRunDetail(runId, { animateFlap: switched });
  attachSseIfActive();
  syncUrlState();
}

function renderActiveView() {
  if (state.activeView === "verdict") renderVerdictView();
  else if (state.activeView === "dag") renderDagView();
  else if (state.activeView === "scadg") renderScadgView();
  else if (state.activeView === "comms") renderCommsView();
  else if (state.activeView === "rework") renderReworkView();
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
    renderActiveView();
    renderInspector();
    renderUserPanel();
  } catch (err) {
    if (err?.status === 404) closeSse();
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
  if (state.liveClockTimer) {
    clearInterval(state.liveClockTimer);
    state.liveClockTimer = null;
  }
  if (state.livePollTimer) {
    clearInterval(state.livePollTimer);
    state.livePollTimer = null;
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
      if (isTerminal || !isRunActive(state.detail?.status?.state)) {
        closeSse();
        const latestVer = state.detail?.snapshot?.version ?? 0;
        const latestState = state.detail?.status?.state || "COMPLETED";
        updateSseBadge("synced", `V${latestVer} · ${latestState}`);
      }
    }, 180);
  };

  es.addEventListener("snapshot_sync", (ev) => {
    try {
      const msg = JSON.parse(ev.data || "{}");
      const syncStatus = msg?.payload?.status;
      const syncVer = Number(msg?.payload?.snapshot_version ?? 0);
      const curVer = Number(state.detail?.snapshot?.version ?? 0);
      if (syncStatus?.state && !isRunActive(syncStatus.state)) {
        scheduleRefresh(true);
      } else if (syncVer > curVer) {
        scheduleRefresh(false);
      }
    } catch {
      // ignore malformed snapshot_sync payloads
    }
  });

  for (const evType of LIVE_SSE_EVENTS) {
    es.addEventListener(evType, () => {
      const terminal = TERMINAL_SSE_EVENTS.has(evType);
      updateSseBadge("live", `LIVE · ${evType.toUpperCase()}`);
      scheduleRefresh(terminal);
    });
  }

  state.liveClockTimer = setInterval(() => {
    const el = $("live-elapsed");
    const st = state.detail?.status;
    if (!el || !st || !isRunActive(st.state)) return;
    const sec = st.started_at ? Math.max(0, Math.floor((Date.now() - Date.parse(st.started_at)) / 1000)) : 0;
    el.textContent = `${formatLatency(sec)} elapsed`;
  }, 1000);

  state.livePollTimer = setInterval(() => {
    if (state.activeRunId !== runId || !isRunActive(state.detail?.status?.state)) {
      closeSse();
      return;
    }
    scheduleRefresh(false);
  }, 4000);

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
  renderUserPanel();
  updateSseBadge("synced", "NO RUNS");
}

function syncDeleteButtonState() {
  const btn = $("btn-delete-run");
  const lbl = $("btn-delete-run-label");
  if (!btn || !lbl) return;
  const rid = state.activeRunId;
  btn.disabled = !rid;
  const confirming = Boolean(rid && state.pendingDeleteRunId === rid);
  btn.classList.toggle("confirming", confirming);
  lbl.textContent = confirming ? "Confirm Delete?" : "Delete";
}

async function handleDeleteRunClick(runId) {
  if (!runId) return;
  if (state.pendingDeleteRunId !== runId) {
    state.pendingDeleteRunId = runId;
    if (state.pendingDeleteTimer) clearTimeout(state.pendingDeleteTimer);
    state.pendingDeleteTimer = setTimeout(() => {
      if (state.pendingDeleteRunId === runId) {
        state.pendingDeleteRunId = null;
        renderRunConcourse();
        syncDeleteButtonState();
      }
    }, 3500);
    renderRunConcourse();
    syncDeleteButtonState();
    return;
  }

  state.pendingDeleteRunId = null;
  if (state.pendingDeleteTimer) {
    clearTimeout(state.pendingDeleteTimer);
    state.pendingDeleteTimer = null;
  }
  try {
    if (state.activeRunId === runId) closeSse();
    await apiJson(`/api/runs/${encodeURIComponent(runId)}`, { method: "DELETE" });
    state.runs = state.runs.filter((r) => r.run_id !== runId);
    assignGateCodes(state.runs);
    if (state.activeRunId === runId) {
      state.activeRunId = null;
      state.detail = null;
    }
    renderRunConcourse();
    populateCompareSelects();
    if (state.runs.length > 0 && !state.activeRunId) {
      await selectRun(state.runs[0].run_id);
    } else if (state.runs.length === 0) {
      renderEmptyState();
    }
    syncDeleteButtonState();
    showToast(`Deleted run ${runId}`);
  } catch (err) {
    syncDeleteButtonState();
    showToast(`Delete failed: ${err.message}`);
  }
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
      const confirming = state.pendingDeleteRunId === rid;
      return `
        <li class="run-list-item">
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
          <button
            type="button"
            class="btn-run-delete${confirming ? " confirming" : ""}"
            data-delete-run="${escapeHtml(rid)}"
            aria-label="${confirming ? `Confirm delete run ${escapeHtml(rid)}` : `Delete run ${escapeHtml(rid)}`}"
            title="${confirming ? "Click again to permanently delete this run" : "Delete run"}"
          >
            ${confirming ? "<span>Confirm</span>" : '<svg class="ic ic-xs" aria-hidden="true"><use href="#ic-trash"/></svg>'}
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
  if (state.panelMode === "user") {
    $("header-run-title").textContent = "Chain of Command";
    $("header-run-title").title = "Chain of Command — Verified Multi-Agent Workspace";
    $("header-run-meta").textContent = "Ask a question · Watch the live verification roadmap unfold step by step";
    const cancelBtn = $("btn-cancel-run");
    if (cancelBtn) {
      const running = isRunActive(state.detail?.status?.state);
      if (running && state.capabilities.can_cancel) cancelBtn.removeAttribute("hidden");
      else cancelBtn.setAttribute("hidden", "");
    }
    return;
  }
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

  const tasks = snap.tasks || [];
  const verifiedTasks = tasks.filter((t) => t.status === "VERIFIED").length;
  const hasPartialTasks = tasks.some((t) => t.status === "FAILED" || t.status === "BACKED_OFF");
  const isBaselineRawTool =
    String(status.run_type || "").toLowerCase() === "baseline" &&
    /^\s*(?:```(?:json)?\s*)?\{\s*"(?:tool|tool_calls)"\s*:/.test(detail.final_answer || "");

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
  } else if (isBaselineRawTool) {
    pill.classList.add("is-fault");
    pillText.textContent = "MALFORMED TOOL OUTPUT";
  } else if (audit && (audit.unbacked_figures_count > 0 || audit.unverified_urls_count > 0)) {
    pill.classList.add("is-warn");
    pillText.textContent = `${audit.unbacked_figures_count} UNBACKED`;
  } else if (hasPartialTasks) {
    pill.classList.add("is-warn");
    pillText.textContent = `PARTIAL (${verifiedTasks}/${tasks.length}) · 0 UNBACKED`;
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
  } else if (isBaselineRawTool) {
    setStage("stage-verdict-val", "stage-verdict-sub", "Raw Tool JSON", "Baseline failed to finalize prose", "state-fault");
  } else if (audit) {
    const clean = audit.unbacked_figures_count === 0 && audit.unverified_urls_count === 0;
    const figN = audit.extracted_figures_count;
    if (clean && hasPartialTasks) {
      setStage(
        "stage-verdict-val",
        "stage-verdict-sub",
        `Partial (${verifiedTasks}/${tasks.length})`,
        `${figN} figure${figN === 1 ? "" : "s"} audited · 0 unbacked`,
        "state-warn",
      );
    } else {
      setStage(
        "stage-verdict-val",
        "stage-verdict-sub",
        clean ? "0 Unbacked" : `${audit.unbacked_figures_count} Unbacked`,
        `${figN} figure${figN === 1 ? "" : "s"} audited`,
        clean ? "state-verified" : "state-fault",
      );
    }
  } else {
    setStage("stage-verdict-val", "stage-verdict-sub", runState, "No final prose emitted", "state-muted");
  }

  // Error, Cancelled, or Malformed Baseline Output Alert Banner
  const alertEl = $("run-alert-banner");
  if (runState === "FAILED" || runState === "CANCELLED" || isBaselineRawTool) {
    alertEl.className = `alert-band ${runState === "CANCELLED" ? "alert-warn" : "alert-error"}`;
    const alertLabel = isBaselineRawTool ? "MALFORMED TOOL OUTPUT" : runState;
    const alertMsg = isBaselineRawTool
      ? "Single-Agent Baseline emitted raw unparsed tool-call JSON instead of a finished answer."
      : status.error || "Run did not finish cleanly.";
    alertEl.innerHTML = `
      <div>
        <strong>${escapeHtml(alertLabel)}:</strong> ${escapeHtml(alertMsg)}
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
    const elapsedSec = status.started_at
      ? Math.max(0, Math.floor((Date.now() - Date.parse(status.started_at)) / 1000))
      : 0;
    const tail = (detail.events || []).slice(-6).reverse();
    liveBoard.innerHTML = `
      <div class="flap-header">
        <span>LIVE EXECUTION · ${escapeHtml(status.state)} (${escapeHtml(status.phase || "running")}) · <span id="live-elapsed">${escapeHtml(formatLatency(elapsedSec))} elapsed</span></span>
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
    const plannedTasks = snap.tasks || [];
    if (plannedTasks.length > 0) {
      mdEl.innerHTML = `<p class="state-muted">Compiled ${plannedTasks.length} DAG task${plannedTasks.length === 1 ? "" : "s"} — executing and verifying:</p><ul>${plannedTasks
        .map(
          (t) =>
            `<li><strong>${escapeHtml(t.task_id)}</strong> (${escapeHtml(t.status || "PENDING")}${t.depends_on?.length ? ` · after ${escapeHtml(t.depends_on.join(", "))}` : ""}): ${escapeHtml(t.title || t.objective || "")}</li>`,
        )
        .join("")}</ul>`;
    } else {
      mdEl.innerHTML =
        '<p class="state-muted">Lead Architect is extracting @P prompt facts, hard invariants, and checking whether to split into parallel DAG tasks. Compiled tasks will appear here as soon as planning completes.</p>';
    }
  } else {
    mdEl.innerHTML =
      '<div class="empty-bay"><p class="empty-lead">No final synthesized answer was recorded for this run. Inspect the DAG Corridors or Runtime Event Telemetry to trace where execution halted.</p></div>';
  }

  // Bottom Grounded Quantities & Evidence quick-anchor bar (active figures + deduplicated evidence)
  const bar = $("verdict-figures-bar");
  const chipList = $("verdict-figures-list");
  const inactiveStatuses = new Set(["REJECTED", "SUPERSEDED", "STALE", "DISPUTED"]);
  const allFigs = snap.figures || [];
  const activeFigs = allFigs.filter((f) => !inactiveStatuses.has(String(f.status || "").toUpperCase()));
  const chosenFigs = activeFigs.length > 0 ? activeFigs : allFigs;

  const seenEvKeys = new Set();
  const dedupedEv = [];
  for (const e of snap.evidence || []) {
    const locKey = `${e.source_type || ""}::${e.locator || e.url || e.id}`;
    if (e.locator && seenEvKeys.has(locKey)) continue;
    seenEvKeys.add(locKey);
    dedupedEv.push(e);
  }

  const anchors = [
    ...chosenFigs.map((f) => ({
      id: f.id,
      label: `${f.raw_text || f.value} ${f.metric || ""}`.trim(),
      tag: f.origin || "FIGURE",
    })),
    ...dedupedEv.map((e) => ({
      id: e.id,
      label: e.locator || e.source_type,
      tag: e.source_type,
    })),
  ];

  if (anchors.length > 0) {
    chipList.innerHTML = anchors
      .map((a) => {
        const cleanLbl = a.label.replace(/\s+/g, " ").trim();
        const shortLbl = cleanLbl.length > 42 ? `${cleanLbl.slice(0, 41).trimEnd()}…` : cleanLbl;
        return `
          <button type="button" class="anchor-btn" data-inspect-id="${escapeHtml(a.id)}" title="${escapeHtml(cleanLbl)}">
            <code>@${escapeHtml(a.id)}</code>
            <span>${escapeHtml(shortLbl)}</span>
            <span class="badge">${escapeHtml(a.tag)}</span>
          </button>`;
      })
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
  const boxH = 100;
  const colGap = 48;
  const rowGap = 14;
  const padX = 16;
  const padY = 28;

  const maxRows = Math.max(...sortedWaveKeys.map((w) => waves.get(w).length), 1);
  const svgW = Math.max(640, padX * 2 + sortedWaveKeys.length * boxW + (sortedWaveKeys.length - 1) * colGap);
  const svgH = Math.max(200, padY + maxRows * boxH + (maxRows - 1) * rowGap + 18);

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
  svg.style.maxWidth = `${Math.round(svgW * 1.15)}px`;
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
  if (entry.kind === "decision") {
    const conds = Array.isArray(r.conditional_on)
      ? r.conditional_on.join(", ")
      : r.condition || "";
    return `${r.action || r.recommendation || ""}${conds ? ` [conditional: ${conds}]` : ""}`;
  }
  if (entry.kind === "constraint") {
    const desc = r.description || r.rule || "";
    const expr = r.expression_py || "";
    return expr ? `${desc} (${expr})` : desc;
  }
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
  if (typeof p.detail === "string" && p.detail) {
    const prefix = p.mode ? `${p.mode} (${p.workspace_files ?? 0} files) — ` : "";
    return `${prefix}${p.detail}`;
  }
  if (Array.isArray(p.tasks) && p.tasks.length > 0) {
    const kind = p.decomposable ? "Parallel DAG" : "Unified task";
    const inv = p.invariants ? `, ${p.invariants} invariants` : "";
    const why = p.rationale ? ` — ${p.rationale}` : "";
    return `${kind} (${p.tasks.length}${inv}): ${p.tasks.join(" | ")}${why}`;
  }
  if (typeof p.phase === "string" && p.phase) return `phase=${p.phase}`;
  if (typeof p.rework_count === "number" && p.task_id) {
    return `task=${p.task_id} rework #${p.rework_count} (${p.ticket_count ?? 0} tickets)`;
  }
  if (Array.isArray(p.affected_tasks) && p.affected_tasks.length > 0) {
    return `ATMS invalidated ${p.affected_tasks.join(", ")} (wave ${p.wave ?? 1})`;
  }
  if (typeof p.reason === "string" && p.reason && p.task_id) {
    return `task=${p.task_id}: ${p.reason}`;
  }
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
                <span class="mono-meta">P${escapeHtml(m.priority ?? 0)} · ${escapeHtml(formatShortTime(m.created_at || m.timestamp))}</span>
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
            const rawTitle = (r.prompt_preview || r.run_id).replace(/\s+/g, " ").trim();
            const shortTitle = rawTitle.length > 52 ? `${rawTitle.slice(0, 51).trimEnd()}…` : rawTitle;
            const label = `[${gate}] ${shortTitle}${r.model ? ` · ${r.model}` : ""}`;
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

  const prevSeed = state.compareData?.seed;
  state.compareData = null;
  state.compareRevealed = false;
  state.compareVote = null;
  if (state.activeView === "compare") syncCompareHeader();

  try {
    const seedParam = freshSeed ? "random" : String(prevSeed || "random");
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
  syncCompareHeader();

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

  const wasRawOpen = Boolean(bodyEl.querySelector(".raw-json-details")?.open);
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
  } else if (entry.kind === "evidence") {
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv"><span class="plate-kv-label">Source Type</span><span class="plate-kv-val">${escapeHtml(r.source_type || "EVIDENCE")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Owner</span><span class="plate-kv-val">${escapeHtml(r.owner_agent || "system")}</span></div>
        <div class="plate-kv plate-kv-wide"><span class="plate-kv-label">Locator</span><span class="plate-kv-val">${escapeHtml(r.locator || "--")}</span></div>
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
    const conds = Array.isArray(r.conditional_on)
      ? r.conditional_on
      : r.condition
        ? [r.condition]
        : [];
    blocks.push(`
      <h3 class="plate-section-title">Decision Action</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.action || r.recommendation || "")}</span></div>
      ${conds.length > 0 ? `<h3 class="plate-section-title">Conditional On</h3><div class="plate-kv"><span class="plate-kv-val">${escapeHtml(conds.join(", "))}</span></div>` : ""}
    `);
  } else if (entry.kind === "constraint") {
    const boundKeys = Array.isArray(r.bound_keys) ? r.bound_keys : [];
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv"><span class="plate-kv-label">Owner</span><span class="plate-kv-val">${escapeHtml(r.owner_agent || "lead")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Bound Keys</span><span class="plate-kv-val">${escapeHtml(boundKeys.join(", ") || "--")}</span></div>
      </div>
      <h3 class="plate-section-title">Constraint Description</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.description || r.rule || "")}</span></div>
      ${r.expression_py ? `<h3 class="plate-section-title">Executable Expression</h3><pre class="plate-code">${escapeHtml(r.expression_py)}</pre>` : ""}
    `);
  } else if (entry.kind === "task") {
    const taskFailEvt = (state.detail?.events || [])
      .slice()
      .reverse()
      .find((ev) => (ev.type || ev.event_type) === "task_failed" && ev.payload?.task_id === entry.id);
    const failReason =
      taskFailEvt?.payload?.reason ||
      (entry.status === "FAILED"
        ? (r.rework_count ?? 0) === 0
          ? "Task never started (0 rework cycles) — likely skipped because the run's time or LLM-call budget ran out before its wave began."
          : "Task ended in FAILED state before verification completed."
        : "");
    blocks.push(`
      <div class="plate-kv-grid">
        <div class="plate-kv plate-kv-wide"><span class="plate-kv-label">Meta-Skill</span><span class="plate-kv-val">${escapeHtml(r.meta_skill || "--")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Assigned Agent</span><span class="plate-kv-val">${escapeHtml(r.assigned_agent || "--")}</span></div>
        <div class="plate-kv"><span class="plate-kv-label">Rework Cycles</span><span class="plate-kv-val">${escapeHtml(r.rework_count ?? 0)}</span></div>
        <div class="plate-kv plate-kv-wide"><span class="plate-kv-label">Depends On</span><span class="plate-kv-val">${escapeHtml((r.depends_on || []).join(", ") || "None")}</span></div>
      </div>
      ${
        failReason
          ? `<h3 class="plate-section-title">Failure Reason</h3><div class="plate-kv" style="border-color:var(--sig-fault);"><span class="plate-kv-val" style="font-weight:600;font-size:13px;color:var(--sig-fault);">${escapeHtml(failReason)}</span></div>`
          : ""
      }
      <h3 class="plate-section-title">Objective</h3>
      <div class="plate-kv"><span class="plate-kv-val" style="font-weight:500;">${escapeHtml(r.objective || r.title || "")}</span></div>
    `);
  }

  const nodeRejections = (state.detail?.snapshot?.rejections || []).filter(
    (t) => t.target_node_id === entry.id,
  );
  if (nodeRejections.length > 0) {
    blocks.push(`
      <div>
        <h3 class="plate-section-title">Gate Rejection Reasons (${nodeRejections.length})</h3>
        ${nodeRejections
          .map(
            (t) => `
              <div class="plate-kv" style="margin-bottom:6px;border-color:var(--sig-fault);">
                <span class="plate-kv-label" style="color:var(--sig-fault);">${escapeHtml(t.defect_class || "DEFECT")} · ${escapeHtml(t.auditor_name || "gate")}</span>
                <span class="plate-kv-val" style="font-weight:500;font-size:13px;">${escapeHtml(t.concrete_evidence || "")}</span>
              </div>`,
          )
          .join("")}
      </div>
    `);
  } else if (entry.kind !== "task" && entry.status === "REJECTED") {
    blocks.push(`
      <div>
        <h3 class="plate-section-title">Rejection Context</h3>
        <div class="plate-kv" style="border-color:var(--sig-warn);">
          <span class="plate-kv-val" style="font-weight:500;font-size:13px;">No gate ticket targeted @${escapeHtml(entry.id)} directly — this draft node was rolled back to REJECTED when its owner task entered rework or back-off.</span>
        </div>
      </div>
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
    <details class="raw-json-details"${wasRawOpen ? " open" : ""}>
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
  if (state.detail && !isCompare) renderActiveView();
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

/* ---------- Dual-Panel Mode (User vs. Admin) & Behind-the-Scenes Roadmap ---------- */
const SKILL_LABELS = {
  quantitative_modeler: "Quantitative Modeler",
  constraint_verifier: "Constraint Verifier",
  tradeoff_architect: "Tradeoff Architect",
  evidence_extractor: "Evidence Extractor",
  adversarial_critic: "Adversarial Critic",
};

const SOURCE_LABELS = {
  PYTHON_SANDBOX: "Python Sandbox",
  Z3_SOLVER: "Z3 Logic Solver",
  FILE: "Workspace File",
  WEB_SEARCH: "Web Search",
  WEB_FETCH: "Web Fetch",
};

function humanizeSkill(skill) {
  const key = String(skill || "").trim().toLowerCase();
  if (SKILL_LABELS[key]) return SKILL_LABELS[key];
  return key
    ? key
        .split("_")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")
    : "Specialist";
}

function computeTaskWaves(tasks) {
  const byId = new Map((tasks || []).map((t) => [t.task_id, t]));
  const memo = new Map();
  const depthOf = (tid, seen = new Set()) => {
    if (memo.has(tid)) return memo.get(tid);
    if (seen.has(tid)) return 0;
    seen.add(tid);
    const t = byId.get(tid);
    const deps = (t?.depends_on || []).filter((d) => byId.has(d));
    const d = deps.length === 0 ? 0 : 1 + Math.max(...deps.map((x) => depthOf(x, new Set(seen))));
    memo.set(tid, d);
    return d;
  };
  const waves = new Map();
  for (const t of tasks || []) {
    const w = depthOf(t.task_id);
    if (!waves.has(w)) waves.set(w, []);
    waves.get(w).push(t);
  }
  return waves;
}

function switchPanelMode(mode, { persist = true, adminView = null } = {}) {
  const next = mode === "admin" ? "admin" : "user";
  state.panelMode = next;
  document.body.dataset.panel = next;

  if (persist) {
    try {
      window.localStorage.setItem("coc_observatory_panel", next);
    } catch {
      // ignore storage failures
    }
  }

  document.querySelectorAll(".panel-switch-btn").forEach((btn) => {
    const active = btn.dataset.panelMode === next;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });

  if (next === "admin") {
    state.userMesh?.stop();
    closeAllDrawers();
    if (adminView) {
      switchView(adminView);
    } else {
      syncWorkbenchLayout();
      if (state.detail) {
        renderHeaderAndStages({ animateFlap: false });
        renderActiveView();
        renderInspector();
      } else {
        renderEmptyState();
      }
    }
  } else {
    closeAllDrawers();
    renderHeaderAndStages({ animateFlap: false });
    renderUserRecentRuns();
    renderUserPanel();
    syncUserAmbientMesh();
  }
  syncUrlState();
}

function renderUserRecentRuns() {
  const wrap = $("user-recent-wrap");
  const list = $("user-recent-list");
  if (!wrap || !list) return;
  const nonFault = state.runs.filter((r) => !String(r.run_id || "").toLowerCase().startsWith("fault"));
  const faultRuns = state.runs.filter((r) => String(r.run_id || "").toLowerCase().startsWith("fault"));
  const visibleRuns = [...nonFault, ...faultRuns].slice(0, 6);
  if (visibleRuns.length === 0) {
    wrap.setAttribute("hidden", "");
    list.innerHTML = "";
    return;
  }
  wrap.removeAttribute("hidden");
  list.innerHTML = visibleRuns
    .map((r) => {
      const rid = String(r.run_id);
      const active = rid === state.activeRunId;
      const tone = statusTone(r.state);
      const gate = state.gateCodeByRun.get(rid) || "--";
      const label = (r.prompt_preview || rid).replace(/\s+/g, " ").trim();
      const short = label.length > 44 ? `${label.slice(0, 43).trimEnd()}…` : label;
      return `
        <button
          type="button"
          class="user-recent-chip${active ? " active" : ""}"
          data-user-pick-run="${escapeHtml(rid)}"
          title="${escapeHtml(label)}"
        >
          <span class="user-recent-dot dot-${escapeHtml(tone)}" aria-hidden="true"></span>
          <code>${escapeHtml(gate)}</code>
          <span class="user-recent-chip-text">${escapeHtml(short)}</span>
        </button>`;
    })
    .join("");
}

function renderRoadmapNodeGlyph(stageState, stepNum) {
  if (stageState === "done") {
    return '<svg class="ic ic-sm" aria-hidden="true"><use href="#ic-check"/></svg>';
  }
  if (stageState === "fault") {
    return '<svg class="ic ic-sm" aria-hidden="true"><use href="#ic-cross"/></svg>';
  }
  if (stageState === "warn") {
    return '<svg class="ic ic-sm" aria-hidden="true"><use href="#ic-loop"/></svg>';
  }
  return String(stepNum);
}

function buildUserRoadmapHtml(detail) {
  const status = detail.status || {};
  const snap = detail.snapshot || {};
  const events = detail.events || [];
  const messages = detail.messages || [];
  const audit = detail.prose_audit || null;

  const runState = String(status.state || "PENDING").toUpperCase();
  const isBaseline = String(status.run_type || "team").toLowerCase() === "baseline";
  const running = isRunActive(runState);
  const failed = runState === "FAILED" || runState === "CANCELLED";

  const tasks = snap.tasks || [];
  const promptFacts = (snap.prompt_facts || []).filter((p) => p.id !== "P0");
  const constraints = snap.constraints || [];
  const evidence = snap.evidence || [];
  const figures = snap.figures || [];
  const rejections = snap.rejections || [];
  const patches = snap.patches || [];
  const backups = detail.backups || [];

  // Count tool types used from real SCADG evidence or baseline tool events
  const toolCounts = new Map();
  for (const ev of evidence) {
    const label = SOURCE_LABELS[String(ev.source_type || "").toUpperCase()] || ev.source_type || "Tool";
    toolCounts.set(label, (toolCounts.get(label) || 0) + 1);
  }
  if (isBaseline && toolCounts.size === 0) {
    for (const ev of events) {
      if (ev.type === "baseline_tool_call") {
        const tname = String(ev.payload?.tool || "tool");
        toolCounts.set(tname, (toolCounts.get(tname) || 0) + 1);
      }
    }
  }
  const toolBadgesHtml = [...toolCounts.entries()]
    .map(([label, n]) => `<span class="roadmap-chip chip-live">${escapeHtml(label)} ×${n}</span>`)
    .join("");

  if (isBaseline) {
    const hasTools = toolCounts.size > 0 || evidence.length > 0;
    const hasAnswer = Boolean(detail.final_answer);
    const s1 = running && !hasTools && !hasAnswer ? "active" : "done";
    const s2 =
      hasAnswer || runState === "COMPLETED"
        ? "done"
        : running && hasTools
          ? "active"
          : failed
            ? "fault"
            : "pending";
    const s3 =
      hasAnswer && runState === "COMPLETED"
        ? "done"
        : failed
          ? "fault"
          : running && hasTools
            ? "active"
            : "pending";

    const stages = [
      {
        num: 1,
        state: s1,
        title: "Single-Agent Prompt Intake",
        badge: s1 === "done" ? "Ready" : "Starting…",
        desc: "Running the fair Single-Agent Baseline with direct access to workspace files and the Python sandbox.",
        extra: `<div class="roadmap-chips"><span class="roadmap-chip">Model: ${escapeHtml(status.model || "default")}</span><span class="roadmap-chip">${formatNumber(status.llm_calls)} LLM turn${status.llm_calls === 1 ? "" : "s"}</span></div>`,
      },
      {
        num: 2,
        state: s2,
        title: "Tool Execution Loop",
        badge: hasTools ? `${evidence.length || toolCounts.size} tool step${(evidence.length || toolCounts.size) === 1 ? "" : "s"}` : running ? "Working…" : "Direct answer",
        desc: hasTools
          ? "Executed sandbox scripts and file inspections inside a single ReAct loop (no peer review or verification gate)."
          : "Answered directly without invoking external tool calls.",
        extra: toolBadgesHtml ? `<div class="roadmap-chips">${toolBadgesHtml}</div>` : "",
      },
      {
        num: 3,
        state: s3,
        title: "Final Response & Symmetric Audit",
        badge:
          audit && audit.unbacked_figures_count === 0
            ? "0 Unbacked"
            : audit
              ? `${audit.unbacked_figures_count} Unbacked`
              : running
                ? "Writing…"
                : runState,
        desc: audit
          ? `Prose auditor checked ${audit.extracted_figures_count} figure${audit.extracted_figures_count === 1 ? "" : "s"} and found ${audit.unbacked_figures_count} unbacked number${audit.unbacked_figures_count === 1 ? "" : "s"}.`
          : running
            ? "Drafting final response…"
            : "Run completed.",
        extra:
          audit?.unbacked_figures?.length
            ? `<div class="roadmap-callout">Unbacked figures flagged by symmetric auditor: <strong>${escapeHtml(audit.unbacked_figures.join(", "))}</strong></div>`
            : "",
      },
    ];

    return stages
      .map(
        (st) => `
      <li class="roadmap-step is-${st.state}">
        <div class="roadmap-node">${renderRoadmapNodeGlyph(st.state, st.num)}</div>
        <div class="roadmap-body">
          <div class="roadmap-step-head">
            <h4 class="roadmap-step-title">${escapeHtml(st.title)}</h4>
            <span class="${st.state === "done" ? "badge badge-verified" : st.state === "active" ? "badge badge-live" : st.state === "fault" ? "badge badge-fault" : "badge"}">${escapeHtml(st.badge)}</span>
          </div>
          <p class="roadmap-step-desc">${escapeHtml(st.desc)}</p>
          ${st.extra || ""}
        </div>
      </li>`,
      )
      .join("");
  }

  // ---- Multi-Agent Team 4-Stage Behind-the-Scenes Roadmap ----
  const waves = computeTaskWaves(tasks);
  const waveCount = waves.size;
  const verifiedTasks = tasks.filter((t) => String(t.status || "").toUpperCase() === "VERIFIED").length;
  const activeTasks = tasks.filter((t) =>
    ["RUNNING", "REWORK"].includes(String(t.status || "").toUpperCase()),
  ).length;
  const hasPlan = tasks.length > 0 || promptFacts.length > 0;
  const allTasksSettled =
    tasks.length > 0 &&
    tasks.every((t) =>
      ["VERIFIED", "BACKED_OFF", "FAILED", "CANCELLED"].includes(String(t.status || "").toUpperCase()),
    );
  const hasAnswer = Boolean(detail.final_answer);

  // Stage 1: Planning & Locking Rules
  const s1State = hasPlan || !running ? (failed && !hasPlan ? "fault" : "done") : "active";
  const s1Badge =
    s1State === "fault"
      ? "Planning Failed"
      : s1State === "active"
        ? "Planning…"
        : tasks.length > 0
          ? `${tasks.length} Task${tasks.length === 1 ? "" : "s"} · ${waveCount} Wave${waveCount === 1 ? "" : "s"}`
          : "Facts Locked";
  const s1Desc =
    s1State === "fault"
      ? "Lead Architect could not complete planning (check your model API key or provider settings in Model & Options)."
      : s1State === "active"
        ? "Lead Architect is analyzing your prompt, checking which work can run in parallel, and locking immutable facts and constraints."
        : tasks.length > 1
          ? `Lead Architect split your prompt into ${tasks.length} scoped specialist tasks across ${waveCount} execution wave${waveCount === 1 ? "" : "s"}, locking ${promptFacts.length} prompt fact${promptFacts.length === 1 ? "" : "s"} and ${constraints.length} hard rule${constraints.length === 1 ? "" : "s"}.`
          : `Lead Architect kept this prompt unified (${tasks.length || 1} focused track) and locked ${promptFacts.length} prompt fact${promptFacts.length === 1 ? "" : "s"} and ${constraints.length} constraint${constraints.length === 1 ? "" : "s"}.`;

  const lockedChips = [
    ...promptFacts.slice(0, 3).map((pf) => {
      const q = String(pf.quote || "").trim();
      const short = q.length > 62 ? `${q.slice(0, 61).trimEnd()}…` : q;
      return `<span class="roadmap-chip" title="${escapeHtml(q)}"><strong>@${escapeHtml(pf.id)}</strong> ${escapeHtml(short)}</span>`;
    }),
    ...constraints.slice(0, 2).map(
      (c) =>
        `<span class="roadmap-chip chip-verified"><strong>Rule @${escapeHtml(c.id)}:</strong> ${escapeHtml(c.expression_py || c.description || "")}</span>`,
    ),
  ].join("");

  // Stage 2: Specialist Execution & Offline Tools
  let s2State = "pending";
  if (allTasksSettled || hasAnswer || runState === "COMPLETED") s2State = "done";
  else if (failed) s2State = hasPlan ? "fault" : "pending";
  else if (hasPlan || runState === "RUNNING" || activeTasks > 0) s2State = "active";

  const s2Badge =
    s2State === "active"
      ? activeTasks > 0
        ? `${activeTasks} Running`
        : "Executing…"
      : tasks.length > 0
        ? `${verifiedTasks}/${tasks.length} Verified`
        : evidence.length > 0
          ? `${evidence.length} Proofs`
          : "Waiting";

  const s2Desc =
    s2State === "pending"
      ? "Specialists will spin up automatically once the Lead Architect finishes planning."
      : s2State === "active"
        ? "Specialists are running in parallel, executing Python/Z3 calculations in the isolated offline sandbox and reading workspace files."
        : `Specialists finished ${verifiedTasks} of ${tasks.length} task${tasks.length === 1 ? "" : "s"}, producing ${evidence.length} hashed tool proof${evidence.length === 1 ? "" : "s"} and ${figures.length} tracked figure${figures.length === 1 ? "" : "s"}.`;

  const taskCardsHtml =
    tasks.length > 0
      ? `<div class="roadmap-task-grid">${[...waves.entries()]
          .sort((a, b) => a[0] - b[0])
          .flatMap(([waveIdx, list]) =>
            list.map((t) => {
              const tst = String(t.status || "PENDING").toUpperCase();
              const tone = statusTone(tst);
              const friendlyStatus =
                tst === "VERIFIED"
                  ? t.rework_count > 0
                    ? `Verified (${t.rework_count} rework)`
                    : "Verified"
                  : tst === "RUNNING"
                    ? "Working…"
                    : tst === "REWORK"
                      ? "Auto-Fixing…"
                      : tst === "BACKED_OFF"
                        ? "Backed Off"
                        : tst;
              return `
                <div class="roadmap-task-card task-${escapeHtml(tone)}">
                  <div class="roadmap-task-top">
                    <span class="roadmap-task-id">WAVE ${waveIdx + 1} · ${escapeHtml(t.task_id)}</span>
                    <span class="${badgeClassForStatus(tst)}">${escapeHtml(friendlyStatus)}</span>
                  </div>
                  <div class="roadmap-task-title">${escapeHtml(t.title || t.objective || t.task_id)}</div>
                  <div class="roadmap-task-meta">${escapeHtml(humanizeSkill(t.meta_skill))}${t.owner_globs?.length ? ` · Files: ${escapeHtml(t.owner_globs.join(", "))}` : ""}</div>
                </div>`;
            }),
          )
          .join("")}</div>`
      : "";

  const peerHighlights = messages
    .filter((m) => String(m.intent || "").toUpperCase() !== "REWORK_TICKET")
    .slice(0, 2)
    .map((m) => {
      const txt = String(m.payload || "").trim();
      const short = txt.length > 130 ? `${txt.slice(0, 129).trimEnd()}…` : txt;
      return `<div class="roadmap-callout callout-info"><strong>Peer Handoff (${escapeHtml(m.from_agent)} → ${escapeHtml(m.to_agent)}):</strong> ${escapeHtml(short)}</div>`;
    })
    .join("");

  // Stage 3: Two-Stage Verification Gate & Safe Edits
  let s3State = "pending";
  if (hasAnswer || runState === "COMPLETED") s3State = rejections.length > 0 && failed ? "warn" : "done";
  else if (runState === "AUDITING" || rejections.length > 0) s3State = running ? "active" : failed ? "fault" : "done";
  else if (allTasksSettled) s3State = "done";

  const appliedPatches = patches.filter((p) => p.applied);
  const s3Badge =
    s3State === "pending"
      ? "Waiting"
      : s3State === "active"
        ? "Auditing…"
        : rejections.length > 0
          ? `${rejections.length} Caught & Fixed`
          : "Passed Cleanly";

  const s3Desc =
    s3State === "pending"
      ? "Pure-code Stage 3A and 3 persuasion-stripped blind auditors will inspect every number, unit, URL, and patch before finalizing."
      : rejections.length > 0
        ? `Pure-code Stage 3A caught ${rejections.length} unbacked defect${rejections.length === 1 ? "" : "s"} and triggered bounded rework so zero bad numbers leaked into your answer.`
        : "Every figure, unit, constraint, and claim passed pure-code math replay and blind audit review on the first pass.";

  const rejCallouts = rejections
    .slice(0, 2)
    .map((r) => {
      const ev = String(r.concrete_evidence || "").trim();
      const short = ev.length > 150 ? `${ev.slice(0, 149).trimEnd()}…` : ev;
      return `<div class="roadmap-callout"><strong>Caught by ${escapeHtml(r.auditor_name || "Stage 3A")}:</strong> ${escapeHtml(short)}</div>`;
    })
    .join("");

  const patchCallout =
    appliedPatches.length > 0
      ? `<div class="roadmap-callout callout-ok"><strong>Safe Workspace Update:</strong> Applied verified patch to ${appliedPatches
          .map((p) => `<code>${escapeHtml(p.relative_path)}</code>`)
          .join(", ")}${backups.length > 0 ? " · Automatic pre-edit backup saved for rollback." : "."}</div>`
      : "";

  // Stage 4: Clean Verified Answer
  let s4State = "pending";
  if (hasAnswer && !running) s4State = audit && audit.unbacked_figures_count > 0 ? "warn" : "done";
  else if (failed) s4State = "fault";
  else if (runState === "SYNTHESIZING" || (running && allTasksSettled)) s4State = "active";

  const s4Badge =
    s4State === "pending"
      ? "Waiting"
      : s4State === "active"
        ? "Synthesizing…"
        : failed
          ? runState
          : audit && audit.unbacked_figures_count === 0
            ? "0 Unbacked · Verified"
            : audit
              ? `${audit.unbacked_figures_count} Unbacked`
              : "Ready";

  const s4Desc =
    s4State === "pending"
      ? "Once all tasks pass verification, the Synthesizer compiles one clean single-voice answer."
      : s4State === "active"
        ? "Compiling one clean answer from verified SCADG nodes only and running the final Post-Synthesis Diff check…"
        : failed
          ? status.error || "Execution stopped before finalizing an answer."
          : audit
            ? `Final answer compiled from verified facts only: ${audit.extracted_figures_count} figure${audit.extracted_figures_count === 1 ? "" : "s"} audited, ${audit.unbacked_figures_count} unbacked, ${audit.assumption_markers} assumption${audit.assumption_markers === 1 ? "" : "s"}, ${audit.gap_markers} knowledge gap${audit.gap_markers === 1 ? "" : "s"}.`
            : "Verified single-voice answer is ready below.";

  const stages = [
    {
      num: 1,
      state: s1State,
      title: "1. Understand Prompt & Lock Rules",
      badge: s1Badge,
      desc: s1Desc,
      extra: lockedChips ? `<div class="roadmap-chips">${lockedChips}</div>` : "",
    },
    {
      num: 2,
      state: s2State,
      title: "2. Parallel Specialist Teamwork & Sandbox Tools",
      badge: s2Badge,
      desc: s2Desc,
      extra: `${toolBadgesHtml ? `<div class="roadmap-chips">${toolBadgesHtml}</div>` : ""}${taskCardsHtml}${peerHighlights ? `<div class="roadmap-callout-list">${peerHighlights}</div>` : ""}`,
    },
    {
      num: 3,
      state: s3State,
      title: "3. Pure-Code & Blind Audit Gate",
      badge: s3Badge,
      desc: s3Desc,
      extra:
        rejCallouts || patchCallout
          ? `<div class="roadmap-callout-list">${rejCallouts}${patchCallout}</div>`
          : "",
    },
    {
      num: 4,
      state: s4State,
      title: "4. Verified Single-Voice Answer",
      badge: s4Badge,
      desc: s4Desc,
      extra: "",
    },
  ];

  return stages
    .map(
      (st) => `
    <li class="roadmap-step is-${st.state}">
      <div class="roadmap-node">${renderRoadmapNodeGlyph(st.state, st.num)}</div>
      <div class="roadmap-body">
        <div class="roadmap-step-head">
          <h4 class="roadmap-step-title">${escapeHtml(st.title)}</h4>
          <span class="${st.state === "done" ? "badge badge-verified" : st.state === "active" ? "badge badge-live" : st.state === "warn" ? "badge badge-warn" : st.state === "fault" ? "badge badge-fault" : "badge"}">${escapeHtml(st.badge)}</span>
        </div>
        <p class="roadmap-step-desc">${escapeHtml(st.desc)}</p>
        ${st.extra || ""}
      </div>
    </li>`,
    )
    .join("");
}

function buildUserRoadStages(detail) {
  const status = detail.status || {};
  const snap = detail.snapshot || {};
  const events = detail.events || [];
  const messages = detail.messages || [];
  const audit = detail.prose_audit || null;

  const runState = String(status.state || "PENDING").toUpperCase();
  const isBaseline = String(status.run_type || "team").toLowerCase() === "baseline";
  const running = isRunActive(runState);
  const failed = runState === "FAILED" || runState === "CANCELLED";

  const tasks = snap.tasks || [];
  const promptFacts = (snap.prompt_facts || []).filter((p) => p.id !== "P0");
  const constraints = snap.constraints || [];
  const evidence = snap.evidence || [];
  const figures = snap.figures || [];
  const rejections = snap.rejections || [];
  const patches = snap.patches || [];
  const appliedPatches = patches.filter((p) => p.applied);
  const backups = detail.backups || [];

  // Tool summary badges
  const toolCounts = new Map();
  for (const ev of evidence) {
    const label = SOURCE_LABELS[String(ev.source_type || "").toUpperCase()] || ev.source_type || "Tool";
    toolCounts.set(label, (toolCounts.get(label) || 0) + 1);
  }
  if (isBaseline && toolCounts.size === 0) {
    for (const ev of events) {
      if (ev.type === "baseline_tool_call") {
        const tname = String(ev.payload?.tool || "tool");
        toolCounts.set(tname, (toolCounts.get(tname) || 0) + 1);
      }
    }
  }
  const toolBadgesHtml = [...toolCounts.entries()]
    .map(([label, n]) => `<span class="roadmap-chip chip-live">${escapeHtml(label)} ×${n}</span>`)
    .join("");

  const waves = computeTaskWaves(tasks);
  const waveCount = waves.size;
  const verifiedTasks = tasks.filter((t) => String(t.status || "").toUpperCase() === "VERIFIED").length;
  const activeTasks = tasks.filter((t) =>
    ["RUNNING", "REWORK"].includes(String(t.status || "").toUpperCase()),
  ).length;
  const hasPlan = tasks.length > 0 || promptFacts.length > 0;
  const allTasksSettled =
    tasks.length > 0 &&
    tasks.every((t) =>
      ["VERIFIED", "BACKED_OFF", "FAILED", "CANCELLED"].includes(String(t.status || "").toUpperCase()),
    );
  const hasAnswer = Boolean(detail.final_answer);

  // Pin 1: PLAN
  const p1State = hasPlan || !running ? (failed && !hasPlan ? "fault" : "done") : "active";
  const p1Stat =
    p1State === "fault"
      ? "Blocked"
      : p1State === "active"
        ? "Planning…"
        : isBaseline
          ? "Direct Intake"
          : `${tasks.length || 1} Task${(tasks.length || 1) === 1 ? "" : "s"} · ${waveCount || 1}W`;
  const lockedChips = [
    ...promptFacts.slice(0, 3).map((pf) => {
      const q = String(pf.quote || "").trim();
      const short = q.length > 64 ? `${q.slice(0, 63).trimEnd()}…` : q;
      return `<span class="roadmap-chip" title="${escapeHtml(q)}"><strong>@${escapeHtml(pf.id)}</strong> ${escapeHtml(short)}</span>`;
    }),
    ...constraints.slice(0, 2).map(
      (c) =>
        `<span class="roadmap-chip chip-verified"><strong>Rule @${escapeHtml(c.id)}:</strong> ${escapeHtml(c.expression_py || c.description || "")}</span>`,
    ),
  ].join("");

  // Pin 2: SPECIALISTS
  let p2State = "pending";
  if (isBaseline) {
    p2State = hasAnswer || runState === "COMPLETED" ? "done" : failed ? "fault" : running ? "active" : "pending";
  } else if (allTasksSettled || hasAnswer || runState === "COMPLETED") {
    p2State = "done";
  } else if (failed) {
    p2State = hasPlan ? "fault" : "pending";
  } else if (hasPlan || runState === "RUNNING" || activeTasks > 0) {
    p2State = "active";
  }
  const p2Stat = isBaseline
    ? `${status.llm_calls ?? 0} Turns`
    : p2State === "active"
      ? `${activeTasks || 1} Active`
      : tasks.length > 0
        ? `${verifiedTasks}/${tasks.length} Verified`
        : "Waiting";

  const taskCardsHtml =
    tasks.length > 0
      ? `<div class="roadmap-task-grid">${[...waves.entries()]
          .sort((a, b) => a[0] - b[0])
          .flatMap(([waveIdx, list]) =>
            list.map((t) => {
              const tst = String(t.status || "PENDING").toUpperCase();
              const tone = statusTone(tst);
              const friendlyStatus =
                tst === "VERIFIED"
                  ? t.rework_count > 0
                    ? `Verified (${t.rework_count} rework)`
                    : "Verified"
                  : tst === "RUNNING"
                    ? "Working…"
                    : tst === "REWORK"
                      ? "Auto-Fixing…"
                      : tst;
              return `
                <div class="roadmap-task-card task-${escapeHtml(tone)}">
                  <div class="roadmap-task-top">
                    <span class="roadmap-task-id">WAVE ${waveIdx + 1} · ${escapeHtml(t.task_id)}</span>
                    <span class="${badgeClassForStatus(tst)}">${escapeHtml(friendlyStatus)}</span>
                  </div>
                  <div class="roadmap-task-title">${escapeHtml(t.title || t.objective || t.task_id)}</div>
                  <div class="roadmap-task-meta">${escapeHtml(humanizeSkill(t.meta_skill))}${t.owner_globs?.length ? ` · Files: ${escapeHtml(t.owner_globs.join(", "))}` : ""}</div>
                </div>`;
            }),
          )
          .join("")}</div>`
      : "";
  const peerHighlights = messages
    .filter((m) => String(m.intent || "").toUpperCase() !== "REWORK_TICKET")
    .slice(0, 2)
    .map((m) => {
      const txt = String(m.payload || "").trim();
      const short = txt.length > 135 ? `${txt.slice(0, 134).trimEnd()}…` : txt;
      return `<div class="roadmap-callout callout-info"><strong>Peer Handoff (${escapeHtml(m.from_agent)} → ${escapeHtml(m.to_agent)}):</strong> ${escapeHtml(short)}</div>`;
    })
    .join("");

  // Pin 3: SANDBOX & PROOFS
  let p3State = "pending";
  if (evidence.length > 0 || figures.length > 0 || hasAnswer || runState === "COMPLETED") {
    p3State = running && !allTasksSettled ? "active" : "done";
  } else if (failed) {
    p3State = "pending";
  } else if (p2State === "active") {
    p3State = "active";
  }
  const p3Stat = `${evidence.length} Tools · ${figures.length} Figs`;
  const evSnippetsHtml = evidence
    .slice(0, 4)
    .map((ev) => {
      const lbl = SOURCE_LABELS[String(ev.source_type || "").toUpperCase()] || ev.source_type || "Proof";
      const out = String(ev.quote_or_stdout || "").replace(/\s+/g, " ").trim();
      const short = out.length > 70 ? `${out.slice(0, 69).trimEnd()}…` : out;
      return `<button type="button" class="roadmap-chip chip-live" data-cite-id="${escapeHtml(ev.id)}" title="Click to inspect full proof"><strong>@${escapeHtml(ev.id)}</strong> (${escapeHtml(lbl)}): ${escapeHtml(short || ev.locator || "verified")}</button>`;
    })
    .join("");

  // Pin 4: AUDIT GATE
  let p4State = "pending";
  if (hasAnswer || runState === "COMPLETED") {
    p4State = rejections.length > 0 && failed ? "warn" : "done";
  } else if (runState === "AUDITING" || rejections.length > 0) {
    p4State = running ? "active" : failed ? "fault" : "done";
  } else if (allTasksSettled) {
    p4State = "done";
  }
  const p4Stat = isBaseline
    ? "No Peer Gate"
    : p4State === "pending"
      ? "Waiting"
      : rejections.length > 0
        ? `${rejections.length} Caught & Fixed`
        : "Clean Pass";
  const rejCallouts = rejections
    .slice(0, 2)
    .map((r) => {
      const ev = String(r.concrete_evidence || "").trim();
      const short = ev.length > 155 ? `${ev.slice(0, 154).trimEnd()}…` : ev;
      return `<div class="roadmap-callout"><strong>Caught by ${escapeHtml(r.auditor_name || "Stage 3A")}:</strong> ${escapeHtml(short)}</div>`;
    })
    .join("");
  const patchCallout =
    appliedPatches.length > 0
      ? `<div class="roadmap-callout callout-ok"><strong>Safe Workspace Patch:</strong> Applied verified edit to ${appliedPatches
          .map((p) => `<code>${escapeHtml(p.relative_path)}</code>`)
          .join(", ")}${backups.length > 0 ? " · Automatic pre-edit rollback backup saved." : "."}</div>`
      : "";

  // Pin 5: VERIFIED ANSWER
  let p5State = "pending";
  if (hasAnswer && !running) {
    p5State = audit && audit.unbacked_figures_count > 0 ? "warn" : "done";
  } else if (failed) {
    p5State = "fault";
  } else if (runState === "SYNTHESIZING" || (running && allTasksSettled)) {
    p5State = "active";
  }
  const p5Stat =
    p5State === "pending"
      ? "Waiting"
      : p5State === "active"
        ? "Synthesizing…"
        : failed
          ? runState
          : audit && audit.unbacked_figures_count === 0
            ? "0 Unbacked"
            : audit
              ? `${audit.unbacked_figures_count} Unbacked`
              : "Ready";

  return [
    {
      pin: 1,
      short: "PLAN",
      color: "#f59e0b",
      badgeInk: "#09090b",
      state: p1State,
      stat: p1Stat,
      title: "Lead Architect · Plan & Lock Rules",
      desc:
        p1State === "fault"
          ? "Lead Architect could not complete planning (check your model API key or provider in Model & Options)."
          : isBaseline
            ? "Single-Agent Baseline takes the prompt directly without splitting into parallel tracks."
            : p1State === "active"
              ? "Lead Architect is analyzing your prompt, checking parallelizability, and locking immutable facts and constraints."
              : `Split into ${tasks.length || 1} specialist task${(tasks.length || 1) === 1 ? "" : "s"} across ${waveCount || 1} wave${(waveCount || 1) === 1 ? "" : "s"}, locking ${promptFacts.length} prompt fact${promptFacts.length === 1 ? "" : "s"} and ${constraints.length} hard rule${constraints.length === 1 ? "" : "s"}.`,
      extra: lockedChips ? `<div class="roadmap-chips">${lockedChips}</div>` : "",
    },
    {
      pin: 2,
      short: "SPECIALISTS",
      color: "#eab308",
      badgeInk: "#09090b",
      state: p2State,
      stat: p2Stat,
      title: isBaseline ? "Single-Agent ReAct Loop" : "Parallel DAG Specialists & P2P Handoffs",
      desc: isBaseline
        ? `Executed ${status.llm_calls ?? 0} sequential LLM turns inside a single context window.`
        : p2State === "pending"
          ? "Specialists launch automatically once the Lead Architect finishes compiling the task DAG."
          : `Specialists executed ${verifiedTasks}/${tasks.length || 1} task${(tasks.length || 1) === 1 ? "" : "s"} in isolated contexts with peer-to-peer handoffs.`,
      extra: `${taskCardsHtml}${peerHighlights ? `<div class="roadmap-callout-list">${peerHighlights}</div>` : ""}`,
    },
    {
      pin: 3,
      short: "SANDBOX",
      color: "#ea580c",
      badgeInk: "#fafafa",
      state: p3State,
      stat: p3Stat,
      title: "Locked Python / Z3 Sandbox & Hashed Proofs",
      desc:
        evidence.length > 0
          ? `Executed ${evidence.length} offline tool proof${evidence.length === 1 ? "" : "s"} and tracked ${figures.length} grounded figure${figures.length === 1 ? "" : "s"} inside the isolated sandbox. Click any proof pill below to view its exact script & output.`
          : "All numeric calculations and logic checks offload to the locked Python/SymPy/Z3 sandbox (zero mental math).",
      extra: `${toolBadgesHtml ? `<div class="roadmap-chips">${toolBadgesHtml}</div>` : ""}${evSnippetsHtml ? `<div class="roadmap-chips">${evSnippetsHtml}</div>` : ""}`,
    },
    {
      pin: 4,
      short: "AUDIT GATE",
      color: "#14b8a6",
      badgeInk: "#09090b",
      state: p4State,
      stat: p4Stat,
      title: "Two-Stage Verification & Bounded Auto-Fix",
      desc: isBaseline
        ? "Single-Agent Baseline skips multi-agent peer review; its final prose is scored symmetrically at Step 5."
        : rejections.length > 0
          ? `Pure-code Stage 3A caught ${rejections.length} unbacked defect${rejections.length === 1 ? "" : "s"} and forced surgical rework so zero bad numbers leaked into your answer.`
          : "Pure-code math replay (Stage 3A) + 3 persuasion-stripped blind auditors (Stage 3B) verified every figure, unit, and constraint cleanly.",
      extra:
        rejCallouts || patchCallout
          ? `<div class="roadmap-callout-list">${rejCallouts}${patchCallout}</div>`
          : "",
    },
    {
      pin: 5,
      short: "VERIFIED",
      color: "#10b981",
      badgeInk: "#09090b",
      state: p5State,
      stat: p5Stat,
      title: "Single-Voice Verified Answer",
      desc:
        failed
          ? status.error || "Execution stopped before finalizing an answer."
          : audit
            ? `Final answer audited: ${audit.extracted_figures_count} figure${audit.extracted_figures_count === 1 ? "" : "s"} checked, ${audit.unbacked_figures_count} unbacked, ${audit.assumption_markers} assumption${audit.assumption_markers === 1 ? "" : "s"}, ${audit.gap_markers} knowledge gap${audit.gap_markers === 1 ? "" : "s"}.`
            : p5State === "active"
              ? "Synthesizing one clean single-voice answer from verified SCADG nodes only…"
              : "Final verified answer is ready below.",
      extra:
        audit?.unbacked_figures?.length
          ? `<div class="roadmap-callout">Flagged unbacked figures: <strong>${escapeHtml(audit.unbacked_figures.join(", "))}</strong></div>`
          : "",
    },
  ];
}

function renderRoadPinGlyph(pinNum, cx, cy, strokeColor) {
  // Custom geometric vector icons inside each curved-road teardrop pin
  if (pinNum === 1) {
    // Blueprint / Plan grid
    return `<g stroke="${strokeColor}" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <rect x="${cx - 7}" y="${cy - 7}" width="6" height="6" rx="1"/>
      <rect x="${cx + 1.5}" y="${cy - 7}" width="5.5" height="6" rx="1"/>
      <rect x="${cx - 7}" y="${cy + 1.5}" width="14" height="5.5" rx="1"/>
    </g>`;
  }
  if (pinNum === 2) {
    // Parallel specialist DAG fork
    return `<g stroke="${strokeColor}" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="${cx - 6.5}" cy="${cy}" r="2.2" fill="${strokeColor}"/>
      <circle cx="${cx + 5.5}" cy="${cy - 5.5}" r="2.2" fill="${strokeColor}"/>
      <circle cx="${cx + 5.5}" cy="${cy + 5.5}" r="2.2" fill="${strokeColor}"/>
      <path d="M ${cx - 4.3} ${cy} C ${cx} ${cy}, ${cx} ${cy - 5.5}, ${cx + 3.3} ${cy - 5.5}"/>
      <path d="M ${cx - 4.3} ${cy} C ${cx} ${cy}, ${cx} ${cy + 5.5}, ${cx + 3.3} ${cy + 5.5}"/>
    </g>`;
  }
  if (pinNum === 3) {
    // Sandbox </> code brackets
    return `<g stroke="${strokeColor}" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M ${cx - 4.5} ${cy - 4.5} L ${cx - 8.5} ${cy} L ${cx - 4.5} ${cy + 4.5}"/>
      <path d="M ${cx + 4.5} ${cy - 4.5} L ${cx + 8.5} ${cy} L ${cx + 4.5} ${cy + 4.5}"/>
      <path d="M ${cx + 1.5} ${cy - 6} L ${cx - 1.5} ${cy + 6}"/>
    </g>`;
  }
  if (pinNum === 4) {
    // Blind Audit Shield
    return `<g stroke="${strokeColor}" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M ${cx} ${cy - 7.5} L ${cx + 6.8} ${cy - 4.5} L ${cx + 6.2} ${cy + 1.8} C ${cx + 5.7} ${cy + 5.4}, ${cx + 2.6} ${cy + 7.4}, ${cx} ${cy + 8.4} C ${cx - 2.6} ${cy + 7.4}, ${cx - 5.7} ${cy + 5.4}, ${cx - 6.2} ${cy + 1.8} L ${cx - 6.8} ${cy - 4.5} Z"/>
      <path d="M ${cx - 2.8} ${cy + 0.3} L ${cx - 0.6} ${cy + 2.5} L ${cx + 3.4} ${cy - 2.1}"/>
    </g>`;
  }
  // Pin 5: Verified Seal Check
  return `<g stroke="${strokeColor}" stroke-width="2.3" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <path d="M ${cx - 5.8} ${cy + 0.4} L ${cx - 1.4} ${cy + 4.8} L ${cx + 6.4} ${cy - 4.2}"/>
  </g>`;
}

function renderUserRolloutRoad(detail) {
  const canvas = $("user-road-canvas");
  const deck = $("user-road-detail");
  const pillEl = $("user-road-pill");
  if (!canvas || !deck) return;

  const stages = buildUserRoadStages(detail);
  const status = detail.status || {};
  const runState = String(status.state || "PENDING").toUpperCase();
  const running = isRunActive(runState);
  const failed = runState === "FAILED" || runState === "CANCELLED";

  if (pillEl) {
    pillEl.classList.remove("is-live", "is-fault");
    if (running) {
      pillEl.classList.add("is-live");
      pillEl.textContent = `● LIVE · ${Math.round((status.progress || 0) * 100)}%`;
    } else if (failed) {
      pillEl.classList.add("is-fault");
      pillEl.textContent = `✕ ${runState}`;
    } else {
      const unb = detail.prose_audit?.unbacked_figures_count;
      pillEl.textContent =
        unb === 0 ? "✓ VERIFIED · 0 UNBACKED" : unb > 0 ? `⚠ ${unb} UNBACKED` : "✓ PIPELINE COMPLETE";
    }
  }

  // Auto-select active live pin (or Pin 2 / Pin 4 if user hasn't clicked a pin yet)
  const activeStage = stages.find((s) => s.state === "active") || stages.find((s) => s.state === "fault");
  if (running && activeStage) {
    state.userRoadPin = activeStage.pin;
  } else if (!state.userRoadPin || state.userRoadPin < 1 || state.userRoadPin > 5) {
    state.userRoadPin = activeStage ? activeStage.pin : 2;
  }

  // Exact peak/valley coordinates matching the curved sinusoidal road
  const coords = [
    { x: 125, y: 112 }, // Peak 1
    { x: 320, y: 196 }, // Valley 1
    { x: 520, y: 112 }, // Peak 2
    { x: 720, y: 196 }, // Valley 2
    { x: 915, y: 112 }, // Peak 3
  ];

  const isLight = state.theme === "light";
  const roadStroke = isLight ? "#18181b" : "#11131b";
  const roadEdge = isLight ? "#3f3f46" : "#272b3a";
  const labelInk = isLight ? "#09090b" : "#fafafa";
  const subInk = isLight ? "#52525b" : "#a1a1aa";
  const pinCoreBg = isLight ? "#ffffff" : "#0b0d14";

  const roadPath =
    "M 28 178 C 60 132, 88 112, 125 112 C 195 112, 250 196, 320 196 C 390 196, 450 112, 520 112 C 590 112, 650 196, 720 196 C 790 196, 845 112, 915 112 C 952 112, 980 132, 1012 178";

  const pinsSvg = stages
    .map((st, idx) => {
      const pt = coords[idx];
      const selected = state.userRoadPin === st.pin;
      const isActive = st.state === "active";
      const isDone = st.state === "done";
      const isFault = st.state === "fault";
      const pinColor = isFault
        ? "#f43f5e"
        : st.state === "pending"
          ? isLight
            ? "#a1a1aa"
            : "#3f3f46"
          : st.color;
      // Teardrop pin anchored with tip at (pt.x, pt.y - 10)
      const cx = pt.x;
      const tipY = pt.y - 10;
      const bulbY = tipY - 38;
      const cls = `road-pin-group${selected ? " is-selected" : ""}${isActive ? " is-active-stage" : ""}`;
      return `
        <g class="${cls}" data-road-pin="${st.pin}" role="button" tabindex="0" aria-label="Step ${st.pin}: ${escapeHtml(st.short)} (${escapeHtml(st.stat)})">
          <rect x="${cx - 66}" y="22" width="132" height="252" fill="transparent"/>
          <g class="road-pin-marker">
            ${
              selected || isActive
                ? `<circle cx="${cx}" cy="${bulbY}" r="35" fill="${pinColor}" opacity="0.20"/>`
                : ""
            }
            <path d="M ${cx} ${tipY} C ${cx - 18} ${tipY - 14}, ${cx - 26} ${bulbY + 8}, ${cx - 26} ${bulbY} A 26 26 0 1 1 ${cx + 26} ${bulbY} C ${cx + 26} ${bulbY + 8}, ${cx + 18} ${tipY - 14}, ${cx} ${tipY} Z"
                  fill="${pinColor}" stroke="${selected ? "#fafafa" : "rgba(255,255,255,0.28)"}" stroke-width="${selected ? "2.6" : "1.4"}"/>
            <circle cx="${cx}" cy="${bulbY}" r="16" fill="${pinCoreBg}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
            ${renderRoadPinGlyph(st.pin, cx, bulbY, pinColor)}
            <rect x="${cx - 29}" y="${bulbY - 26}" width="21" height="14" rx="7" fill="#09090b" stroke="${pinColor}" stroke-width="1.2"/>
            <text x="${cx - 18.5}" y="${bulbY - 16}" text-anchor="middle" fill="#fafafa" font-family="JetBrains Mono, monospace" font-size="8.5" font-weight="800">0${st.pin}</text>
            ${
              isDone
                ? `<circle cx="${cx + 19}" cy="${bulbY - 19}" r="8.2" fill="#10b981" stroke="#09090b" stroke-width="1.8"/>
                   <path d="M ${cx + 15.6} ${bulbY - 19} L ${cx + 18} ${bulbY - 16.6} L ${cx + 22.6} ${bulbY - 21.6}" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
                : ""
            }
          </g>
          <text x="${cx}" y="246" text-anchor="middle" fill="${selected ? pinColor : labelInk}" font-family="Barlow, sans-serif" font-size="13.5" font-weight="800" letter-spacing="0.07em">${escapeHtml(st.short)}</text>
          <text x="${cx}" y="265" text-anchor="middle" fill="${subInk}" font-family="JetBrains Mono, monospace" font-size="11.5" font-weight="600">${escapeHtml(st.stat)}</text>
        </g>`;
    })
    .join("");

  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const roadOrbSvg = reducedMotion
    ? ""
    : `
      <g pointer-events="none">
        <circle r="11" fill="#f59e0b" opacity="0.28">
          <animateMotion dur="${running ? "3.2s" : "6.2s"}" repeatCount="indefinite" keyPoints="0;1" keyTimes="0;1">
            <mpath href="#cocRoadPath"/>
          </animateMotion>
        </circle>
        <rect x="-7" y="-2.8" width="14" height="5.6" rx="2.8" fill="#fef08a" stroke="#f59e0b" stroke-width="1">
          <animateMotion dur="${running ? "3.2s" : "6.2s"}" repeatCount="indefinite" rotate="auto">
            <mpath href="#cocRoadPath"/>
          </animateMotion>
        </rect>
      </g>`;

  canvas.innerHTML = `
    <svg class="road-svg" viewBox="0 0 1040 280" role="img" aria-label="Curved 5-step rollout road">
      <defs>
        <linearGradient id="roadGoldVeridian" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#f59e0b"/>
          <stop offset="28%" stop-color="#eab308"/>
          <stop offset="52%" stop-color="#ea580c"/>
          <stop offset="76%" stop-color="#14b8a6"/>
          <stop offset="100%" stop-color="#10b981"/>
        </linearGradient>
      </defs>
      <!-- Subtle warm molten-gold to emerald highway under-glow -->
      <path pointer-events="none" d="${roadPath}" fill="none" stroke="url(#roadGoldVeridian)" stroke-width="34" stroke-linecap="round" opacity="${isLight ? "0.18" : "0.26"}"/>
      <!-- Precision dark-titanium highway body -->
      <path pointer-events="none" d="${roadPath}" fill="none" stroke="${roadEdge}" stroke-width="30" stroke-linecap="round"/>
      <path pointer-events="none" d="${roadPath}" fill="none" stroke="${roadStroke}" stroke-width="25" stroke-linecap="round"/>
      <!-- Dashed center lane markings + motion reference path -->
      <path id="cocRoadPath" pointer-events="none" d="${roadPath}" fill="none" stroke="rgba(250, 250, 250, 0.72)" stroke-width="2.1" stroke-dasharray="14 11" stroke-linecap="round" class="road-dash-live"/>
      ${roadOrbSvg}
      ${pinsSvg}
    </svg>
  `;

  // Render selected pin's interactive Stage Detail Deck
  const cur = stages.find((s) => s.pin === state.userRoadPin) || stages[0];
  deck.innerHTML = `
    <div class="road-deck-header">
      <div class="road-deck-title-wrap">
        <span class="road-deck-step-badge" style="background:${cur.color};color:${cur.badgeInk || "#09090b"};">STEP 0${cur.pin} · ${escapeHtml(cur.short)}</span>
        <h4 class="road-deck-title">${escapeHtml(cur.title)}</h4>
        <span class="${cur.state === "done" ? "badge badge-verified" : cur.state === "active" ? "badge badge-live" : cur.state === "warn" ? "badge badge-warn" : cur.state === "fault" ? "badge badge-fault" : "badge"}">${escapeHtml(cur.stat)}</span>
      </div>
      <div class="road-deck-nav">
        <button type="button" class="btn-inline-action" data-road-step-delta="-1" ${cur.pin <= 1 ? "disabled" : ""}>Prev</button>
        <button type="button" class="btn-inline-action" data-road-step-delta="1" ${cur.pin >= 5 ? "disabled" : ""}>Next</button>
      </div>
    </div>
    <p class="roadmap-step-desc">${escapeHtml(cur.desc)}</p>
    ${cur.extra || ""}
  `;
}

/* ---------- Interactive 60fps Constellation / Agent Mesh Engine ---------- */
function createConstellationMesh(canvasId, { count = 56, linkDist = 148, speed = 0.34, interactive = true } = {}) {
  const canvas = $(canvasId);
  if (!canvas) return { start() {}, stop() {} };
  const ctx = canvas.getContext("2d");
  if (!ctx) return { start() {}, stop() {} };

  let rafId = null;
  let running = false;
  let w = 0;
  let h = 0;
  const pointer = { x: -9999, y: -9999, active: false };
  const nodes = [];
  const pulses = [];

  const palette = [
    [245, 158, 11], // Molten amber-gold
    [253, 230, 138], // Warm pale gold
    [16, 185, 129], // Veridian emerald
    [228, 228, 231], // Platinum bone
  ];

  const seedNodes = () => {
    nodes.length = 0;
    for (let i = 0; i < count; i += 1) {
      const col = palette[i % palette.length];
      nodes.push({
        x: Math.random() * (w || 1280),
        y: Math.random() * (h || 800),
        vx: (Math.random() - 0.5) * speed * 2,
        vy: (Math.random() - 0.5) * speed * 2,
        r: 1.2 + Math.random() * 1.9,
        col,
      });
    }
    pulses.length = 0;
    for (let i = 0; i < Math.min(8, Math.floor(count / 7)); i += 1) {
      pulses.push({
        a: i % nodes.length,
        b: (i + 3) % nodes.length,
        t: Math.random(),
        dt: 0.008 + Math.random() * 0.008,
        col: i % 2 === 0 ? [251, 191, 36] : [52, 211, 153],
      });
    }
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    w = Math.max(320, rect.width || window.innerWidth);
    h = Math.max(240, rect.height || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (nodes.length === 0) seedNodes();
  };

  const onMove = (e) => {
    if (!interactive) return;
    const rect = canvas.getBoundingClientRect();
    pointer.x = e.clientX - rect.left;
    pointer.y = e.clientY - rect.top;
    pointer.active = true;
  };
  const onLeave = () => {
    pointer.active = false;
    pointer.x = -9999;
    pointer.y = -9999;
  };

  const drawFrame = () => {
    const isLight = state.theme === "light" && canvasId !== "landing-canvas";
    ctx.clearRect(0, 0, w, h);

    // Advance particles
    for (const n of nodes) {
      n.x += n.vx;
      n.y += n.vy;
      if (n.x < -20) n.x = w + 20;
      else if (n.x > w + 20) n.x = -20;
      if (n.y < -20) n.y = h + 20;
      else if (n.y > h + 20) n.y = -20;

      if (pointer.active) {
        const dx = pointer.x - n.x;
        const dy = pointer.y - n.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 24000 && d2 > 400) {
          n.x += dx * 0.0032;
          n.y += dy * 0.0032;
        }
      }
    }

    // Draw connecting filaments
    const maxD2 = linkDist * linkDist;
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < maxD2) {
          const alpha = (1 - Math.sqrt(d2) / linkDist) * (isLight ? 0.16 : 0.24);
          ctx.strokeStyle = isLight
            ? `rgba(180, 83, 9, ${alpha.toFixed(3)})`
            : `rgba(251, 191, 36, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
      if (pointer.active) {
        const pdx = a.x - pointer.x;
        const pdy = a.y - pointer.y;
        const pd2 = pdx * pdx + pdy * pdy;
        if (pd2 < 32400) {
          const alpha = (1 - Math.sqrt(pd2) / 180) * (isLight ? 0.28 : 0.44);
          ctx.strokeStyle = `rgba(245, 158, 11, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.05;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.stroke();
        }
      }
    }

    // Draw live verification signal pulses travelling between nodes
    for (const p of pulses) {
      p.t += p.dt;
      if (p.t >= 1) {
        p.t = 0;
        p.a = p.b;
        let best = (p.a + 1) % nodes.length;
        let bestD = Infinity;
        const src = nodes[p.a];
        for (let k = 0; k < nodes.length; k += 1) {
          if (k === p.a) continue;
          const d = Math.hypot(nodes[k].x - src.x, nodes[k].y - src.y);
          if (d < linkDist * 1.35 && d < bestD && Math.random() > 0.35) {
            best = k;
            bestD = d;
          }
        }
        p.b = best;
      }
      const na = nodes[p.a];
      const nb = nodes[p.b];
      if (!na || !nb) continue;
      const px = na.x + (nb.x - na.x) * p.t;
      const py = na.y + (nb.y - na.y) * p.t;
      ctx.fillStyle = `rgba(${p.col[0]}, ${p.col[1]}, ${p.col[2]}, ${isLight ? 0.58 : 0.92})`;
      ctx.beginPath();
      ctx.arc(px, py, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw nodes
    for (const n of nodes) {
      const col = isLight && n.col[0] > 210 && n.col[1] > 210 ? [63, 63, 70] : n.col;
      ctx.fillStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${isLight ? 0.42 : 0.72})`;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const loop = () => {
    if (!running) return;
    drawFrame();
    rafId = window.requestAnimationFrame(loop);
  };

  return {
    start() {
      if (running) return;
      running = true;
      resize();
      window.addEventListener("resize", resize);
      if (interactive) {
        window.addEventListener("pointermove", onMove, { passive: true });
        window.addEventListener("pointerleave", onLeave);
      }
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      if (reduced) {
        drawFrame();
      } else {
        loop();
      }
    },
    stop() {
      if (!running) return;
      running = false;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener("resize", resize);
      if (interactive) {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerleave", onLeave);
      }
    },
  };
}

function syncUserAmbientMesh() {
  const introVisible = !$("landing-intro")?.hasAttribute("hidden");
  if (state.panelMode === "user" && !introVisible) {
    if (!state.userMesh) {
      state.userMesh = createConstellationMesh("user-mesh-canvas", {
        count: 34,
        linkDist: 145,
        speed: 0.22,
        interactive: true,
      });
    }
    state.userMesh.start();
  } else {
    state.userMesh?.stop();
  }
}

/* ---------- 8-Second Cinematic Landing Page Controller ---------- */
const LANDING_BOOT_MESSAGES = [
  "Initializing Lead Architect & Adaptive Decomposability Gate…",
  "Arming isolated Python, SymPy & Z3 verification sandbox…",
  "Connecting Pure-Code Stage 3A & 3 Context-Blind Auditors…",
  "Workspace ready — entering Verified Multi-Agent Console",
];

function dismissLandingIntro({ goAdmin = false } = {}) {
  const el = $("landing-intro");
  if (state.landingTimer) {
    clearInterval(state.landingTimer);
    state.landingTimer = null;
  }
  state.landingMesh?.stop();
  try {
    window.sessionStorage.setItem("coc_intro_seen", "1");
  } catch {
    // ignore storage failures
  }
  if (el && !el.hasAttribute("hidden")) {
    el.classList.add("is-leaving");
    setTimeout(() => {
      el.setAttribute("hidden", "");
      el.classList.remove("is-leaving");
      syncUserAmbientMesh();
    }, 480);
  } else {
    syncUserAmbientMesh();
  }
  if (goAdmin) {
    switchPanelMode("admin");
  }
}

function startLandingIntro({ force = false } = {}) {
  const el = $("landing-intro");
  if (!el) return;
  const params = new URLSearchParams(window.location.search);
  const skipParam = params.get("skip_intro") === "1";
  let alreadySeen = false;
  try {
    alreadySeen = window.sessionStorage.getItem("coc_intro_seen") === "1";
  } catch {
    alreadySeen = false;
  }
  if (!force && (skipParam || alreadySeen || state.panelMode === "admin")) {
    el.setAttribute("hidden", "");
    syncUserAmbientMesh();
    return;
  }

  if (state.landingTimer) {
    clearInterval(state.landingTimer);
    state.landingTimer = null;
  }
  state.userMesh?.stop();

  // Re-trigger vector draw & split-text entrance cleanly when replayed
  if (force) {
    el.querySelectorAll(".logo-draw-hex, .logo-draw-arc, .logo-crest, .logo-check, .logo-node, .split-word, .landing-tagline, .landing-beam-strip, .landing-tickers, .landing-actions").forEach((node) => {
      node.style.animation = "none";
      void node.offsetWidth;
      node.style.animation = "";
    });
  }

  el.classList.remove("is-leaving");
  el.removeAttribute("hidden");

  if (!state.landingMesh) {
    state.landingMesh = createConstellationMesh("landing-canvas", {
      count: 66,
      linkDist: 158,
      speed: 0.36,
      interactive: true,
    });
  }
  state.landingMesh.start();

  const durationMs = 8000;
  const startedAt = Date.now();
  const bar = $("landing-progress-bar");
  const msgEl = $("landing-stage-msg");
  const cdEl = $("landing-countdown");
  const tkGround = $("tk-ground");
  const tkTraps = $("tk-traps");
  const beamNodes = [...el.querySelectorAll(".beam-node")];

  const tick = () => {
    const elapsed = Date.now() - startedAt;
    const pct = Math.min(100, (elapsed / durationMs) * 100);
    const remSec = Math.max(0, Math.ceil((durationMs - elapsed) / 1000));
    const msgIdx = Math.min(
      LANDING_BOOT_MESSAGES.length - 1,
      Math.floor((elapsed / durationMs) * LANDING_BOOT_MESSAGES.length),
    );
    if (bar) bar.style.width = `${pct.toFixed(1)}%`;
    if (msgEl) msgEl.textContent = LANDING_BOOT_MESSAGES[msgIdx];
    if (cdEl) cdEl.textContent = remSec > 0 ? `${String(remSec).padStart(2, "0")}s` : "READY";

    // Smooth ease-out number tickers (0 -> 100%, 0/4 -> 4/4 over first 2.2s)
    const tNorm = Math.min(1, elapsed / 2200);
    const eased = 1 - (1 - tNorm) ** 3;
    if (tkGround) tkGround.textContent = `${Math.round(eased * 100)}%`;
    if (tkTraps) tkTraps.textContent = `${Math.round(eased * 4)}/4`;

    // Synced Magic-UI Animated Beam Node pulse across the 5 pipeline stops
    if (beamNodes.length === 5) {
      const cyclePos = ((elapsed % 2800) / 2800) * 5;
      const litIdx = Math.min(4, Math.floor(cyclePos));
      beamNodes.forEach((bn, idx) => {
        bn.classList.toggle("is-lit", idx === litIdx);
      });
    }

    if (elapsed >= durationMs) {
      dismissLandingIntro();
    }
  };

  tick();
  state.landingTimer = setInterval(tick, 75);
}

function renderUserProofDrawer() {
  const drawer = $("user-proof-drawer");
  if (!drawer) return;
  const nid = state.userProofNodeId;
  if (!nid || !state.nodeIndex.has(nid)) {
    drawer.setAttribute("hidden", "");
    drawer.innerHTML = "";
    return;
  }
  const entry = state.nodeIndex.get(nid);
  const r = entry.raw || {};
  const upIds = [...(state.adjUpstream.get(nid) || [])];

  let summary = "";
  let codeBlock = "";
  if (entry.kind === "figure") {
    summary = `<strong>${escapeHtml(r.raw_text || r.value)}</strong> (${escapeHtml(r.metric || "metric")} · ${escapeHtml(r.origin || "VERIFIED")} · ${escapeHtml(r.unit || "unitless")})`;
    // Also grab backing sandbox code/stdout if linked to an Evidence node!
    for (const uid of upIds) {
      const upEntry = state.nodeIndex.get(uid);
      if (upEntry?.kind === "evidence") {
        const er = upEntry.raw || {};
        if (er.code || er.quote_or_stdout) {
          codeBlock = `${er.code ? `# Executed ${er.source_type || "Sandbox"} Script (${uid})\n${er.code}\n\n` : ""}# Verified Output\n${er.quote_or_stdout || ""}`;
          break;
        }
      }
    }
  } else if (entry.kind === "evidence") {
    summary = `<strong>${escapeHtml(SOURCE_LABELS[String(r.source_type || "").toUpperCase()] || r.source_type || "Evidence")}</strong> · ${escapeHtml(r.locator || r.url || "")}`;
    if (r.code || r.quote_or_stdout) {
      codeBlock = `${r.code ? `${r.code}\n\n# Output:\n` : ""}${r.quote_or_stdout || ""}`;
    }
  } else if (entry.kind === "assumption") {
    summary = `<strong>Explicit Assumption (${escapeHtml(r.variable || nid)}):</strong> ${escapeHtml(r.assumed_value_or_range || "")}${r.sensitivity_threshold ? `<br/><strong>Decision Flip Threshold:</strong> ${escapeHtml(r.sensitivity_threshold)}` : ""}`;
  } else if (entry.kind === "prompt_fact") {
    summary = `<strong>Locked Prompt Fact:</strong> "${escapeHtml(r.quote || "")}"`;
  } else if (entry.kind === "decision") {
    summary = `<strong>Decision:</strong> ${escapeHtml(r.action || "")}`;
  } else if (entry.kind === "claim") {
    summary = `<strong>${escapeHtml(r.epistemic_tier || "Claim")}:</strong> ${escapeHtml(r.text || "")}`;
  } else if (entry.kind === "constraint") {
    summary = `<strong>Hard Rule:</strong> <code>${escapeHtml(r.expression_py || "")}</code> — ${escapeHtml(r.description || "")}`;
  }

  drawer.innerHTML = `
    <div class="user-proof-head">
      <span class="user-proof-title">Verified Proof · @${escapeHtml(nid)} <span class="${badgeClassForStatus(r.status || "VERIFIED")}">${escapeHtml(r.status || "VERIFIED")}</span></span>
      <div class="user-answer-actions">
        <button type="button" class="btn-inline-action" data-open-node-admin="${escapeHtml(nid)}">
          <span>Deep-Inspect in Admin</span>
          <svg class="ic ic-xs" aria-hidden="true"><use href="#ic-arrow-right"/></svg>
        </button>
        <button type="button" class="btn-inline-action" id="btn-user-proof-close">
          <svg class="ic ic-xs" aria-hidden="true"><use href="#ic-cross"/></svg>
          <span>Close</span>
        </button>
      </div>
    </div>
    <div class="user-proof-body">${summary}</div>
    ${codeBlock ? `<pre class="user-proof-code">${escapeHtml(codeBlock.trim())}</pre>` : ""}
  `;
  drawer.removeAttribute("hidden");
  $("btn-user-proof-close")?.addEventListener("click", () => {
    state.userProofNodeId = null;
    renderUserProofDrawer();
  });
}

function renderUserPanel() {
  const area = $("user-result-area");
  if (!area) return;
  const detail = state.detail;
  if (!detail) {
    area.setAttribute("hidden", "");
    return;
  }
  area.removeAttribute("hidden");

  const status = detail.status || {};
  const snap = detail.snapshot || {};
  const audit = detail.prose_audit || null;
  const runState = String(status.state || "PENDING").toUpperCase();
  const running = isRunActive(runState);
  const failed = runState === "FAILED" || runState === "CANCELLED";
  const gate = state.gateCodeByRun.get(detail.run_id) || "--";

  if ($("user-run-gate")) $("user-run-gate").textContent = gate;
  if ($("user-active-prompt")) {
    $("user-active-prompt").textContent = detail.prompt || detail.run_id;
  }
  if ($("user-active-meta")) {
    const modeLbl =
      String(status.run_type || "team").toLowerCase() === "baseline"
        ? "Single-Agent Baseline"
        : "Multi-Agent Team";
    const meta = [
      modeLbl,
      status.model || "default model",
      running ? `Live · ${status.phase || runState}` : formatLatency(detail.latency_sec),
      `${status.llm_calls ?? 0} calls`,
    ];
    $("user-active-meta").textContent = meta.join(" · ");
  }

  const badge = $("user-live-badge");
  if (badge) {
    badge.className = badgeClassForStatus(runState);
    if (running) {
      badge.textContent = `LIVE · ${Math.round((status.progress || 0) * 100)}%`;
    } else if (runState === "COMPLETED" && audit && audit.unbacked_figures_count === 0) {
      badge.textContent = "VERIFIED · 0 UNBACKED";
    } else if (runState === "COMPLETED" && audit) {
      badge.className = "badge badge-fault";
      badge.textContent = `${audit.unbacked_figures_count} UNBACKED`;
    } else {
      badge.textContent = runState;
    }
  }

  const stopBtn = $("btn-user-cancel");
  if (stopBtn) {
    if (running && state.capabilities.can_cancel) stopBtn.removeAttribute("hidden");
    else stopBtn.setAttribute("hidden", "");
  }

  const pct = running
    ? Math.max(8, Math.min(96, Math.round((status.progress || 0) * 100)))
    : runState === "COMPLETED"
      ? 100
      : Math.max(15, Math.round((status.progress || 0) * 100));
  const fill = $("user-progress-fill");
  if (fill) {
    fill.style.width = `${pct}%`;
    fill.classList.toggle("is-live", running);
    fill.classList.toggle("is-fault", failed);
  }

  const errBanner = $("user-error-banner");
  if (errBanner) {
    if (failed) {
      errBanner.innerHTML = `<strong>${escapeHtml(runState)}:</strong> ${escapeHtml(status.error || "Run stopped before completion.")}`;
      errBanner.removeAttribute("hidden");
    } else {
      errBanner.setAttribute("hidden", "");
      errBanner.innerHTML = "";
    }
  }

  // Unified Sculptural Telemetry Dock with Animated SVG Radial Trust Ring Gauge
  const bentoEl = $("user-bento-stats");
  if (bentoEl) {
    const tasks = snap.tasks || [];
    const wavesN = computeTaskWaves(tasks).size;
    const verifiedN = tasks.filter((t) => String(t.status || "").toUpperCase() === "VERIFIED").length;
    const evN = (snap.evidence || []).length;
    const figN = (snap.figures || []).length;
    const rejN = (snap.rejections || []).length;
    const appliedN = (snap.patches || []).filter((p) => p.applied).length;
    const isBaseline = String(status.run_type || "team").toLowerCase() === "baseline";

    let scorePct = running ? pct : failed ? 0 : 100;
    let trustVal = running ? `${pct}%` : runState;
    let trustSub = running ? status.phase || "Running live…" : "Audit pending";
    let ringColor = running ? "#f59e0b" : failed ? "#f43f5e" : "#10b981";
    if (audit) {
      const totalF = Math.max(0, Number(audit.extracted_figures_count || 0));
      const unbF = Math.max(0, Number(audit.unbacked_figures_count || 0));
      scorePct = totalF > 0 ? Math.max(0, Math.round(((totalF - unbF) / totalF) * 100)) : 100;
      trustVal = `${scorePct}%`;
      trustSub = unbF === 0 ? `0 of ${totalF} unbacked` : `${unbF} of ${totalF} unbacked`;
      ringColor = unbF === 0 ? "#10b981" : "#f43f5e";
    }

    const ringR = 21;
    const ringC = 2 * Math.PI * ringR;
    const ringOffset = ringC * (1 - Math.max(0, Math.min(100, scorePct)) / 100);

    const isLight = state.theme === "light";
    const auditAccent = rejN > 0 ? (isLight ? "#b45309" : "#fbbf24") : isLight ? "#047857" : "#34d399";
    const tile1Val = isBaseline ? `${status.llm_calls ?? 0} Turns` : `${verifiedN} / ${tasks.length || 1}`;
    const tile1Sub = isBaseline
      ? "Single-Agent ReAct"
      : `${wavesN || 1} parallel wave${(wavesN || 1) === 1 ? "" : "s"}`;

    bentoEl.innerHTML = `
      <div class="dock-ring-cell">
        <svg class="trust-ring-svg" viewBox="0 0 54 54" aria-hidden="true">
          <circle class="trust-ring-bg" cx="27" cy="27" r="${ringR}"/>
          <circle
            class="trust-ring-fg"
            cx="27"
            cy="27"
            r="${ringR}"
            stroke="${ringColor}"
            stroke-dasharray="${ringC.toFixed(1)}"
            stroke-dashoffset="${ringOffset.toFixed(1)}"
          />
          <text x="27" y="30.5" text-anchor="middle" fill="${isLight ? "#09090b" : "#fafafa"}" font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="800">${escapeHtml(trustVal)}</text>
        </svg>
        <div>
          <span class="dock-label">Grounding</span>
          <strong class="dock-val" style="display:block;font-size:17px;">${escapeHtml(trustVal)}</strong>
          <span class="dock-sub">${escapeHtml(trustSub)}</span>
        </div>
      </div>
      <div class="dock-metric-cell">
        <span class="dock-label">${isBaseline ? "Agent Turns" : "Specialist Tasks"}</span>
        <strong class="dock-val">${escapeHtml(tile1Val)}</strong>
        <span class="dock-sub">${escapeHtml(tile1Sub)}</span>
      </div>
      <div class="dock-metric-cell">
        <span class="dock-label">Verified Proofs</span>
        <strong class="dock-val">${formatNumber(evN + figN)}</strong>
        <span class="dock-sub">${evN} tool runs · ${figN} figures</span>
      </div>
      <div class="dock-metric-cell">
        <span class="dock-label">Audit Gate</span>
        <strong class="dock-val" style="color:${auditAccent};">${rejN > 0 ? `${rejN} Caught` : "Clean Pass"}</strong>
        <span class="dock-sub">${appliedN > 0 ? `${appliedN} file patched safely` : "Zero leaked defects"}</span>
      </div>
    `;
  }

  // Winding-Road Behind-the-Scenes Roadmap
  const stepsEl = $("user-roadmap-steps");
  if (stepsEl) {
    renderUserRolloutRoad(detail);
    if (state.userRoadmapCollapsed) stepsEl.setAttribute("hidden", "");
    else stepsEl.removeAttribute("hidden");
  }
  if ($("user-roadmap-toggle-label")) {
    $("user-roadmap-toggle-label").textContent = state.userRoadmapCollapsed
      ? "Show Road"
      : "Hide Road";
  }

  // Trust badges strip
  const trustEl = $("user-trust-badges");
  if (trustEl) {
    const chips = [];
    if (audit) {
      const clean = audit.unbacked_figures_count === 0 && audit.unverified_urls_count === 0;
      chips.push(
        `<span class="badge ${clean ? "badge-verified" : "badge-fault"}">${audit.unbacked_figures_count}/${audit.extracted_figures_count} unbacked numbers</span>`,
      );
      if (audit.assumption_markers > 0) {
        chips.push(
          `<span class="badge badge-warn">${audit.assumption_markers} assumption${audit.assumption_markers === 1 ? "" : "s"}</span>`,
        );
      }
      if (audit.gap_markers > 0) {
        chips.push(
          `<span class="badge">${audit.gap_markers} knowledge gap${audit.gap_markers === 1 ? "" : "s"}</span>`,
        );
      }
    }
    const appliedN = (snap.patches || []).filter((p) => p.applied).length;
    if (appliedN > 0) {
      chips.push(
        `<span class="badge badge-verified">${appliedN} file${appliedN === 1 ? "" : "s"} patched</span>`,
      );
    }
    if ((detail.backups || []).length > 0) {
      chips.push('<span class="badge">Rollback Backup Ready</span>');
    }
    trustEl.innerHTML = chips.join("");
  }

  // Deliverables strip inside User answer card
  const delivEl = $("user-deliverables");
  const patches = snap.patches || [];
  const diffs = detail.patch_diffs || {};
  if (delivEl) {
    if (patches.length > 0) {
      delivEl.innerHTML = `
        <h4 class="sub-heading">Modified Workspace Files (${patches.length})</h4>
        <div class="anchor-chip-row">
          ${patches
            .map((p) => {
              const d = diffs[p.patch_id] || {};
              const stats = d.additions || d.deletions ? `+${d.additions ?? 0}/-${d.deletions ?? 0}` : "new";
              return `
                <button type="button" class="deliverable-chip" data-user-jump-patch="${escapeHtml(p.patch_id)}">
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

  // Show Blind A/B shortcut if a matched baseline/team pair exists for this prompt
  const abBtn = $("btn-user-ab-jump");
  if (abBtn) {
    const pHash = detail.prompt_hash || "";
    const hasMatch =
      Boolean(pHash) &&
      state.runs.some(
        (r) =>
          r.prompt_hash === pHash &&
          String(r.run_type || "team").toLowerCase() !==
            String(status.run_type || "team").toLowerCase(),
      );
    if (hasMatch || state.userPairedBaselineId) abBtn.removeAttribute("hidden");
    else abBtn.setAttribute("hidden", "");
  }

  // Clean rendered answer (or live waiting message)
  const ansEl = $("user-answer-markdown");
  if (ansEl) {
    if (detail.final_answer) {
      ansEl.innerHTML = renderMarkdown(detail.final_answer, state.nodeIndex);
    } else if (running) {
      ansEl.innerHTML =
        '<p class="state-muted">Your verified answer will appear right here as soon as all roadmap steps above finish passing audit checks…</p>';
    } else {
      ansEl.innerHTML =
        '<p class="state-muted">No final answer was produced for this run. Switch to <strong>Admin</strong> to inspect the raw execution telemetry.</p>';
    }
  }

  if (state.userProofNodeId && !state.nodeIndex.has(state.userProofNodeId)) {
    state.userProofNodeId = null;
  }
  renderUserProofDrawer();
}

async function handleUserAskSubmit(event) {
  event.preventDefault();
  const input = $("user-prompt-input");
  const errBox = $("user-launch-error");
  const askBtn = $("btn-user-ask");
  const askLbl = $("btn-user-ask-label");
  errBox?.setAttribute("hidden", "");

  const prompt = String(input?.value || "").trim();
  if (!prompt) {
    if (errBox) {
      errBox.textContent = "Please type a question or task above before clicking Ask.";
      errBox.removeAttribute("hidden");
    }
    input?.focus();
    return;
  }

  if (!state.capabilities.can_launch) {
    if (errBox) {
      errBox.textContent =
        "This Observatory is running in read-only mode. Start via `coc ui` or `coc serve --ui-port` to submit new live prompts (you can still click any Recent Run below to view its roadmap).";
      errBox.removeAttribute("hidden");
    }
    return;
  }

  const payload = {
    mode: state.userMode || "team",
    prompt,
    provider: String($("user-provider")?.value || "").trim() || undefined,
    model: String($("user-model")?.value || "").trim() || undefined,
    profile: String($("user-profile")?.value || "").trim() || undefined,
    workspace_path: String($("user-workspace")?.value || "").trim() || undefined,
    apply_patches: Boolean($("user-apply-patches")?.checked),
    enable_web_search: Boolean($("user-web-search")?.checked),
  };

  if (askBtn) askBtn.disabled = true;
  if (askLbl) askLbl.textContent = "Starting…";
  try {
    const res = await apiJson("/api/runs/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    state.userRoadmapCollapsed = false;
    state.userProofNodeId = null;
    state.userPairedBaselineId = res.baseline_run_id || null;
    showToast(
      res.mode === "ab_pair"
        ? "A/B Race started — watching Team live roadmap!"
        : "Run started — live behind-the-scenes roadmap active!",
    );
    await fetchRuns({ autoSelect: false });
    if (res.primary_run_id) {
      await selectRun(res.primary_run_id);
      $("user-result-area")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message;
      errBox.removeAttribute("hidden");
    }
  } finally {
    if (askBtn) askBtn.disabled = false;
    if (askLbl) askLbl.textContent = "Ask";
  }
}

/* ---------- Event Wiring ---------- */
function wireEvents() {
  // Cursor-tracking specular spotlight on elevated glass cards
  document.addEventListener("pointermove", (e) => {
    const card = e.target?.closest?.(".spotlight-card");
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    card.style.setProperty("--my", `${e.clientY - rect.top}px`);
  });

  // React-Bits / Linear style subtle Magnetic Button physics
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (!reducedMotion) {
    document.querySelectorAll(".magnetic-btn").forEach((btn) => {
      btn.addEventListener("pointermove", (e) => {
        const rect = btn.getBoundingClientRect();
        const dx = ((e.clientX - rect.left) / rect.width - 0.5) * 12;
        const dy = ((e.clientY - rect.top) / rect.height - 0.5) * 8;
        btn.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
      });
      btn.addEventListener("pointerleave", () => {
        btn.style.transform = "";
      });
    });
  }

  // 1-click starter prompt chips
  document.querySelectorAll("[data-sample-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const inp = $("user-prompt-input");
      if (!inp) return;
      inp.value = chip.dataset.samplePrompt || "";
      inp.focus();
      showToast("Example prompt loaded — click Ask to run live!");
    });
  });

  // 8-Second Landing Page controls
  $("btn-landing-enter")?.addEventListener("click", () => dismissLandingIntro({ goAdmin: false }));
  $("btn-landing-admin")?.addEventListener("click", () => dismissLandingIntro({ goAdmin: true }));
  $("btn-replay-intro")?.addEventListener("click", () => startLandingIntro({ force: true }));

  // User / Admin Dual-Panel Switcher
  document.querySelectorAll(".panel-switch-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchPanelMode(btn.dataset.panelMode));
  });
  $("btn-user-open-admin")?.addEventListener("click", () => switchPanelMode("admin"));
  $("btn-user-inspect-admin")?.addEventListener("click", () =>
    switchPanelMode("admin", { adminView: "verdict" }),
  );
  $("btn-user-ab-jump")?.addEventListener("click", () =>
    switchPanelMode("admin", { adminView: "compare" }),
  );

  // User Panel Search Form & Options
  $("user-prompt-form")?.addEventListener("submit", handleUserAskSubmit);
  $("user-prompt-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      $("user-prompt-form")?.requestSubmit();
    }
  });
  document.querySelectorAll(".user-mode-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.userMode = pill.dataset.userMode || "team";
      document.querySelectorAll(".user-mode-pill").forEach((p) => {
        p.classList.toggle("active", p === pill);
      });
    });
  });
  $("btn-user-settings-toggle")?.addEventListener("click", () => {
    const tray = $("user-settings-tray");
    const btn = $("btn-user-settings-toggle");
    if (!tray || !btn) return;
    const isHidden = tray.hasAttribute("hidden");
    if (isHidden) {
      tray.removeAttribute("hidden");
      btn.setAttribute("aria-expanded", "true");
    } else {
      tray.setAttribute("hidden", "");
      btn.setAttribute("aria-expanded", "false");
    }
  });
  const syncProfileForProvider = (providerEl, profileEl) => {
    if (!providerEl || !profileEl) return;
    const prov = String(providerEl.value || "").trim().toLowerCase();
    if (prov === "ollama") profileEl.value = "low_mem";
    else if (prov === "vllm" || prov === "sglang") profileEl.value = "slm";
    else profileEl.value = "standard";
  };
  $("user-provider")?.addEventListener("change", () =>
    syncProfileForProvider($("user-provider"), $("user-profile")),
  );
  $("launch-provider")?.addEventListener("change", () =>
    syncProfileForProvider($("launch-provider"), $("launch-profile")),
  );
  $("btn-user-toggle-roadmap")?.addEventListener("click", () => {
    state.userRoadmapCollapsed = !state.userRoadmapCollapsed;
    const btn = $("btn-user-toggle-roadmap");
    if (btn) btn.setAttribute("aria-expanded", state.userRoadmapCollapsed ? "false" : "true");
    renderUserPanel();
  });
  $("btn-user-cancel")?.addEventListener("click", handleCancelActiveRun);
  $("btn-user-copy-answer")?.addEventListener("click", async () => {
    if (state.detail?.final_answer && navigator.clipboard) {
      await navigator.clipboard.writeText(state.detail.final_answer);
      showToast("Final answer copied to clipboard");
    }
  });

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
      if (state.userProofNodeId) {
        state.userProofNodeId = null;
        renderUserProofDrawer();
      }
      return;
    }
    if (state.panelMode !== "admin") return;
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
  $("btn-delete-run")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleDeleteRunClick(state.activeRunId);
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
  $("compare-team-select")?.addEventListener("change", () => loadBlindComparison({ freshSeed: true }));
  $("compare-base-select")?.addEventListener("change", () => loadBlindComparison({ freshSeed: true }));
  $("btn-load-compare")?.addEventListener("click", () => loadBlindComparison({ freshSeed: true }));
  $("btn-compare-shuffle")?.addEventListener("click", () => loadBlindComparison({ freshSeed: true }));
  $("btn-reveal-identities")?.addEventListener("click", () => {
    state.compareRevealed = !state.compareRevealed;
    renderBlindComparison();
  });

  // Delegated clicks across the entire workbench
  document.addEventListener("click", (e) => {
    const deleteBtn = e.target.closest("[data-delete-run]");
    if (deleteBtn) {
      e.preventDefault();
      e.stopPropagation();
      handleDeleteRunClick(deleteBtn.dataset.deleteRun);
      return;
    }

    const roadPin = e.target.closest("[data-road-pin]");
    if (roadPin && state.detail) {
      state.userRoadPin = Number(roadPin.dataset.roadPin) || 1;
      renderUserRolloutRoad(state.detail);
      return;
    }

    const roadDelta = e.target.closest("[data-road-step-delta]");
    if (roadDelta && state.detail) {
      const delta = Number(roadDelta.dataset.roadStepDelta) || 0;
      state.userRoadPin = Math.max(1, Math.min(5, (state.userRoadPin || 1) + delta));
      renderUserRolloutRoad(state.detail);
      return;
    }

    const userPickRun = e.target.closest("[data-user-pick-run]");
    if (userPickRun) {
      state.userProofNodeId = null;
      state.userRoadPin = null;
      selectRun(userPickRun.dataset.userPickRun);
      return;
    }

    const userOpenNodeAdmin = e.target.closest("[data-open-node-admin]");
    if (userOpenNodeAdmin) {
      const nid = userOpenNodeAdmin.dataset.openNodeAdmin;
      state.inspectedNodeId = nid;
      switchPanelMode("admin", { adminView: "scadg" });
      inspectNode(nid);
      return;
    }

    const userJumpPatch = e.target.closest("[data-user-jump-patch]");
    if (userJumpPatch) {
      const pid = userJumpPatch.dataset.userJumpPatch;
      state.highlightedPatchId = pid;
      switchPanelMode("admin", { adminView: "rework" });
      requestAnimationFrame(() => {
        document.getElementById(`diff-card-${pid}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }

    const runBtn = e.target.closest("[data-run-id]");
    if (runBtn) {
      state.pendingDeleteRunId = null;
      selectRun(runBtn.dataset.runId);
      return;
    }

    const citeBtn = e.target.closest("[data-cite-id]");
    if (citeBtn) {
      if (state.panelMode === "user") {
        state.userProofNodeId = citeBtn.dataset.citeId;
        renderUserProofDrawer();
        $("user-proof-drawer")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        inspectNode(citeBtn.dataset.citeId);
      }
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
      if (state.scadgKind !== "all" || state.scadgStatus !== "all" || state.scadgSearch.trim()) {
        state.scadgKind = "all";
        state.scadgStatus = "all";
        state.scadgSearch = "";
        if ($("scadg-kind-filter")) $("scadg-kind-filter").value = "all";
        if ($("scadg-status-filter")) $("scadg-status-filter").value = "all";
        if ($("scadg-search")) $("scadg-search").value = "";
      }
      switchView("scadg");
      closeAllDrawers();
      const { upstream, downstream } = computeTraceSets(nid);
      showToast(
        `Tracing @${nid}: ${upstream.size} upstream · ${downstream.size} downstream`,
      );
      requestAnimationFrame(() => {
        const card = [...document.querySelectorAll("#scadg-lanes .scadg-node-btn")].find(
          (el) => el.dataset.scadgId === nid,
        );
        if (card) {
          card.scrollIntoView({ behavior: "smooth", block: "center" });
          card.classList.remove("is-trace-pulse");
          void card.offsetWidth;
          card.classList.add("is-trace-pulse");
        }
      });
      return;
    }

    const jumpNode = e.target.closest("[data-jump-node]");
    if (jumpNode) {
      const nid = jumpNode.dataset.jumpNode;
      const targetEntry = state.nodeIndex.get(nid);
      state.tracedNodeId = nid;
      inspectNode(nid, { openMobileDrawer: false });
      switchView(targetEntry?.kind === "task" ? "dag" : "scadg");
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

  // Keyboard support for SVG DAG nodes & Curved-Road pins (Enter / Space)
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const roadPin = e.target.closest?.(".road-pin-group[data-road-pin]");
    if (roadPin && state.detail) {
      e.preventDefault();
      state.userRoadPin = Number(roadPin.dataset.roadPin) || 1;
      renderUserRolloutRoad(state.detail);
      return;
    }
    const node = e.target.closest?.(".dag-node-group[data-inspect-id]");
    if (node) {
      e.preventDefault();
      inspectNode(node.dataset.inspectId);
    }
  });
}

/* ---------- Boot ---------- */
async function init() {
  let savedTheme = "dark";
  try {
    savedTheme = window.localStorage.getItem("coc_observatory_theme") || "dark";
  } catch {
    savedTheme = "dark";
  }
  applyTheme(savedTheme);

  const params = new URLSearchParams(window.location.search);
  const requestedPanel = (params.get("panel") || "").toLowerCase();
  const requestedTab = (params.get("tab") || "").toLowerCase();
  let initialPanel = "user";
  if (requestedPanel === "admin" || ["dag", "scadg", "comms", "rework", "compare"].includes(requestedTab)) {
    initialPanel = "admin";
  } else if (requestedPanel === "user") {
    initialPanel = "user";
  } else {
    try {
      const stored = window.localStorage.getItem("coc_observatory_panel");
      if (stored === "admin" || stored === "user") initialPanel = stored;
    } catch {
      initialPanel = "user";
    }
  }
  state.panelMode = initialPanel;
  document.body.dataset.panel = initialPanel;
  document.querySelectorAll(".panel-switch-btn").forEach((btn) => {
    const active = btn.dataset.panelMode === initialPanel;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });

  if (window.innerWidth <= 820) {
    $("verdict-prompt-body")?.setAttribute("hidden", "");
    $("btn-prompt-toggle")?.setAttribute("aria-expanded", "false");
    if ($("prompt-toggle-hint")) $("prompt-toggle-hint").textContent = "Show";
  }
  wireEvents();
  startLandingIntro({ force: false });
  await fetchCapabilities();
  await fetchRuns({ autoSelect: true });
  renderHeaderAndStages({ animateFlap: false });
  renderUserPanel();
}

init();
