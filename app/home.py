"""Home: the morning paper about the names you own."""
import hashlib
import json
from datetime import datetime, timedelta

from . import ai, config, desk, smartmoney


def _pct(v):
    return None if v is None else f"{v * 100:+.1f}%"


def home() -> dict:
    wl = desk.watchlist()
    names = desk.names_brief(wl) if wl else []
    today = datetime.now().date()
    upcoming = sorted([{"ticker": n["ticker"], "name": n["name"], "date": n["earnings_date"]} for n in names
                       if n.get("earnings_date") and today <= datetime.strptime(n["earnings_date"], "%Y-%m-%d").date() <= today + timedelta(days=30)],
                      key=lambda x: x["date"])
    recent_earn = [{"ticker": n["ticker"], "name": n["name"], **n["flow"]} for n in names
                   if n.get("flow") and n["flow"].get("period_end") and
                   (today - datetime.strptime(n["flow"]["period_end"], "%Y-%m-%d").date()).days <= 75]
    feed = smartmoney.insider_feed(90)
    ins = [t for t in feed["buys"] + feed["sells"] if t["ticker"] in wl]
    cong = smartmoney.congress()
    cong_names = [t for t in cong["trades"] if t["ticker"] in wl][:20]
    return {"date": today.strftime("%A %d %B %Y"), "watchlist": wl, "market": desk.market(), "names": names,
            "upcoming": upcoming, "recent_earnings": recent_earn, "insiders": sorted(ins, key=lambda t: t["date"], reverse=True)[:20],
            "congress": cong_names, "insider_top": feed["buys"][:8], "congress_latest": cong["trades"][:8]}


def _us_session():
    from zoneinfo import ZoneInfo
    ny = datetime.now(ZoneInfo("America/New_York"))
    if ny.weekday() >= 5:
        return f"weekend in New York ({ny:%A %H:%M} ET), US markets closed"
    mins = ny.hour * 60 + ny.minute
    st = "before the US open" if mins < 570 else "US market open (trading in progress)" if mins < 960 else "after the US close"
    return f"{ny:%A %H:%M} ET, {st}"


def _paper_input(h: dict) -> dict:
    vix = next((m for m in h["market"] if m["ticker"] == "^VIX"), None)
    return {
        "time_now": _us_session(),
        "volatility": None if not vix else f"VIX {vix['price']:.1f} ({'high' if vix['price'] >= 30 else 'elevated' if vix['price'] >= 20 else 'normal' if vix['price'] >= 15 else 'low'})",
        "market": [{"name": m["name"], "move_1d": _pct(m.get("chg1d")), "level": round(m["price"], 2)} for m in h["market"]],
        "my_names": [{"ticker": n["ticker"], "name": n["name"], "move_1d": _pct(n.get("chg1d")), "move_5d": _pct(n.get("chg5d")),
                      "move_1m": _pct(n.get("chg1m")), "next_earnings": n.get("earnings_date"), "quality_score": n.get("score"),
                      "headlines": [x["title"] + (f" ({x['source']})" if x.get("source") else "") for x in n.get("news", [])[:4]]}
                     for n in h["names"]],
        "recent_earnings": [{"ticker": e["ticker"], "quarter_end": e["period_end"], "revenue_m": e["revenue"], "revenue_yoy": _pct(e.get("revenue_yoy")),
                             "net_income_m": e["net_income"], "net_income_yoy": _pct(e.get("net_income_yoy"))} for e in h["recent_earnings"]],
        "insider_trades_in_my_names": h["insiders"][:10], "congress_trades_in_my_names": h["congress"][:10],
        "upcoming_earnings": h["upcoming"],
    }


def paper(fresh=False) -> dict:
    h = home()
    if not h["watchlist"]:
        return {"home": h, "paper": None}
    demo = config.CACHE / "paper_demo.json"
    if config.DEMO and demo.exists():  # public demo: the front page written when the snapshot was made
        return {"home": h, "paper": json.loads(demo.read_text(encoding="utf-8"))}
    key =hashlib.md5((datetime.now().strftime("%Y-%m-%d") + ",".join(h["watchlist"])).encode()).hexdigest()[:10]
    p = config.CACHE / f"paper_{key}.json"
    if p.exists() and not fresh:
        return {"home": h, "paper": json.loads(p.read_text(encoding="utf-8"))}
    try:
        data, model = ai.paper(_paper_input(h))
        data["model"] = model
        data["written"] = datetime.now().strftime("%H:%M")
        p.write_text(json.dumps(data), encoding="utf-8")
    except ai.AIError as e:
        data = _fallback(h, str(e))
    return {"home": h, "paper": data}


def _fallback(h, why):
    ns = sorted([n for n in h["names"] if n.get("chg1d") is not None], key=lambda n: -abs(n["chg1d"]))
    top = ns[0] if ns else None
    return {"headline": f"{top['name']} {'rises' if top['chg1d'] > 0 else 'falls'} {abs(top['chg1d']) * 100:.1f}%" if top else "Your names today",
            "mood": "", "lead": [f"Written without AI ({why[:80]})."],
            "names": [{"ticker": n["ticker"], "line": f"{_pct(n.get('chg1d'))} on the day, {_pct(n.get('chg1m'))} over a month."
                       + (f" Latest: {n['news'][0]['title']}" if n.get("news") else "")} for n in ns],
            "watch": [f"{u['ticker']} reports {u['date']}" for u in h["upcoming"][:3]], "model": None}
