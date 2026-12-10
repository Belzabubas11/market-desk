/* Market Desk: router + pages (Home paper, Stocks screener, Stock page, Insiders, Congress, Metals, Signals, Reports).
   Uses helpers from app.js: $, esc, css, render() (deep AI analysis into #dash). */
(() => {
  const view = $("#view");
  const api = async (u, opt) => { const r = await fetch(u, opt); const d = await r.json(); if (!r.ok) throw new Error(d.detail || r.statusText); return d; };
  const C = { cards: {}, home: null, screener: null, congress: null, insiders: null, metals: null };
  let deskCharts = [];
  const killCharts = () => { deskCharts.forEach((c) => c.destroy()); deskCharts = []; };

  /* ---------- formatting ---------- */
  const usd = (x, dp = 1) => {
    if (x == null || isNaN(x)) return "—";
    const a = Math.abs(x), s = x < 0 ? "-" : "";
    return a >= 1e12 ? `${s}$${(a / 1e12).toFixed(2)}T` : a >= 1e9 ? `${s}$${(a / 1e9).toFixed(dp)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(dp)}M`
      : a >= 1e3 ? `${s}$${(a / 1e3).toFixed(0)}K` : `${s}$${a.toFixed(a < 10 ? 2 : 0)}`;
  };
  const usdM = (m) => usd(m == null ? null : m * 1e6);
  const pc = (x, dp = 1, sign = true) => x == null || isNaN(x) ? "—" : `${sign && x > 0 ? "+" : ""}${(x * 100).toFixed(dp)}%`;
  const cl = (x) => x == null ? "flat" : x > 0 ? "up" : x < 0 ? "down" : "flat";
  const px = (x, ccy = "USD") => x == null ? "—" : (ccy === "USD" ? "$" : ccy === "EUR" ? "€" : ccy === "GBp" ? "" : ccy === "GBP" ? "£" : "") + x.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (ccy === "GBp" ? "p" : ["USD", "EUR", "GBP", "GBp"].includes(ccy) ? "" : " " + ccy);
  const ago = (d) => {
    if (!d) return "";
    const t = typeof d === "number" ? d * 1000 : Date.parse(d);
    const h = (Date.now() - t) / 36e5;
    return h < 1 ? `${Math.max(1, Math.round(h * 60))}m ago` : h < 24 ? `${Math.round(h)}h ago` : h < 48 ? "yesterday" : `${Math.round(h / 24)}d ago`;
  };
  const fdate = (s) => s ? new Date(s + (s.length === 10 ? "T00:00:00" : "")).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";
  const scol = (s) => s == null ? css("--muted") : s >= 70 ? css("--s3") : s >= 55 ? css("--s1") : s >= 40 ? css("--s4") : css("--critical");
  const badge = (s, band) => s == null ? `<span class="badge" style="background:var(--surface-2);color:var(--muted)">n/a</span>`
    : `<span class="badge" style="background:${scol(s)}22;color:${scol(s)};border:1px solid ${scol(s)}55">${s} · ${esc(band || "")}</span>`;
  const tkLink = (t) => `<span class="tk" data-go="#/stock/${encodeURIComponent(t)}">${esc(t)}</span>`;
  const go = (h) => { if (location.hash !== h) location.hash = h; else route(); };
  const loading = (msg) => `<div class="muted loading" style="padding:40px 0">${esc(msg)}…</div>`;
  view.addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (g) { e.preventDefault(); go(g.dataset.go); } });

  /* ---------- watchlist ---------- */
  let WL = [];
  const loadWL = async () => (WL = await api("/api/watchlist"));
  let DEMO = null;
  const demoNote = (msg) => { const n = document.createElement("div"); n.className = "toast"; n.textContent = msg; document.body.appendChild(n); setTimeout(() => n.remove(), 4200); };
  const saveWL = async (list) => {
    if (DEMO?.demo && !DEMO.public) { demoNote("Public demo: the watchlist is fixed. Run Market Desk on your own PC to choose your names."); return WL; } WL = await api("/api/watchlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tickers: list }) }); C.home = null; return WL; };
  const toggleWL = async (t) => saveWL(WL.includes(t) ? WL.filter((x) => x !== t) : [...WL, t]);

  /* ---------- router ---------- */
  const pages = ["home", "stocks", "stock", "insiders", "congress", "metals", "signals", "reports", "help"];
  async function route() {
    const [, name = "home", arg = ""] = (location.hash || "#/home").split("/");
    const a = decodeURIComponent(arg);
    let page = name === "analysis" ? "reports" : pages.includes(name) ? name : "home";
    pages.forEach((p) => ($("#p-" + p).hidden = p !== page));
    document.querySelectorAll(".rail a").forEach((x) => x.classList.toggle("on", x.dataset.r === (page === "stock" ? "stocks" : page)));
    document.body.classList.toggle("has-company", page === "stock" || name === "analysis");
    killCharts();
    parkDash();
    window.scrollTo(0, 0);
    try {
      if (page === "home") await pageHome();
      else if (page === "stocks") await pageStocks();
      else if (page === "stock") await pageStock(a.toUpperCase());
      else if (page === "insiders") await pageInsiders();
      else if (page === "congress") await pageCongress(a);
      else if (page === "metals") await pageMetals();
      else if (page === "signals") pageSignals(a.toUpperCase());
      else if (page === "reports") await pageReports(name === "analysis" ? a : "");
      else if (page === "help") pageHelp();
    } catch (e) {
      const el = $("#p-" + page);
      el.querySelectorAll(".loading, .banner.red").forEach((x) => x.remove());
      const down = /failed to fetch|networkerror|load failed/i.test(e.message);
      el.insertAdjacentHTML("beforeend", down
        ? `<div class="banner red"><b>Market Desk is not running.</b> Double-click <b>start.bat</b> in the Financial Statements Reader folder, keep its black window open, then <a class="lnk" onclick="location.reload()">reload</a>.</div>`
        : `<div class="banner red">${esc(e.message)} · <a class="lnk" onclick="location.reload()">Try again</a></div>`);
    }
  }
  window.addEventListener("hashchange", route);
  /* the report view (#dash) is moved into pages; park it before any page redraws, or innerHTML would destroy it */
  function parkDash() { const d = $("#dash"), home = $("#dashHome"); if (d && d.parentElement !== home) home.appendChild(d); }

  /* ======================= HOME: the morning paper ======================= */
  function greet() { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; }

  async function pageHome() {
    const el = $("#p-home");
    if (!C.home) {
      el.innerHTML = `<div class="paper">${mastHTML()}${loading("Fetching your names")}</div>`;
      C.home = await api("/api/home");
    }
    const h = C.home;
    drawHome(h, C.paper);
    if (h.watchlist.length && !C.paper) {
      try { const p = await api("/api/paper"); C.paper = p.paper; C.home = p.home; if (location.hash.startsWith("#/home") || !location.hash) drawHome(C.home, C.paper); }
      catch (e) { $("#leadBox") && ($("#leadBox").innerHTML = `<div class="banner red">${esc(e.message)}</div>`); }
    }
    updateAlerts(C.home);
  }

  function mastHTML() {
    return `<div class="paper-top"><span>${greet()} · ${new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span><span>Your private edition</span></div>
      <div class="masthead-mark">◆</div><div class="masthead">Market Desk</div><hr class="rule2">`;
  }

  function drawHome(h, p) {
    const el = $("#p-home");
    const names = h.names || [];
    const sp = h.market.find((m) => m.ticker === "^GSPC"), vix = h.market.find((m) => m.ticker === "^VIX");
    const moodAuto = sp ? `Markets ${sp.chg1d > 0.004 ? "firmer" : sp.chg1d < -0.004 ? "softer" : "flat"} (S&P ${pc(sp.chg1d)}), volatility ${!vix ? "unknown" : vix.price >= 30 ? "high" : vix.price >= 20 ? "elevated" : vix.price >= 15 ? "normal" : "low"} (VIX ${vix ? vix.price.toFixed(1) : "—"})` : "";
    const own = names.map((n) => `<span class="chip" data-go="#/stock/${encodeURIComponent(n.ticker)}">${esc(n.ticker)}<i class="${cl(n.chg1d)}">${pc(n.chg1d)}</i></span>`).join("");
    el.innerHTML = `<div class="paper">${mastHTML()}
      <div class="moodrow"><div class="mood"><b>${esc(moodAuto)}</b>${names.length ? ` — tracking your <b>${names.length} names</b>` : ""}</div>
        ${names.length ? `<button class="ringbtn" id="rewrite" title="Rewrite today's paper">↻</button>` : ""}</div>
      <hr class="rule1">
      <div class="own"><span class="label">What I own (${names.length})</span>${own}<span style="flex:1"></span><a class="lnk" id="editOwn">Add or remove</a></div>
      <div id="ownEditor" hidden></div>
      <hr class="rule1">
      ${names.length ? `<div class="cols">
        <div id="leadBox">${p ? leadHTML(p) : `<div class="lead-h" style="opacity:.5">Writing today's paper…</div><div class="muted">Reading the moves, headlines and filings for your names (10–30 s).</div>`}</div>
        <div class="right"><div class="label">Your names in the news</div>
          <div class="ticks">${names.map((n) => `<span>${esc(n.ticker)} <span class="${cl(n.chg1d)}">${pc(n.chg1d)}</span></span>`).join("")}</div>
          ${(p?.names?.length ? p.names.map((x) => `<div class="news-item"><span class="tk" data-go="#/stock/${encodeURIComponent(x.ticker)}">${esc(x.ticker)}</span>${esc(x.line)}</div>`).join("")
            : names.flatMap((n) => (n.news || []).slice(0, 1).map((x) => `<div class="news-item"><span class="tk" data-go="#/stock/${encodeURIComponent(n.ticker)}">${esc(n.ticker)}</span>${esc(x.title)} <span class="when">· ${ago(x.date)}</span></div>`)).join(""))}
        </div></div>` : emptyOwnHTML()}
      ${earningsHTML(h)}
      ${upcomingHTML(h)}
      ${smartHTML(h)}
      <h3 class="sect">Markets</h3><div class="mkt">${h.market.map((m) => `<div class="m"><div class="n">${esc(m.name)}</div><div class="v">${m.ticker === "^TNX" ? m.price.toFixed(2) + "%" : m.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div><div class="mono ${cl(m.chg1d)}" style="font-size:12px">${pc(m.chg1d)} today · ${pc(m.chg1m)} 1m</div></div>`).join("")}</div>
      <p class="small2" style="margin-top:30px">Market Desk is a reading of public data (Yahoo Finance, SEC EDGAR, U.S. House disclosures), not investment advice.</p>
    </div>`;
    $("#editOwn").onclick = () => ownEditor();
    $("#rewrite") && ($("#rewrite").onclick = async () => { $("#leadBox").innerHTML = `<div class="lead-h" style="opacity:.5">Rewriting…</div>`; try { const r = await api("/api/paper?fresh=true"); C.paper = r.paper; C.home = r.home; drawHome(C.home, C.paper); } catch (e) { $("#leadBox").innerHTML = `<div class="banner red">${esc(e.message)}</div>`; } });
    el.querySelectorAll(".flow-mini").forEach((f) => { const n = h.recent_earnings.find((x) => x.ticker === f.dataset.t); if (n) f.innerHTML = sankeySVG(n, 470, 250, true); });
    if (!names.length) bindQuickAdd();
  }

  function leadHTML(p) {
    return `<h2 class="lead-h">${esc(p.headline)}</h2>
      <div class="byline"><span class="mark">◆</span>Written for you by Market Desk${p.written ? " · " + esc(p.written) : ""}${p.model ? "" : " · without AI"}</div>
      ${(p.lead || []).map((x) => `<p class="lead-p">${esc(x)}</p>`).join("")}
      ${p.watch?.length ? `<div class="label" style="margin-top:18px">What to watch</div><ul class="watch">${p.watch.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}`;
  }

  function emptyOwnHTML() {
    return `<div class="empty-own"><h2 class="serif">Tell Market Desk what you own</h2>
      <p class="muted">Add your stocks, funds or metals. Every visit you get one page about those names: what moved, why, who bought and who sold.</p>
      <div style="display:flex;gap:8px;max-width:420px;margin:14px auto"><input id="qaIn" placeholder="Ticker, e.g. NVDA"><button id="qaGo">Add</button></div>
      <div class="chips2" style="justify-content:center">${["NVDA", "MSFT", "AAPL", "AMZN", "PLTR", "GLD", "SPY"].map((t) => `<button data-add="${t}">+ ${t}</button>`).join("")}</div></div>`;
  }
  function bindQuickAdd() {
    const add = async (t) => { t = t.trim().toUpperCase(); if (!t) return; await saveWL([...WL, t]); C.paper = null; pageHome(); };
    $("#qaGo").onclick = () => add($("#qaIn").value);
    $("#qaIn").onkeydown = (e) => e.key === "Enter" && add(e.target.value);
    document.querySelectorAll("[data-add]").forEach((b) => (b.onclick = () => add(b.dataset.add)));
  }
  function ownEditor() {
    const ed = $("#ownEditor");
    ed.hidden = !ed.hidden;
    if (ed.hidden) return;
    const draw = () => {
      ed.innerHTML = `<div class="pcard" style="margin:12px 0"><div class="chips2">${WL.map((t) => `<button data-del="${esc(t)}">${esc(t)} ✕</button>`).join("") || '<span class="muted">Nothing yet</span>'}</div>
        <div style="display:flex;gap:8px;max-width:440px"><input id="ownIn" placeholder="Add ticker (NVDA, ASML.AS, GC=F for gold)"><button id="ownAdd">Add</button><button class="ghost" id="ownDone">Done</button></div></div>`;
      ed.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => { await saveWL(WL.filter((x) => x !== b.dataset.del)); draw(); }));
      const add = async () => { const v = $("#ownIn").value.trim().toUpperCase(); if (v) { await saveWL([...WL, v]); draw(); } };
      $("#ownAdd").onclick = add;
      $("#ownIn").onkeydown = (e) => e.key === "Enter" && add();
      $("#ownDone").onclick = () => { C.home = null; C.paper = null; pageHome(); };
    };
    draw();
  }

  function earningsHTML(h) {
    if (!h.recent_earnings?.length) return "";
    return `<h3 class="sect">Earnings</h3><div class="grid2">${h.recent_earnings.map((e) => {
      const margin = e.net_income != null && e.revenue ? e.net_income / e.revenue : null;
      return `<div class="pcard earn-card"><div class="co"><b data-go="#/stock/${encodeURIComponent(e.ticker)}" style="cursor:pointer">${esc(e.ticker)}</b>${esc(e.name)} · quarter to ${fdate(e.period_end)}</div>
        <h4>${esc(earnHeadline(e))}</h4>
        <div class="kv">Revenue <b>${usdM(e.revenue)}<small class="${cl(e.revenue_yoy)}">${pc(e.revenue_yoy, 0)} YoY</small></b></div>
        <div class="kv">Net profit <b>${usdM(e.net_income)}<small class="${cl(e.net_income_yoy)}">${pc(e.net_income_yoy, 0)} YoY</small></b></div>
        <div class="kv">Net margin <b>${pc(margin, 0, false)}</b></div>
        <div class="flowbox flow-mini" data-t="${esc(e.ticker)}" style="margin-top:12px"></div>
        <a class="lnk" data-go="#/stock/${encodeURIComponent(e.ticker)}" style="display:block;margin-top:10px">See the full breakdown →</a></div>`;
    }).join("")}</div>`;
  }
  function earnHeadline(e) {
    const r = e.revenue_yoy, n = e.net_income_yoy;
    if (n != null && n > 1) return `Profit ${n > 2 ? "triples" : "doubles"} as revenue grows ${pc(r, 0, false)}.`;
    if (r != null && r > 0.2) return `Revenue jumps ${pc(r, 0, false)} on the year.`;
    if (r != null && r < 0) return `Revenue slips ${pc(-r, 0, false)} on the year.`;
    return `Revenue ${r == null ? "reported" : "up " + pc(r, 0, false)}, profit ${n == null ? "reported" : (n >= 0 ? "up " : "down ") + pc(Math.abs(n), 0, false)}.`;
  }
  function upcomingHTML(h) {
    if (!h.upcoming?.length) return "";
    return `<h3 class="sect">Coming up</h3><div class="chips2">${h.upcoming.map((u) => `<button data-go="#/stock/${encodeURIComponent(u.ticker)}">${esc(u.ticker)} reports <b>${fdate(u.date)}</b></button>`).join("")}</div>`;
  }
  function smartHTML(h) {
    const ins = h.insiders?.length ? h.insiders : h.insider_top;
    const cong = h.congress?.length ? h.congress : h.congress_latest;
    return `<div class="grid2" style="margin-top:10px">
      <div><h3 class="sect">${h.insiders?.length ? "Insiders in your names" : "Biggest insider buys"}</h3>${insTable(ins.slice(0, 8), true)}<a class="lnk" data-go="#/insiders">All insider trades →</a></div>
      <div><h3 class="sect">${h.congress?.length ? "Congress in your names" : "Latest Congress trades"}</h3>${congTable(cong.slice(0, 8), true)}<a class="lnk" data-go="#/congress">All Congress trades →</a></div></div>`;
  }

  /* ======================= income flow (Sankey) ======================= */
  function sankeySVG(f, W = 900, H = 330, mini = false) {
    if (!f || !f.revenue) return `<div class="muted" style="padding:20px">No quarterly income breakdown available.</div>`;
    const G = css("--s3"), R = css("--critical"), B = css("--s1"), V = css("--s2");
    const pos = (x) => (x != null && x > 0 ? x : 0);
    const N = {}, L = [];
    const node = (id, col, label, val, color, sub = "") => (N[id] = { id, col, label, val, color, sub, inn: 0, out: 0 });
    const link = (a, b, v) => { if (v > 0 && N[a] && N[b]) L.push({ a, b, v }); };
    const rev = f.revenue;
    let gp = pos(f.gross_profit ?? (f.cost_of_revenue != null ? rev - f.cost_of_revenue : null));
    const hasGP = gp > 0 && gp < rev * 0.999;  // lenders/insurers report no gross profit: go straight to operating costs
    if (!hasGP) gp = rev;
    const cor = pos(rev - gp), base = hasGP ? "gp" : "rev", c1 = hasGP ? 1 : 0;
    node("rev", 0, "Revenue", rev, B, f.revenue_yoy != null ? `${pc(f.revenue_yoy, 0)} YoY` : "");
    if (hasGP) {
      if (cor) node("cor", 1, "Cost of revenue", cor, R, `${pc(cor / rev, 0, false)} of sales`);
      node("gp", 1, "Gross profit", gp, G, `${pc(gp / rev, 0, false)} margin`);
      link("rev", "cor", cor); link("rev", "gp", gp);
    }
    const op = f.operating_income ?? f.pretax, opex = pos(gp - pos(op));
    if (op > 0) {
      node("op", c1 + 1, "Operating profit", op, G, `${pc(op / rev, 0, false)} margin`);
      link(base, "op", Math.min(op, gp));
    }
    if (opex) {
      node("opex", c1 + 1, hasGP ? "Operating expenses" : "Costs", opex, R, "");
      link(base, "opex", opex);
      const parts = [["rnd", "R&D", pos(f.rnd)], ["sga", "Sales & admin", pos(f.sga)]];
      const known = parts.reduce((s, p) => s + p[2], 0);
      if (known > 0) {
        parts.forEach(([id, lab, v]) => { if (v) { node(id, c1 + 2, lab, v, R, `${pc(v / rev, 0, false)} of rev`); link("opex", id, v); } });
        if (opex - known > opex * 0.04) { node("oth", c1 + 2, "Other costs", opex - known, R); link("opex", "oth", opex - known); }
      }
    }
    if (op > 0 && f.pretax != null) {
      const pre = pos(f.pretax), extra = f.non_operating || 0;
      if (pre > 0) {
        node("pre", c1 + 2, "Pre-tax profit", pre, G);
        if (extra >= 0) { link("op", "pre", op); if (extra > 0) { node("oi", c1 + 1, "Other income", extra, V); link("oi", "pre", extra); } }
        else { link("op", "pre", pre); node("int", c1 + 2, "Interest & other", -extra, R); link("op", "int", Math.min(-extra, op - pre)); }
        const tax = pos(f.tax), ni = pos(pre - tax);
        node("ni", c1 + 3, "Net profit", ni, G, f.net_income_yoy != null ? `${pc(f.net_income_yoy, 0)} YoY` : "");
        link("pre", "ni", ni);
        if (tax) { node("tax", c1 + 3, "Tax", tax, R); link("pre", "tax", tax); }
      }
    }
    const cols = [0, 1, 2, 3, 4].filter((c) => Object.values(N).some((n) => n.col === c));
    const colX = {}; cols.forEach((c, i) => (colX[c] = 64 + i * ((W - 64 - (mini ? 78 : 108)) / Math.max(1, cols.length - 1))));
    const gap = 26, top = 30, usable = H - top - 20;
    const colTot = (c) => Object.values(N).filter((n) => n.col === c);
    const maxTot = Math.max(...cols.map((c) => colTot(c).reduce((s, n) => s + n.val, 0) + (colTot(c).length - 1) * 0));
    const maxN = Math.max(...cols.map((c) => colTot(c).length));
    const k = (usable - (maxN - 1) * gap) / maxTot;
    cols.forEach((c) => { let y = top; colTot(c).sort((a, b) => (a.color === G ? -1 : 1) - (b.color === G ? -1 : 1)).forEach((n) => { n.y = y; n.h = Math.max(2, n.val * k); y += n.h + gap; }); });
    let paths = "";
    L.forEach((l) => {
      const a = N[l.a], b = N[l.b], h = l.v * k;
      const y0 = a.y + a.out, y1 = b.y + b.inn; a.out += h; b.inn += h;
      const x0 = colX[a.col] + 10, x1 = colX[b.col], mx = (x0 + x1) / 2;
      const col = b.color === R ? R : b.color === V ? V : G;
      paths += `<path d="M${x0},${y0} C${mx},${y0} ${mx},${y1} ${x1},${y1} L${x1},${y1 + h} C${mx},${y1 + h} ${mx},${y0 + h} ${x0},${y0 + h} Z" fill="${col}" fill-opacity=".22"/>`;
    });
    const MAIN = { rev: "Revenue", gp: "Gross profit", op: "Op. profit", ni: "Net profit", cor: "Costs", opex: "Op. costs", tax: "Tax" };
    const labels = Object.values(N).filter((n) => !mini || MAIN[n.id]).map((n) => {
      if (mini) n.sub = "", n.label = MAIN[n.id];
      const x = colX[n.col], right = n.col === Math.max(...cols);
      const tx = right ? x + 16 : n.col === 0 ? x - 6 : x + 5, anchor = n.col === 0 ? "end" : "start";
      const ty = n.col === 0 || right ? n.y + n.h / 2 - 6 : n.y - 16;
      return `<rect x="${x}" y="${n.y}" width="10" height="${n.h}" rx="2" fill="${n.color}" style="filter:drop-shadow(0 0 4px ${n.color})"/>
        <text x="${tx}" y="${ty}" text-anchor="${anchor}" font-size="${mini ? 12 : 11}" font-weight="700" fill="${n.color}">${esc(n.label)}</text>
        <text x="${tx}" y="${ty + (mini ? 14 : 13)}" text-anchor="${anchor}" font-size="${mini ? 12 : 11}" fill="${css("--ink")}">${n.color === R ? "(" + usdM(n.val) + ")" : usdM(n.val)}</text>
        ${n.sub ? `<text x="${tx}" y="${ty + 25}" text-anchor="${anchor}" font-size="9.5" fill="${css("--muted")}">${esc(n.sub)}</text>` : ""}`;
    }).join("");
    return `<svg viewBox="0 0 ${W} ${H}" width="100%">${paths}${labels}</svg>`;
  }

  /* ======================= STOCK PAGE ======================= */
  async function pageStock(t) {
    const el = $("#p-stock");
    if (!t) return go("#/stocks");
    parkDash();
    el.innerHTML = `<a class="back" onclick="history.back()">‹ Back</a>${loading("Loading " + t)}`;
    let c;
    try { c = C.cards[t] || (C.cards[t] = await api(`/api/card/${encodeURIComponent(t)}`)); }
    catch (e) { el.innerHTML = `<a class="back" onclick="history.back()">‹ Back</a><div class="banner red">${esc(e.message)}</div>`; return; }
    if (!WL.length) await loadWL();
    const s = c.score, st = s.strip, ccy = c.currency;
    const tracked = WL.includes(t);
    const logo = c.logo ? `<div class="sp-logo"><img src="${esc(c.logo)}" alt="" onerror="this.parentNode.className='sp-logo txt';this.parentNode.textContent='${esc(t.slice(0, 4))}'"></div>` : `<div class="sp-logo txt">${esc(t.slice(0, 4))}</div>`;
    const stripItem = (k, lab) => `<div class="s"><div class="label">${lab}</div><div class="bar"><i style="width:${st[k] ?? 0}%;background:${scol(st[k])};box-shadow:0 0 8px ${scol(st[k])}"></i></div><div class="n">${st[k] ?? "—"}</div></div>`;
    el.innerHTML = `
      <a class="back" onclick="history.back()">‹ Back</a>
      <div class="sp-head">${logo}
        <div><h1 class="sp-name">${esc(c.name)}<span class="tk">${esc(t)}</span></h1>
          <div class="sp-sub">${esc([c.industry, c.sector].filter(Boolean).join(" · "))}${c.country ? " · " + esc(c.country) : ""}</div>
          <div class="sp-facts"><div><div class="label">Price</div><div class="v">${px(c.price, ccy)}<small class="${cl(c.change_pct)}">${c.change != null ? (c.change > 0 ? "+" : "") + c.change.toFixed(2) : ""} (${pc(c.change_pct, 2)})</small></div></div>
            <div><div class="label">Market cap</div><div class="v">${usd(c.market_cap, 2).replace("$", ccy === "USD" ? "$" : "")}${ccy !== "USD" ? `<small>${esc(ccy)}</small>` : ""}</div></div>
            <div><div class="label">52-week range</div><div class="v" style="font-size:17px;padding-top:7px">${px(c.low52, ccy)} – ${px(c.high52, ccy)}</div></div></div></div>
        <div class="sp-actions"><button class="btn2 ${tracked ? "on" : ""}" id="trackBtn">${tracked ? "✓ In my names" : "+ Add to my names"}</button>
          <button class="btn2" data-go="#/signals/${encodeURIComponent(t)}">📈 Price signals</button>
          ${window.MD_PUBLIC ? "" : `<button class="btn2" id="refreshCard" title="Fetch fresh data">↻ Refresh</button>`}</div>
      </div>

      <div class="scorebox"><div class="bigscore" style="color:${scol(s.score)}">${s.score ?? "—"}<small>Desk score · ${esc(s.band)}</small></div>
        <div><div class="strip">${stripItem("profit", "Profit")}${stripItem("cash", "Cash")}${stripItem("stable", "Stable")}${stripItem("value", "Value")}${stripItem("moat", s.bank ? "ROE" : "Moat")}</div>
          <div class="small2" style="margin-top:8px">Each scored out of 100. <a class="lnk" href="#score-breakdown" onclick="document.getElementById('score-breakdown').scrollIntoView({behavior:'smooth'});return false">Full breakdown ↓</a></div></div></div>
      <div class="verdict-line">${esc(s.summary)}</div>
      <div class="asof">Data as of ${esc(c.as_of)}${c.flow ? ` · ${c.flow.annual ? "fiscal year to" : "latest quarter"} ${fdate(c.flow.period_end)}` : ""}${c.data && c.data !== "full" ? ` · <span title="Some line items are missing in this company's SEC filings">partial SEC data</span>` : ""}${c.earnings_date ? ` · next earnings ${fdate(c.earnings_date)}` : ""}</div>
      <div class="sp-facts" style="margin-top:18px;gap:30px">
        <div><div class="label">Exchange</div><div style="font-weight:600;margin-top:4px">${esc(c.exchange || "—")}</div></div>
        <div><div class="label">Short interest</div><div style="font-weight:600;margin-top:4px">${c.short_pct_float != null ? pc(c.short_pct_float, 1, false) + " of float" : "—"} ${c.short_pct_float > 0.1 ? '<span class="down">· heavily shorted</span>' : c.short_pct_float > 0.05 ? '<span style="color:var(--warning)">· notable</span>' : ""}</div></div>
        <div><div class="label">Beta</div><div style="font-weight:600;margin-top:4px">${c.beta != null ? c.beta.toFixed(2) : "—"}</div></div>
        <div><div class="label">Employees</div><div style="font-weight:600;margin-top:4px">${c.employees ? c.employees.toLocaleString() : "—"}</div></div></div>

      <h3 class="sect" id="score-breakdown">How the score breaks down</h3>
      <div class="pillars">${s.pillars.map((p) => {
        const f = p.points == null ? 0 : p.points / p.max, col = p.points == null ? css("--muted") : scol(f * 100);
        return `<span class="lab">${esc(p.name)}</span><div class="bar"><i style="width:${f * 100}%;background:${col}"></i></div><span style="color:${col};font-weight:600;font-size:13px">${esc(p.label)}</span><span class="pts">${p.points ?? "–"}/${p.max}</span>`;
      }).join("")}</div>
      <p class="small2">Desk score: 100 points from the accounts and market data, same rules for every company. Pillars with no data (e.g. no dividend) are left out and the rest rescaled. <a class="lnk" data-go="#/help">How it works</a></p>

      <h3 class="sect">Every number that matters</h3>
      <div class="metric-grid" id="metrics">${metricsHTML(c, null)}</div>

      <h3 class="sect">Where every dollar went</h3>
      <div class="small2" style="margin-bottom:8px">${c.flow?.annual ? "Last fiscal year" : "Latest quarter"}${c.flow ? " to " + fdate(c.flow.period_end) : ""}, in ${esc(c.financial_currency || ccy)}.</div>
      <div class="flowbox">${sankeySVG(c.flow)}</div>

      <h3 class="sect">Insider buying / selling</h3>${insiderBlock(c)}
      <h3 class="sect">Politician trades</h3>${congressBlock(c)}

      <h3 class="sect">The full picture</h3>
      <div class="summary-text" id="summaryText">${esc((c.summary || "No description available.").slice(0, 700))}${(c.summary || "").length > 700 ? `… <a class="lnk" id="readMore">Read more</a>` : ""}</div>

      ${c.news?.length ? `<h3 class="sect">In the news</h3>${c.news.map((n) => `<div class="news-item"><a href="${esc(n.url || "#")}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none">${esc(n.title)}</a> <span class="when">· ${esc(n.source || "")} ${ago(n.date)}</span></div>`).join("")}` : ""}

      <h3 class="sect">Deep analysis: growth, peers, cash flow, AI verdict</h3>
      <div class="deep-wrap" id="deep"></div>
      <p class="small2" style="margin-top:30px">Not investment advice. Figures: Yahoo Finance (prices, statements, ownership), SEC EDGAR (Form 4), U.S. House Clerk (PTR filings).</p>`;
    $("#trackBtn").onclick = async () => { await toggleWL(t); C.paper = null; pageStock(t); };
    $("#refreshCard") && ($("#refreshCard").onclick = async () => { delete C.cards[t]; C.cards[t] = await api(`/api/card/${encodeURIComponent(t)}?fresh=true`); pageStock(t); });
    $("#readMore") && ($("#readMore").onclick = () => ($("#summaryText").textContent = c.summary));
    drawInsiderChart(c);
    loadDeep(t, c);
  }

  function metricsHTML(c, d) {
    const i = c.score.inputs || {}, sub = c.score.sub || {};
    const Q = (d?.quarters || []).slice(-8);
    const series = {
      gross_margin: Q.map((q) => q.gross_margin), op_margin: Q.map((q) => q.op_margin), sales_growth: Q.map((q) => q.revenue_yoy),
      fcf_margin: Q.map((q) => (q.fcf != null && q.revenue ? q.fcf / q.revenue : null)),
      cash_conversion: Q.map((q) => (q.ocf != null && q.net_income > 0 ? q.ocf / q.net_income : null)),
      eps_growth: Q.map((q) => q.net_income),
    };
    const spark = (k) => {
      const v = (series[k] || []).filter((x) => x != null);
      if (v.length < 3) return "";
      const mx = Math.max(...v.map(Math.abs)) || 1;
      return `<div class="spark" title="last ${v.length} quarters">${v.map((x) => `<i class="${x < 0 ? "neg" : ""}" style="height:${Math.max(4, (Math.abs(x) / mx) * 100)}%"></i>`).join("")}</div>`;
    };
    const m = (title, code, key, val, pts, max, note) => `<div class="metric"><div class="t">${title}<small>${code}${pts != null ? ` · ${pts}/${max} pts` : ""}</small></div>
      <div class="row"><div class="val">${val}</div>${spark(key)}</div><div class="note">${note}</div></div>`;
    const f = (x, d = 1) => x == null ? "—" : pc(x, d, false);
    const gm = i.gross_margin, om = i.op_margin, roce = i.roce, sg = i.sales_growth, eg = i.eps_growth, cc = i.cash_conversion, fm = i.fcf_margin, de = i.debt_to_equity, ic = i.interest_cover;
    const say = (v, good, ok, g, o, b) => v == null ? "No data." : v >= good ? g : v >= ok ? o : b;
    return `
      <div class="mpill"><h4 class="serif">Quality</h4>
        ${c.score.bank ? m("Return on equity", "ROE", "", f(i.roe), sub.roce, 10, say(i.roe, 0.15, 0.09, "<b>Strong.</b> Earns well on shareholders' money.", "<b>Fair</b> return on equity.", "<b>Weak</b> return on equity.")) :
          m("Profit per sale", "Gross margin", "gross_margin", f(gm), sub.gross_margin, 10, say(gm, 0.55, 0.3, `<b>Pricing power.</b> Keeps ${f(gm, 0)} of every sale after making it.`, "<b>Healthy</b> margin on what it sells.", "<b>Thin</b> margins: little room for error."))}
        ${m("Profit after running costs", "Operating margin", "op_margin", f(om), sub.op_margin, 10, say(om, 0.2, 0.06, "<b>Very profitable</b> after paying staff, R&D and admin.", "<b>Profitable</b>, not exceptional.", "<b>Barely profitable</b> or loss-making."))}
        ${c.score.bank ? "" : m("Return on the money invested", "ROCE", "", f(roce), sub.roce, 10, say(roce, 0.2, 0.1, `<b>Excellent.</b> Every $100 invested earns about $${roce != null ? Math.round(roce * 100) : "–"} a year.`, "<b>Decent</b> return on capital.", "<b>Low</b> return on the capital tied up."))}
      </div>
      <div class="mpill"><h4 class="serif">Growth</h4>
        ${m("Sales growth", "Sales YoY (latest quarter)", "sales_growth", pc(sg), sub.sales_growth, 5, say(sg, 0.15, 0.03, "<b>Fast-growing</b> sales.", "<b>Steady</b> growth.", "<b>Shrinking or flat</b> sales."))}
        ${m("Earnings growth", "EPS YoY", "eps_growth", pc(eg), sub.eps_growth, 5, say(eg, 0.15, 0.0, "<b>Earnings rising fast.</b>", "<b>Earnings growing.</b>", "<b>Earnings falling.</b>"))}
        ${m("How steady the profits are", "Consistency, last quarters", "", i.consistency != null ? Math.round(i.consistency * 10) + "/10" : "—", sub.consistency, 10, say(i.consistency, 0.8, 0.5, "<b>Reliable:</b> profitable and growing quarter after quarter.", "<b>Mostly steady</b>, a few soft quarters.", "<b>Lumpy</b> or loss-making quarters."))}
      </div>
      ${c.score.bank ? "" : `<div class="mpill"><h4 class="serif">Cash flow</h4>
        ${m("Profit that turns into cash", "Cash conversion", "cash_conversion", cc != null ? Math.round(cc * 100) + "%" : "—", sub.cash_conversion, 6, say(cc, 0.95, 0.6, `<b>Real profits:</b> turns ${cc != null ? Math.round(cc * 100) : "–"}% of profit into cash.`, "<b>Most</b> profit arrives as cash.", "<b>Profits not arriving as cash.</b> Check why."))}
        ${m("Spare cash per sale", "FCF margin", "fcf_margin", f(fm), sub.fcf_margin, 4, say(fm, 0.2, 0.06, `<b>Cash machine:</b> of every $100 in sales, $${fm != null ? Math.round(fm * 100) : "–"} is spare cash.`, "<b>Some</b> spare cash after investment.", "<b>Burning cash</b> or close to it."))}
      </div>
      <div class="mpill"><h4 class="serif">Stability</h4>
        ${m("What it owes vs what it owns", "Debt / equity", "", de != null ? de.toFixed(2) : "—", sub.debt_to_equity, 5, say(de == null ? null : -de, -0.6, -2, "<b>Conservative</b> debt load.", "<b>Moderate</b> debt.", "<b>Heavy</b> debt load."))}
        ${m("Covers its interest", "Interest cover", "", ic != null ? ic.toFixed(1) + "×" : "—", sub.interest_cover, 5, ic == null ? (sub.interest_cover != null ? "<b>No interest expense reported:</b> little or no debt." : "Not reported separately.") : say(ic, 8, 2, "<b>Comfortably</b> covers interest many times over.", "<b>Covers</b> its interest.", "<b>Interest is a burden.</b>"))}
      </div>`}
      <div class="mpill"><h4 class="serif">Valuation</h4>
        ${m("Price per $1 of profit", "P/E (trailing)", "", i.pe > 0 ? i.pe.toFixed(1) : i.pe != null ? "loss" : "—", sub.pe, 6, say(i.pe > 0 ? -i.pe : null, -20, -45, "<b>Undemanding</b> price for the profits.", "<b>Fair to full</b> price.", i.pe != null && i.pe <= 0 ? "<b>No profits</b> to value yet." : "<b>Expensive</b> versus today's profits."))}
        ${m("Profit expected next year", "Forward P/E", "", i.forward_pe ? i.forward_pe.toFixed(1) : "—", sub.pe_gap, 4, i.pe > 0 && i.forward_pe ? (i.forward_pe < i.pe ? `<b>Analysts expect earnings to grow</b> (forward ${i.forward_pe.toFixed(1)} vs ${i.pe.toFixed(1)} today).` : "<b>Analysts expect flat or lower earnings.</b>") : "No forecast data.")}
      </div>
      <div class="mpill"><h4 class="serif">Ownership & dividend</h4>
        ${m("Insiders own", "Insider ownership", "", f(i.insider_pct), sub.insider, 10, say(i.insider_pct, 0.1, 0.02, "<b>Skin in the game:</b> management owns a real slice.", "<b>Some</b> insider ownership.", "<b>Little</b> insider ownership."))}
        ${m("Dividend yield", "Yield (trailing)", "", i.div_yield ? f(i.div_yield, 2) : "none", sub.div_yield, 3, i.div_yield ? (i.div_growth > 0 ? `<b>Paid and growing</b> (${pc(i.div_growth, 0)} on last year).` : "<b>Paid</b>, not growing.") : "No dividend: not counted against the score.")}
      </div>`;
  }

  function insiderBlock(c) {
    const s = c.insiders || {};
    const tot = (s.bought_12m || 0) + (s.sold_12m || 0);
    if (!s.trades?.length) return `<p class="muted">No open-market insider buys or sells reported in the last 12 months.</p>`;
    return `<p class="small2">Open-market buys and sells by ${esc(c.ticker)}'s officers, directors and 10% owners (SEC Form 4, last 12 months). People sell for many reasons; they only buy for one.</p>
      ${s.bought_90d ? `<div class="banner">↗ ${s.buyers_90d} insider${s.buyers_90d > 1 ? "s" : ""} bought ${usd(s.bought_90d)} over the last 90 days.</div>` : ""}
      <div style="display:flex;justify-content:space-between;font:600 12px var(--mono)"><span class="up">Bought ${usd(s.bought_12m)}</span><span class="down">Sold ${usd(s.sold_12m)}</span></div>
      <div class="ins-bar"><i style="width:${tot ? (s.bought_12m / tot) * 100 : 0}%;background:var(--good)"></i><i style="flex:1;background:var(--critical)"></i></div>
      <div class="small2">${s.buys_12m} buys · ${s.sells_12m} sells</div>
      <div class="pcard" style="margin:12px 0;height:300px"><canvas id="insChart"></canvas></div>
      ${insTable(s.trades.slice(0, 25), false)}`;
  }
  function drawInsiderChart(c) {
    const cv = $("#insChart");
    if (!cv || !c.prices?.length) return;
    const labels = c.prices.map((p) => p.d), close = c.prices.map((p) => p.c);
    const near = (d) => labels.find((x) => x >= d) || labels.at(-1);
    const mk = (act) => c.insiders.trades.filter((t) => t.action === act && t.date >= labels[0]).map((t) => ({ x: near(t.date), y: close[labels.indexOf(near(t.date))], v: t.value, t }));
    const rad = (v) => Math.max(5, Math.min(16, Math.sqrt((v || 0) / 1e5) * 3));
    const G = css("--good"), R = css("--critical"), B = css("--s1");
    deskCharts.push(new Chart(cv, {
      type: "line",
      data: { labels, datasets: [
        { label: `${c.ticker} price`, data: close, borderColor: B, borderWidth: 1.6, pointRadius: 0, fill: true, backgroundColor: "rgba(34,211,238,.07)", tension: 0.2 },
        { type: "scatter", label: "Insider buy", data: mk("Buy"), pointStyle: "triangle", backgroundColor: G, borderColor: G, pointRadius: (x) => rad(x.raw?.v) },
        { type: "scatter", label: "Insider sell", data: mk("Sell"), pointStyle: "triangle", rotation: 180, backgroundColor: R, borderColor: R, pointRadius: (x) => rad(x.raw?.v) },
      ] },
      options: { maintainAspectRatio: false, interaction: { mode: "nearest", intersect: true },
        scales: { x: { ticks: { maxTicksLimit: 10, color: css("--muted") }, grid: { color: css("--grid") } }, y: { ticks: { color: css("--muted") }, grid: { color: css("--grid") } } },
        plugins: { legend: { labels: { color: css("--ink-2"), usePointStyle: true } },
          tooltip: { callbacks: { label: (x) => x.raw?.t ? `${x.raw.t.insider} (${x.raw.t.position || x.raw.t.role || ""}) ${x.raw.t.action.toLowerCase()} ${usd(x.raw.t.value)}` : `${px(x.parsed.y)}` } } } },
    }));
  }
  const px2 = (p) => "$" + (p < 1 ? (+p).toFixed(3) : (+p).toFixed(2));
  function insTable(rows, compact) {
    if (!rows?.length) return `<p class="muted">Nothing filed yet${compact ? " (SEC data loads in the background)" : ""}.</p>`;
    return `<div style="overflow-x:auto"><table class="t"><tr>${compact ? "<th>Stock</th>" : ""}<th>Insider</th><th>Date</th><th>Action</th><th class="num">Shares</th><th class="num">Value</th></tr>
      ${rows.map((t) => `<tr>${compact ? `<td>${tkLink(t.ticker)}</td>` : ""}<td><b>${esc(t.insider)}</b>${t.parts > 1 ? ` <small class="muted">(${t.parts} funds)</small>` : ""}<br><small>${esc(t.position || t.role || "")}</small>${t.also?.length ? `<br><small class="muted" title="Same purchase also reported by: ${esc(t.also.join(", "))}">also filed by ${esc(t.also[0])}${t.also.length > 1 ? " +" + (t.also.length - 1) : ""}</small>` : ""}</td><td>${fdate(t.date)}</td>
        <td><span class="pill-b ${t.action === "Buy" ? "buy" : "sell"}">${t.action.toUpperCase()}</span></td><td class="num">${t.shares ? Math.round(t.shares).toLocaleString() : "—"}</td>
        <td class="num ${t.action === "Buy" ? "up" : "down"}">${usd(t.value)}${t.price ? `<br><small class="muted"${t.fixed ? ` title="Filed as ${t.price_filed} per share; the stock traded near ${(+t.price).toFixed(3)}, so the filer's unit slip was corrected"` : ""}>@ ${px2(t.price)}${t.fixed ? " ✱ corrected" : ""}</small>` : ""}</td></tr>`).join("")}</table></div>`;
  }
  function congressBlock(c) {
    const g = c.congress || {};
    if (!g.trades?.length) return `<p class="muted">No disclosed House member trades in ${esc(c.ticker)} in the filings read so far${g.status?.running ? " (still reading: " + esc(g.status.msg) + ")" : ""}. Senate filings are not included.</p>`;
    return `<p class="small2">${g.buys_12m} buys and ${g.sells_12m} sells of ${esc(c.ticker)} by House members in the last 12 months (STOCK Act filings; amounts are disclosed as ranges).</p>${congTable(g.trades.slice(0, 20), false)}`;
  }
  function congTable(rows, compact) {
    if (!rows?.length) return `<p class="muted">No trades loaded yet (House filings load in the background).</p>`;
    return `<div style="overflow-x:auto"><table class="t"><tr><th>Politician</th>${compact ? "<th>Stock</th>" : ""}<th>Traded</th><th>Action</th><th class="num">Amount</th><th>Filed</th></tr>
      ${rows.map((t) => `<tr><td><a class="tk" style="color:var(--ink)" data-go="#/congress/${encodeURIComponent(t.politician)}">${esc(t.politician)}</a><br><small>${esc(t.district || "")}${t.owner && t.owner !== "Self" ? " · " + esc(t.owner) : ""}</small></td>
        ${compact ? `<td>${tkLink(t.ticker)}<br><small>${esc((t.asset || "").slice(0, 28))}</small></td>` : ""}<td>${fdate(t.date)}</td>
        <td><span class="pill-b ${t.action === "Buy" ? "buy" : "sell"}">${t.action.toUpperCase()}${t.partial ? " (part)" : ""}</span></td><td class="num">${esc(t.amount)}</td>
        <td><a href="${esc(t.url)}" target="_blank" rel="noopener" class="small2">${fdate(t.filed)} ↗</a></td></tr>`).join("")}</table></div>`;
  }

  async function loadDeep(t, c) {
    const box = $("#deep");
    let saved = null;
    try { saved = (await api("/api/analyses")).find((x) => (x.ticker || "").toUpperCase() === t); } catch {}
    if (saved) {
      box.innerHTML = loading("Loading saved analysis");
      const d = (current && current.id === saved.id) ? current : await api(`/api/analyses/${saved.id}`);
      if (!location.hash.startsWith("#/stock/" + encodeURIComponent(t)) && !location.hash.startsWith("#/stock/" + t)) return;
      render(d);
      box.innerHTML = `<div class="small2" style="margin-bottom:10px">Saved ${esc(d.created || "")}. <a class="lnk" id="redo">Re-run with the latest data</a></div>`;
      box.appendChild($("#dash"));
      $("#metrics").innerHTML = metricsHTML(c, d);
      $("#redo").onclick = () => runDeep(t);
    } else {
      box.innerHTML = `<div class="cta"><div style="flex:1"><b>Five years of quarters, segments, peers and the AI's good / bad.</b><div class="small2">Uses SEC / Yahoo data and your free Gemini key, 30–90 s.</div></div><button id="runDeep">Run deep analysis</button></div>`;
      $("#runDeep").onclick = () => runDeep(t);
    }
  }
  function runDeep(t) {
    $("#deep").innerHTML = `<div class="cta"><div class="status" id="deepStatus">Starting…</div></div>`;
    const st = $("#status"), obs = new MutationObserver(() => { const d = $("#deepStatus"); if (d) { d.textContent = st.textContent; d.className = st.className; } });
    obs.observe(st, { childList: true, characterData: true, subtree: true, attributes: true });
    $("#file").value = ""; $("#ticker").value = t; $("#peers").value = "";
    $("#form").requestSubmit();
  }
  window.afterAnalysis = (d) => {
    const t = (d.company?.ticker || "").toUpperCase();
    if (t && location.hash.toUpperCase().startsWith("#/STOCK/" + t)) { const c = C.cards[t]; if (c) loadDeep(t, c); }
    else if (t) go("#/stock/" + encodeURIComponent(t));
    else go("#/analysis/" + d.id);
  };
  window.openAnalysis = (id) => {
    if (location.hash === "#/analysis/" + id) route(); else go("#/analysis/" + id);
  };
  window.setMode = (mode, t) => go(mode === "price" ? "#/signals/" + encodeURIComponent(t || "") : "#/stock/" + encodeURIComponent(t || ""));

  /* ======================= STOCKS: screener ======================= */
  const SF = { theme: "All", region: "All Markets", sector: "", q: "", preset: "top", smart: "", sort: "score", dir: -1, limit: 100 };
  async function pageStocks() {
    const el = $("#p-stocks");
    if (!C.screener) { el.innerHTML = `<div class="kicker">Stocks</div><h1 class="serif">Every company, scored</h1>${loading("Loading scores")}`; C.screener = await api("/api/screener"); }
    drawStocks();
    if (C.screener.status.running) setTimeout(async () => { if (location.hash === "#/stocks") { C.screener = await api("/api/screener"); drawStocks(); } }, 8000);
  }
  function drawStocks() {
    const el = $("#p-stocks"), S = C.screener, st = S.status;
    const regions = { "All Markets": S.rows.length, ...S.regions };
    const presets = [["top", "🏆 Top rated"], ["value", "💰 Best value"], ["profit", "📈 Most profitable"], ["big", "🏦 Biggest"], ["div", "💵 Dividend payers"], ["mine", "⭐ My names"]];
    el.innerHTML = `<div class="kicker">Stocks</div><h1 class="serif">Every company, scored</h1>
      <p class="lede">Somebody hands you a ticker. Is it worth your evening? Each company gets a Desk score out of 100 from its accounts: margins, growth, cash, debt and the price you pay.</p>
      ${st.running ? `<div class="small2">${esc(st.msg)} · ${st.done}/${st.total}</div><div class="progress"><i style="width:${st.total ? (st.done / st.total) * 100 : 3}%"></i></div>` : `<div class="small2">${esc(st.msg || "")}${st.updated ? " · updated " + esc(st.updated) : ""}${window.MD_PUBLIC ? " · refreshes every hour" : ' <a class="lnk" id="rescore">Refresh scores</a>'}</div>`}
      <div class="chips2" style="margin-top:14px">${presets.map(([k, l]) => `<button data-preset="${k}" class="${SF.preset === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="filters">
        <div class="smart"><b>👥 Smart money</b><div class="small2">Stocks the people closest to the business are backing: executives buying their own shares, or firms where insiders hold a big stake.</div>
          <div class="chips2"><button data-smart="buying" class="${SF.smart === "buying" ? "on" : ""}">Insiders buying (90 days)</button><button data-smart="owners" class="${SF.smart === "owners" ? "on" : ""}">High insider ownership (10%+)</button></div></div>
        <div class="label">Focus on</div>
        <div class="chips2"><button data-theme="All" class="${SF.theme === "All" ? "on" : ""}">All</button>${S.themes.map((t) => `<button data-theme="${esc(t)}" class="${SF.theme === t ? "on" : ""}">${esc(t)}</button>`).join("")}</div>
        <div class="label" style="margin-top:10px">Region</div>
        <div class="chips2">${Object.entries(regions).sort((a, b) => b[1] - a[1]).map(([r, n]) => `<button data-region="${esc(r)}" class="${SF.region === r ? "on" : ""}">${flag(r)} ${esc(r)}<small>${n}</small></button>`).join("")}</div>
        <div class="tablebar"><select id="sfSector" style="background:var(--page);color:var(--ink);border:1px solid var(--border);border-radius:8px;padding:7px"><option value="">All sectors</option>${S.sectors.map((s) => `<option ${SF.sector === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
          <input id="sfQ" placeholder="Search by ticker or name" value="${esc(SF.q)}"><span style="flex:1"></span><span class="small2" id="sfCount"></span><button class="btn2" id="csv">⇩ Export CSV</button></div>
      </div>
      <div id="sTable"></div>`;
    el.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = () => { SF.preset = b.dataset.preset; SF.sort = { top: "score", value: "value", profit: "profit", big: "market_cap_usd", div: "div_yield", mine: "score" }[SF.preset]; SF.dir = -1; drawStocks(); }));
    el.querySelectorAll("[data-smart]").forEach((b) => (b.onclick = () => { SF.smart = SF.smart === b.dataset.smart ? "" : b.dataset.smart; drawStocks(); }));
    el.querySelectorAll("[data-theme]").forEach((b) => (b.onclick = () => { SF.theme = b.dataset.theme; drawStocks(); }));
    el.querySelectorAll("[data-region]").forEach((b) => (b.onclick = () => { SF.region = b.dataset.region; drawStocks(); }));
    $("#sfSector").onchange = (e) => { SF.sector = e.target.value; drawTable(); };
    $("#sfQ").oninput = (e) => { SF.q = e.target.value; SF.limit = 100; drawTable(); };
    $("#csv").onclick = exportCSV;
    $("#rescore") && ($("#rescore").onclick = async () => { await api("/api/screener/refresh", { method: "POST" }); C.screener = await api("/api/screener"); drawStocks(); setTimeout(pageStocks, 5000); });
    drawTable();
  }
  const flag = (r) => ({ "United States": "🇺🇸", UK: "🇬🇧", Germany: "🇩🇪", France: "🇫🇷", Netherlands: "🇳🇱", Switzerland: "🇨🇭", Italy: "🇮🇹", Spain: "🇪🇸", Sweden: "🇸🇪", Denmark: "🇩🇰", Norway: "🇳🇴", Finland: "🇫🇮", Belgium: "🇧🇪", Poland: "🇵🇱", Canada: "🇨🇦", Lithuania: "🇱🇹", "All Markets": "🌍" }[r] || "🏳");
  function filtered() {
    const q = SF.q.trim().toLowerCase();
    let rows = C.screener.rows.filter((r) => (SF.region === "All Markets" || r.country === SF.region) && (SF.theme === "All" || r.themes.includes(SF.theme))
      && (!SF.sector || r.sector === SF.sector) && (!q || r.ticker.toLowerCase().includes(q) || (r.name || "").toLowerCase().includes(q))
      && (SF.smart !== "buying" || r.insiders_buying) && (SF.smart !== "owners" || r.high_insider)
      && (SF.preset !== "div" || r.div_yield > 0) && (SF.preset !== "mine" || WL.includes(r.ticker)) && (SF.preset !== "value" || r.score >= 50));
    const k = SF.sort;
    rows.sort((a, b) => ((a[k] ?? -1e18) > (b[k] ?? -1e18) ? 1 : (a[k] ?? -1e18) < (b[k] ?? -1e18) ? -1 : 0) * SF.dir);
    return rows;
  }
  function drawTable() {
    const rows = filtered();
    $("#sfCount").textContent = `${rows.length.toLocaleString()} companies`;
    const cols = [["", ""], ["ticker", "Symbol"], ["name", "Name"], ["score", "Desk score"], ["profit", "Profit"], ["cash", "Cash"], ["stable", "Stable"], ["value", "Value"], ["moat", "Moat"], ["market_cap_usd", "Market cap"], ["chg1d", "1D"], ["chg52", "52W"]];
    const n = (v) => v == null ? `<span class="muted">—</span>` : `<span style="color:${scol(v)}">${v}</span>`;
    $("#sTable").innerHTML = `<div style="overflow-x:auto"><table class="t"><tr>${cols.map(([k, l]) => `<th data-k="${k}" class="${["score", "ticker", "name", ""].includes(k) ? "" : "num"}">${l}${SF.sort === k ? (SF.dir < 0 ? " ▾" : " ▴") : ""}</th>`).join("")}</tr>
      ${rows.slice(0, SF.limit).map((r) => `<tr><td><span class="star ${WL.includes(r.ticker) ? "on" : ""}" data-star="${esc(r.ticker)}">${WL.includes(r.ticker) ? "★" : "☆"}</span></td><td>${tkLink(r.ticker)}</td>
        <td>${esc((r.name || "").slice(0, 34))}<br><small>${esc(r.industry || "")}${r.insiders_buying ? ' · <span class="up">insiders buying</span>' : ""}</small></td><td>${badge(r.score, r.band)}</td>
        <td class="num">${n(r.profit)}</td><td class="num">${n(r.cash)}</td><td class="num">${n(r.stable)}</td><td class="num">${n(r.value)}</td><td class="num">${n(r.moat)}</td>
        <td class="num">${usd(r.market_cap_usd)}</td><td class="num ${cl(r.chg1d)}">${pc(r.chg1d)}</td><td class="num ${cl(r.chg52)}">${pc(r.chg52, 0)}</td></tr>`).join("")}</table></div>
      ${rows.length > SF.limit ? `<div style="text-align:center;margin:14px"><button class="btn2" id="more">Show more (${rows.length - SF.limit} left)</button></div>` : ""}
      ${!rows.length ? `<p class="muted">${C.screener.status.running ? "Still scoring companies, results appear as they finish." : "No companies match these filters."}</p>` : ""}`;
    $("#sTable").querySelectorAll("th[data-k]").forEach((th) => (th.onclick = () => { const k = th.dataset.k; if (!k) return; SF.dir = SF.sort === k ? -SF.dir : -1; SF.sort = k; drawTable(); }));
    $("#sTable").querySelectorAll("[data-star]").forEach((s) => (s.onclick = async () => { await toggleWL(s.dataset.star); drawTable(); }));
    $("#more") && ($("#more").onclick = () => { SF.limit += 200; drawTable(); });
  }
  function exportCSV() {
    const rows = filtered(), keys = ["ticker", "name", "country", "sector", "industry", "score", "band", "profit", "cash", "stable", "value", "moat", "market_cap_usd", "pe", "div_yield", "growth", "chg1d", "chg52"];
    const csv = [keys.join(","), ...rows.map((r) => keys.map((k) => JSON.stringify(r[k] ?? "")).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "market-desk-screener.csv"; a.click();
  }

  /* ======================= INSIDERS ======================= */
  const IF = { days: 90, mine: false };
  async function pageInsiders() {
    const el = $("#p-insiders");
    el.innerHTML = `<div class="kicker">Smart money · SEC Form 4</div><h1 class="serif">Insiders buying their own stock</h1>
      <p class="lede">By law, officers, directors and big owners must report when they buy or sell their company's shares. Selling has many reasons. Buying with their own money usually means they think the stock is cheap.</p>${loading("Reading filings")}`;
    const f = await api(`/api/insiders?days=${IF.days}`);
    const mine = (rows) => (IF.mine ? rows.filter((t) => WL.includes(t.ticker)) : rows);
    el.innerHTML = `<div class="kicker">Smart money · SEC Form 4</div><h1 class="serif">Insiders buying their own stock</h1>
      <p class="lede">By law, officers, directors and big owners must report when they buy or sell their company's shares. Selling has many reasons. Buying with their own money usually means they think the stock is cheap.</p>
      <div class="small2">${f.days} business days of SEC filings read (${f.count_filings.toLocaleString()} filings) · ${esc(f.status.msg || "")}${f.status.running ? " · loading more in the background" : ""}</div>
      <div class="chips2" style="margin:12px 0"><button data-d="30" class="${IF.days === 30 ? "on" : ""}">Last 30 days</button><button data-d="90" class="${IF.days === 90 ? "on" : ""}">Last 90 days</button><button id="insMine" class="${IF.mine ? "on" : ""}">⭐ Only my names</button></div>
      ${f.clusters.length ? `<h3 class="sect">Cluster buys: several insiders buying together</h3><div class="grid3">${mine(f.clusters).slice(0, 12).map((c) => `<div class="pcard" data-go="#/stock/${encodeURIComponent(c.ticker)}" style="cursor:pointer"><div style="display:flex;justify-content:space-between"><b class="mono" style="color:var(--accent)">${esc(c.ticker)}</b><b class="mono up">${usd(c.value)}</b></div><div>${esc(c.issuer)}</div><div class="small2">${c.insiders.length} insiders · last ${fdate(c.last)}</div></div>`).join("")}</div>` : ""}
      <h3 class="sect">Biggest buys</h3>${insTable(mine(f.buys).slice(0, 60), true)}
      <h3 class="sect">Biggest sells</h3>${insTable(mine(f.sells).slice(0, 40), true)}`;
    el.querySelectorAll("[data-d]").forEach((b) => (b.onclick = () => { IF.days = +b.dataset.d; pageInsiders(); }));
    $("#insMine").onclick = () => { IF.mine = !IF.mine; pageInsiders(); };
  }

  /* ======================= CONGRESS ======================= */
  async function pageCongress(name) {
    const el = $("#p-congress");
    el.innerHTML = `<div class="kicker">Congress trades · STOCK Act</div><h1 class="serif">What Congress is trading</h1>${loading("Reading House disclosures")}`;
    if (name) return pagePolitician(name);
    const g = C.congress = await api("/api/congress");
    el.innerHTML = `<div class="kicker">Congress trades · STOCK Act</div><h1 class="serif">What Congress is trading</h1>
      <p class="lede">Members of the House must disclose their stock trades within 45 days. Market Desk reads every filing from the House Clerk so you know when one of them touches a stock you own.</p>
      <div class="small2">${g.reports} House reports read${g.scanned_reports ? ` (${g.scanned_reports} were scans or held no stock trades)` : ""} · ${esc(g.status.msg || "")} · Senate filings sit behind a terms click-through and are not included.</div>
      <div class="stat4 pcard" style="padding:0;margin-top:14px"><div><div class="label">Trades (all)</div><div class="v">${g.trades.length >= 300 ? "300+" : g.trades.length}</div></div><div><div class="label">Buys (12m)</div><div class="v up">${g.buys_12m}</div></div><div><div class="label">Sells (12m)</div><div class="v down">${g.sells_12m}</div></div><div><div class="label">Members</div><div class="v">${g.politicians.length}</div></div></div>
      <h3 class="sect">Most traded (12 months)</h3>
      <div class="chips2">${g.hot.slice(0, 24).map((h) => `<button data-go="#/stock/${encodeURIComponent(h.ticker)}">${esc(h.ticker)} <small class="up">${h.buys}↑</small><small class="down">${h.sells}↓</small><small>${h.people} member${h.people > 1 ? "s" : ""}</small></button>`).join("")}</div>
      <h3 class="sect">Members</h3>
      <div class="pol-grid">${g.politicians.slice(0, 60).map((p) => `<div class="pcard pol" data-go="#/congress/${encodeURIComponent(p.name)}"><div style="display:flex;gap:12px;align-items:center"><div class="avatar">${esc(initials(p.name))}</div><div><b>${esc(p.name)}</b><div class="small2">Representative · ${esc(p.district)}</div></div></div>
        <div class="small2" style="margin-top:10px">${p.trades} trades · <span class="up">${p.buys} buys</span> · <span class="down">${p.sells} sells</span> · last filed ${fdate(p.last_filed)}</div>
        <div class="mono" style="font-size:12px;margin-top:6px;color:var(--accent)">${p.top.map(esc).join(" · ")}</div></div>`).join("")}</div>
      <h3 class="sect">Latest trades</h3>${congTable(g.trades.slice(0, 60), true)}`;
  }
  const initials = (n) => n.split(" ").filter((x) => /^[A-Z]/.test(x)).map((x) => x[0]).slice(0, 2).join("");
  async function pagePolitician(name) {
    const el = $("#p-congress");
    const g = await api(`/api/congress?politician=${encodeURIComponent(name)}`);
    const tr = g.trades, d30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    const year = tr.filter((t) => t.date >= new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10));
    const counts = {}; tr.forEach((t) => (counts[t.ticker] = (counts[t.ticker] || 0) + 1));
    const topT = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const largest = [...year].sort((a, b) => (b.amount_mid || 0) - (a.amount_mid || 0))[0];
    const lastFiling = tr[0]?.doc, inLast = tr.filter((t) => t.doc === lastFiling);
    const agg = (act) => { const m = {}; inLast.filter((t) => t.action === act).forEach((t) => { m[t.ticker] = m[t.ticker] || { t: t.ticker, a: t.asset, v: 0, n: 0 }; m[t.ticker].v += t.amount_mid || 0; m[t.ticker].n++; }); return Object.values(m).sort((a, b) => b.v - a.v); };
    const buys = agg("Buy"), sells = agg("Sell"), mx = Math.max(1, ...buys.map((x) => x.v), ...sells.map((x) => x.v));
    const bars = (xs, col) => xs.length ? xs.slice(0, 8).map((x) => `<div class="hbar"><span>${tkLink(x.t)} <small style="display:inline">${esc((x.a || "").slice(0, 30))}</small></span><b class="mono">~${usd(x.v)} <small style="display:inline">${x.n} lot${x.n > 1 ? "s" : ""}</small></b><div class="tr"><i style="width:${(x.v / mx) * 100}%;background:${col}"></i></div></div>`).join("") : `<p class="muted">None in this filing.</p>`;
    el.innerHTML = `<a class="back" data-go="#/congress">‹ All members</a>
      <div class="pcard" style="margin-top:14px;padding:22px"><div style="display:flex;gap:18px;align-items:center"><div class="avatar" style="width:84px;height:84px;font-size:28px">${esc(initials(name))}</div>
        <div><h1 class="serif" style="margin:0">${esc(name)}</h1><div class="small2">🏛 Representative · ${esc(tr[0]?.district || "")} · latest filing made public ${fdate(tr[0]?.filed)}</div></div></div>
        <div class="grid3" style="margin-top:18px"><div><div class="label">Disclosed trades</div><div class="mono" style="font-size:30px;font-weight:700">${tr.length}</div><div class="small2">in filings read</div></div>
          <div><div class="label">Most traded</div><div style="font-size:20px;font-weight:600">${topT.map(([t, n]) => `${esc(t)} <small style="display:inline">${n}×</small>`).join(", ") || "—"}</div></div>
          <div><div class="label">Largest recent (12m)</div><div style="font-size:18px;font-weight:600">${largest ? `${largest.action === "Buy" ? "Bought" : "Sold"} ${esc(largest.ticker)} — ${esc(largest.amount)}` : "—"}</div><div class="small2">${largest ? fdate(largest.date) : ""}</div></div></div>
        <p class="small2" style="font-style:italic">Filed under the STOCK Act, typically within 45 days of each trade. Amounts are disclosed as ranges; totals use the midpoint.</p>
        <div class="stat4"><div><div class="label">Buys (12m)</div><div class="v up">${year.filter((t) => t.action === "Buy").length}</div></div><div><div class="label">Sells (12m)</div><div class="v down">${year.filter((t) => t.action === "Sell").length}</div></div>
          <div><div class="label">Buy %</div><div class="v">${year.length ? Math.round((year.filter((t) => t.action === "Buy").length / year.length) * 100) + "%" : "—"}</div></div><div><div class="label">Last 30d</div><div class="v">${tr.filter((t) => t.date >= d30).length}</div></div></div>
        ${WL.length ? `<div class="banner" style="margin-top:14px">${tr.filter((t) => WL.includes(t.ticker)).length ? `Traded your names: ${[...new Set(tr.filter((t) => WL.includes(t.ticker)).map((t) => t.ticker))].map(esc).join(", ")}` : "Has not traded any of your names in the filings read."}</div>` : ""}</div>
      <div class="pcard" style="margin-top:14px"><div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px"><b class="serif" style="font-size:18px">📄 Latest filing: the moves that matter</b><span class="small2">Filed ${fdate(tr[0]?.filed)} · ${inLast.length} line items</span></div>
        <div class="grid2" style="margin-top:10px"><div><div class="label up">↗ Major buys</div>${bars(buys, css("--good"))}</div><div><div class="label down">↘ Major sells</div>${bars(sells, css("--critical"))}</div></div></div>
      <h3 class="sect">All disclosed trades</h3>${congTable(tr, true)}`;
  }

  /* ======================= METALS ======================= */
  async function pageMetals() {
    const el = $("#p-metals");
    el.innerHTML = `<div class="kicker">Metals</div><h1 class="serif">Gold, silver and the rest</h1>${loading("Loading prices")}`;
    const m = C.metals || (C.metals = await api("/api/metals"));
    const G = SERIES();
    el.innerHTML = `<div class="kicker">Metals</div><h1 class="serif">Gold, silver and the rest</h1>
      <p class="lede">Futures prices in USD (COMEX/NYMEX via Yahoo), with how far each sits from its 5-year high.</p>
      ${m.gold_silver_ratio ? `<div class="banner">Gold / silver ratio: <b class="mono">${m.gold_silver_ratio.toFixed(1)}</b> — one ounce of gold buys ${m.gold_silver_ratio.toFixed(0)} ounces of silver (long-run average roughly 60–70).</div>` : ""}
      <div class="grid2" style="margin-top:14px">${m.metals.map((x, i) => `<div class="pcard metal"><div style="display:flex;justify-content:space-between;align-items:baseline"><h4>${esc(x.name)}</h4><span class="small2">per ${esc(x.unit)}</span></div>
        <div class="big">$${x.price.toLocaleString(undefined, { maximumFractionDigits: 2 })} <small class="${cl(x.chg1d)}" style="display:inline;font-size:14px">${pc(x.chg1d)}</small></div>
        <div class="mono small2" style="margin-top:4px">1m <span class="${cl(x.chg1m)}">${pc(x.chg1m)}</span> · 1y <span class="${cl(x.chg1y)}">${pc(x.chg1y)}</span> · 5y <span class="${cl(x.chg5y)}">${pc(x.chg5y, 0)}</span> · ${x.from_high > -0.01 ? '<span class="up">at 5-year high</span>' : pc(x.from_high, 0) + " from 5y high"}</div>
        <div style="height:150px"><canvas id="mt${i}"></canvas></div></div>`).join("")}</div>
      <h3 class="sect">Miners & metal funds</h3>
      <table class="t"><tr><th>Ticker</th><th>Name</th><th class="num">Price</th><th class="num">1D</th><th class="num">5D</th><th class="num">1M</th></tr>
        ${m.miners.map((x) => `<tr><td>${tkLink(x.ticker)}</td><td>${esc(x.name)}</td><td class="num">${px(x.price)}</td><td class="num ${cl(x.chg1d)}">${pc(x.chg1d)}</td><td class="num ${cl(x.chg5d)}">${pc(x.chg5d)}</td><td class="num ${cl(x.chg1m)}">${pc(x.chg1m)}</td></tr>`).join("")}</table>
      <p class="small2">Prices as of ${esc(m.as_of)}.</p>`;
    m.metals.forEach((x, i) => {
      const col = [css("--s4"), "#cbd5e1", css("--s1"), css("--s2"), "#fb923c"][i] || G[i];
      deskCharts.push(new Chart($("#mt" + i), { type: "line", data: { labels: x.series.map((p) => p.d), datasets: [{ data: x.series.map((p) => p.c), borderColor: col, borderWidth: 1.5, pointRadius: 0, fill: true, backgroundColor: col + "18", tension: 0.2 }] },
        options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { display: false }, y: { ticks: { color: css("--muted"), maxTicksLimit: 4 }, grid: { color: css("--grid") } } } } }));
    });
  }

  /* ======================= SIGNALS (merged Stock Analyser) ======================= */
  function pageSignals(t) {
    const f = $("#stockFrame");
    if (window.MD_PUBLIC) {
      $("#p-signals").innerHTML = `<div class="kicker">Signals</div><h1 class="serif">Price signals</h1><p class="lede">The indicator engine runs in Python, so it needs the full app on your own PC. The public edition shows prices, scores, insiders and reports; see the source code to run everything.</p>`;
      return;
    }
    if (!f.src) f.src = "/stock/" + (t ? "?t=" + encodeURIComponent(t) : "");
    else if (t) f.contentWindow.postMessage({ type: "price", ticker: t }, location.origin);
  }
  window.addEventListener("message", (e) => { if (e.origin === location.origin && e.data?.type === "fundamentals" && e.data.ticker) go("#/stock/" + encodeURIComponent(e.data.ticker)); });

  /* ======================= REPORTS ======================= */
  async function pageReports(id) {
    const mount = $("#reportMount");
    if (id) {
      const d = current?.id === id ? current : await api(`/api/analyses/${id}`);
      render(d);
      mount.innerHTML = ""; mount.appendChild($("#dash"));
      const t = d.company?.ticker;
      if (t) mount.insertAdjacentHTML("afterbegin", `<div class="small2" style="margin:18px 0 8px">Saved report ${esc(d.created || "")} · <a class="lnk" href="#/stock/${encodeURIComponent(t)}">Open ${esc(t)} stock page ›</a></div>`);
      setTimeout(() => mount.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    } else { mount.innerHTML = ""; $("#dashHome").appendChild($("#dash")); }
  }

  /* ======================= HELP ======================= */
  function pageHelp() {
    $("#p-help").innerHTML = `<div class="kicker">How it works</div><h1 class="serif">The Desk score</h1>
      <p class="lede">A 100-point reading of a company's published figures. The same rules apply to every company, so a 72 for a retailer means the same as a 72 for a chip maker.</p>
      <table class="t" style="max-width:820px"><tr><th>Pillar</th><th class="num">Points</th><th>What it asks</th></tr>
        <tr><td><b>Quality</b></td><td class="num">30</td><td>Gross margin, operating margin, return on capital employed (10 each)</td></tr>
        <tr><td><b>Growth</b></td><td class="num">20</td><td>Sales growth 5, earnings growth 5, how steady profits were over recent quarters 10</td></tr>
        <tr><td><b>Cash flow</b></td><td class="num">10</td><td>Cash conversion (operating cash ÷ net income) 6, free-cash-flow margin 4</td></tr>
        <tr><td><b>Stability</b></td><td class="num">10</td><td>Debt ÷ equity 5, interest cover 5</td></tr>
        <tr><td><b>Valuation</b></td><td class="num">10</td><td>P/E 6, trailing minus forward P/E 4 (earnings expected to grow)</td></tr>
        <tr><td><b>Ownership</b></td><td class="num">15</td><td>Insider ownership 10, institutional ownership 5</td></tr>
        <tr><td><b>Dividends</b></td><td class="num">5</td><td>Yield 3, dividend growth 2 — no dividend = pillar left out, not penalised</td></tr></table>
      <p>The five quick reads: <b>Profit</b> = Quality, <b>Cash</b> = Cash flow, <b>Stable</b> = Stability, <b>Value</b> = Valuation, <b>Moat</b> = gross margin alone (banks: return on equity). Bands: 85+ Exceptional · 70 Strong · 55 Good · 40 Average · 25 Below average · under 25 Weak.</p>
      <p class="small2">Pillar weights and the profit/cash/stability/valuation thresholds follow the method Winston publishes at <a href="https://winstondaily.com/how-the-winston-score-works" target="_blank" rel="noopener">winstondaily.com/how-the-winston-score-works</a>; growth, ownership and dividend thresholds are our own. Banks use ROE and profit margin for Quality.</p>
      <h3 class="sect">Where the data comes from (all free)</h3>
      <ul><li>Prices, statements, ownership, news: Yahoo Finance (via yfinance)</li><li>Insider trades: SEC EDGAR Form 4 filings, read daily</li><li>Congress trades: U.S. House Clerk periodic transaction reports (PDF), read every 6 hours</li><li>Deep analysis: SEC EDGAR XBRL + your free Gemini key</li></ul>
      <p class="small2">A reading of public data. Not investment advice.</p>`;
  }

  /* ======================= top bar: search, alerts, rail ======================= */
  let sT, sIdx = -1;
  const gs = $("#gsearch"), sr = $("#sresults");
  gs.addEventListener("input", () => {
    clearTimeout(sT);
    const q = gs.value.trim();
    if (!q) { sr.hidden = true; return; }
    sT = setTimeout(async () => {
      const [stocks, cong] = await Promise.all([api(`/api/search?q=${encodeURIComponent(q)}`).catch(() => []), C.congress ? Promise.resolve(C.congress) : api("/api/congress").then((g) => (C.congress = g)).catch(() => null)]);
      const pols = (cong?.politicians || []).filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 4);
      sIdx = -1;
      sr.innerHTML = stocks.slice(0, 10).map((x) => `<div data-h="#/stock/${encodeURIComponent(x.ticker)}"><b>${esc(x.ticker)}</b>${esc(x.name)}<small>${esc(x.exchange)}</small></div>`).join("")
        + pols.map((p) => `<div data-h="#/congress/${encodeURIComponent(p.name)}"><b>🏛</b>${esc(p.name)}<small>${esc(p.district)}</small></div>`).join("")
        || `<div data-h="#/stock/${encodeURIComponent(q.toUpperCase())}"><b>${esc(q.toUpperCase())}</b>Open as ticker</div>`;
      sr.hidden = false;
      sr.querySelectorAll("div").forEach((d) => (d.onmousedown = () => { go(d.dataset.h); gs.value = ""; sr.hidden = true; }));
    }, 220);
  });
  gs.addEventListener("keydown", (e) => {
    const items = [...sr.querySelectorAll("div")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sIdx = Math.max(0, Math.min(items.length - 1, sIdx + (e.key === "ArrowDown" ? 1 : -1))); items.forEach((d, i) => d.classList.toggle("on", i === sIdx)); }
    if (e.key === "Enter") { const d = items[Math.max(0, sIdx)]; go(d ? d.dataset.h : "#/stock/" + encodeURIComponent(gs.value.trim().toUpperCase())); gs.value = ""; sr.hidden = true; }
    if (e.key === "Escape") sr.hidden = true;
  });
  gs.addEventListener("blur", () => setTimeout(() => (sr.hidden = true), 150));

  let ALERTS = [];
  function updateAlerts(h) {
    if (!h) return;
    const soon = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
    const d14 = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10), d30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    ALERTS = [
      ...h.names.filter((n) => Math.abs(n.chg1d || 0) >= 0.04).map((n) => ({ k: "Big move", t: `${n.ticker} ${pc(n.chg1d)} today`, h: "#/stock/" + n.ticker })),
      ...h.upcoming.filter((u) => u.date <= soon).map((u) => ({ k: "Earnings", t: `${u.ticker} reports ${fdate(u.date)}`, h: "#/stock/" + u.ticker })),
      ...h.insiders.filter((t) => t.date >= d14).map((t) => ({ k: "Insiders", t: `${t.insider} ${t.action === "Buy" ? "bought" : "sold"} ${usd(t.value)} of ${t.ticker}`, h: "#/stock/" + t.ticker })),
      ...h.congress.filter((t) => t.filed >= d30).map((t) => ({ k: "Congress", t: `${t.politician} ${t.action === "Buy" ? "bought" : "sold"} ${t.ticker} (${t.amount})`, h: "#/congress/" + encodeURIComponent(t.politician) })),
    ];
    $("#bellDot").hidden = !ALERTS.length;
  }
  $("#bell").onclick = async () => {
    const a = $("#alerts");
    if (!a.hidden) { a.hidden = true; return; }
    if (!C.home) { a.innerHTML = `<div class="a">Loading…</div>`; a.hidden = false; C.home = await api("/api/home"); updateAlerts(C.home); }
    a.innerHTML = ALERTS.length ? ALERTS.map((x) => `<div class="a" data-h="${x.h}"><span class="label">${esc(x.k)}</span>${esc(x.t)}</div>`).join("") : `<div class="a">Nothing new about your names.</div>`;
    a.hidden = false;
    a.querySelectorAll("[data-h]").forEach((d) => (d.onclick = () => { go(d.dataset.h); a.hidden = true; }));
  };
  document.addEventListener("click", (e) => { if (!e.target.closest("#alerts,#bell")) $("#alerts").hidden = true; });
  $("#railToggle").onclick = () => { document.body.classList.toggle("rail-open"); localStorage.setItem("railOpen", document.body.classList.contains("rail-open") ? "1" : ""); };
  if (localStorage.getItem("railOpen")) document.body.classList.add("rail-open");

  /* start */
  const q = new URLSearchParams(location.search);
  if (q.get("t") && !location.hash) location.hash = "#/stock/" + encodeURIComponent(q.get("t").toUpperCase());
  fetch("/api/demo").then((r) => r.json()).catch(() => ({})).then((d) => {
    DEMO = d;
    if (d.demo) {
      document.body.classList.add("demo");
      const b = document.createElement("div");
      b.className = "demobar";
      b.innerHTML = d.public ? `<b>Public edition</b> · ${(d.companies || 0).toLocaleString()} US companies · prices, scores and news refresh every hour (last ${esc(d.snapshot || "")}) · your watchlist stays in this browser <a href="#" id="srcLink" target="_blank" rel="noopener">· source code</a>` : `<b>Live demo</b> · read-only · market data snapshot of ${esc(d.snapshot || "recent date")}${d.ai ? " · AI questions limited per visitor" : " · AI features off (saved reports shown)"} <a href="#" id="srcLink" target="_blank" rel="noopener">· source code</a>`;
      $("#view").prepend(b);
      if (d.repo) $("#srcLink").href = d.repo; else $("#srcLink").remove();
    }
  }).finally(() => loadWL().then(route));
})();
