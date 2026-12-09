"""Resolve any ticker (US stock, ADR, GDR, foreign listing) to:
- listed: what the user typed (used for the price chart)
- home:   the primary listing in the reporting currency (used for fundamentals + valuation)
- sec:    a ticker SEC EDGAR knows (US companies and foreign SEC filers)
Example: SKHY -> home 000660.KS, sec SKHY ; SMSN.L -> home 005930.KS ; AZN.L -> home AZN.L, sec AZN."""
import json

import yfinance as yf

from . import config, edgar, market

# Reporting currency -> exchange suffixes of its home market (first = preferred)
HOME_SUFFIX = {
    "KRW": (".KS", ".KQ"), "TWD": (".TW", ".TWO"), "JPY": (".T",), "CNY": (".HK", ".SS", ".SZ"),
    "HKD": (".HK",), "INR": (".NS", ".BO"), "CHF": (".SW",), "SEK": (".ST",), "DKK": (".CO",),
    "NOK": (".OL",), "BRL": (".SA",), "CAD": (".TO", ".V"), "AUD": (".AX",), "ILS": (".TA",),
    "ZAR": (".JO",), "MXN": (".MX",), "SGD": (".SI",), "IDR": (".JK",), "GBP": (".L",),
    "EUR": (".DE", ".PA", ".AS", ".MI", ".MC", ".BR", ".HE", ".VI", ".LS", ".IR", ".VS", ".RG", ".TL"),
}


def norm_ccy(c):
    return {"GBp": "GBP", "GBX": "GBP", "ZAc": "ZAR", "ILA": "ILS"}.get(c, c) if c else c


def resolve(ticker: str) -> dict:
    t = ticker.strip().upper()
    path = config.CACHE / f"res_{t}.json"
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    out = {"listed": t, "home": t, "sec": None}
    try:
        if edgar.lookup_cik(t)[0]:
            out["sec"] = t
    except Exception:
        pass
    q = market.quote(t) or {}
    fin, qc = norm_ccy(q.get("financial_currency")), norm_ccy(q.get("currency"))
    out["financial_currency"], out["quote_currency"] = fin, qc
    suffixes = HOME_SUFFIX.get(fin, ())
    foreign_listing = fin and qc and fin != qc
    if foreign_listing or (out["sec"] is None and "." in t):
        try:
            hits = [h for h in yf.Search(q.get("name") or t, max_results=10).quotes if h.get("quoteType") == "EQUITY"]
        except Exception:
            hits = []
        syms = [h["symbol"].upper() for h in hits if h.get("symbol")]
        if suffixes and not t.endswith(suffixes):
            home = next((s for s in syms if s.endswith(suffixes)), None)
            if home:
                out["home"] = home
        if out["sec"] is None:  # e.g. AZN.L -> AZN (SEC filer with annual data)
            for s in syms:
                if "." not in s and "-" not in s:
                    try:
                        cik, title = edgar.lookup_cik(s)
                    except Exception:
                        break
                    if cik and _same_company(title, q.get("name") or ""):
                        out["sec"] = s
                        break
    path.write_text(json.dumps(out), encoding="utf-8")
    return out


def _same_company(a: str, b: str) -> bool:
    """'ASTRAZENECA PLC' vs 'AstraZeneca PLC' -> True; 'Credo Technology' vs 'Samsung Electronics' -> False."""
    stop = {"inc", "plc", "ltd", "limited", "corp", "corporation", "co", "company", "the", "group", "holdings", "sa", "ag", "nv", "se"}
    w = lambda s: [x for x in "".join(c if c.isalnum() else " " for c in s.lower()).split() if x not in stop]
    wa, wb = w(a), w(b)
    return bool(wa and wb and wa[0] == wb[0])
