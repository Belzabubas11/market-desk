import re
import uuid
from pathlib import Path

import shutil
import time
from collections import defaultdict
from datetime import date

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import ai, analysis, config, desk, edgar, home, screener, smartmoney, stock

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"
STOCK_WEB = ROOT / "stock_analyser" / "web"
ALLOWED = {".pdf", ".htm", ".html", ".xhtml", ".txt"}
app = FastAPI(title="Financial Statements Reader")
app.include_router(stock.router)


SNAPSHOT = ROOT / "snapshot"


@app.on_event("startup")
def _background():
    if config.DEMO:
        # public demo: start from the shipped data snapshot; no heavy crawling on a small free server
        if SNAPSHOT.exists():
            for f in SNAPSHOT.rglob("*"):
                if f.is_file():
                    dst = config.DATA / f.relative_to(SNAPSHOT)
                    if not dst.exists():
                        dst.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(f, dst)
        return
    smartmoney.start_background()
    screener.start_background()


# ---------- demo guards: read-only, and AI calls rationed per visitor ----------
BLOCKED_IN_DEMO = {("POST", "/api/settings"), ("POST", "/api/watchlist"), ("POST", "/api/screener/refresh")}
AI_LIMITS = {"/api/analyze": (3, 30), "/api/chat": (15, 300)}   # (per visitor per day, whole site per day)
_ai_use: dict = defaultdict(int)


def _visitor(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    return (fwd.split(",")[0].strip() if fwd else (request.client.host if request.client else "?"))


@app.middleware("http")
async def demo_guard(request: Request, call_next):
    if config.DEMO:
        path, method = request.url.path, request.method
        if (method, path) in BLOCKED_IN_DEMO or (method == "DELETE" and path.startswith("/api/")):
            return JSONResponse({"detail": "This is the read-only public demo. Run Market Desk on your own PC to change this."}, 403)
        if method == "POST" and path in AI_LIMITS:
            if not config.load()["gemini_api_key"]:
                return JSONResponse({"detail": "AI is switched off in this public demo. Open one of the saved reports, or run Market Desk locally with your own free Gemini key."}, 403)
            per, total = AI_LIMITS[path]
            day = date.today().isoformat()
            k_ip, k_all = (day, path, _visitor(request)), (day, path, "*")
            if _ai_use[k_ip] >= per or _ai_use[k_all] >= total:
                return JSONResponse({"detail": f"Demo limit reached for today ({per} per visitor). The saved reports still work."}, 429)
            _ai_use[k_ip] += 1
            _ai_use[k_all] += 1
        if request.query_params.get("fresh") in ("1", "true", "True"):
            # no forced refreshes on the shared server
            q = [(k, v) for k, v in request.query_params.multi_items() if k != "fresh"]
            request.scope["query_string"] = "&".join(f"{k}={v}" for k, v in q).encode()
    return await call_next(request)


@app.get("/api/demo")
def demo_info():
    snap = SNAPSHOT / "SNAPSHOT_DATE"
    import os
    return {"demo": config.DEMO, "ai": bool(config.load()["gemini_api_key"]), "repo": os.environ.get("MD_REPO_URL", ""),
            "snapshot": snap.read_text(encoding="utf-8").strip() if config.DEMO and snap.exists() else None}


@app.middleware("http")
async def no_cache(request, call_next):
    """Local app: always serve the latest HTML/CSS/JS (avoids stale designs after updates)."""
    resp = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith(("/static", "/stock")):
        resp.headers["Cache-Control"] = "no-store"
    return resp


def _save(upload: UploadFile) -> Path:
    suffix = Path(upload.filename or "").suffix.lower()
    if suffix not in ALLOWED:
        raise HTTPException(400, f"Unsupported file type {suffix}. Use PDF or HTML.")
    if config.DEMO and (upload.size or 0) > 15 * 1024 * 1024:
        raise HTTPException(400, "Demo accepts files up to 15 MB.")
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", Path(upload.filename).stem)[:60]
    path = config.UPLOADS / f"{uuid.uuid4().hex[:6]}_{safe}{suffix}"
    path.write_bytes(upload.file.read())
    return path


@app.post("/api/analyze")
def analyze(file: UploadFile | None = File(None), ticker: str = Form(""), peers: str = Form(""),
            peer_files: list[UploadFile] | None = File(None)):
    main_path = _save(file) if file and file.filename else None
    peer_paths = [_save(p) for p in (peer_files or []) if p and p.filename]
    peer_list = [p for p in re.split(r"[,\s]+", peers) if p] or None
    try:
        return analysis.run(main_path, ticker.strip() or None, peer_list, peer_paths)
    except (ai.AIError, ValueError) as e:
        raise HTTPException(400, str(e))


@app.get("/api/search")
def search(q: str = ""):
    """Every NYSE/Nasdaq company (SEC list) + any other exchange via Yahoo search (LSE, Seoul, Tokyo...)."""
    q = q.strip()
    if len(q) < 1:
        return []
    out, seen = [], set()
    ql = q.lower()
    try:
        for row in edgar._cached_get(edgar.TICKERS_URL, "sec_tickers.json").values():
            t, name = row["ticker"], row["title"]
            if t.lower().startswith(ql) or ql in name.lower():
                score = 0 if t.lower() == ql else 1 if t.lower().startswith(ql) else 2
                out.append((score, {"ticker": t, "name": name, "exchange": "US (SEC)"}))
        out = [x for _, x in sorted(out, key=lambda x: (x[0], len(x[1]["ticker"])))[:8]]
        seen = {x["ticker"] for x in out}
    except Exception:
        out = []
    if len(q) >= 2:
        try:
            import yfinance as yf
            for h in yf.Search(q, max_results=10).quotes:
                if h.get("quoteType") == "EQUITY" and h.get("symbol") and h["symbol"] not in seen:
                    out.append({"ticker": h["symbol"], "name": h.get("longname") or h.get("shortname") or "",
                                "exchange": h.get("exchDisp") or h.get("exchange") or ""})
                    seen.add(h["symbol"])
        except Exception:
            pass
    return out[:15]


@app.get("/api/analyses")
def analyses():
    return analysis.list_saved()


@app.get("/api/analyses/{aid}")
def get_analysis(aid: str):
    d = analysis.load_saved(aid)
    if not d:
        raise HTTPException(404, "Not found")
    return d


@app.delete("/api/analyses/{aid}")
def delete_analysis(aid: str):
    if re.fullmatch(r"[0-9a-f]{10}", aid):
        (config.ANALYSES / f"{aid}.json").unlink(missing_ok=True)
    return {"ok": True}


@app.post("/api/chat")
def chat(payload: dict):
    d = analysis.load_saved(str(payload.get("id", "")))
    if not d:
        raise HTTPException(404, "Analysis not found")
    msgs = [m for m in payload.get("messages", []) if isinstance(m, dict)]
    if not msgs:
        raise HTTPException(400, "Empty question")
    ctx = {
        "company": d["company"], "listing": d.get("listing"), "report": d.get("report"),
        "metrics": {k: v for k, v in (d.get("metrics") or {}).items() if v is not None},
        "quarters": [{k: r.get(k) for k in ("label", "revenue", "revenue_yoy", "gross_margin", "op_margin", "net_income",
                                             "ocf", "capex", "fcf", "cash", "lt_debt")} for r in d.get("quarters", [])],
        "annual": [{k: r.get(k) for k in ("label", "revenue", "revenue_yoy", "op_margin", "net_income", "fcf", "capex",
                                           "buybacks", "dividends")} for r in d.get("annual", [])],
        "rating": d.get("rating"), "piotroski": d.get("piotroski"), "altman": d.get("altman"),
        "peers": [{"ticker": p.get("ticker"), "name": p.get("name"),
                   "metrics": {k: (p.get("metrics") or {}).get(k) for k in ("revenue", "revenue_growth", "op_margin",
                                                                             "fcf_margin", "pe", "net_cash", "market_cap")}}
                  for p in d.get("peers", [])],
        "insights": d.get("insights"),
    }
    try:
        answer, model = ai.chat(ctx, msgs)
    except ai.AIError as e:
        raise HTTPException(400, str(e))
    return {"answer": answer, "model": model}


@app.get("/api/settings")
def get_settings():
    c = config.load()
    k = c["gemini_api_key"]
    d = c.get("dart_api_key", "")
    return {"has_key": bool(k), "key_hint": f"…{k[-4:]}" if k else "", "gemini_model": c["gemini_model"],
            "sec_user_agent": c["sec_user_agent"], "has_dart": bool(d), "dart_hint": f"…{d[-4:]}" if d else ""}


@app.post("/api/settings")
def set_settings(payload: dict):
    upd = {k: v for k, v in payload.items() if k in ("gemini_api_key", "gemini_model", "sec_user_agent", "dart_api_key")}
    for k in ("gemini_api_key", "dart_api_key"):
        if not upd.get(k):
            upd.pop(k, None)  # blank field = keep existing key
    config.save(upd)
    ai._models_cache = None
    return get_settings()


# ---------------- Market Desk pages ----------------
@app.get("/api/card/{ticker}")
def card(ticker: str, fresh: bool = False):
    try:
        c = desk.card(ticker, fresh)
    except Exception as e:
        raise HTTPException(404, f"No data for {ticker}: {e}")
    c["congress"] = smartmoney.congress(ticker=ticker)
    return c


@app.get("/api/watchlist")
def get_watchlist():
    return desk.watchlist()


@app.post("/api/watchlist")
def post_watchlist(payload: dict):
    return desk.set_watchlist(payload.get("tickers", []))


@app.get("/api/home")
def get_home():
    return home.home()


@app.get("/api/paper")
def get_paper(fresh: bool = False):
    return home.paper(fresh)


@app.get("/api/market")
def get_market():
    return desk.market()


@app.get("/api/metals")
def get_metals():
    return desk.metals()


@app.get("/api/insiders")
def get_insiders(days: int = 90):
    return smartmoney.insider_feed(days)


@app.get("/api/congress")
def get_congress(ticker: str = "", politician: str = ""):
    return smartmoney.congress(ticker or None, politician or None)


@app.get("/api/screener")
def get_screener():
    return screener.table()


@app.post("/api/screener/refresh")
def refresh_screener():
    import threading
    threading.Thread(target=screener.refresh, daemon=True).start()
    return screener.status


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/stock")
def stock_root():
    return RedirectResponse("/stock/")


app.mount("/static", StaticFiles(directory=STATIC), name="static")
app.mount("/stock", StaticFiles(directory=STOCK_WEB, html=True), name="stock")
