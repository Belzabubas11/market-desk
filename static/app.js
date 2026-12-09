/* Financial Statements Reader — dashboard */
const $ = (s, el = document) => el.querySelector(s);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const SERIES = () => [1, 2, 3, 4, 5, 6, 7, 8].map((i) => css(`--s${i}`));
const charts = [];
let current = null;

/* ---------- formatting ---------- */
const lab = (r) => r.fiscal || r.label;  // company's own fiscal quarter name when it differs from calendar
const SYM = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", CNY: "¥", SEK: "kr ", NOK: "kr ", DKK: "kr ", PLN: "zł ", CHF: "CHF " };
let CCY = "USD";
const sym = () => SYM[CCY] ?? (CCY ? CCY + " " : "");
function money(m, dp = 1) { // m = millions
  if (m == null || isNaN(m)) return "—";
  const a = Math.abs(m), s = m < 0 ? "-" : "";
  if (a >= 1e6) return `${s}${sym()}${(a / 1e6).toFixed(2)}T`;
  if (a >= 1e3) return `${s}${sym()}${(a / 1e3).toFixed(dp)}B`;
  if (a >= 1) return `${s}${sym()}${a.toFixed(0)}M`;
  return `${s}${sym()}${(a * 1e3).toFixed(0)}K`;
}
const pct = (v, dp = 1, sign = false) => v == null || isNaN(v) ? "—" : `${sign && v > 0 ? "+" : ""}${(v * 100).toFixed(dp)}%`;
const num = (v, dp = 1) => v == null || isNaN(v) ? "—" : Number(v).toFixed(dp);
const cls = (v) => v == null ? "flat" : v > 0 ? "up" : v < 0 ? "down" : "flat";
const arrow = (v) => v == null ? "" : v > 0 ? "▲" : v < 0 ? "▼" : "■";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- chart effects: glow, gradient bars, 3D-depth donuts ---------- */
function shade(hex, f) {
  const n = parseInt(String(hex).replace("#", "").slice(0, 6), 16);
  if (isNaN(n)) return hex;
  return `rgb(${((n >> 16) & 255) * f | 0},${((n >> 8) & 255) * f | 0},${(n & 255) * f | 0})`;
}
function gradFill(chart, col) {
  const a = chart.chartArea;
  if (!a || typeof col !== "string" || !col.startsWith("#")) return col;
  const horiz = chart.options.indexAxis === "y";
  const g = horiz ? chart.ctx.createLinearGradient(a.left, 0, a.right, 0) : chart.ctx.createLinearGradient(0, a.bottom, 0, a.top);
  g.addColorStop(0, col + "40");
  g.addColorStop(1, col);
  return g;
}
if (window.Chart) {
  Chart.register({
    id: "glow",
    beforeDatasetDraw(chart, args) {
      const ds = chart.data.datasets[args.index], ctx = chart.ctx;
      let col = ds._glow || ds.borderColor || ds.backgroundColor;
      if (Array.isArray(col)) col = col[0];
      ctx.save();
      if (typeof col === "string") { ctx.shadowColor = col; ctx.shadowBlur = (ds.type || chart.config.type) === "line" ? 14 : 12; }
    },
    afterDatasetDraw(chart) { chart.ctx.restore(); },
  });
  Chart.register({
    id: "depth3d",  // extruded shadow layers under donut slices (no tilt, so proportions stay true)
    beforeDatasetsDraw(chart) {
      if (chart.config.type !== "doughnut") return;
      const ctx = chart.ctx, meta = chart.getDatasetMeta(0), base = chart.data.datasets[0].backgroundColor;
      for (let d = 14; d > 0; d--) {
        ctx.save(); ctx.translate(0, d);
        meta.data.forEach((el, i) => {
          const o = el.options, bg = o.backgroundColor, bc = o.borderColor;
          o.backgroundColor = o.borderColor = shade(base[i], 0.32 + d * 0.004);
          el.draw(ctx);
          o.backgroundColor = bg; o.borderColor = bc;
        });
        ctx.restore();
      }
    },
  });
}

/* ---------- chart helpers ---------- */
function baseOpts(extra = {}) {
  const grid = css("--grid"), muted = css("--muted");
  return {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: false, labels: { color: css("--ink-2"), boxWidth: 10, boxHeight: 10, usePointStyle: true } },
      tooltip: { backgroundColor: css("--surface"), titleColor: css("--ink"), bodyColor: css("--ink-2"), borderColor: css("--axis"), borderWidth: 1, padding: 10 },
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: muted, maxRotation: 0, autoSkipPadding: 12 }, border: { color: css("--axis") } },
      y: { grid: { color: grid }, ticks: { color: muted }, border: { display: false } },
    },
    ...extra,
  };
}
function mk(canvas, cfg) { const c = new Chart(canvas, cfg); charts.push(c); return c; }
const barDs = (label, data, color, more = {}) => ({ label, data, _glow: Array.isArray(color) ? color[0] : color,
  backgroundColor: (c) => gradFill(c.chart, Array.isArray(color) ? color[c.dataIndex] : color),
  hoverBackgroundColor: Array.isArray(color) ? color : color, borderRadius: 5, borderSkipped: "start", maxBarThickness: 28, ...more });
const lineDs = (label, data, color, more = {}) => ({ label, data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, tension: 0.25, spanGaps: true, ...more });
const moneyAxis = (o) => { o.scales.y.ticks.callback = (v) => money(v, 0); o.plugins.tooltip.callbacks = { label: (c) => `${c.dataset.label}: ${money(c.raw)}` }; return o; };
const pctAxis = (o) => { o.scales.y.ticks.callback = (v) => pct(v, 0); o.plugins.tooltip.callbacks = { label: (c) => `${c.dataset.label}: ${pct(c.raw)}` }; return o; };
const legendOn = (o) => { o.plugins.legend.display = true; o.plugins.legend.position = "top"; o.plugins.legend.align = "start"; return o; };

/* Statista-style: revenue bars (stacked by segment when given) + YoY growth line on its own right axis.
   User's explicit choice; both axes are labelled so the two scales are never confused. */
function growthCombo(canvas, rows, S, segments = null) {
  const labels = rows.map(lab);
  const bars = segments
    ? segments.map((s, i) => barDs(s.name, s.values, S[i % 8], { stack: "rev", yAxisID: "y", order: 2 }))
    : [barDs("Revenue", rows.map((r) => r.revenue), S[0], { yAxisID: "y", order: 2 })];
  const line = { type: "line", label: "YoY growth", data: rows.map((r) => r.revenue_yoy), yAxisID: "y1", order: 1,
    borderColor: S[7], backgroundColor: S[7], borderWidth: 2.5, pointRadius: 4, pointHoverRadius: 6,
    pointBorderColor: css("--surface"), pointBorderWidth: 2, tension: 0, spanGaps: true };  // straight: smoothing overshoots real values
  const o = legendOn(baseOpts());
  o.scales.x.stacked = !!segments;
  o.scales.y = { ...o.scales.y, stacked: !!segments, beginAtZero: true, position: "left",
    title: { display: true, text: `Revenue (${CCY})`, color: css("--muted") }, ticks: { color: css("--muted"), callback: (v) => money(v, 0) } };
  o.scales.y1 = { position: "right", grid: { display: false }, border: { display: false },
    title: { display: true, text: "YoY growth", color: css("--muted") }, ticks: { color: css("--muted"), callback: (v) => pct(v, 0) } };
  o.plugins.tooltip.callbacks = { label: (c) => `${c.dataset.label}: ${c.dataset.yAxisID === "y1" ? pct(c.raw, 1, true) : money(c.raw)}` };
  return mk(canvas, { type: "bar", data: { labels, datasets: [...bars, line] }, options: o });
}

function panel(parent, title, extraHead = "") {
  const p = document.createElement("div");
  p.className = "panel";
  p.innerHTML = `<h3 style="display:flex;justify-content:space-between;align-items:center">${esc(title)}${extraHead}</h3><div class="cv"><canvas></canvas></div>`;
  parent.appendChild(p);
  return p;
}
function section(title, sub = "") {
  const h = document.createElement("h2");
  h.className = "sec";
  h.innerHTML = `${esc(title)} ${sub ? `<small class="small">${esc(sub)}</small>` : ""}`;
  $("#dash").appendChild(h);
  const g = document.createElement("div");
  g.className = "grid";
  $("#dash").appendChild(g);
  return g;
}

/* ---------- render ---------- */
function render(d) {
  if (!current || current.id !== d.id) resetChat(d);
  current = d;
  charts.splice(0).forEach((c) => c.destroy());
  CCY = d.company.currency || "USD";
  const dash = $("#dash");
  dash.innerHTML = "";
  dash.hidden = false;
  $("#empty").hidden = true;
  const m = d.metrics || {}, S = SERIES(), Q = d.quarters || [], A = d.annual || [];
  const ins = d.insights || {};
  const entities = [{ name: d.company.name, ticker: d.company.ticker, metrics: m, me: true, rating: d.rating }, ...(d.peers || [])];
  entities.forEach((e, i) => (e.color = S[i % 8]));
  const short = (e) => e.ticker || (e.name || "").split(" ")[0];

  /* hero */
  const g = d.rating?.grade;
  const gColor = { A: css("--good"), B: css("--s3"), C: css("--s4"), D: css("--serious"), F: css("--critical") }[g] || css("--muted");
  const sent = ins.sentiment ?? 0;
  const sentBar = [-2, -1, 0, 1, 2].map((i) => {
    const on = (sent > 0 && i > 0 && i <= sent) || (sent < 0 && i < 0 && i >= sent) || (sent === 0 && i === 0);
    return `<i style="background:${on ? (sent > 0 ? css("--good") : sent < 0 ? css("--critical") : css("--muted")) : ""}"></i>`;
  }).join("");
  const rep = d.report || {};
  dash.insertAdjacentHTML("beforeend", `
    <div class="hero">
      <div class="grade" style="background:${gColor}" title="Overall health grade (heuristic): ${d.rating?.overall ?? "—"}/10">${g || "?"}</div>
      <div style="flex:1;min-width:280px">
        <h1>${esc(d.company.name)} <span class="small" style="display:inline">${esc(d.company.ticker || "")}</span>
          ${d.company.ticker ? `<button type="button" class="price-btn" onclick="setMode('price', '${esc(d.company.ticker)}')" title="Volume-spike signals, earnings reactions, price chart">📈 Price signals</button>` : ""}</h1>
        ${d.company.reported_currency ? `<div class="meta">💱 Reported in ${esc(d.company.reported_currency)}, shown in USD at today's rate${d.company.home_listing ? ` · fundamentals from home listing ${esc(d.company.home_listing)}` : ""}</div>` : ""}
        <div class="meta">${[rep.period_label || (Q.at(-1) && lab(Q.at(-1))), rep.report_type, d.company.industry || d.company.sector, `data: ${d.company.source || "report"}`, CCY].filter(Boolean).map(esc).join(" · ")}</div>
        <div class="verdict"><span class="verdict-text">${esc(ins.verdict || "")}</span><span class="senti" title="Sentiment ${sent}">${sentBar}</span></div>
        ${(d.notes || []).map((n) => `<div class="notes">⚠ ${esc(n)}</div>`).join("")}
      </div>
    </div>`);

  try { window.researchNote?.(d, dash); } catch (e) { console.error("research note", e); }

  /* summary zone: KPI tiles + good/bad, switchable Quarter | Year */
  const peerMed = (k) => {
    const v = (d.peers || []).map((p) => p.metrics?.[k]).filter((x) => x != null).sort((a, b) => a - b);
    if (!v.length) return null;
    const h = Math.floor(v.length / 2);
    return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
  };
  const q = m.quarter || null;
  const hasQ = !!(q && q.revenue != null);
  const zone = document.createElement("div");
  dash.appendChild(zone);
  const zoneCharts = [];
  const drawSummary = (view) => {
    if (view === "q" && !hasQ) view = "y";
    zoneCharts.splice(0).forEach((c) => { c.destroy(); const i = charts.indexOf(c); if (i >= 0) charts.splice(i, 1); });
    zone.innerHTML = "";
    const bar = document.createElement("div");
    bar.className = "viewbar";
    bar.innerHTML = `<span class="seg"><button data-v="q" class="${view === "q" ? "on" : ""}" ${hasQ ? "" : "disabled"}>Quarter${hasQ ? ` · ${esc(q.label)}` : ""}</button><button data-v="y" class="${view === "y" ? "on" : ""}">Year · ${esc(m.basis || "TTM")}</button></span>
      ${view === "q" && q.from_release ? `<small class="small" style="display:inline">from earnings press release (10-Q not filed yet)</small>` : ""}`;
    zone.appendChild(bar);
    bar.querySelectorAll("button").forEach((b) => (b.onclick = () => { localStorage.setItem("view", b.dataset.v); drawSummary(b.dataset.v); }));

    const tiles = view === "q" ? [
      { l: `Revenue · ${q.label}`, v: money(q.revenue), d: q.revenue_yoy, dl: `${pct(q.revenue_yoy, 1, true)} YoY · ${pct(q.revenue_qoq, 1, true)} QoQ`, s: Q.map((r) => r.revenue) },
      { l: "Net income · quarter", v: money(q.net_income), d: q.net_income_yoy, dl: `${pct(q.net_income_yoy, 1, true)} YoY · ${pct(q.net_income_qoq, 1, true)} QoQ`, s: Q.map((r) => r.net_income) },
      { l: "Operating margin · quarter", v: pct(q.op_margin), d: q.op_margin_change_yoy, dl: q.op_margin_change_yoy == null ? "vs year ago —" : `${q.op_margin_change_yoy > 0 ? "+" : ""}${(q.op_margin_change_yoy * 100).toFixed(1)} pts vs year ago`, s: Q.map((r) => r.op_margin) },
      { l: "Free cash flow · quarter", v: money(q.fcf), d: q.fcf, dl: q.fcf == null ? "not in release yet" : `margin ${pct(q.fcf_margin)} · CapEx ${money(q.capex)}`, s: Q.map((r) => r.fcf) },
      { l: m.net_cash >= 0 ? "Net cash" : "Net debt", v: money(m.net_cash == null ? null : Math.abs(m.net_cash)), d: m.net_cash, dl: `D/E ${num(m.debt_to_equity, 2)}`, s: Q.map((r) => r.cash) },
      { l: "P/E (trailing)", v: num(m.pe, 1), d: peerMed("pe") != null && m.pe ? peerMed("pe") - m.pe : null, dl: `peers ${num(peerMed("pe"), 1)} · fwd ${num(m.forward_pe, 1)}`, s: null },
    ] : [
      { l: `Revenue · ${m.basis || ""}`, v: money(m.revenue), d: m.revenue_growth, dl: `${pct(m.revenue_growth, 1, true)} YoY`, s: Q.map((r) => r.revenue) },
      { l: `Net income · ${m.basis || ""}`, v: money(m.net_income), d: m.net_income, dl: `net margin ${pct(m.net_margin)}`, s: Q.map((r) => r.net_income) },
      { l: "Operating margin · year", v: pct(m.op_margin), d: peerMed("op_margin") != null ? m.op_margin - peerMed("op_margin") : null, dl: `peers ${pct(peerMed("op_margin"))}`, s: Q.map((r) => r.op_margin) },
      { l: `Free cash flow · ${m.basis || ""}`, v: money(m.fcf), d: m.fcf, dl: `margin ${pct(m.fcf_margin)}`, s: Q.map((r) => r.fcf) },
      { l: m.net_cash >= 0 ? "Net cash" : "Net debt", v: money(m.net_cash == null ? null : Math.abs(m.net_cash)), d: m.net_cash, dl: `D/E ${num(m.debt_to_equity, 2)}`, s: Q.map((r) => r.cash) },
      { l: "P/E (trailing)", v: num(m.pe, 1), d: peerMed("pe") != null && m.pe ? peerMed("pe") - m.pe : null, dl: `peers ${num(peerMed("pe"), 1)} · fwd ${num(m.forward_pe, 1)}`, s: null },
    ];
    const tg = document.createElement("div");
    tg.className = "tiles";
    zone.appendChild(tg);
    tiles.forEach((t) => {
      const el = document.createElement("div");
      el.className = "tile";
      el.innerHTML = `<div class="l">${esc(t.l)}</div><div class="v">${t.v}</div><div class="d ${cls(t.d)}">${arrow(t.d)} ${esc(t.dl)}</div>${t.s && t.s.some((x) => x != null) ? "<canvas></canvas>" : ""}`;
      tg.appendChild(el);
      const c = $("canvas", el);
      if (c) zoneCharts.push(mk(c, { type: "line", data: { labels: t.s.map((_, i) => i), datasets: [lineDs("", t.s, S[0], { borderWidth: 1.5 })] },
        options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: { x: { display: false }, y: { display: false } } } }));
    });

    const good = view === "q" ? (ins.quarter_good || null) : ins.good;
    const bad = view === "q" ? (ins.quarter_bad || null) : ins.bad;
    const verdict = view === "q" ? (ins.quarter_verdict || ins.verdict) : ins.verdict;
    const vt = $(".verdict-text", dash);
    if (vt) vt.textContent = verdict || "";
    const h = document.createElement("h2");
    h.className = "sec";
    const sub = view === "q" ? `latest quarter (${q.label}) vs prior quarter & year ago` : "full year (trailing 12 months)";
    h.innerHTML = `What's good / what's bad <small class="small">${esc(sub)}${ins.rule_based ? " · rule-based (AI unavailable)" : " · AI analyst view"}</small>`;
    zone.appendChild(h);
    if (view === "q" && !good) {
      zone.insertAdjacentHTML("beforeend", `<div class="panel small">This analysis was saved before quarter insights existed. Re-analyze the company to get them.</div>`);
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "cards";
    zone.appendChild(wrap);
    const ICON = { growth: "📈", profitability: "💰", cash: "💵", balance_sheet: "🏦", valuation: "🏷", competition: "⚔", risk: "⚠" };
    const card = (title, items, color) => {
      const p = document.createElement("div");
      p.className = "panel";
      p.innerHTML = `<h3>${title}</h3>` + ([...(items || [])].sort((a, b) => b.weight - a.weight).map((x) => `
        <div class="pt"><span class="ic">${ICON[x.category] || "•"}</span><span>${esc(x.text)}</span>
        <span class="w" title="importance ${x.weight}/3">${[1, 2, 3].map((i) => `<i style="background:${i <= x.weight ? color : ""}"></i>`).join("")}</span></div>`).join("") || `<div class="small">Nothing notable.</div>`);
      wrap.appendChild(p);
    };
    card("✔ Strengths", good, css("--good"));
    card("✖ Weaknesses / risks", bad, css("--critical"));
  };
  drawSummary(localStorage.getItem("view") || "q");

  if ((ins.outlook || []).length || ins.moat_label) {
    const sec = section("Outlook", "AI view of the next 1–3 years");
    sec.className = "";
    sec.innerHTML = `<div class="chips">${ins.moat_label ? `<span class="chip">🛡 <span>Moat: <b style="font-size:14px">${ins.moat_score ?? "—"}/10</b> ${esc(ins.moat_label)}</span></span>` : ""}
      ${(ins.outlook || []).map((o) => { const dir = { up: ["▲", "up"], down: ["▼", "down"], flat: ["■", "flat"] }[o.direction] || ["•", "flat"];
        return `<span class="chip"><b class="${dir[1]}">${dir[0]}</b>${esc(o.factor)} <small class="small">${o.horizon === "long" ? "long-term" : "near-term"}</small></span>`; }).join("")}
      ${(rep.guidance || []).map((g) => `<span class="chip">🎯 ${esc(g)}</span>`).join("")}</div>`;
  }

  /* report snapshot (what the uploaded file says) */
  if (rep.current) {
    CCY = rep.currency || CCY;  // the report's own numbers stay in its reporting currency
    const sec = section("This report vs same period last year", `${rep.period_label || ""} · in ${CCY}`);
    const rows = [["Revenue", "revenue"], ["Gross profit", "gross_profit"], ["Operating income", "operating_income"], ["Net income", "net_income"],
      ["EPS (diluted)", "eps_diluted"], ["Operating cash flow", "operating_cash_flow"], ["CapEx", "capex"], ["Cash", "cash_and_equivalents"], ["Total debt", "total_debt"]]
      .map(([l, k]) => ({ l, k, c: rep.current[k], p: rep.prior_year_same_period?.[k] })).filter((r) => r.c != null);
    const p = document.createElement("div");
    p.className = "panel";
    const maxAbs = Math.max(0.05, ...rows.map((r) => (r.p ? Math.min(1, Math.abs((r.c - r.p) / Math.abs(r.p))) : 0)));
    p.innerHTML = `<h3>Change vs prior year (bar = % change, capped ±100%)</h3><div class="cmp">` + rows.map((r) => {
      const ch = r.p ? (r.c - r.p) / Math.abs(r.p) : null;
      const good = r.k === "total_debt" || r.k === "capex" ? null : ch;
      const w = ch == null ? 0 : (Math.min(1, Math.abs(ch)) / maxAbs) * 50;
      const col = good == null ? css("--s1") : good >= 0 ? css("--good") : css("--critical");
      const val = r.k === "eps_diluted" ? `${sym()}${num(r.c, 2)}` : money(r.c);
      return `<span>${r.l}<br><small>${val}</small></span><div class="track"><div class="mid"></div>${ch == null ? "" : `<div class="bar" style="position:absolute;${ch >= 0 ? "left:50%" : `right:50%`};width:${w}%;background:${col}"></div>`}</div><b class="${cls(good)}" style="text-align:right">${pct(ch, 1, true)}</b>`;
    }).join("") + `</div>`;
    sec.appendChild(p);
    const segs = (rep.segments || []).filter((s) => s.revenue_current != null);
    ["business", "geography"].forEach((kind) => {
      const ss = segs.filter((s) => (s.kind || "business") === kind);
      if (ss.length < 2) return;
      const sp = panel(sec, kind === "business" ? "Revenue by segment" : "Revenue by region");
      const o = legendOn(moneyAxis(baseOpts()));
      mk($("canvas", sp), { type: "bar", data: { labels: ss.map((s) => s.name), datasets: [
        barDs("Prior year", ss.map((s) => s.revenue_prior), S[1]), barDs("This period", ss.map((s) => s.revenue_current), S[0])] }, options: o });
      const growth = ss.map((s) => s.revenue_prior ? (s.revenue_current - s.revenue_prior) / s.revenue_prior : null);
      sp.insertAdjacentHTML("beforeend", `<div class="chips" style="margin-top:8px">${ss.map((s, i) => `<span class="chip"><small class="small">${esc(s.name)}</small><b class="${cls(growth[i])}" style="font-size:13px">${pct(growth[i], 0, true)}</b></span>`).join("")}</div>`);
    });
  }

  CCY = d.company.currency || "USD";

  /* growth */
  if (Q.length || A.length) {
    const sec = section("Growth", `${Q.length} quarters · ${A.length} years · ${d.company.source || ""}`);
    if (Q.length) {
      const p1 = panel(sec, "Quarterly revenue (bars, left axis) and YoY growth (line, right axis)");
      p1.style.gridColumn = "1 / -1";
      $(".cv", p1).style.height = "340px";
      growthCombo($("canvas", p1), Q, S);
    }
    if (A.length) {
      const p3 = panel(sec, "Annual revenue and YoY growth");
      growthCombo($("canvas", p3), A, S);
    }
    const rows = Q.length >= 4 ? Q : A;
    if (rows.some((r) => r.op_margin != null)) {
      const p4 = panel(sec, "Margins");
      mk($("canvas", p4), { type: "line", data: { labels: rows.map(lab), datasets: [
        lineDs("Gross", rows.map((r) => r.gross_margin), S[0]), lineDs("Operating", rows.map((r) => r.op_margin), S[1]), lineDs("Net", rows.map((r) => r.net_margin), S[2])] },
        options: legendOn(pctAxis(baseOpts())) });
    }
  }

  /* cash & investment */
  const rowsC = Q.length >= 4 ? Q : A;
  if (rowsC.some((r) => r.ocf != null)) {
    const sec = section("Cash flow & investment", "FCF = operating cash flow − CapEx");
    const p1 = panel(sec, "Operating cash flow vs CapEx");
    mk($("canvas", p1), { type: "bar", data: { labels: rowsC.map(lab), datasets: [
      barDs("Operating cash flow", rowsC.map((r) => r.ocf), S[0]), barDs("CapEx", rowsC.map((r) => r.capex), S[1])] }, options: legendOn(moneyAxis(baseOpts())) });
    const p2 = panel(sec, "Free cash flow");
    const f = rowsC.map((r) => r.fcf);
    mk($("canvas", p2), { type: "bar", data: { labels: rowsC.map(lab), datasets: [barDs("Free cash flow", f, f.map((v) => (v >= 0 ? S[2] : css("--critical"))))] }, options: moneyAxis(baseOpts()) });
    if (A.some((r) => r.capex != null)) {
      const p3 = panel(sec, "Where the cash goes (yearly)");
      mk($("canvas", p3), { type: "bar", data: { labels: A.map(lab), datasets: [
        barDs("CapEx", A.map((r) => r.capex), S[1]), barDs("Buybacks", A.map((r) => r.buybacks), S[6]), barDs("Dividends", A.map((r) => r.dividends), S[3]),
        ...(A.some((r) => r.rnd != null) ? [barDs("R&D", A.map((r) => r.rnd), S[4])] : [])] }, options: legendOn(moneyAxis(baseOpts())) });
    }
    if (rowsC.some((r) => r.cash != null)) {
      const p4 = panel(sec, "Cash vs debt");
      const debt = rowsC.map((r) => (r.lt_debt == null && r.st_debt == null ? null : (r.lt_debt || 0) + (r.st_debt || 0)));
      mk($("canvas", p4), { type: "line", data: { labels: rowsC.map(lab), datasets: [
        lineDs("Cash + short-term investments", rowsC.map((r) => (r.cash == null ? null : r.cash + (r.short_investments || 0))), S[0]), lineDs("Debt", debt, S[1])] },
        options: legendOn(moneyAxis(baseOpts())) });
    }
  }

  /* stock */
  const px = d.prices || {};
  const pxEnt = entities.filter((e) => e.ticker && px[e.ticker]);
  try { window.deepSections?.(d); } catch (e) { console.error("deep sections", e); }

  if (pxEnt.length) {
    const sec = section("Stock performance", "% change, all rebased to 0 at start");
    const p = panel(sec, "Share price vs competitors", `<span class="seg"><button data-r="daily" class="on">1Y</button><button data-r="weekly">5Y</button></span>`);
    p.style.gridColumn = "1 / -1";
    $(".cv", p).style.height = "320px";
    const draw = (range) => {
      const base = px[pxEnt[0].ticker][range];
      const labels = base.map((x) => x[0]);
      const ds = pxEnt.map((e) => {
        const ser = px[e.ticker][range], map = new Map(ser.map((x) => [x[0], x[1]]));
        const first = ser.find((x) => x[0] >= labels[0])?.[1] ?? ser[0]?.[1];
        let last = null;
        return lineDs(short(e), labels.map((l) => { if (map.has(l)) last = map.get(l); return last == null || !first ? null : last / first - 1; }), e.color, { borderWidth: e.me ? 3 : 1.5 });
      });
      return { labels, datasets: ds };
    };
    const o = legendOn(pctAxis(baseOpts()));
    o.scales.x.ticks.callback = function (v) { return this.getLabelForValue(v).slice(0, 7); };
    const ch = mk($("canvas", p), { type: "line", data: draw("daily"), options: o });
    p.querySelectorAll(".seg button").forEach((b) => (b.onclick = () => {
      p.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("on", x === b));
      ch.data = draw(b.dataset.r); ch.update();
    }));
  }

  /* competition */
  const withRev = entities.filter((e) => e.metrics && e.metrics.revenue != null);
  if (withRev.length > 1) {
    const fxd = (d.peers || []).filter((p) => p.fx).map((p) => `${p.fx.from}→${p.fx.to} ${p.fx.rate.toFixed(4)}`);
    const sec = section("Competition", fxd.length ? `peers converted to ${CCY} at today's FX (${fxd.join(", ")})` : "");
    const mixed = new Set(entities.map((e) => e.currency || (e.me ? CCY : null)).filter(Boolean)).size > 1;
    const p1 = panel(sec, `Revenue (${m.basis || "TTM"})`);
    const o1 = moneyAxis(baseOpts({ indexAxis: "y" }));
    o1.scales.x.ticks.callback = (v) => money(v, 0); delete o1.scales.y.ticks.callback; o1.scales.y.grid = { display: false };
    o1.plugins.tooltip.callbacks = { label: (c) => `Revenue: ${money(c.raw)}` };
    o1.scales.x.grid = { color: css("--grid") };
    mk($("canvas", p1), { type: "bar", data: { labels: withRev.map(short), datasets: [barDs("Revenue", withRev.map((e) => e.metrics.revenue), withRev.map((e) => e.color), { borderSkipped: "start" })] }, options: o1 });

    if (!mixed) {
      const p2 = panel(sec, "Share of peer-group revenue (proxy for market share)");
      mk($("canvas", p2), { type: "doughnut", data: { labels: withRev.map(short), datasets: [{ data: withRev.map((e) => e.metrics.revenue), backgroundColor: withRev.map((e) => e.color), borderColor: "#04070c", borderWidth: 2, hoverOffset: 10 }] },
        options: { responsive: true, maintainAspectRatio: false, animation: false, cutout: "58%", layout: { padding: { bottom: 18, top: 6 } }, plugins: { legend: { position: "right", labels: { color: css("--ink-2"), usePointStyle: true, boxWidth: 10 } },
          tooltip: { callbacks: { label: (c) => `${c.label}: ${money(c.raw)} (${pct(c.raw / withRev.reduce((s, e) => s + e.metrics.revenue, 0), 1)})` } } } } });
    }
    const p3 = panel(sec, "Revenue growth (YoY)");
    const o3 = pctAxis(baseOpts());
    mk($("canvas", p3), { type: "bar", data: { labels: withRev.map(short), datasets: [barDs("Revenue growth", withRev.map((e) => e.metrics.revenue_growth), withRev.map((e) => e.color))] }, options: o3 });

    if (d.rating?.pillars) {
      const keys = Object.keys(d.rating.pillars);
      const p4 = panel(sec, "Health pillars vs peer average (0–10)");
      mk($("canvas", p4), { type: "radar", data: { labels: keys, datasets: [
        { label: d.company.ticker || "Company", data: keys.map((k) => d.rating.pillars[k]), borderColor: S[0], backgroundColor: S[0] + "33", borderWidth: 2, pointRadius: 3 },
        { label: "Peer average", data: keys.map((k) => d.peer_avg?.[k]), borderColor: S[1], backgroundColor: S[1] + "22", borderWidth: 2, pointRadius: 3 }] },
        options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { position: "top", align: "start", labels: { color: css("--ink-2"), usePointStyle: true, boxWidth: 10 } } },
          scales: { r: { min: 0, max: 10, ticks: { display: false, stepSize: 2 }, grid: { color: css("--grid") }, angleLines: { color: css("--grid") }, pointLabels: { color: css("--ink-2"), font: { size: 12 } } } } } });
    }

    /* heat table: best value per column is darkest */
    const cols = [
      ["Growth", "revenue_growth", (v) => pct(v, 0, true), 1], ["Gross m.", "gross_margin", (v) => pct(v, 0), 1], ["Op. margin", "op_margin", (v) => pct(v, 0), 1],
      ["FCF margin", "fcf_margin", (v) => pct(v, 0), 1], ["ROE", "roe", (v) => pct(v, 0), 1], ["CapEx/Rev", "capex_intensity", (v) => pct(v, 0), 0],
      ["P/E", "pe", (v) => num(v, 0), -1], ["EV/EBITDA", "ev_ebitda", (v) => num(v, 1), -1], ["Net cash", "net_cash", (v) => money(v, 0), 1],
      ["1Y stock", null, (v) => pct(v, 0, true), 1],
    ];
    const stock1y = (e) => { const s = px[e.ticker]?.daily; return s && s.length > 1 ? s.at(-1)[1] / s[0][1] - 1 : null; };
    const val = (e, k) => (k ? e.metrics?.[k] : stock1y(e));
    const p5 = document.createElement("div");
    p5.className = "panel";
    p5.style.gridColumn = "1 / -1";
    const blue = [css("--s1")];
    p5.innerHTML = `<h3>Side-by-side (darker = better within the group)</h3><div style="overflow-x:auto"><table class="heat"><tr><th>Company</th>${cols.map((c) => `<th>${c[0]}</th>`).join("")}<th>Grade</th></tr>` +
      entities.map((e) => `<tr class="${e.me ? "me" : ""}"><td><span class="dot" style="background:${e.color}"></span>${esc(short(e))} <small style="display:inline">${esc((e.name || "").slice(0, 22))}</small></td>` +
        cols.map(([, k, f, dir]) => {
          const v = val(e, k);
          const all = entities.map((x) => val(x, k)).filter((x) => x != null && !(dir === -1 && x <= 0));
          let a = 0;
          if (v != null && dir !== 0 && all.length > 1) {
            const lo = Math.min(...all), hi = Math.max(...all);
            let t = hi === lo ? 0.5 : (v - lo) / (hi - lo);
            if (dir === -1) t = v <= 0 ? 0 : 1 - t;
            a = 0.08 + t * 0.62;
          }
          return `<td style="background:${blue[0]}${Math.round(a * 255).toString(16).padStart(2, "0")};${a > 0.45 ? "color:#fff" : ""}">${f(v)}</td>`;
        }).join("") + `<td><b>${e.rating?.grade || "—"}</b></td></tr>`).join("") + `</table></div>`;
    sec.appendChild(p5);
  }

  /* scores */
  if (d.piotroski || d.altman || d.rating) {
    const sec = section("Financial health scores", "standard academic scores — not buy/sell signals");
    if (d.rating?.pillars) {
      const p = document.createElement("div");
      p.className = "panel";
      p.innerHTML = `<h3>Overall grade (average of 5 pillars)</h3><div style="display:flex;gap:16px;align-items:center"><div class="grade" style="background:${gColor}">${g || "?"}</div><div class="big">${d.rating.overall ?? "—"}<small style="display:inline;font-size:16px">/10</small></div></div>
        <div class="cmp" style="margin-top:12px;grid-template-columns:110px 1fr 40px">${Object.entries(d.rating.pillars).map(([k, v]) => `<span>${k}</span><div class="track" style="background:${css("--surface-2")};border-radius:3px"><div class="bar" style="width:${(v ?? 0) * 10}%;background:${S[0]}"></div></div><b style="text-align:right">${v ?? "—"}</b>`).join("")}</div>`;
      sec.appendChild(p);
    }
    if (d.piotroski) {
      const p = document.createElement("div");
      p.className = "panel";
      const s = d.piotroski.score;
      p.innerHTML = `<h3>Piotroski F-score (${esc(d.piotroski.period)}) — 9 quality tests</h3><div class="big">${s}<small style="display:inline;font-size:16px">/9 · ${s >= 7 ? "strong" : s >= 4 ? "average" : "weak"}</small></div>
        <div class="checks" style="margin-top:8px">${d.piotroski.tests.map((t) => `<span><b style="color:${t.ok ? css("--good") : css("--critical")}">${t.ok ? "✔" : "✖"}</b>${esc(t.name)}</span>`).join("")}</div>`;
      sec.appendChild(p);
    }
    if (d.altman) {
      const p = document.createElement("div");
      p.className = "panel";
      const z = d.altman.z, pos = Math.max(2, Math.min(98, (z / 6) * 100));
      const zl = { safe: ["Safe zone", css("--good")], grey: ["Grey zone", css("--warning")], distress: ["Distress zone", css("--critical")] }[d.altman.zone];
      p.innerHTML = `<h3>Altman Z-score — bankruptcy risk <small style="display:inline">(misleading for banks, insurers, utilities)</small></h3><div class="big">${z}<small style="display:inline;font-size:16px"> · ${zl[0]}</small></div>
        <div class="zwrap"><div class="zbar"><div style="width:30.2%;background:${css("--critical")}"></div><div style="width:19.6%;background:${css("--warning")}"></div><div style="flex:1;background:${css("--good")}"></div></div>
        <span class="zmark" style="left:${pos}%;top:-4px">▼</span></div>
        <div style="display:flex;justify-content:space-between" class="small"><span>0 distress</span><span>1.81</span><span>2.99 safe</span><span>6+</span></div>`;
      sec.appendChild(p);
    }
  }

  try { window.methodology?.(d); } catch (e) { console.error("methodology", e); }
  dash.insertAdjacentHTML("beforeend", `<div class="foot">Sources: ${esc(d.company.source || "uploaded report")}${Object.keys(px).length ? " · prices: Yahoo Finance via yfinance" : ""}${(d.models_used || []).length ? " · AI: " + esc(d.models_used.join(", ")) : ""} · created ${esc(d.created)}.
    Scores and grades are simple heuristics for screening, not investment advice. Verify key numbers against the filing.</div>`);
  document.querySelectorAll("#history li").forEach((li) => li.classList.toggle("on", li.dataset.id === d.id));
}

/* ---------- history, upload, settings ---------- */
async function loadHistory() {
  const list = await (await fetch("/api/analyses")).json();
  const ul = $("#history");
  ul.innerHTML = list.map((x) => `<li data-id="${x.id}"><span class="gr">${esc(x.grade || "?")}</span><span><b>${esc(x.ticker || "")}</b> ${esc((x.name || "").slice(0, 18))}<br><small>${esc(x.period || "")}</small></span><span class="del" title="Delete">✕</span></li>`).join("") || `<li><small>No analyses yet</small></li>`;
  $("#histCnt").textContent = list.length ? list.length : "";
  ul.querySelectorAll("li[data-id]").forEach((li) => {
    li.onclick = async (ev) => {
      if (ev.target.classList.contains("del")) {
        if (!confirm("Delete this analysis?")) return;
        await fetch(`/api/analyses/${li.dataset.id}`, { method: "DELETE" });
        return loadHistory();
      }
      window.openAnalysis ? openAnalysis(li.dataset.id) : render(await (await fetch(`/api/analyses/${li.dataset.id}`)).json());
    };
  });
}

const drop = $("#drop"), fileIn = $("#file");
["dragover", "dragenter"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((e) => drop.addEventListener(e, () => drop.classList.remove("over")));
drop.addEventListener("drop", (ev) => { ev.preventDefault(); if (ev.dataTransfer.files[0]) { fileIn.files = ev.dataTransfer.files; showFile(); } });
fileIn.onchange = showFile;
function showFile() { const f = fileIn.files[0]; drop.classList.toggle("has", !!f); $("#dropText").innerHTML = f ? `<b>${esc(f.name)}</b><br><small>${(f.size / 1e6).toFixed(1)} MB — click to change</small>` : "<b>Drop report here</b>"; }

$("#form").onsubmit = async (ev) => {
  ev.preventDefault();
  const fd = new FormData();
  if (fileIn.files[0]) fd.append("file", fileIn.files[0]);
  fd.append("ticker", $("#ticker").value);
  fd.append("peers", $("#peers").value);
  for (const f of $("#peerFiles").files) fd.append("peer_files", f);
  if (!fileIn.files[0] && !$("#ticker").value.trim()) return setStatus("Add a report or a ticker.", true);
  $("#go").disabled = true;
  const steps = fileIn.files[0] ? ["Uploading…", "Gemini is reading the report…", "Fetching 5-year data from SEC / Yahoo…", "Comparing competitors…", "Writing insights…"] : ["Fetching 5-year data…", "Finding competitors…", "Comparing competitors…", "Writing insights…"];
  let i = 0; setStatus(steps[0]);
  const t = setInterval(() => setStatus(steps[Math.min(++i, steps.length - 1)]), 9000);
  try {
    const r = await fetch("/api/analyze", { method: "POST", body: fd });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || "Failed");
    render(d); setStatus("Done ✔"); loadHistory(); window.afterAnalysis?.(d);
  } catch (e) { setStatus(e.message, true); }
  finally { clearInterval(t); $("#go").disabled = false; }
};
function setStatus(s, err = false) { const el = $("#status"); el.textContent = s; el.classList.toggle("err", err); }

const dlg = $("#settings");
$("#openSettings").onclick = async () => {
  const s = await (await fetch("/api/settings")).json();
  $("#sKey").value = ""; $("#sKeyHint").textContent = s.has_key ? `Key saved (${s.key_hint})` : "No key saved yet";
  $("#sModel").value = s.gemini_model; $("#sUA").value = s.sec_user_agent;
  $("#sDart").value = ""; $("#sDartHint").textContent = s.has_dart ? `Key saved (${s.dart_hint})` : "No key saved (Korean companies use Yahoo, ~5 quarters)";
  dlg.showModal();
};
$("#saveSettings").onclick = async () => {
  await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gemini_api_key: $("#sKey").value, gemini_model: $("#sModel").value, sec_user_agent: $("#sUA").value, dart_api_key: $("#sDart").value }) });
};

loadHistory().then(async () => {
  const [s, dm] = await Promise.all([
    fetch("/api/settings").then((r) => r.json()),
    fetch("/api/demo").then((r) => r.json()).catch(() => ({})),
  ]);
  if (dm.demo && !dm.ai) { setHist(true); setStatus("Public demo: new AI analysis is off. Open any saved report under History →"); }
  else if (dm.demo) setHist(true);
  else if (!s.has_key) setStatus("Tip: add your free Gemini key in ⚙ Settings.");
});

/* ticker search: all NYSE/Nasdaq (SEC list) + other exchanges via Yahoo */
let searchT;
$("#ticker").addEventListener("input", (ev) => {
  clearTimeout(searchT);
  const q = ev.target.value.trim();
  if (q.length < 1 || /\s—\s/.test(q)) return;
  searchT = setTimeout(async () => {
    const r = await (await fetch(`/api/search?q=${encodeURIComponent(q)}`)).json();
    $("#tickerList").innerHTML = r.map((x) => `<option value="${esc(x.ticker)}">${esc(x.name)} · ${esc(x.exchange)}</option>`).join("");
  }, 250);
});

/* ---------- collapsible history (closed by default, remembered) ---------- */
function setHist(open) {
  $("#history").classList.toggle("collapsed", !open);
  $("#histHead").classList.toggle("open", open);
  $("#histHead").setAttribute("aria-expanded", open);
  localStorage.setItem("histOpen", open ? "1" : "0");
}
$("#histHead").onclick = () => setHist($("#history").classList.contains("collapsed"));
$("#histHead").onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#histHead").click(); } };
setHist(localStorage.getItem("histOpen") === "1");

/* ---------- analyst chat ---------- */
const chatLog = [];
function md(t) { return esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>"); }
function addMsg(role, text, cls = "") {
  const el = document.createElement("div");
  el.className = `m ${role === "user" ? "u" : "a"} ${cls}`;
  el.innerHTML = md(text);
  $("#msgs").appendChild(el);
  $("#msgs").scrollTop = $("#msgs").scrollHeight;
  return el;
}
$("#chatFab").onclick = () => {
  const c = $("#chat"); c.hidden = !c.hidden;
  $("#chatCtx").textContent = current ? `${current.company.ticker || current.company.name}` : "no company loaded";
  if (!c.hidden) $("#chatIn").focus();
};
async function ask(q) {
  q = q.trim();
  if (!q) return;
  if (!current) { addMsg("assistant", "Load or analyze a company first, then ask.", "err"); return; }
  addMsg("user", q);
  chatLog.push({ role: "user", text: q });
  const wait = addMsg("assistant", "Thinking", "typing");
  $("#chatIn").value = "";
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: current.id, messages: chatLog.slice(-10) }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || "Failed");
    wait.remove();
    addMsg("assistant", d.answer);
    chatLog.push({ role: "assistant", text: d.answer });
  } catch (e) { wait.remove(); addMsg("assistant", e.message, "err"); }
}
$("#chatForm").onsubmit = (e) => { e.preventDefault(); ask($("#chatIn").value); };
$("#sugg").querySelectorAll("button").forEach((b) => (b.onclick = () => ask(b.textContent)));
function resetChat(d) {
  chatLog.length = 0;
  $("#msgs").innerHTML = `<div class="m a">Ask me anything about <b>${esc(d.company.name)}</b>: numbers, growth, competitors, risks.</div>`;
  $("#chatCtx").textContent = d.company.ticker || d.company.name;
}

/* routing, pages and links between them live in desk.js */
