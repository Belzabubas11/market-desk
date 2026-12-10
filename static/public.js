/* Public (static) edition: answers the app's /api/* calls from pre-built JSON files and the visitor's own browser.
   Loaded only in the GitHub Pages build. Nothing here is sent anywhere; the watchlist lives in localStorage. */
(() => {
  const realFetch = window.fetch.bind(window);
  const BASE = "data/";
  const cache = {};
  const ok = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { "Content-Type": "application/json" } });
  const fail = (code, msg) => new Response(JSON.stringify({ detail: msg }), { status: code, headers: { "Content-Type": "application/json" } });
  const file = async (name) => {
    if (!cache[name]) cache[name] = realFetch(BASE + name).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
    try { return await cache[name]; } catch (e) { delete cache[name]; throw e; }
  };
  const WLKEY = "md_watchlist";
  const wl = () => { try { return JSON.parse(localStorage.getItem(WLKEY)) || []; } catch { return []; } };
  const setWl = (list) => {
    const clean = [...new Set((list || []).map((x) => String(x).toUpperCase().replace(/[^A-Z0-9.\-]/g, "").slice(0, 12)).filter(Boolean))].slice(0, 40);
    localStorage.setItem(WLKEY, JSON.stringify(clean));
    return clean;
  };
  const NO_AI = "The public edition has no server, so new AI analysis is off. Open a sample report under History, or run Market Desk on your own PC (see the source code).";

  async function home() {
    const [h, ins, cong] = await Promise.all([file("home.json"), file("insiders.json").catch(() => ({ buys: [], sells: [] })), file("congress.json").catch(() => ({ trades: [] }))]);
    const list = wl();
    const cards = (await Promise.all(list.map((t) => file(`s/${t}.json`).catch(() => null)))).filter(Boolean);
    const names = cards.map((c) => {
      const p = c.prices || [], last = p.length - 1, at = (n) => (p[last - n] || {}).c;
      return { ticker: c.ticker, name: c.name, price: c.price, chg1d: c.change_pct, chg5d: at(5) ? c.price / at(5) - 1 : null,
        chg1m: at(21) ? c.price / at(21) - 1 : null, date: c.price_date, spark: p.slice(-22).map((x) => x.c), news: c.news || [],
        earnings_date: null, score: c.score?.score, band: c.score?.band, insiders_90d: c.insiders?.bought_90d, flow: c.flow };
    });
    const mine = (xs) => xs.filter((t) => list.includes(t.ticker));
    return { ...h, watchlist: list, names, upcoming: [], recent_earnings: [],
      insiders: mine([...(ins.buys || []), ...(ins.sells || [])]).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 20),
      congress: mine(cong.trades || []).slice(0, 20), insider_top: (ins.buys || []).slice(0, 8), congress_latest: (cong.trades || []).slice(0, 8) };
  }

  async function search(q) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const all = await file("search.json");
    const hits = [];
    for (const [t, name, ex] of all) {
      const tl = t.toLowerCase(), nl = (name || "").toLowerCase();
      const s = tl === q ? 0 : tl.startsWith(q) ? 1 : nl.startsWith(q) ? 2 : nl.includes(q) ? 3 : -1;
      if (s >= 0) hits.push([s, { ticker: t, name, exchange: ex }]);
      if (hits.length > 400) break;
    }
    return hits.sort((a, b) => a[0] - b[0]).slice(0, 15).map((x) => x[1]);
  }

  async function route(url, opt) {
    const u = new URL(url, location.href), p = u.pathname.replace(/^.*\/api\//, "/api/"), m = (opt?.method || "GET").toUpperCase();
    const q = (k) => u.searchParams.get(k) || "";
    if (p === "/api/demo") { const meta = await file("meta.json").catch(() => ({})); return ok({ demo: true, public: true, ai: false, repo: "https://github.com/Belzabubas11/market-desk", snapshot: meta.built, companies: meta.companies }); }
    if (p === "/api/watchlist") return ok(m === "POST" ? setWl(JSON.parse(opt.body || "{}").tickers) : wl());
    if (p === "/api/home") return ok(await home());
    if (p === "/api/paper") return fail(503, "The AI-written front page needs a server. Prices, scores and news below update every hour.");
    if (p === "/api/settings") return ok({ has_key: false, gemini_model: "", sec_user_agent: "", has_dart: false });
    if (p === "/api/search") return ok(await search(q("q")));
    if (p === "/api/analyses") return ok(await file("analyses/index.json").catch(() => []));
    if (p.startsWith("/api/analyses/")) return m === "GET" ? ok(await file(`analyses/${p.split("/").pop()}.json`)) : fail(403, "Read-only");
    if (p.startsWith("/api/card/")) {
      const t = decodeURIComponent(p.split("/").pop()).toUpperCase();
      try { return ok(await file(`s/${t}.json`)); } catch { return fail(404, `${t} is not in the public list (US-listed companies filing with the SEC).`); }
    }
    if (p === "/api/screener") return ok(await file("screener.json"));
    if (p === "/api/market") return ok(await file("market.json"));
    if (p === "/api/metals") return ok(await file("metals.json"));
    if (p === "/api/insiders") return ok(await file("insiders.json"));
    if (p === "/api/congress") {
      const g = await file("congress.json");
      const t = q("ticker").toUpperCase(), pol = q("politician").toLowerCase();
      if (!t && !pol) return ok(g);
      const tr = (g.all_trades || g.trades).filter((x) => (!t || x.ticker === t) && (!pol || x.politician.toLowerCase() === pol));
      return ok({ ...g, trades: tr, politicians: t ? [] : g.politicians, hot: t ? [] : g.hot });
    }
    if (p === "/api/analyze" || p === "/api/chat") return fail(403, NO_AI);
    if (m !== "GET") return fail(403, "The public edition is read-only.");
    return fail(404, "Not available in the public edition.");
  }

  window.fetch = (url, opt) => {
    const s = typeof url === "string" ? url : url.url;
    if (s.startsWith("/api/")) return route(s, opt).catch((e) => fail(500, String(e.message || e)));
    return realFetch(url, opt);
  };
  window.MD_PUBLIC = true;
})();
