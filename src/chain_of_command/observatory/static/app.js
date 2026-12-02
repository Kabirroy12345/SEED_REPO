const state = {
  runs: [],
  activeRunId: null,
  detail: null,
  scadgFilter: "ALL",
  commsIntent: "ALL",
  sse: null,
  reloadTimer: null,
  compareData: null,
  revealed: false,
};

const TIER_COLORS = {
  PROMPT_FACT: "#38bdf8",
  EVIDENCE: "#4ade80",
  FIGURE: "#22d3ee",
  ASSUMPTION: "#fbbf24",
  CLAIM: "#a78bfa",
  DECISION: "#60a5fa",
  CONSTRAINT: "#f472b6",
  REJECTED: "#fb7185",
  STALE: "#f43f5e",
};

const TASK_COLORS = {
  PENDING: "#475569",
  READY: "#0284c7",
  RUNNING: "#0ea5e9",
  AUDITING: "#7c3aed",
  REWORK: "#d97706",
  STALE: "#e11d48",
  VERIFIED: "#16a34a",
  BACKED_OFF: "#ca8a04",
  FAILED: "#dc2626",
};

function el(id) {
  return document.getElementById(id);
}

function escapeHtml(raw) {
  return String(raw ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

function connectSSE(runId) {
  if (state.reloadTimer) {
    clearTimeout(state.reloadTimer);
    state.reloadTimer = null;
  }
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  const badge = el("sse-badge");
  badge.textContent = "Connecting...";
  badge.className = "pill";

  const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream`);
  state.sse = source;
  source.onopen = () => {
    badge.textContent = `Live: ${runId}`;
    badge.className = "pill pill-live";
  };
  source.onerror = () => {
    badge.textContent = "Reconnecting...";
    badge.className = "pill";
  };
  const onEvent = () => {
    if (state.reloadTimer) {
      clearTimeout(state.reloadTimer);
    }
    state.reloadTimer = setTimeout(() => {
      state.reloadTimer = null;
      loadRunDetail(runId);
    }, 150);
  };
  source.onmessage = onEvent;
  for (const evt of [
    "snapshot_sync",
    "run_queued",
    "run_started",
    "plan_compiled",
    "node_committed",
    "atms_invalidation",
    "peer_message",
    "rework_dispatched",
    "baseline_tool_call",
    "patches_applied",
    "patches_rolled_back",
    "synthesis_completed",
    "run_completed",
    "run_failed",
    "run_cancelled",
  ]) {
    source.addEventListener(evt, onEvent);
  }
}

async function loadRuns() {
  const data = await fetchJSON("/api/runs");
  state.runs = data.runs || [];
  el("runs-count").textContent = String(state.runs.length);
  renderRunsList();
  renderCompareSelectors();

  if (!state.activeRunId && state.runs.length > 0) {
    selectRun(state.runs[0].run_id);
  } else if (state.activeRunId) {
    await loadRunDetail(state.activeRunId);
  }
}

function renderRunsList() {
  const container = el("runs-list");
  if (state.runs.length === 0) {
    container.innerHTML = `<p class="muted">No runs recorded yet. Invoke <code>solve_task</code> or <code>coc run</code>.</p>`;
    return;
  }
  container.innerHTML = state.runs
    .map(
      (r) => `
    <button class="run-item ${r.run_id === state.activeRunId ? "active" : ""}" data-run="${escapeHtml(r.run_id)}">
      <div class="run-item-top">
        <span>${escapeHtml(r.run_id)}</span>
        <span>${escapeHtml(r.state)}</span>
      </div>
      <div class="run-item-sub">${escapeHtml(r.run_type)} · ${escapeHtml(r.profile)} · ${escapeHtml(r.model)}</div>
    </button>
  `
    )
    .join("");
  container.querySelectorAll(".run-item").forEach((btn) => {
    btn.addEventListener("click", () => selectRun(btn.dataset.run));
  });
}

async function selectRun(runId) {
  state.activeRunId = runId;
  renderRunsList();
  await loadRunDetail(runId);
  connectSSE(runId);
}

async function loadRunDetail(runId) {
  try {
    state.detail = await fetchJSON(`/api/runs/${encodeURIComponent(runId)}`);
    renderSummary();
    renderDAG();
    renderSCADG();
    renderComms();
    renderRework();
  } catch (err) {
    console.error("Failed loading run detail:", err);
  }
}

function renderSummary() {
  const d = state.detail;
  if (!d) return;
  const st = d.status || {};
  const snap = d.snapshot || {};
  const totalNodes =
    (snap.prompt_facts?.length || 0) +
    (snap.evidence?.length || 0) +
    (snap.figures?.length || 0) +
    (snap.assumptions?.length || 0) +
    (snap.claims?.length || 0) +
    (snap.decisions?.length || 0) +
    (snap.constraints?.length || 0);

  el("meta-run-id").textContent = d.run_id || "—";
  el("meta-state").textContent = `${st.state || "—"} (${st.phase || "—"})`;
  el("meta-model").textContent = `${st.profile || "—"} · ${st.model || "—"}`;
  el("meta-tokens").textContent = `${st.llm_calls ?? 0} calls · ${(st.input_tokens ?? 0) + (st.output_tokens ?? 0)} tok`;
  el("meta-nodes").textContent = `${totalNodes} (v${snap.version ?? 0})`;
}

function renderDAG() {
  const svg = el("dag-svg");
  const snap = state.detail?.snapshot;
  const tasks = snap?.tasks || [];
  if (tasks.length === 0) {
    svg.innerHTML = `<text x="460" y="210" text-anchor="middle" fill="#8ea0b8" font-size="14">No DAG tasks recorded for this run.</text>`;
    return;
  }

  const byId = Object.fromEntries(tasks.map((t) => [t.task_id, t]));
  const depthMemo = {};
  const getDepth = (tid, seen = new Set()) => {
    if (tid in depthMemo) return depthMemo[tid];
    if (seen.has(tid)) return 0;
    seen.add(tid);
    const t = byId[tid];
    if (!t || !t.depends_on?.length) return (depthMemo[tid] = 0);
    return (depthMemo[tid] = 1 + Math.max(...t.depends_on.map((d) => getDepth(d, seen))));
  };

  const layers = {};
  tasks.forEach((t) => {
    const d = getDepth(t.task_id);
    layers[d] = layers[d] || [];
    layers[d].push(t);
  });

  const positions = {};
  const layerKeys = Object.keys(layers).sort((a, b) => Number(a) - Number(b));
  let maxX = 920;
  let maxY = 420;
  layerKeys.forEach((lk, li) => {
    const row = layers[lk];
    const x = 95 + li * Math.max(180, Math.floor(720 / Math.max(1, layerKeys.length)));
    row.forEach((t, ri) => {
      const y = 65 + ri * 86;
      positions[t.task_id] = { x, y, task: t };
      maxX = Math.max(maxX, x + 185);
      maxY = Math.max(maxY, y + 80);
    });
  });
  svg.setAttribute("viewBox", `0 0 ${maxX} ${maxY}`);

  let markup = `<defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6 Z" fill="#64748b"/></marker></defs>`;
  tasks.forEach((t) => {
    const dst = positions[t.task_id];
    (t.depends_on || []).forEach((dep) => {
      const src = positions[dep];
      if (!src || !dst) return;
      markup += `<line x1="${src.x + 145}" y1="${src.y + 24}" x2="${dst.x}" y2="${dst.y + 24}" stroke="#64748b" stroke-width="2" marker-end="url(#arrow)" />`;
    });
  });

  Object.values(positions).forEach(({ x, y, task }) => {
    const fill = TASK_COLORS[task.status] || "#334155";
    const extraCls = task.status === "STALE" ? " dag-stale" : "";
    markup += `
      <g class="dag-node${extraCls}" data-task="${escapeHtml(task.task_id)}" style="cursor:pointer">
        <rect x="${x}" y="${y}" width="145" height="48" rx="9" fill="${fill}" stroke="#e2e8f0" stroke-opacity="0.35" />
        <text x="${x + 10}" y="${y + 20}" fill="#fff" font-size="12" font-weight="700">${escapeHtml(task.task_id)} · ${escapeHtml(task.status)}</text>
        <text x="${x + 10}" y="${y + 36}" fill="#f1f5f9" font-size="10">${escapeHtml((task.title || "").slice(0, 22))}</text>
      </g>
    `;
  });

  svg.innerHTML = markup;
  svg.querySelectorAll(".dag-node").forEach((g) => {
    g.addEventListener("click", () => {
      const task = byId[g.dataset.task];
      el("dag-inspector").innerHTML = `
        <h3>${escapeHtml(task.task_id)}: ${escapeHtml(task.title)}</h3>
        <p><strong>Agent:</strong> ${escapeHtml(task.assigned_agent)} · <strong>Status:</strong> ${escapeHtml(task.status)} (rework ${task.rework_count})</p>
        <p><strong>Meta-Skill:</strong> <code>${escapeHtml(task.meta_skill)}</code></p>
        <p><strong>Objective:</strong> ${escapeHtml(task.objective)}</p>
        <p><strong>Checklist:</strong></p>
        <ul>${(task.verification_checklist || []).map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
      `;
    });
  });
}

function collectScadgNodes(snap) {
  if (!snap) return [];
  const items = [];
  (snap.prompt_facts || []).forEach((n) => items.push({ kind: "PROMPT_FACT", id: n.id, label: n.quote, status: "VERIFIED", raw: n }));
  (snap.evidence || []).forEach((n) => items.push({ kind: "EVIDENCE", id: n.id, label: `${n.source_type}: ${n.locator}`, status: n.verified ? "VERIFIED" : "REJECTED", raw: n }));
  (snap.figures || []).forEach((n) => items.push({ kind: "FIGURE", id: n.id, label: `${n.entity}.${n.metric}=${n.raw_text}`, status: n.status, raw: n }));
  (snap.assumptions || []).forEach((n) => items.push({ kind: "ASSUMPTION", id: n.id, label: `${n.parameter_name}=${n.assumed_value_or_range}`, status: n.status, raw: n }));
  (snap.claims || []).forEach((n) => items.push({ kind: "CLAIM", id: n.id, label: n.text, status: n.status, raw: n }));
  (snap.decisions || []).forEach((n) => items.push({ kind: "DECISION", id: n.id, label: n.action, status: n.status, raw: n }));
  (snap.constraints || []).forEach((n) => items.push({ kind: "CONSTRAINT", id: n.id, label: n.expression_py, status: n.status, raw: n }));
  return items;
}

function renderSCADG() {
  const svg = el("scadg-svg");
  const snap = state.detail?.snapshot;
  const allNodes = collectScadgNodes(snap);
  const nodes = state.scadgFilter === "ALL" ? allNodes : allNodes.filter((n) => n.kind === state.scadgFilter);
  if (nodes.length === 0) {
    svg.innerHTML = `<text x="460" y="230" text-anchor="middle" fill="#8ea0b8" font-size="14">No SCADG nodes matching filter.</text>`;
    return;
  }

  const cols = 4;
  const pos = {};
  nodes.slice(0, 32).forEach((n, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    pos[n.id] = { x: 25 + col * 225, y: 24 + row * 54, node: n };
  });

  let markup = "";
  (snap?.edges || []).forEach((e) => {
    const a = pos[e.source_id];
    const b = pos[e.target_id];
    if (!a || !b) return;
    const color = e.edge_type === "CONTRADICTS" ? "#f43f5e" : "#64748b";
    markup += `<line x1="${a.x + 100}" y1="${a.y + 20}" x2="${b.x + 100}" y2="${b.y + 20}" stroke="${color}" stroke-width="1.8" stroke-dasharray="${e.edge_type === "CONDITIONAL_ON" ? "4 3" : ""}" />`;
  });

  Object.values(pos).forEach(({ x, y, node }) => {
    const color = node.status === "REJECTED" || node.status === "STALE" ? TIER_COLORS[node.status] : TIER_COLORS[node.kind] || "#60a5fa";
    markup += `
      <g class="scadg-node" data-nid="${escapeHtml(node.id)}" style="cursor:pointer">
        <rect x="${x}" y="${y}" width="205" height="40" rx="8" fill="#182232" stroke="${color}" stroke-width="2" />
        <text x="${x + 8}" y="${y + 16}" fill="${color}" font-size="11" font-weight="700">@${escapeHtml(node.id)} · ${escapeHtml(node.kind)}</text>
        <text x="${x + 8}" y="${y + 31}" fill="#cbd5e1" font-size="10">${escapeHtml(node.label.slice(0, 28))}</text>
      </g>
    `;
  });

  svg.innerHTML = markup;
  const nodeMap = Object.fromEntries(nodes.map((n) => [n.id, n]));
  svg.querySelectorAll(".scadg-node").forEach((g) => {
    g.addEventListener("click", () => {
      const node = nodeMap[g.dataset.nid];
      el("scadg-inspector").innerHTML = `
        <h3>@${escapeHtml(node.id)} (${escapeHtml(node.kind)})</h3>
        <pre class="code-box">${escapeHtml(JSON.stringify(node.raw, null, 2))}</pre>
      `;
    });
  });
}

function renderComms() {
  const container = el("comms-timeline");
  const msgs = state.detail?.messages || [];
  const filtered = state.commsIntent === "ALL" ? msgs : msgs.filter((m) => m.intent === state.commsIntent);
  if (filtered.length === 0) {
    container.innerHTML = `<p class="muted">No peer messages recorded.</p>`;
    return;
  }
  container.innerHTML = filtered
    .map(
      (m) => `
    <div class="timeline-card">
      <div><strong>${escapeHtml(m.from_agent)} &rarr; ${escapeHtml(m.to_agent)}</strong> · <code>${escapeHtml(m.intent)}</code> (p${m.priority}, hops ${m.hop_count}/${m.max_hops})</div>
      <div class="muted">${escapeHtml(m.payload)}</div>
    </div>
  `
    )
    .join("");
}

function renderRework() {
  const d = state.detail;
  const tickets = d?.snapshot?.rejections || [];
  const patches = d?.snapshot?.patches || [];
  const backups = d?.backups || [];
  const auditEvents = (d?.events || []).filter((e) =>
    /(?:audit|reject|rework|backoff|atms|synthesis|gate|conflict)/i.test(String(e.type || ""))
  );

  el("tickets-list").innerHTML =
    tickets.length === 0 && auditEvents.length === 0
      ? `<p class="muted">No rejection tickets logged.</p>`
      : tickets
          .map(
            (t) => `
        <div class="timeline-card">
          <strong>${escapeHtml(t.defect_class)} on ${escapeHtml(t.target_node_id)}</strong> (${escapeHtml(t.auditor_name)})
          <div class="muted">${escapeHtml(t.concrete_evidence)}</div>
          <div><small>Fix: ${escapeHtml(t.required_fix)}</small></div>
        </div>
      `
          )
          .join("") +
        auditEvents
          .map(
            (e) => `
        <div class="timeline-card">
          <strong>Event: ${escapeHtml(e.type)}</strong>
          <div class="muted">${escapeHtml(JSON.stringify(e.payload || {}))}</div>
        </div>
      `
          )
          .join("");

  el("patches-list").innerHTML =
    patches.length === 0 && backups.length === 0
      ? `<p class="muted">No staged or applied workspace patches.</p>`
      : patches
          .map(
            (p) => `
        <div class="timeline-card">
          <strong>${escapeHtml(p.relative_path)}</strong> (${p.applied ? "applied" : "staged"} by ${escapeHtml(p.agent_id)})
          <pre class="code-box">${escapeHtml((p.new_content || "").slice(0, 600))}</pre>
        </div>
      `
          )
          .join("") +
        backups
          .map(
            (b) => `
        <div class="timeline-card">
          <strong>Backup: ${escapeHtml(b.relative_path || b.abs_path)}</strong> (${b.existed_before ? "previous file snapshot" : "created new file"})
        </div>
      `
          )
          .join("");

  el("final-answer-box").textContent = d?.final_answer || "No final answer emitted yet.";
}

function renderCompareSelectors() {
  const teamSel = el("compare-team-select");
  const baseSel = el("compare-base-select");
  const teamRuns = state.runs.filter((r) => r.run_type === "team");
  const baseRuns = state.runs.filter((r) => r.run_type === "baseline");
  const fallback = state.runs;

  teamSel.innerHTML = (teamRuns.length ? teamRuns : fallback)
    .map((r) => `<option value="${escapeHtml(r.run_id)}">${escapeHtml(r.run_id)} (${escapeHtml(r.model)})</option>`)
    .join("");
  baseSel.innerHTML = (baseRuns.length ? baseRuns : fallback)
    .map((r) => `<option value="${escapeHtml(r.run_id)}">${escapeHtml(r.run_id)} (${escapeHtml(r.model)})</option>`)
    .join("");
}

async function runComparison() {
  const teamId = el("compare-team-select").value;
  const baseId = el("compare-base-select").value;
  if (!teamId || !baseId) return;
  state.revealed = false;
  state.compareData = await fetchJSON(
    `/api/compare?team=${encodeURIComponent(teamId)}&baseline=${encodeURIComponent(baseId)}`
  );
  renderComparison();
}

function renderComparison() {
  const data = state.compareData;
  if (!data) return;
  const map = data.label_mapping || { A: "team", B: "baseline" };
  const labelA = state.revealed ? `Response A (${map.A.toUpperCase()})` : "Response A (Hidden)";
  const labelB = state.revealed ? `Response B (${map.B.toUpperCase()})` : "Response B (Hidden)";
  el("label-a-title").textContent = labelA;
  el("label-b-title").textContent = labelB;
  el("response-a-box").textContent = data.responses?.A || "(empty)";
  el("response-b-box").textContent = data.responses?.B || "(empty)";

  const t = data.report?.team || {};
  const b = data.report?.baseline || {};
  el("compare-metrics-grid").innerHTML = `
    <div class="metric-card"><span class="metric-label">Unbacked Figures</span><strong>Team ${t.unbacked_figures_count ?? 0} vs Base ${b.unbacked_figures_count ?? 0}</strong></div>
    <div class="metric-card"><span class="metric-label">Unverified URLs</span><strong>Team ${t.unverified_urls_count ?? 0} vs Base ${b.unverified_urls_count ?? 0}</strong></div>
    <div class="metric-card"><span class="metric-label">Assumption / Gap Markers</span><strong>Team ${(t.assumption_markers ?? 0) + (t.gap_markers ?? 0)} vs Base ${(b.assumption_markers ?? 0) + (b.gap_markers ?? 0)}</strong></div>
    <div class="metric-card"><span class="metric-label">LLM Calls &amp; Latency</span><strong>Team ${t.llm_calls ?? 0} (${t.latency_sec ?? 0}s) vs Base ${b.llm_calls ?? 0} (${b.latency_sec ?? 0}s)</strong></div>
  `;
}

function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".view-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      el(`view-${btn.dataset.view}`).classList.add("active");
    });
  });

  document.querySelectorAll("#scadg-filters .filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll("#scadg-filters .filter-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      state.scadgFilter = chip.dataset.kind;
      renderSCADG();
    });
  });

  el("comms-intent-filter").addEventListener("change", (e) => {
    state.commsIntent = e.target.value;
    renderComms();
  });

  el("refresh-btn").addEventListener("click", () => loadRuns());
  el("theme-toggle").addEventListener("click", () => {
    const html = document.documentElement;
    const next = html.dataset.theme === "dark" ? "light" : "dark";
    html.dataset.theme = next;
    el("theme-toggle").textContent = next === "dark" ? "Light Mode" : "Dark Mode";
  });

  el("compare-run-btn").addEventListener("click", () => runComparison());
  el("reveal-toggle-btn").addEventListener("click", () => {
    state.revealed = !state.revealed;
    renderComparison();
  });
}

bindEvents();
loadRuns();
