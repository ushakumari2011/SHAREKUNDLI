import io
import json
import os
import re
import time
import zipfile
from datetime import datetime, timedelta, timezone
import pandas as pd
import requests
import yfinance as yf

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
  s = re.sub(
      r"\b(LIMITED|LTD|PRIVATE|PVT|INDIA|INDUSTRIES|CORP|CORPORATION|COMPANY|CO|ENTERPRISES)\b",
      "",
      s,
  )
  s = re.sub(r"[^A-Z0-9]", "", s)
  return s


def fetch_bse_bhavcopy_list():
  headers = {
      "User-Agent": (
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      )
  }
  now_ist = datetime.now(IST)
  for days_back in range(0, 8):
    dt = now_ist - timedelta(days=days_back)
    if dt.weekday() >= 5:
      continue
    ddmmyy = dt.strftime("%d%m%y")
    yyyymmdd = dt.strftime("%Y%m%d")
    urls = [
        f"https://www.bseindia.com/download/BhavCopy/Equity/EQ_ISINCODE_{ddmmyy}.zip",
        f"https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_{yyyymmdd}_F_0000.CSV",
    ]
    for url in urls:
      try:
        r = requests.get(url, headers=headers, timeout=12)
        if r.status_code != 200 or len(r.content) < 5000:
          continue
        if url.endswith(".zip"):
          with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
            csv_names = [
                n for n in zf.namelist() if n.lower().endswith(".csv")
            ]
            if not csv_names:
              continue
            df = pd.read_csv(zf.open(csv_names[0]))
        else:
          df = pd.read_csv(io.BytesIO(r.content))

        df.columns = [c.strip().upper() for c in df.columns]
        rows_out = []
        for _, row in df.iterrows():
          sc_type = (
              str(row.get("SC_TYPE") or row.get("FININSTRMTP") or "Q")
              .strip()
              .upper()
          )
          if sc_type not in ("Q", "STK", "NAN", ""):
            continue
          code = str(
              row.get("SC_CODE") or row.get("FININSTRMID") or ""
          ).strip()
          name = str(
              row.get("SC_NAME") or row.get("FININSTRMNM") or code
          ).strip()
          ticker = (
              str(row.get("TCKRSYMB") or name)
              .strip()
              .upper()
              .replace(" ", "")
          )
          isin = str(
              row.get("ISIN_CODE") or row.get("ISIN") or ""
          ).strip().upper()
          close_p = float(row.get("CLOSE") or row.get("CLSPRIC") or 0)
          prev_p = float(
              row.get("PREVCLOSE") or row.get("PRVSCLSGPRIC") or close_p
          )
          vol_p = int(
              float(row.get("NO_OF_SHRS") or row.get("TTLTRADGVOL") or 0)
          )
          if code and code != "NAN":
            rows_out.append({
                "bseCode": code,
                "ticker": ticker if ticker and ticker != "NAN" else code,
                "name": name,
                "isin": isin if isin != "NAN" else "",
                "cmp": round(close_p, 2),
                "prev": round(prev_p, 2),
                "volume": vol_p,
            })
        if len(rows_out) > 1000:
          return rows_out
      except Exception:
        continue
  return []


def get_all_unique_symbols():
  headers = {
      "User-Agent": "Mozilla/5.0",
      "Accept": "text/csv,application/json,*/*;q=0.8",
  }
  existing = load_json(STOCKS_FILE, [])
  sym_meta, isin_to_sym, name_to_sym = {}, {}, {}

  for s in existing:
    sym = (s.get("symbol") or "").strip().upper()
    if not sym:
      continue
    isin = (s.get("isin") or "").strip().upper()
    norm_n = normalize_company_name(s.get("name") or sym)
    if (isin and isin in isin_to_sym) or (
        norm_n and len(norm_n) >= 5 and norm_n in name_to_sym
    ):
      continue
    exch = s.get("exchange", "NSE")
    sym_meta[sym] = {
        "symbol": sym,
        "name": s.get("name", sym),
        "isin": isin,
        "bseCode": s.get("bseCode", ""),
        "exchange": exch,
        "listedOn": s.get("listedOn", exch),
        "yfSymbol": s.get("yfSymbol")
        or (f"{s.get('bseCode') or sym}.BO" if exch == "BSE" else f"{sym}.NS"),
        "sector": s.get("sector", f"{exch} Equity"),
        "faceValue": s.get("fv", None),
        "bhavCmp": s.get("cmp", 0),
        "bhavPrev": s.get("cmp", 0),
        "bhavVol": s.get("volume", 0),
    }
    if isin:
      isin_to_sym[isin] = sym
    if norm_n and len(norm_n) >= 5:
      name_to_sym[norm_n] = sym

  for csv_url in (NSE_CSV_URL, NSE_SME_CSV_URL):
    try:
      res = requests.get(csv_url, headers=headers, timeout=12)
      if res.status_code != 200 or "SYMBOL" not in res.text[:300]:
        continue
      df = pd.read_csv(io.StringIO(res.text))
      df.columns = [c.strip().upper() for c in df.columns]
      if "SERIES" in df.columns:
        df = df[
            df["SERIES"].astype(str).str.strip().isin(["EQ", "BE", "SM", "ST"])
        ]
      for _, row in df.iterrows():
        sym = str(row["SYMBOL"]).strip().upper()
        name = str(row.get("NAME OF COMPANY", sym)).strip()
        isin = str(row.get("ISIN NUMBER", "")).strip().upper()
        raw_fv = row.get("FACE VALUE")
        try:
          fv_val = (
              float(raw_fv)
              if pd.notna(raw_fv) and str(raw_fv).strip() != ""
              else None
          )
        except Exception:
          fv_val = None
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
              "faceValue": fv_val,
              "bhavCmp": 0,
              "bhavPrev": 0,
              "bhavVol": 0,
          }
        else:
          sym_meta[sym]["exchange"] = "NSE"
          sym_meta[sym]["yfSymbol"] = f"{sym}.NS"
          if fv_val is not None:
            sym_meta[sym]["faceValue"] = fv_val
        if isin and isin != "NAN":
          isin_to_sym[isin] = sym
        if norm_n and len(norm_n) >= 5:
          name_to_sym[norm_n] = sym
    except Exception:
      pass

  for item in fetch_bse_bhavcopy_list():
    code, ticker, comp_name, isin = (
        item["bseCode"],
        item["ticker"],
        item["name"],
        item["isin"],
    )
    norm_n = normalize_company_name(comp_name)
    matched_sym = (
        isin_to_sym.get(isin)
        or (ticker if ticker in sym_meta else None)
        or (code if code in sym_meta else None)
        or (name_to_sym.get(norm_n) if norm_n and len(norm_n) >= 5 else None)
    )
    if matched_sym:
      sym_meta[matched_sym]["bseCode"] = code
      sym_meta[matched_sym]["listedOn"] = "NSE + BSE"
    else:
      uid = (
          ticker
          if (ticker and not ticker.isdigit() and ticker not in sym_meta)
          else code
      )
      sym_meta[uid] = {
          "symbol": uid,
          "name": comp_name,
          "isin": isin,
          "bseCode": code,
          "exchange": "BSE",
          "listedOn": "BSE Only",
          "yfSymbol": f"{code}.BO",
          "sector": "BSE Equity",
          "faceValue": None,
          "bhavCmp": item["cmp"],
          "bhavPrev": item["prev"],
          "bhavVol": item["volume"],
      }
      if isin:
        isin_to_sym[isin] = uid
      if norm_n and len(norm_n) >= 5:
        name_to_sym[norm_n] = uid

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
  c1, c2, c3 = df.iloc[-3], df.iloc[-2], df.iloc[-1]
  o1, cl1 = float(c1["Open"]), float(c1["Close"])
  o2, h2, l2, cl2 = (
      float(c2["Open"]),
      float(c2["High"]),
      float(c2["Low"]),
      float(c2["Close"]),
  )
  o3, h3, l3, cl3 = (
      float(c3["Open"]),
      float(c3["High"]),
      float(c3["Low"]),
      float(c3["Close"]),
  )

  body1, body2, body3 = abs(cl1 - o1), abs(cl2 - o2), abs(cl3 - o3)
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


def merge_and_save_chart(sym, df, is_full_fetch=False):
  chart_path = os.path.join(CHARTS_DIR, f"{sym}.json")
  new_rows = []
  for idx, row in df.iterrows():
    dt_str = idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)[:10]
    v_val = int(row["Volume"]) if ("Volume" in row and pd.notna(row["Volume"])) else 0
    new_rows.append([
        dt_str,
        round(float(row["Open"]), 2),
        round(float(row["High"]), 2),
        round(float(row["Low"]), 2),
        round(float(row["Close"]), 2),
        v_val,
    ])

  if is_full_fetch or not os.path.exists(chart_path):
    save_json(chart_path, new_rows)
    return
  old_rows = load_json(chart_path, [])
  if not old_rows:
    save_json(chart_path, new_rows)
    return
  by_date = {r[0]: r for r in old_rows}
  for r in new_rows:
    by_date[r[0]] = r
  save_json(chart_path, [by_date[k] for k in sorted(by_date.keys())])


def process_batch(batch_syms, sym_meta, cache, existing_map, now_str, fetch_period="1y"):
  yf_tickers = [sym_meta[s]["yfSymbol"] for s in batch_syms]
  results = []
  try:
    data = yf.download(
        tickers=" ".join(yf_tickers),
        period=fetch_period,
        interval="1d",
        group_by="ticker",
        progress=False,
        threads=True,
    )
  except Exception:
    data = None

  for sym in batch_syms:
    meta = sym_meta[sym]
    yf_sym = meta["yfSymbol"]
    f = cache.get(sym) or cache.get(yf_sym) or existing_map.get(sym) or {}
    try:
      df = (
          (data[yf_sym] if len(yf_tickers) > 1 else data).dropna(
              subset=["Open", "High", "Low", "Close"]
          )
          if data is not None
          else None
      )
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

        w_close = close.resample("W-FRI").last().dropna()
        weekly_rsi = calc_rsi(w_close, 14) if len(w_close) >= 15 else rsi
        weekly_ema20 = (
            round(float(w_close.ewm(span=20, adjust=False).mean().iloc[-1]), 2)
            if len(w_close) >= 5
            else ema20
        )

        last_vol = int(vol.iloc[-1]) if pd.notna(vol.iloc[-1]) else 0
        avg_vol = int(vol.tail(20).mean()) if len(vol) >= 5 else last_vol
        if last_vol == 0 and avg_vol > 0:
          last_vol = avg_vol

        pattern_name, pattern_sig = detect_pattern(df)
        merge_and_save_chart(sym, df, is_full_fetch=(fetch_period == "max"))

        fv_final = (
            meta.get("faceValue")
            if meta.get("faceValue") is not None
            else f.get("fv", existing_map.get(sym, {}).get("fv", None))
        )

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
            "weeklyEma20": weekly_ema20,
            "rsi": rsi,
            "weeklyRsi": weekly_rsi,
            "volume": last_vol,
            "avgVolume": avg_vol,
            "marketCap": f.get("marketCap", 0),
            "pe": f.get("pe", 0),
            "peg": f.get("peg", 0),
            "evEbitda": f.get("evEbitda", 0),
            "roe": f.get("roe", 0),
            "roce": f.get("roce", 0),
            "debtToEquity": f.get("debtToEquity", 0),
            "dy": f.get("dy", existing_map.get(sym, {}).get("dy", 0)),
            "fv": fv_final,
            "promoterPledge": f.get(
                "promoterPledge", existing_map.get(sym, {}).get("promoterPledge", 0)
            ),
            "dvmScore": f.get("dvmScore", existing_map.get(sym, {}).get("dvmScore", 0)),
            "piotroski": f.get("piotroski", 0),
            "pattern": pattern_name,
            "patternSignal": pattern_sig,
            "lastUpdated": now_str,
        })
    except Exception:
      continue
  return results


def update_once():
  start_t = time.time()
  now_str = datetime.now(IST).strftime("%d-%b-%Y %I:%M:%S %p")
  print(f"\n[{now_str}] सुपर-फ़ास्ट NSE + BSE प्राइस, Weekly TF और पैटर्न अपडेट शुरू...")

  sym_meta = get_all_unique_symbols()
  all_syms = list(sym_meta.keys())
  if not all_syms:
    return

  cache = load_json(CACHE_FILE, {})
  existing_map = {s["symbol"]: s for s in load_json(STOCKS_FILE, [])}

  for sym, meta in sym_meta.items():
    if sym not in existing_map and meta.get("bhavCmp", 0) > 0:
      cmp = meta["bhavCmp"]
      prev = meta.get("bhavPrev") or cmp
      chg = round(((cmp - prev) / prev) * 100, 2) if prev > 0 else 0.0
      f = cache.get(sym, {})
      existing_map[sym] = {
          "symbol": sym,
          "isin": meta.get("isin", ""),
          "bseCode": meta.get("bseCode", ""),
          "exchange": meta.get("exchange", "BSE"),
          "listedOn": meta.get("listedOn", "BSE Only"),
          "yfSymbol": meta["yfSymbol"],
          "name": meta.get("name", sym),
          "sector": f.get("sector") or meta.get("sector", "BSE Equity"),
          "cmp": cmp,
          "changePct": chg,
          "ema20": 0,
          "ema50": 0,
          "ema200": 0,
          "weeklyEma20": 0,
          "rsi": 50,
          "weeklyRsi": 50,
          "volume": meta.get("bhavVol", 0),
          "avgVolume": meta.get("bhavVol", 0),
          "marketCap": f.get("marketCap", 0),
          "pe": f.get("pe", 0),
          "roe": f.get("roe", 0),
          "roce": f.get("roce", 0),
          "debtToEquity": f.get("debtToEquity", 0),
          "dy": f.get("dy", 0),
          "fv": meta.get("faceValue") if meta.get("faceValue") is not None else f.get("fv", None),
          "promoterPledge": f.get("promoterPledge", 0),
          "dvmScore": f.get("dvmScore", 0),
          "pattern": "None",
          "patternSignal": "Neutral",
          "lastUpdated": now_str,
      }

  new_chart_syms = [
      s for s in all_syms if not os.path.exists(os.path.join(CHARTS_DIR, f"{s}.json"))
  ]
  existing_chart_syms = [
      s for s in all_syms if os.path.exists(os.path.join(CHARTS_DIR, f"{s}.json"))
  ]

  for i in range(0, len(new_chart_syms[:300]), 150):
    for item in process_batch(
        new_chart_syms[i : i + 150],
        sym_meta,
        cache,
        existing_map,
        now_str,
        fetch_period="max",
    ):
      existing_map[item["symbol"]] = item

  for i in range(0, len(existing_chart_syms), 400):
    for item in process_batch(
        existing_chart_syms[i : i + 400],
        sym_meta,
        cache,
        existing_map,
        now_str,
        fetch_period="1y",
    ):
      existing_map[item["symbol"]] = item

  save_json(STOCKS_FILE, list(existing_map.values()))
  print(
      f"✅ कुल {len(existing_map)} यूनिक NSE+BSE स्टॉक्स अपडेट हो गए ({round(time.time() - start_t, 1)}s)।"
  )


if __name__ == "__main__":
  update_once()
