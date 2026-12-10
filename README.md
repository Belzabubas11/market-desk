# Market Desk: financial statements reader and equity research desk

A web app that turns public filings into an analyst-style view of a company: read a 10-Q / 10-K / annual report
(PDF or SEC .htm) or type any ticker, and get a research note, an adjustable DCF valuation, return drivers,
capital allocation, peer comparison and health scores. Around it: a scored stock screener, SEC insider trades,
U.S. House members' trades, metals and a price-signal tool. Free data sources only.

**Live site:** https://belzabubas11.github.io/market-desk/ (public edition: ~6,000 US companies, prices, scores and news rebuilt every hour by GitHub Actions)

## What it does

| Area | What you get |
|---|---|
| **Report reader** | Upload a filing or type a ticker. Five years of quarterly and annual statements (SEC XBRL, Yahoo for non-US), revenue/margin/cash-flow charts, the report vs the same period last year, AI good/bad points (Google Gemini) |
| **Research note** | One-screen summary: price, market cap, EV, P/E, EV/EBITDA, FCF yield, 3-year CAGR, ROIC, ROE, net cash, DCF value, the growth priced in, model confidence, bull and bear points, *Download PDF* |
| **DCF valuation** | 10-year free-cash-flow model with sliders (growth, FCF margin, WACC, terminal growth), WACC from CAPM, a WACC × terminal-growth sensitivity grid, and a **reverse DCF** that solves for the growth the market price implies |
| **Return drivers** | DuPont breakdown (net margin × asset turnover × leverage = ROE) and ROIC vs the cost of capital, by year |
| **Capital allocation & earnings quality** | Uses of operating cash (CapEx, buybacks, dividends), FCF ÷ net income, Sloan accruals ratio, dilution, R&D and CapEx intensity |
| **Health scores** | Piotroski F-score, Altman Z-score, a 5-pillar grade, a 100-point "Desk score" |
| **Screener** | Every NYSE / Nasdaq company filing with the SEC (~6,000, including small caps) in the public edition; about 900 US, European, UK and Canadian companies in the local app, scored on quality, growth, cash, stability, valuation, ownership and dividends; filters for smart money, theme and region |
| **Insider trades** | Every SEC Form 4 open-market buy and sell, parsed from EDGAR daily indexes. Prices are checked against market closes: filer typos (e.g. $203 entered for $0.203) are corrected or dropped, and multi-fund filings are merged |
| **Congress trades** | U.S. House Periodic Transaction Reports, parsed from the official PDFs; a page per member |
| **Home** | A daily "front page" about your watchlist, written by Gemini from real prices, news, earnings dates and insider activity |

## How it is built

- **Backend:** Python, FastAPI. Statement normalisation from SEC XBRL company facts (`app/edgar.py`), analysis pipeline (`app/analysis.py`), scoring (`app/score.py`), SEC Form 4 and House PTR parsers (`app/smartmoney.py`), screener (`app/screener.py`), Gemini calls with structured JSON output and model fallback (`app/ai.py`).
- **Frontend:** plain JavaScript and Chart.js, no build step. Hash router (`static/desk.js`), report renderer (`static/app.js`), valuation and quality analysis computed in the browser (`static/deep.js`).
- **Data handling:** caches with stale-copy fallback when a source rate-limits, throttled background jobs (SEC fair-access ≤ 10 requests/s), a price sanity check on filed insider prices.
- **Public edition (no server):** a scheduled GitHub Actions job (`.github/workflows/public-site.yml`) runs `tools/public/build_fund.py` (SEC XBRL *frames* API: one call returns a line item for every filer, so ~80 calls cover all companies) and `tools/public/build_site.py` (Yahoo bulk prices, Desk Score, news, insider and House feeds), then publishes static JSON + the same front end to GitHub Pages. `static/public.js` answers the app's `/api/*` calls from those files; each visitor's watchlist stays in their own browser.
- **Light / dark theme:** `static/theme-light.css`, switch with ◐.

## Methods (summary)

- **FCF** = operating cash flow − CapEx. **TTM** = last four quarters.
- **DCF:** growth for years 1–5 fades linearly to terminal growth by year 10; terminal value by the Gordon growth formula; equity = EV + net cash.
- **WACC:** CAPM (risk-free 4.3%, ERP 5%, β capped 0.5–2.0) with an after-tax cost of debt, market-cap and book-debt weights.
- **Reverse DCF:** bisection on the years 1–5 growth rate until DCF equity = market cap.
- **ROIC** = EBIT × (1 − 21%) ÷ (equity + debt − cash). **Accruals** = (NI − OCF) ÷ average assets (Sloan, 1996).
- **Scores:** Piotroski (2000), Altman (1968).

The full list is in the *Methodology & sources* panel at the end of every report. Nothing here is investment advice.

## Run it locally (Windows)

1. Install Python 3.10+.
2. Double-click `start.bat`. The first run installs everything, then the app opens at http://127.0.0.1:8790.
3. In ⚙ Settings, paste a free Gemini key ([aistudio.google.com/apikey](https://aistudio.google.com/apikey)) and your name + email as the SEC contact (SEC requires one for automated access).

Mac/Linux: `python -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/uvicorn app.main:app --port 8790`.

## Publish the public edition (free)

1. Push the repository to GitHub (`data/`, your keys and saved reports are git-ignored).
2. Repository → Settings → Pages → Source: **GitHub Actions**.
3. Settings → Secrets and variables → Actions → new secret `SEC_USER_AGENT` = `Your Name your@email` (SEC requires a contact).
4. Actions → *public-site* → Run workflow. After that it runs every hour by itself.

Sample reports shown in the public edition are the files in `samples/reports/`.

## Data sources (all free)

| What | Source |
|---|---|
| US fundamentals (5 years) | [SEC EDGAR XBRL company facts](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) |
| Insider trades | SEC EDGAR Form 4 daily indexes |
| Congress trades | [U.S. House Clerk financial disclosures](https://disclosures-clerk.house.gov/FinancialDisclosure) |
| Prices, non-US fundamentals, FX, news | Yahoo Finance via `yfinance` (unofficial, rate-limited) |
| Report reading and written insights | Google Gemini free tier |

## Limits

- Yahoo data is unofficial and rate-limited; non-US history is short (~5 quarters, 4 years). If Yahoo blocks the GitHub runner, the public edition keeps the last good prices and shows their date.
- Public edition: scores use the last two fiscal years from SEC filings (not trailing quarters); companies with missing XBRL items are marked *partial*. New AI reports and price signals need the local app.
- Senate trades are not included (the Senate site requires accepting its terms first).
- The DCF ignores stock-based compensation, leases and future dilution; banks and insurers are not valued by DCF.
- AI text can be wrong. Scores are screening heuristics.

Layout inspired by the Winston app (winstondaily.com). Scoring thresholds, valuation and data pipelines are original to this project.
