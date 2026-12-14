import yfinance as yf
import pandas as pd
import requests
import zipfile
import json
import os
import re
import time
import io
from datetime import datetime, timezone, timedelta

STOCKS_FILE = "stocks_data.json"
CACHE_FILE = "fundamentals_cache.json"
CHARTS_DIR = "charts"
NSE_CSV_URL = "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"
NSE_SME_CSV_URL = "https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv"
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

def normalize_company_name(name):
    if not name:
        return ""
    s = str(name).upper()
    s = re.sub(r"\b(LIMITED|LTD|PRIVATE|PVT|INDIA|INDUSTRIES|CORP|CORPORATION|COMPANY|CO|ENTERPRISES)\b", "", s)
    s = re.sub(r"[^A-Z0-9]", "", s)
    return s

def fetch_bse_bhavcopy_list():
    """पिछले 7 दिनों में सबसे ताज़ा BSE Equity Bhavcopy ZIP से सभी ~4,500+ BSE शेयर निकालता है"""
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    now_ist = datetime.now(IST)
    for days_back in range(0, 8):
        dt = now_ist - timedelta(days=days_back)
        if dt.weekday() >= 5:
            continue
        ddmmyy = dt.strftime("%d%m%y")
        yyyymmdd = dt.strftime("%Y%m%d")
        urls = [
            f"https://www.bseindia.com/download/BhavCopy/Equity/EQ_ISINCODE_{ddmmyy}.zip",
            f"https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_{yyyymmdd}_F_0000.CSV"
        ]
        for url in urls:
            try:
                r = requests.get(url, headers=headers, timeout=15)
                if r.status_code != 200 or len(r.content) < 5000:
                    continue
                if url.endswith(".zip"):
                    with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
                        csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
                        if not csv_names:
                            continue
                        df = pd.read_csv(zf.open(csv_names[0]))
                else:
                    df = pd.read_csv(io.BytesIO(r.content))

                df.columns = [c.strip().upper() for c in df.columns]
                rows_out = []
                for _, row in df.iterrows():
                    sc_type = str(row.get("SC_TYPE") or row.get("FININSTRMTP") or "Q").strip().upper()
                    if sc_type not in ("Q", "STK", "NAN", ""):
                        continue
                    code = str(row.get("SC_CODE") or row.get("FININSTRMID") or "").strip()
                    name = str(row.get("SC_NAME") or row.get("FININSTRMNM") or code).strip()
                    ticker = str(row.get("TCKRSYMB") or name).strip().upper().replace(" ", "")
                    isin = str(row.get("ISIN_CODE") or row.get("ISIN") or "").strip().upper()
                    close_p = float(row.get("CLOSE") or row.get("CLSPRIC") or 0)
                    prev_p = float(row.get("PREVCLOSE") or row.get("PRVSCLSGPRIC") or close_p)
                    vol_p = int(float(row.get("NO_OF_SHRS") or row.get("TTLTRADGVOL") or 0))
                    if code and code != "NAN":
                        rows_out.append({
                            "bseCode": code,
                            "ticker": ticker if ticker and ticker != "NAN" else code,
                            "name": name,
                            "isin": isin if isin != "NAN" else "",
                            "cmp": round(close_p, 2),
                            "prev": round(prev_p, 2),
                            "volume": vol_p
                        })
                if len(rows_out) > 1000:
                    print(f"✔ BSE Bhavcopy Loaded ({dt.strftime('%d-%b-%Y')}): {len(rows_out)} BSE scrips")
                    return rows_out
            except Exception:
                continue
    return []

def get_all_unique_symbols():
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "text/csv,application/json,*/*;q=0.8"
    }
    existing = load_json(STOCKS_FILE, [])
    sym_meta = {}
    isin_to_sym = {}
    name_to_sym = {}

    for s in existing:
        sym = (s.get("symbol") or "").strip().upper()
        if not sym:
            continue
        isin = (s.get("isin") or "").strip().upper()
        norm_n = normalize_company_name(s.get("name") or sym)
        if isin and isin in isin_to_sym:
            continue
        if norm_n and len(norm_n) >= 5 and norm_n in name_to_sym:
            continue

        exch = s.get("exchange", "NSE")
        sym_meta[sym] = {
            "symbol": sym,
            "name": s.get("name", sym),
            "isin": isin,
            "bseCode": s.get("bseCode", ""),
            "exchange": exch,
            "listedOn": s.get("listedOn", exch),
            "yfSymbol": s.get("yfSymbol") or (f"{s.get('bseCode') or sym}.BO" if exch == "BSE" else f"{sym}.NS"),
            "sector": s.get("sector", f"{exch} Equity"),
            "bhavCmp": s.get("cmp", 0),
            "bhavPrev": s.get("cmp", 0),
            "bhavVol": s.get("volume", 0)
        }
        if isin:
            isin_to_sym[isin] = sym
        if norm_n and len(norm_n) >= 5:
            name_to_sym[norm_n] = sym

    # 1. NSE Mainboard + NSE SME इक्विटी सूची
    for csv_url in (NSE_CSV_URL, NSE_SME_CSV_URL):
        try:
            res = requests.get(csv_url, headers=headers, timeout=15)
            if res.status_code != 200 or "SYMBOL" not in res.text[:300]:
                continue
            df = pd.read_csv(io.StringIO(res.text))
            df.columns = [c.strip().upper() for c in df.columns]
            if "SERIES" in df.columns:
                df = df[df["SERIES"].astype(str).str.strip().isin(["EQ", "BE", "SM", "ST"])]
            for _, row in df.iterrows():
                sym = str(row["SYMBOL"]).strip().upper()
                name = str(row.get("NAME OF COMPANY", sym)).strip()
                isin = str(row.get("ISIN NUMBER", "")).strip().upper()
                if not sym or sym == "NAN":
                    continue
                norm_n = normalize_company_name(name)
                if sym not in sym_meta:
                    sym_meta[sym] = {
                        "symbol": sym,
                        "name": name,
                        "isin": isin if isin != "NAN" else "",
                        "bseCode": "",
                        "exchange": "NSE",
                        "listedOn": "NSE",
                        "yfSymbol": f"{sym}.NS",
                        "sector": "NSE Equity",
                        "bhavCmp": 0,
                        "bhavPrev": 0,
                        "bhavVol": 0
                    }
                else:
                    sym_meta[sym]["exchange"] = "NSE"
                    sym_meta[sym]["yfSymbol"] = f"{sym}.NS"
                    if name:
                        sym_meta[sym]["name"] = name
                    if isin and isin != "NAN":
                        sym_meta[sym]["isin"] = isin
                if isin and isin != "NAN":
                    isin_to_sym[isin] = sym
                if norm_n and len(norm_n) >= 5:
                    name_to_sym[norm_n] = sym
        except Exception as e:
            print(f"NSE CSV त्रुटि: {e}")

    # 2. BSE आधिकारिक Bhavcopy से सभी ~4,500+ BSE शेयर (Zero-Duplicate)
    bse_rows = fetch_bse_bhavcopy_list()
    for item in bse_rows:
        code = item["bseCode"]
        ticker = item["ticker"]
        comp_name = item["name"]
        isin = item["isin"]
        norm_n = normalize_company_name(comp_name)

        matched_sym = None
        if isin and isin in isin_to_sym:
            matched_sym = isin_to_sym[isin]
        elif ticker in sym_meta:
            matched_sym = ticker
        elif code in sym_meta:
            matched_sym = code
        elif norm_n and len(norm_n) >= 5 and norm_n in name_to_sym:
            matched_sym = name_to_sym[norm_n]

        if matched_sym:
            sym_meta[matched_sym]["bseCode"] = code
            sym_meta[matched_sym]["listedOn"] = "NSE + BSE"
            if isin and not sym_meta[matched_sym].get("isin"):
                sym_meta[matched_sym]["isin"] = isin
        else:
            unique_id = ticker if (ticker and not ticker.isdigit() and ticker not in sym_meta) else code
            sym_meta[unique_id] = {
                "symbol": unique_id,
                "name": comp_name,
                "isin": isin,
                "bseCode": code,
                "exchange": "BSE",
                "listedOn": "BSE Only",
                "yfSymbol": f"{code}.BO",
                "sector": "BSE Equity",
                "bhavCmp": item["cmp"],
                "bhavPrev": item["prev"],
                "bhavVol": item["volume"]
            }
            if isin:
                isin_to_sym[isin] = unique_id
            if norm_n and len(norm_n) >= 5:
                name_to_sym[norm_n] = unique_id

    return sym_meta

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

    if cl1 < o1 and body2 <= body1 * 0.35 and cl3 > o3 and cl3 > (o1 + cl1) / 2:
        return "Morning Star", "Bullish"
    if cl1 > o1 and body2 <= body1 * 0.35 and cl3 < o3 and cl3 < (o1 + cl1) / 2:
        return "Evening Star", "Bearish"

    if cl2 < o2 and cl3 > o3 and o3 <= cl2 and cl3 >= o2 and body3 > body2:
        return "Bullish Engulfing", "Bullish"
    if cl2 > o2 and cl3 < o3 and o3 >= cl2 and cl3 <= o2 and body3 > body2:
        return "Bearish Engulfing", "Bearish"
    if cl2 < o2 and cl3 > o3 and o3 < l2 and cl3 > (o2 + cl2) / 2 and cl3 < o2:
        return "Piercing Line", "Bullish"
    if cl2 > o2 and cl3 < o3 and o3 > h2 and cl3 < (o2 + cl2) / 2 and cl3 > o2:
        return "Dark Cloud Cover", "Bearish"

    if range3 > 0:
        if body3 <= range3 * 0.12:
            return "Doji", "Neutral"
        if lower_wick3 >= body3 * 2.0 and upper_wick3 <= body3 * 0.4 and body3 > 0:
            return "Hammer", "Bullish"
        if upper_wick3 >= body3 * 2.0 and lower_wick3 <= body3 * 0.4 and body3 > 0:
            return "Shooting Star", "Bearish"

    return "None", "Neutral"

def process_batch(batch_syms, sym_meta, cache, existing_map, now_str):
    yf_tickers = [sym_meta[s]["yfSymbol"] for s in batch_syms]
    results = []
    data = None
    try:
        data = yf.download(
            tickers=" ".join(yf_tickers),
            period="max",
            interval="1d",
            group_by="ticker",
            progress=False,
            threads=True
        )
    except Exception:
        data = None

    for sym in batch_syms:
        meta = sym_meta[sym]
        yf_sym = meta["yfSymbol"]
        f = cache.get(sym) or cache.get(yf_sym) or existing_map.get(sym) or {}
        try:
            df = None
            if data is not None:
                df = data[yf_sym] if len(yf_tickers) > 1 else data
                df = df.dropna(subset=["Open", "High", "Low", "Close"])

            if df is not None and not df.empty and len(df) >= 2:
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

                full_history = []
                for idx, row in df.iterrows():
                    dt_str = idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)[:10]
                    v_val = int(row["Volume"]) if ("Volume" in row and pd.notna(row["Volume"])) else 0
                    full_history.append([
                        dt_str,
                        round(float(row["Open"]), 2),
                        round(float(row["High"]), 2),
                        round(float(row["Low"]), 2),
                        round(float(row["Close"]), 2),
                        v_val
                    ])
                save_json(os.path.join(CHARTS_DIR, f"{sym}.json"), full_history)

                results.append({
                    "symbol": sym,
                    "isin": meta.get("isin", ""),
                    "bseCode": meta.get("bseCode", ""),
                    "exchange": meta.get("exchange", "NSE"),
                    "listedOn": meta.get("listedOn", "NSE"),
                    "yfSymbol": yf_sym,
                    "name": meta.get("name", sym),
                    "sector": f.get("sector") or meta.get("sector", "Equity"),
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
            elif meta.get("bhavCmp", 0) > 0:
                # यदि Yahoo पर हिस्ट्री न हो तो भी BSE Bhavcopy का आधिकारिक भाव व विवरण सेव करें
                cmp = meta["bhavCmp"]
                prev = meta.get("bhavPrev") or cmp
                chg_pct = round(((cmp - prev) / prev) * 100, 2) if prev > 0 else 0.0
                results.append({
                    "symbol": sym,
                    "isin": meta.get("isin", ""),
                    "bseCode": meta.get("bseCode", ""),
                    "exchange": meta.get("exchange", "BSE"),
                    "listedOn": meta.get("listedOn", "BSE Only"),
                    "yfSymbol": yf_sym,
                    "name": meta.get("name", sym),
                    "sector": f.get("sector") or meta.get("sector", "BSE Equity"),
                    "cmp": cmp,
                    "changePct": chg_pct,
                    "ema20": existing_map.get(sym, {}).get("ema20", 0),
                    "ema50": existing_map.get(sym, {}).get("ema50", 0),
                    "ema200": existing_map.get(sym, {}).get("ema200", 0),
                    "rsi": existing_map.get(sym, {}).get("rsi", 50),
                    "volume": meta.get("bhavVol", 0),
                    "avgVolume": existing_map.get(sym, {}).get("avgVolume", meta.get("bhavVol", 0)),
                    "marketCap": f.get("marketCap", 0),
                    "pe": f.get("pe", 0),
                    "roe": f.get("roe", 0),
                    "roce": f.get("roce", 0),
                    "debtToEquity": f.get("debtToEquity", 0),
                    "pattern": existing_map.get(sym, {}).get("pattern", "None"),
                    "patternSignal": existing_map.get(sym, {}).get("patternSignal", "Neutral"),
                    "lastUpdated": now_str
                })
        except Exception:
            continue
    return results

def update_once():
    start_t = time.time()
    now_str = datetime.now(IST).strftime("%d-%b-%Y %I:%M:%S %p")
    print(f"\n[{now_str}] NSE + BSE यूनिक स्टॉक्स, पैटर्न और फुल हिस्ट्री चार्ट अपडेट शुरू...")

    sym_meta = get_all_unique_symbols()
    all_syms = list(sym_meta.keys())
    if not all_syms:
        print("कोई सिंबल नहीं मिला।")
        return

    cache = load_json(CACHE_FILE, {})
    existing_map = {s["symbol"]: s for s in load_json(STOCKS_FILE, [])}

    # पहले नए या बिना भाव वाले स्टॉक्स को प्रोसेस करें
    all_syms.sort(key=lambda s: 0 if existing_map.get(s, {}).get("cmp", 0) == 0 else 1)

    batch_size = 200
    for i in range(0, len(all_syms), batch_size):
        batch = all_syms[i:i + batch_size]
        updated_items = process_batch(batch, sym_meta, cache, existing_map, now_str)
        for item in updated_items:
            existing_map[item["symbol"]] = item

        save_json(STOCKS_FILE, list(existing_map.values()))
        print(f"  ✔ {min(i + batch_size, len(all_syms))}/{len(all_syms)} स्टॉक्स प्रोसेस हुए...")

    elapsed = round(time.time() - start_t, 1)
    print(f"✅ कुल {len(existing_map)} यूनिक NSE+BSE स्टॉक्स, पैटर्न और चार्ट अपडेट हो गए ({elapsed} सेकंड लगे)।")

if __name__ == "__main__":
    update_once()
