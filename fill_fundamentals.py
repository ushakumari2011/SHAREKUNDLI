import os
import json
import math
import time
import urllib.parse
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
import pandas as pd
import requests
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

def safe_df_to_dict(df, max_cols=12):
    if df is None or df.empty:
        return {}
    out = {}
    cols = list(df.columns)[:max_cols]
    for col in cols:
        year_label = str(col)[:10]
        col_data = {}
        for idx, val in df[col].items():
            if pd.notna(val):
                col_data[str(idx)] = round(float(val) / 1e7, 2)
        out[year_label] = col_data
    return out

def get_val(df, keys, col_idx=0):
    if df is None or df.empty or df.shape[1] <= col_idx:
        return None
    for k in keys:
        if k in df.index:
            val = df.iloc[df.index.get_loc(k), col_idx]
            if pd.notna(val):
                return float(val)
    return None

def calculate_piotroski_score(bs, fin, cf):
    score = 0
    reasons = []
    try:
        ni_curr = get_val(fin, ["Net Income", "Net Income Common Stockholders"], 0)
        ta_curr = get_val(bs, ["Total Assets"], 0)
        if ni_curr is not None and ni_curr > 0:
            score += 1
            reasons.append("सकारात्मक शुद्ध मुनाफ़ा")

        ocf_curr = get_val(cf, ["Operating Cash Flow", "Total Cash From Operating Activities"], 0)
        if ocf_curr is not None and ocf_curr > 0:
            score += 1
            reasons.append("मज़बूत ऑपरेटिंग कैश फ़्लो")

        ni_prev = get_val(fin, ["Net Income", "Net Income Common Stockholders"], 1)
        ta_prev = get_val(bs, ["Total Assets"], 1)
        if all(x is not None and x != 0 for x in [ni_curr, ta_curr, ni_prev, ta_prev]):
            if (ni_curr / ta_curr) > (ni_prev / ta_prev):
                score += 1
                reasons.append("ROA में सुधार")

        if ocf_curr is not None and ni_curr is not None and ocf_curr > ni_curr:
            score += 1
            reasons.append("उच्च कमाई गुणवत्ता (OCF > Net Profit)")

        debt_curr = get_val(bs, ["Long Term Debt", "Total Debt"], 0) or 0
        debt_prev = get_val(bs, ["Long Term Debt", "Total Debt"], 1) or 0
        if debt_curr <= debt_prev:
            score += 1
            reasons.append("कर्ज़ स्थिर या कम हुआ")

        ca_curr = get_val(bs, ["Current Assets", "Total Current Assets"], 0)
        cl_curr = get_val(bs, ["Current Liabilities", "Total Current Liabilities"], 0)
        ca_prev = get_val(bs, ["Current Assets", "Total Current Assets"], 1)
        cl_prev = get_val(bs, ["Current Liabilities", "Total Current Liabilities"], 1)
        if all(x is not None and x > 0 for x in [ca_curr, cl_curr, ca_prev, cl_prev]):
            if (ca_curr / cl_curr) > (ca_prev / cl_prev):
                score += 1
                reasons.append("Current Ratio में सुधार")

        sh_curr = get_val(bs, ["Ordinary Shares Number", "Share Issued"], 0)
        sh_prev = get_val(bs, ["Ordinary Shares Number", "Share Issued"], 1)
        if sh_curr is not None and sh_prev is not None and sh_curr <= sh_prev:
            score += 1
            reasons.append("इक्विटी डाइल्यूशन नहीं")

        gp_curr = get_val(fin, ["Gross Profit"], 0)
        rev_curr = get_val(fin, ["Total Revenue", "Operating Revenue"], 0)
        gp_prev = get_val(fin, ["Gross Profit"], 1)
        rev_prev = get_val(fin, ["Total Revenue", "Operating Revenue"], 1)
        if all(x is not None and x > 0 for x in [gp_curr, rev_curr, gp_prev, rev_prev]):
            if (gp_curr / rev_curr) > (gp_prev / rev_prev):
                score += 1
                reasons.append("ग्रॉस मार्जिन बढ़ा")

        if all(x is not None and x > 0 for x in [rev_curr, ta_curr, rev_prev, ta_prev]):
            if (rev_curr / ta_curr) > (rev_prev / ta_prev):
                score += 1
                reasons.append("एसेट टर्नओवर बढ़ा")
    except Exception:
        pass
    return score, reasons

def calc_cagr(fin, keys):
    if fin is None or fin.empty or fin.shape[1] < 2:
        return None
    years = min(fin.shape[1] - 1, 3)
    latest = get_val(fin, keys, 0)
    oldest = get_val(fin, keys, years)
    if latest and oldest and latest > 0 and oldest > 0:
        return round(((latest / oldest) ** (1 / years) - 1) * 100, 2)
    return None

def analyze_technical_levels(hist_df, stock_row):
    cmp_val = float(stock_row.get("cmp") or stock_row.get("price") or 0)
    ema20 = float(stock_row.get("ema20") or 0)
    ema50 = float(stock_row.get("ema50") or 0)
    ema200 = float(stock_row.get("ema200") or 0)
    rsi = float(stock_row.get("rsi") or 50)

    support = round(cmp_val * 0.94, 2)
    resistance = round(cmp_val * 1.08, 2)
    pattern = "Sideways / Consolidation"
    trend = "Neutral"

    if hist_df is not None and not hist_df.empty and len(hist_df) >= 20:
        recent = hist_df.tail(30)
        cmp_val = round(float(hist_df["Close"].iloc[-1]), 2)
        support = round(float(recent["Low"].min()), 2)
        resistance = round(float(recent["High"].max()), 2)

        if cmp_val > ema20 > ema50 > ema200 and ema200 > 0:
            pattern = "Strong Bullish Uptrend (All EMAs Aligned)"
            trend = "Bullish"
        elif cmp_val >= resistance * 0.985 and rsi > 55:
            pattern = "Resistance Breakout Zone"
            trend = "Bullish"
        elif rsi < 35 and cmp_val <= support * 1.03:
            pattern = "Oversold Support Reversal Zone"
            trend = "Potential Bounce"
        elif cmp_val < ema50 < ema200 and ema200 > 0:
            pattern = "Bearish Downtrend (Below Major EMAs)"
            trend = "Bearish"

    risk = max(cmp_val - support, cmp_val * 0.04)
    stop_loss = round(max(cmp_val - risk, 1), 2)
    target_1 = round(cmp_val + (risk * 1.5), 2)
    target_2 = round(cmp_val + (risk * 2.5), 2)

    return {
        "cmp": cmp_val,
        "ema20": ema20,
        "ema50": ema50,
        "ema200": ema200,
        "rsi": rsi,
        "pattern": pattern,
        "trend": trend,
        "support": support,
        "resistance": resistance,
        "illustrativeStopLoss": stop_loss,
        "illustrativeTarget1": target_1,
        "illustrativeTarget2": target_2
    }

def fetch_strict_company_news(clean_name, sym, extra_keywords="", limit=4):
    items = []
    try:
        query_str = f'("{clean_name}" OR "{sym}") {extra_keywords}'.strip()
        q = urllib.parse.quote(query_str)
        url = f"https://news.google.com/rss/search?q={q}&hl=en-IN&gl=IN&ceid=IN:en"
        resp = requests.get(url, timeout=6, headers={"User-Agent": "Mozilla/5.0"})
        if resp.status_code == 200:
            root = ET.fromstring(resp.text)
            first_word = clean_name.split()[0].lower() if clean_name else sym.lower()
            sym_low = sym.lower()

            for item in root.findall("./channel/item"):
                title = item.findtext("title") or ""
                title_low = title.lower()
                if (len(first_word) >= 3 and first_word in title_low) or (len(sym_low) >= 3 and sym_low in title_low):
                    link = item.findtext("link") or ""
                    pub_date = (item.findtext("pubDate") or "")[:16]
                    source = item.findtext("source") or "Market News"
                    items.append({
                        "title": title,
                        "link": link,
                        "date": pub_date,
                        "source": source
                    })
                    if len(items) >= limit:
                        break
    except Exception:
        pass
    return items

def fetch_nse_concalls_and_filings(sym):
    filings = []
    try:
        session = requests.Session()
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json, text/plain, */*",
            "Referer": f"https://www.nseindia.com/get-quotes/equity?symbol={sym}"
        }
        session.get("https://www.nseindia.com", headers=headers, timeout=5)
        api_url = f"https://www.nseindia.com/api/corporate-announcements?index=equities&symbol={urllib.parse.quote(sym)}"
        r = session.get(api_url, headers=headers, timeout=6)
        if r.status_code == 200:
            data = r.json()
            if isinstance(data, list):
                priority_kw = ("concall", "transcript", "earnings call", "investor presentation", "financial result", "outcome of board", "dividend")
                sorted_ann = sorted(
                    data[:35],
                    key=lambda x: 0 if any(k in (x.get("desc", "") + " " + x.get("attchmntText", "")).lower() for k in priority_kw) else 1
                )
                for ann in sorted_ann[:6]:
                    desc = ann.get("desc") or ann.get("attchmntText") or "NSE Announcement"
                    pdf_url = ann.get("attchmntFile") or f"https://www.nseindia.com/get-quotes/equity?symbol={sym}"
                    dt = (ann.get("an_dt") or "")[:16]
                    is_concall = any(k in (desc + " " + (ann.get("attchmntText") or "")).lower() for k in ("concall", "transcript", "earnings call", "presentation"))
                    filings.append({
                        "title": desc,
                        "detail": (ann.get("attchmntText") or "")[:140],
                        "pdfUrl": pdf_url,
                        "date": dt,
                        "type": "Concall / PPT" if is_concall else "NSE Filing"
                    })
    except Exception:
        pass
    return filings

def get_priority(s):
    path = f"fundamentals/{s['symbol']}.json"
    if not os.path.exists(path) or os.path.getsize(path) <= 2200:
        return 0
    return os.path.getmtime(path)

sorted_stocks = sorted(stocks, key=get_priority)
batch = sorted_stocks[:250]

def process_stock(s):
    sym = s["symbol"]
    comp_name = s.get("name", sym)
    out_file = f"fundamentals/{sym}.json"
    try:
        time.sleep(0.3)
        tk = yf.Ticker(f"{sym}.NS")
        info = tk.info or {}

        bs_df = tk.balance_sheet
        fin_df = tk.financials
        q_fin_df = tk.quarterly_financials
        cf_df = tk.cashflow
        hist_df = tk.history(period="3mo", interval="1d")

        existing_data = {}
        if os.path.exists(out_file):
            try:
                with open(out_file, "r", encoding="utf-8") as ef:
                    existing_data = json.load(ef)
            except Exception:
                existing_data = {}

        def merge_periods(old_dict, new_dict, limit=12):
            merged = dict(old_dict or {})
            merged.update(new_dict or {})
            sorted_keys = sorted(merged.keys(), reverse=True)[:limit]
            return {k: merged[k] for k in sorted_keys}

        bs = merge_periods(existing_data.get("balanceSheet"), safe_df_to_dict(bs_df, 12), 10)
        pl = merge_periods(existing_data.get("profitLoss"), safe_df_to_dict(fin_df, 12), 10)
        q_pl = merge_periods(existing_data.get("quarterlyResults"), safe_df_to_dict(q_fin_df, 12), 12)
        cf = merge_periods(existing_data.get("cashFlow"), safe_df_to_dict(cf_df, 12), 10)

        if not info and not bs and not pl:
            return sym, None

        mcap = round((info.get("marketCap") or 0) / 1e7, 2)
        pe = round(info.get("trailingPE") or 0, 2)
        pb = round(info.get("priceToBook") or 0, 2)
        roe = round((info.get("returnOnEquity") or 0) * 100, 2)
        roce = round((info.get("returnOnAssets") or 0) * 100, 2)
        de = round((info.get("debtToEquity") or 0) / 100, 2)
        bv = round(info.get("bookValue") or 0, 2)
        eps = round(info.get("trailingEps") or 0, 2)
        sector = info.get("sector") or s.get("sector") or "NSE Equity"
        industry = info.get("industry") or ""

        graham_value = round(math.sqrt(22.5 * eps * bv), 2) if (eps > 0 and bv > 0) else 0

        promoter_hold = round((info.get("heldPercentInsiders") or 0) * 100, 2)
        inst_hold = round((info.get("heldPercentInstitutions") or 0) * 100, 2)
        public_hold = round(max(0, 100 - promoter_hold - inst_hold), 2) if (promoter_hold or inst_hold) else 0

        top_investors = []
        try:
            ih_df = tk.institutional_holders
            if ih_df is not None and not ih_df.empty:
                for _, row in ih_df.head(6).iterrows():
                    holder_name = str(row.get("Holder") or "")
                    pct_held = row.get("pctHeld") or row.get("% Out") or 0
                    if holder_name:
                        top_investors.append({
                            "name": holder_name,
                            "pct": round(float(pct_held) * 100, 2) if float(pct_held) < 1 else round(float(pct_held), 2)
                        })
        except Exception:
            pass

        upcoming_events = {
            "nextEarningsDate": "घोषणा प्रतीक्षित",
            "exDividendDate": "-",
            "lastDividendAmount": "-",
            "dividendHistory": []
        }
        try:
            cal = tk.calendar
            if isinstance(cal, dict) and cal.get("Earnings Date"):
                ed = cal["Earnings Date"]
                upcoming_events["nextEarningsDate"] = str(ed[0])[:10] if isinstance(ed, list) else str(ed)[:10]
            if info.get("exDividendDate"):
                upcoming_events["exDividendDate"] = time.strftime("%Y-%m-%d", time.gmtime(info["exDividendDate"]))
            if info.get("lastDividendValue"):
                upcoming_events["lastDividendAmount"] = f"₹{info['lastDividendValue']}"

            divs = tk.dividends
            if divs is not None and not divs.empty:
                recent_divs = divs.tail(5)[::-1]
                for dt_idx, div_val in recent_divs.items():
                    upcoming_events["dividendHistory"].append({
                        "date": str(dt_idx)[:10],
                        "amount": round(float(div_val), 2)
                    })
        except Exception:
            pass

        f_score, f_reasons = calculate_piotroski_score(bs_df, fin_df, cf_df)
        sales_cagr = calc_cagr(fin_df, ["Total Revenue", "Operating Revenue"])
        profit_cagr = calc_cagr(fin_df, ["Net Income", "Net Income Common Stockholders"])
        tech_data = analyze_technical_levels(hist_df, s)

        health_score = 5.0
        if f_score >= 7: health_score += 1.5
        elif f_score <= 3: health_score -= 1.0
        if roe >= 15: health_score += 1.5
        elif roe < 8: health_score -= 0.5
        if 0 <= de <= 0.5: health_score += 1.0
        elif de > 1.5: health_score -= 1.0
        if profit_cagr and profit_cagr > 12: health_score += 1.0
        health_score = round(min(10.0, max(1.0, health_score)), 1)

        pros, cons = [], []
        if f_score >= 7:
            pros.append({"title": f"मज़बूत Piotroski F-Score ({f_score}/9)", "detail": "कंपनी की लाभप्रदता, कैश फ़्लो और बैलेंस शीट के अधिकांश मानक सकारात्मक हैं।"})
        elif f_score <= 3:
            cons.append({"title": f"कमज़ोर Piotroski F-Score ({f_score}/9)", "detail": "मार्जिन, कैश फ़्लो या कर्ज़ के मोर्चे पर वित्तीय कमज़ोरी दिख रही है।"})

        if roe >= 15:
            pros.append({"title": f"उच्च ROE ({roe}%)", "detail": "कंपनी अपने शेयरधारकों की पूंजी पर बेहतरीन रिटर्न कमा रही है।"})
        elif 0 < roe < 8:
            cons.append({"title": f"कम ROE ({roe}%)", "detail": "पूंजी पर मिलने वाला रिटर्न अपेक्षाकृत कम है।"})

        if 0 <= de < 0.5:
            pros.append({"title": f"लगभग कर्ज़-मुक्त (Debt/Equity: {de})", "detail": "ब्याज खर्च कम होने से कंपनी का मुनाफ़ा सुरक्षित रहता है।"})
        elif de > 1.2:
            cons.append({"title": f"उच्च कर्ज़ स्तर (Debt/Equity: {de})", "detail": "कर्ज़ अधिक होने से ब्याज दरों में बदलाव का असर मुनाफ़े पर पड़ सकता है।"})

        if sales_cagr and sales_cagr > 12:
            pros.append({"title": f"तेज़ सेल्स ग्रोथ (3Y CAGR: {sales_cagr}%)", "detail": "कंपनी के उत्पादों/सेवाओं की मांग लगातार बढ़ रही है।"})
        if profit_cagr and profit_cagr > 15:
            pros.append({"title": f"मज़बूत प्रॉफ़िट ग्रोथ (3Y CAGR: {profit_cagr}%)", "detail": "शुद्ध मुनाफ़े में सालाना तेज़ बढ़ोतरी दर्ज की गई है।"})
        elif profit_cagr and profit_cagr < 0:
            cons.append({"title": f"मुनाफ़े में गिरावट (3Y CAGR: {profit_cagr}%)", "detail": "पिछले वर्षों की तुलना में कंपनी के शुद्ध लाभ में कमी आई है।"})

        clean_name = comp_name.replace("Limited", "").replace("Ltd.", "").replace("Ltd", "").strip()
        latest_news = fetch_strict_company_news(clean_name, sym, "share news OR results", 4)
        future_plans = fetch_strict_company_news(clean_name, sym, "expansion OR capex OR order OR future plan", 3)
        fund_commentary = fetch_strict_company_news(clean_name, sym, "target price OR brokerage OR mutual fund", 3)
        corporate_actions = fetch_strict_company_news(clean_name, sym, "dividend OR concall OR transcript OR quarterly", 3)
        nse_filings_list = fetch_nse_concalls_and_filings(sym)

        cache_entry = {
            "sector": sector,
            "industry": industry,
            "marketCap": mcap,
            "pe": pe,
            "roe": roe,
            "roce": roce,
            "debtToEquity": de,
            "piotroski": f_score,
            "healthScore": health_score
        }

        detail_data = {
            "symbol": sym,
            "name": info.get("longName") or comp_name,
            "sector": sector,
            "industry": industry,
            "businessOverview": info.get("longBusinessSummary", ""),
            "companyWebsite": info.get("website", ""),
            "healthScore": health_score,
            "grahamFairValue": graham_value,
            "upcomingEvents": upcoming_events,
            "nseFilings": nse_filings_list,
            "technicalAnalysis": tech_data,
            "piotroski": {
                "score": f_score,
                "maxScore": 9,
                "rating": "Strong" if f_score >= 7 else ("Average" if f_score >= 4 else "Weak"),
                "points": f_reasons
            },
            "growth": {
                "salesCagr": sales_cagr,
                "profitCagr": profit_cagr
            },
            "shareholding": {
                "promoter": promoter_hold,
                "institutions": inst_hold,
                "public": public_hold,
                "topInvestors": top_investors
            },
            "pros": pros,
            "cons": cons,
            "morningNews": latest_news,
            "futurePlans": future_plans,
            "fundHouseCommentary": fund_commentary,
            "corporateNews": corporate_actions,
            "ratios": {
                "marketCap": mcap,
                "pe": pe,
                "pb": pb,
                "roe": roe,
                "roce": roce,
                "debtToEquity": de,
                "dividendYield": round((info.get("dividendYield") or 0) * 100, 2),
                "bookValue": bv,
                "eps": eps,
                "fiftyTwoWeekHigh": info.get("fiftyTwoWeekHigh", 0),
                "fiftyTwoWeekLow": info.get("fiftyTwoWeekLow", 0),
            },
            "quarterlyResults": q_pl,
            "profitLoss": pl,
            "balanceSheet": bs,
            "cashFlow": cf
        }

        with open(out_file, "w", encoding="utf-8") as out:
            json.dump(detail_data, out, ensure_ascii=False)

        return sym, cache_entry
    except Exception:
        return sym, None

with ThreadPoolExecutor(max_workers=4) as executor:
    futures = [executor.submit(process_stock, s) for s in batch]
    for fut in as_completed(futures):
        sym, entry = fut.result()
        if entry:
            cache[sym] = entry

with open("fundamentals_cache.json", "w", encoding="utf-8") as f:
    json.dump(cache, f, ensure_ascii=False)

print(f"Batch Completed! Updated 250 stocks. Total cached: {len(cache)}")
