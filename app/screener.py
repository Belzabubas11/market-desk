"""Stock screener: Desk Score for a universe of companies (S&P 500, Nasdaq-100, large Europe/UK names,
theme names), refreshed in the background once a day. Data: Yahoo Finance via yfinance (free)."""
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import httpx
import yfinance as yf

from . import config, desk, score, smartmoney

ROWS_FILE = config.CACHE / "screener_rows.json"
UNIV_FILE = config.CACHE / "universe.json"
ROW_TTL = 24 * 3600
status = {"running": False, "done": 0, "total": 0, "msg": "", "updated": None}
_lock = threading.Lock()

EUROPE = ["ASML.AS", "SAP.DE", "NOVO-B.CO", "MC.PA", "NESN.SW", "ROG.SW", "NOVN.SW", "OR.PA", "TTE.PA", "SIE.DE", "ALV.DE",
          "SAN.PA", "AIR.PA", "RMS.PA", "SU.PA", "IDEXY", "ITX.MC", "IBE.MC", "SAN.MC", "BBVA.MC", "ENEL.MI", "ISP.MI", "UCG.MI",
          "RACE.MI", "DTE.DE", "MUV2.DE", "BAS.DE", "BMW.DE", "MBG.DE", "VOW3.DE", "IFX.DE", "RHM.DE", "ADS.DE", "DB1.DE",
          "ABBN.SW", "UBSG.SW", "ZURN.SW", "CFR.SW", "ADYEN.AS", "PRX.AS", "INGA.AS", "HEIA.AS", "ABI.BR", "DSV.CO", "NOKIA.HE",
          "ERIC-B.ST", "VOLV-B.ST", "ATCO-A.ST", "INVE-B.ST", "EQNR.OL", "DNB.OL", "SAF.PA", "BNP.PA", "CS.PA", "EL.PA", "DG.PA",
          "SAAB-B.ST", "LDO.MI", "HO.PA", "PKO.WA", "PKN.WA", "CDR.WA"]
UK = ["AZN.L", "SHEL.L", "HSBA.L", "ULVR.L", "BP.L", "RIO.L", "GSK.L", "REL.L", "DGE.L", "BATS.L", "LSEG.L", "RR.L", "BA.L",
      "NG.L", "BARC.L", "LLOY.L", "GLEN.L", "AAL.L", "CPG.L", "EXPN.L", "III.L", "HLN.L", "TSCO.L", "VOD.L", "PRU.L", "SMSN.L"]
CANADA = ["RY.TO", "TD.TO", "SHOP.TO", "ENB.TO", "CNQ.TO", "CP.TO", "CNR.TO", "BN.TO", "ATD.TO", "BMO.TO", "BNS.TO", "SU.TO",
          "TRI.TO", "CSU.TO", "WCN.TO", "MFC.TO", "NTR.TO", "FNV.TO", "AEM.TO", "WPM.TO", "CCO.TO", "DOL.TO", "L.TO", "BCE.TO"]
THEME_EXTRA = ["CCJ", "OKLO", "SMR", "BWXT", "LEU", "NNE", "UEC", "NXE", "CEG", "VST", "NEM", "AEM", "GOLD", "WPM", "FNV",
               "PAAS", "AG", "HL", "KGC", "RGLD", "CRWD", "PANW", "FTNT", "ZS", "NET", "OKTA", "S", "CYBR", "CHKP", "RKLB",
               "ASTS", "LUNR", "PL", "IRDM", "KTOS", "AVAV", "PLTR", "TSM", "ARM", "SNOW", "MDB", "IONQ", "RGTI", "QBTS",
               "SOFI", "HOOD", "COIN", "MSTR", "SHOP", "SPOT", "MELI", "NU", "UBER", "DASH", "ABNB", "APP", "CRDO", "ALAB",
               "VRT", "ANET", "SMCI", "DELL", "CLS", "NBIS", "CRWV", "TEM", "HIMS", "SYM", "SERV", "JOBY", "ACHR"]
THEMES = {
    "AI & Machine Learning": {"NVDA", "MSFT", "GOOGL", "GOOG", "META", "AMZN", "PLTR", "SNOW", "AI", "PATH", "TEM", "SOUN", "ADBE", "CRM", "NOW", "ORCL", "IBM", "APP"},
    "AI Infrastructure": {"NVDA", "AVGO", "AMD", "TSM", "ARM", "MU", "ANET", "VRT", "SMCI", "DELL", "CLS", "CRDO", "ALAB", "MRVL", "NBIS", "CRWV", "ETN", "CEG", "VST", "GEV", "ASML.AS", "PWR", "COHR", "LITE"},
    "Cybersecurity": {"CRWD", "PANW", "FTNT", "ZS", "NET", "OKTA", "S", "CYBR", "CHKP", "QLYS", "TENB", "RPD", "GEN"},
    "Uranium & Nuclear": {"CCJ", "OKLO", "SMR", "BWXT", "LEU", "NNE", "UEC", "NXE", "CEG", "VST", "TLN"},
    "Space & Satellites": {"RKLB", "ASTS", "LUNR", "PL", "IRDM", "SATS", "VSAT", "MDA.TO"},
    "Drones & Warfare": {"KTOS", "AVAV", "LMT", "NOC", "RTX", "GD", "LHX", "RHM.DE", "SAAB-B.ST", "LDO.MI", "HO.PA", "BA.L", "PLTR"},
    "Quantum Computing": {"IONQ", "RGTI", "QBTS", "IBM", "GOOGL", "HON"},
    "Robotics & Automation": {"ISRG", "ROK", "TER", "SYM", "SERV", "ABBN.SW", "FANUY", "EMR", "ZBRA"},
}


def _wiki_tickers(url, col_names=("Symbol", "Ticker")) -> list[str]:
    from bs4 import BeautifulSoup
    html = httpx.get(url, timeout=30, headers={"User-Agent": "MarketDesk/1.0 (personal stock research app; python-httpx)"}, follow_redirects=True).text
    soup = BeautifulSoup(html, "html.parser")
    for tbl in soup.find_all("table", class_="wikitable"):
        heads = [th.get_text(strip=True) for th in tbl.find("tr").find_all(["th", "td"])]
        idx = next((i for i, h in enumerate(heads) if h in col_names), None)
        if idx is None:
            continue
        out = []
        for tr in tbl.find_all("tr")[1:]:
            tds = tr.find_all(["td", "th"])
            if len(tds) > idx:
                out.append(tds[idx].get_text(strip=True).replace(".", "-"))
        if len(out) > 50:
            return out
    return []


def universe() -> list[dict]:
    p = UNIV_FILE
    if p.exists() and time.time() - p.stat().st_mtime < 7 * 86400:
        return json.loads(p.read_text(encoding="utf-8"))
    rows, seen = [], set()

    def add(t, region):
        if t and t not in seen:
            seen.add(t); rows.append({"ticker": t, "region": region})
    try:  # the 600 largest US-listed companies, from Yahoo's own screener
        from yfinance import EquityQuery as Q
        q = Q("and", [Q("gt", ["intradaymarketcap", 2_000_000_000]), Q("eq", ["region", "us"])])
        for off in range(0, 600, 250):
            res = yf.screen(q, size=250, offset=off, sortField="intradaymarketcap", sortAsc=False)
            for x in res.get("quotes", []):
                sym = x["symbol"]
                if (x.get("quoteType", "EQUITY") == "EQUITY" and "." not in sym and "-P" not in sym
                        and x.get("exchange") in ("NMS", "NYQ", "NGM", "NCM", "ASE", "PCX", "BTS", None)):
                    add(sym, "United States")
    except Exception:
        pass
    for t in THEME_EXTRA:
        add(t, "United States")
    for t in EUROPE:
        add(t, "Europe")
    for t in UK:
        add(t, "UK")
    for t in CANADA:
        add(t, "Canada")
    p.write_text(json.dumps(rows), encoding="utf-8")
    return rows


REGION_BY_SUFFIX = {".L": "UK", ".DE": "Germany", ".PA": "France", ".AS": "Netherlands", ".SW": "Switzerland", ".MI": "Italy",
                    ".MC": "Spain", ".ST": "Sweden", ".CO": "Denmark", ".OL": "Norway", ".HE": "Finland", ".BR": "Belgium",
                    ".WA": "Poland", ".TO": "Canada", ".VS": "Lithuania"}


def country_of(t, info_country=None):
    for suf, c in REGION_BY_SUFFIX.items():
        if t.endswith(suf):
            return c
    return "United States" if not info_country or info_country == "United States" else info_country


def score_row(ticker: str) -> dict | None:
    t = yf.Ticker(ticker)
    info = t.info or {}
    if not info.get("marketCap"):
        return None
    r, extra = desk.ratios(t, info)
    s = score.compute(r)
    price = desk._f(info.get("currentPrice")) or desk._f(info.get("regularMarketPrice"))
    prev = desk._f(info.get("regularMarketPreviousClose"))
    return {"ticker": ticker, "name": info.get("shortName") or info.get("longName"), "sector": info.get("sector"),
            "industry": info.get("industry"), "country": country_of(ticker, info.get("country")),
            "currency": info.get("currency"), "price": price, "chg1d": (price / prev - 1) if price and prev else None,
            "chg52": desk._f(info.get("52WeekChange")), "market_cap": desk._f(info.get("marketCap")),
            "market_cap_usd": None, "score": s["score"], "band": s["band"], **{k: v for k, v in s["strip"].items()},
            "growth": r.get("sales_growth"), "eps_growth": r.get("eps_growth"), "gross_margin": r.get("gross_margin"),
            "pe": r.get("pe") if (r.get("pe") or 0) > 0 else None, "div_yield": r.get("div_yield"),
            "insider_pct": r.get("insider_pct"), "updated": time.time()}


def _rows() -> dict:
    try:
        return json.loads(ROWS_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def refresh(force=False):
    if status["running"]:
        return
    status.update(running=True, done=0, msg="Loading company list")
    try:
        uni = universe()
        rows = _rows()
        todo = [u["ticker"] for u in uni if force or u["ticker"] not in rows or time.time() - rows[u["ticker"]].get("updated", 0) > ROW_TTL]
        status.update(total=len(todo), msg=f"Scoring {len(todo)} companies")

        limited = {"n": 0}

        def one(tk):
            for attempt in range(3):
                try:
                    time.sleep(0.4)  # stay well under Yahoo's rate limit
                    return tk, score_row(tk)
                except Exception as e:
                    if "Rate" in type(e).__name__ or "Too Many" in str(e):
                        limited["n"] += 1
                        status["msg"] = "Yahoo asked us to slow down; pausing 2 minutes"
                        time.sleep(120)
                        continue
                    return tk, None
            return tk, None
        with ThreadPoolExecutor(2) as ex:
            for i, (tk, row) in enumerate(ex.map(one, todo), 1):
                if row:
                    rows[tk] = row
                status["done"] = i
                status["msg"] = f"Scoring companies: {len(rows)} done"
                if i % 25 == 0:
                    with _lock:
                        ROWS_FILE.write_text(json.dumps(rows), encoding="utf-8")
        with _lock:
            ROWS_FILE.write_text(json.dumps(rows), encoding="utf-8")
        rows = {k: v for k, v in rows.items() if k in {u["ticker"] for u in uni}}
        with _lock:
            ROWS_FILE.write_text(json.dumps(rows), encoding="utf-8")
        status.update(updated=datetime.now().strftime("%Y-%m-%d %H:%M"), msg=f"{len(rows)} companies scored")
    except Exception as e:
        status["msg"] = f"Screener error: {e}"
    finally:
        status["running"] = False


def _fx_usd(ccy, cache={}):
    if not ccy or ccy == "USD":
        return 1.0
    if ccy not in cache:
        from . import market
        try:
            base = "GBP" if ccy in ("GBp", "GBX") else ccy
            cache[ccy] = (market.fx(base, "USD") or 1.0) / (100 if ccy in ("GBp", "GBX") else 1)
        except Exception:
            cache[ccy] = None
    return cache[ccy]


def table() -> dict:
    rows = list(_rows().values())
    buyers = {t["ticker"] for t in smartmoney.insider_feed(90)["buys"]}
    for r in rows:
        fx = _fx_usd(r.get("currency"))
        r["market_cap_usd"] = r["market_cap"] * fx if r.get("market_cap") and fx else None
        th = [name for name, s in THEMES.items() if r["ticker"] in s]
        ind = (r.get("industry") or "")
        if "Semiconductor" in ind:
            th.append("Semiconductors")
        if "Aerospace" in ind or "Defense" in ind:
            th.append("Defense & Aerospace")
        if any(k in ind for k in ("Gold", "Silver", "Precious")):
            th.append("Gold & Silver Mining")
        if "Uranium" in ind:
            th.append("Uranium & Nuclear")
        if "Oil & Gas" in ind:
            th.append("Oil & Gas / Energy")
        if (r.get("growth") or 0) >= 0.25 and (r.get("eps_growth") or 0) >= 0.25:
            th.append("Record Growth")
        r["themes"] = sorted(set(th))
        r["insiders_buying"] = r["ticker"] in buyers
        r["high_insider"] = (r.get("insider_pct") or 0) >= 0.10
    regions = {}
    for r in rows:
        regions[r["country"]] = regions.get(r["country"], 0) + 1
    return {"rows": rows, "regions": regions, "themes": ["Record Growth", "AI & Machine Learning", "AI Infrastructure", "Semiconductors",
            "Defense & Aerospace", "Drones & Warfare", "Quantum Computing", "Cybersecurity", "Robotics & Automation",
            "Uranium & Nuclear", "Space & Satellites", "Gold & Silver Mining", "Oil & Gas / Energy"],
            "sectors": sorted({r["sector"] for r in rows if r.get("sector")}), "status": status}


def start_background():
    def loop():
        time.sleep(90)  # let the app's first page loads use Yahoo first
        while True:
            refresh()
            time.sleep(6 * 3600)
    threading.Thread(target=loop, daemon=True).start()
