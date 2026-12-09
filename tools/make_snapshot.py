"""Build snapshot/ : the data the public demo starts from (run on your PC, then commit snapshot/).

    .venv\\Scripts\\python.exe tools\\make_snapshot.py

Warms the demo watchlist (cards, quotes, morning paper) with live data, then copies only shareable,
regenerable data: saved analyses, insider + Congress trades, screener scores, market caches.
Never copies data/config.json (your keys), uploads, or the big raw-filing caches.
"""
import json
import shutil
import sys
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from app import config, desk, home  # noqa: E402

DEMO_WATCHLIST = ["NVDA", "MSFT", "AAPL", "AMD", "INTC", "PLTR"]
OUT = ROOT / "snapshot"
SHIP_CACHE = ["insider_price_check.json", "congress.json", "screener_rows.json", "universe.json", "market.json",
              "metals.json", "sec_tickers.json"]


def main():
    # 1. warm the demo watchlist with live data (cards, quotes, paper)
    saved = desk.watchlist()
    try:
        desk.set_watchlist(DEMO_WATCHLIST)
        for t in DEMO_WATCHLIST:
            print("card", t)
            desk.card(t)
        print("home + paper")
        res = home.paper()
        if res.get("paper"):
            (config.CACHE / "paper_demo.json").write_text(json.dumps(res["paper"]), encoding="utf-8")
    finally:
        desk.set_watchlist(saved)

    # 2. copy shareable data
    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "cache").mkdir(parents=True)
    (OUT / "analyses").mkdir()
    for f in config.ANALYSES.glob("*.json"):
        shutil.copy2(f, OUT / "analyses" / f.name)
    for name in SHIP_CACHE:
        if (config.CACHE / name).exists():
            shutil.copy2(config.CACHE / name, OUT / "cache" / name)
    for pat in ("card_*.json", "quotes_*.json", "paper_demo.json"):
        for f in config.CACHE.glob(pat):
            shutil.copy2(f, OUT / "cache" / f.name)
    # insider store: last 120 days only, without the crawler's bookkeeping
    ins = json.loads((config.CACHE / "insider_feed.json").read_text(encoding="utf-8"))
    cut = str((datetime.now() - timedelta(days=120)).date())
    ins = {"trades": [t for t in ins["trades"] if t["date"] >= cut], "days_done": ins.get("days_done", []), "filings": {}}
    (OUT / "cache" / "insider_feed.json").write_text(json.dumps(ins), encoding="utf-8")
    (OUT / "watchlist.json").write_text(json.dumps(DEMO_WATCHLIST), encoding="utf-8")
    (OUT / "SNAPSHOT_DATE").write_text(datetime.now().strftime("%d %b %Y"), encoding="utf-8")

    assert not (OUT / "config.json").exists()
    size = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1e6
    print(f"snapshot/ ready: {sum(1 for _ in OUT.rglob('*.json'))} files, {size:.1f} MB")


if __name__ == "__main__":
    main()
