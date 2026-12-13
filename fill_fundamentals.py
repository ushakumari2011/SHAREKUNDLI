import os
import json
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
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
    cols = list(df.columns)[:4]
    for col in cols:
        year_label = str(col)[:10]
        col_data = {}
        for idx, val in df[col].items():
            if pd.notna(val):
                col_data[str(idx)] = round(float(val) / 1e7, 2)
        out[year_label] = col_data
    return out

def process_stock(s):
    sym = s["symbol"]
    out_file = f"fundamentals/{sym}.json"

    # Yahoo Rate-Limit से बचने के लिए 2 बार प्रयास (Retry) करें
    for attempt in range(2):
        try:
            time.sleep(0.25)
            tk = yf.Ticker(f"{sym}.NS")
            info = tk.info or {}

            mcap = round((info.get("marketCap") or 0) / 1e7, 2)
            pe = round(info.get("trailingPE") or 0, 2)
            pb = round(info.get("priceToBook") or 0, 2)
            roe = round((info.get("returnOnEquity") or 0) * 100, 2)
            roce = round((info.get("returnOnAssets") or 0) * 100, 2)
            de = round((info.get("debtToEquity") or 0) / 100, 2)
            sector = info.get("sector") or s.get("sector") or "NSE Equity"

            bs = safe_df_to_dict(tk.balance_sheet)
            pl = safe_df_to_dict(tk.financials)

            # यदि Yahoo से खाली जवाब आए, तो 1.5 सेकंड रुक कर दोबारा प्रयास करें
            if not info and not bs and attempt == 0:
                time.sleep(1.5)
                continue

            cache_entry = {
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
                "balanceSheet": bs,
                "profitLoss": pl,
            }

            with open(out_file, "w", encoding="utf-8") as out:
                json.dump(detail_data, out, ensure_ascii=False)

            return sym, cache_entry
        except Exception:
            time.sleep(1.5)

    return sym, cache.get(sym)

with ThreadPoolExecutor(max_workers=6) as executor:
    futures = [executor.submit(process_stock, s) for s in stocks]
    for fut in as_completed(futures):
        sym, entry = fut.result()
        if entry:
            cache[sym] = entry

with open("fundamentals_cache.json", "w", encoding="utf-8") as f:
    json.dump(cache, f, ensure_ascii=False)

print(f"Completed! Updated {len(cache)} stocks.")
