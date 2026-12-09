"""Earnings calendar for every US-listed company (NYSE, Nasdaq, NYSE American, Cboe).

Sources (free):
  - Nasdaq.com earnings calendar API: every company reporting on a date, with market cap,
    timing (before open / after close), EPS forecast and last year's EPS. Despite the name it
    covers all US exchanges, not only Nasdaq-listed stocks.
  - SEC company_tickers_exchange.json: which exchange each ticker is listed on.
"""

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta

import requests

from . import engine

NASDAQ_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://www.nasdaq.com",
    "Referer": "https://www.nasdaq.com/",
}
TIMING = {"time-pre-market": "Before open", "time-after-hours": "After close", "time-not-supplied": "Not specified"}
_mem = {}


def _exchanges():
    m = engine._load_json("sec_exchanges.json", max_age_days=7)
    if m is None:
        j = engine._sec_get("https://www.sec.gov/files/company_tickers_exchange.json").json()
        ix = {f: i for i, f in enumerate(j["fields"])}
        m = {r[ix["ticker"]].upper(): r[ix["exchange"]] for r in j["data"] if r[ix["ticker"]]}
        engine._save_json("sec_exchanges.json", m)
    return m


def _money(s):
    try:
        return float(str(s).replace("$", "").replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def _eps(s):
    if s in (None, "", "N/A"):
        return None
    s = str(s).replace("$", "").replace(",", "").strip()
    neg = s.startswith("(") and s.endswith(")")
    try:
        v = float(s.strip("()"))
    except ValueError:
        return None
    return -v if neg else v


def day(d):
    """All companies reporting on date d (YYYY-MM-DD). Cached 30 min for today/future, 1 day for past dates."""
    d = str(d)
    ttl = 1800 if d >= date.today().isoformat() else 86400
    hit = _mem.get(d)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    r = requests.get(f"https://api.nasdaq.com/api/calendar/earnings?date={d}", headers=NASDAQ_HEADERS, timeout=20)
    r.raise_for_status()
    rows = ((r.json().get("data") or {}).get("rows")) or []
    ex = _exchanges()
    out = []
    for x in rows:
        sym = (x.get("symbol") or "").strip().upper()
        if not sym:
            continue
        out.append({
            "date": d,
            "ticker": sym,
            "name": (x.get("name") or "").strip(),
            "exchange": ex.get(sym) or ex.get(sym.replace(".", "-")) or ex.get(sym.replace("/", "-")) or "Other",
            "marketCap": _money(x.get("marketCap")),
            "timing": TIMING.get(x.get("time"), "Not specified"),
            "epsForecast": _eps(x.get("epsForecast")),
            "lastYearEps": _eps(x.get("lastYearEPS")),
            "lastYearDate": x.get("lastYearRptDt") or None,
            "estimates": int(x["noOfEsts"]) if str(x.get("noOfEsts") or "").isdigit() else None,
            "quarter": x.get("fiscalQuarterEnding") or None,
        })
    out.sort(key=lambda r: -(r["marketCap"] or 0))
    _mem[d] = (time.time(), out)
    return out


def days(start, n):
    """Calendar for n consecutive days starting at start (weekends are skipped, markets are closed)."""
    d0 = datetime.strptime(str(start), "%Y-%m-%d").date()
    wanted = [(d0 + timedelta(days=k)).isoformat() for k in range(n) if (d0 + timedelta(days=k)).weekday() < 5]
    with ThreadPoolExecutor(max_workers=5) as pool:   # fetch the days in parallel
        return dict(zip(wanted, pool.map(day, wanted)))


# ---------------------------------------------------------------- exact release times (Vilnius time)
# Exact minutes are not in the free calendar feeds. Earnings Whispers' company pages show the
# exact time of each company's latest release, so:
#   - if the company has already reported on that date  -> "released" at the exact time
#   - otherwise -> "expected" at the same time as last quarter (companies keep a fixed schedule)
#   - no usable time -> the window: before the US open / after the US close
import re
from zoneinfo import ZoneInfo

ET, LOCAL = ZoneInfo("America/New_York"), ZoneInfo("Europe/Vilnius")
_EW_PAT = re.compile(r"((?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,\s+\w+\s+\d{1,2},\s+\d{4})\s*(?:&middot;|·)\s*(\d{1,2}:\d{2}\s*[AP]M)\s*ET")
_page_cache = {}   # ticker -> (fetched_at, [(date, "6:45 AM"), ...])


def _release_history(ticker, fresh_seconds):
    hit = _page_cache.get(ticker)
    if hit and time.time() - hit[0] < fresh_seconds:
        return hit[1]
    disk = engine._load_json(f"ew_{ticker}.json")
    if disk and time.time() - disk["t"] < fresh_seconds:
        _page_cache[ticker] = (disk["t"], [tuple(x) for x in disk["v"]])
        return _page_cache[ticker][1]
    try:
        r = requests.get(f"https://www.earningswhispers.com/epsdetails/{ticker}", headers={
            "User-Agent": NASDAQ_HEADERS["User-Agent"], "Accept": "text/html,*/*"}, timeout=20)
        found = []
        for d, tm in _EW_PAT.findall(r.text if r.ok else ""):
            try:
                found.append((datetime.strptime(re.sub(r"\s+", " ", d), "%A, %B %d, %Y").date().isoformat(), tm.upper().replace("  ", " ")))
            except ValueError:
                pass
        found = sorted(set(found))
    except Exception:
        found = hit[1] if hit else []
    _page_cache[ticker] = (time.time(), found)
    engine._save_json(f"ew_{ticker}.json", {"t": time.time(), "v": found})
    return found


def _to_local(d, hhmm_ampm):
    t = datetime.strptime(hhmm_ampm, "%I:%M %p").time()
    dt_et = datetime.combine(date.fromisoformat(d), t, tzinfo=ET)
    return dt_et.astimezone(LOCAL)


def _session_bounds(d):
    """US regular session (09:30-16:00 New York) expressed in Vilnius time for that date."""
    day0 = date.fromisoformat(d)
    o = datetime(day0.year, day0.month, day0.day, 9, 30, tzinfo=ET).astimezone(LOCAL)
    c = datetime(day0.year, day0.month, day0.day, 16, 0, tzinfo=ET).astimezone(LOCAL)
    return o.strftime("%H:%M"), c.strftime("%H:%M")


def release_time(row):
    d, today_iso = row["date"], date.today().isoformat()
    # today / past dates: re-check every 15 min until the actual release shows up; future: weekly
    hist = _release_history(row["ticker"], 900 if d <= today_iso else 7 * 86400)
    open_l, close_l = _session_bounds(d)
    out = {"ticker": row["ticker"], "usOpen": open_l, "usClose": close_l}
    same_day = [tm for dd, tm in hist if dd == d and tm != "12:00 AM"]
    if same_day and d <= today_iso:
        loc = _to_local(d, same_day[-1])
        return {**out, "time": loc.strftime("%H:%M"), "nextDay": loc.date().isoformat() > d, "et": same_day[-1], "status": "released"}
    past = [(dd, tm) for dd, tm in hist if dd < d and tm != "12:00 AM"]
    if past:
        last_d, tm = past[-1]
        et_t = datetime.strptime(tm, "%I:%M %p").time()
        pre = et_t < datetime.strptime("9:30 AM", "%I:%M %p").time()
        post = et_t >= datetime.strptime("4:00 PM", "%I:%M %p").time()
        consistent = (row["timing"] == "Before open" and pre) or (row["timing"] == "After close" and post) or row["timing"] == "Not specified"
        if consistent:
            loc = _to_local(d, tm)
            return {**out, "time": loc.strftime("%H:%M"), "nextDay": loc.date().isoformat() > d, "et": tm, "status": "expected", "basis": last_d}
    if row["timing"] == "Before open":
        return {**out, "time": None, "status": "window", "window": f"before {open_l}"}
    if row["timing"] == "After close":
        return {**out, "time": None, "status": "window", "window": f"after {close_l}"}
    return {**out, "time": None, "status": "unknown"}


def times_for(d):
    rows = day(d)
    with ThreadPoolExecutor(max_workers=6) as pool:
        return {r["ticker"]: r for r in pool.map(release_time, rows)}
