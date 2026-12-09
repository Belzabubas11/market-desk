"""Free market data via yfinance (unofficial Yahoo Finance wrapper: https://github.com/ranaroussi/yfinance).
Used for stock prices, valuation multiples, and fundamentals of non-US companies."""
import json
import math
import time

import yfinance as yf

from . import config

CACHE_HOURS = 6


def _cache(name, fn):
    path = config.CACHE / name
    if path.exists() and time.time() - path.stat().st_mtime < CACHE_HOURS * 3600:
        return json.loads(path.read_text(encoding="utf-8"))
    val = fn()
    if val:
        path.write_text(json.dumps(val), encoding="utf-8")
    return val


def _clean(v):
    try:
        f = float(v)
        return None if math.isnan(f) or math.isinf(f) else f
    except (TypeError, ValueError):
        return None


def prices(ticker: str):
    """Weekly closes for 5 years + daily closes for 1 year."""
    def fetch():
        try:
            t = yf.Ticker(ticker)
            w = t.history(period="5y", interval="1wk", auto_adjust=True)
            d = t.history(period="1y", interval="1d", auto_adjust=True)
            if w.empty and d.empty:
                return None
            return {
                "weekly": [[i.strftime("%Y-%m-%d"), round(float(c), 4)] for i, c in w["Close"].dropna().items()],
                "daily": [[i.strftime("%Y-%m-%d"), round(float(c), 4)] for i, c in d["Close"].dropna().items()],
            }
        except Exception:
            return None
    return _cache(f"px_{ticker}.json", fetch)


def quote(ticker: str):
    def fetch():
        try:
            info = yf.Ticker(ticker).info or {}
        except Exception:
            return None
        keys = {
            "name": "longName", "currency": "currency", "financial_currency": "financialCurrency",
            "price": "currentPrice", "market_cap": "marketCap", "enterprise_value": "enterpriseValue",
            "pe": "trailingPE", "forward_pe": "forwardPE", "ev_ebitda": "enterpriseToEbitda",
            "ps": "priceToSalesTrailing12Months", "pb": "priceToBook", "sector": "sector",
            "industry": "industry", "country": "country", "beta": "beta",
            "dividend_yield": "dividendYield", "target_price": "targetMeanPrice",
            "recommendation": "recommendationKey", "shares": "sharesOutstanding",
        }
        out = {}
        for k, src in keys.items():
            v = info.get(src)
            out[k] = v if isinstance(v, str) else _clean(v)
        if out.get("price") is None:
            out["price"] = _clean(info.get("regularMarketPrice"))
        return out if any(v is not None for v in out.values()) else None
    return _cache(f"q_{ticker}.json", fetch)


def fx(src: str, dst: str):
    """Latest FX rate src->dst from Yahoo (e.g. DKKEUR=X). None if unavailable."""
    if not src or not dst or src == dst:
        return 1.0
    def fetch():
        try:
            h = yf.Ticker(f"{src}{dst}=X").history(period="5d")
            return {"rate": float(h["Close"].dropna().iloc[-1])} if not h.empty else None
        except Exception:
            return None
    r = _cache(f"fx_{src}{dst}.json", fetch)
    return r["rate"] if r else None


ROWS = {
    "revenue": ["Total Revenue", "Operating Revenue"],
    "gross_profit": ["Gross Profit"],
    "operating_income": ["Operating Income", "EBIT"],
    "net_income": ["Net Income", "Net Income Common Stockholders"],
    "rnd": ["Research And Development"],
    "da": ["Reconciled Depreciation"],
    "diluted_shares": ["Diluted Average Shares"],
}
CF_ROWS = {
    "ocf": ["Operating Cash Flow"],
    "capex": ["Capital Expenditure"],
    "buybacks": ["Repurchase Of Capital Stock"],
    "dividends": ["Cash Dividends Paid"],
}
BS_ROWS = {
    "cash": ["Cash And Cash Equivalents"],
    "short_investments": ["Other Short Term Investments"],
    "total_assets": ["Total Assets"],
    "total_liabilities": ["Total Liabilities Net Minority Interest"],
    "current_assets": ["Current Assets"],
    "current_liabilities": ["Current Liabilities"],
    "equity": ["Stockholders Equity"],
    "retained_earnings": ["Retained Earnings"],
    "lt_debt": ["Long Term Debt"],
    "st_debt": ["Current Debt"],
}


def _rows(df, mapping, sign_abs=()):
    out = {}
    if df is None or df.empty:
        return out
    for col in df.columns:
        e = col.strftime("%Y-%m-%d")
        row = out.setdefault(e, {"end": e})
        for m, names in mapping.items():
            for n in names:
                if n in df.index:
                    v = _clean(df.at[n, col])
                    if v is not None:
                        row[m] = abs(v) / 1e6 if m in sign_abs else v / 1e6
                        break
    return out


def fundamentals(ticker: str):
    """Limited history (~4-5 quarters, 4 years) but works for most exchanges incl. Nasdaq Baltic (.VS/.RG/.TL)."""
    def fetch():
        try:
            t = yf.Ticker(ticker)
            res = {}
            for kind, inc, cf, bs in (
                ("quarters", t.quarterly_income_stmt, t.quarterly_cashflow, t.quarterly_balance_sheet),
                ("annual", t.income_stmt, t.cashflow, t.balance_sheet),
            ):
                rows = _rows(inc, ROWS)
                for src in (_rows(cf, CF_ROWS, sign_abs=("capex", "buybacks", "dividends")), _rows(bs, BS_ROWS)):
                    for e, r in src.items():
                        rows.setdefault(e, {"end": e}).update({k: v for k, v in r.items() if k != "end"})
                res[kind] = [r for _, r in sorted(rows.items()) if r.get("revenue") is not None]
            if not res["quarters"] and not res["annual"]:
                return None
            from .edgar import quarter_label
            for r in res["quarters"]:
                r["label"] = quarter_label(r["end"])
            for r in res["annual"]:
                r["label"] = f"FY{r['end'][:4]}"
            q = quote(ticker) or {}
            res.update({"source": "Yahoo Finance", "name": q.get("name") or ticker,
                        "currency": q.get("financial_currency") or q.get("currency"),
                        "shares_outstanding_m": (q.get("shares") or 0) / 1e6 or None})
            return res
        except Exception:
            return None
    return _cache(f"yff_{ticker}.json", fetch)
