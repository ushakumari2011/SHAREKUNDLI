import yfinance as yf
import pandas as pd
import requests
import json
import os
import time
import io
from datetime import datetime, timezone, timedelta

STOCKS_FILE = "stocks_data.json"
CACHE_FILE = "fundamentals_cache.json"
CHARTS_DIR = "charts"
NSE_CSV_URL = "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"
IST = timezone(timedelta(hours=5, minutes=30))

os.makedirs(CHARTS_DIR, exist_ok=True)

def load_json(path, default):
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return default
    return default

def save_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    os.replace(tmp, path)

def get_nse_symbols():
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "text/csv,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    }
    try:
        res = requests.get(NSE_CSV_URL, headers=headers, timeout=15)
        res.raise_for_status()
        df = pd.read_csv(io.StringIO(res.text))
        df.columns = [c.strip().upper() for c in df.columns]
        if "SERIES" in df.columns:
            df = df[df["SERIES"].astype(str).str.strip().isin(["EQ", "BE"])]
        symbols = {}
        for _, row in df.iterrows():
            sym = str(row["SYMBOL"]).strip()
            name = str(row.get("NAME OF COMPANY", sym)).strip()
            if sym and sym != "nan":
                symbols[sym] = name
        return symbols
    except Exception as e:
        print(f"NSE CSV डाउनलोड त्रुटि: {e}")
        existing = load_json(STOCKS_FILE, [])
        return {s["symbol"]: s.get("name", s["symbol"]) for s in existing}

def calc_rsi(series, period=14):
    delta = series.diff()
    gain = delta.clip(lower=0).rolling(window=period).mean()
    loss = (-delta.clip(upper=0)).rolling(window=period).mean()
    rs = gain / loss.replace(0, float("nan"))
    rsi = 100 - (100 / (1 + rs))
    val = rsi.iloc[-1]
    return round(float(val), 2) if pd.notna(val) else 50.0

def detect_pattern(df):
    if len(df) < 3:
        return "None", "Neutral"
    c1 = df.iloc[-3]
    c2 = df.iloc[-2]
    c3 = df.iloc[-1]

    o1, h1, l1, cl1 = float(c1["Open"]), float(c1["High"]), float(c1["Low"]), float(c1["Close"])
    o2, h2, l2, cl2 = float(c2["Open"]), float(c2["High"]), float(c2["Low"]), float(c2["Close"])
    o3, h3, l3, cl3 = float(c3["Open"]), float(c3["High"]), float(c3["Low"]), float(c3["Close"])

    body1 = abs(cl1 - o1)
    body2 = abs(cl2 - o2)
    body3 = abs(cl3 - o3)
    range3 = h3 - l3
    upper_wick3 = h3 - max(o3, cl3)
    lower_wick3 = min(o3, cl3) - l3

    # 3-Candle Patterns
    if cl1 < o1 and body2 <= body1 * 0.35 and cl3 > o3 and cl3 > (o1 + cl1) / 2:
        return "Morning Star", "Bullish"
    if cl1 > o1 and body2 <= body1 * 0.35 and cl3 < o3 and cl3 < (o1 + cl1) / 2:
        return "Evening Star", "Bearish"

    # 2-Candle Patterns
    if cl2 < o2 and cl3 > o3 and o3 <= cl2 and cl3 >= o2 and body3 > body2:
        return "Bullish Engulfing", "Bullish"
    if cl2 > o2 and cl3 < o3 and o3 >= cl2 and cl3 <= o2 and body3 > body2:
        return "Bearish Engulfing", "Bearish"
    if cl2 < o2 and cl3 > o3 and o3 < l2 and cl3 > (o2 + cl2) / 2 and cl3 < o2:
        return "Piercing Line", "Bullish"
    if cl2 > o2 and cl3 < o3 and o3 > h2 and cl3 < (o2 + cl2) / 2 and cl3 > o2:
        return "Dark Cloud Cover", "Bearish"

    # Single-Candle Patterns
    if range3 > 0:
        if body3 <= range3 * 0.12:
            return "Doji", "Neutral"
        if lower_wick3 >= body3 * 2.0 and upper_wick3 <= body3 * 0.4 and body3 > 0:
            return "Hammer", "Bullish"
        if upper_wick3 >= body3 * 2.0 and lower_wick3 <= body3 * 0.4 and body3 > 0:
            return "Shooting Star", "Bearish"

    return "None", "Neutral"

def process_batch(batch_syms, name_map, cache, now_str):
    ns_list = [f"{s}.NS" for s in batch_syms]
    results = []
    try:
        data = yf.download(
            tickers=" ".join(ns_list),
            period="max",
            interval="1d",
            group_by="ticker",
            progress=False,
            threads=True
        )
    except Exception:
        return results

    for sym in batch_syms:
        ns = f"{sym}.NS"
        try:
            df = data[ns] if len(ns_list) > 1 else data
            df = df.dropna(subset=["Open", "High", "Low", "Close"])
            if df.empty or len(df) < 2:
                continue

            close = df["Close"]
            vol = df["Volume"]

            cmp = round(float(close.iloc[-1]), 2)
            prev = round(float(close.iloc[-2]), 2)
            chg_pct = round(((cmp - prev) / prev) * 100, 2) if prev > 0 else 0.0

            ema20 = round(float(close.ewm(span=20, adjust=False).mean().iloc[-1]), 2)
            ema50 = round(float(close.ewm(span=50, adjust=False).mean().iloc[-1]), 2)
            ema200 = round(float(close.ewm(span=200, adjust=False).mean().iloc[-1]), 2)
            rsi = calc_rsi(close, 14)

            last_vol = int(vol.iloc[-1]) if pd.notna(vol.iloc[-1]) else 0
            avg_vol = int(vol.tail(20).mean()) if len(vol) >= 5 else last_vol
            if last_vol == 0 and avg_vol > 0:
                last_vol = avg_vol

            pattern_name, pattern_sig = detect_pattern(df)

            # अलग फ़ाइल charts/SYMBOL.json में लिस्टिंग से अब तक का पूरा डेटा सेव करें
            full_history = []
            for idx, row in df.iterrows():
                dt_str = idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)[:10]
                full_history.append([
                    dt_str,
                    round(float(row["Open"]), 2),
                    round(float(row["High"]), 2),
                    round(float(row["Low"]), 2),
                    round(float(row["Close"]), 2)
                ])
            save_json(os.path.join(CHARTS_DIR, f"{sym}.json"), full_history)

            f = cache.get(ns, {})
            results.append({
                "symbol": sym,
                "name": name_map.get(sym, sym),
                "sector": f.get("sector", "NSE Equity"),
                "cmp": cmp,
                "changePct": chg_pct,
                "ema20": ema20,
                "ema50": ema50,
                "ema200": ema200,
                "rsi": rsi,
                "volume": last_vol,
                "avgVolume": avg_vol,
                "marketCap": f.get("marketCap", 0),
                "pe": f.get("pe", 0),
                "roe": f.get("roe", 0),
                "roce": f.get("roce", 0),
                "debtToEquity": f.get("debtToEquity", 0),
                "pattern": pattern_name,
                "patternSignal": pattern_sig,
                "lastUpdated": now_str
            })
        except Exception:
            continue
    return results

def update_once():
    start_t = time.time()
    now_str = datetime.now(IST).strftime("%d-%b-%Y %I:%M:%S %p")
    print(f"\n[{now_str}] NSE स्टॉक्स और फुल हिस्ट्री चार्ट अपडेट शुरू हो रहा है...")

    name_map = get_nse_symbols()
    all_syms = list(name_map.keys())
    if not all_syms:
        print("कोई सिंबल नहीं मिला।")
        return

    cache = load_json(CACHE_FILE, {})
    existing_map = {s["symbol"]: s for s in load_json(STOCKS_FILE, [])}

    batch_size = 150
    for i in range(0, len(all_syms), batch_size):
        batch = all_syms[i:i + batch_size]
        updated_items = process_batch(batch, name_map, cache, now_str)
        for item in updated_items:
            existing_map[item["symbol"]] = item

        save_json(STOCKS_FILE, list(existing_map.values()))
        print(f"  ✔ {min(i + batch_size, len(all_syms))}/{len(all_syms)} स्टॉक्स प्रोसेस हुए...")

    elapsed = round(time.time() - start_t, 1)
    print(f"✅ कुल {len(existing_map)} स्टॉक्स अपडेट हो गए ({elapsed} सेकंड लगे)।")

if __name__ == "__main__":
    update_once()
