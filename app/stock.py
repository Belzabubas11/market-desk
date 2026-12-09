"""Stock Analyser (price signals, earnings reactions, earnings calendar), served under /stock.
Same endpoints as the old standalone Flask app (Klaudas/app.py), now inside the Reader server."""
import threading
import time
import traceback
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse, Response

from stock_analyser import earnings_calendar, engine

router = APIRouter(prefix="/stock/api")
jobs: dict[str, dict] = {}


@router.post("/analyse")
def start(p: dict):
    job_id = uuid.uuid4().hex
    jobs[job_id] = {"status": "running", "steps": [], "result": None, "error": None}

    def work():
        job = jobs[job_id]
        try:
            job["result"] = engine.analyse(
                p["ticker"], float(p.get("drop", 20)), float(p.get("spike", 250)), p.get("base", "prev"),
                exit_rules=p.get("exit"), progress=lambda m: job["steps"].append(m))
            job["status"] = "done"
        except Exception as e:
            traceback.print_exc()
            job["error"] = str(e) or e.__class__.__name__
            job["status"] = "error"

    threading.Thread(target=work, daemon=True).start()
    return {"id": job_id}


@router.get("/job/{job_id}")
def job(job_id: str):
    j = jobs.get(job_id)
    if not j:
        return JSONResponse({"status": "error", "error": "Unknown job"}, 404)
    if j["status"] != "running":
        jobs.pop(job_id, None)
    return j


@router.get("/csv/{ticker}")
def csv(ticker: str):
    path = Path(engine.RESULTS_DIR) / f"{ticker.upper()}_analysis.csv"
    if not path.exists() or path.resolve().parent != Path(engine.RESULTS_DIR).resolve():
        raise HTTPException(404, "Not found")
    return FileResponse(path, filename=path.name)


@router.get("/earnings-calendar")
def earnings_cal(start: str = "", days: int = 1):
    start = start or time.strftime("%Y-%m-%d")
    n = max(1, min(14, days))
    try:
        return {"start": start, "days": earnings_calendar.days(start, n)}
    except Exception as e:
        traceback.print_exc()
        return JSONResponse({"error": str(e) or e.__class__.__name__}, 502)


@router.get("/earnings-times")
def earnings_times(date: str):
    try:
        return earnings_calendar.times_for(date)
    except Exception as e:
        traceback.print_exc()
        return JSONResponse({"error": str(e) or e.__class__.__name__}, 502)


@router.post("/ping")
def ping():  # old window heartbeat; the merged app does not auto-quit
    return Response(status_code=204)
