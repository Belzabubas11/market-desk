"""Settings stored locally in data/config.json (never leaves your PC except the key sent to Google)."""
import json
import os
from pathlib import Path

# Public demo (MD_DEMO=1 on the host): read-only, keys only from the host's environment, never from config.json
DEMO = os.environ.get("MD_DEMO") == "1"

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ["MD_DATA"]) if os.environ.get("MD_DATA") else ROOT / "data"  # MD_DATA: the public-site builder's own folder
CACHE = DATA / "cache"
UPLOADS = DATA / "uploads"
ANALYSES = DATA / "analyses"
for d in (DATA, CACHE, UPLOADS, ANALYSES):
    d.mkdir(parents=True, exist_ok=True)

CONFIG_FILE = DATA / "config.json"

DEFAULTS = {
    "gemini_api_key": "",
    "gemini_model": "",  # empty = auto-pick best free Flash model
    "dart_api_key": "",  # optional, free: https://opendart.fss.or.kr (Korean companies, 5y quarterly)
    # SEC asks automated tools to identify themselves. Put your own name + email here in Settings.
    "sec_user_agent": "FinancialStatementsReader personal-use contact@example.com",
}


def load() -> dict:
    cfg = dict(DEFAULTS)
    if DEMO:
        cfg["gemini_api_key"] = os.environ.get("GEMINI_API_KEY", "")
        cfg["gemini_model"] = os.environ.get("GEMINI_MODEL", "")
        cfg["sec_user_agent"] = os.environ.get("SEC_USER_AGENT", cfg["sec_user_agent"])
        return cfg
    if CONFIG_FILE.exists():
        try:
            cfg.update(json.loads(CONFIG_FILE.read_text(encoding="utf-8")))
        except Exception:
            pass
    return cfg


def save(updates: dict) -> dict:
    cfg = load()
    for k, v in updates.items():
        if k in DEFAULTS and v is not None:
            cfg[k] = str(v).strip()
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


# yfinance keeps a small SQLite cache; keep ours inside the project so another app's copy can't corrupt it
try:
    import os as _os
    import yfinance as _yf
    _yfdir = Path(_os.environ.get("MD_YF_CACHE") or (CACHE / "yfinance"))
    _yfdir.mkdir(parents=True, exist_ok=True)
    _yf.set_tz_cache_location(str(_yfdir))
except Exception:
    pass
