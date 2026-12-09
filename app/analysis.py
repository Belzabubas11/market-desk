"""Orchestrates data sources, computes ratios, health scores and peer comparison."""
import json
import re
import statistics
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

from . import ai, config, dart, edgar, listing, market


def _sum(rows, key):
    vals = [r.get(key) for r in rows]
    return sum(vals) if vals and all(v is not None for v in vals) else None


def _div(a, b):
    return a / b if a is not None and b not in (None, 0) else None


def _pct(new, old):
    return (new - old) / abs(old) if new is not None and old not in (None, 0) else None


def _last(rows, key):
    for r in reversed(rows):
        if r.get(key) is not None:
            return r[key]
    return None


def company_data(ticker: str, res: dict | None = None, notes: list | None = None):
    """Best free fundamentals, in order: SEC EDGAR (US + foreign SEC filers) -> OpenDART (Korea) ->
    Yahoo Finance on the home listing (short history). ADRs/GDRs are resolved to the home listing."""
    if not ticker:
        return None
    res = res or listing.resolve(ticker)
    home, sec = res.get("home") or ticker, res.get("sec")
    f = None
    if sec:
        try:
            f = edgar.fundamentals(sec)
        except Exception:
            f = None
    try:
        k = dart.fundamentals(home)
    except Exception as e:
        k = None
        if notes is not None:
            notes.append(f"OpenDART failed ({e}); using shorter Yahoo history.")
    if k and (not f or len(k["quarters"]) > len(f.get("quarters", []))):
        f = k
    if not f or len(f.get("quarters", [])) < 4:
        # foreign SEC filers (20-F/6-K) have no quarterly XBRL -> take quarters from Yahoo (home listing)
        y = market.fundamentals(home)
        if y and not f:
            f = y
        elif y and len(y.get("quarters", [])) > len(f.get("quarters", [])) and y.get("currency") == f.get("currency"):
            f["quarters"] = y["quarters"]
            f["source"] = f"{f['source']} (annual) + Yahoo Finance (quarters)"
    if f and home != ticker:
        f["home_listing"] = home
    return f


def to_usd(f: dict, q: dict | None, notes: list):
    """Show everything in USD at today's rate (constant FX: growth rates stay as reported)."""
    src = (f or {}).get("currency")
    if f and src and src != "USD":
        rate = market.fx(src, "USD")
        if rate is None:
            notes.append(f"No {src}->USD rate; figures stay in {src}.")
        else:
            for r in f.get("quarters", []) + f.get("annual", []):
                for k in MONEY_KEYS:
                    if r.get(k) is not None:
                        r[k] *= rate
            f["reported_currency"], f["currency"], f["fx_rate"] = src, "USD", rate
    if q:  # market cap / EV are in the listing's trading currency
        qc = listing.norm_ccy(q.get("currency"))
        div = 1  # Yahoo gives market cap in the major unit (GBP) even when the price is in pence
        rate = 1.0 if qc == "USD" else market.fx(qc, "USD")
        if rate:
            for k in ("market_cap", "enterprise_value"):
                if q.get(k) is not None:
                    q[k] = q[k] / div * rate
            q["cap_currency"] = "USD"
    return f, q


def _merge_report(f: dict, ex: dict):
    """Make sure the uploaded report's own period is in the charts (it may be newer than any database)."""
    if not f or not ex or not ex.get("period_end") or (ex.get("currency") and f.get("currency") and ex["currency"] != f["currency"]):
        return
    cur = ex.get("current") or {}
    row = {"end": ex["period_end"], "label": ex.get("period_label") or ex["period_end"], "revenue": cur.get("revenue"),
           "gross_profit": cur.get("gross_profit"), "operating_income": cur.get("operating_income"),
           "net_income": cur.get("net_income"), "ocf": cur.get("operating_cash_flow"), "capex": cur.get("capex"),
           "cash": cur.get("cash_and_equivalents"), "lt_debt": cur.get("total_debt"),
           "total_assets": cur.get("total_assets"), "equity": cur.get("total_equity")}
    key = "quarters" if ex.get("period_months") == 3 else "annual" if (ex.get("period_months") or 0) >= 12 else None
    if not key or row["revenue"] is None:
        return
    rows = f.setdefault(key, [])
    def near(a, b):
        from datetime import date
        return abs((date.fromisoformat(a) - date.fromisoformat(b)).days) <= 10
    try:
        existing = next((r for r in rows if near(r["end"], row["end"])), None)
    except ValueError:
        return
    if existing:  # fill only gaps, database values win
        for k, v in row.items():
            if existing.get(k) is None and v is not None:
                existing[k] = v
    else:
        if key == "quarters":
            from .edgar import quarter_label
            try:
                row["label"] = quarter_label(row["end"])
            except ValueError:
                pass
        rows.append(row)
        rows.sort(key=lambda r: r["end"])


def _add_unfiled_quarter(f, res, ex, notes, models_used, progress):
    """If results were announced (8-K press release) but the 10-Q isn't filed yet, read the release."""
    sec = (res or {}).get("sec")
    if not f or not sec or not f.get("quarters") or "SEC EDGAR" not in (f.get("source") or ""):
        return
    last_end = f["quarters"][-1]["end"]
    if ex and (ex.get("period_end") or "") > last_end:
        return  # the uploaded report already brings the newest quarter
    try:
        path = edgar.latest_earnings_release(sec, last_end)
    except Exception:
        return
    if not path:
        return
    progress("Reading the newest earnings release (10-Q not filed yet)…")
    try:
        rel, model = ai.extract(path)
    except ai.AIError as e:
        notes.append(f"A newer earnings release exists but could not be read: {e}")
        return
    models_used.append(model)
    if (rel.get("period_end") or "") <= last_end or rel.get("period_months") != 3:
        return
    n = len(f["quarters"])
    _merge_report(f, rel)
    if len(f["quarters"]) > n:
        f["quarters"][-1]["from_release"] = True
        notes.append(f"Newest quarter ({rel.get('period_label')}, ended {rel['period_end']}) comes from the earnings "
                     "press release: the 10-Q is not filed yet, so cash-flow detail may be missing.")


def fiscal_labels(f: dict):
    """Add the company's own fiscal names (NVIDIA: quarter ending Oct 2026 = 'Q3 FY27')."""
    from datetime import date, timedelta
    A = (f or {}).get("annual") or []
    if not A:
        return
    fye = date.fromisoformat(A[-1]["end"])
    if fye.month == 12 and fye.day >= 25:
        return  # calendar-year company: calendar labels are already right
    for r in f.get("quarters", []):
        try:
            e = date.fromisoformat(r["end"])
        except (ValueError, TypeError):
            continue
        y = fye
        while y < e - timedelta(days=10):
            y = y.replace(year=y.year + 1)
        while y.replace(year=y.year - 1) >= e - timedelta(days=10):
            y = y.replace(year=y.year - 1)
        back = round((y - e).days / 91.3)
        r["fiscal"] = f"Q{4 - back} FY{str(y.year)[2:]}"


def metrics(f: dict, q: dict | None):
    if not f:
        return {}
    Q, A = f.get("quarters", []), f.get("annual", [])
    for r in Q + A:
        if r.get("ocf") is not None and r.get("capex") is not None:
            r["fcf"] = r["ocf"] - r["capex"]
        for k, num in (("gross_margin", "gross_profit"), ("op_margin", "operating_income"),
                       ("net_margin", "net_income"), ("fcf_margin", "fcf")):
            r[k] = _div(r.get(num), r.get("revenue"))
    def qkey(label):
        mm = re.match(r"Q(\d) (\d{4})$", label or "")
        return (int(mm.group(1)), int(mm.group(2))) if mm else None
    for i, r in enumerate(Q):  # YoY per quarter
        k = qkey(r.get("label"))
        prev = next((p for p in Q[:i] if k and qkey(p.get("label")) == (k[0], k[1] - 1)), None)
        r["revenue_yoy"] = _pct(r.get("revenue"), prev.get("revenue")) if prev else None
        r["revenue_qoq"] = _pct(r.get("revenue"), Q[i - 1].get("revenue")) if i else None
    for i, r in enumerate(A):
        r["revenue_yoy"] = _pct(r.get("revenue"), A[i - 1].get("revenue")) if i else None

    ttm_rows, prev_rows = Q[-4:], Q[-8:-4]
    use_q = len(ttm_rows) == 4
    base = ttm_rows if use_q else A[-1:]
    m = {k: _sum(base, k) for k in ("revenue", "gross_profit", "operating_income", "net_income",
                                     "ocf", "capex", "fcf", "buybacks", "dividends", "rnd", "da")}
    if use_q:  # newest quarter may come from a press release without cash flows: use last 4 complete quarters
        for k in ("ocf", "capex", "fcf", "buybacks", "dividends", "da"):
            if m[k] is None:
                have = [r for r in Q if r.get(k) is not None][-4:]
                m[k] = _sum(have, k) if len(have) == 4 else None
    m["basis"] = "TTM" if use_q else (A[-1]["label"] if A else "n/a")
    if use_q and len(prev_rows) == 4:
        m["revenue_growth"] = _pct(m["revenue"], _sum(prev_rows, "revenue"))
    else:  # not enough quarters (e.g. Yahoo data): use last full-year growth, apples to apples
        m["revenue_growth"] = _pct(A[-1].get("revenue"), A[-2].get("revenue")) if len(A) > 1 else None
    m["latest_quarter_yoy"] = Q[-1].get("revenue_yoy") if Q else None
    m["quarter"] = _quarter_view(Q)
    for k, num in (("gross_margin", "gross_profit"), ("op_margin", "operating_income"),
                   ("net_margin", "net_income"), ("fcf_margin", "fcf"), ("capex_intensity", "capex"),
                   ("rnd_intensity", "rnd")):
        m[k] = _div(m.get(num), m["revenue"])
    rows = Q or A
    bal = {k: _last(rows, k) for k in ("cash", "short_investments", "total_assets", "total_liabilities",
                                       "current_assets", "current_liabilities", "equity", "lt_debt",
                                       "st_debt", "retained_earnings")}
    m.update(bal)
    m["debt"] = (bal["lt_debt"] or 0) + (bal["st_debt"] or 0) if (bal["lt_debt"] or bal["st_debt"]) else None
    liquid = (bal["cash"] or 0) + (bal["short_investments"] or 0)
    m["net_cash"] = liquid - (m["debt"] or 0) if bal["cash"] is not None else None
    m["current_ratio"] = _div(bal["current_assets"], bal["current_liabilities"])
    m["debt_to_equity"] = _div(m["debt"], bal["equity"])
    m["roe"] = _div(m["net_income"], bal["equity"])
    m["roa"] = _div(m["net_income"], bal["total_assets"])
    m["shareholder_return"] = (m["buybacks"] or 0) + (m["dividends"] or 0)
    q = q or {}
    for k in ("market_cap", "pe", "forward_pe", "ev_ebitda", "ps", "pb", "price", "target_price", "beta"):
        m[k] = q.get(k)
    same_ccy = f.get("currency") == (q.get("cap_currency") or q.get("currency"))  # cap must match statements
    m["fcf_yield"] = m["fcf"] * 1e6 / m["market_cap"] if m["market_cap"] and m["fcf"] is not None and same_ccy else None
    if same_ccy and m["market_cap"]:  # fill multiples Yahoo lacks (e.g. Seoul listings)
        if m["pe"] is None and (m.get("net_income") or 0) > 0:
            m["pe"] = m["market_cap"] / (m["net_income"] * 1e6)
        if m["ps"] is None and m.get("revenue"):
            m["ps"] = m["market_cap"] / (m["revenue"] * 1e6)
    return m


def piotroski(f: dict):
    A = [a for a in (f or {}).get("annual", []) if a.get("total_assets")]
    if len(A) < 2:
        return None
    c, p = A[-1], A[-2]
    roa_c, roa_p = _div(c.get("net_income"), c["total_assets"]), _div(p.get("net_income"), p["total_assets"])
    lev = lambda r: _div(r.get("lt_debt") or 0, r["total_assets"])
    cr = lambda r: _div(r.get("current_assets"), r.get("current_liabilities"))
    gm = lambda r: _div(r.get("gross_profit"), r.get("revenue"))
    at = lambda r: _div(r.get("revenue"), r["total_assets"])
    sh_c, sh_p = c.get("diluted_shares"), p.get("diluted_shares")
    tests = [
        ("Profitable (ROA > 0)", roa_c is not None and roa_c > 0),
        ("Operating cash flow > 0", (c.get("ocf") or 0) > 0),
        ("ROA improving", roa_c is not None and roa_p is not None and roa_c > roa_p),
        ("Cash flow > net income", c.get("ocf") is not None and c.get("net_income") is not None and c["ocf"] > c["net_income"]),
        ("Leverage falling", (lev(c) or 0) <= (lev(p) or 0)),
        ("Liquidity improving", cr(c) is not None and cr(p) is not None and cr(c) > cr(p)),
        ("No share dilution (<2%)", sh_c is not None and sh_p is not None and sh_c <= sh_p * 1.02),
        ("Gross margin improving", gm(c) is not None and gm(p) is not None and gm(c) > gm(p)),
        ("Asset turnover improving", at(c) is not None and at(p) is not None and at(c) > at(p)),
    ]
    return {"score": sum(1 for _, ok in tests if ok), "tests": [{"name": n, "ok": bool(ok)} for n, ok in tests],
            "period": c["label"]}


def altman(m: dict):
    ta, tl = m.get("total_assets"), m.get("total_liabilities")
    if not ta or not tl or m.get("revenue") is None or not m.get("market_cap"):
        return None
    wc = (m.get("current_assets") or 0) - (m.get("current_liabilities") or 0)
    z = (1.2 * wc / ta + 1.4 * (m.get("retained_earnings") or 0) / ta + 3.3 * (m.get("operating_income") or 0) / ta
         + 0.6 * (m["market_cap"] / 1e6) / tl + 1.0 * m["revenue"] / ta)
    zone = "safe" if z > 2.99 else "grey" if z > 1.81 else "distress"
    return {"z": round(z, 2), "zone": zone}


def clamp(x, lo=0.0, hi=10.0):
    return max(lo, min(hi, x))


def pillars(m: dict):
    """Simple, transparent 0-10 scores. Heuristics, not investment advice."""
    if not m:
        return None
    s = {}
    g = m.get("revenue_growth")
    s["Growth"] = clamp(4 + g * 30) if g is not None else None
    om = m.get("op_margin")
    s["Profitability"] = clamp(om * 40) if om is not None else None
    fm = m.get("fcf_margin")
    s["Cash flow"] = clamp(3 + fm * 35) if fm is not None else None
    b = 5.0
    if m.get("net_cash") is not None:
        b += 3 if m["net_cash"] > 0 else -1
    de = m.get("debt_to_equity")
    if de is not None:
        b += 1 if de < 0.5 else -3 if de > 2 else 0
    cr = m.get("current_ratio")
    if cr is not None:
        b += 1 if cr > 1.2 else -1 if cr < 0.8 else 0
    s["Balance sheet"] = clamp(b)
    pe = m.get("pe")
    if pe:
        s["Valuation"] = 9 if pe < 15 else 7 if pe < 25 else 5 if pe < 40 else 3 if pe < 60 else 1
    elif m.get("ps"):
        ps = m["ps"]
        s["Valuation"] = 8 if ps < 2 else 6 if ps < 5 else 4 if ps < 10 else 2
    else:
        s["Valuation"] = None
    vals = [v for v in s.values() if v is not None]
    overall = sum(vals) / len(vals) if vals else None
    grade = None if overall is None else "A" if overall >= 8 else "B" if overall >= 6.5 else "C" if overall >= 5 else "D" if overall >= 3.5 else "F"
    return {"pillars": {k: (round(v, 1) if v is not None else None) for k, v in s.items()},
            "overall": round(overall, 1) if overall is not None else None, "grade": grade}


def _quarter_view(Q):
    """Latest quarter vs previous quarter and the same quarter a year earlier."""
    if not Q:
        return None
    c = Q[-1]
    prev = Q[-2] if len(Q) > 1 else {}
    k = None
    mm = re.match(r"Q(\d) (\d{4})$", c.get("label") or "")
    if mm:
        k = (int(mm.group(1)), int(mm.group(2)) - 1)
    ya = next((r for r in Q if k and re.match(r"Q(\d) (\d{4})$", r.get("label") or "")
               and (int(r["label"][1]), int(r["label"][-4:])) == k), {})
    pp = lambda a, b: (a - b) if a is not None and b is not None else None
    return {
        "label": c.get("fiscal") or c.get("label"), "end": c.get("end"), "from_release": c.get("from_release", False),
        "revenue": c.get("revenue"), "revenue_qoq": _pct(c.get("revenue"), prev.get("revenue")),
        "revenue_yoy": _pct(c.get("revenue"), ya.get("revenue")),
        "gross_margin": c.get("gross_margin"), "op_margin": c.get("op_margin"), "net_margin": c.get("net_margin"),
        "op_margin_change_yoy": pp(c.get("op_margin"), ya.get("op_margin")),
        "net_income": c.get("net_income"), "net_income_yoy": _pct(c.get("net_income"), ya.get("net_income")),
        "net_income_qoq": _pct(c.get("net_income"), prev.get("net_income")),
        "ocf": c.get("ocf"), "capex": c.get("capex"), "fcf": c.get("fcf"), "fcf_margin": c.get("fcf_margin"),
        "fcf_year_ago": ya.get("fcf"), "capex_yoy": _pct(c.get("capex"), ya.get("capex")),
    }


def _rule_quarter(q):
    good, bad = [], []
    if not q:
        return good, bad
    y = q.get("revenue_yoy")
    if y is not None:
        (good if y > 0.05 else bad if y < 0 else good).append(
            {"text": f"Quarter revenue {y:+.0%} YoY", "category": "growth", "weight": 3})
    qq = q.get("revenue_qoq")
    if qq is not None and abs(qq) > 0.02:
        (good if qq > 0 else bad).append({"text": f"Revenue {qq:+.0%} vs prior quarter", "category": "growth", "weight": 2})
    d = q.get("op_margin_change_yoy")
    if d is not None and abs(d) > 0.01:
        (good if d > 0 else bad).append({"text": f"Operating margin {d * 100:+.1f} pts YoY", "category": "profitability", "weight": 2})
    f = q.get("fcf")
    if f is not None:
        (good if f > 0 else bad).append({"text": f"Quarter free cash flow {'positive' if f > 0 else 'negative'}", "category": "cash", "weight": 2})
    return good, bad


def rule_insights(name, m, peers):
    """Free fallback when Gemini is unavailable: plain threshold rules vs peer median."""
    good, bad = [], []
    def med(k):
        vals = [p["metrics"].get(k) for p in peers if p.get("metrics") and p["metrics"].get(k) is not None]
        return statistics.median(vals) if vals else None
    def add(cond_good, cond_bad, text_g, text_b, cat, w=2):
        if cond_good:
            good.append({"text": text_g, "category": cat, "weight": w})
        elif cond_bad:
            bad.append({"text": text_b, "category": cat, "weight": w})
    g, gm = m.get("revenue_growth"), med("revenue_growth")
    if g is not None:
        add(g > 0.1 or (gm is not None and g > gm), g < 0 or (gm is not None and g < gm - 0.05),
            f"Revenue growing {g:+.0%} YoY", f"Revenue growth weak: {g:+.0%}", "growth", 3)
    om, omm = m.get("op_margin"), med("op_margin")
    if om is not None:
        add(om > 0.15 or (omm is not None and om > omm), om < 0.05,
            f"Operating margin {om:.0%}", f"Thin operating margin {om:.0%}", "profitability")
    fm = m.get("fcf_margin")
    if fm is not None:
        add(fm > 0.1, fm < 0, f"FCF margin {fm:.0%}", f"Burning cash: FCF margin {fm:.0%}", "cash", 3)
    ci = m.get("capex_intensity")
    if ci is not None and ci > 0.15:
        bad.append({"text": f"Heavy CapEx: {ci:.0%} of revenue", "category": "cash", "weight": 2})
    if m.get("net_cash") is not None:
        add(m["net_cash"] > 0, m["net_cash"] < 0, "Net cash balance sheet", "Net debt position", "balance_sheet", 1)
    pe, pem = m.get("pe"), med("pe")
    if pe and pem:
        add(pe < pem * 0.85, pe > pem * 1.25, f"P/E {pe:.0f} below peers ({pem:.0f})",
            f"P/E {pe:.0f} above peers ({pem:.0f})", "valuation")
    score = len(good) - len(bad)
    qg, qb = _rule_quarter(m.get("quarter"))
    return {"quarter_verdict": f"Latest quarter: {len(qg)} positives vs {len(qb)} negatives (rule-based).",
            "quarter_good": qg, "quarter_bad": qb,
            "verdict": f"{name}: {len(good)} strengths vs {len(bad)} weaknesses (rule-based, no AI).",
            "sentiment": max(-2, min(2, score)), "good": good, "bad": bad, "outlook": [],
            "moat_score": None, "moat_label": "", "rule_based": True}


def _report_series(ex: dict):
    """Build a minimal fundamentals dict from the report itself (private / non-listed companies)."""
    hist = sorted(ex.get("history") or [], key=lambda h: h.get("period_end") or "")
    rows_q, rows_a = [], []
    for h in hist:
        r = {"end": h.get("period_end"), "label": h.get("period_label"), "revenue": h.get("revenue"),
             "operating_income": h.get("operating_income"), "net_income": h.get("net_income"),
             "ocf": h.get("operating_cash_flow"), "capex": h.get("capex")}
        (rows_a if (h.get("period_months") or 12) >= 12 else rows_q if h.get("period_months") == 3 else []).append(r)
    cur = ex.get("current") or {}
    last = {"end": ex.get("period_end"), "label": ex.get("period_label"), "revenue": cur.get("revenue"),
            "gross_profit": cur.get("gross_profit"), "operating_income": cur.get("operating_income"),
            "net_income": cur.get("net_income"), "ocf": cur.get("operating_cash_flow"), "capex": cur.get("capex"),
            "cash": cur.get("cash_and_equivalents"), "lt_debt": cur.get("total_debt"),
            "total_assets": cur.get("total_assets"), "equity": cur.get("total_equity")}
    target = rows_a if (ex.get("period_months") or 12) >= 12 else rows_q
    target[:] = [r for r in target if r["end"] != last["end"]] + [last]
    return {"source": "Uploaded report", "name": ex.get("company_name"), "currency": ex.get("currency"),
            "quarters": rows_q, "annual": rows_a}


def _peer_block(ticker, name=None, why=None, extraction=None):
    res = listing.resolve(ticker) if ticker else {}
    f = company_data(ticker, res) if ticker else None
    if not f and extraction:
        f = _report_series(extraction)
    q = dict(market.quote(res.get("home") or ticker) or {}) if ticker else None
    f, q = to_usd(f, q, [])
    m = metrics(f, q) if f else {}
    return {"ticker": ticker, "name": (q or {}).get("name") or (f or {}).get("name") or name or ticker, "why": why,
            "source": (f or {}).get("source"), "currency": (f or {}).get("currency"),
            "metrics": m, "rating": pillars(m) if m else None,
            "series": [{"label": r["label"], "revenue": r.get("revenue")} for r in (f or {}).get("quarters", [])[-12:]]}


def run(file_path: Path | None = None, ticker: str | None = None, peers_override: list[str] | None = None,
        peer_files: list[Path] | None = None, progress=lambda s: None):
    notes, models_used = [], []
    ex = None
    if file_path:
        progress("Reading the report with Gemini…")
        try:
            ex, model = ai.extract(file_path)
            models_used.append(model)
        except ai.AIError as e:
            if not ticker:
                raise
            notes.append(f"Report not read by AI: {e}")
    ticker = (ticker or (ex or {}).get("ticker") or "").strip().upper()
    if not ticker and not ex:
        raise ValueError("Upload a report or type a ticker.")

    progress("Fetching 5-year fundamentals…")
    res = listing.resolve(ticker) if ticker else {}
    f = company_data(ticker, res, notes) if ticker else None
    _merge_report(f, ex)
    _add_unfiled_quarter(f, res, ex, notes, models_used, progress)
    if not f and ex:
        f = _report_series(ex)
        notes.append("No public data source found: charts use only figures inside the report.")
    q = dict(market.quote(res.get("home") or ticker) or {}) if ticker else None  # valuation from home listing
    listed_q = market.quote(ticker) if ticker else None
    fiscal_labels(f)
    f, q = to_usd(f, q, notes)  # UI shows the "reported in X, shown in USD" line
    m = metrics(f, q)

    # peers
    peers_meta = []
    if peers_override:
        peers_meta = [{"ticker": t.strip().upper(), "name": t.strip().upper(), "why": ""} for t in peers_override if t.strip()]
    elif ex and ex.get("peers"):
        peers_meta = ex["peers"]
    elif ticker:
        try:
            pl, model = ai.suggest_peers((f or {}).get("name") or ticker, ticker)
            peers_meta = pl["peers"]
            models_used.append(model)
        except ai.AIError as e:
            notes.append(f"Peers not suggested (add them manually): {e}")
    peers_meta = [p for p in peers_meta if p.get("ticker") and p["ticker"].upper() != ticker][:5]

    progress("Fetching competitors…")
    with ThreadPoolExecutor(6) as pool:
        peers = list(pool.map(lambda p: _peer_block(p["ticker"].upper(), p.get("name"), p.get("why")), peers_meta))
    for pf in peer_files or []:
        progress(f"Reading peer report {pf.name}…")
        try:
            pex, model = ai.extract(pf)
            models_used.append(model)
            peers.append(_peer_block(pex.get("ticker", "").upper() or None, pex.get("company_name"), "uploaded report", pex))
        except ai.AIError as e:
            notes.append(f"Peer file {pf.name} skipped: {e}")

    main_ccy = (f or {}).get("currency") or (ex or {}).get("currency")
    for p in peers:
        _to_currency(p, main_ccy, notes)

    progress("Fetching stock prices…")
    tickers = [t for t in [ticker] + [p["ticker"] for p in peers] if t]
    with ThreadPoolExecutor(6) as pool:
        px = dict(zip(tickers, pool.map(market.prices, tickers)))
    home = res.get("home")
    if ticker and home and home != ticker:
        lp = px.get(ticker) or {}
        if len(lp.get("daily", [])) < 200:  # ADR/GDR listed recently -> 1Y/5Y % change from home listing
            hp = market.prices(home)
            if hp:
                px[ticker] = hp
                notes.append(f"{ticker} has under a year of trading; price chart uses home listing {home} (% change in local currency).")

    rating = pillars(m)
    peer_avg = {}
    if peers:
        for k in (rating or {}).get("pillars", {}):
            vals = [p["rating"]["pillars"].get(k) for p in peers if p.get("rating") and p["rating"]["pillars"].get(k) is not None]
            peer_avg[k] = round(sum(vals) / len(vals), 1) if vals else None

    name = (ex or {}).get("company_name") or (q or {}).get("name") or (f or {}).get("name") or ticker
    if f and len(f.get("quarters", [])) > 20:  # 6 years fetched so year 1 has YoY; show 5 years
        f["quarters"] = f["quarters"][-20:]
    result = {
        "id": uuid.uuid4().hex[:10],
        "created": datetime.now().isoformat(timespec="seconds"),
        "company": {"name": name, "ticker": ticker, "currency": (f or {}).get("currency") or (ex or {}).get("currency"),
                    "reported_currency": (f or {}).get("reported_currency"), "home_listing": (f or {}).get("home_listing"),
                    "source": (f or {}).get("source"), "industry": (ex or {}).get("industry") or (q or {}).get("industry"),
                    "sector": (q or {}).get("sector"), "country": (ex or {}).get("country") or (q or {}).get("country")},
        "report": ex,
        "quarters": (f or {}).get("quarters", []),
        "annual": (f or {}).get("annual", []),
        "metrics": m,
        "quote": q,
        "rating": rating,
        "peer_avg": peer_avg,
        "piotroski": piotroski(f),
        "altman": altman(m) if (f or {}).get("currency") == ((q or {}).get("cap_currency") or (q or {}).get("currency")) else None,
        "listing": {**res, "price_currency": (listed_q or {}).get("currency"), "price": (listed_q or {}).get("price")},
        "peers": peers,
        "prices": px,
        "notes": notes,
    }

    progress("Writing insights…")
    summary = {
        "company": result["company"], "period": (ex or {}).get("period_label"),
        "report_current": (ex or {}).get("current"), "report_prior": (ex or {}).get("prior_year_same_period"),
        "segments": (ex or {}).get("segments"), "guidance": (ex or {}).get("guidance"),
        "metrics": {k: v for k, v in m.items() if v is not None},
        "latest_quarter": m.get("quarter"),
        "last_8_quarters": [{k: r.get(k) for k in ("label", "revenue", "revenue_yoy", "op_margin", "fcf", "capex")}
                            for r in result["quarters"][-8:]],
        "rating": rating, "piotroski": result["piotroski"], "altman": result["altman"],
        "peers": [{"name": p["name"], "ticker": p["ticker"],
                   "metrics": {k: p["metrics"].get(k) for k in ("revenue", "revenue_growth", "op_margin",
                                                                "fcf_margin", "pe", "net_cash")}} for p in peers],
        "stock_1y_change": _change(px.get(ticker)),
    }
    try:
        ins, model = ai.insights(summary)
        models_used.append(model)
    except ai.AIError as e:
        notes.append(f"AI insights unavailable, using simple rules: {e}")
        ins = rule_insights(name, m, peers)
    result["insights"] = ins
    result["models_used"] = sorted(set(models_used))

    path = config.ANALYSES / f"{result['id']}.json"
    path.write_text(json.dumps(result, default=str), encoding="utf-8")
    return result


MONEY_KEYS = ("revenue", "gross_profit", "operating_income", "net_income", "ocf", "capex", "fcf", "buybacks",
              "dividends", "rnd", "da", "cash", "short_investments", "total_assets", "total_liabilities",
              "current_assets", "current_liabilities", "equity", "lt_debt", "st_debt", "retained_earnings",
              "debt", "net_cash", "shareholder_return")


def _to_currency(p, ccy, notes):
    """Convert a peer's money figures to the main company's currency (ratios are unaffected)."""
    src = p.get("currency")
    if not ccy or not src or src == ccy or not p.get("metrics"):
        return
    rate = market.fx(src, ccy)
    if rate is None:
        notes.append(f"{p['ticker']}: figures stay in {src} (no FX rate).")
        return
    for k in MONEY_KEYS:
        if p["metrics"].get(k) is not None:
            p["metrics"][k] *= rate
    for r in p.get("series", []):
        if r.get("revenue") is not None:
            r["revenue"] *= rate
    p["fx"] = {"from": src, "to": ccy, "rate": rate}
    p["currency"] = ccy


def _change(p):
    if not p or len(p.get("daily", [])) < 2:
        return None
    d = p["daily"]
    return _pct(d[-1][1], d[0][1])


def list_saved():
    out = []
    for p in sorted(config.ANALYSES.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            out.append({"id": d["id"], "name": d["company"]["name"], "ticker": d["company"]["ticker"],
                        "period": (d.get("report") or {}).get("period_label") or (d["quarters"][-1]["label"] if d.get("quarters") else ""),
                        "grade": (d.get("rating") or {}).get("grade"), "created": d["created"]})
        except Exception:
            continue
    return out


def load_saved(aid: str):
    if not re.fullmatch(r"[0-9a-f]{10}", aid):
        return None
    p = config.ANALYSES / f"{aid}.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
