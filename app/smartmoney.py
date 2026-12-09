"""Smart money, from official free sources only:
- Insider trades: SEC EDGAR Form 4 filings (latest-filings feed), open-market buys (P) and sells (S).
- Congress trades: U.S. House Clerk periodic transaction reports (STOCK Act PTR PDFs).
  Senate filings sit behind a terms-of-use click-through (efdsearch.senate.gov), so they are not included.
Both build a local store over time (data/cache) and refresh in a background thread."""
import io
import json
import re
import threading
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timedelta

import httpx

from . import config

INS_FILE = config.CACHE / "insider_feed.json"
CONG_FILE = config.CACHE / "congress.json"
PTR_DIR = config.CACHE / "ptr"
PTR_DIR.mkdir(exist_ok=True)
_lock = threading.Lock()
status = {"insiders": {"running": False, "msg": "", "updated": None}, "congress": {"running": False, "msg": "", "updated": None}}


def _sec_headers():
    return {"User-Agent": config.load()["sec_user_agent"], "Accept-Encoding": "gzip, deflate"}


def _load(p, default):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


def _save(p, data):
    p.write_text(json.dumps(data), encoding="utf-8")


# ======================= insiders (SEC Form 4) =======================
def _txt(el, path):
    x = el.find(path)
    return (x.text or "").strip() if x is not None and x.text else ""


def parse_form4(xml: str) -> list[dict]:
    m = re.search(r"<ownershipDocument>.*?</ownershipDocument>", xml, re.S)
    if not m:
        return []
    root = ET.fromstring(m.group(0))
    ticker = _txt(root, "issuer/issuerTradingSymbol").upper()
    issuer = _txt(root, "issuer/issuerName")
    owners = root.findall("reportingOwner")
    owner = _txt(owners[0], "reportingOwnerId/rptOwnerName") if owners else ""
    rel = owners[0].find("reportingOwnerRelationship") if owners else None
    role = []
    if rel is not None:
        if _txt(rel, "isDirector") in ("1", "true"):
            role.append("Director")
        if _txt(rel, "isOfficer") in ("1", "true"):
            role.append(_txt(rel, "officerTitle") or "Officer")
        if _txt(rel, "isTenPercentOwner") in ("1", "true"):
            role.append("10% owner")
    out = []
    for t in root.findall("nonDerivativeTable/nonDerivativeTransaction"):
        code = _txt(t, "transactionCoding/transactionCode")
        if code not in ("P", "S"):
            continue
        try:
            shares = float(_txt(t, "transactionAmounts/transactionShares/value") or 0)
            price = float(_txt(t, "transactionAmounts/transactionPricePerShare/value") or 0)
        except ValueError:
            continue
        after = _txt(t, "postTransactionAmounts/sharesOwnedFollowingTransaction/value")
        out.append({"ticker": ticker, "issuer": issuer, "insider": owner.title(), "role": ", ".join(role),
                    "action": "Buy" if code == "P" else "Sell", "date": _txt(t, "transactionDate/value")[:10],
                    "shares": shares, "price": price, "value": shares * price,
                    "owned_after": float(after) if after.replace(".", "", 1).isdigit() else None})
    return out


def _process(c, store, url, acc):
    seen = store["filings"]
    if acc in seen:
        return 0
    time.sleep(0.11)  # SEC fair access: max 10 requests/second
    try:
        trades = parse_form4(c.get(url).text)
    except Exception:
        trades = []
    seen[acc] = 1
    for tr in trades:
        # drop obvious unit errors in filings (e.g. price in local currency or thousands)
        if tr["price"] > 5000 and tr["ticker"] not in ("BRK.A", "BRK-A", "NVR", "SEB", "MKL", "AZO", "BKNG", "FCNCA", "WTM", "TPL"):
            continue
        if tr["ticker"] and tr["ticker"] not in ("NONE", "N/A", "NA"):
            tr["acc"] = acc
            store["trades"].append(tr)
    return 1


def refresh_insiders(max_days=8):
    """Every Form 4 from the SEC daily indexes (newest business days first, up to 90 days back),
    plus today's filings from the latest-filings feed."""
    st = status["insiders"]
    if st["running"]:
        return
    st["running"] = True
    try:
        store = _load(INS_FILE, {"filings": {}, "trades": [], "days_done": []})
        store.setdefault("days_done", [])
        with httpx.Client(headers=_sec_headers(), timeout=30, follow_redirects=True) as c:
            # today so far (feed lists all forms starting with "4"; keep real Form 4 issuer entries)
            for page in range(4):
                st["msg"] = f"Reading today's SEC filings, page {page + 1}"
                feed = c.get("https://www.sec.gov/cgi-bin/browse-edgar", params={
                    "action": "getcurrent", "type": "4", "owner": "include", "start": page * 100, "count": 100, "output": "atom"}).text
                for link in re.findall(r"<title>4 - .*? \(Issuer\)</title>\s*<link[^>]*href=\"([^\"]+)\"", feed):
                    acc = link.rsplit("/", 1)[-1].replace("-index.htm", "")
                    _process(c, store, link.replace("-index.htm", ".txt"), acc)
            done = 0
            day = datetime.now().date() - timedelta(days=1)
            while done < max_days and day > datetime.now().date() - timedelta(days=90):
                key = day.strftime("%Y%m%d")
                if day.weekday() < 5 and key not in store["days_done"]:
                    q = (day.month - 1) // 3 + 1
                    r = c.get(f"https://www.sec.gov/Archives/edgar/daily-index/{day.year}/QTR{q}/form.{key}.idx")
                    if r.status_code == 200:
                        files = sorted({ln.split()[-1] for ln in r.text.splitlines() if ln.startswith("4 ")})
                        for i, f in enumerate(files):
                            st["msg"] = f"SEC Form 4 filings {day}: {i + 1}/{len(files)}"
                            _process(c, store, "https://www.sec.gov/Archives/" + f, f.rsplit("/", 1)[-1].replace(".txt", ""))
                        store["days_done"].append(key)
                        with _lock:
                            _save(INS_FILE, store)
                        done += 1
                day -= timedelta(days=1)
        cut = str((datetime.now() - timedelta(days=400)).date())
        store["trades"] = [t for t in store["trades"] if t["date"] >= cut]
        st["msg"] = "Checking filed prices against market prices"
        try:
            verify_prices(store["trades"], budget=3000)
        except Exception:
            pass
        with _lock:
            _save(INS_FILE, store)
        st["updated"] = datetime.now().strftime("%Y-%m-%d %H:%M")
        st["msg"] = f"Up to date: {len(store['days_done'])} days of SEC Form 4 filings"
    except Exception as e:
        st["msg"] = f"SEC error: {e}"
    finally:
        st["running"] = False


# ---------- price check: filers make typos (e.g. LOOP director filed $203 instead of $0.203) ----------
VER_FILE = config.CACHE / "insider_price_check.json"
CHECK_MIN = 50_000          # check every trade worth at least this much as filed
_ver_lock = threading.Lock()


def _vkey(t):
    return f"{t.get('acc', '')}|{t['ticker']}|{round(t['shares'])}|{t['price']}"


def _range_near(closes: dict, day: str, days=4):
    """Lowest and highest close within a few days of the trade."""
    d0 = datetime.strptime(day, "%Y-%m-%d").date()
    v = [closes[str(d0 + timedelta(days=k))] for k in range(-days, days + 1) if closes.get(str(d0 + timedelta(days=k)))]
    return (min(v), max(v)) if v else None


def _close_near(closes: dict, day: str):
    """Market close on the trade date, or the nearest trading day within 5 days."""
    if not closes:
        return None
    d0 = datetime.strptime(day, "%Y-%m-%d").date()
    for k in range(6):
        for d in (d0 - timedelta(days=k), d0 + timedelta(days=k)):
            v = closes.get(str(d))
            if v:
                return v
    return None


def verify_prices(trades=None, budget=400):
    """Compare each filed price with the real market close. Fix obvious unit slips (x10, x100, x1000),
    drop prices that match nothing. Verdicts are stored separately so the filing store is never rewritten."""
    import yfinance as yf
    with _ver_lock:
        ver = _load(VER_FILE, {})
        if trades is None:
            trades = _load(INS_FILE, {"trades": []})["trades"]
        todo = [t for t in trades if t["shares"] * t["price"] >= CHECK_MIN and _vkey(t) not in ver]
        todo.sort(key=lambda t: -t["shares"] * t["price"])  # biggest first: they top the lists
        todo = todo[:budget]
        tickers = sorted({t["ticker"] for t in todo if re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,6}", t["ticker"])})
        closes = {}
        for i in range(0, len(tickers), 40):
            chunk = [x.replace(".", "-") for x in tickers[i:i + 40]]
            try:
                df = yf.download(chunk, period="1y", interval="1d", group_by="ticker", progress=False, threads=False, auto_adjust=False)
            except Exception:
                continue
            for tk in chunk:
                try:
                    col = df[tk]["Close"] if len(chunk) > 1 else df["Close"]
                    if hasattr(col, "columns"):
                        col = col.iloc[:, 0]
                    closes[tk.replace("-", ".")] = {str(ix.date()): float(v) for ix, v in col.dropna().items()}
                except Exception:
                    closes[tk.replace("-", ".")] = {}
            time.sleep(1)
        for t in todo:
            series = closes.get(t["ticker"])
            c = _close_near(series or {}, t["date"])
            if not c:
                # download failed or no listed price: retry later, give up after 3 tries
                tries = ver.get("_tries", {}); n = tries.get(_vkey(t), 0) + 1; tries[_vkey(t)] = n; ver["_tries"] = tries
                if n >= 3:
                    ver[_vkey(t)] = {"st": "nodata"}
                continue
            r = t["price"] / c
            if 1 / 3 <= r <= 3:
                ver[_vkey(t)] = {"st": "ok", "close": c}
                continue
            lo, hi = _range_near(series, t["date"]) or (c, c)
            # a unit slip is only accepted when the corrected price sits inside that week's real trading range
            fix = next((f for f in (10, 100, 1000, 10000, 0.1, 0.01) if lo * 0.9 <= t["price"] / f <= hi * 1.1), None)
            ver[_vkey(t)] = {"st": "fixed", "div": fix, "close": c} if fix else {"st": "bad", "close": c}
        _save(VER_FILE, ver)
    return len(todo)


def _apply_checks(trades):
    ver = _load(VER_FILE, {})
    out = []
    for t in trades:
        v = ver.get(_vkey(t))
        if v and v["st"] == "bad":
            continue
        if v and v["st"] == "fixed":
            t = {**t, "price_filed": t["price"], "price": t["price"] / v["div"], "fixed": True}
            t["value"] = t["shares"] * t["price"]
        elif t["shares"] * t["price"] >= CHECK_MIN and not v:
            t = {**t, "unchecked": True}
        out.append(t)
    return out


def _merge_funds(trades):
    """One filing often lists the same purchase split across several funds of one adviser: show it as one row."""
    g = {}
    for t in trades:
        k = (t.get("acc") or id(t), t["ticker"], t["insider"], t["date"], t["action"], round(t["price"], 4))
        if k in g:
            m = g[k]
            m["shares"] += t["shares"]; m["value"] += t["value"]; m["parts"] += 1
            if t.get("owned_after") and m.get("owned_after") is not None:
                m["owned_after"] += t["owned_after"]
        else:
            g[k] = {**t, "parts": 1}
    # the same purchase is often reported by several related filers (a person, their trust, their company):
    # identical ticker, date, shares and price = one trade, listed once
    j = {}
    for t in g.values():
        k = (t["ticker"], t["date"], t["action"], round(t["shares"]), round(t["price"], 4))
        if k in j:
            j[k].setdefault("also", []).append(t["insider"])
        else:
            j[k] = t
    return list(j.values())


def insider_feed(days=90) -> dict:
    store = _load(INS_FILE, {"trades": []})
    cut = str((datetime.now() - timedelta(days=days)).date())
    uniq = {}
    for t in store["trades"]:
        if t["date"] >= cut and t["value"] > 0 and (t["price"] <= 5000 or t["ticker"] in ("BRK.A", "BRK-A", "NVR", "SEB", "MKL", "AZO", "BKNG", "FCNCA", "WTM", "TPL")):
            uniq[(t["ticker"], t["insider"], t["date"], t["action"], round(t["shares"]), round(t["price"], 2))] = t
    tr = _merge_funds(_apply_checks(list(uniq.values())))
    # a big trade we could not check yet stays out of the "biggest" lists until verified
    tr = [t for t in tr if not (t.get("unchecked") and t["value"] >= 5_000_000)]
    buys = sorted([t for t in tr if t["action"] == "Buy"], key=lambda t: -t["value"])
    sells = sorted([t for t in tr if t["action"] == "Sell"], key=lambda t: -t["value"])
    # cluster buys: several different insiders buying the same company
    by = {}
    for t in buys:
        b = by.setdefault(t["ticker"], {"ticker": t["ticker"], "issuer": t["issuer"], "insiders": set(), "value": 0, "last": ""})
        b["insiders"].add(t["insider"]); b["value"] += t["value"]; b["last"] = max(b["last"], t["date"])
    clusters = sorted([{**b, "insiders": sorted(b["insiders"])} for b in by.values() if len(b["insiders"]) >= 2], key=lambda b: -b["value"])
    return {"buys": buys[:150], "sells": sells[:100], "clusters": clusters[:30], "days": len(store.get("days_done", [])),
            "count_filings": len(store.get("filings", {})), "status": status["insiders"]}


# ======================= Congress (House PTRs) =======================
AMT = r"(?:\$[\d,]+\s*-\s*\$[\d,]+|Over \$[\d,]+|\$[\d,]+)"
ROW = re.compile(r"(?:^|\s)(?:(SP|JT|DC)\s+)?(.{2,120}?)\s*\(([A-Z][A-Z0-9.\-]{0,6})\)\s*\[([A-Z]{2})\]\s*"
                 r"(P|S \(partial\)|S|E)\s+(\d{1,2}/\d{1,2}/\d{4})\s+(\d{1,2}/\d{1,2}/\d{4})\s+(" + AMT + ")")


def _amount_mid(a: str):
    nums = [int(x.replace(",", "")) for x in re.findall(r"\$([\d,]+)", a)]
    if not nums:
        return None
    return (nums[0] + nums[1]) / 2 if len(nums) > 1 else nums[0] * (1.5 if a.startswith("Over") else 1)


_names = None


def _sec_name(tk):
    global _names
    if _names is None:
        try:
            from . import edgar
            _names = {r["ticker"]: r["title"] for r in edgar._cached_get(edgar.TICKERS_URL, "sec_tickers.json").values()}
        except Exception:
            _names = {}
    n = _names.get(tk)
    return n.title() if n and n.isupper() else n


def parse_ptr_text(text: str) -> list[dict]:
    flat = re.sub(r"\s+", " ", text.replace("\x00", " "))
    out = []
    for m in ROW.finditer(flat):
        owner, asset, tk, kind, typ, tdate, ndate, amt = m.groups()
        if kind not in ("ST", "OP", "EF", "OT"):
            continue
        d = datetime.strptime(tdate, "%m/%d/%Y")
        own = list(re.finditer(r"(?:^|\s)(SP|JT|DC)\s", asset))
        if own:  # owner code sits right before the asset name
            owner, asset = own[-1].group(1), asset[own[-1].end():]
        else:
            asset = re.split(r"\$200\?|\$[\d,]+|\d{1,2}/\d{1,2}/\d{4}|: ", asset)[-1]
        out.append({"ticker": tk, "asset": _sec_name(tk) or asset.strip(" -:")[-70:], "owner": {"SP": "Spouse", "JT": "Joint", "DC": "Child"}.get(owner, "Self"), "kind": kind,
                    "action": "Buy" if typ == "P" else "Sell" if typ.startswith("S") else "Exchange",
                    "partial": typ == "S (partial)", "date": d.strftime("%Y-%m-%d"),
                    "notified": datetime.strptime(ndate, "%m/%d/%Y").strftime("%Y-%m-%d"),
                    "amount": amt.replace("  ", " "), "amount_mid": _amount_mid(amt)})
    return out


def _house_index(year: int, c: httpx.Client) -> list[dict]:
    z = zipfile.ZipFile(io.BytesIO(c.get(f"https://disclosures-clerk.house.gov/public_disc/financial-pdfs/{year}FD.zip").content))
    x = z.read(f"{year}FD.xml").decode("utf-8-sig", "ignore")
    rows = []
    for mem in re.findall(r"<Member>(.*?)</Member>", x, re.S):
        g = lambda tag: (re.search(f"<{tag}>(.*?)</{tag}>", mem, re.S) or [None, ""])[1].strip()
        if g("FilingType") != "P":
            continue
        rows.append({"doc": g("DocID"), "year": year, "first": g("First"), "last": g("Last"), "prefix": g("Prefix"),
                     "suffix": g("Suffix"), "district": g("StateDst"),
                     "filed": datetime.strptime(g("FilingDate"), "%m/%d/%Y").strftime("%Y-%m-%d")})
    return rows


def refresh_congress(years=None):
    st = status["congress"]
    if st["running"]:
        return
    st["running"] = True
    try:
        from pypdf import PdfReader
        years = years or [datetime.now().year - 1, datetime.now().year]
        store = _load(CONG_FILE, {"filings": {}, "trades": []})
        with httpx.Client(timeout=40, follow_redirects=True, headers={"User-Agent": "Mozilla/5.0 (personal research)"}) as c:
            idx = []
            for y in years:
                st["msg"] = f"Reading House filing index {y}"
                idx += _house_index(y, c)
            todo = [r for r in idx if r["doc"] not in store["filings"]]
            for i, r in enumerate(sorted(todo, key=lambda r: r["filed"], reverse=True)):
                st["msg"] = f"Reading House trade reports {i + 1}/{len(todo)}"
                name = " ".join(x for x in (r["first"], r["last"], r["suffix"]) if x)
                trades = []
                try:
                    pdf = PTR_DIR / f"{r['doc']}.pdf"
                    if not pdf.exists():
                        resp = c.get(f"https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{r['year']}/{r['doc']}.pdf")
                        if resp.status_code != 200 or not resp.content.startswith(b"%PDF"):
                            store["filings"][r["doc"]] = {"name": name, "filed": r["filed"], "scanned": True}
                            continue
                        pdf.write_bytes(resp.content)
                        time.sleep(0.25)
                    text = "\n".join((p.extract_text() or "") for p in PdfReader(str(pdf)).pages)
                    trades = parse_ptr_text(text)
                except Exception:
                    trades = []
                for t in trades:
                    t.update({"politician": name, "district": r["district"], "chamber": "House", "filed": r["filed"], "doc": r["doc"],
                              "url": f"https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/{r['year']}/{r['doc']}.pdf"})
                store["trades"].extend(trades)
                store["filings"][r["doc"]] = {"name": name, "filed": r["filed"], "n": len(trades), "scanned": not trades}
                if i % 25 == 0:
                    with _lock:
                        _save(CONG_FILE, store)
        with _lock:
            _save(CONG_FILE, store)
        st["updated"] = datetime.now().strftime("%Y-%m-%d %H:%M")
        st["msg"] = f"Up to date: {len(store['trades'])} trades from {len(store['filings'])} House reports"
    except Exception as e:
        st["msg"] = f"House disclosure error: {e}"
    finally:
        st["running"] = False


def congress(ticker: str | None = None, politician: str | None = None) -> dict:
    store = _load(CONG_FILE, {"trades": [], "filings": {}})
    tr = store["trades"]
    if ticker:
        tr = [t for t in tr if t["ticker"] == ticker.upper()]
    if politician:
        tr = [t for t in tr if t["politician"].lower() == politician.lower()]
    tr = sorted(tr, key=lambda t: (t["filed"], t["date"]), reverse=True)
    cut = str((datetime.now() - timedelta(days=365)).date())
    year = [t for t in tr if t["date"] >= cut]
    people = {}
    for t in store["trades"]:
        p = people.setdefault(t["politician"], {"name": t["politician"], "district": t["district"], "trades": 0, "buys": 0, "sells": 0,
                                                "last_filed": "", "volume": 0, "tickers": {}})
        p["trades"] += 1; p["buys"] += t["action"] == "Buy"; p["sells"] += t["action"] == "Sell"
        p["last_filed"] = max(p["last_filed"], t["filed"]); p["volume"] += t["amount_mid"] or 0
        p["tickers"][t["ticker"]] = p["tickers"].get(t["ticker"], 0) + 1
    plist = sorted(people.values(), key=lambda p: p["last_filed"], reverse=True)
    for p in plist:
        p["top"] = [k for k, _ in sorted(p["tickers"].items(), key=lambda kv: -kv[1])[:5]]
        del p["tickers"]
    hot = {}
    for t in year:
        h = hot.setdefault(t["ticker"], {"ticker": t["ticker"], "asset": t["asset"], "buys": 0, "sells": 0, "people": set()})
        h["buys"] += t["action"] == "Buy"; h["sells"] += t["action"] == "Sell"; h["people"].add(t["politician"])
    hot = sorted([{**h, "people": len(h["people"])} for h in hot.values()], key=lambda h: -(h["buys"] + h["sells"]))
    return {"trades": tr[:300], "buys_12m": sum(t["action"] == "Buy" for t in year), "sells_12m": sum(t["action"] == "Sell" for t in year),
            "politicians": plist if not ticker else [], "hot": hot[:40] if not ticker else [],
            "reports": len(store["filings"]), "scanned_reports": sum(1 for f in store["filings"].values() if f.get("scanned")),
            "status": status["congress"]}


def start_background():
    """Refresh both stores after start-up and then every hour (insiders) / 6 hours (Congress)."""
    def ins_loop():
        while True:
            try:
                refresh_insiders(max_days=10)
            except Exception:
                pass
            time.sleep(3600)

    def cong_loop():
        while True:
            try:
                refresh_congress()
            except Exception:
                pass
            time.sleep(6 * 3600)
    threading.Thread(target=ins_loop, daemon=True).start()
    threading.Thread(target=cong_loop, daemon=True).start()
