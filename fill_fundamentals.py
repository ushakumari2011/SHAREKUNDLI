import os
import re
import csv
import io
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

def normalize_company_name(name):
    """कंपनी के नाम से Limited, Ltd, India, Industries आदि हटाकर सटीक मिलान के लिए मानक नाम बनाता है"""
    if not name:
        return ""
    s = name.upper()
    s = re.sub(r"\b(LIMITED|LTD|PRIVATE|PVT|INDIA|INDUSTRIES|CORP|CORPORATION|COMPANY|CO|ENTERPRISES)\b", "", s)
    s = re.sub(r"[^A-Z0-9]", "", s)
    return s

def sync_zero_duplicate_nse_bse(existing_stocks):
    """NSE और BSE की सभी कंपनियों को जोड़ता है, लेकिन एक ही कंपनी को दोबारा रिपीट नहीं होने देता"""
    by_sym = {}
    isin_to_sym = {}
    name_to_sym = {}

    # पहले मौजूदा stocks_data.json से डेटा लोड करें और डुप्लिकेट साफ़ करें
    for s in existing_stocks:
        sym = (s.get("symbol") or "").strip().upper()
        if not sym:
            continue
        norm_n = normalize_company_name(s.get("name") or sym)
        isin = (s.get("isin") or "").strip().upper()

        if isin and isin in isin_to_sym:
            continue
        if norm_n and len(norm_n) >= 5 and norm_n in name_to_sym:
            continue

        s.setdefault("exchange", "NSE")
        by_sym[sym] = s
        if isin:
            isin_to_sym[isin] = sym
        if norm_n and len(norm_n) >= 5:
            name_to_sym[norm_n] = sym

    added_nse = 0
    added_bse = 0
    headers = {"User-Agent": "Mozilla/5.0"}

    # चरण 1: NSE की आधिकारिक इक्विटी सूची (ISIN सहित) सिंक करें
    try:
        nse_url = "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv"
        resp = requests.get(nse_url, headers=headers, timeout=12)
        if resp.status_code == 200 and "SYMBOL" in resp.text[:300]:
            reader = csv.DictReader(io.StringIO(resp.text))
            for row in reader:
                sym = (row.get("SYMBOL") or "").strip().upper()
                series = (row.get(" SERIES") or row.get("SERIES") or "").strip().upper()
                name = (row.get("NAME OF COMPANY") or "").strip()
                isin = (row.get(" ISIN NUMBER") or row.get("ISIN NUMBER") or "").strip().upper()
                if not sym or series not in ("EQ", "BE"):
                    continue

                norm_n = normalize_company_name(name or sym)
                if sym not in by_sym:
                    by_sym[sym] = {
                        "symbol": sym,
                        "isin": isin,
                        "name": name or sym,
                        "exchange": "NSE",
                        "listedOn": "NSE",
                        "yfSymbol": f"{sym}.NS",
                        "sector": "NSE Equity",
                        "cmp": 0,
                        "changePct": 0,
                        "rsi": 50,
                        "ema20": 0,
                        "ema50": 0,
                        "ema200": 0,
                        "pattern": "Synced Equity",
                        "patternSignal": "Neutral"
                    }
                    added_nse += 1
                else:
                    by_sym[sym]["exchange"] = "NSE"
                    by_sym[sym]["yfSymbol"] = f"{sym}.NS"
                    if isin:
                        by_sym[sym]["isin"] = isin
                    if name and (not by_sym[sym].get("name") or by_sym[sym]["name"] == sym):
                        by_sym[sym]["name"] = name

                if isin:
                    isin_to_sym[isin] = sym
                if norm_n and len(norm_n) >= 5:
                    name_to_sym[norm_n] = sym
    except Exception as e:
        print(f"NSE sync warning: {e}")

    # चरण 2: BSE की सभी सक्रिय कंपनियाँ सिंक करें (ISIN, Symbol और Name से डुप्लिकेट रोकते हुए)
    try:
        bse_api = "https://api.bseindia.com/BseIndiaAPI/api/ListofScripData/w?Group=&Scripcode=&industry=&segment=Equity&status=Active"
        bse_headers = {
            "User-Agent": "Mozilla/5.0",
            "Referer": "https://www.bseindia.com/",
            "Origin": "https://www.bseindia.com"
        }
        rb = requests.get(bse_api, headers=bse_headers, timeout=15)
        if rb.status_code == 200:
            bse_list = rb.json()
            if isinstance(bse_list, list):
                for item in bse_list:
                    scrip_id = (item.get("scrip_id") or "").strip().upper()
                    scrip_cd = str(item.get("SCRIP_CD") or "").strip()
                    comp_name = (item.get("Scrip_Name") or item.get("LONG_NAME") or scrip_id).strip()
                    isin = (item.get("ISIN_NUMBER") or "").strip().upper()
                    industry = (item.get("INDUSTRY") or "BSE Equity").strip()
                    if not scrip_id:
                        continue

                    norm_n = normalize_company_name(comp_name)

                    # जाँचें कि क्या यह कंपनी पहले से NSE पर मौजूद है (ISIN, Symbol या Name से)
                    matched_sym = None
                    if isin and isin in isin_to_sym:
                        matched_sym = isin_to_sym[isin]
                    elif scrip_id in by_sym:
                        matched_sym = scrip_id
                    elif norm_n and len(norm_n) >= 5 and norm_n in name_to_sym:
                        matched_sym = name_to_sym[norm_n]

                    if matched_sym:
                        # पहले से मौजूद कंपनी में केवल उसका BSE कोड जोड़ दें (दोबारा एंट्री न बनाएं!)
                        by_sym[matched_sym]["bseCode"] = scrip_cd
                        by_sym[matched_sym]["listedOn"] = "NSE + BSE"
                        if isin and not by_sym[matched_sym].get("isin"):
                            by_sym[matched_sym]["isin"] = isin
                    else:
                        # यह कंपनी केवल BSE पर लिस्टेड है, इसलिए इसे एक यूनिक कंपनी के रूप में जोड़ें
                        by_sym[scrip_id] = {
                            "symbol": scrip_id,
                            "isin": isin,
                            "bseCode": scrip_cd,
                            "name": comp_name,
                            "exchange": "BSE",
                            "listedOn": "BSE Only",
                            "yfSymbol": f"{scrip_id}.BO",
                            "sector": industry or "BSE Equity",
                            "cmp": 0,
                            "changePct": 0,
                            "rsi": 50,
                            "ema20": 0,
                            "ema50": 0,
                            "ema200": 0,
                            "pattern": "BSE Listed",
                            "patternSignal": "Neutral"
                        }
                        added_bse += 1
                        if isin:
                            isin_to_sym[isin] = scrip_id
                        if norm_n and len(norm_n) >= 5:
                            name_to_sym[norm_n] = scrip_id
    except Exception as e:
        print(f"BSE sync warning: {e}")

    updated_list = list(by_sym.values())
    with open("stocks_data.json", "w", encoding="utf-8") as f:
        json.dump(updated_list, f, ensure_ascii=False)
    print(f"Zero-Duplicate Sync Complete: +{added_nse} NSE, +{added_bse} BSE-Only added! Total Unique Companies: {len(updated_list)}")
    return updated_list

stocks = []
if os.path.exists("stocks_data.json"):
    with open("stocks_data.json", "r", encoding="utf-8") as f:
        stocks = json.load(f)

stocks = sync_zero_duplicate_nse_bse(stocks)

if not stocks:
    print("stocks_data.json खाली है!")
    exit(0)

cache = {}
if os.path.exists("fundamentals_cache.json"):
    try:
        with open("fundamentals_cache.json", "r", encoding="utf-8") as f:
            cache = json.load(f)
    except Exception:
        cache = {}

def clean_html_text(raw_html):
    if not raw_html:
        return ""
    text = re.sub(r"<[^>]+>", " ", str(raw_html))
    text = re.sub(r"\s+", " ", text).strip()
    return text[:380]

def safe_df_to_dict(df, max_cols=14):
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

def fetch_deep_yahoo_timeseries(yf_sym):
    q_hist = {}
    a_hist = {}
    try:
        headers = {"User-Agent": "Mozilla/5.0"}
        q_types = ",".join([
            "quarterlyTotalRevenue", "quarterlyOperatingRevenue", "quarterlyTotalExpenses",
            "quarterlyEBITDA", "quarterlyOperatingIncome", "quarterlyPretaxIncome",
            "quarterlyTaxProvision", "quarterlyNetIncome", "quarterlyBasicEPS",
            "quarterlyInterestExpense", "quarterlyReconciledDepreciation"
        ])
        q_url = f"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{yf_sym}?symbol={yf_sym}&type={q_types}&period1=1546300800&period2=1893456000"
        rq = requests.get(q_url, headers=headers, timeout=6)
        if rq.status_code == 200:
            res_list = rq.json().get("timeseries", {}).get("result", [])
            for item in res_list:
                meta_types = item.get("meta", {}).get("type", [])
                if not meta_types:
                    continue
                raw_key = meta_types[0].replace("quarterly", "")
                for entry in item.get(meta_types[0], []) or []:
                    dt = entry.get("asOfDate", "")[:10]
                    val = entry.get("reportedValue", {}).get("raw")
                    if dt and val is not None:
                        q_hist.setdefault(dt, {})
                        q_hist[dt][raw_key] = round(float(val), 2) if "EPS" in raw_key else round(float(val) / 1e7, 2)

        a_types = ",".join([
            "annualTotalRevenue", "annualOperatingRevenue", "annualTotalExpenses",
            "annualEBITDA", "annualOperatingIncome", "annualPretaxIncome",
            "annualTaxProvision", "annualNetIncome", "annualBasicEPS",
            "annualInterestExpense", "annualReconciledDepreciation"
        ])
        a_url = f"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{yf_sym}?symbol={yf_sym}&type={a_types}&period1=1451606400&period2=1893456000"
        ra = requests.get(a_url, headers=headers, timeout=6)
        if ra.status_code == 200:
            res_list = ra.json().get("timeseries", {}).get("result", [])
            for item in res_list:
                meta_types = item.get("meta", {}).get("type", [])
                if not meta_types:
                    continue
                raw_key = meta_types[0].replace("annual", "")
                for entry in item.get(meta_types[0], []) or []:
                    dt = entry.get("asOfDate", "")[:10]
                    val = entry.get("reportedValue", {}).get("raw")
                    if dt and val is not None:
                        a_hist.setdefault(dt, {})
                        a_hist[dt][raw_key] = round(float(val), 2) if "EPS" in raw_key else round(float(val) / 1e7, 2)
    except Exception:
        pass
    return q_hist, a_hist

def analyze_sales_trajectory(q_pl, a_pl, sales_cagr, profit_cagr, roe, de, future_news):
    periods = sorted((q_pl or {}).keys())
    q_sales = []
    q_opm = []
    for p in periods:
        row = q_pl[p] or {}
        s = row.get("Total Revenue") or row.get("TotalRevenue") or row.get("Operating Revenue") or row.get("OperatingRevenue")
        eb = row.get("EBITDA") or row.get("Normalized EBITDA") or row.get("Operating Income") or row.get("OperatingIncome")
        if s is not None and s > 0:
            q_sales.append((p, float(s)))
            if eb is not None:
                q_opm.append((p, round((float(eb) / float(s)) * 100, 1)))

    direction = "स्थिर / समेकन (Consolidation)"
    badge_color = "#38bdf8"
    qoq_change = None
    yoy_change = None
    drivers = []

    if len(q_sales) >= 2:
        latest_s, prev_s = q_sales[-1][1], q_sales[-2][1]
        if prev_s > 0:
            qoq_change = round(((latest_s - prev_s) / prev_s) * 100, 2)
    if len(q_sales) >= 5:
        latest_s, yoy_s = q_sales[-1][1], q_sales[-5][1]
        if yoy_s > 0:
            yoy_change = round(((latest_s - yoy_s) / yoy_s) * 100, 2)

    if (qoq_change is not None and qoq_change >= 5) or (yoy_change is not None and yoy_change >= 12) or (sales_cagr and sales_cagr >= 15):
        direction = "ऊपर की ओर तेज़ विस्तार (Strong Upward Growth)"
        badge_color = "#10b981"
    elif (qoq_change is not None and qoq_change <= -5) or (yoy_change is not None and yoy_change <= -8):
        direction = "दबाव / धीमी गति (Slowdown / Pressure)"
        badge_color = "#ef4444"
    elif (qoq_change is not None and qoq_change > 0) or (sales_cagr and sales_cagr > 5):
        direction = "धीरे-धीरे सुधार की दिशा (Steady Recovery)"
        badge_color = "#f59e0b"

    if qoq_change is not None:
        drivers.append(
            f"तिमाही आधार (QoQ) पर बिक्री में {'+' if qoq_change > 0 else ''}{qoq_change}% का बदलाव दर्ज हुआ है।"
        )
    if yoy_change is not None:
        drivers.append(
            f"पिछले साल की समान तिमाही (YoY) के मुकाबले राजस्व {'+' if yoy_change > 0 else ''}{yoy_change}% रहा है।"
        )
    if len(q_opm) >= 2:
        opm_diff = round(q_opm[-1][1] - q_opm[-2][1], 1)
        if opm_diff > 0.5:
            drivers.append(f"ऑपरेटिंग मार्जिन (OPM) बढ़कर {q_opm[-1][1]}% (+{opm_diff}%) हुआ है—यानी लागत नियंत्रण बेहतर हो रहा है।")
        elif opm_diff < -0.5:
            drivers.append(f"ऑपरेटिंग मार्जिन (OPM) घटकर {q_opm[-1][1]}% ({opm_diff}%) रह गया है—लागत का दबाव दिख रहा है।")

    if future_news:
        drivers.append(f"ताज़ा बिज़नेस ट्रिगर: {future_news[0].get('title', '')}")

    if not drivers:
        drivers.append("कंपनी का राजस्व सामान्य दायरे में चल रहा है; आगामी तिमाही नतीजों और ऑर्डर बुक पर नज़र रखें।")

    outlook_summary = (
        f"3-वर्षीय सेल्स CAGR {sales_cagr}% और प्रॉफ़िट CAGR {profit_cagr}% के आधार पर दीर्घावधि रुझान "
        f"{'सकारात्मक' if (sales_cagr or 0) > 8 else 'संतुलित'} है।"
        if sales_cagr is not None
        else "कंपनी की आगामी बिक्री दिशा के लिए तिमाही वॉल्यूम ग्रोथ और मार्जिन स्थिरता मुख्य निर्धारक रहेंगे।"
    )

    return {
        "direction": direction,
        "badgeColor": badge_color,
        "qoqChange": qoq_change,
        "yoyChange": yoy_change,
        "drivers": drivers,
        "outlookSummary": outlook_summary
    }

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
                    raw_desc = item.findtext("description") or ""
                    summary_txt = clean_html_text(raw_desc) or title
                    items.append({
                        "title": title,
                        "summary": summary_txt,
                        "link": link,
                        "date": pub_date,
                        "source": source
                    })
                    if len(items) >= limit:
                        break
    except Exception:
        pass
    return items

def fetch_exchange_concalls_and_filings(sym, exchange="NSE", bse_code=""):
    filings = []
    if exchange == "BSE" and bse_code:
        try:
            bse_url = f"https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=1&strCat=-1&strPrevDate=&strScrip={bse_code}&strSearch=P&strToDate=&strType=C&subcategory=-1"
            rb = requests.get(bse_url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.bseindia.com/"}, timeout=6)
            if rb.status_code == 200:
                rows = rb.json().get("Table", []) or []
                for ann in rows[:8]:
                    att = ann.get("ATTACHMENTNAME") or ""
                    if not att:
                        continue
                    pdf_url = f"https://www.bseindia.com/xml-data/corpfiling/AttachLive/{att}"
                    desc = ann.get("HEADLINE") or ann.get("NEWSSUB") or "BSE Filing PDF"
                    dt = (ann.get("NEWS_DT") or "")[:16]
                    filings.append({
                        "title": desc,
                        "detail": (ann.get("MORE") or "")[:180],
                        "pdfUrl": pdf_url,
                        "date": dt,
                        "type": "BSE Filing PDF"
                    })
        except Exception:
            pass
        return filings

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
                    data[:40],
                    key=lambda x: 0 if any(k in (x.get("desc", "") + " " + x.get("attchmntText", "")).lower() for k in priority_kw) else 1
                )
                for ann in sorted_ann[:8]:
                    desc = ann.get("desc") or ann.get("attchmntText") or "NSE Corporate Filing"
                    pdf_url = ann.get("attchmntFile") or ""
                    if not pdf_url:
                        continue
                    dt = (ann.get("an_dt") or "")[:16]
                    full_txt = (desc + " " + (ann.get("attchmntText") or "")).lower()
                    tag = "Concall / Transcript" if any(k in full_txt for k in ("concall", "transcript", "earnings call")) else (
                        "Investor PPT" if "presentation" in full_txt else (
                            "Financial Result" if "result" in full_txt else "NSE Filing PDF"
                        )
                    )
                    filings.append({
                        "title": desc,
                        "detail": (ann.get("attchmntText") or "")[:180],
                        "pdfUrl": pdf_url,
                        "date": dt,
                        "type": tag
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
    exch = s.get("exchange", "NSE")
    listed_on = s.get("listedOn", exch)
    bse_code = s.get("bseCode", "")
    yf_sym = s.get("yfSymbol") or (f"{sym}.BO" if exch == "BSE" else f"{sym}.NS")
    comp_name = s.get("name", sym)
    out_file = f"fundamentals/{sym}.json"
    try:
        time.sleep(0.25)
        tk = yf.Ticker(yf_sym)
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

        def merge_periods(old_dict, new_dict, limit=14):
            merged = dict(old_dict or {})
            for k, v in (new_dict or {}).items():
                if k in merged and isinstance(merged[k], dict) and isinstance(v, dict):
                    merged[k].update(v)
                else:
                    merged[k] = v
            sorted_keys = sorted(merged.keys(), reverse=True)[:limit]
            return {k: merged[k] for k in sorted_keys}

        deep_q, deep_a = fetch_deep_yahoo_timeseries(yf_sym)

        bs = merge_periods(existing_data.get("balanceSheet"), safe_df_to_dict(bs_df, 12), 10)
        pl = merge_periods(deep_a, merge_periods(existing_data.get("profitLoss"), safe_df_to_dict(fin_df, 12), 10), 10)
        q_pl = merge_periods(deep_q, merge_periods(existing_data.get("quarterlyResults"), safe_df_to_dict(q_fin_df, 14), 14), 14)
        cf = merge_periods(existing_data.get("cashFlow"), safe_df_to_dict(cf_df, 12), 10)

        mcap = round((info.get("marketCap") or s.get("marketCap") or 0) / 1e7, 2) if (info.get("marketCap") or 0) > 1e5 else round(float(s.get("marketCap") or 0), 2)
        pe = round(info.get("trailingPE") or s.get("pe") or 0, 2)
        pb = round(info.get("priceToBook") or 0, 2)
        roe = round((info.get("returnOnEquity") or 0) * 100, 2) or round(float(s.get("roe") or 0), 2)
        roce = round((info.get("returnOnAssets") or 0) * 100, 2) or round(float(s.get("roce") or 0), 2)
        de = round((info.get("debtToEquity") or 0) / 100, 2)
        bv = round(info.get("bookValue") or 0, 2)
        eps = round(info.get("trailingEps") or 0, 2)
        sector = info.get("sector") or s.get("sector") or f"{exch} Equity"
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
        exchange_filings_list = fetch_exchange_concalls_and_filings(sym, exch, bse_code)

        sales_outlook = analyze_sales_trajectory(q_pl, pl, sales_cagr, profit_cagr, roe, de, future_plans)

        cache_entry = {
            "exchange": exch,
            "listedOn": listed_on,
            "bseCode": bse_code,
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
            "isin": s.get("isin", ""),
            "exchange": exch,
            "listedOn": listed_on,
            "bseCode": bse_code,
            "name": info.get("longName") or comp_name,
            "sector": sector,
            "industry": industry,
            "businessOverview": info.get("longBusinessSummary", ""),
            "companyWebsite": info.get("website", ""),
            "healthScore": health_score,
            "grahamFairValue": graham_value,
            "salesOutlook": sales_outlook,
            "upcomingEvents": upcoming_events,
            "nseFilings": exchange_filings_list,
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

print(f"Batch Completed! Updated 250 unique NSE/BSE stocks. Total cached: {len(cache)}")
