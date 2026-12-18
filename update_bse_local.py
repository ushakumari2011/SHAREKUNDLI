import os
import json
import time
import math
import yfinance as yf

FUNDAMENTALS_DIR = "fundamentals"
MAX_STOCKS_TO_UPDATE = 150  # चाहें तो 100 या 150 भी कर सकते हैं

def clean_num(val):
    if val is None:
        return None
    try:
        f = float(val)
        if math.isnan(f) or math.isinf(f):
            return None
        return f
    except (ValueError, TypeError):
        return None

def get_val(df, keys, default=0.0):
    if df is None or df.empty:
        return default
    col = df.columns[0]
    for k in keys:
        if k in df.index:
            v = clean_num(df.loc[k, col])
            if v is not None:
                return v
    return default

def df_to_dict_crores(df, limit=12):
    out = {}
    if df is None or df.empty:
        return out
    cols = list(df.columns)[:limit]
    for col in cols:
        label = col.strftime("%b %Y") if hasattr(col, "strftime") else str(col)
        row_data = {}
        for idx in df.index:
            v = clean_num(df.loc[idx, col])
            if v is not None:
                row_data[str(idx)] = round(v / 1e7, 2)
        if row_data:
            out[label] = row_data
    return out

def merge_periods(old_d, new_d, limit=16):
    merged = dict(old_d) if isinstance(old_d, dict) else {}
    if isinstance(new_d, dict):
        for k, v in new_d.items():
            if k in merged and isinstance(merged[k], dict) and isinstance(v, dict):
                merged[k].update(v)
            else:
                merged[k] = v
    if len(merged) > limit:
        keys = list(merged.keys())[:limit]
        merged = {k: merged[k] for k in keys}
    return merged

def fetch_full_bse_from_yfinance(sym):
    bo_sym = f"{sym}.BO"
    try:
        tk = yf.Ticker(bo_sym)
        info = tk.info or {}

        # 1. सेक्टर और इंडस्ट्री
        sec = info.get("sector") or ""
        ind = info.get("industry") or ""
        sector = f"{sec} - {ind}" if (sec and ind) else (sec or ind)

        # 2. बिज़नेस ओवरव्यू
        biz_summary = (info.get("longBusinessSummary") or "").strip()

        # 3. वित्तीय स्टेटमेंट्स
        q_fin_df = tk.quarterly_financials
        fin_df = tk.financials
        bs_df = tk.balance_sheet
        cf_df = tk.cashflow

        # 4. ROE & ROCE
        roe = 0.0
        raw_roe = clean_num(info.get("returnOnEquity"))
        if raw_roe is not None:
            roe = round(raw_roe * 100, 2)

        roce = 0.0
        if fin_df is not None and not fin_df.empty and bs_df is not None and not bs_df.empty:
            ebit = get_val(fin_df, ["EBIT", "Operating Income", "OperatingIncome"], 0.0)
            if ebit == 0.0:
                ebt = get_val(fin_df, ["Pretax Income", "Income Before Tax"], 0.0)
                interest = get_val(fin_df, ["Interest Expense", "Interest Expense Non Operating"], 0.0)
                ebit = ebt + interest

            total_assets = get_val(bs_df, ["Total Assets"], 0.0)
            curr_liab = get_val(bs_df, ["Current Liabilities", "Total Current Liabilities"], 0.0)
            cap_employed = total_assets - curr_liab

            if cap_employed <= 0:
                equity = get_val(bs_df, ["Stockholders Equity", "Total Equity Gross Minority Interest"], 0.0)
                debt = get_val(bs_df, ["Total Debt", "Long Term Debt"], 0.0)
                cap_employed = equity + debt

            if ebit != 0 and cap_employed > 0:
                roce = round((ebit / cap_employed) * 100, 2)

        # 5. सभी Ratios (सटीक keys के साथ)
        mcap_raw = clean_num(info.get("marketCap"))
        market_cap = round(mcap_raw / 1e7, 2) if mcap_raw else 0.0  # करोड़ ₹ में

        pe = round(clean_num(info.get("trailingPE")) or clean_num(info.get("forwardPE")) or 0.0, 2)
        pb = round(clean_num(info.get("priceToBook")) or 0.0, 2)
        peg = round(clean_num(info.get("pegRatio")) or clean_num(info.get("trailingPegRatio")) or 0.0, 2)
        ev_ebitda = round(clean_num(info.get("enterpriseToEbitda")) or 0.0, 2)

        dte_raw = clean_num(info.get("debtToEquity"))
        # yfinance debtToEquity प्रतिशत में देता है (जैसे 45.2 का मतलब 0.45)
        debt_to_equity = round(dte_raw / 100.0, 2) if dte_raw is not None else 0.0

        book_value = round(clean_num(info.get("bookValue")) or 0.0, 2)
        eps = round(clean_num(info.get("trailingEps")) or 0.0, 2)
        high_52 = round(clean_num(info.get("fiftyTwoWeekHigh")) or 0.0, 2)
        low_52 = round(clean_num(info.get("fiftyTwoWeekLow")) or 0.0, 2)
        # नए रेशियो (Dividend Yield, OPM, NPM, Current Ratio, P/S, EV)
        div_raw = clean_num(info.get("dividendYield"))
        dividend_yield = round(div_raw * 100, 2) if div_raw is not None else 0.0

        opm_raw = clean_num(info.get("operatingMargins"))
        opm = round(opm_raw * 100, 2) if opm_raw is not None else 0.0

        npm_raw = clean_num(info.get("profitMargins"))
        npm = round(npm_raw * 100, 2) if npm_raw is not None else 0.0

        current_ratio = round(clean_num(info.get("currentRatio")) or 0.0, 2)
        price_to_sales = round(clean_num(info.get("priceToSalesTrailing12Months")) or 0.0, 2)

        ev_raw = clean_num(info.get("enterpriseValue"))
        enterprise_value = round(ev_raw / 1e7, 2) if ev_raw else 0.0

        face_value = round(clean_num(info.get("faceValue")) or 0.0, 2)

        # Interest Coverage = EBIT / Interest Expense
        interest_cov = 0.0
        if fin_df is not None and not fin_df.empty:
            ebit_val = get_val(fin_df, ["EBIT", "Operating Income"], 0.0)
            int_val = abs(get_val(fin_df, ["Interest Expense", "Interest Expense Non Operating"], 0.0))
            if int_val > 0:
                interest_cov = round(ebit_val / int_val, 2)

        return {
            "sector": sector,
            "businessOverview": biz_summary,
            "roce": roce,
            "roe": roe,
            "ratios": {
                "marketCap": market_cap,
                "pe": pe,
                "pb": pb,
                "peg": peg,
                "evEbitda": ev_ebitda,
                "roe": roe,
                "roce": roce,
                "debtToEquity": debt_to_equity,
                "bookValue": book_value,
                "eps": eps,
                "fiftyTwoWeekHigh": high_52,
                "fiftyTwoWeekLow": low_52,
                "dividendYield": dividend_yield,
                "faceValue": face_value,
                "opm": opm,
                "npm": npm,
                "currentRatio": current_ratio,
                "priceToSales": price_to_sales,
                "enterpriseValue": enterprise_value,
                "interestCoverage": interest_cov,
            },
            "quarterlyResults": df_to_dict_crores(q_fin_df, limit=12),
            "profitLoss": df_to_dict_crores(fin_df, limit=10),
            "balanceSheet": df_to_dict_crores(bs_df, limit=10),
            "cashFlow": df_to_dict_crores(cf_df, limit=10),
        }

    except Exception as e:
        print(f"  Error {bo_sym}: {e}")
        return None

def main():
    if not os.path.exists(FUNDAMENTALS_DIR):
        print(f"Error: '{FUNDAMENTALS_DIR}' फ़ोल्डर नहीं मिला!")
        return

    updated = 0
    for fname in sorted(os.listdir(FUNDAMENTALS_DIR)):
        if not fname.endswith(".json"):
            continue
        if updated >= MAX_STOCKS_TO_UPDATE:
            break

        sym = fname[:-5]
        fpath = os.path.join(FUNDAMENTALS_DIR, fname)

        with open(fpath, "r", encoding="utf-8") as f:
            stock = json.load(f)

        bse_code = str(stock.get("bseCode") or "")
        if not bse_code or bse_code.startswith("800"):
            continue

        is_bse_only = stock.get("exchange") == "BSE" or stock.get("listedOn") == "BSE Only"
        existing_ratios = stock.get("ratios") if isinstance(stock.get("ratios"), dict) else {}

        needs_data = (
            not existing_ratios.get("marketCap")
            or not existing_ratios.get("roe")
            or not existing_ratios.get("roce")
            or not stock.get("businessOverview")
            or not stock.get("quarterlyResults")
            or not stock.get("profitLoss")
            or not stock.get("balanceSheet")
            or stock.get("sector") in ("", "BSE Equity", None)
        )

        if is_bse_only and needs_data:
            print(f"Checking {sym}.BO ({bse_code})...")
            res = fetch_full_bse_from_yfinance(sym)
            time.sleep(0.5)

            if not res:
                continue

            changed = False
            # अगर sector खाली या सिर्फ "BSE Equity" हो तो असली Sector से बदल दें
            if res["sector"] and stock.get("sector") in ("", "BSE Equity", None):
                stock["sector"] = res["sector"]
                changed = True
            if res["businessOverview"] and not stock.get("businessOverview"):
                stock["businessOverview"] = res["businessOverview"]
                changed = True
            if res["roce"]:
                stock["roce"] = res["roce"]
                changed = True
            if res["roe"]:
                stock["roe"] = res["roe"]
                changed = True

            # ratios ऑब्जेक्ट में सभी 12 वैल्यू भरें
            ratios_obj = dict(existing_ratios)
            for rk, rv in res["ratios"].items():
                if rv not in (None, 0, 0.0):
                    ratios_obj[rk] = rv
                    changed = True
            stock["ratios"] = ratios_obj

            for field in ["quarterlyResults", "profitLoss", "balanceSheet", "cashFlow"]:
                if res[field]:
                    stock[field] = merge_periods(stock.get(field), res[field])
                    changed = True

            if changed:
                with open(fpath, "w", encoding="utf-8") as f:
                    json.dump(stock, f, ensure_ascii=False, indent=2)
                print(
                    f"  -> UPDATED {fname}: MCap=₹{ratios_obj.get('marketCap', 0)}Cr, "
                    f"PE={ratios_obj.get('pe', 0)}, ROCE={ratios_obj.get('roce', 0)}%, "
                    f"ROE={ratios_obj.get('roe', 0)}%, Sector={stock.get('sector')}"
                )
                updated += 1

    print(f"\nकाम पूरा हुआ! कुल {updated} BSE-only फ़ाइलें पूरे Ratios और Sector के साथ अपडेट हुईं।")
    sync_master_stocks_data()

def sync_master_stocks_data():
    MASTER_FILE = "stocks_data.json"
    if not os.path.exists(MASTER_FILE):
        print(f"Warning: '{MASTER_FILE}' नहीं मिली!")
        return

    with open(MASTER_FILE, "r", encoding="utf-8") as f:
        master = json.load(f)

    items = master if isinstance(master, list) else master.values()
    synced_count = 0
    sync_fields = ["marketCap", "pe", "peg", "evEbitda", "roe", "roce", "debtToEquity"]

    for item in items:
        if not isinstance(item, dict):
            continue
        sym = item.get("symbol")
        if not sym:
            continue

        fpath = os.path.join(FUNDAMENTALS_DIR, f"{sym}.json")
        if not os.path.exists(fpath):
            continue

        try:
            with open(fpath, "r", encoding="utf-8") as f:
                stock = json.load(f)
        except Exception:
            continue

        ratios = stock.get("ratios") if isinstance(stock.get("ratios"), dict) else {}
        changed = False

        new_sec = stock.get("sector")
        if new_sec and new_sec not in ("", "BSE Equity", None) and item.get("sector") != new_sec:
            item["sector"] = new_sec
            changed = True

        for key in sync_fields:
            val = ratios.get(key)
            if val not in (None, 0, 0.0) and item.get(key) != val:
                item[key] = val
                changed = True

        if changed:
            synced_count += 1

    if synced_count > 0:
        with open(MASTER_FILE, "w", encoding="utf-8") as f:
            json.dump(master, f, ensure_ascii=False, indent=2)
        print(f"मास्टर फ़ाइल सिंक हुई: {MASTER_FILE} में कुल {synced_count} शेयरों के आँकड़े अपडेट किए गए।")
    else:
        print(f"{MASTER_FILE} पहले से ही अप-टू-डेट है।")

if __name__ == "__main__":
    main()

