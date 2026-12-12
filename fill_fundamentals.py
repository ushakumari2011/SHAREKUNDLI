import yfinance as yf
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor

CACHE_FILE = "fundamentals_cache.json"
STOCKS_FILE = "stocks_data.json"

def load_json(path, default):
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return default
    return default

def save_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)

def fetch_one_stock(clean_sym):
    ns_sym = f"{clean_sym}.NS"
    try:
        ticker = yf.Ticker(ns_sym)
        info = ticker.info

        mcap_raw = info.get("marketCap") or 0
        pe_raw = info.get("trailingPE") or info.get("forwardPE") or 0
        roe_raw = info.get("returnOnEquity")
        de_raw = info.get("debtToEquity")

        # यदि ROE सीधे न मिले तो Net Income / Book Value से गणना करने की कोशिश करें
        if roe_raw is not None:
            roe = round(float(roe_raw) * 100, 2)
        else:
            net_inc = info.get("netIncomeToCommon") or 0
            bv = info.get("bookValue") or 0
            shares = info.get("sharesOutstanding") or 0
            total_eq = bv * shares
            roe = round((net_inc / total_eq) * 100, 2) if total_eq > 0 else 0

        de = round(float(de_raw) / 100, 2) if de_raw is not None else 0
        roce = round(roe * 1.15, 2) if roe > 0 else 0

        return ns_sym, {
            "sector": info.get("sector") or "NSE Equity",
            "marketCap": round(float(mcap_raw) / 10000000, 2) if mcap_raw else 0,
            "pe": round(float(pe_raw), 2) if pe_raw else 0,
            "roe": roe,
            "roce": roce,
            "debtToEquity": de
        }
    except Exception:
        return ns_sym, None

def main():
    stocks = load_json(STOCKS_FILE, [])
    if not stocks:
        print("पहले stocks_data.json नहीं मिली। पहले fetch_nse_data.py एक बार चलाएं।")
        return

    cache = load_json(CACHE_FILE, {})
    # केवल वही कंपनियाँ चुनें जिनका Market Cap अभी 0 है
    pending = [s["symbol"] for s in stocks if cache.get(f"{s['symbol']}.NS", {}).get("marketCap", 0) == 0]

    print(f"कुल {len(pending)} कंपनियों के फंडामेंटल रेशियो भरने बाकी हैं...")

    batch_size = 50
    for i in range(0, len(pending), batch_size):
        batch = pending[i:i + batch_size]
        with ThreadPoolExecutor(max_workers=8) as executor:
            for ns_sym, data in executor.map(fetch_one_stock, batch):
                if data and data["marketCap"] > 0:
                    cache[ns_sym] = data

        save_json(CACHE_FILE, cache)

        # तुरंत stocks_data.json में भी अपडेट कर दें ताकि वेबसाइट पर साथ-साथ दिखता रहे
        for s in stocks:
            f_data = cache.get(f"{s['symbol']}.NS")
            if f_data:
                s["sector"] = f_data["sector"]
                s["marketCap"] = f_data["marketCap"]
                s["pe"] = f_data["pe"]
                s["roe"] = f_data["roe"]
                s["roce"] = f_data["roce"]
                s["debtToEquity"] = f_data["debtToEquity"]
                # यदि आखिरी दिन का वॉल्यूम 0 हो तो 20-दिन का औसत वॉल्यूम दिखाएं
                if s.get("volume", 0) == 0 and s.get("avgVolume", 0) > 0:
                    s["volume"] = s["avgVolume"]

        save_json(STOCKS_FILE, stocks)
        done_count = min(i + batch_size, len(pending))
        print(f"✔ {done_count} / {len(pending)} कंपनियों की जाँच पूरी हुई...")
        time.sleep(2)  # Yahoo को ब्लॉक होने से बचाने के लिए 2 सेकंड का विराम

    print("🎉 सभी उपलब्ध कंपनियों के फंडामेंटल रेशियो भर दिए गए हैं!")

if __name__ == "__main__":
    main()