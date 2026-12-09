"""Market Desk data: stock card (profile, price, Desk Score, income flow, insiders, news),
watchlist, market snapshot and metals. All free: Yahoo Finance via yfinance."""
import json
import math
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import yfinance as yf

from . import config, score

WATCH_FILE = config.DATA / "watchlist.json"
CARD_TTL = 6 * 3600


# ---------------- small helpers ----------------
def _f(v):
    try:
        v = float(v)
        return None if math.isnan(v) or math.isinf(v) else v
    except (TypeError, ValueError):
        return None


def _cached(name, ttl, fn):
    p = config.CACHE / name
    stale = None
    if p.exists():
        try:
            stale = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            stale = None
        if stale is not None and time.time() - p.stat().st_mtime < ttl:
            return stale
    try:
        data = fn()
    except Exception:
        if stale is not None:  # source down or rate-limited: serve the last good copy
            return stale
        raise
    if not data and stale:
        return stale
    try:
        p.write_text(json.dumps(data, default=str), encoding="utf-8")
    except Exception:
        pass
    return data


def _safe_name(t):
    return re.sub(r"[^A-Za-z0-9._-]", "_", t.upper())


def _row(df, *names):
    """Values of the first matching row, newest first (yfinance statement frames)."""
    if df is None or getattr(df, "empty", True):
        return []
    for n in names:
        if n in df.index:
            return [_f(x) for x in df.loc[n].tolist()]
    return []


def _ttm(q, a, *names):
    vals = _row(q, *names)[:4]
    if len(vals) == 4 and all(v is not None for v in vals):
        return sum(vals)
    av = _row(a, *names)
    return av[0] if av else None


def _first(*vals):
    return next((v for v in vals if v is not None), None)


# ---------------- ratios for the score ----------------
def ratios(t, info) -> tuple[dict, dict]:
    """Returns (score inputs, extra facts) from Yahoo statements + info."""
    inc_q, inc_a = t.quarterly_income_stmt, t.income_stmt
    cf_q, cf_a = t.quarterly_cashflow, t.cashflow
    bs_q = t.quarterly_balance_sheet
    rev_ttm = _ttm(inc_q, inc_a, "Total Revenue", "Operating Revenue")
    ebit_ttm = _ttm(inc_q, inc_a, "EBIT", "Operating Income")
    ni_ttm = _ttm(inc_q, inc_a, "Net Income Common Stockholders", "Net Income")
    ocf_ttm = _ttm(cf_q, cf_a, "Operating Cash Flow")
    fcf_ttm = _ttm(cf_q, cf_a, "Free Cash Flow")
    int_ttm = _ttm(inc_q, inc_a, "Interest Expense", "Interest Expense Non Operating")
    assets = _first(*(_row(bs_q, "Total Assets")[:1] or [None]))
    cur_liab = _first(*(_row(bs_q, "Current Liabilities")[:1] or [None]))
    roce = ebit_ttm / (assets - cur_liab) if ebit_ttm is not None and assets and cur_liab is not None and assets > cur_liab else None

    # earnings consistency: share of recent quarters with a profit, and with profit up on the year
    ni_q = [v for v in _row(inc_q, "Net Income Common Stockholders", "Net Income")[:8] if v is not None]
    consistency = None
    if len(ni_q) >= 4:
        pos = sum(1 for v in ni_q if v > 0) / len(ni_q)
        yoy = [ni_q[i] > ni_q[i + 4] for i in range(len(ni_q) - 4)]
        consistency = pos * 0.5 + (sum(yoy) / len(yoy)) * 0.5 if yoy else pos

    div_yield = _first(_f(info.get("trailingAnnualDividendYield")),
                       (_f(info.get("dividendYield")) or 0) / 100 if info.get("dividendYield") else None)
    div_growth = None
    try:
        d = t.dividends
        if d is not None and len(d):
            now = d.index[-1]
            last = d[d.index > now - timedelta(days=365)].sum()
            prev = d[(d.index <= now - timedelta(days=365)) & (d.index > now - timedelta(days=730))].sum()
            div_growth = (last / prev - 1) if prev else None
            if d.index[-1] < datetime.now(d.index.tz) - timedelta(days=400):
                div_yield = 0  # stopped paying
    except Exception:
        pass

    de = _f(info.get("debtToEquity"))
    r = {
        "gross_margin": _f(info.get("grossMargins")),
        "op_margin": _f(info.get("operatingMargins")),
        "roce": roce,
        "sales_growth": _f(info.get("revenueGrowth")),
        "eps_growth": _first(_f(info.get("earningsGrowth")), _f(info.get("earningsQuarterlyGrowth"))),
        "consistency": consistency,
        "cash_conversion": (ocf_ttm / ni_ttm) if ocf_ttm is not None and ni_ttm and ni_ttm > 0 else (0.0 if ni_ttm is not None and ni_ttm <= 0 and ocf_ttm is not None and ocf_ttm < 0 else None),
        "fcf_margin": (fcf_ttm / rev_ttm) if fcf_ttm is not None and rev_ttm else None,
        "debt_to_equity": de / 100 if de is not None else None,
        "interest_cover": (ebit_ttm / abs(int_ttm)) if ebit_ttm is not None and int_ttm else None,
        "pe": _f(info.get("trailingPE")) if info.get("trailingPE") is not None else (-1.0 if ni_ttm is not None and ni_ttm <= 0 else None),
        "forward_pe": _f(info.get("forwardPE")),
        "insider_pct": _f(info.get("heldPercentInsiders")),
        "institution_pct": _f(info.get("heldPercentInstitutions")),
        "div_yield": div_yield,
        "div_growth": div_growth,
        "bank": "Banks" in str(info.get("industry") or "") or "Capital Markets" in str(info.get("industry") or ""),
        "roe": _f(info.get("returnOnEquity")),
    }
    extra = {"revenue_ttm": rev_ttm, "net_income_ttm": ni_ttm, "ocf_ttm": ocf_ttm, "fcf_ttm": fcf_ttm, "ebit_ttm": ebit_ttm}
    return r, extra


def income_flow(t) -> dict | None:
    """Latest quarter: where every dollar of revenue went (for the flow chart)."""
    q = t.quarterly_income_stmt
    if q is None or q.empty:
        return None
    col = q.columns[0]
    g = lambda *n: next((_f(q.loc[x, col]) for x in n if x in q.index and _f(q.loc[x, col]) is not None), None)
    prev = q.columns[4] if len(q.columns) > 4 else None
    gp_ = lambda *n: next((_f(q.loc[x, prev]) for x in n if prev is not None and x in q.index and _f(q.loc[x, prev]) is not None), None)
    rev = g("Total Revenue", "Operating Revenue")
    if not rev:
        return None
    cor = g("Cost Of Revenue", "Reconciled Cost Of Revenue")
    gp = g("Gross Profit") or (rev - cor if cor is not None else None)
    rnd, sga = g("Research And Development"), g("Selling General And Administration")
    opx = g("Operating Expense")
    opi = g("Operating Income", "Total Operating Income As Reported")
    pre, tax = g("Pretax Income"), g("Tax Provision")
    ni = g("Net Income Common Stockholders", "Net Income")
    other_opx = (opx - (rnd or 0) - (sga or 0)) if opx is not None else None
    rev_p, ni_p = gp_("Total Revenue", "Operating Revenue"), gp_("Net Income Common Stockholders", "Net Income")
    m = lambda v: None if v is None else round(v / 1e6, 1)
    return {
        "period_end": str(col.date()), "revenue": m(rev), "cost_of_revenue": m(cor), "gross_profit": m(gp),
        "rnd": m(rnd), "sga": m(sga), "other_opex": m(other_opx) if other_opx and other_opx > rev * 0.002 else None,
        "operating_income": m(opi), "non_operating": m(pre - opi) if pre is not None and opi is not None else None,
        "pretax": m(pre), "tax": m(tax), "net_income": m(ni),
        "revenue_yoy": (rev / rev_p - 1) if rev_p else None,
        "net_income_yoy": (ni / ni_p - 1) if ni_p and ni_p > 0 and ni is not None else None,
    }


def insiders(t) -> dict:
    """Open-market buys and sells by officers/directors (SEC Form 4, via Yahoo)."""
    out = []
    try:
        df = t.insider_transactions
        for _, r in (df if df is not None else []).iterrows():
            text = str(r.get("Text") or "")
            act = "Buy" if text.startswith("Purchase") else "Sell" if text.startswith("Sale") else None
            if not act:
                continue
            d = r.get("Start Date")
            shares, value = _f(r.get("Shares")), _f(r.get("Value"))
            out.append({"date": str(d.date()) if hasattr(d, "date") else str(d)[:10], "insider": str(r.get("Insider") or "").title(),
                        "position": str(r.get("Position") or ""), "action": act, "shares": shares, "value": value,
                        "price": (value / shares) if value and shares else None})
    except Exception:
        pass
    cut12 = str((datetime.now() - timedelta(days=365)).date())
    cut90 = str((datetime.now() - timedelta(days=90)).date())
    last12 = [x for x in out if x["date"] >= cut12]
    s = lambda xs, a: sum(x["value"] or 0 for x in xs if x["action"] == a)
    buyers90 = {x["insider"] for x in out if x["action"] == "Buy" and x["date"] >= cut90}
    return {"trades": last12[:60], "bought_12m": s(last12, "Buy"), "sold_12m": s(last12, "Sell"),
            "buys_12m": sum(1 for x in last12 if x["action"] == "Buy"), "sells_12m": sum(1 for x in last12 if x["action"] == "Sell"),
            "bought_90d": sum(x["value"] or 0 for x in out if x["action"] == "Buy" and x["date"] >= cut90), "buyers_90d": len(buyers90)}


def news(t, limit=8) -> list[dict]:
    out = []
    try:
        for n in (t.news or [])[:limit]:
            c = n.get("content", n)
            url = (c.get("canonicalUrl") or {}).get("url") or (c.get("clickThroughUrl") or {}).get("url") or c.get("link")
            out.append({"title": c.get("title"), "summary": c.get("summary") or "", "date": c.get("pubDate") or c.get("providerPublishTime"),
                        "source": (c.get("provider") or {}).get("displayName", ""), "url": url})
    except Exception:
        pass
    return [x for x in out if x["title"]]


def _logo(info):
    site = info.get("website") or ""
    dom = re.sub(r"^https?://(www\.)?", "", site).split("/")[0]
    return f"https://www.google.com/s2/favicons?domain={dom}&sz=128" if dom else None


def _price_history(t, period="1y"):
    try:
        h = t.history(period=period, auto_adjust=False)
        return [{"d": str(i.date()), "c": round(float(c), 4)} for i, c in zip(h.index, h["Close"]) if _f(c) is not None]
    except Exception:
        return []


def build_card(ticker: str) -> dict:
    t = yf.Ticker(ticker)
    info = t.info or {}
    if not (info.get("longName") or info.get("shortName")):
        raise ValueError(f"No data for {ticker}")
    r, extra = ratios(t, info)
    s = score.compute(r)
    s["summary"] = score.one_liner(s)
    price = _f(info.get("currentPrice")) or _f(info.get("regularMarketPrice"))
    prev = _f(info.get("regularMarketPreviousClose")) or _f(info.get("previousClose"))
    return {
        "ticker": ticker.upper(), "name": info.get("longName") or info.get("shortName"),
        "sector": info.get("sector"), "industry": info.get("industry"), "exchange": info.get("fullExchangeName") or info.get("exchange"),
        "country": info.get("country"), "currency": info.get("currency") or "USD", "financial_currency": info.get("financialCurrency"),
        "website": info.get("website"), "logo": _logo(info), "summary": info.get("longBusinessSummary"),
        "employees": info.get("fullTimeEmployees"),
        "price": price, "change": (price - prev) if price and prev else None, "change_pct": (price / prev - 1) if price and prev else None,
        "market_cap": _f(info.get("marketCap")), "high52": _f(info.get("fiftyTwoWeekHigh")), "low52": _f(info.get("fiftyTwoWeekLow")),
        "short_pct_float": _f(info.get("shortPercentOfFloat")), "beta": _f(info.get("beta")),
        "earnings_date": _earn_date(info),
        "score": s, "facts": extra, "flow": income_flow(t), "insiders": insiders(t), "news": news(t),
        "prices": _price_history(t), "as_of": datetime.now().strftime("%Y-%m-%d %H:%M"),
    }


def _earn_date(info):
    ts = info.get("earningsTimestampStart") or info.get("earningsTimestamp")
    try:
        return datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%Y-%m-%d") if ts else None
    except Exception:
        return None


def card(ticker: str, fresh=False) -> dict:
    name = f"card_{_safe_name(ticker)}.json"
    if fresh:
        (config.CACHE / name).unlink(missing_ok=True)
    return _cached(name, CARD_TTL, lambda: build_card(ticker))


# ---------------- watchlist ("What I own") ----------------
def watchlist() -> list[str]:
    try:
        return json.loads(WATCH_FILE.read_text(encoding="utf-8"))
    except Exception:
        return []


def set_watchlist(tickers: list[str]) -> list[str]:
    clean = []
    for x in tickers:
        x = re.sub(r"[^A-Za-z0-9.\-=^]", "", str(x).upper())[:15]
        if x and x not in clean:
            clean.append(x)
    WATCH_FILE.write_text(json.dumps(clean[:40]), encoding="utf-8")
    return clean


# ---------------- quotes, market snapshot, metals ----------------
def quotes(tickers: list[str]) -> dict:
    """Last close, 1-day and 5-day change for many tickers in one download (cached 10 minutes)."""
    if not tickers:
        return {}
    import hashlib
    key = hashlib.md5(",".join(sorted(tickers)).encode()).hexdigest()[:12]
    res = _cached(f"quotes_{key}.json", 600, lambda: _quotes(tickers))
    if not res:  # don't keep an empty (rate-limited) answer
        (config.CACHE / f"quotes_{key}.json").unlink(missing_ok=True)
    return res


def _quotes(tickers: list[str]) -> dict:
    out = {}
    try:
        df = yf.download(tickers, period="1mo", interval="1d", auto_adjust=False, progress=False, group_by="ticker", threads=True)
        for tk in tickers:
            try:
                c = (df[tk]["Close"] if len(tickers) > 1 else df["Close"]).dropna()
                if hasattr(c, "columns"):
                    c = c.iloc[:, 0]
                if len(c) < 2:
                    continue
                out[tk] = {"price": float(c.iloc[-1]), "chg1d": float(c.iloc[-1] / c.iloc[-2] - 1),
                           "chg5d": float(c.iloc[-1] / c.iloc[-6] - 1) if len(c) > 5 else None,
                           "chg1m": float(c.iloc[-1] / c.iloc[0] - 1), "date": str(c.index[-1].date()),
                           "spark": [round(float(v), 4) for v in c.tolist()]}
            except Exception:
                continue
    except Exception:
        pass
    return out


MARKET = [("^GSPC", "S&P 500"), ("^IXIC", "Nasdaq"), ("^DJI", "Dow"), ("^VIX", "Volatility (VIX)"),
          ("^TNX", "10-yr yield"), ("DX-Y.NYB", "Dollar index"), ("GC=F", "Gold"), ("CL=F", "Oil (WTI)"), ("BTC-USD", "Bitcoin")]


def market() -> list[dict]:
    def go():
        q = quotes([t for t, _ in MARKET])
        return [{"ticker": t, "name": n, **q[t]} for t, n in MARKET if t in q]
    return _cached("market.json", 900, go)


METALS = [("GC=F", "Gold", "oz"), ("SI=F", "Silver", "oz"), ("PL=F", "Platinum", "oz"), ("PA=F", "Palladium", "oz"),
          ("HG=F", "Copper", "lb")]
MINERS = [("GDX", "Gold miners ETF"), ("SIL", "Silver miners ETF"), ("COPX", "Copper miners ETF"), ("URA", "Uranium ETF"),
          ("NEM", "Newmont"), ("AEM", "Agnico Eagle"), ("WPM", "Wheaton Precious"), ("FCX", "Freeport-McMoRan")]


def metals() -> dict:
    def go():
        rows = []
        for tk, name, unit in METALS:
            t = yf.Ticker(tk)
            h = t.history(period="5y", interval="1d", auto_adjust=False)
            c = h["Close"].dropna()
            if len(c) < 30:
                continue
            last = float(c.iloc[-1])
            at = lambda days: float(c[c.index <= c.index[-1] - timedelta(days=days)].iloc[-1]) if (c.index <= c.index[-1] - timedelta(days=days)).any() else None
            ch = lambda days: (last / at(days) - 1) if at(days) else None
            rows.append({"ticker": tk, "name": name, "unit": unit, "price": last, "chg1d": float(c.iloc[-1] / c.iloc[-2] - 1),
                         "chg1m": ch(30), "chg1y": ch(365), "chg5y": ch(365 * 5 - 7), "high5y": float(c.max()),
                         "from_high": last / float(c.max()) - 1,
                         "series": [{"d": str(i.date()), "c": round(float(v), 3)} for i, v in c.iloc[::3].items()]})
        g = next((r for r in rows if r["name"] == "Gold"), None)
        s = next((r for r in rows if r["name"] == "Silver"), None)
        q = quotes([t for t, _ in MINERS])
        return {"metals": rows, "gold_silver_ratio": g["price"] / s["price"] if g and s else None,
                "miners": [{"ticker": t, "name": n, **q[t]} for t, n in MINERS if t in q], "as_of": datetime.now().strftime("%Y-%m-%d %H:%M")}
    return _cached("metals.json", 1800, go)


def names_brief(tickers: list[str]) -> list[dict]:
    """Per owned name: move, headlines, next earnings, insider activity (for the morning paper)."""
    q = quotes(tickers)

    def one(tk):
        t = yf.Ticker(tk)
        try:
            c = card(tk)
        except Exception:
            c = {}
        return {"ticker": tk, "name": c.get("name") or tk, **q.get(tk, {}), "news": news(t, 5),
                "earnings_date": c.get("earnings_date"), "score": (c.get("score") or {}).get("score"),
                "band": (c.get("score") or {}).get("band"), "insiders_90d": (c.get("insiders") or {}).get("bought_90d"),
                "flow": c.get("flow")}
    with ThreadPoolExecutor(6) as ex:
        return list(ex.map(one, tickers))
