"""Desk Score: a 100-point quality rubric from published accounts + market data.
Pillars and point thresholds follow the publicly documented Winston Score method
(https://winstondaily.com/how-the-winston-score-works); growth, ownership and dividend
thresholds are not published there and are our own.
Inputs are plain ratios (fractions, not percents) so the score can come from any data source."""


def _steps(v, table, below=0):
    """table: [(threshold, points)] best first; v >= threshold earns points."""
    if v is None:
        return None
    for th, pts in table:
        if v >= th:
            return pts
    return below


GM = [(0.70, 10), (0.55, 8), (0.40, 6), (0.25, 4), (0.15, 2)]
OM = [(0.30, 10), (0.20, 8), (0.12, 6), (0.06, 4), (0.0, 2)]
ROCE = [(0.25, 10), (0.20, 9), (0.15, 7), (0.12, 5), (0.08, 3), (0.05, 2), (0.0, 1)]
CONV = [(1.10, 6), (0.95, 5), (0.80, 4), (0.60, 3), (0.40, 2), (0.20, 1)]
FCFM = [(0.20, 4), (0.12, 3), (0.06, 2), (0.0, 1)]
GROW = [(0.25, 5), (0.15, 4), (0.08, 3), (0.03, 2), (0.0, 1)]
IC = [(15, 5), (8, 4), (4, 3), (2, 2), (1, 1)]
FWD = [(6, 4), (3, 3), (1, 2), (0, 1)]
INS = [(0.20, 10), (0.10, 8), (0.05, 6), (0.02, 4), (0.01, 2), (0.0001, 1)]
INST = [(0.70, 5), (0.50, 4), (0.30, 3), (0.15, 2), (0.0001, 1)]
YLD = [(0.04, 3), (0.02, 2), (0.0001, 1)]

BANDS = [(85, "Exceptional"), (70, "Strong"), (55, "Good"), (40, "Average"), (25, "Below average"), (0, "Weak")]


def band(score):
    if score is None:
        return "Insufficient data"
    return next(name for th, name in BANDS if score >= th)


def _de_points(de):
    if de is None:
        return None
    if de < 0:  # negative equity
        return 0
    return 5 if de < 0.3 else 4 if de < 0.6 else 3 if de < 1.0 else 2 if de < 2.0 else 1 if de < 3.0 else 0


def _pe_points(pe):
    if pe is None or pe <= 0:
        return 0
    return 6 if pe < 10 else 5 if pe < 15 else 4 if pe < 20 else 3 if pe < 30 else 2 if pe < 45 else 1


SUB_MAX = {"gross_margin": 10, "op_margin": 10, "roce": 10, "sales_growth": 5, "eps_growth": 5, "consistency": 10,
           "cash_conversion": 6, "fcf_margin": 4, "debt_to_equity": 5, "interest_cover": 5, "pe": 6, "pe_gap": 4,
           "insider": 10, "institution": 5, "div_yield": 3, "div_growth": 2}


def _pillar(sub, keys, mx):
    """Points out of mx; a missing sub-measure is left out and the rest rescaled to the pillar max."""
    have = [k for k in keys if sub.get(k) is not None]
    if not have:
        return None
    got, possible = sum(sub[k] for k in have), sum(SUB_MAX[k] for k in have)
    return round(got / possible * mx) if possible < sum(SUB_MAX[k] for k in keys) else got


def compute(r: dict) -> dict:
    """r keys (fractions): gross_margin, op_margin, roce, sales_growth, eps_growth, consistency (0..1),
    cash_conversion, fcf_margin, debt_to_equity (x), interest_cover (x), pe, forward_pe,
    insider_pct, institution_pct, div_yield, div_growth."""
    g = r.get
    sub = {
        "gross_margin": _steps(g("gross_margin"), GM, 1),
        "op_margin": _steps(g("op_margin"), OM, 0),
        "roce": _steps(g("roce"), ROCE, 0),
        "sales_growth": _steps(g("sales_growth"), GROW, 0),
        "eps_growth": _steps(g("eps_growth"), GROW, 0),
        "consistency": None if g("consistency") is None else round(10 * g("consistency")),
        "cash_conversion": _steps(g("cash_conversion"), CONV, 0),
        "fcf_margin": _steps(g("fcf_margin"), FCFM, 0),
        "debt_to_equity": _de_points(g("debt_to_equity")),
        "interest_cover": _steps(g("interest_cover"), IC, 0) if g("interest_cover") is not None else (5 if g("debt_to_equity") is not None and g("debt_to_equity") < 0.05 else None),
        "pe": _pe_points(g("pe")) if g("pe") is not None else None,
        "pe_gap": _steps((g("pe") - g("forward_pe")) if g("pe") and g("forward_pe") and g("pe") > 0 and g("forward_pe") > 0 else None, FWD, 0),
        "insider": _steps(g("insider_pct"), INS, 0),
        "institution": _steps(g("institution_pct"), INST, 0),
        "div_yield": _steps(g("div_yield"), YLD, 0) if g("div_yield") else None,
        "div_growth": (2 if g("div_growth") > 0.001 else 1 if g("div_growth") > -0.001 else 0) if g("div_yield") and g("div_growth") is not None else None,
    }
    bank = bool(g("bank"))
    if bank:  # gross margin / cash conversion / debt-to-equity mean little for a bank: use ROE + profit margin
        roe = g("roe")
        sub["gross_margin"] = None
        sub["roce"] = _steps(roe, [(0.18, 10), (0.15, 8), (0.12, 6), (0.09, 4), (0.05, 2), (0.0, 1)], 0)
        sub["op_margin"] = _steps(g("op_margin"), [(0.35, 10), (0.28, 8), (0.20, 6), (0.12, 4), (0.0, 2)], 0)
        sub["cash_conversion"] = sub["fcf_margin"] = sub["debt_to_equity"] = sub["interest_cover"] = None
    pillars = {  # name: (points, max)
        "Quality": (_pillar(sub, ["gross_margin", "op_margin", "roce"], 30), 30),
        "Growth": (_pillar(sub, ["sales_growth", "eps_growth", "consistency"], 20), 20),
        "Cash flow": (_pillar(sub, ["cash_conversion", "fcf_margin"], 10), 10),
        "Stability": (_pillar(sub, ["debt_to_equity", "interest_cover"], 10), 10),
        "Valuation": (_pillar(sub, ["pe", "pe_gap"], 10), 10),
        "Ownership": (_pillar(sub, ["insider", "institution"], 15), 15),
        "Dividends": (_pillar(sub, ["div_yield", "div_growth"], 5), 5),
    }
    # pillars with no data at all are left out and the total is rescaled to 100 (no dividend = not penalised)
    have = {k: v for k, v in pillars.items() if v[0] is not None}
    core_missing = sum(1 for k in ("Quality", "Growth", "Cash flow", "Stability") if pillars[k][0] is None) - (2 if bank else 0)
    total = None
    if have and core_missing <= 1:
        pts, mx = sum(v[0] for v in have.values()), sum(v[1] for v in have.values())
        total = round(pts / mx * 100) if mx else None
    pct = lambda name: None if pillars[name][0] is None else round(pillars[name][0] / pillars[name][1] * 100)
    strip = {  # the five quick reads, each out of 100
        "profit": pct("Quality"),
        "cash": pct("Cash flow"),
        "stable": pct("Stability"),
        "value": pct("Valuation"),
        "moat": None if sub["gross_margin"] is None else sub["gross_margin"] * 10,
    }
    if bank:
        strip["moat"] = None if sub["roce"] is None else sub["roce"] * 10
    return {
        "bank": bank, "score": total, "band": band(total), "strip": strip, "sub": sub, "inputs": r,
        "pillars": [{"name": k, "points": v[0], "max": v[1], "label": _pillar_label(v)} for k, v in pillars.items()],
    }


def _pillar_label(v):
    p, mx = v
    if p is None:
        return "No data"
    f = p / mx
    return "Exceptional" if f >= 0.85 else "Strong" if f >= 0.7 else "Good" if f >= 0.55 else "Mixed" if f >= 0.4 else "Weak"


def one_liner(s: dict) -> str:
    sc, st = s.get("score"), s.get("strip") or {}
    if sc is None:
        return "Not enough published data to score this company."
    q = "high-quality" if (st.get("profit") or 0) >= 70 else "decent" if (st.get("profit") or 0) >= 45 else "low-margin"
    fin = "solid finances" if (st.get("stable") or 0) >= 70 and (st.get("cash") or 0) >= 60 else "stretched finances" if (st.get("stable") or 100) < 40 else "mixed finances"
    price = " The price already asks a lot." if (st.get("value") or 100) < 35 else " The price looks undemanding." if (st.get("value") or 0) >= 70 else ""
    return f"A {q} business with {fin}.{price}"
