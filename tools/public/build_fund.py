"""Daily: every NYSE / Nasdaq / Cboe company with its last two fiscal years of SEC numbers.

Source: SEC EDGAR "frames" API - one call returns one line item for every filer, so ~80 calls
cover ~6,000 companies. Output: <out>/fund.json  {ticker: {...}}.  Sector comes from the SIC code
(one SEC call per company, cached for 30 days in <cache>/sic.json).

Needs env SEC_USER_AGENT = "Your Name your@email" (SEC rule: a real contact in every request).
"""
import json
import os
import re
import sys
import time
from datetime import date
from pathlib import Path

import httpx

UA = os.environ.get("SEC_USER_AGENT", "").strip()
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "public/data")
CACHE = Path(sys.argv[2] if len(sys.argv) > 2 else "public/cache")
OUT.mkdir(parents=True, exist_ok=True)
CACHE.mkdir(parents=True, exist_ok=True)
H = {"User-Agent": UA, "Accept-Encoding": "gzip, deflate"}
cli = httpx.Client(headers=H, timeout=60)
_last = [0.0]
import threading  # noqa: E402
_rl = threading.Lock()


def get(url):
    for i in range(4):
        with _rl:  # stay under SEC's 10 requests / second, across threads
            wait = 0.13 - (time.time() - _last[0])
            if wait > 0:
                time.sleep(wait)
            _last[0] = time.time()
        try:
            r = cli.get(url)
            if r.status_code == 404:
                return None
            if r.status_code == 200:
                return r.json()
        except Exception:
            pass
        time.sleep(2 * (i + 1))
    return None


# ---------- universe ----------
def universe():
    j = get("https://www.sec.gov/files/company_tickers_exchange.json")
    rows, seen = {}, set()
    for cik, name, tk, ex in j["data"]:
        if ex not in ("Nasdaq", "NYSE", "CBOE") or not tk:
            continue
        tk = tk.upper()
        if not re.fullmatch(r"[A-Z]{1,5}(-[A-Z]{1,2})?", tk):
            continue
        if len(tk) == 5 and tk[-1] in "WUR":  # Nasdaq warrants / units / rights
            continue
        if re.search(r"-(W|WS|WT|U|R|RI|P[A-Z]?)$", tk):  # NYSE warrants / units / rights / preferreds
            continue
        if cik in seen:  # one line per company (the list is sorted, first ticker is the main one)
            continue
        seen.add(cik)
        rows[tk] = {"ticker": tk, "cik": cik, "name": name, "exchange": ex}
    return rows


# ---------- SEC frames ----------
def periods():
    y = date.today().year
    q = (date.today().month - 1) // 3  # quarters fully past this year
    # cover-page share counts are dated weeks after a quarter ends, so the current quarter matters too
    inst = [f"CY{y}Q{q + 1}I", f"CY{y}Q{q}I" if q else None, f"CY{y - 1 if q <= 1 else y}Q{4 if q <= 1 else q - 1}I", f"CY{y - 1}Q4I", f"CY{y - 1}Q3I"]
    inst = [p for p in inst if p]
    # an annual frame for year Y fills up ~4 months after Y ends
    last_fy = y - 1 if date.today().month >= 5 else y - 2
    return [last_fy, last_fy - 1, last_fy - 2], list(dict.fromkeys(inst))


DUR = {  # field: candidate concepts, first that a company reports wins
    "revenue": ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet",
                "RevenueFromContractWithCustomerIncludingAssessedTax", "RevenuesNetOfInterestExpense"],
    "cost_of_revenue": ["CostOfRevenue", "CostOfGoodsAndServicesSold"],
    "gross_profit": ["GrossProfit"],
    "op_income": ["OperatingIncomeLoss"],
    "net_income": ["NetIncomeLoss"],
    "profit_loss": ["ProfitLoss"],  # second opinion: a later filing can carry a sign slip, checked against EPS
    "eps": ["EarningsPerShareDiluted", "EarningsPerShareBasic"],
    "ocf": ["NetCashProvidedByUsedInOperatingActivities"],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment"],
    "interest": ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt"],
    "dividends": ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends"],
    "buybacks": ["PaymentsForRepurchaseOfCommonStock"],
    "rnd": ["ResearchAndDevelopmentExpense"],
    "bank_ii": ["InterestAndDividendIncomeOperating"],
}
INST = {
    "assets": ["Assets"], "liabilities": ["Liabilities"],
    "equity": ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
    "cur_assets": ["AssetsCurrent"], "cur_liab": ["LiabilitiesCurrent"],
    "cash": ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
    "lt_debt": ["LongTermDebtNoncurrent", "LongTermDebt"], "st_debt": ["LongTermDebtCurrent", "DebtCurrent", "ShortTermBorrowings"],
}


def frame(concept, period, unit="USD", tax="us-gaap"):
    d = get(f"https://data.sec.gov/api/xbrl/frames/{tax}/{concept}/{unit}/{period}.json")
    return {r["cik"]: r for r in (d or {}).get("data", [])}


def fundamentals(ciks):
    years, insts = periods()
    by = {c: {"years": {}, "bal": {}} for c in ciks}
    for y in years:
        for field, concepts in DUR.items():
            unit = "USD-per-shares" if field == "eps" else "USD"
            got = set()
            for con in concepts:
                for cik, r in frame(con, f"CY{y}", unit).items():
                    if cik not in by:
                        continue
                    yr = by[cik]["years"].setdefault(y, {})
                    if field == "revenue":  # several revenue tags: the total is the largest one
                        if r["val"] is not None and r["val"] > (yr.get("revenue") or float("-inf")):
                            yr["revenue"] = r["val"]
                    elif cik not in got:
                        got.add(cik)
                        yr[field] = r["val"]
                    yr.setdefault("end", r.get("end"))
    for p in insts:  # newest balance sheet first; keep the first one found per company
        for field, concepts in INST.items():
            got = set()
            for con in concepts:
                for cik, r in frame(con, p).items():
                    if cik in by and cik not in got and field not in by[cik]["bal"]:
                        got.add(cik)
                        by[cik]["bal"][field] = r["val"]
                        by[cik]["bal"].setdefault("end", r.get("end"))
                        if (r.get("loc") or "-") != "-":
                            by[cik]["bal"].setdefault("loc", r.get("loc"))  # e.g. US-CA, or K3 (Hong Kong) for a foreign filer
        for tax, con in (("dei", "EntityCommonStockSharesOutstanding"), ("us-gaap", "CommonStockSharesOutstanding")):
            for cik, r in frame(con, p, "shares", tax).items():
                if cik in by and r["val"]:
                    by[cik]["bal"].setdefault("shares", r["val"])
    for cik, r in frame("WeightedAverageNumberOfDilutedSharesOutstanding", f"CY{years[0]}", "shares").items():
        if cik in by and r["val"]:  # last resort: average diluted shares of the last fiscal year
            by[cik]["bal"].setdefault("shares", r["val"])
    return by, years


# ---------- sector from SIC ----------
SECTORS = [  # (from, to, sector)
    (100, 999, "Basic Materials"), (1000, 1499, "Basic Materials"), (1300, 1399, "Energy"), (1500, 1799, "Industrials"),
    (2000, 2199, "Consumer Defensive"), (2200, 2399, "Consumer Cyclical"), (2400, 2799, "Basic Materials"),
    (2800, 2829, "Basic Materials"), (2830, 2836, "Healthcare"), (2840, 2844, "Consumer Defensive"), (2850, 2899, "Basic Materials"),
    (2900, 2999, "Energy"), (3000, 3299, "Basic Materials"), (3300, 3399, "Basic Materials"), (3400, 3569, "Industrials"),
    (3570, 3579, "Technology"), (3580, 3659, "Industrials"), (3660, 3699, "Technology"), (3700, 3719, "Consumer Cyclical"),
    (3720, 3799, "Industrials"), (3800, 3829, "Technology"), (3830, 3859, "Healthcare"), (3860, 3999, "Consumer Cyclical"),
    (4000, 4799, "Industrials"), (4800, 4899, "Communication Services"), (4900, 4999, "Utilities"), (5000, 5199, "Industrials"),
    (5200, 5999, "Consumer Cyclical"), (5400, 5499, "Consumer Defensive"), (6000, 6499, "Financial Services"),
    (6500, 6799, "Real Estate"), (6770, 6770, "Shell / SPAC"), (7000, 7369, "Consumer Cyclical"), (7370, 7379, "Technology"),
    (7380, 7999, "Industrials"), (8000, 8099, "Healthcare"), (8100, 8999, "Industrials"), (9995, 9995, "Shell / SPAC"),
]


def sector_of(sic):
    try:
        s = int(sic)
    except Exception:
        return None
    hit = None
    for a, b, name in SECTORS:  # later, narrower ranges win
        if a <= s <= b:
            hit = name
    return hit


def sic_info(rows):
    p = CACHE / "sic.json"
    cache = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
    todo = [r for r in rows.values() if str(r["cik"]) not in cache or time.time() - cache[str(r["cik"])].get("t", 0) > 30 * 86400]
    print(f"SIC lookups needed: {len(todo)}", flush=True)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(6) as ex:
        results = ex.map(lambda r: (r, get(f"https://data.sec.gov/submissions/CIK{r['cik']:010d}.json")), todo)
        for i, (r, d) in enumerate(results, 1):
            _sic_one(cache, r, d)
            if i % 200 == 0:
                p.write_text(json.dumps(cache), encoding="utf-8")
                print(f"  {i}/{len(todo)}", flush=True)
    p.write_text(json.dumps(cache), encoding="utf-8")
    return cache


def _sic_one(cache, r, d):
    if True:
        if d:
            cache[str(r["cik"])] = {"sic": d.get("sic"), "ind": (d.get("sicDescription") or "").title(), "state": d.get("stateOfIncorporation"),
                                    "fy_end": d.get("fiscalYearEnd"), "web": (d.get("website") or ""), "t": time.time()}


def main():
    if not UA or "@" not in UA:
        sys.exit("Set SEC_USER_AGENT='Your Name your@email' (SEC requires a contact).")
    t0 = time.time()
    rows = universe()
    print(f"universe: {len(rows)} companies", flush=True)
    sic = sic_info(rows)
    by, years = fundamentals({r["cik"] for r in rows.values()})
    out = {}
    for tk, r in rows.items():
        f = by.get(r["cik"], {})
        s = sic.get(str(r["cik"]), {})
        out[tk] = {**{k: r[k] for k in ("name", "exchange", "cik")}, "sic": s.get("sic"), "industry": s.get("ind") or None,
                   "sector": sector_of(s.get("sic")), "years": {str(y): v for y, v in f.get("years", {}).items()}, "bal": f.get("bal", {})}
    (OUT / "fund.json").write_text(json.dumps({"built": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), "years": years, "rows": out},
                                             separators=(",", ":")), encoding="utf-8")
    have = sum(1 for v in out.values() if v["years"])
    print(f"done in {time.time() - t0:.0f}s: {len(out)} companies, {have} with SEC numbers", flush=True)


if __name__ == "__main__":
    main()
