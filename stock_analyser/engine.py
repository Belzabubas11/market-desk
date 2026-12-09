"""Analysis engine: data download, share-count history, signal + selloff detection.

Free data sources:
  - Yahoo Finance (via yfinance): full daily OHLCV history back to IPO, splits.
  - SEC EDGAR XBRL "company facts" API: shares outstanding, ~2009 onwards.
  - SEC EDGAR filing archive: cover page of every 10-Q / 10-K back to 1990s,
    parsed for "N shares of common stock outstanding as of ...".
"""

import html
import json
import os
import re
import time
from datetime import date

import pandas as pd
import requests
import yfinance as yf

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CACHE_DIR = os.path.join(BASE_DIR, "cache")
RESULTS_DIR = os.path.join(BASE_DIR, "results")
SEC_HEADERS = {"User-Agent": "PersonalStockAnalyser research-script admin@localhost.example"}

os.makedirs(CACHE_DIR, exist_ok=True)


# ------------------------------------------------------------------ helpers

def _cache_path(name):
    return os.path.join(CACHE_DIR, name)


def _load_json(name, max_age_days=None):
    p = _cache_path(name)
    if not os.path.exists(p):
        return None
    if max_age_days is not None and time.time() - os.path.getmtime(p) > max_age_days * 86400:
        return None
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def _save_json(name, data):
    with open(_cache_path(name), "w", encoding="utf-8") as f:
        json.dump(data, f)


def _sec_get(url, **kw):
    time.sleep(0.12)  # SEC fair-access limit is 10 requests/second
    r = requests.get(url, headers=SEC_HEADERS, timeout=30, **kw)
    r.raise_for_status()
    return r


# ------------------------------------------------------------------ prices

def get_price_history(ticker):
    t = yf.Ticker(ticker)
    df = t.history(period="max", interval="1d", auto_adjust=False, actions=True)
    if df.empty:
        raise ValueError(f"No price data found for '{ticker}'. Check the ticker symbol.")
    df.index = df.index.tz_localize(None).normalize()
    df = df[["Open", "High", "Low", "Close", "Volume", "Stock Splits"]].dropna(subset=["Close"])
    df = df[df["Close"] > 0]
    return t, df


def split_factor_after(splits, d):
    """Product of split ratios strictly after date d: converts an as-reported share
    count onto today's split-adjusted basis (the basis Yahoo prices are quoted on)."""
    later = splits[(splits.index > d) & (splits > 0)]
    return float(later.prod()) if len(later) else 1.0


# ------------------------------------------------------------------ SEC EDGAR

def ticker_to_cik(ticker):
    m = _load_json("sec_tickers.json", max_age_days=7)
    if m is None:
        m = _sec_get("https://www.sec.gov/files/company_tickers.json").json()
        _save_json("sec_tickers.json", m)
    want = {ticker.upper(), ticker.upper().replace("-", ".")}
    for v in m.values():
        if v["ticker"].upper() in want:
            return int(v["cik_str"]), v.get("title")
    return None, None


_facts_mem = {}


def company_facts(cik):
    """Full XBRL company-facts document (all reported financial values), cached 1 day."""
    if cik in _facts_mem:
        return _facts_mem[cik]
    name = f"facts_{cik}.json"
    facts = _load_json(name, max_age_days=1)
    if facts is None:
        facts = _sec_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json").json()
        _save_json(name, facts)
    _facts_mem[cik] = facts
    return facts


def sec_xbrl_shares(cik):
    """Shares outstanding from XBRL company facts (as reported). {date: shares}"""
    name = f"xbrl_{cik}.json"
    cached = _load_json(name, max_age_days=1)
    if cached is not None:
        return cached
    facts = company_facts(cik)
    rows = []
    for ns, tag in (("dei", "EntityCommonStockSharesOutstanding"), ("us-gaap", "CommonStockSharesOutstanding")):
        node = facts.get("facts", {}).get(ns, {}).get(tag)
        if node:
            for vals in node["units"].values():
                rows += [(v["end"], v.get("accn"), v["val"]) for v in vals]
        if rows:
            break
    out = {}
    if rows:
        d = pd.DataFrame(rows, columns=["end", "accn", "val"]).drop_duplicates()
        # multi-class companies report one value per class in a filing -> sum classes
        d = d.groupby(["end", "accn"], as_index=False)["val"].sum().groupby("end")["val"].max()
        out = {k: float(v) for k, v in d.items() if v > 0}
    _save_json(name, out)
    return out


_NUM = re.compile(r"(?<![\$\d,.])(\d{1,3}(?:,\d{3}){2,})(?![\d,]*\s*(?:%|percent))")


def _parse_cover_shares(text):
    """Find the share count on a 10-Q/10-K cover page."""
    text = html.unescape(re.sub(r"<[^>]+>", " ", text))
    text = re.sub(r"\s+", " ", text)[:40000]
    for m in re.finditer(r"outstanding", text, re.I):
        window_start = max(0, m.start() - 350)
        seg = text[window_start:m.end() + 250]
        if not re.search(r"share", seg, re.I):
            continue
        cands = []
        for n in _NUM.finditer(seg):
            pre = seg[max(0, n.start() - 25):n.start()]
            if "$" in pre or re.search(r"authori[sz]ed", pre, re.I):
                continue
            val = int(n.group(1).replace(",", ""))
            if val >= 1_000_000:
                cands.append((abs(n.start() - (m.start() - window_start)), val))
        if cands:
            return min(cands)[1]
    return None


def sec_legacy_shares(cik, before_date):
    """Shares outstanding parsed from the cover pages of old 10-Q/10-K filings
    (pre-XBRL era). Returns {filing_date: shares}. Results cached per filing."""
    cache_name = f"legacy_{cik}.json"
    cache = _load_json(cache_name) or {}
    sub = _load_json(f"subs_{cik}.json", max_age_days=7)
    if sub is None:
        main = _sec_get(f"https://data.sec.gov/submissions/CIK{cik:010d}.json").json()
        blocks = [main["filings"]["recent"]]
        for f in main["filings"].get("files", []):
            blocks.append(_sec_get(f"https://data.sec.gov/submissions/{f['name']}").json())
        sub = []
        for b in blocks:
            for i, form in enumerate(b["form"]):
                if form in ("10-Q", "10-K", "10-K405", "10-QSB", "10-KSB"):
                    sub.append([b["filingDate"][i], b["accessionNumber"][i], b["primaryDocument"][i]])
        _save_json(f"subs_{cik}.json", sub)

    changed = False
    for fdate, accn, doc in sorted(sub):
        if fdate >= before_date or accn in cache:
            continue
        if doc:
            url = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accn.replace('-', '')}/{doc}"
        else:
            url = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accn}.txt"
        try:
            r = _sec_get(url, stream=True)
            raw = r.raw.read(200_000, decode_content=True).decode("latin-1", "ignore")
            r.close()
            cache[accn] = [fdate, _parse_cover_shares(raw)]
        except Exception:
            cache[accn] = [fdate, None]
        changed = True
    if changed:
        _save_json(cache_name, cache)
    return {d: float(v) for d, v in cache.values() if v}


# ------------------------------------------------------------------ shares / market cap

class MarketCapper:
    """market cap(t) = split-adjusted close(t) x split-adjusted shares outstanding(t)."""

    def __init__(self, ticker, t, df, progress=lambda *_: None):
        self.splits = df["Stock Splits"]
        self.name = None
        self.cik = None
        points = {}  # date -> (adjusted shares, source)

        cik, self.name = None, None
        try:
            cik, self.name = ticker_to_cik(ticker)
            self.cik = cik
        except Exception:
            pass

        if cik:
            progress("Reading share counts from SEC filings (XBRL) ...")
            try:
                for d, v in sec_xbrl_shares(cik).items():
                    points[pd.Timestamp(d)] = (v, "SEC XBRL filing")
            except Exception:
                pass
            first_xbrl = min(points).strftime("%Y-%m-%d") if points else date.today().isoformat()
            if df.index[0] < pd.Timestamp(first_xbrl):
                progress("Reading older 10-Q/10-K cover pages from the SEC archive (first run per ticker takes ~1 min) ...")
                try:
                    for d, v in sec_legacy_shares(cik, first_xbrl).items():
                        points.setdefault(pd.Timestamp(d), (v, "SEC 10-Q/10-K cover page"))
                except Exception:
                    pass

        if not points:
            try:
                s = t.get_shares_full(start="1990-01-01")
                if s is not None:
                    s.index = pd.to_datetime(s.index).tz_localize(None).normalize()
                    for d, v in s.items():
                        if v > 0:
                            points[d] = (float(v), "Yahoo share history")
            except Exception:
                pass

        adj = self._split_adjust(points)
        self.series = self._clean(pd.Series({d: a[0] for d, a in adj.items()}).sort_index()) if adj else pd.Series(dtype=float)
        self.source = {d: adj[d][1] for d in self.series.index}

        self.current = None
        try:
            self.current = t.fast_info.get("shares")
        except Exception:
            pass

    def _split_adjust(self, points):
        """Put as-reported share counts on today's split-adjusted basis. Filings made shortly
        before a split sometimes already report post-split shares, so for each point we also
        try ignoring splits in the next 90 days and keep whichever fits the previous point best."""
        import math
        splits = self.splits[self.splits > 0]
        adj, prev = {}, None
        for d in sorted(points):
            v, src = points[d]
            options = [split_factor_after(splits, d)]
            for sd in splits.index[(splits.index > d) & (splits.index <= d + pd.Timedelta(days=90))]:
                options.append(split_factor_after(splits, sd))
            vals = [v * f for f in options]
            best = vals[0] if prev is None else min(vals, key=lambda x: abs(math.log(x / prev)))
            adj[d] = (best, src)
            prev = best
        return adj

    @staticmethod
    def _clean(s):
        """Drop parse glitches: points >2.5x away from the rolling median of their neighbours."""
        if len(s) < 5:
            return s
        med = s.rolling(7, center=True, min_periods=3).median()
        ratio = s / med
        return s[(ratio < 2.5) & (ratio > 0.4)]

    def shares_on(self, d):
        s = self.series
        before = s[s.index <= d]
        if len(before) and (d - before.index[-1]).days <= 400:
            return float(before.iloc[-1]), self.source[before.index[-1]], False
        after = s[s.index > d]
        if len(after):
            return float(after.iloc[0]), self.source[after.index[0]], (after.index[0] - d).days > 120
        if self.current:
            return float(self.current), "Current shares", True
        return None, "Unavailable", True

    def mcap(self, d, adj_close):
        sh, src, est = self.shares_on(d)
        return (sh * adj_close if sh else None), src, est


# ------------------------------------------------------------------ earnings

REVENUE_TAGS = ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet",
                "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueGoodsNet"]


def quarterly_values(facts, tags):
    """{quarter_end: value} for 3-month periods. Fourth quarters (only reported inside the
    annual 10-K) are derived as full year minus the three earlier quarters."""
    q, fy = {}, {}
    gaap = facts.get("facts", {}).get("us-gaap", {})
    for tag in tags:
        node = gaap.get(tag)
        if not node:
            continue
        tq, tfy = {}, {}
        for unit_vals in node["units"].values():
            for v in sorted(unit_vals, key=lambda v: v.get("filed", "")):  # later (restated) filings win
                if "start" not in v:
                    continue
                dur = (pd.Timestamp(v["end"]) - pd.Timestamp(v["start"])).days
                if 80 <= dur <= 100:
                    tq[v["end"]] = v["val"]
                elif 350 <= dur <= 380:
                    tfy[v["end"]] = (v["start"], v["val"])
        for k, v in tq.items():
            q.setdefault(k, v)
        for k, v in tfy.items():
            fy.setdefault(k, v)
    for end, (start, val) in fy.items():
        if end in q:
            continue
        inside = [v for e, v in q.items() if start < e < end]
        if len(inside) == 3:
            q[end] = val - sum(inside)
    return {pd.Timestamp(k): float(v) for k, v in q.items()}


def yahoo_earnings(t, ticker):
    name = f"earnings_{ticker}.json"
    cached = _load_json(name, max_age_days=1)
    if cached is not None:
        return cached
    d = t.get_earnings_dates(limit=100)
    rows = []
    if d is not None and len(d):
        for ts, r in d.iterrows():
            ts = pd.Timestamp(ts)
            rows.append({
                "date": ts.strftime("%Y-%m-%d"),
                "hour": ts.hour + ts.minute / 60,
                "epsEst": None if pd.isna(r.get("EPS Estimate")) else float(r["EPS Estimate"]),
                "epsActual": None if pd.isna(r.get("Reported EPS")) else float(r["Reported EPS"]),
                "surprisePct": None if pd.isna(r.get("Surprise(%)")) else float(r["Surprise(%)"]),
            })
    # Yahoo sometimes lists one report twice; keep the most complete row per date
    best = {}
    for r in rows:
        score = sum(r[k] is not None for k in ("epsEst", "epsActual", "surprisePct"))
        if r["date"] not in best or score > best[r["date"]][0]:
            best[r["date"]] = (score, r)
    out = sorted((r for _, r in best.values()), key=lambda r: r["date"])
    _save_json(name, out)
    return out


def build_earnings(ticker, t, df, cik):
    try:
        rows = yahoo_earnings(t, ticker)
    except Exception:
        rows = []
    if not rows:
        return []
    revenue, netinc = {}, {}
    if cik:
        try:
            facts = company_facts(cik)
            revenue = quarterly_values(facts, REVENUE_TAGS)
            netinc = quarterly_values(facts, ["NetIncomeLoss", "ProfitLoss"])
        except Exception:
            pass
    q_ends = sorted(revenue)

    dates = df.index
    closes, vols = df["Close"].values, df["Volume"].values
    last = dates[-1]
    out = []
    for r in rows:
        ed = pd.Timestamp(r["date"])
        if ed < dates[0]:
            continue
        upcoming = ed > last or (r["epsActual"] is None and ed >= last - pd.Timedelta(days=3))
        h = r["hour"]
        timing = ("After close" if h >= 16 else "Before open" if 0 < h < 9.5
                  else "During market" if h else "Time unknown")
        e = {"date": r["date"], "timing": timing, "epsEst": r["epsEst"], "epsActual": r["epsActual"],
             "surprisePct": r["surprisePct"], "upcoming": bool(upcoming)}
        if not upcoming:
            a = int(dates.searchsorted(ed))  # first trading day on/after the report date
            if a >= len(dates):
                continue
            if timing == "After close":
                react = a + 1 if dates[a] == ed else a
            elif timing == "Time unknown" and a + 1 < len(dates):
                react = a if vols[a] >= vols[a + 1] else a + 1  # market reacts on the bigger-volume day
            else:
                react = a
            react = min(react, len(dates) - 1)
            e.update({
                "tradingDay": dates[a].strftime("%Y-%m-%d"), "idx": a,
                "reactionDate": dates[react].strftime("%Y-%m-%d"),
                "reactionPct": round(float(closes[react] / closes[react - 1] - 1) * 100, 2) if react > 0 else None,
                "reactionVolChg": (round(float(vols[react] / vols[react - 1] - 1) * 100, 1)
                                   if react > 0 and vols[react - 1] else None),
            })
            # one week = 5 trading sessions, counting the reaction day as session 1;
            # measured from the last close before the market could react to the report
            wk = react + 4
            if react > 0 and wk < len(dates):
                e["preClose"] = float(closes[react - 1])
                e["weekDate"] = dates[wk].strftime("%Y-%m-%d")
                e["weekPct"] = round(float(closes[wk] / closes[react - 1] - 1) * 100, 2)
        qe = [] if upcoming else [x for x in q_ends if x < ed and (ed - x).days <= 120]
        if qe:
            qend = qe[-1]
            e["quarterEnd"] = qend.strftime("%Y-%m-%d")
            e["revenue"] = revenue.get(qend)
            e["netIncome"] = netinc.get(qend)
            prev = [x for x in q_ends if 350 <= (qend - x).days <= 380]
            if prev and revenue.get(prev[-1]):
                e["revenueYoY"] = round((revenue[qend] / revenue[prev[-1]] - 1) * 100, 1)
                # growth a quarter earlier, to see if revenue growth is speeding up or slowing down
                pq = [x for x in q_ends if 80 <= (qend - x).days <= 100]
                if pq:
                    pprev = [x for x in q_ends if 350 <= (pq[-1] - x).days <= 380]
                    if pprev and revenue.get(pprev[-1]):
                        prev_yoy = (revenue[pq[-1]] / revenue[pprev[-1]] - 1) * 100
                        e["revenueAccel"] = round(e["revenueYoY"] - prev_yoy, 1)
            nprev = [x for x in netinc if 350 <= (qend - x).days <= 380]
            if nprev and qend in netinc and netinc[nprev[-1]] > 0:
                e["netIncomeYoY"] = round((netinc[qend] / netinc[nprev[-1]] - 1) * 100, 1)
            e["recordRevenue"] = _is_record(revenue, qend)
            e["recordProfit"] = _is_record(netinc, qend)
        out.append(e)

    # record EPS: highest reported EPS of any earlier report (needs at least 4 earlier reports)
    best, n = None, 0
    for e in out:
        v = e.get("epsActual")
        if v is None or e["upcoming"]:
            continue
        e["recordEps"] = n >= 4 and v > best
        best = v if best is None else max(best, v)
        n += 1
    return out


def _is_record(series, qend):
    """True if this quarter's value beats every earlier quarter (needs 4+ earlier quarters)."""
    if qend not in series:
        return False
    earlier = [v for d, v in series.items() if d < qend]
    return len(earlier) >= 4 and series[qend] > max(earlier)


# ------------------------------------------------------------------ analysis

def _avg(xs):
    return round(float(sum(xs) / len(xs)), 2) if xs else None


def find_signals(df, spike_pct, base):
    mult = 1 + spike_pct / 100.0
    vol = df["Volume"].astype(float)
    if base == "prev":
        ref = vol.shift(1)
    else:
        n = int(base.replace("avg", "") or 20)
        ref = vol.shift(1).rolling(n, min_periods=n).mean()
    green = df["Close"] > df["Open"]
    mask = (ref > 0) & (vol >= mult * ref) & green
    return mask, (vol / ref - 1) * 100, ref


EXIT_DEFAULTS = {"stopPct": 10.0, "streakDays": 2, "streakVol": 1.5, "bigVol": 200.0, "bigDrop": 10.0}


def _stop_reason(level_pct):
    if abs(level_pct) < 1e-9:
        return "Break-even stop"
    return "Profit stop" if level_pct > 0 else "Raised stop"


def simulate_trade(o, h, l, c, v, ref, avg20, start, x):
    """Exit mode 2: enter at the signal day's close, then exit at the first of
       - Stop loss: intraday low touches the stop. It starts stopPct% below entry. Exit at the stop
         price, or at the open if the stock gaps below the stop.
       - Moved stop (optional, x["moveStop"]): once the intraday high has reached +at% above entry,
         the stop is raised to +to% (e.g. at 10 -> to 0 = break-even). Several steps are allowed.
         A raise takes effect from the next session, because the order of the high and low inside
         one daily candle is unknown.
       - Big selloff candle: red candle with volume >= bigVol% above the comparison volume
         and a close at least bigDrop% below the previous close. Exit at that close.
       - Bearish streak: streakDays red candles in a row, each with volume >= streakVol x the
         20-day average volume. Exit at the close of the last one.
    exit_pos None = still open."""
    entry = c[start]
    stop_pct = -x["stopPct"]                      # stop level as % from entry
    steps = sorted(x.get("steps") or [], key=lambda st: st["at"]) if x.get("moveStop") else []
    big_mult = 1 + x["bigVol"] / 100.0
    max_high, max_pos, streak, moves = entry, start, 0, []

    def done(j, price, reason):
        return {"pos": j, "price": price, "reason": reason, "max_high": max_high, "max_pos": max_pos,
                "stop_pct": stop_pct, "moves": moves}

    for j in range(start + 1, len(c)):
        stop = entry * (1 + stop_pct / 100.0)
        if l[j] <= stop:
            reason = "Stop loss" if not moves else _stop_reason(stop_pct)
            return done(j, o[j] if o[j] < stop else stop, reason)
        if h[j] > max_high:
            max_high, max_pos = h[j], j
        red = c[j] < o[j]
        if red and ref[j] > 0 and v[j] >= big_mult * ref[j] and (c[j] / c[j - 1] - 1) * 100 <= -x["bigDrop"]:
            return done(j, c[j], "Big selloff candle")
        streak = streak + 1 if red and avg20[j] > 0 and v[j] >= x["streakVol"] * avg20[j] else 0
        if streak >= x["streakDays"]:
            return done(j, c[j], "Bearish streak")
        # raise the stop once the price has actually traded high enough (applies from tomorrow)
        gain = (max_high / entry - 1) * 100
        for st in steps:
            if gain >= st["at"] and st["to"] > stop_pct:
                stop_pct = st["to"]
                moves.append({"pos": j, "toPct": st["to"], "atPct": st["at"]})
    return {"pos": None, "price": c[-1], "reason": "Still open", "max_high": max_high, "max_pos": max_pos,
            "stop_pct": stop_pct, "moves": moves}


def run_to_selloff(closes, highs, start, drop_pct):
    """Follow the price after the signal day. The peak is the highest intraday high (top of the
    wick) reached after the signal day; the selloff is confirmed when a close is drop_pct below it.
    Starts from the signal day's close, so a day that never trades above it gives a 0% run-up."""
    peak_pos, peak = start, closes[start]
    for j in range(start + 1, len(closes)):
        if highs[j] > peak:
            peak, peak_pos = highs[j], j
        if closes[j] <= peak * (1 - drop_pct / 100.0):
            return peak_pos, peak, j
    return peak_pos, peak, None


def analyse(ticker, drop_pct=20.0, spike_pct=250.0, base="prev", exit_rules=None, progress=lambda *_: None):
    ticker = ticker.upper().strip()
    xr = {**EXIT_DEFAULTS, **{k: float(v) for k, v in (exit_rules or {}).items() if k in EXIT_DEFAULTS}}
    xr["streakDays"] = max(1, int(xr["streakDays"]))
    xr["moveStop"] = bool((exit_rules or {}).get("moveStop", False))
    # each step: once the gain reaches `at`%, move the stop to `to`% (must be below `at`)
    xr["steps"] = [{"at": float(st["at"]), "to": float(st["to"])} for st in (exit_rules or {}).get("steps", [])
                   if st.get("at") is not None and st.get("to") is not None and float(st["to"]) < float(st["at"])]
    progress(f"Downloading full daily history for {ticker} from Yahoo Finance ...")
    t, df = get_price_history(ticker)
    mc = MarketCapper(ticker, t, df, progress)
    progress("Loading quarterly earnings (Yahoo Finance + SEC filings) ...")
    earnings = build_earnings(ticker, t, df, mc.cik)
    e_by_idx = {e["idx"]: e for e in earnings if "idx" in e}
    progress("Scanning for volume spikes and selloffs ...")

    mask, volchg, ref = find_signals(df, spike_pct, base)
    closes = df["Close"].values
    highs = df["High"].values
    opens, lows = df["Open"].values, df["Low"].values
    vols = df["Volume"].values.astype(float)
    refv = ref.fillna(0).values
    avg20 = df["Volume"].astype(float).shift(1).rolling(20, min_periods=20).mean().fillna(0).values
    dates = df.index
    signals = []
    for i in [k for k, m in enumerate(mask.values) if m]:
        pk, peak, conf = run_to_selloff(closes, highs, i, drop_pct)
        cap_s, src_s, est_s = mc.mcap(dates[i], closes[i])
        cap_p, src_p, est_p = mc.mcap(dates[pk], peak)
        tr = simulate_trade(opens, highs, lows, closes, vols, refv, avg20, i, xr)
        xpos, xprice, reason, mh, mh_pos = tr["pos"], tr["price"], tr["reason"], tr["max_high"], tr["max_pos"]
        end = xpos if xpos is not None else len(dates) - 1
        cap_x, _, _ = mc.mcap(dates[end], xprice)
        trade = {
            "entry": float(closes[i]),
            "stopPrice": float(closes[i] * (1 - xr["stopPct"] / 100)),
            "finalStopPct": tr["stop_pct"],
            "finalStopPrice": float(closes[i] * (1 + tr["stop_pct"] / 100)),
            "stopMoves": [{"date": dates[m["pos"]].strftime("%Y-%m-%d"), "toPct": m["toPct"], "atPct": m["atPct"]}
                          for m in tr["moves"]],
            "exitDate": dates[xpos].strftime("%Y-%m-%d") if xpos is not None else None,
            "exitPrice": float(xprice),
            "exitReason": reason,
            "returnPct": round((xprice / closes[i] - 1) * 100, 2),
            "maxGainPct": round((mh / closes[i] - 1) * 100, 2),
            "maxGainDate": dates[mh_pos].strftime("%Y-%m-%d"),
            "tradingDays": int(end - i),
            "calendarDays": int((dates[end] - dates[i]).days),
            "mcapExit": cap_x,
        }
        signals.append({
            "date": dates[i].strftime("%Y-%m-%d"),
            "volume": int(df["Volume"].iloc[i]),
            "volChangePct": round(float(volchg.iloc[i]), 1),
            "close": float(closes[i]),
            "mcapSignal": cap_s,
            "peakDate": dates[pk].strftime("%Y-%m-%d"),
            "peakPrice": float(peak),
            "gainPct": round((peak / closes[i] - 1) * 100, 2),
            "tradingDays": int(pk - i),
            "calendarDays": int((dates[pk] - dates[i]).days),
            "mcapPeak": cap_p,
            "confirmDate": dates[conf].strftime("%Y-%m-%d") if conf is not None else None,
            "sharesSource": src_s if src_s == src_p else f"{src_s} / {src_p}",
            "mcapEstimated": bool(est_s or est_p),
            "earnings": None,
            "trade": trade,
        })
        # signal within 1 trading day of an earnings report?
        for off, rel in ((0, "On earnings day"), (-1, "1 day after earnings"), (1, "1 day before earnings")):
            e = e_by_idx.get(i + off)
            if e:
                signals[-1]["earnings"] = {"date": e["date"], "relation": rel, "timing": e["timing"],
                                           "surprisePct": e["surprisePct"], "epsActual": e["epsActual"],
                                           "epsEst": e["epsEst"]}
                e.setdefault("signals", []).append(signals[-1]["date"])
                break

    gains = [s["gainPct"] for s in signals]
    summary = {
        "count": len(signals),
        "avgGain": round(sum(gains) / len(gains), 2) if gains else None,
        "medianGain": round(float(pd.Series(gains).median()), 2) if gains else None,
        "bestGain": max(gains) if gains else None,
        "hitRate": round(100 * sum(g > 0 for g in gains) / len(gains)) if gains else None,
        "earningsSignals": sum(1 for s in signals if s["earnings"]),
        "avgGainEarnings": _avg([s["gainPct"] for s in signals if s["earnings"]]),
        "avgGainOther": _avg([s["gainPct"] for s in signals if not s["earnings"]]),
    }

    last = df.iloc[-1]
    cur_cap, _, _ = mc.mcap(dates[-1], float(last["Close"]))
    info_name = mc.name
    try:
        info_name = t.info.get("longName") or info_name
    except Exception:
        pass

    candles = [
        {"time": d.strftime("%Y-%m-%d"), "open": round(float(o), 4), "high": round(float(h), 4),
         "low": round(float(l), 4), "close": round(float(c), 4), "volume": int(v)}
        for d, o, h, l, c, v in zip(dates, df["Open"], df["High"], df["Low"], df["Close"], df["Volume"])
    ]

    os.makedirs(RESULTS_DIR, exist_ok=True)
    flat = [{**{k: v for k, v in s.items() if k not in ("earnings", "trade")},
             **{"trade_" + k: v for k, v in s["trade"].items()},
             "earningsDate": s["earnings"]["date"] if s["earnings"] else None,
             "earningsRelation": s["earnings"]["relation"] if s["earnings"] else None,
             "earningsSurprisePct": s["earnings"]["surprisePct"] if s["earnings"] else None} for s in signals]
    pd.DataFrame(flat).to_csv(os.path.join(RESULTS_DIR, f"{ticker}_analysis.csv"), index=False)

    return {
        "ticker": ticker,
        "name": info_name or ticker,
        "lastPrice": float(last["Close"]),
        "prevClose": float(df["Close"].iloc[-2]) if len(df) > 1 else None,
        "marketCap": cur_cap,
        "firstDate": candles[0]["time"],
        "lastDate": candles[-1]["time"],
        "candleCount": len(candles),
        "settings": {"dropPct": drop_pct, "spikePct": spike_pct, "base": base, "exit": xr},
        "summary": summary,
        "signals": signals,
        "candles": candles,
        "earnings": [{k: v for k, v in e.items() if k != "idx"} for e in earnings],
    }
