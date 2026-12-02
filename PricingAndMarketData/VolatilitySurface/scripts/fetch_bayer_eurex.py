#!/usr/bin/env python3
"""
Fetch public Bayer AG (BAY / ISIN DE000BAY0017) equity option chain data
from Eurex Exchange's public statistics endpoint and export clean JSON/JS
files for the interactive Volatility Surface pedagogical web page.
"""

import json
import urllib.request
from datetime import datetime
from pathlib import Path

EUREX_PRODUCT_ID = "48352"  # Bayer AG (BAY, DE000BAY0017)
BASE_URL = f"https://www.eurex.com/api/v1/overallstatistics/{EUREX_PRODUCT_ID}"
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; FinancePages-Pedagogic-Tool/1.0)"}


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def build_dataset(strike_min: float = 24.0, strike_max: float = 92.0, max_years: float = 2.6) -> dict:
    overview = fetch_json(BASE_URL)
    header = overview["header"]
    trading_str = header["tradingDates"][0].split()[0]  # e.g. "01-12-2026"
    as_of_dt = datetime.strptime(trading_str, "%d-%m-%Y")
    busdate = as_of_dt.strftime("%Y%m%d")
    spot = round(float(header["underlyingClosingPrice"]), 2)

    expirations = []
    for row in sorted(overview["dataRows"], key=lambda r: r["date"]):
        if row.get("contractType") != "M":
            continue
        exp_dt = datetime.strptime(row["date"], "%Y%m%d")
        days = (exp_dt - as_of_dt).days
        t_years = round(days / 365.25, 6)
        if days <= 5 or t_years > max_years:
            continue

        detail_url = (
            f"{BASE_URL}?filtertype=detail"
            f"&productdate={row['date']}&busdate={busdate}&contracttype=M"
        )
        detail = fetch_json(detail_url)

        calls = {
            c["strike"]: c
            for c in detail.get("dataRowsCall", [])
            if c.get("versionNumber", 0) == 0 and strike_min <= c["strike"] <= strike_max
        }
        puts = {
            p["strike"]: p
            for p in detail.get("dataRowsPut", [])
            if p.get("versionNumber", 0) == 0 and strike_min <= p["strike"] <= strike_max
        }

        common_strikes = sorted(set(calls.keys()) & set(puts.keys()))
        quotes = []
        for k in common_strikes:
            c = calls[k]
            p = puts[k]
            quotes.append(
                {
                    "strike": round(float(k), 2),
                    "callSettle": round(float(c.get("dSettle", 0.0)), 4),
                    "callLast": round(float(c.get("last", 0.0)), 4),
                    "callVol": int(c.get("volume", 0)),
                    "callOI": int(c.get("openInterest", 0)),
                    "putSettle": round(float(p.get("dSettle", 0.0)), 4),
                    "putLast": round(float(p.get("last", 0.0)), 4),
                    "putVol": int(p.get("volume", 0)),
                    "putOI": int(p.get("openInterest", 0)),
                }
            )

        expirations.append(
            {
                "expiry": exp_dt.strftime("%Y-%m-%d"),
                "expiryCode": row["date"],
                "label": exp_dt.strftime("%b %Y"),
                "days": days,
                "T": t_years,
                "totalVolume": int(row.get("total", 0)),
                "callOI": int(row.get("callOpenInterest", 0)),
                "putOI": int(row.get("putOpenInterest", 0)),
                "quotes": quotes,
            }
        )

    return {
        "underlying": {
            "name": "Bayer AG",
            "ticker": "BAYN.DE",
            "eurexCode": "BAY",
            "isin": overview["meta"]["isin"],
            "exchange": "Eurex Exchange / Xetra",
            "currency": "EUR",
            "contractSize": 100,
            "exerciseStyle": "American",
            "spot": spot,
            "asOf": as_of_dt.strftime("%Y-%m-%d"),
            "totalVolume": int(header["volume"]),
            "totalOpenInterest": int(header["openInterest"]),
            "putCallRatio": float(header["putCallRatio"]),
            "sourceUrl": "https://www.eurex.com/ex-en/markets/equ/equ-opt/options/Bayer-948466",
        },
        "expirations": expirations,
    }


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    dataset = build_dataset()

    json_path = repo_root / "data" / f"bayer_eurex_{dataset['underlying']['asOf'].replace('-', '')}.json"
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(json.dumps(dataset, indent=2), encoding="utf-8")

    js_path = repo_root / "js" / "bayer-data.js"
    js_path.parent.mkdir(parents=True, exist_ok=True)
    js_content = (
        "// Auto-generated from public Eurex Exchange statistics for Bayer AG (DE000BAY0017)\n"
        f"window.BAYER_MARKET_DATA = {json.dumps(dataset, separators=(',', ':'))};\n"
    )
    js_path.write_text(js_content, encoding="utf-8")
    print(f"Wrote {json_path} and {js_path} ({len(dataset['expirations'])} expirations).")


if __name__ == "__main__":
    main()
