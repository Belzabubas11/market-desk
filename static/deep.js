/* Deeper analysis layer: research note, DCF valuation, return drivers, capital allocation, balance sheet,
   methodology. Everything is computed in the browser from the statements already in the saved analysis,
   so every report gets it without re-running anything. Uses helpers from app.js (section, mk, money, pct...). */
(function () {
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const median = (a) => { const v = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const h = v.length >> 1; return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2; };
  const div = (a, b) => (a == null || b == null || !b ? null : a / b);
  const pxf = (v) => v == null ? "—" : Math.abs(v) >= 10000 ? Math.round(v).toLocaleString("en-US") : num(v, 2);
  function confidence(p, v) {   // why the DCF may mislead, in plain words
    const w = [];
    if (p.marginAssumed) w.push("free cash flow was negative or thin, so the margin is assumed");
    if (p.gCapped) w.push(`growth was ${pct(p.cagr, 0)} a year, capped at 30%`);
    if (p.cagr != null && p.cagr < -0.05) w.push("revenue has been shrinking");
    if (v && v.tvShare > 0.8) w.push("over 80% of value is in the terminal value");
    return { level: w.length >= 2 ? "Low" : w.length ? "Medium" : "Higher", why: w };
  }
  const FIN = /bank|insurance|capital markets|credit services|mortgage|asset management|financial data|reit/i;

  /* ---------- assumptions shared by note + DCF ---------- */
  const RF = 0.043, ERP = 0.05, KD = 0.055, TAX = 0.21;   // shown in methodology; editable via sliders where it matters

  function baseCase(d) {
    const m = d.metrics || {}, A = (d.annual || []).filter((r) => r.revenue);
    const last = A.at(-1), back = A.length >= 4 ? A.at(-4) : A[0];
    const yrs = A.length >= 4 ? 3 : Math.max(1, A.length - 1);
    const cagr = last && back && back.revenue > 0 && last.revenue > 0 && last !== back ? Math.pow(last.revenue / back.revenue, 1 / yrs) - 1 : null;
    const g = clamp(cagr ?? m.revenue_growth ?? 0.05, -0.05, 0.30);
    let margin = median([...A.slice(-3).map((r) => div(r.fcf, r.revenue)), m.fcf_margin]);
    let marginAssumed = false;
    if (margin == null || margin < 0.02) { margin = Math.max(0.05, (m.op_margin || 0) * 0.7); marginAssumed = true; }
    margin = clamp(margin, -0.1, 0.6);
    const beta = clamp(m.beta ?? 1, 0.5, 2.0);
    const ke = RF + beta * ERP;
    const E = (m.market_cap || 0) / 1e6, D = m.debt || 0;
    const wacc = clamp(E + D > 0 ? (E * ke + D * KD * (1 - TAX)) / (E + D) : ke, 0.06, 0.16);
    return { rev0: m.revenue, g, cagr, margin, marginAssumed, wacc, ke, beta, tg: 0.025, netCash: m.net_cash || 0, mcap: E, price: m.price, gCapped: cagr != null && cagr > 0.30 };
  }

  function dcf(p) {
    const rows = [];
    let rev = p.rev0, pv = 0;
    for (let t = 1; t <= 10; t++) {
      const g = t <= 5 ? p.g : p.g + (p.tg - p.g) * ((t - 5) / 5);
      rev *= 1 + g;
      const fcf = rev * p.margin, df = Math.pow(1 + p.wacc, t);
      pv += fcf / df;
      rows.push({ t, g, rev, fcf, pv: fcf / df });
    }
    const spread = Math.max(p.wacc - p.tg, 0.005);
    const tv = rows[9].fcf * (1 + p.tg) / spread, tvPv = tv / Math.pow(1 + p.wacc, 10);
    const ev = pv + tvPv, equity = ev + p.netCash;
    const upside = p.mcap > 0 ? equity / p.mcap - 1 : null;
    return { rows, pv, tv, tvPv, ev, equity, upside, perShare: p.price && p.mcap ? p.price * equity / p.mcap : null, tvShare: ev ? tvPv / ev : null };
  }

  function impliedGrowth(p) {   // reverse DCF: growth (years 1-5) that makes value = market cap
    if (!(p.mcap > 0) || !(p.margin > 0)) return null;
    let lo = -0.5, hi = 1.5;
    const f = (g) => dcf({ ...p, g }).equity - p.mcap;
    if (f(lo) > 0 || f(hi) < 0) return null;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; f(mid) > 0 ? (hi = mid) : (lo = mid); }
    return (lo + hi) / 2;
  }

  function returns(d) {   // DuPont + ROIC per fiscal year
    return (d.annual || []).filter((r) => r.revenue && r.total_assets && r.equity).map((r) => {
      const nm = r.net_income / r.revenue, at = r.revenue / r.total_assets, em = r.total_assets / r.equity;
      const ic = r.equity + (r.lt_debt || 0) + (r.st_debt || 0) - (r.cash || 0) - (r.short_investments || 0);
      const roic = r.operating_income != null && ic > 0 ? (r.operating_income * (1 - TAX)) / ic : null;
      return { label: r.label, nm, at, em, roe: nm * at * em, roic };
    });
  }

  /* ---------- research note (top of report) ---------- */
  window.researchNote = function (d, dash) {
    const m = d.metrics || {}, q = d.quote || {}, ins = d.insights || {}, fin = FIN.test(d.company.industry || "");
    const p = baseCase(d), v = fin ? null : dcf(p), ig = fin ? null : impliedGrowth(p);
    const R = returns(d).at(-1);
    const kv = (k, val, hint = "") => `<div class="kv"><span>${k}</span><b title="${esc(hint)}">${val}</b></div>`;
    const top = (arr) => [...(arr || [])].sort((a, b) => b.weight - a.weight).slice(0, 3).map((x) => `<li>${esc(x.text)}</li>`).join("");
    const box = document.createElement("div");
    box.className = "note";
    box.innerHTML = `
      <div class="note-head"><div><div class="kicker">Research note · ${esc(new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }))}</div>
        <h2 class="serif">${esc(d.company.name)}: ${v && v.upside != null ? (v.upside > 0.15 ? "base-case value above the market price" : v.upside < -0.15 ? "the price already assumes more than history shows" : "priced close to base-case value") : "financial profile"}</h2></div>
        <button type="button" class="ghost no-print" onclick="window.print()" title="Save this report as a PDF">⤓ Download PDF</button></div>
      <div class="note-grid">
        <div>${kv("Price", q.price != null ? `${pxf(q.price)} ${esc(q.currency || "")}` : "—")}${kv("Market cap", money(p.mcap))}${kv("Enterprise value", money(q.enterprise_value ? q.enterprise_value / 1e6 : null))}${kv("P/E · forward", `${num(m.pe, 1)} · ${num(m.forward_pe, 1)}`)}${kv("EV / EBITDA", num(m.ev_ebitda, 1))}${kv("FCF yield", pct(m.fcf_yield))}</div>
        <div>${kv("Revenue " + (m.basis || "TTM"), money(m.revenue))}${kv("Revenue CAGR (3y)", pct(p.cagr, 1, true))}${kv("Operating margin", pct(m.op_margin))}${kv("ROIC (last FY)", pct(R?.roic), "after-tax operating profit / (equity + debt − cash)")}${kv("ROE (last FY)", pct(R?.roe))}${kv(m.net_cash >= 0 ? "Net cash" : "Net debt", money(Math.abs(m.net_cash ?? 0)))}</div>
        <div>${fin ? `<p class="small2">DCF on free cash flow does not fit banks and insurers (debt is their raw material). Use P/B and ROE instead: P/B ${num(m.pb, 2)}, ROE ${pct(m.roe)}.</p>` :
          `${kv("DCF value (base case)", v.perShare != null ? `${pxf(v.perShare)} ${esc(q.currency || "")}` : money(v.equity))}${kv("vs market", `<span class="${cls(v.upside)}">${pct(v.upside, 0, true)}</span>`)}${kv("Growth priced in", ig != null ? `${pct(ig, 1)} / yr` : "—", "reverse DCF: yearly revenue growth for 5 years that justifies today's price, with base-case margin and WACC")}${kv("Growth last 3y", pct(p.cagr, 1))}${kv("WACC", pct(p.wacc), `CAPM: ${pct(RF)} + β ${num(p.beta, 2)} × ${pct(ERP)}`)}${kv("Model confidence", `<span class="${{ Low: "down", Medium: "", Higher: "up" }[confidence(p, v).level]}">${confidence(p, v).level}</span>`, confidence(p, v).why.join("; ") || "inputs come from a steady record")}`}</div>
      </div>
      ${ins.good || ins.bad ? `<div class="note-cols"><div><h4 class="up">Bull points</h4><ul>${top(ins.good)}</ul></div><div><h4 class="down">Bear points</h4><ul>${top(ins.bad)}</ul></div></div>` : ""}
      ${!fin && ig != null && p.cagr != null ? `<p class="small2" style="margin-top:8px">Reading: the market price implies about <b>${pct(ig, 0)}</b> yearly revenue growth for five years at a ${pct(p.margin, 0)} free-cash-flow margin; the company grew <b>${pct(p.cagr, 0)}</b> a year over the last three. ${ig > p.cagr + 0.05 ? "The price asks for faster growth than the record shows." : ig < p.cagr - 0.05 ? "The price asks for slower growth than the record shows." : "The price is roughly in line with the record."}</p>` : ""}`;
    dash.appendChild(box);
  };

  /* ---------- deep sections (after cash flow) ---------- */
  window.deepSections = function (d) {
    const S = SERIES(), m = d.metrics || {}, A = d.annual || [], Q = d.quarters || [];
    const fin = FIN.test(d.company.industry || "");

    /* 1. DCF */
    if (!fin && m.revenue && m.market_cap) {
      const sec = section("Valuation: discounted cash flow", "drag the assumptions · 10-year model · values in " + CCY);
      sec.className = "";
      const p = baseCase(d), base = { ...p };
      const wrap = document.createElement("div");
      wrap.className = "dcf";
      const sl = (k, label, min, max, step) => `<label class="sl"><span>${label} <b id="dcf_${k}"></b></span><input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${p[k]}"></label>`;
      wrap.innerHTML = `
        <div class="panel"><h3>Assumptions</h3>
          ${sl("g", "Revenue growth, years 1–5", -0.1, 0.4, 0.005)}
          ${sl("margin", "Free-cash-flow margin", -0.1, 0.6, 0.005)}
          ${sl("wacc", "Discount rate (WACC)", 0.05, 0.16, 0.0025)}
          ${sl("tg", "Terminal growth", 0, 0.04, 0.0025)}
          <button type="button" class="ghost" id="dcfReset" style="margin-top:6px">Reset to base case</button>
          <p class="small2" style="margin-top:10px">Base case from the record: growth = 3-year revenue CAGR${p.gCapped ? ` (${pct(p.cagr, 0)}, capped at 30%)` : ""}, fading to terminal growth in years 6–10; margin = median of the last 3 years${p.marginAssumed ? " (negative or thin, so 70% of operating margin is assumed instead)" : ""}; WACC = CAPM with β ${num(p.beta, 2)}.</p></div>
        <div class="panel"><h3>Result</h3><div class="dcf-out" id="dcfOut"></div><div class="cv" style="height:200px"><canvas id="dcfChart"></canvas></div></div>
        <div class="panel"><h3>Sensitivity: value vs market cap</h3><div id="dcfSens"></div><p class="small2">Rows: discount rate. Columns: terminal growth. Other inputs as set on the left.</p></div>`;
      sec.appendChild(wrap);
      let chart = null;
      const draw = () => {
        const v = dcf(p), ig = impliedGrowth(p);
        Object.keys({ g: 1, margin: 1, wacc: 1, tg: 1 }).forEach((k) => ($("#dcf_" + k).textContent = pct(p[k], k === "wacc" || k === "tg" ? 2 : 1)));
        $("#dcfOut").innerHTML = `
          <div class="big ${cls(v.upside)}">${v.perShare != null ? pxf(v.perShare) : money(v.equity)}<small style="display:inline;font-size:15px"> ${v.perShare != null ? "per share" : "equity value"} · ${pct(v.upside, 0, true)} vs price ${pxf(p.price)}</small></div>
          ${(() => { const c = confidence(p, v); return `<div class="small2" style="margin-bottom:6px">Model confidence: <b class="${{ Low: "down", Medium: "", Higher: "up" }[c.level]}">${c.level}</b>${c.why.length ? " (" + esc(c.why.join("; ")) + ")" : ""}</div>`; })()}
          <div class="small2">Enterprise value ${money(v.ev)} = cash flows yrs 1–10 ${money(v.pv)} + terminal value ${money(v.tvPv)} (${pct(v.tvShare, 0)} of total) · ${p.netCash >= 0 ? "+ net cash" : "− net debt"} ${money(Math.abs(p.netCash))} = equity ${money(v.equity)} vs market cap ${money(p.mcap)}.
          ${ig != null ? `<br>Reverse DCF: today's price implies <b>${pct(ig, 1)}</b> yearly growth in years 1–5 at these other inputs.` : ""}
          ${v.tvShare > 0.8 ? `<br><span class="down">Over 80% of the value sits in the terminal value: the result is very sensitive to the long-run inputs.</span>` : ""}</div>`;
        const labels = v.rows.map((r) => "Y" + r.t);
        if (!chart) {
          const o = legendOn(moneyAxis(baseOpts()));
          chart = mk($("#dcfChart"), { type: "bar", data: { labels, datasets: [barDs("Revenue", v.rows.map((r) => r.rev), S[0]), barDs("Free cash flow", v.rows.map((r) => r.fcf), S[2])] }, options: o });
        } else {
          chart.data.datasets[0].data = v.rows.map((r) => r.rev); chart.data.datasets[1].data = v.rows.map((r) => r.fcf); chart.update();
        }
        const ws = [-0.02, -0.01, 0, 0.01, 0.02].map((x) => p.wacc + x), ts = [0.015, 0.02, 0.025, 0.03, 0.035];
        $("#dcfSens").innerHTML = `<table class="heat sens"><tr><th>WACC \\ g</th>${ts.map((t) => `<th>${pct(t, 1)}</th>`).join("")}</tr>` +
          ws.map((w) => `<tr><th>${pct(w, 1)}</th>${ts.map((t) => { const u = dcf({ ...p, wacc: w, tg: t }).upside; const a = clamp(Math.abs(u ?? 0), 0, 1);
            return `<td style="background:${u >= 0 ? `rgba(61,220,151,${0.12 + a * 0.5})` : `rgba(255,92,108,${0.12 + a * 0.5})`}">${pct(u, 0, true)}</td>`; }).join("")}</tr>`).join("") + "</table>";
      };
      wrap.querySelectorAll("input[type=range]").forEach((i) => (i.oninput = () => { p[i.dataset.k] = +i.value; draw(); }));
      $("#dcfReset").onclick = () => { Object.assign(p, base); wrap.querySelectorAll("input[type=range]").forEach((i) => (i.value = p[i.dataset.k])); draw(); };
      draw();
    }

    /* 2. Return drivers */
    const R = returns(d);
    if (R.length >= 2) {
      const sec = section("What drives returns", "DuPont: ROE = net margin × asset turnover × leverage · ROIC = after-tax operating profit ÷ invested capital");
      const p1 = panel(sec, "Return on equity vs return on invested capital");
      const o = legendOn(pctAxis(baseOpts()));
      mk($("canvas", p1), { type: "line", data: { labels: R.map((r) => r.label), datasets: [lineDs("ROE", R.map((r) => r.roe), S[0], { pointRadius: 3 }), lineDs("ROIC", R.map((r) => r.roic), S[2], { pointRadius: 3 }), lineDs("WACC (today)", R.map(() => baseCase(d).wacc), css("--muted"), { borderDash: [5, 4] })] }, options: o });
      const t = document.createElement("div");
      t.className = "panel";
      const last = R.at(-1), first = R[0];
      const why = (k, nm) => { const a = first[k], b = last[k]; return a && b ? `${nm} ${b > a ? "rose" : "fell"} from ${k === "nm" ? pct(a) : num(a, 2) + "×"} to ${k === "nm" ? pct(b) : num(b, 2) + "×"}` : ""; };
      t.innerHTML = `<h3>DuPont breakdown</h3><div style="overflow-x:auto"><table class="t"><tr><th>Year</th><th class="num">Net margin</th><th class="num">Asset turnover</th><th class="num">Leverage</th><th class="num">ROE</th><th class="num">ROIC</th></tr>
        ${R.map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${pct(r.nm)}</td><td class="num">${num(r.at, 2)}×</td><td class="num">${num(r.em, 2)}×</td><td class="num ${cls(r.roe)}">${pct(r.roe)}</td><td class="num ${cls(r.roic - baseCase(d).wacc)}">${pct(r.roic)}</td></tr>`).join("")}</table></div>
        <p class="small2">${[why("nm", "Net margin"), why("at", "asset turnover"), why("em", "leverage")].filter(Boolean).join("; ")}. ROIC above the cost of capital (${pct(baseCase(d).wacc)}) means each dollar reinvested creates value; below it destroys value.</p>`;
      sec.appendChild(t);
    }

    /* 3. Capital allocation & earnings quality */
    const C = A.filter((r) => r.ocf);
    if (C.length >= 2) {
      const sec = section("Capital allocation & earnings quality", "where operating cash went, dilution, and how much profit turned into cash");
      const p1 = panel(sec, "Uses of operating cash flow");
      const o = legendOn(moneyAxis(baseOpts()));
      o.scales.x.stacked = true; o.scales.y.stacked = true;
      mk($("canvas", p1), { type: "bar", data: { labels: C.map((r) => r.label), datasets: [
        barDs("CapEx", C.map((r) => r.capex || 0), S[0], { stack: "u" }), barDs("Buybacks", C.map((r) => r.buybacks || 0), S[2], { stack: "u" }),
        barDs("Dividends", C.map((r) => r.dividends || 0), S[3], { stack: "u" }),
        { type: "line", label: "Operating cash flow", data: C.map((r) => r.ocf), borderColor: S[7], backgroundColor: S[7], borderWidth: 2.5, pointRadius: 4, tension: 0 }] }, options: o });
      const rows = C.map((r, i) => {
        const prev = C[i - 1], avgA = prev ? (r.total_assets + prev.total_assets) / 2 : r.total_assets;
        return { label: r.label, conv: div(r.fcf, r.net_income), accr: r.net_income != null && avgA ? (r.net_income - r.ocf) / avgA : null,
          dil: prev && prev.diluted_shares && r.diluted_shares ? r.diluted_shares / prev.diluted_shares - 1 : null,
          ret: div((r.buybacks || 0) + (r.dividends || 0), r.fcf > 0 ? r.fcf : null), rnd: div(r.rnd, r.revenue), capi: div(r.capex, r.revenue) };
      });
      const t = document.createElement("div");
      t.className = "panel";
      const lr = rows.at(-1);
      t.innerHTML = `<h3>Quality checks</h3><div style="overflow-x:auto"><table class="t"><tr><th>Year</th><th class="num" title="Free cash flow ÷ net income">FCF / NI</th><th class="num" title="(Net income − operating cash flow) ÷ average assets. High positive = profits not backed by cash">Accruals</th><th class="num" title="Change in diluted share count">Share count</th><th class="num" title="(Buybacks + dividends) ÷ free cash flow">Paid out of FCF</th><th class="num">R&amp;D / sales</th><th class="num">CapEx / sales</th></tr>
        ${rows.map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${r.conv == null ? "—" : num(r.conv, 2) + "×"}</td><td class="num ${r.accr > 0.05 ? "down" : ""}">${pct(r.accr)}</td><td class="num ${r.dil > 0.01 ? "down" : r.dil < -0.005 ? "up" : ""}">${pct(r.dil, 1, true)}</td><td class="num">${pct(r.ret, 0)}</td><td class="num">${pct(r.rnd)}</td><td class="num">${pct(r.capi)}</td></tr>`).join("")}</table></div>
        <p class="small2">${lr.accr != null ? (lr.accr > 0.05 ? "Accruals are high: reported profit ran well ahead of cash. Check receivables and inventory." : "Profits are backed by cash (low accruals).") : ""}
        ${lr.dil != null ? (lr.dil > 0.01 ? ` Share count grew ${pct(lr.dil, 1)}: owners were diluted.` : lr.dil < -0.005 ? ` Share count fell ${pct(-lr.dil, 1)}: buybacks raised each owner's slice.` : " Share count roughly flat.") : ""}</p>`;
      sec.appendChild(t);
    }

    /* 4. Balance sheet trend */
    const B = Q.filter((r) => r.total_assets);
    if (B.length >= 4) {
      const sec = section("Balance sheet trend", `${B.length} quarters`);
      const nd = B.map((r) => (r.lt_debt || 0) + (r.st_debt || 0) - (r.cash || 0) - (r.short_investments || 0));
      const p1 = panel(sec, "Net debt (below zero = net cash)");
      mk($("canvas", p1), { type: "bar", data: { labels: B.map(lab), datasets: [barDs("Net debt", nd, nd.map((v) => (v > 0 ? css("--critical") : css("--good"))))] }, options: moneyAxis(baseOpts()) });
      const p2 = panel(sec, "Liquidity and leverage");
      const o = legendOn(baseOpts());
      o.scales.y.ticks.callback = (v) => num(v, 1) + "×";
      mk($("canvas", p2), { type: "line", data: { labels: B.map(lab), datasets: [
        lineDs("Current ratio", B.map((r) => div(r.current_assets, r.current_liabilities)), S[0], { pointRadius: 2 }),
        lineDs("Debt / equity", B.map((r) => div((r.lt_debt || 0) + (r.st_debt || 0), r.equity)), S[3], { pointRadius: 2 }),
        lineDs("Liabilities / assets", B.map((r) => div(r.total_liabilities, r.total_assets)), S[5], { pointRadius: 2 })] }, options: o });
    }
  };

  /* ---------- methodology (end of report) ---------- */
  window.methodology = function (d) {
    const p = baseCase(d);
    const box = document.createElement("details");
    box.className = "panel method";
    box.innerHTML = `<summary><b>Methodology & sources</b> <span class="small2">how every number on this page is made</span></summary>
      <ul class="small2">
        <li><b>Statements:</b> ${esc(d.company.source || "uploaded report")} (quarterly and annual income statement, balance sheet, cash flow). TTM = sum of the last four quarters. Prices and market data: Yahoo Finance.</li>
        <li><b>Free cash flow</b> = operating cash flow − capital expenditure. <b>FCF yield</b> = TTM FCF ÷ market cap.</li>
        <li><b>DCF:</b> 10 years. Revenue grows at the chosen rate for years 1–5 and fades linearly to terminal growth by year 10. FCF = revenue × FCF margin. Terminal value = FCF<sub>10</sub> × (1 + g) ÷ (WACC − g) (Gordon growth). Equity = enterprise value + net cash. Per-share value = price × equity ÷ market cap (avoids share-count currency mismatches).</li>
        <li><b>WACC:</b> cost of equity by CAPM = risk-free ${pct(RF, 1)} + β (${num(p.beta, 2)}, capped 0.5–2.0) × equity risk premium ${pct(ERP, 1)}; pre-tax cost of debt ${pct(KD, 1)}, tax ${pct(TAX, 0)}; weights = market cap and book debt. Result clamped to 6–16%.</li>
        <li><b>Reverse DCF:</b> solves (bisection) for the years 1–5 growth rate that makes DCF equity equal to market cap, holding margin, WACC and terminal growth.</li>
        <li><b>DuPont:</b> ROE = (net income ÷ revenue) × (revenue ÷ total assets) × (total assets ÷ equity), year-end balances. <b>ROIC</b> = operating income × (1 − ${pct(TAX, 0)}) ÷ (equity + debt − cash − short-term investments).</li>
        <li><b>Accruals ratio</b> = (net income − operating cash flow) ÷ average total assets (Sloan, 1996). <b>Piotroski F-score</b> (Piotroski, 2000) and <b>Altman Z-score</b> (Altman, 1968) as published.</li>
        <li><b>Limits:</b> no adjustment for stock-based compensation, leases or one-off items; DCF ignores future dilution. Banks and insurers are not valued by DCF. AI text (good/bad, outlook) is generated by Google Gemini from these figures and can be wrong. Not investment advice.</li>
      </ul>`;
    $("#dash").appendChild(box);
  };
})();
