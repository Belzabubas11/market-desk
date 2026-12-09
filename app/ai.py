"""Google Gemini (free tier) for reading the report and writing short insights.
Docs: https://ai.google.dev/gemini-api/docs/generate-content/document-processing"""
import json
import re
from pathlib import Path

from pydantic import BaseModel, Field

from . import config


class AIError(Exception):
    pass


# ---------- schemas (all money in MILLIONS of the report currency) ----------
class Figures(BaseModel):
    revenue: float | None = None
    gross_profit: float | None = None
    operating_income: float | None = None
    net_income: float | None = None
    eps_diluted: float | None = None
    operating_cash_flow: float | None = None
    capex: float | None = Field(None, description="positive number = cash spent")
    cash_and_equivalents: float | None = None
    total_debt: float | None = None
    total_assets: float | None = None
    total_equity: float | None = None


class HistoryPoint(BaseModel):
    period_label: str
    period_end: str = Field(description="YYYY-MM-DD")
    period_months: int
    revenue: float | None = None
    operating_income: float | None = None
    net_income: float | None = None
    operating_cash_flow: float | None = None
    capex: float | None = None


class Segment(BaseModel):
    name: str
    kind: str = Field(description="'business' or 'geography'")
    revenue_current: float | None = None
    revenue_prior: float | None = None
    operating_income_current: float | None = None


class Peer(BaseModel):
    name: str
    ticker: str = Field(description="Yahoo Finance ticker, e.g. WMT, MSFT, IGN1L.VS, SAP.DE")
    why: str = Field(description="max 6 words")


class Extraction(BaseModel):
    company_name: str
    ticker: str = Field(description="Yahoo Finance ticker of the company, '' if private")
    country: str
    is_us_sec_filer: bool
    industry: str
    currency: str = Field(description="ISO code, e.g. USD, EUR")
    report_type: str = Field(description="10-Q, 10-K, annual report, interim report, other")
    period_label: str = Field(description="e.g. 'Q3 2026' or 'FY2025'")
    period_end: str = Field(description="YYYY-MM-DD")
    period_months: int
    current: Figures
    prior_year_same_period: Figures
    history: list[HistoryPoint] = Field(description="every distinct period with figures in the report, incl. multi-year summaries")
    segments: list[Segment]
    guidance: list[str] = Field(description="max 3 items, max 12 words each, numbers kept")
    peers: list[Peer] = Field(description="3-5 main listed competitors, largest first")


class Point(BaseModel):
    text: str = Field(description="max 10 words, include the number")
    category: str = Field(description="growth|profitability|cash|balance_sheet|valuation|competition|risk")
    weight: int = Field(description="1-3 importance")


class OutlookItem(BaseModel):
    factor: str = Field(description="max 4 words")
    direction: str = Field(description="up|down|flat")
    horizon: str = Field(description="near|long")


class Insights(BaseModel):
    quarter_verdict: str = Field(description="LATEST QUARTER only, max 14 words")
    quarter_good: list[Point] = Field(description="latest quarter vs prior quarter and same quarter last year")
    quarter_bad: list[Point] = Field(description="latest quarter vs prior quarter and same quarter last year")
    verdict: str = Field(description="FULL YEAR (trailing 12 months) view, max 14 words")
    sentiment: int = Field(description="-2 very negative .. +2 very positive")
    good: list[Point] = Field(description="full year / trailing 12 months view")
    bad: list[Point] = Field(description="full year / trailing 12 months view")
    outlook: list[OutlookItem]
    moat_score: int = Field(description="0-10 competitive position strength")
    moat_label: str = Field(description="max 5 words")


class PeerList(BaseModel):
    industry: str
    peers: list[Peer]


# ---------- client + model choice ----------
def _client():
    key = config.load()["gemini_api_key"]
    if not key:
        raise AIError("No Gemini API key. Open Settings and paste a free key from https://aistudio.google.com/apikey")
    from google import genai
    from google.genai import types
    # 90 s per call and no SDK-internal retries: an overloaded/rate-limited model fails fast
    # and _generate() moves straight on to the next model.
    return genai.Client(api_key=key, http_options=types.HttpOptions(
        timeout=90_000, retry_options=types.HttpRetryOptions(attempts=1)))


_models_cache: list[str] | None = None


def candidate_models(client) -> list[str]:
    """Pick free-tier-friendly Flash models automatically, newest first, Lite as fallback."""
    global _models_cache
    forced = config.load()["gemini_model"]
    if _models_cache is None:
        names = []
        try:
            for m in client.models.list():
                n = m.name.replace("models/", "")
                actions = getattr(m, "supported_actions", None) or []
                if actions and "generateContent" not in actions:
                    continue
                if not re.match(r"gemini-[\d.]+-flash(-lite)?(-preview.*|-\d+)?$", n) and n not in (
                        "gemini-flash-latest", "gemini-flash-lite-latest"):
                    continue
                names.append(n)
        except Exception:
            names = []

        def rank(n):
            v = re.search(r"gemini-(\d+(?:\.\d+)*)", n)
            ver = [-int(x) for x in v.group(1).split(".")] if v else [1]
            return ("lite" in n, "preview" in n, ver)
        _models_cache = sorted(set(names), key=rank)[:6] or ["gemini-flash-latest", "gemini-flash-lite-latest"]
    return ([forced] if forced else []) + [m for m in _models_cache if m != forced]


COOLDOWN_S = 600
_STATE = config.CACHE / "gemini_state.json"  # survives restarts: cooldowns + last model that worked


def _load_state():
    try:
        return json.loads(_STATE.read_text(encoding="utf-8"))
    except Exception:
        return {"cooldown": {}, "last_good": None}


_state = _load_state()
_cooldown: dict[str, float] = _state.setdefault("cooldown", {})  # model -> skip until (overloaded / rate-limited)


def _save_state(last_good=None):
    if last_good:
        _state["last_good"] = last_good
    try:
        _STATE.write_text(json.dumps(_state), encoding="utf-8")
    except Exception:
        pass


def _generate(contents, schema, timeout_s: int = 45):
    import time
    from google.genai import types, errors
    client = _client()
    contents = contents(client) if callable(contents) else contents  # e.g. upload the PDF once
    models = candidate_models(client)
    now = time.time()
    lg = _state.get("last_good")
    if lg in models:  # the model that answered last time goes first
        models = [lg] + [m for m in models if m != lg]
    ready = [m for m in models if _cooldown.get(m, 0) <= now]
    models = ready + [m for m in models if m not in ready]  # cooled-down models only as last resort
    last = None
    for model in models:
        try:
            resp = client.models.generate_content(
                model=model,
                contents=contents,
                config=types.GenerateContentConfig(
                    **({"response_mime_type": "application/json", "response_schema": schema} if schema else {}),
                    temperature=0.1 if schema else 0.3,
                    http_options=types.HttpOptions(timeout=timeout_s * 1000,
                                                   retry_options=types.HttpRetryOptions(attempts=1)),
                ),
            )
            if schema is None:
                if not resp.text:
                    raise ValueError("empty answer")
                _cooldown.pop(model, None)
                _save_state(model)
                return resp.text.strip(), model
            data = resp.parsed.model_dump() if resp.parsed is not None else json.loads(resp.text)
            _cooldown.pop(model, None)
            _save_state(model)
            return data, model
        except errors.APIError as e:  # 429 quota, 404 model gone, 503/504 overloaded -> next model
            last = e
            code = getattr(e, "code", None)
            if code in (400, 401, 403) and "API key" in str(e):
                raise AIError("Gemini rejected the API key. Check it in Settings.") from e
            if code in (404, 429, 500, 503, 504):
                _cooldown[model] = time.time() + (COOLDOWN_S * 6 if code == 404 else COOLDOWN_S)
                _save_state()
            continue
        except Exception as e:  # timeouts, bad JSON
            last = e
            _cooldown[model] = time.time() + COOLDOWN_S
            _save_state()
            continue
    raise AIError(f"All Gemini models failed (free quota may be used up for today). Last error: {last}")


EXTRACT_PROMPT = """You are a meticulous equity analyst. Read this financial report and fill the schema.
Rules:
- All money values in MILLIONS of the report currency (convert thousands/billions). EPS in currency per share.
- 'current' = the main period of the report; 'prior_year_same_period' = same period one year earlier.
- For a quarterly report use the 3-month figures, not year-to-date.
- capex = cash paid for property, plant & equipment (positive number).
- total_debt = short + long-term borrowings (exclude operating leases if shown separately).
- Use null when a value is genuinely not in the report. Never invent numbers.
- peers: 3-5 main LISTED competitors with valid Yahoo Finance tickers (use exchange suffix for non-US)."""


def _file_part(path: Path):
    """PDF goes through Gemini's File API; HTML/TXT (e.g. SEC .htm filings) is sent as plain text."""
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        return lambda client: [client.files.upload(file=str(path)), EXTRACT_PROMPT]
    raw = path.read_text(encoding="utf-8", errors="ignore")
    if suffix in (".htm", ".html", ".xhtml", ".xml"):
        from bs4 import BeautifulSoup
        raw = BeautifulSoup(raw, "html.parser").get_text("\n")
        raw = re.sub(r"\n\s*\n+", "\n", raw)
    return [raw[:1_500_000], EXTRACT_PROMPT]


def extract(path: Path) -> tuple[dict, str]:
    return _generate(_file_part(path), Extraction, timeout_s=150)


def suggest_peers(company: str, ticker: str) -> tuple[dict, str]:
    prompt = (f"Company: {company} (ticker {ticker}). Return its industry and 3-5 main LISTED competitors, "
              "largest first, with valid Yahoo Finance tickers.")
    return _generate([prompt], PeerList)


INSIGHT_PROMPT = """You are a blunt senior equity analyst. Using ONLY the data below, judge the company.
Be concrete, numeric, very short. No fluff. Max 5 good, max 5 bad, max 6 outlook items.
Give TWO views: quarter_* = only the latest quarter (data in 'latest_quarter': QoQ and YoY changes),
and verdict/good/bad = the full year (trailing 12 months, data in 'metrics').
Compare against the peers where useful. Describe the business, never the stock as an investment:
do NOT say buy, sell, hold, "compelling investment" or give price targets.
Write money human-style with currency and unit ($74B, $850M), percentages rounded (46%). Data (money in millions):
"""


def insights(summary: dict) -> tuple[dict, str]:
    return _generate([INSIGHT_PROMPT + json.dumps(summary, default=str)[:60_000]], Insights)


CHAT_PROMPT = """You are a sharp senior equity analyst inside a personal dashboard. Answer the user's question
using the company data below (money in millions of USD unless a currency is given) plus well-known public facts.
Rules: answer in 2-6 short lines or bullets, lead with the number, write money as $74B / $850M, percentages rounded.
If the data cannot answer it, say so plainly. Never give buy/sell/hold advice or price targets.
Reply in the language the user writes in.

COMPANY DATA:
"""


def chat(context: dict, messages: list[dict]) -> tuple[str, str]:
    convo = "\n".join(f"{'USER' if m.get('role') == 'user' else 'ANALYST'}: {str(m.get('text', ''))[:2000]}"
                      for m in messages[-10:])
    prompt = (CHAT_PROMPT + json.dumps(context, default=str)[:80_000]
              + "\n\nCONVERSATION:\n" + convo + "\nANALYST:")
    return _generate([prompt], None, timeout_s=30)


# ---------- morning paper (Home) ----------
class NameLine(BaseModel):
    ticker: str
    line: str = Field(description="what happened to this name and why it matters, max 35 words, plain English, numbers kept")


class Paper(BaseModel):
    headline: str = Field(description="front-page headline about the reader's names, max 14 words, newspaper style")
    mood: str = Field(description="one-line market mood, max 9 words, e.g. 'Markets cautious, volatility low'")
    lead: list[str] = Field(description="2-3 short paragraphs (max 70 words each) explaining what moved the reader's names and why")
    names: list[NameLine]
    watch: list[str] = Field(description="max 3 things to watch this week (earnings dates, data), max 14 words each")


PAPER_PROMPT = """You are Market Desk, writing a reader's private morning paper about the stocks they own.
Today is {today}. Respect 'time_now' (say 'so far today' while the market is open; never say 'morning' if it is not) and the given volatility label. Use ONLY the data below: price moves, headlines, earnings dates, insider and Congress trades.
Style: a calm, sharp newspaper. Plain English, short sentences, lead with what moved and why (use headlines as the 'why';
if there is no clear reason, say there was no company news). Money as $74B / $850M, percentages rounded to 1 decimal.
Never give buy/sell/hold advice or price targets. Data:
"""


def paper(data: dict) -> tuple[dict, str]:
    from datetime import date
    return _generate([PAPER_PROMPT.format(today=date.today().strftime("%A %d %B %Y")) + json.dumps(data, default=str)[:50_000]], Paper,
                     timeout_s=60)
