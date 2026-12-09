"""Free US fundamentals from SEC EDGAR XBRL 'companyfacts' (https://www.sec.gov/search-filings/edgar-application-programming-interfaces)."""
import json
import time
from datetime import date

import httpx

from . import config

TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json"
CACHE_HOURS = 24

# Priority-ordered XBRL tags per metric. First tag that has a value for a period wins.
DURATION = {
    "revenue": ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet",
                "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueGoodsNet",
                "Revenue", "RevenueFromContractsWithCustomers"],  # last two: IFRS (foreign filers)
    "cost_of_revenue": ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold", "CostOfSales"],
    "gross_profit": ["GrossProfit"],
    "operating_income": ["OperatingIncomeLoss", "ProfitLossFromOperatingActivities"],
    "net_income": ["NetIncomeLoss", "ProfitLossAttributableToOwnersOfParent", "ProfitLoss"],
    "ocf": ["NetCashProvidedByUsedInOperatingActivities",
            "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
            "CashFlowsFromUsedInOperatingActivities"],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets",
              "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"],
    "buybacks": ["PaymentsForRepurchaseOfCommonStock", "PaymentsToAcquireOrRedeemEntitysShares"],
    "dividends": ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends", "DividendsPaidClassifiedAsFinancingActivities"],
    "rnd": ["ResearchAndDevelopmentExpense", "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost",
            "TechnologyAndContentExpense", "TechnologyAndInfrastructureExpense"],
    "da": ["DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet",
           "DepreciationAndAmortization", "DepreciationAndAmortisationExpense"],
    "diluted_shares": ["WeightedAverageNumberOfDilutedSharesOutstanding", "AdjustedWeightedAverageShares"],  # millions after scaling
}
INSTANT = {
    "cash": ["CashAndCashEquivalentsAtCarryingValue",
             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "CashAndCashEquivalents"],
    "short_investments": ["MarketableSecuritiesCurrent", "ShortTermInvestments",
                          "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
    "total_assets": ["Assets"],
    "total_liabilities": ["Liabilities"],
    "current_assets": ["AssetsCurrent", "CurrentAssets"],
    "current_liabilities": ["LiabilitiesCurrent", "CurrentLiabilities"],
    "equity": ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
               "EquityAttributableToOwnersOfParent", "Equity"],
    "retained_earnings": ["RetainedEarningsAccumulatedDeficit", "RetainedEarnings"],
    "lt_debt": ["LongTermDebtNoncurrent", "LongTermDebt", "LongTermDebtAndCapitalLeaseObligations",
                "LongtermBorrowings", "NoncurrentPortionOfNoncurrentBorrowings"],
    "st_debt": ["LongTermDebtCurrent", "DebtCurrent", "ShortTermBorrowings",
                "CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings", "ShorttermBorrowings"],
}


def _headers():
    return {"User-Agent": config.load()["sec_user_agent"], "Accept-Encoding": "gzip, deflate"}


def _cached_get(url: str, name: str):
    path = config.CACHE / name
    if path.exists() and time.time() - path.stat().st_mtime < CACHE_HOURS * 3600:
        return json.loads(path.read_text(encoding="utf-8"))
    r = httpx.get(url, headers=_headers(), timeout=60)
    r.raise_for_status()
    path.write_text(r.text, encoding="utf-8")
    return r.json()


def lookup_cik(ticker: str):
    """Return (cik, title) for a US ticker, or (None, None)."""
    if not ticker:
        return None, None
    t = ticker.upper().replace(".", "-")
    data = _cached_get(TICKERS_URL, "sec_tickers.json")
    for row in data.values():
        if row["ticker"].upper() == t:
            return int(row["cik_str"]), row["title"]
    return None, None


def _d(s: str) -> date:
    return date.fromisoformat(s)


def _days(a: str, b: str) -> int:
    return (_d(b) - _d(a)).days


def _facts_for(facts: dict, tag: str, ccy: str = "USD"):
    for ns in ("us-gaap", "ifrs-full", "dei"):
        node = facts.get("facts", {}).get(ns, {}).get(tag)
        if node:
            units = node.get("units", {})
            for u in (ccy, f"{ccy}/shares", "shares"):
                if u in units:
                    return units[u]
            return []  # tag only in another currency (e.g. USD convenience translation) -> ignore
    return []


def _currency(facts: dict) -> str:
    """Reporting currency = the money unit with the most revenue facts (20-F filers also tag a few
    'convenience translation' USD values, which must not be mixed in)."""
    counts = {}
    for t in DURATION["revenue"]:
        for ns in ("us-gaap", "ifrs-full"):
            for u, v in facts.get("facts", {}).get(ns, {}).get(t, {}).get("units", {}).items():
                if "/" not in u and u != "shares":
                    counts[u] = counts.get(u, 0) + len(v)
    return max(counts, key=counts.get) if counts else "USD"


def _quarterly_and_annual(points):
    """From raw duration facts derive {end: value} for 3-month quarters and 12-month years.
    10-Q cash-flow numbers are year-to-date, so quarters are derived by differencing (e.g. Q4 = FY - 9M)."""
    latest = {}
    for f in points:
        if "start" not in f or f.get("val") is None:
            continue
        key = (f["start"], f["end"])
        if key not in latest or f.get("filed", "") > latest[key].get("filed", ""):
            latest[key] = f
    q, a = {}, {}
    for (s, e), f in latest.items():
        n = _days(s, e)
        if 80 <= n <= 100:
            q[e] = f["val"]
        elif 350 <= n <= 380:
            a[e] = f["val"]
    # derive missing quarters: longer YTD minus shorter YTD with same start ending ~1 quarter earlier
    for (s, e), f in sorted(latest.items(), key=lambda kv: _days(*kv[0])):
        if e in q:
            continue
        n = _days(s, e)
        if not 170 <= n <= 380:
            continue
        for (s2, e2), f2 in latest.items():
            if s2 == s and 80 <= _days(e2, e) <= 100:
                q[e] = f["val"] - f2["val"]
                break
    return q, a


def _instants(points):
    latest = {}
    for f in points:
        if "start" in f or f.get("val") is None:
            continue
        e = f["end"]
        if e not in latest or f.get("filed", "") > latest[e].get("filed", ""):
            latest[e] = f
    return {e: f["val"] for e, f in latest.items()}


def _merge(series_list):
    out = {}
    for s in series_list:  # priority order
        for k, v in s.items():
            out.setdefault(k, v)
    return out


def quarter_label(end: str) -> str:
    d = _d(end)
    # a period ending in the first days of a month belongs to the previous month
    m = d.month - 1 if d.day <= 7 else d.month
    y = d.year
    if m == 0:
        m, y = 12, y - 1
    return f"Q{(m - 1) // 3 + 1} {y}"


def fundamentals(ticker: str, years: int = 6):
    cik, title = lookup_cik(ticker)
    if not cik:
        return None
    facts = _cached_get(FACTS_URL.format(cik=cik), f"facts_{cik}.json")
    ccy = _currency(facts)
    q_series, a_series, inst = {}, {}, {}
    for metric, tags in DURATION.items():
        qs, ans = [], []
        for t in tags:
            qq, aa = _quarterly_and_annual(_facts_for(facts, t, ccy))
            qs.append(qq)
            ans.append(aa)
        q_series[metric], a_series[metric] = _merge(qs), _merge(ans)
    for metric, tags in INSTANT.items():
        inst[metric] = _merge([_instants(_facts_for(facts, t, ccy)) for t in tags])
    shares = _instants(_facts_for(facts, "EntityCommonStockSharesOutstanding"))

    def build(series, ends):
        rows = []
        for e in ends:
            row = {"end": e}
            for m in series:
                v = series[m].get(e)
                row[m] = v / 1e6 if v is not None else None
            # balance sheet: nearest instant on/just before the period end
            for m, s in inst.items():
                row[m] = _nearest(s, e)
                row[m] = row[m] / 1e6 if row[m] is not None else None
            if row.get("gross_profit") is None and row.get("revenue") is not None and row.get("cost_of_revenue") is not None:
                row["gross_profit"] = row["revenue"] - row["cost_of_revenue"]
            if row.get("total_liabilities") is None and row.get("total_assets") is not None and row.get("equity") is not None:
                row["total_liabilities"] = row["total_assets"] - row["equity"]
            rows.append(row)
        return rows

    rev_q = q_series["revenue"]
    q_ends = sorted(e for e in rev_q if _days(e, date.today().isoformat()) < 365 * years + 120)
    q_ends = _contiguous_tail(q_ends)[-(4 * years):]
    a_ends = sorted(a_series["revenue"])[-years:]
    quarters = build(q_series, q_ends)
    for r in quarters:
        r["label"] = quarter_label(r["end"])
    annual = build(a_series, a_ends)
    for r in annual:
        r["label"] = f"FY{_d(r['end']).year}"
    if not quarters and not annual:
        return None  # nothing usable (e.g. unknown tags) -> caller falls back to Yahoo
    latest_shares = shares[max(shares)] if shares else None
    return {
        "source": "SEC EDGAR",
        "name": title,
        "cik": cik,
        "currency": ccy,
        "quarters": quarters,
        "annual": annual,
        "shares_outstanding_m": latest_shares / 1e6 if latest_shares else None,
    }


def _nearest(series: dict, end: str):
    if not series:
        return None
    if end in series:
        return series[end]
    cands = [k for k in series if 0 <= _days(k, end) <= 10]
    return series[max(cands)] if cands else None


def _contiguous_tail(ends):
    """Keep only the latest unbroken run of quarters (half-yearly reporters produce gaps)."""
    run = []
    for e in sorted(ends):
        if run and not 80 <= _days(run[-1], e) <= 100:
            run = []
        run.append(e)
    return run if len(run) >= 4 else []


SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik:010d}.json"


def latest_earnings_release(ticker: str, newer_than: str):
    """Results are announced in an 8-K (Item 2.02) days or weeks before the 10-Q brings structured data.
    Return a local path to the newest press-release exhibit filed after `newer_than` (YYYY-MM-DD), else None."""
    cik, _ = lookup_cik(ticker)
    if not cik:
        return None
    r = httpx.get(SUBMISSIONS_URL.format(cik=cik), headers=_headers(), timeout=30)
    r.raise_for_status()
    rec = r.json()["filings"]["recent"]
    for i, form in enumerate(rec["form"]):
        if form not in ("8-K", "6-K"):
            continue
        if rec["filingDate"][i] <= newer_than:
            break  # list is newest first; anything older is already covered by 10-Q data
        if form == "8-K" and "2.02" not in (rec["items"][i] or ""):
            continue
        acc = rec["accessionNumber"][i].replace("-", "")
        out = config.CACHE / f"er_{cik}_{acc}.htm"
        if out.exists():
            return out
        base = f"https://www.sec.gov/Archives/edgar/data/{cik}/{acc}"
        items = httpx.get(f"{base}/index.json", headers=_headers(), timeout=30).json()["directory"]["item"]
        primary = rec["primaryDocument"][i]
        docs = [x for x in items if x["name"].lower().endswith((".htm", ".html")) and x["name"] != primary
                and not x["name"].startswith("R") and "index" not in x["name"]]
        if form == "6-K" and not docs:
            docs = [x for x in items if x["name"] == primary]
        if not docs:
            continue
        def score(x):
            n = x["name"].lower()
            return (not any(k in n for k in ("pr", "press", "ex99", "ex-99", "earn", "result")), -int(x.get("size") or 0))
        doc = sorted(docs, key=score)[0]["name"]
        html = httpx.get(f"{base}/{doc}", headers=_headers(), timeout=60)
        html.raise_for_status()
        if form == "6-K" and not any(k in html.text.lower() for k in ("revenue", "net income", "profit")):
            continue
        out.write_bytes(html.content)
        return out
    return None
