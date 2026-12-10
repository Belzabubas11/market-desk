"""Hourly: build the public site's data files from SEC numbers (fund.json) + Yahoo prices.

  python tools/public/build_site.py <site_dir> <cache_dir> [--full] [--daily]

--full   re-download one year of prices for every company (otherwise the last 5 days are merged in)
--daily  also refresh the slow feeds: SEC insider Form 4s, House trades
Writes <site_dir>/data/*.json and <site_dir>/data/s/<TICKER>.json. Never reads the owner's data/ folder.
"""
import json
import math
import re
import os
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

SITE = Path(sys.argv[1] if len(sys.argv) > 1 else "build/site")
CACHE = Path(sys.argv[2] if len(sys.argv) > 2 else "build/cache")
FULL, DAILY = "--full" in sys.argv, "--daily" in sys.argv
ROOT = Path(__file__).resolve().parents[2]
os.environ["MD_DATA"] = str((CACHE / "appdata").resolve())  # the app's own caches live here, not in data/
os.environ["MD_DEMO"] = "1"  # keys only from the environment
os.environ.setdefault("MD_YF_CACHE", str((CACHE / "yf").resolve()))
sys.path.insert(0, str(ROOT))
# first run: start from the checked-in public snapshot of the SEC insider / House feeds instead of an empty history
_app_cache = CACHE / "appdata" / "cache"
_app_cache.mkdir(parents=True, exist_ok=True)
for _n in ("insider_feed.json", "insider_price_check.json", "congress.json"):
    if not (_app_cache / _n).exists() and (ROOT / "samples" / "seed" / _n).exists():
        shutil.copy2(ROOT / "samples" / "seed" / _n, _app_cache / _n)

import yfinance as yf  # noqa: E402

from app import desk, score, smartmoney  # noqa: E402

DATA = SITE / "data"
(DATA / "s").mkdir(parents=True, exist_ok=True)
NOW = datetime.now(timezone.utc)
STAMP = NOW.strftime("%Y-%m-%d %H:%M UTC")


# filer countries where the US line is usually an ADR (one ADR = several shares): no market cap from SEC share counts
ADR_COUNTRIES = {"CN", "HK", "KY", "SG", "JP", "TW", "MY", "KR", "IN", "BR", "MX", "AR", "CL", "ID", "TH", "PH", "VG", "ZA", "CO", "PE", "TR"}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def jdump(p, obj):
    p.write_text(json.dumps(obj, separators=(",", ":"), default=str), encoding="utf-8")


def num(v):
    return v if isinstance(v, (int, float)) and math.isfinite(v) else None


# ---------------- prices ----------------
def prices(tickers):
    p = CACHE / "px.json"
    px = {} if FULL or not p.exists() else json.loads(p.read_text(encoding="utf-8"))
    need_full = [t for t in tickers if t not in px]
    recent = [t for t in tickers if t in px]

    def pull(batch, period):
        for attempt in range(3):
            try:
                df = yf.download(batch, period=period, interval="1d", auto_adjust=False, progress=False, group_by="ticker", threads=True)
                out = {}
                for tk in batch:
                    try:
                        c = (df[tk]["Close"] if len(batch) > 1 else df["Close"]).dropna()
                        v = (df[tk]["Volume"] if len(batch) > 1 else df["Volume"]).reindex(c.index).fillna(0)
                        out[tk] = [[str(i.date()), round(float(x), 4), int(vv)] for i, x, vv in zip(c.index, c, v)]
                    except Exception:
                        pass
                return out
            except Exception as e:
                log("download retry", attempt, type(e).__name__)
                time.sleep(30 * (attempt + 1))
        return {}

    for period, group in (("1y", need_full), ("5d", recent)):
        for i in range(0, len(group), 250):
            got = pull(group[i:i + 250], period)
            for tk, rows in got.items():
                if period == "1y" or tk not in px:
                    px[tk] = rows
                else:
                    old = {r[0]: r for r in px[tk]}
                    old.update({r[0]: r for r in rows})
                    cut = str((NOW - timedelta(days=372)).date())
                    px[tk] = [old[d] for d in sorted(old) if d >= cut]
            log(f"prices {period}: {min(i + 250, len(group))}/{len(group)}")
    jdump(p, px)
    return px


# ---------------- numbers -> ratios -> Desk Score ----------------
def net_income(y):
    """NetIncomeLoss, cross-checked: the SEC frame keeps the latest filing, which can carry a sign slip
    (e.g. a loss entered as a positive number). Trust the sign that agrees with EPS."""
    ni, pl, eps = num(y.get("net_income")), num(y.get("profit_loss")), num(y.get("eps"))
    v = ni if ni is not None else pl
    if v is None or eps is None or eps == 0 or (v > 0) == (eps > 0):
        return v
    if pl is not None and (pl > 0) == (eps > 0):
        return pl
    return -v


def ratios(f, mcap):
    ys = sorted(f.get("years", {}).keys(), reverse=True)
    y0 = f["years"][ys[0]] if ys else {}
    y1 = f["years"][ys[1]] if len(ys) > 1 else {}
    y2 = f["years"][ys[2]] if len(ys) > 2 else {}
    b = f.get("bal", {})
    g = lambda d, k: num(d.get(k))
    rev, ni, op, ocf = g(y0, "revenue"), net_income(y0), g(y0, "op_income"), g(y0, "ocf")
    gp = g(y0, "gross_profit") or ((rev - g(y0, "cost_of_revenue")) if rev and g(y0, "cost_of_revenue") is not None else None)
    capex = g(y0, "capex") or 0
    debt = (g(b, "lt_debt") or 0) + (g(b, "st_debt") or 0)
    eq = g(b, "equity")
    div = lambda a, c: a / c if a is not None and c not in (None, 0) else None
    grow = lambda a, c: (a / c - 1) if a is not None and c and c > 0 else None
    checks = [x for x in ((rev, g(y1, "revenue")), (g(y1, "revenue"), g(y2, "revenue")), (ni, net_income(y1))) if x[0] is not None and x[1] is not None]
    bank = g(y0, "bank_ii") is not None and gp is None
    cap_emp = (g(b, "assets") - (g(b, "cur_liab") or 0)) if g(b, "assets") else None
    r = {
        "gross_margin": div(gp, rev) if rev and rev > 0 else None,
        "op_margin": div(op, rev) if rev and rev > 0 else None,
        "roce": div(op, cap_emp) if cap_emp and cap_emp > 0 else None,
        "sales_growth": grow(rev, g(y1, "revenue")),
        "eps_growth": grow(g(y0, "eps"), g(y1, "eps")),
        "consistency": (sum(1 for a, c in checks if a > c) / len(checks)) if checks else None,
        "cash_conversion": div(ocf, ni) if ni and ni > 0 else None,
        "fcf_margin": div((ocf - capex) if ocf is not None else None, rev) if rev and rev > 0 else None,
        "debt_to_equity": div(debt, eq) if eq and eq > 0 else None,
        "interest_cover": div(op, g(y0, "interest")) if g(y0, "interest") else None,
        "pe": div(mcap, ni) if mcap and ni and ni > 0 else (-1 if mcap and ni is not None else None),  # loss = 0 value points
        "div_yield": div(g(y0, "dividends"), mcap) if g(y0, "dividends") and mcap else None,
        "div_growth": grow(g(y0, "dividends"), g(y1, "dividends")),
        "bank": bank, "roe": div(ni, eq) if eq and eq > 0 else None,
    }
    facts = {"revenue_ttm": rev, "net_income_ttm": ni, "ocf_ttm": ocf, "fcf_ttm": (ocf - capex) if ocf is not None else None,
             "ebit_ttm": op, "fiscal_year": ys[0] if ys else None}
    flow = None
    if rev and rev > 0:
        m = lambda v: round(v / 1e6, 1) if v is not None else None
        r1 = g(y1, "revenue")
        flow = {"period_end": y0.get("end"), "annual": True, "revenue": m(rev), "cost_of_revenue": m(rev - gp) if gp is not None else None,
                "gross_profit": m(gp), "rnd": m(g(y0, "rnd")), "sga": None, "other_opex": m(gp - op - (g(y0, "rnd") or 0)) if gp is not None and op is not None else None,
                "operating_income": m(op), "non_operating": None, "pretax": None, "tax": None, "net_income": m(ni),
                "revenue_yoy": grow(rev, r1), "net_income_yoy": grow(ni, net_income(y1))}
    return r, facts, flow


def completeness(f):
    ys = f.get("years", {})
    have = sum(1 for k in ("revenue", "net_income", "op_income", "ocf") if any(k in y for y in ys.values()))
    return "full" if have == 4 and len(ys) >= 2 else "partial" if have else "none"


# ---------------- news ----------------
def news_for(tickers):
    p = CACHE / "news.json"
    old = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}

    def one(tk):
        try:
            return tk, desk.news(yf.Ticker(tk), 6)
        except Exception:
            return tk, None
    with ThreadPoolExecutor(6) as ex:
        for tk, items in ex.map(one, tickers):
            if items:
                old[tk] = {"t": time.time(), "items": items}
    old = {k: v for k, v in old.items() if time.time() - v["t"] < 4 * 86400}
    jdump(p, old)
    return old


# ---------------- main ----------------
def main():
    t0 = time.time()
    fund = json.loads((CACHE.parent / "data" / "fund.json").read_text(encoding="utf-8")) if (CACHE.parent / "data" / "fund.json").exists() \
        else json.loads((DATA / "fund.json").read_text(encoding="utf-8"))
    rows_f = {tk: f for tk, f in fund["rows"].items() if f.get("sector") != "Shell / SPAC" and str(f.get("sic")) != "6221"
              and not re.search(r"\b(ETF|Fund|Trust Units)\b", f["name"] or "")}  # funds / commodity pools are not companies
    log(f"{len(rows_f)} companies from SEC ({fund['built']})")
    px = prices(sorted(rows_f))

    if DAILY:
        log("insiders: refreshing SEC Form 4 feed")
        try:
            smartmoney.refresh_insiders(max_days=8)
        except Exception as e:
            log("insider refresh failed:", e)
        try:
            smartmoney.refresh_congress()
        except Exception as e:
            log("congress refresh failed:", e)
    feed = smartmoney.insider_feed(365)
    by_tk = {}
    for t in feed["buys"] + feed["sells"]:
        by_tk.setdefault(t["ticker"], []).append(t)

    rows, cards = [], {}
    for tk, f in rows_f.items():
        h = px.get(tk) or []
        if len(h) < 2:
            continue
        price, prev = h[-1][1], h[-2][1]
        closes = [x[1] for x in h]
        at = lambda n: closes[-1 - n] if len(closes) > n else None
        shares = num(f.get("bal", {}).get("shares"))
        loc = f.get("bal", {}).get("loc") or ""
        foreign = not loc or loc[:2] in ADR_COUNTRIES
        # a foreign filer's US line is often an ADR (one ADR = several ordinary shares), so price x SEC share count is wrong
        mcap = price * shares if shares and not foreign else None
        r, facts, flow = ratios(f, mcap)
        s = score.compute(r)
        pil = {p["name"]: p["points"] for p in s["pillars"]}
        if pil.get("Valuation") is None or (pil.get("Quality") is None and not r.get("bank")) or (completeness(f) != "full" and not r.get("bank")):
            s.update(score=None, band=score.band(None))  # not enough data for a fair score: show none rather than a rescaled one
        s["summary"] = score.one_liner(s) if s["score"] is not None else "Not enough SEC data for a full score."
        dv = sum(x[1] * x[2] for x in h[-20:]) / min(20, len(h))  # average daily $ volume, last month
        row = {"ticker": tk, "name": f["name"], "sector": f.get("sector"), "industry": f.get("industry"), "country": "United States",
               "exchange": f["exchange"], "currency": "USD", "price": price, "chg1d": price / prev - 1 if prev else None,
               "chg5d": price / at(5) - 1 if at(5) else None, "chg1m": price / at(21) - 1 if at(21) else None,
               "chg52": price / closes[0] - 1 if len(closes) > 200 else None, "market_cap": mcap, "market_cap_usd": mcap,
               "dollar_vol": dv, "score": s["score"], "band": s["band"], **s["strip"], "growth": r["sales_growth"],
               "eps_growth": r["eps_growth"], "gross_margin": r["gross_margin"], "pe": r["pe"] if (r["pe"] or 0) > 0 else None, "div_yield": r["div_yield"],
               "insider_pct": None, "data": completeness(f), "foreign": foreign, "updated": h[-1][0]}
        rows.append(row)
        ins = sorted(by_tk.get(tk, []), key=lambda t: t["date"], reverse=True)
        cut90 = str((NOW - timedelta(days=90)).date())
        cards[tk] = {
            "ticker": tk, "name": f["name"], "sector": f.get("sector"), "industry": f.get("industry"), "exchange": f["exchange"],
            "country": "United States", "currency": "USD", "financial_currency": "USD", "website": None, "logo": None,
            "summary": None, "employees": None, "price": price, "change": price - prev, "change_pct": price / prev - 1,
            "market_cap": mcap, "high52": max(closes), "low52": min(closes), "short_pct_float": None, "beta": None, "earnings_date": None,
            "score": s, "facts": facts, "flow": flow, "data": completeness(f), "cik": f.get("cik"),
            "insiders": {"trades": [{k: t.get(k) for k in ("date", "insider", "position", "action", "shares", "value", "price")} for t in ins[:60]],
                         "bought_12m": sum(t["value"] for t in ins if t["action"] == "Buy"), "sold_12m": sum(t["value"] for t in ins if t["action"] == "Sell"),
                         "buys_12m": sum(1 for t in ins if t["action"] == "Buy"), "sells_12m": sum(1 for t in ins if t["action"] == "Sell"),
                         "bought_90d": sum(t["value"] for t in ins if t["action"] == "Buy" and t["date"] >= cut90),
                         "buyers_90d": len({t["insider"] for t in ins if t["action"] == "Buy" and t["date"] >= cut90})},
            "news": [], "prices": [{"d": d, "c": c} for d, c, _ in h], "as_of": STAMP, "price_date": h[-1][0],
            "years": f.get("years"), "bal": f.get("bal"),
        }
    log(f"scored {len(rows)} companies")

    # news: biggest names + today's biggest movers (liquid ones) - ~250 calls an hour
    liquid = [r for r in rows if (r["dollar_vol"] or 0) > 2e6]
    pick = [r["ticker"] for r in sorted(rows, key=lambda r: -(r["market_cap"] or 0))[:120]]
    pick += [r["ticker"] for r in sorted(liquid, key=lambda r: -abs(r["chg1d"] or 0))[:80]]
    pick += [t["ticker"] for t in feed["buys"][:40]]
    nws = news_for(list(dict.fromkeys(t for t in pick if t in cards)))
    for tk, c in cards.items():
        c["news"] = (nws.get(tk) or {}).get("items", [])
        jdump(DATA / "s" / f"{tk}.json", c)

    from app import screener
    themes, th_list = screener.THEMES, None
    tab = {"rows": [], "regions": {"United States": len(rows)}, "sectors": sorted({r["sector"] for r in rows if r.get("sector")}),
           "status": {"running": False, "updated": STAMP, "msg": f"{len(rows)} companies"}}
    for r in rows:
        th = [n for n, s in themes.items() if r["ticker"] in s]
        ind = r.get("industry") or ""
        if "Semiconductor" in ind:
            th.append("Semiconductors")
        if (r.get("growth") or 0) >= 0.25 and (r.get("eps_growth") or 0) >= 0.25:
            th.append("Record Growth")
        r["themes"] = sorted(set(th))
        r["insiders_buying"] = r["ticker"] in {t["ticker"] for t in feed["buys"]}
        r["high_insider"] = False
        tab["rows"].append(r)
    tab["themes"] = ["Record Growth", "AI & Machine Learning", "AI Infrastructure", "Semiconductors", "Drones & Warfare", "Quantum Computing",
                     "Cybersecurity", "Robotics & Automation", "Uranium & Nuclear", "Space & Satellites"]
    jdump(DATA / "screener.json", tab)

    mk = desk.market()
    jdump(DATA / "market.json", mk)
    try:
        jdump(DATA / "metals.json", desk.metals())
    except Exception as e:
        log("metals failed", e)
    jdump(DATA / "insiders.json", smartmoney.insider_feed(90))
    try:
        g = smartmoney.congress()
        g["all_trades"] = sorted(smartmoney._load(smartmoney.CONG_FILE, {"trades": []})["trades"], key=lambda t: (t["filed"], t["date"]), reverse=True)
        jdump(DATA / "congress.json", g)
    except Exception as e:
        log("congress failed", e)

    # home: market + movers + market news (no personal watchlist; visitors keep theirs in their browser)
    big = [r for r in rows if (r["market_cap"] or 0) >= 300e6 and (r["dollar_vol"] or 0) > 1e6]
    movers = lambda rs, rev: [{k: r[k] for k in ("ticker", "name", "price", "chg1d", "market_cap", "score", "band")} for r in sorted(rs, key=lambda r: r["chg1d"] or 0, reverse=rev)[:12]]
    small = [r for r in big if r["market_cap"] < 2e9]
    jdump(DATA / "home.json", {"date": NOW.strftime("%A %d %B %Y"), "updated": STAMP, "market": mk,
                               "gainers": movers(big, True), "losers": movers(big, False), "small_gainers": movers(small, True),
                               "top_scores_small": [{k: r[k] for k in ("ticker", "name", "price", "chg1d", "market_cap", "score", "band")}
                                                    for r in sorted([r for r in small if r["score"] and r["data"] == "full"], key=lambda r: -r["score"])[:12]],
                               "insider_top": feed["buys"][:8], "news": [dict(n, ticker=tk) for tk in pick[:30] for n in (nws.get(tk) or {}).get("items", [])[:1]]})
    jdump(DATA / "search.json", [[r["ticker"], r["name"], r["exchange"]] for r in sorted(rows, key=lambda r: -(r["market_cap"] or 0))])
    jdump(DATA / "meta.json", {"built": STAMP, "companies": len(rows), "sec_built": fund["built"], "price_date": max(r["updated"] for r in rows)})
    log(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
