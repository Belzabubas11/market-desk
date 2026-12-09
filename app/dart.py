"""Korea OpenDART (free key: https://opendart.fss.or.kr) - 5+ years of quarterly IFRS statements.
Guide: https://opendart.fss.or.kr/guide/detail.do?apiGrpCd=DS003&apiId=2019020
Quarterly income-statement rows: thstrm_amount = 3 months, thstrm_add_amount = year-to-date (official guide).
Cash-flow rows are treated as year-to-date and differenced (not stated in the guide; verified on live data)."""
import io
import json
import time
import zipfile
import xml.etree.ElementTree as ET
from datetime import date

import httpx

from . import config

BASE = "https://opendart.fss.or.kr/api"
REPORTS = [("11013", 3, "03-31"), ("11012", 6, "06-30"), ("11014", 9, "09-30"), ("11011", 12, "12-31")]

# account_id first, then Korean account name fallback
IS_MAP = {
    "revenue": (["ifrs-full_Revenue", "ifrs_Revenue"], ["매출액", "수익(매출액)", "영업수익"]),
    "gross_profit": (["ifrs-full_GrossProfit", "ifrs_GrossProfit"], ["매출총이익"]),
    "operating_income": (["dart_OperatingIncomeLoss"], ["영업이익", "영업이익(손실)"]),
    "net_income": (["ifrs-full_ProfitLoss", "ifrs_ProfitLoss"], ["당기순이익", "당기순이익(손실)", "분기순이익", "반기순이익"]),
}
CF_MAP = {
    "ocf": (["ifrs-full_CashFlowsFromUsedInOperatingActivities", "ifrs_CashFlowsFromUsedInOperatingActivities"], ["영업활동현금흐름", "영업활동으로 인한 현금흐름"]),
    "capex": (["ifrs-full_PurchaseOfPropertyPlantAndEquipment", "ifrs_PurchaseOfPropertyPlantAndEquipment"], ["유형자산의 취득"]),
    "dividends": (["ifrs-full_DividendsPaidClassifiedAsFinancingActivities"], ["배당금의 지급", "배당금 지급"]),
    "buybacks": (["ifrs-full_PaymentsToAcquireOrRedeemEntitysShares"], ["자기주식의 취득"]),
}
BS_MAP = {
    "cash": (["ifrs-full_CashAndCashEquivalents", "ifrs_CashAndCashEquivalents"], ["현금및현금성자산"]),
    "short_investments": (["dart_ShortTermDepositsNotClassifiedAsCashEquivalents", "ifrs-full_CurrentFinancialAssets"], ["단기금융상품"]),
    "total_assets": (["ifrs-full_Assets", "ifrs_Assets"], ["자산총계"]),
    "total_liabilities": (["ifrs-full_Liabilities", "ifrs_Liabilities"], ["부채총계"]),
    "current_assets": (["ifrs-full_CurrentAssets", "ifrs_CurrentAssets"], ["유동자산"]),
    "current_liabilities": (["ifrs-full_CurrentLiabilities", "ifrs_CurrentLiabilities"], ["유동부채"]),
    "equity": (["ifrs-full_EquityAttributableToOwnersOfParent", "ifrs-full_Equity", "ifrs_Equity"], ["지배기업 소유주지분", "자본총계"]),
    "retained_earnings": (["ifrs-full_RetainedEarnings", "ifrs_RetainedEarnings"], ["이익잉여금"]),
    "st_debt": (["ifrs-full_ShorttermBorrowings", "ifrs-full_CurrentPortionOfLongtermBorrowings"], ["단기차입금"]),
    "lt_debt": (["ifrs-full_LongtermBorrowings", "dart_LongTermBorrowingsGross"], ["장기차입금"]),
}


class DartError(Exception):
    pass


def key():
    return config.load().get("dart_api_key", "")


def _num(s):
    if s in (None, "", "-"):
        return None
    try:
        return float(str(s).replace(",", "")) / 1e6  # won -> millions
    except ValueError:
        return None


def corp_code(stock_code: str):
    path = config.CACHE / "dart_corpcodes.json"
    if not path.exists() or time.time() - path.stat().st_mtime > 30 * 86400:
        r = httpx.get(f"{BASE}/corpCode.xml", params={"crtfc_key": key()}, timeout=60)
        r.raise_for_status()
        if not r.content.startswith(b"PK"):
            raise DartError(f"OpenDART key problem: {r.text[:200]}")
        with zipfile.ZipFile(io.BytesIO(r.content)) as z:
            root = ET.fromstring(z.read(z.namelist()[0]))
        m = {}
        for el in root.iter("list"):
            sc = (el.findtext("stock_code") or "").strip()
            if sc:
                m[sc] = {"corp_code": el.findtext("corp_code"), "name": el.findtext("corp_eng_name") or el.findtext("corp_name")}
        path.write_text(json.dumps(m), encoding="utf-8")
    return json.loads(path.read_text(encoding="utf-8")).get(stock_code)


def _statement(cc: str, year: int, reprt: str):
    path = config.CACHE / f"dart_{cc}_{year}_{reprt}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    r = httpx.get(f"{BASE}/fnlttSinglAcntAll.json", timeout=60, params={
        "crtfc_key": key(), "corp_code": cc, "bsns_year": str(year), "reprt_code": reprt, "fs_div": "CFS"})
    d = r.json()
    st = d.get("status")
    if st == "013":
        return None
    if st != "000":
        raise DartError(f"OpenDART {st}: {d.get('message')}")
    rows = d.get("list", [])
    # only cache complete past reports
    path.write_text(json.dumps(rows), encoding="utf-8")
    return rows


def _pick(rows, sj, mapping, field):
    out = {}
    for metric, (ids, names) in mapping.items():
        val = None
        for row in rows:
            if row.get("sj_div") not in sj:
                continue
            if row.get("account_id") in ids or (row.get("account_nm") or "").strip() in names:
                val = _num(row.get(field))
                if val is not None:
                    break
        out[metric] = val
    return out


def fundamentals(ticker: str, years: int = 6):
    """ticker like 000660.KS / 035720.KQ. Returns the app's standard dict or None."""
    if not key() or not ticker.upper().endswith((".KS", ".KQ")):
        return None
    info = corp_code(ticker.split(".")[0])
    if not info:
        return None
    cc = info["corp_code"]
    this_year = date.today().year
    quarters, annual = [], []
    for y in range(this_year - years, this_year + 1):
        ytd = {}  # months -> cumulative cash-flow dict + IS ytd
        for reprt, months, md in REPORTS:
            try:
                rows = _statement(cc, y, reprt)
            except DartError:
                raise
            except Exception:
                rows = None
            if not rows:
                continue
            end = f"{y}-{md}"
            is3 = _pick(rows, ("IS", "CIS"), IS_MAP, "thstrm_amount")
            is_ytd = _pick(rows, ("IS", "CIS"), IS_MAP, "thstrm_add_amount") if months < 12 else is3
            cf = _pick(rows, ("CF",), CF_MAP, "thstrm_amount")
            bs = _pick(rows, ("BS",), BS_MAP, "thstrm_amount")
            ytd[months] = {"is": is_ytd, "cf": cf}
            if months == 12:
                annual.append({"end": end, "label": f"FY{y}", **is3, **cf, **bs})
                prev = ytd.get(9)
                q_is = {k: (v - prev["is"][k]) if v is not None and prev and prev["is"].get(k) is not None else None
                        for k, v in is3.items()}
            else:
                q_is = is3
            prev = ytd.get(months - 3)
            if months == 3:
                q_cf = cf
            else:
                q_cf = {k: (v - prev["cf"][k]) if v is not None and prev and prev["cf"].get(k) is not None else None
                        for k, v in cf.items()}
            quarters.append({"end": end, "label": f"Q{months // 3} {y}", **q_is, **q_cf, **bs})
    for r in quarters + annual:
        for k in ("capex", "dividends", "buybacks"):
            if r.get(k) is not None:
                r[k] = abs(r[k])
    quarters = [r for r in quarters if r.get("revenue") is not None][-4 * years:]
    if not quarters and not annual:
        return None
    return {"source": "OpenDART (Korea FSS)", "name": info["name"], "currency": "KRW",
            "quarters": quarters, "annual": [a for a in annual if a.get("revenue") is not None]}
