import os
import json
import time
import pandas as pd
import yfinance as yf

os.makedirs("fundamentals", exist_ok=True)

if not os.path.exists("stocks_data.json"):
    print("stocks_data.json नहीं मिली!")
    exit(0)

with open("stocks_data.json", "r", encoding="utf-8") as f:
    stocks = json.load(f)

cache = {}
if os.path.exists("fundamentals_cache.json"):
    try:
        with open("fundamentals_cache.json", "r", encoding="utf-8") as f:
            cache = json.load(f)
    except Exception:
        cache = {}

def safe_df_to_dict(df):
    if df is None or df.empty:
        return {}
    out = {}
    cols = list(df.columns)[:4]  # पिछले 4 साल का डेटा
    for col in cols:
        year_label = str(col)[:10]
        col_data = {}
        for idx, val in df[col].items():
            if pd.notna(val):
                col_data[str(idx)] = round(float(val) / 1e7, 2)  # करोड़ (₹ Cr) में
        out[year_label] = col_data
    return out

for s in stocks:
    sym = s["symbol"]
    out_file = f"fundamentals/{sym}.json"
    try:
        tk = yf.Ticker(f"{sym}.NS")
        info = tk.info or {}

        mcap = round((info.get("marketCap") or 0) / 1e7, 2)
        pe = round(info.get("trailingPE") or 0, 2)
        pb = round(info.get("priceToBook") or 0, 2)
        roe = round((info.get("returnOnEquity") or 0) * 100, 2)
        roce = round((info.get("returnOnAssets") or 0) * 100, 2)
        de = round((info.get("debtToEquity") or 0) / 100, 2)
        sector = info.get("sector") or s.get("sector") or "NSE Equity"

        # मुख्य स्क्रीनर के लिए cache भी अपडेट करें
        cache[sym] = {
            "sector": sector,
            "marketCap": mcap,
            "pe": pe,
            "roe": roe,
            "roce": roce,
            "debtToEquity": de,
        }

        detail_data = {
            "symbol": sym,
            "name": info.get("longName") or s.get("name", sym),
            "sector": sector,
            "industry": info.get("industry", ""),
            "website": info.get("website", ""),
            "summary": info.get("longBusinessSummary", ""),
            "ratios": {
                "marketCap": mcap,
                "pe": pe,
                "pb": pb,
                "roe": roe,
                "roce": roce,
                "debtToEquity": de,
                "dividendYield": round((info.get("dividendYield") or 0) * 100, 2),
                "bookValue": round(info.get("bookValue") or 0, 2),
                "eps": round(info.get("trailingEps") or 0, 2),
                "fiftyTwoWeekHigh": info.get("fiftyTwoWeekHigh", 0),
                "fiftyTwoWeekLow": info.get("fiftyTwoWeekLow", 0),
            },
            "balanceSheet": safe_df_to_dict(tk.balance_sheet),
            "profitLoss": safe_df_to_dict(tk.financials),
        }

        with open(out_file, "w", encoding="utf-8") as out:
            json.dump(detail_data, out, ensure_ascii=False)

        time.sleep(0.25)
    except Exception as e:
        print(f"Error {sym}: {e}")

with open("fundamentals_cache.json", "w", encoding="utf-8") as f:
    json.dump(cache, f, ensure_ascii=False)

print("All fundamentals & balance sheets saved successfully!")
