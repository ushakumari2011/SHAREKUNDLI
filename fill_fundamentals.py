import os
import re
import json
import math
import time
import urllib.parse
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
import pandas as pd
import requests
import yfinance as yf
# सुरक्षा सीमा: एक बैच में अधिकतम 10 शेयरों के लिए ही XBRL चेक होगा
MAX_XBRL_PER_RUN = 10
xbrl_fetch_count = 0


def get_nse_session():
    session = requests.Session()
    session.headers.update({
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.nseindia.com/",
    })
    try:
        session.get("https://www.nseindia.com", timeout=10)
        time.sleep(2)
    except Exception:
        pass
    return session


def fetch_roce_roe_from_nse_xbrl(symbol, session):
    try:
        api_url = (
            f"https://www.nseindia.com/api/corporates-financial-results"
            f"?index=equities&symbol={symbol}"
        )
        res = session.get(api_url, timeout=12)
        if res.status_code != 200:
            return 0.0, 0.0

        data = res.json()
        xbrl_url = None
        for row in data:
            link = row.get("xbrl")
            if link and link.endswith(".xml"):
                xbrl_url = link
                break

        if not xbrl_url:
            return 0.0, 0.0

        time.sleep(3)
        xml_res = session.get(xbrl_url, timeout=15)
        if xml_res.status_code != 200:
            return 0.0, 0.0

        root = ET.fromstring(xml_res.content)

        def get_tag_val(tag_name):
            for elem in root.iter():
                clean_tag = elem.tag.split("}")[-1]
                if clean_tag == tag_name and elem.text:
                    try:
                        return float(elem.text.strip())
                    except ValueError:
                        continue
            return 0.0

        pbt = get_tag_val("ProfitBeforeTax")
        finance_cost = get_tag_val("FinanceCosts")
        net_profit = get_tag_val("ProfitLossForPeriod")

        ebit = pbt + finance_cost
        equity = get_tag_val("TotalEquity")
        debt_nc = get_tag_val("NonCurrentBorrowings")
        debt_c = get_tag_val("CurrentBorrowings")
        capital_employed = equity + debt_nc + debt_c

        calc_roce = round((ebit / capital_employed) * 100, 2) if capital_employed > 0 else 0.0
        calc_roe = round((net_profit / equity) * 100, 2) if equity > 0 else 0.0

        return calc_roce, calc_roe
    except Exception:
        return 0.0, 0.0


def fetch_roce_roe_from_bse_xbrl(bse_code):
    """BSE-only शेयरों के लिए Session + Cookies के साथ सुरक्षित XBRL फ़ॉलबैक"""
    if not bse_code:
        return 0.0, 0.0
    try:
        session = requests.Session()
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "en-US,en;q=0.9",
            "Referer": "https://www.bseindia.com/",
            "Origin": "https://www.bseindia.com",
            "Connection": "keep-alive"
        }
        # 1. पहले मुख्य पेज से कुकीज़ लें ताकि 403 से बचा जा सके
        session.get("https://www.bseindia.com/", headers=headers, timeout=10)
        time.sleep(1)

        # 2. अब कॉर्पोरेट रिज़ल्ट API कॉल करें
        url = f"https://api.bseindia.com/BseIndiaAPI/api/CorpResults/w?scripcode={bse_code}"
        res = session.get(url, headers=headers, timeout=15)
        if res.status_code != 200:
            print(f"BSE XBRL Skip {bse_code}: Status {res.status_code}")
            return 0.0, 0.0

        if "application/json" not in res.headers.get("Content-Type", "").lower():
            print(f"BSE XBRL Not JSON {bse_code}: {res.text[:100].strip()}")
            return 0.0, 0.0

        data = res.json()
        xbrl_url = None
        if isinstance(data, dict):
            table = data.get("Table") or data.get("Table1") or []
            for row in table:
                link = row.get("XBRL_URL") or row.get("xbrl_url") or ""
                if link and link.endswith(".xml"):
                    xbrl_url = link
                    break

        if not xbrl_url:
            print(f"BSE XBRL No Link {bse_code}")
            return 0.0, 0.0

        xres = session.get(xbrl_url, headers=headers, timeout=15)
        if xres.status_code != 200:
            print(f"BSE XML Fail {bse_code}: Status {xres.status_code}")
            return 0.0, 0.0

        import xml.etree.ElementTree as ET
        root = ET.fromstring(xres.content)

        def find_tag_val(tag_keywords):
            for elem in root.iter():
                tag_name = elem.tag.split("}")[-1] if "}" in elem.tag else elem.tag
                for kw in tag_keywords:
                    if tag_name.lower() == kw.lower() and elem.text:
                        try:
                            return float(elem.text.strip().replace(",", ""))
                        except ValueError:
                            continue
            return 0.0

        pbt = find_tag_val(["ProfitBeforeTax", "ProfitLossBeforeTax"])
        finance_cost = find_tag_val(["FinanceCosts", "FinanceCost"])
        pat = find_tag_val(["ProfitLossForPeriod", "ProfitForThePeriod", "NetProfitLossForThePeriod"])
        equity = find_tag_val(["TotalEquity", "Equity", "ShareholdersFunds"])
        borrowings = find_tag_val(["Borrowings", "LongTermBorrowings", "TotalDebt"])

        ebit = pbt + finance_cost
        cap_employed = equity + borrowings

        roce_val = round((ebit / cap_employed) * 100, 2) if (ebit != 0 and cap_employed > 0) else 0.0
        roe_val = round((pat / equity) * 100, 2) if (pat != 0 and equity > 0) else 0.0
        return roce_val, roe_val

    except Exception as e:
        print(f"BSE XBRL Error {bse_code}: {e}")
        return 0.0, 0.0
nse_session = get_nse_session()

os.makedirs("fundamentals", exist_ok=True)

stocks = []
if os.path.exists("stocks_data.json"):
    with open("stocks_data.json", "r", encoding="utf-8") as f:
        stocks = json.load(f)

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

def get_yahoo_session_and_crumb():
    """Yahoo Finance से 10-साल और 16-क्वार्टर इतिहास खींचने के लिए वैध Crumb सेशन बनाता है"""
    sess = requests.Session()
    sess.headers.update({
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "*/*"
    })
    crumb = ""
    try:
        sess.get("https://fc.yahoo.com", timeout=6)
        r = sess.get("https://query1.finance.yahoo.com/v1/test/getcrumb", timeout=6)
        if r.status_code == 200 and len(r.text.strip()) > 3:
            crumb = r.text.strip()
    except Exception:
        pass
    return sess, crumb

YF_SESS, YF_CRUMB = get_yahoo_session_and_crumb()

def clean_html_text(raw_html):
    if not raw_html:
        return ""
    text = re.sub(r"<[^>]+>", " ", str(raw_html))
    return re.sub(r"\s+", " ", text).strip()[:380]

def safe_df_to_dict(df, max_cols=16):
    if df is None or df.empty:
        return {}
    out = {}
    for col in list(df.columns)[:max_cols]:
        year_label = str(col)[:10]
        col_data = {}
        for idx, val in df[col].items():
            if pd.notna(val):
                col_data[str(idx)] = round(float(val) / 1e7, 2)
        out[year_label] = col_data
    return out

def fetch_deep_yahoo_timeseries(tk, yf_sym):
    """2014 से आज तक के अधिकतम 12-16 क्वार्टर और 8-10 साल के रिजल्ट्स खींचता है"""
    q_hist, a_hist = {}, {}
    def parse_ts_response(resp_json, prefix, target_dict):
        for item in (resp_json or {}).get("timeseries", {}).get("result", []):
            meta_types = item.get("meta", {}).get("type", [])
            if not meta_types:
                continue
            full_type = meta_types[0]
            raw_key = full_type.replace(prefix, "")
            for entry in item.get(full_type, []) or []:
                dt = (entry.get("asOfDate") or "")[:10]
                val = (entry.get("reportedValue") or {}).get("raw")
                if dt and val is not None:
                    target_dict.setdefault(dt, {})
                    target_dict[dt][raw_key] = round(float(val), 2) if "EPS" in raw_key else round(float(val) / 1e7, 2)

    q_types = "quarterlyTotalRevenue,quarterlyOperatingRevenue,quarterlyTotalExpenses,quarterlyEBITDA,quarterlyOperatingIncome,quarterlyPretaxIncome,quarterlyTaxProvision,quarterlyNetIncome,quarterlyBasicEPS,quarterlyInterestExpense,quarterlyReconciledDepreciation"
    a_types = "annualTotalRevenue,annualOperatingRevenue,annualTotalExpenses,annualEBITDA,annualOperatingIncome,annualPretaxIncome,annualTaxProvision,annualNetIncome,annualBasicEPS,annualInterestExpense,annualReconciledDepreciation"
    crumb_param = f"&crumb={urllib.parse.quote(YF_CRUMB)}" if YF_CRUMB else ""

    for prefix, types_str, target_d, p1 in [
        ("quarterly", q_types, q_hist, 1514764800),
        ("annual", a_types, a_hist, 1388534400)
    ]:
        url = f"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{yf_sym}?symbol={yf_sym}&type={types_str}&period1={p1}&period2=1893456000{crumb_param}"
        try:
            resp = YF_SESS.get(url, timeout=8)
            if resp.status_code == 200:
                parse_ts_response(resp.json(), prefix, target_d)
            elif hasattr(tk, "_data"):
                resp2 = tk._data.get(url)
                if resp2 is not None and resp2.status_code == 200:
                    parse_ts_response(resp2.json(), prefix, target_d)
        except Exception:
            pass
    return q_hist, a_hist

def parse_float_safe(val):
    if val is None:
        return None
    s = re.sub(r"[^0-9.\-]", "", str(val))
    if not s or s in (".", "-"):
        return None
    try:
        return float(s)
    except Exception:
        return None

def fetch_real_pledge_and_filings(sym, exchange="NSE", bse_code=""):
    """BSE Shareholding API (बिना IP ब्लॉक) + NSE API से असली Promoter Pledge % व Concall PDFs निकालता है"""
    pledge_pct = None
    promoter_pct = None
    inst_pct = None
    filings = []

    # 1. BSE Shareholding Pattern API (GitHub Actions से सबसे विश्वसनीय)
    if bse_code:
        try:
            bse_headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Referer": "https://www.bseindia.com/",
                "Origin": "https://www.bseindia.com"
            }
            sh_bse_url = f"https://api.bseindia.com/BseIndiaAPI/api/ShareholdingPattern/w?scripcode={urllib.parse.quote(str(bse_code))}&flag=7"
            r_sh = requests.get(sh_bse_url, headers=bse_headers, timeout=7)
            if r_sh.status_code == 200:
                txt = r_sh.text
                # BSE JSON/HTML से प्रमोटर होल्डिंग और प्लेज % पार्स करें
                try:
                    j = r_sh.json()
                    rows = j if isinstance(j, list) else (j.get("Table") or j.get("Table1") or [])
                    for row in rows:
                        row_str = json.dumps(row).lower()
                        if "promoter" in row_str and "total" in row_str:
                            for k, v in row.items():
                                kl = k.lower()
                                if any(w in kl for w in ("encumb", "pledg", "col_xiii", "col13")):
                                    pv = parse_float_safe(v)
                                    if pv is not None and 0 <= pv <= 100:
                                        pledge_pct = round(pv, 2)
                                if any(w in kl for w in ("tot_share", "holding", "col_vii", "col7")):
                                    hv = parse_float_safe(v)
                                    if hv is not None and 0 < hv <= 100:
                                        promoter_pct = round(hv, 2)
                except Exception:
                    m_pl = re.search(r"(?:encumbered|pledged)[^0-9]{0,40}([0-9]{1,2}(?:\.[0-9]+)?)", txt, re.I)
                    if m_pl:
                        pledge_pct = round(float(m_pl.group(1)), 2)

            # BSE Corporate Announcements / Concall PDFs
            bse_ann_url = f"https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=1&strCat=-1&strPrevDate=&strScrip={urllib.parse.quote(str(bse_code))}&strSearch=P&strToDate=&strType=C&subcategory=-1"
            rb = requests.get(bse_ann_url, headers=bse_headers, timeout=7)
            if rb.status_code == 200:
                for ann in (rb.json().get("Table", []) or [])[:8]:
                    att = ann.get("ATTACHMENTNAME") or ""
                    if att:
                        filings.append({
                            "title": ann.get("HEADLINE") or ann.get("NEWSSUB") or "BSE Filing PDF",
                            "detail": (ann.get("MORE") or "")[:180],
                            "pdfUrl": f"https://www.bseindia.com/xml-data/corpfiling/AttachLive/{att}",
                            "date": (ann.get("NEWS_DT") or "")[:16],
                            "type": "BSE Filing PDF"
                        })
        except Exception:
            pass

    # 2. NSE Corporate Shareholding & Announcements API
    if exchange == "NSE":
        try:
            session = requests.Session()
            headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "application/json, text/plain, */*",
                "Referer": f"https://www.nseindia.com/get-quotes/equity?symbol={sym}"
            }
            session.get("https://www.nseindia.com", headers=headers, timeout=5)
            sh_url = f"https://www.nseindia.com/api/corporate-share-holdings-master?index=equities&symbol={urllib.parse.quote(sym)}"
            rs = session.get(sh_url, headers=headers, timeout=6)
            if rs.status_code == 200 and isinstance(rs.json(), list) and len(rs.json()) > 0:
                latest_sh = rs.json()[0]
                for key_cand in ("pr_and_prgrp_encumbered", "encumberedShares", "pledgedPercentage", "pledged"):
                    if latest_sh.get(key_cand) is not None:
                        pv = parse_float_safe(latest_sh.get(key_cand))
                        if pv is not None and 0 <= pv <= 100:
                            pledge_pct = round(pv, 2)
                            break
                if promoter_pct is None and latest_sh.get("pr_and_prgrp") is not None:
                    promoter_pct = parse_float_safe(latest_sh.get("pr_and_prgrp"))

            api_url = f"https://www.nseindia.com/api/corporate-announcements?index=equities&symbol={urllib.parse.quote(sym)}"
            r = session.get(api_url, headers=headers, timeout=6)
            if r.status_code == 200 and isinstance(r.json(), list):
                priority_kw = ("concall", "transcript", "earnings call", "investor presentation", "financial result", "dividend")
                sorted_ann = sorted(r.json()[:40], key=lambda x: 0 if any(k in (x.get("desc", "") + " " + x.get("attchmntText", "")).lower() for k in priority_kw) else 1)
                for ann in sorted_ann[:8]:
                    pdf_url = ann.get("attchmntFile") or ""
                    if not pdf_url:
                        continue
                    desc = ann.get("desc") or ann.get("attchmntText") or "NSE Corporate Filing"
                    full_txt = (desc + " " + (ann.get("attchmntText") or "")).lower()
                    tag = "Concall / Transcript" if any(k in full_txt for k in ("concall", "transcript", "earnings call")) else ("Investor PPT" if "presentation" in full_txt else "NSE Filing PDF")
                    filings.insert(0, {
                        "title": desc, "detail": (ann.get("attchmntText") or "")[:180],
                        "pdfUrl": pdf_url, "date": (ann.get("an_dt") or "")[:16], "type": tag
                    })
        except Exception:
            pass

    return pledge_pct, promoter_pct, inst_pct, filings[:10]

def analyze_sales_trajectory(q_pl, sales_cagr, profit_cagr, future_news):
    periods = sorted((q_pl or {}).keys())
    q_sales = []
    for p in periods:
        row = q_pl[p] or {}
        s = row.get("Total Revenue") or row.get("TotalRevenue") or row.get("Operating Revenue") or row.get("OperatingRevenue")
        if s is not None and s > 0:
            q_sales.append((p, float(s)))

    direction, badge_color = "स्थिर / समेकन (Consolidation)", "#38bdf8"
    qoq_change, yoy_change, drivers = None, None, []

    if len(q_sales) >= 2 and q_sales[-2][1] > 0:
        qoq_change = round(((q_sales[-1][1] - q_sales[-2][1]) / q_sales[-2][1]) * 100, 2)
    if len(q_sales) >= 5 and q_sales[-5][1] > 0:
        yoy_change = round(((q_sales[-1][1] - q_sales[-5][1]) / q_sales[-5][1]) * 100, 2)

    if (qoq_change and qoq_change >= 5) or (yoy_change and yoy_change >= 12) or (sales_cagr and sales_cagr >= 15):
        direction, badge_color = "ऊपर की ओर तेज़ विस्तार (Strong Upward Growth)", "#10b981"
    elif (qoq_change and qoq_change <= -5) or (yoy_change and yoy_change <= -8):
        direction, badge_color = "दबाव / धीमी गति (Slowdown / Pressure)", "#ef4444"

    if qoq_change is not None:
        drivers.append(f"तिमाही आधार (QoQ) पर बिक्री में {'+' if qoq_change > 0 else ''}{qoq_change}% का बदलाव हुआ है।")
    if yoy_change is not None:
        drivers.append(f"सालाना आधार (YoY) पर राजस्व {'+' if yoy_change > 0 else ''}{yoy_change}% रहा है।")
    if future_news:
        drivers.append(f"ताज़ा बिज़नेस ट्रिगर: {future_news[0].get('title', '')}")
    if not drivers:
        drivers.append("कंपनी का राजस्व सामान्य दायरे में चल रहा है।")

    return {
        "direction": direction, "badgeColor": badge_color, "qoqChange": qoq_change, "yoyChange": yoy_change,
        "drivers": drivers,
        "outlookSummary": f"3-वर्षीय सेल्स CAGR {sales_cagr}% और प्रॉफ़िट CAGR {profit_cagr}% के आधार पर दीर्घावधि रुझान {'सकारात्मक' if (sales_cagr or 0) > 8 else 'संतुलित'} है।" if sales_cagr is not None else "आगामी तिमाही वॉल्यूम ग्रोथ मुख्य निर्धारक रहेगी।"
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
    score, reasons = 0, []
    try:
        ni_curr = get_val(fin, ["Net Income", "Net Income Common Stockholders"], 0)
        if ni_curr and ni_curr > 0:
            score += 1; reasons.append("सकारात्मक शुद्ध मुनाफ़ा")
        ocf_curr = get_val(cf, ["Operating Cash Flow", "Total Cash From Operating Activities"], 0)
        if ocf_curr and ocf_curr > 0:
            score += 1; reasons.append("मज़बूत ऑपरेटिंग कैश फ़्लो")
        if ocf_curr and ni_curr and ocf_curr > ni_curr:
            score += 1; reasons.append("उच्च कमाई गुणवत्ता (OCF > Net Profit)")
        debt_curr = get_val(bs, ["Long Term Debt", "Total Debt"], 0) or 0
        debt_prev = get_val(bs, ["Long Term Debt", "Total Debt"], 1) or 0
        if debt_curr <= debt_prev:
            score += 1; reasons.append("कर्ज़ स्थिर या कम हुआ")
    except Exception:
        pass
    return score, reasons

def calc_cagr(fin, keys):
    if fin is None or fin.empty or fin.shape[1] < 2:
        return None
    years = min(fin.shape[1] - 1, 3)
    latest, oldest = get_val(fin, keys, 0), get_val(fin, keys, years)
    if latest and oldest and latest > 0 and oldest > 0:
        return round(((latest / oldest) ** (1 / years) - 1) * 100, 2)
    return None

def fetch_strict_company_news(clean_name, sym, extra_keywords="", limit=4):
    items = []
    try:
        search_entity = f'"{clean_name}"' if len(sym) <= 4 else f'("{clean_name}" OR "{sym}")'
        q = urllib.parse.quote(f'{search_entity} {extra_keywords}'.strip())
        resp = requests.get(f"https://news.google.com/rss/search?q={q}&hl=en-IN&gl=IN&ceid=IN:en", timeout=6, headers={"User-Agent": "Mozilla/5.0"})
        if resp.status_code == 200:
            root = ET.fromstring(resp.text)
            fw = clean_name.split()[0].lower() if clean_name else sym.lower()
            for item in root.findall("./channel/item"):
                title = item.findtext("title") or ""
                words = re.findall(r"[a-z0-9]+", title.lower())
                if (len(fw) >= 2 and fw in words) or (len(sym) >= 3 and sym.lower() in words):
                    items.append({
                        "title": title,
                        "summary": clean_html_text(item.findtext("description") or "") or title,
                        "link": item.findtext("link") or "",
                        "date": (item.findtext("pubDate") or "")[:16],
                        "source": item.findtext("source") or "Market News"
                    })
                    if len(items) >= limit:
                        break
    except Exception:
        pass
    return items

def get_priority(s):
    path = f"fundamentals/{s['symbol']}.json"
    if not os.path.exists(path) or os.path.getsize(path) <= 2200:
        return 0
    try:
        with open(path, "r", encoding="utf-8") as f:
            d = json.load(f)
            if not d.get("quarterlyResults"):
                return 0
    except Exception:
        return 0
    return os.path.getmtime(path)

batch = sorted(stocks, key=get_priority)[:250]

def process_stock(s):
    global xbrl_fetch_count
    sym = s["symbol"]
    exch = s.get("exchange", "NSE")
    bse_code = s.get("bseCode", "")
    yf_sym = s.get("yfSymbol") or (f"{bse_code or sym}.BO" if exch == "BSE" else f"{sym}.NS")
    comp_name = s.get("name", sym)
    out_file = f"fundamentals/{sym}.json"
    try:
        time.sleep(0.25)
        tk = yf.Ticker(yf_sym)
        info = tk.info or {}
        bs_df, fin_df, q_fin_df, cf_df = tk.balance_sheet, tk.financials, tk.quarterly_financials, tk.cashflow
        # अगर .NS में वित्तीय डेटा खाली है और BSE कोड/सिंबल मौजूद है, तो .BO से ट्राई करें
        if yf_sym.endswith(".NS") and (q_fin_df is None or q_fin_df.empty) and (fin_df is None or fin_df.empty):
            bo_sym = f"{bse_code}.BO" if bse_code else f"{sym}.BO"
            tk_bo = yf.Ticker(bo_sym)
            if tk_bo.quarterly_financials is not None and not tk_bo.quarterly_financials.empty:
                q_fin_df = tk_bo.quarterly_financials
            if (fin_df is None or fin_df.empty) and tk_bo.financials is not None and not tk_bo.financials.empty:
                fin_df = tk_bo.financials
            if (bs_df is None or bs_df.empty) and tk_bo.balance_sheet is not None and not tk_bo.balance_sheet.empty:
                bs_df = tk_bo.balance_sheet
            if (cf_df is None or cf_df.empty) and tk_bo.cashflow is not None and not tk_bo.cashflow.empty:
                cf_df = tk_bo.cashflow
            if not info.get("sector") and tk_bo.info:
                info = tk_bo.info

        existing_data = json.load(open(out_file, "r", encoding="utf-8")) if os.path.exists(out_file) else {}
        def merge_periods(old_d, new_d, limit=16):
            merged = dict(old_d or {})
            for k, v in (new_d or {}).items():
                if k in merged and isinstance(merged[k], dict) and isinstance(v, dict):
                    merged[k].update(v)
                else:
                    merged[k] = v
            return {k: merged[k] for k in sorted(merged.keys(), reverse=True)[:limit]}

        deep_q, deep_a = fetch_deep_yahoo_timeseries(tk, yf_sym)
        bs = merge_periods(existing_data.get("balanceSheet"), safe_df_to_dict(bs_df, 12), 10)
        pl = merge_periods(deep_a, merge_periods(existing_data.get("profitLoss"), safe_df_to_dict(fin_df, 12), 10), 10)
        q_pl = merge_periods(deep_q, merge_periods(existing_data.get("quarterlyResults"), safe_df_to_dict(q_fin_df, 16), 16), 16)
        cf = merge_periods(existing_data.get("cashFlow"), safe_df_to_dict(cf_df, 12), 10)

        mcap = round((info.get("marketCap") or s.get("marketCap") or 0) / 1e7, 2) if (info.get("marketCap") or 0) > 1e5 else round(float(s.get("marketCap") or 0), 2)
        pe = round(info.get("trailingPE") or s.get("pe") or 0, 2)
        pb = round(info.get("priceToBook") or 0, 2)
        roe = round((info.get("returnOnEquity") or 0) * 100, 2) or round(float(s.get("roe") or 0), 2)
        roce = 0.0
        try:
            ebit = get_val(fin_df, ["EBIT", "Operating Income", "Pretax Income"], 0)
            total_assets = get_val(bs_df, ["Total Assets"], 0)
            curr_liab = get_val(bs_df, ["Current Liabilities", "Total Current Liabilities"], 0)
            cap_employed = total_assets - curr_liab

            if cap_employed <= 0:
                equity = get_val(bs_df, ["Stockholders Equity", "Total Equity Gross Minority Interest", "Common Stock Equity"], 0)
                debt = get_val(bs_df, ["Total Debt", "Long Term Debt"], 0)
                cap_employed = equity + debt

            if ebit != 0 and cap_employed > 0:
                roce = round((ebit / cap_employed) * 100, 2)
        except Exception:
            pass
        if not roce:
            roce = round(float(s.get("roce") or 0), 2)
        # सुरक्षित XBRL फ़ॉलबैक (केवल NSE शेयरों के लिए)
        if (not roce or not roe) and xbrl_fetch_count < MAX_XBRL_PER_RUN:
            if sym and not sym.isdigit():
                time.sleep(5)
                xbrl_roce, xbrl_roe = fetch_roce_roe_from_nse_xbrl(sym, nse_session)
                xbrl_fetch_count += 1
                if xbrl_roce:
                    roce = xbrl_roce
                if xbrl_roe:
                    roe = xbrl_roe    

          
       
        de = round((info.get("debtToEquity") or 0) / 100, 2)
        bv = round(info.get("bookValue") or 0, 2)
        eps = round(info.get("trailingEps") or 0, 2)
        sector = info.get("sector") or s.get("sector") or f"{exch} Equity"
        graham_value = round(math.sqrt(22.5 * eps * bv), 2) if (eps > 0 and bv > 0) else 0
    
        sales_cagr = calc_cagr(fin_df, ["Total Revenue", "Operating Revenue"])
        profit_cagr = calc_cagr(fin_df, ["Net Income", "Net Income Common Stockholders"])

        peg = round(info.get("pegRatio") or 0, 2)
        if peg <= 0 and pe > 0 and profit_cagr and profit_cagr > 0:
            peg = round(pe / profit_cagr, 2)

        ev_ebitda = round(info.get("enterpriseToEbitda") or 0, 2)
        if ev_ebitda <= 0 and mcap > 0:
            latest_ebitda = get_val(fin_df, ["EBITDA", "Normalized EBITDA", "Operating Income"], 0)
            tot_debt = get_val(bs_df, ["Total Debt", "Long Term Debt"], 0) or 0
            tot_cash = get_val(bs_df, ["Cash And Cash Equivalents", "Cash Cash Equivalents And Short Term Investments"], 0) or 0
            if latest_ebitda and latest_ebitda > 0:
                ev_ebitda = round((mcap + (tot_debt / 1e7) - (tot_cash / 1e7)) / (latest_ebitda / 1e7), 2)

        raw_pledge, bse_prom, bse_inst, exchange_filings_list = fetch_real_pledge_and_filings(sym, exch, bse_code)
        pledge_pct = raw_pledge if raw_pledge is not None else 0.0
        pledge_verified = raw_pledge is not None

        f_score, f_reasons = calculate_piotroski_score(bs_df, fin_df, cf_df)
        dvm_score = min(98, max(15, int(45 + (15 if roe >= 15 else 0) + (15 if de <= 0.4 else 0) + (10 if pledge_pct == 0 else -15) + (10 if 0 < pe <= 25 else 0))))
        s["promoterPledge"] = pledge_pct
        s["pledgeVerified"] = pledge_verified
        s["dvmScore"] = dvm_score

        pros, cons = [], []
        if pledge_verified and pledge_pct == 0:
            pros.append({"title": "Zero Promoter Pledge (0% गिरवी)", "detail": "एक्सचेंज फाइलिंग के अनुसार प्रमोटरों के एक भी शेयर गिरवी नहीं हैं।"})
        elif pledge_pct > 5:
            cons.append({"title": f"Promoter Pledge चेतावनी ({pledge_pct}%)", "detail": "प्रमोटरों द्वारा शेयर गिरवी रखे गए हैं, जो गिरावट में जोखिम बढ़ा सकता है।"})

        if roe >= 15:
            pros.append({"title": f"उच्च ROE ({roe}%)", "detail": "शेयरधारकों की पूंजी पर बेहतरीन रिटर्न।"})
        if 0 <= de < 0.5:
            pros.append({"title": f"लगभग कर्ज़-मुक्त (D/E: {de})", "detail": "कम कर्ज़ से मुनाफ़ा सुरक्षित रहता है।"})
        elif de > 1.2:
            cons.append({"title": f"उच्च कर्ज़ स्तर (D/E: {de})", "detail": "ब्याज खर्च का दबाव रह सकता है।"})

        clean_name = comp_name.replace("Limited", "").replace("Ltd.", "").replace("Ltd", "").strip()
        latest_news = fetch_strict_company_news(clean_name, sym, "share news OR results", 4)
        future_plans = fetch_strict_company_news(clean_name, sym, "expansion OR capex OR order", 3)
        fund_commentary = fetch_strict_company_news(clean_name, sym, "target price OR brokerage OR mutual fund", 3)
        sales_outlook = analyze_sales_trajectory(q_pl, sales_cagr, profit_cagr, future_plans)

        promoter_hold = round(bse_prom, 2) if bse_prom is not None else round((info.get("heldPercentInsiders") or 0) * 100, 2)
        inst_hold = round(bse_inst, 2) if bse_inst is not None else round((info.get("heldPercentInstitutions") or 0) * 100, 2)
        public_hold = round(max(0, 100 - promoter_hold - inst_hold), 2) if (promoter_hold or inst_hold) else 0

        cache_entry = {
            "exchange": exch, "listedOn": s.get("listedOn", exch), "bseCode": bse_code,
            "sector": sector, "marketCap": mcap, "pe": pe, "peg": peg, "evEbitda": ev_ebitda,
            "roe": roe, "roce": roce, "debtToEquity": de, "promoterPledge": pledge_pct,
            "pledgeVerified": pledge_verified, "dvmScore": dvm_score, "piotroski": f_score
        }

        detail_data = {
            "symbol": sym, "isin": s.get("isin", ""), "exchange": exch, "listedOn": s.get("listedOn", exch), "bseCode": bse_code,
            "name": info.get("longName") or comp_name, "sector": sector,
            "businessOverview": info.get("longBusinessSummary", ""),
            "healthScore": round(min(10.0, max(1.0, 5.0 + (1.5 if roe >= 15 else 0) + (1.0 if pledge_pct == 0 else -1.0))), 1),
            "grahamFairValue": graham_value, "salesOutlook": sales_outlook, "nseFilings": exchange_filings_list,
            "piotroski": {"score": f_score, "maxScore": 9, "rating": "Strong" if f_score >= 7 else "Average", "points": f_reasons},
            "growth": {"salesCagr": sales_cagr, "profitCagr": profit_cagr},
            "shareholding": {"promoter": promoter_hold, "institutions": inst_hold, "public": public_hold, "pledgePct": pledge_pct, "pledgeVerified": pledge_verified, "topInvestors": []},
            "pros": pros, "cons": cons, "morningNews": latest_news, "futurePlans": future_plans, "fundHouseCommentary": fund_commentary,
            "ratios": {
                "marketCap": mcap, "pe": pe, "pb": pb, "peg": peg, "evEbitda": ev_ebitda,
                "roe": roe, "roce": roce, "debtToEquity": de, "bookValue": bv, "eps": eps,
                "fiftyTwoWeekHigh": info.get("fiftyTwoWeekHigh", 0), "fiftyTwoWeekLow": info.get("fiftyTwoWeekLow", 0)
            },
            "quarterlyResults": q_pl, "profitLoss": pl, "balanceSheet": bs, "cashFlow": cf
        }

        with open(out_file, "w", encoding="utf-8") as out:
            json.dump(detail_data, out, ensure_ascii=False)
        return sym, cache_entry
    except Exception:
        return sym, None

with ThreadPoolExecutor(max_workers=4) as executor:
    for fut in as_completed([executor.submit(process_stock, s) for s in batch]):
        sym, entry = fut.result()
        if entry:
            cache[sym] = entry

with open("stocks_data.json", "w", encoding="utf-8") as f:
    json.dump(stocks, f, ensure_ascii=False)
with open("fundamentals_cache.json", "w", encoding="utf-8") as f:
    json.dump(cache, f, ensure_ascii=False)
print(f"Batch Completed! Updated 250 stocks with BSE/NSE Pledge %, 16Q History & PEG/EV-EBITDA.")
