import yfinance as yf
import pandas as pd
import requests
import json
import math
import time
import os
from datetime import datetime, timezone, timedelta

IST = timezone(timedelta(hours=5, minutes=30))

def get_ist_now_str():
    return datetime.now(IST).strftime("%d-%b-%Y %I:%M:%S %p")

def clean_num(val, decimals=2):
    try:
        if val is None or pd.isna(val):
            return None
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            return None
        return round(f, decimals)
    except Exception:
        return None

def get_nse_symbols():
    url = "https://archives.nseindia.com/content/equities/EQUITY_L.csv"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    }
    try:
        res = requests.get(url, headers=headers, timeout=15)
        res.raise_for_status()
        from io import StringIO
        df = pd.read_csv(StringIO(res.text))
        series_col = " SERIES" if " SERIES" in df.columns else "SERIES"
        df = df[df[series_col].astype(str).str.strip() == "EQ"]
        symbols = {}
        for _, row in df.iterrows():
            sym = str(row["SYMBOL"]).strip()
            name = str(row["NAME OF COMPANY"]).strip()
            symbols[sym] = name
        return symbols
    except Exception as e:
        print(f"NSE लिस्ट लाने में त्रुटि: {e}")
        return {}

def calculate_rsi(series, period=14):
    delta = series.diff()
    gain = (delta.where(delta > 0, 0)).rolling(window=period).mean()
    loss = (-delta.where(delta < 0, 0)).rolling(window=period).mean()
    rs = gain / loss
    return 100 - (100 / (1 + rs))

def update_once():
    start_t = time.time()
    print(f"[{get_ist_now_str()}] NSE स्टॉक्स डेटा अपडेट शुरू...")

    existing_map = {}
    if os.path.exists("stocks_data.json"):
        try:
            with open("stocks_data.json", "r", encoding="utf-8") as f:
                raw_txt = f.read().replace(": NaN", ": null").replace(":NaN", ":null")
                old_json = json.loads(raw_txt)
                for item in old_json.get("stocks", []):
                    existing_map[item["symbol"]] = item
        except Exception as e:
            print(f"पुरानी JSON पढ़ने में त्रुटि: {e}")

    fund_cache = {}
    if os.path.exists("fundamentals_cache.json"):
        try:
            with open("fundamentals_cache.json", "r", encoding="utf-8") as f:
                fund_cache = json.load(f)
        except Exception as e:
            print(f"फंडामेंटल कैश पढ़ने में त्रुटि: {e}")

    nse_symbols = get_nse_symbols()
    if not nse_symbols and existing_map:
        nse_symbols = {sym: data.get("name", sym) for sym, data in existing_map.items()}

    all_syms = list(nse_symbols.keys())
    if not all_syms:
        print("कोई स्टॉक सिंबल नहीं मिला।")
        return

    batch_size = 150
    for i in range(0, len(all_syms), batch_size):
        batch = all_syms[i:i + batch_size]
        tickers = [f"{s}.NS" for s in batch]
        try:
            data = yf.download(tickers, period="1y", interval="1d", group_by="ticker", progress=False, threads=True)
            for sym in batch:
                t_name = f"{sym}.NS"
                try:
                    df = data[t_name] if len(batch) > 1 else data
                    df = df.dropna(subset=["Close"])
                    if len(df) < 2:
                        continue

                    close = df["Close"]
                    vol = df["Volume"]

                    cmp = clean_num(close.iloc[-1], 2)
                    prev_close = clean_num(close.iloc[-2], 2)
                    if cmp is None:
                        continue
                    chg_pct = clean_num(((cmp - prev_close) / prev_close) * 100, 2) if prev_close else 0.0

                    ema20 = clean_num(close.ewm(span=20, adjust=False).mean().iloc[-1], 2)
                    ema50 = clean_num(close.ewm(span=50, adjust=False).mean().iloc[-1], 2)
                    ema200 = clean_num(close.ewm(span=200, adjust=False).mean().iloc[-1], 2)

                    rsi_series = calculate_rsi(close, 14)
                    rsi_val = clean_num(rsi_series.iloc[-1], 2)

                    v_last = clean_num(vol.iloc[-1], 0)
                    curr_vol = int(v_last) if v_last is not None else 0
                    avg_vol_20 = clean_num(vol.tail(20).mean() if len(vol) >= 20 else vol.mean(), 2)
                    vol_ratio = clean_num(curr_vol / avg_vol_20, 2) if avg_vol_20 and avg_vol_20 > 0 else 0.0

                    old_item = existing_map.get(sym, {})
                    f_data = fund_cache.get(sym, {})

                    existing_map[sym] = {
                        "symbol": sym,
                        "name": nse_symbols.get(sym, old_item.get("name", sym)),
                        "sector": f_data.get("sector") or old_item.get("sector", "Other"),
                        "cmp": cmp,
                        "chg_pct": chg_pct,
                        "ema20": ema20,
                        "ema50": ema50,
                        "ema200": ema200,
                        "rsi": rsi_val,
                        "volume": curr_vol,
                        "vol_ratio": vol_ratio,
                        "mcap": clean_num(f_data.get("mcap") if f_data.get("mcap") is not None else old_item.get("mcap"), 2),
                        "pe": clean_num(f_data.get("pe") if f_data.get("pe") is not None else old_item.get("pe"), 2),
                        "roe": clean_num(f_data.get("roe") if f_data.get("roe") is not None else old_item.get("roe"), 2),
                        "roce": clean_num(f_data.get("roce") if f_data.get("roce") is not None else old_item.get("roce"), 2),
                        "de": clean_num(f_data.get("de") if f_data.get("de") is not None else old_item.get("de"), 2),
                    }
                except Exception:
                    continue
        except Exception as e:
            print(f"बैच {i} में त्रुटि: {e}")

        print(f"प्रगति: {min(i + batch_size, len(all_syms))}/{len(all_syms)} स्टॉक्स प्रोसेस हुए...")

    output = {
        "last_updated": get_ist_now_str(),
        "total_stocks": len(existing_map),
        "stocks": sorted(existing_map.values(), key=lambda x: x.get("mcap") or 0, reverse=True)
    }

    with open("stocks_data.json", "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, allow_nan=False)

    elapsed = round(time.time() - start_t, 1)
    print(f"कुल {len(existing_map)} स्टॉक्स अपडेट हो गए ({elapsed} सेकंड लगे) | समय: {output['last_updated']}")

if __name__ == "__main__":
    update_once()
