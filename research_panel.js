async function fetchLiveNewsFallback(cleanComp, sym, keywords) {
  try {
    const query = `("${cleanComp}" OR "${sym}") ${keywords}`.trim();
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;
    const apiUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rssUrl)}`;
    const res = await fetch(apiUrl);
    if (!res.ok) return [];
    const json = await res.json();
    if (json.status !== "ok" || !Array.isArray(json.items)) return [];

    const firstWord = (cleanComp.split(/\s+/)[0] || sym).toLowerCase();
    const symLow = sym.toLowerCase();

    return json.items
      .filter(it => {
        const t = (it.title || "").toLowerCase();
        return (firstWord.length >= 3 && t.includes(firstWord)) || (symLow.length >= 3 && t.includes(symLow));
      })
      .slice(0, 4)
      .map(it => ({
        title: it.title || "",
        summary: (it.description || it.content || it.title || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 380),
        link: it.link || "#",
        date: (it.pubDate || "").slice(0, 16),
        source: it.author || "Market News"
      }));
  } catch {
    return [];
  }
}

window.renderProResearch = async function (symbol, containerId, allStocksList = []) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const liveStock = (allStocksList || []).find(s => s.symbol === symbol) || {};
  container.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-muted);">⏳ ${symbol} का संपूर्ण 360° प्रीमियम रिसर्च डैशबोर्ड लोड हो रहा है...</div>`;

  let data = null;
  let fundCache = {};

  try {
    const [res, cacheRes] = await Promise.all([
      fetch(`fundamentals/${encodeURIComponent(symbol)}.json?t=${Date.now()}`).catch(() => null),
      fetch(`fundamentals_cache.json?t=${Date.now()}`).catch(() => null)
    ]);
    if (res && res.ok) data = await res.json();
    if (cacheRes && cacheRes.ok) fundCache = await cacheRes.json();
  } catch (e) {
    data = null;
  }

  const safeData = data || {
    symbol: symbol,
    isin: liveStock.isin || "",
    exchange: liveStock.exchange || "NSE",
    listedOn: liveStock.listedOn || liveStock.exchange || "NSE",
    bseCode: liveStock.bseCode || "",
    name: liveStock.name || symbol,
    sector: liveStock.sector || "Equity",
    industry: "",
    businessOverview: "",
    companyWebsite: "",
    healthScore: "-",
    grahamFairValue: 0,
    salesOutlook: {
      direction: "समेकन / डेटा सिंक प्रगति पर",
      badgeColor: "#38bdf8",
      qoqChange: null,
      yoyChange: null,
      drivers: ["इस कंपनी के वित्तीय मानकों और ऑर्डर बुक का विश्लेषण अपडेट हो रहा है।"],
      outlookSummary: "आगामी तिमाही नतीजों और वॉल्यूम ग्रोथ के आधार पर बिक्री की दिशा निर्धारित होगी।"
    },
    nseFilings: [],
    upcomingEvents: {
      nextEarningsDate: "घोषणा प्रतीक्षित",
      exDividendDate: "-",
      lastDividendAmount: "-",
      dividendHistory: []
    },
    piotroski: { score: "-", maxScore: 9, rating: "Synced", points: ["वित्तीय मानकों की जाँच जारी"] },
    growth: { salesCagr: "-", profitCagr: "-" },
    shareholding: { promoter: "-", institutions: "-", public: "-", topInvestors: [] },
    technicalAnalysis: {
      cmp: liveStock.cmp || 0,
      ema20: liveStock.ema20 || 0,
      ema50: liveStock.ema50 || 0,
      ema200: liveStock.ema200 || 0,
      rsi: liveStock.rsi || 50,
      pattern: liveStock.pattern || "Normal Trend",
      trend: liveStock.patternSignal || "Neutral",
      support: liveStock.cmp ? +(liveStock.cmp * 0.94).toFixed(2) : "-",
      resistance: liveStock.cmp ? +(liveStock.cmp * 1.07).toFixed(2) : "-",
      illustrativeStopLoss: liveStock.cmp ? +(liveStock.cmp * 0.94).toFixed(2) : "-",
      illustrativeTarget1: liveStock.cmp ? +(liveStock.cmp * 1.08).toFixed(2) : "-",
      illustrativeTarget2: liveStock.cmp ? +(liveStock.cmp * 1.15).toFixed(2) : "-"
    },
    pros: [],
    cons: [],
    morningNews: [],
    futurePlans: [],
    fundHouseCommentary: [],
    corporateNews: [],
    ratios: {
      marketCap: liveStock.marketCap || 0,
      pe: liveStock.pe || 0,
      pb: 0,
      roe: liveStock.roe || 0,
      roce: liveStock.roce || 0,
      debtToEquity: liveStock.debtToEquity ?? 0,
      dividendYield: 0,
      bookValue: 0,
      eps: 0,
      fiftyTwoWeekHigh: 0,
      fiftyTwoWeekLow: 0
    },
    quarterlyResults: {},
    profitLoss: {},
    balanceSheet: {},
    cashFlow: {}
  };

  window.__currentResearchData = safeData;
  window.__inAppNewsStore = {};

  const pScore = safeData.piotroski?.score ?? "-";
  const pColor = typeof pScore === "number"
    ? (pScore >= 7 ? "#10b981" : pScore >= 4 ? "#f59e0b" : "#ef4444")
    : "#38bdf8";

  const tech = safeData.technicalAnalysis || {};
  const ratios = safeData.ratios || {};
  const sh = safeData.shareholding || {};
  const topInvestors = sh.topInvestors || [];
  const events = safeData.upcomingEvents || {};
  const filings = safeData.nseFilings || [];
  const outlook = safeData.salesOutlook || {};
  const cleanComp = (safeData.name || symbol).replace(/Limited|Ltd\.?/gi, "").trim();
  const listedBadge = safeData.listedOn || safeData.exchange || "NSE";
  const bseCodeTxt = safeData.bseCode ? ` • BSE Code: ${safeData.bseCode}` : "";
  const isinTxt = safeData.isin ? ` • ISIN: ${safeData.isin}` : "";

  const exchangeDirectUrl = (safeData.exchange === "BSE" && safeData.bseCode)
    ? `https://www.bseindia.com/stock-share-price/x/y/${encodeURIComponent(safeData.bseCode)}/corp-announcements/`
    : `https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=${encodeURIComponent(symbol)}`;

  const buildVisualChart = (plObj, headingTitle = "📊 Sales vs Net Profit विज़ुअल ट्रेंड (₹ Cr)") => {
    const periods = Object.keys(plObj || {}).sort((a, b) => a.localeCompare(b));
    if (!periods.length) return "";
    const points = periods.map(p => {
      const row = plObj[p] || {};
      const rev = row["Total Revenue"] ?? row["TotalRevenue"] ?? row["Operating Revenue"] ?? row["OperatingRevenue"] ?? 0;
      const net = row["Net Income"] ?? row["NetIncome"] ?? row["Net Income Common Stockholders"] ?? 0;
      const dt = new Date(p);
      const lbl = Number.isNaN(dt.getTime()) ? p.slice(0, 7) : dt.toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
      return { label: lbl, rev, net };
    });
    const maxVal = Math.max(...points.map(p => Math.max(p.rev, p.net, 1)));
    return `
      <div class="fin-block">
        <h3>${headingTitle}</h3>
        <div style="display:grid;grid-template-columns:repeat(${points.length},minmax(52px,1fr));gap:10px;align-items:end;height:150px;padding:14px;background:var(--bg-card);border:1px solid var(--border-color);border-radius:10px;overflow-x:auto;">
          ${points.map(pt => {
            const revH = Math.max(8, Math.round((pt.rev / maxVal) * 90));
            const netH = Math.max(6, Math.round((Math.max(0, pt.net) / maxVal) * 90));
            return `
              <div style="display:flex;flex-direction:column;align-items:center;gap:4px;">
                <div style="font-size:9.5px;color:var(--text-muted);white-space:nowrap;">₹${Math.round(pt.rev)} / ₹${Math.round(pt.net)}</div>
                <div style="display:flex;align-items:flex-end;gap:4px;height:94px;">
                  <div title="Sales: ₹${pt.rev} Cr" style="width:14px;height:${revH}px;background:linear-gradient(180deg,#38bdf8,#0284c7);border-radius:4px 4px 0 0;"></div>
                  <div title="Profit: ₹${pt.net} Cr" style="width:14px;height:${netH}px;background:linear-gradient(180deg,#10b981,#059669);border-radius:4px 4px 0 0;"></div>
                </div>
                <div style="font-size:10.5px;font-weight:700;color:var(--text-main);">${pt.label}</div>
              </div>
            `;
          }).join("")}
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:5px;">🔵 नीला: कुल बिक्री (Sales ₹ Cr) &nbsp;|&nbsp; 🟢 हरा: शुद्ध मुनाफ़ा (Net Profit ₹ Cr)</div>
      </div>
    `;
  };

  const buildFinancialTable = (objData, title, tableType = "PL") => {
    const periods = Object.keys(objData || {}).sort((a, b) => a.localeCompare(b));
    if (!periods.length) {
      return `
        <div style="padding:12px;border-radius:8px;background:rgba(56,189,248,0.06);border:1px solid var(--border-color);font-size:12.5px;color:var(--text-muted);">
          इस कंपनी का विस्तृत ${title} ब्रेकडाउन अभी सिंक कतार में है। ऊपर दिए गए <b>मुख्य रेशियो कार्ड्स (P/E, ROE, EPS, Book Value)</b> और <b>Exchange Direct Result PDFs</b> से तुरंत ताज़ा आंकड़े देखें।
        </div>
      `;
    }

    const formatPeriodHeader = (p) => {
      const d = new Date(p);
      if (Number.isNaN(d.getTime())) return p;
      return d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
    };

    const pickVal = (periodObj, keys) => {
      for (const k of keys) {
        if (periodObj && periodObj[k] !== undefined && periodObj[k] !== null) {
          return Number(periodObj[k]);
        }
      }
      return null;
    };

    const fmtCellWithGrowth = (val, prevVal, isPct = false, colorize = false, showGrowth = false) => {
      if (val === null || val === undefined || Number.isNaN(val)) {
        return `<span style="color:var(--text-muted);">-</span>`;
      }
      const formatted = Number(val).toLocaleString("en-IN", { maximumFractionDigits: 2 }) + (isPct ? "%" : "");
      let mainText = formatted;
      if (colorize) {
        const clr = val > 0 ? "#10b981" : val < 0 ? "#ef4444" : "inherit";
        mainText = `<span style="color:${clr};font-weight:700;">${formatted}</span>`;
      }

      let growthTag = "";
      if (showGrowth && prevVal !== null && prevVal !== undefined && prevVal !== 0 && !isPct) {
        const diffPct = ((val - prevVal) / Math.abs(prevVal)) * 100;
        if (Number.isFinite(diffPct)) {
          const gColor = diffPct >= 0 ? "#10b981" : "#ef4444";
          const arrow = diffPct >= 0 ? "▲" : "▼";
          growthTag = `<div style="font-size:10px;color:${gColor};font-weight:600;margin-top:2px;">${arrow} ${Math.abs(diffPct).toFixed(1)}%</div>`;
        }
      }
      return `<div>${mainText}${growthTag}</div>`;
    };

    if (tableType === "PL") {
      const cleanRows = [
        { label: "Sales (कुल बिक्री ₹ Cr)", keys: ["Total Revenue", "TotalRevenue", "Operating Revenue", "OperatingRevenue"], bold: true, showGrowth: true },
        { label: "Expenses (कुल खर्च ₹ Cr)", keys: ["Total Expenses", "TotalExpenses", "Cost Of Revenue", "Reconciled Cost Of Revenue"] },
        { label: "Operating Profit (EBITDA)", keys: ["EBITDA", "Normalized EBITDA", "Operating Income", "OperatingIncome"], bold: true, highlight: true, showGrowth: true },
        { label: "OPM % (ऑपरेटिंग मार्जिन)", isOpm: true, isPct: true },
        { label: "Other Income", keys: ["Other Non Operating Income Expenses", "Other Income Expense"] },
        { label: "Interest (ब्याज खर्च)", keys: ["Interest Expense", "InterestExpense", "Interest Expense Non Operating"] },
        { label: "Depreciation", keys: ["Reconciled Depreciation", "ReconciledDepreciation", "Depreciation And Amortization"] },
        { label: "Profit Before Tax (PBT)", keys: ["Pretax Income", "PretaxIncome"], bold: true },
        { label: "Tax (कर प्रावधान)", keys: ["Tax Provision", "TaxProvision"] },
        { label: "Net Profit (शुद्ध मुनाफ़ा)", keys: ["Net Income", "NetIncome", "Net Income Common Stockholders"], bold: true, highlight: true, colorize: true, showGrowth: true },
        { label: "NPM % (नेट मार्जिन)", isNpm: true, isPct: true },
        { label: "EPS (प्रति शेयर आय ₹)", keys: ["Basic EPS", "BasicEPS", "Diluted EPS"] }
      ];

      let html = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;margin-bottom:4px;">
          <span style="font-size:11.5px;color:var(--text-muted);">कुल <b>${periods.length}</b> अवधियों का तुलनात्मक डेटा (बाएं से दाएं क्रम में • यूनिट: ₹ करोड़)</span>
          <span style="font-size:11px;color:#38bdf8;">▲/▼ पिछली अवधि से बदलाव %</span>
        </div>
        <div style="overflow-x:auto;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-card);box-shadow:0 4px 14px rgba(0,0,0,0.18);">
          <table style="width:100%;border-collapse:collapse;font-size:12.5px;text-align:right;white-space:nowrap;">
            <thead>
              <tr style="background:linear-gradient(90deg,rgba(14,165,233,0.18),rgba(16,185,129,0.12));color:#38bdf8;border-bottom:2px solid var(--border-strong);">
                <th style="position:sticky;left:0;z-index:2;background:var(--bg-input);text-align:left;padding:11px 14px;font-weight:700;border-right:1px solid var(--border-color);">विवरण (₹ Cr)</th>
                ${periods.map(p => `<th style="padding:10px 14px;font-weight:700;">${formatPeriodHeader(p)}<div style="font-size:10px;color:var(--text-muted);font-weight:400;">${p}</div></th>`).join("")}
              </tr>
            </thead>
            <tbody>
      `;

      cleanRows.forEach((rowDef) => {
        const vals = periods.map((p) => {
          const pObj = objData[p] || {};
          const sales = pickVal(pObj, ["Total Revenue", "TotalRevenue", "Operating Revenue", "OperatingRevenue"]);
          const ebitda = pickVal(pObj, ["EBITDA", "Normalized EBITDA", "Operating Income", "OperatingIncome"]);
          const net = pickVal(pObj, ["Net Income", "NetIncome", "Net Income Common Stockholders"]);

          if (rowDef.isOpm) {
            return (sales && ebitda !== null && sales > 0) ? +((ebitda / sales) * 100).toFixed(1) : null;
          }
          if (rowDef.isNpm) {
            return (sales && net !== null && sales > 0) ? +((net / sales) * 100).toFixed(1) : null;
          }
          return pickVal(pObj, rowDef.keys);
        });

        if (vals.every(v => v === null)) return;

        const rowBg = rowDef.highlight ? "rgba(56,189,248,0.07)" : "transparent";
        const weight = rowDef.bold ? "700" : "500";

        html += `
          <tr style="border-bottom:1px solid var(--border-color);background:${rowBg};">
            <td style="position:sticky;left:0;z-index:1;background:var(--bg-card);text-align:left;padding:9px 14px;font-weight:${weight};color:var(--text-main);border-right:1px solid var(--border-color);">${rowDef.label}</td>
            ${vals.map((v, idx) => {
              const prevV = idx > 0 ? vals[idx - 1] : null;
              return `<td style="padding:9px 14px;font-weight:${weight};">${fmtCellWithGrowth(v, prevV, rowDef.isPct, rowDef.colorize, rowDef.showGrowth)}</td>`;
            }).join("")}
          </tr>
        `;
      });

      html += `</tbody></table></div>`;
      return html;
    }

    const allMetrics = Array.from(new Set(periods.flatMap(p => Object.keys(objData[p] || {}))));
    return `
      <div style="overflow-x:auto;margin-top:10px;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-card);">
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;text-align:right;white-space:nowrap;">
          <thead>
            <tr style="background:linear-gradient(90deg,rgba(14,165,233,0.18),rgba(16,185,129,0.12));color:#38bdf8;border-bottom:2px solid var(--border-strong);">
              <th style="position:sticky;left:0;z-index:2;background:var(--bg-input);text-align:left;padding:10px 14px;font-weight:700;border-right:1px solid var(--border-color);">विवरण (₹ Cr)</th>
              ${periods.map(p => `<th style="padding:10px 14px;font-weight:700;">${formatPeriodHeader(p)}<div style="font-size:10px;color:var(--text-muted);font-weight:400;">${p}</div></th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${allMetrics.map(m => `
              <tr style="border-bottom:1px solid var(--border-color);">
                <td style="position:sticky;left:0;z-index:1;background:var(--bg-card);text-align:left;padding:8px 14px;font-weight:600;border-right:1px solid var(--border-color);">${m}</td>
                ${periods.map(p => `<td style="padding:8px 14px;">${fmtCellWithGrowth(objData[p]?.[m], null)}</td>`).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;
  };

  const renderInAppNewsCards = (items, sectionPrefix) => {
    if (!items || !items.length) {
      return `<p style="color:var(--text-muted);font-size:12.5px;margin:8px 0;">इस कंपनी के लिए हालिया समाचार सिंक हो रहा है।</p>`;
    }
    return `<div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
      ${items.map((n, idx) => {
        const nid = `${symbol}_${sectionPrefix}_${idx}`;
        window.__inAppNewsStore[nid] = n;
        const summaryText = n.summary || n.title;
        return `
          <div onclick="window.openInAppNewsReader('${nid}','${symbol}')" style="cursor:pointer;background:rgba(148,163,184,0.08);padding:11px 13px;border-radius:8px;border-left:3px solid #38bdf8;transition:0.2s;">
            <div style="color:var(--text-main);font-size:13px;font-weight:700;line-height:1.4;">${n.title}</div>
            <div style="color:var(--text-muted);font-size:12px;margin-top:5px;line-height:1.45;">${summaryText}</div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;font-size:11px;color:#38bdf8;">
              <span>📰 स्रोत: <b>${n.source}</b> • 📅 ${n.date}</span>
              <span>📖 यहीं पूरा निचोड़ पढ़ें ▾</span>
            </div>
          </div>
        `;
      }).join("")}
    </div>`;
  };

  const targetSector = safeData.sector || liveStock.sector || "";
  const peerRows = (allStocksList || [])
    .filter(s => (s.sector === targetSector) || (fundCache[s.symbol]?.sector === targetSector))
    .map(s => {
      const c = fundCache[s.symbol] || {};
      return {
        symbol: s.symbol,
        cmp: s.cmp || "-",
        mcap: c.marketCap || s.marketCap || 0,
        pe: c.pe || s.pe || "-",
        roe: c.roe || s.roe || "-",
        de: c.debtToEquity ?? s.debtToEquity ?? "-",
        piotroski: c.piotroski ?? "-"
      };
    })
    .sort((a, b) => (b.mcap || 0) - (a.mcap || 0))
    .slice(0, 8);

  const pVal = Number(sh.promoter) || 0;
  const iVal = Number(sh.institutions) || 0;
  const rVal = Number(sh.public) || 0;
  const hasShBar = (pVal + iVal + rVal) > 0;

  const savedCustomNote = localStorage.getItem(`bharatstock_custom_${symbol}`) || "";

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px;">

      <!-- LISTING & IDENTITY BAR (NSE + BSE UNIQUE IDENTIFIER) -->
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:8px 12px;border-radius:8px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.25);font-size:12px;">
        <div>
          <span style="background:#38bdf8;color:#0f172a;font-weight:700;padding:2px 8px;border-radius:12px;font-size:11px;">🏛️ Listed: ${listedBadge}</span>
          <span style="color:var(--text-main);font-weight:600;margin-left:6px;">Symbol: ${symbol}${bseCodeTxt}${isinTxt}</span>
        </div>
        <div style="color:var(--text-muted);font-size:11px;">यूनिक कंपनी रिकॉर्ड (Zero-Duplicate)</div>
      </div>

      <!-- TOP SNAPSHOT -->
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;">
        <div class="stat-card" style="border-color:${pColor};">
          <div class="stat-label">PIOTROSKI &amp; HEALTH SCORE</div>
          <div class="stat-val" style="color:${pColor};font-size:18px;">F-Score: ${pScore}/9 • Health: ${safeData.healthScore || "-"}/10</div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:3px;">${(safeData.piotroski?.points || []).slice(0, 2).join(" • ")}</div>
        </div>

        <div class="stat-card" style="border-color:${outlook.badgeColor || '#38bdf8'};">
          <div class="stat-label">बिक्री की दिशा (SALES OUTLOOK)</div>
          <div class="stat-val" style="color:${outlook.badgeColor || '#38bdf8'};font-size:13px;">${outlook.direction || "स्थिर रुझान"}</div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:3px;">QoQ: ${outlook.qoqChange !== null && outlook.qoqChange !== undefined ? outlook.qoqChange + "%" : "-"} | YoY: ${outlook.yoyChange !== null && outlook.yoyChange !== undefined ? outlook.yoyChange + "%" : "-"}</div>
        </div>

        <div class="stat-card">
          <div class="stat-label">संभावित लेवल (अध्ययन हेतु)</div>
          <div style="font-size:12px;margin-top:4px;color:#10b981;">🎯 T1: <b>₹${tech.illustrativeTarget1 || "-"}</b> | T2: <b>₹${tech.illustrativeTarget2 || "-"}</b></div>
          <div style="font-size:12px;margin-top:2px;color:#ef4444;">🛑 Stop Loss: <b>₹${tech.illustrativeStopLoss || "-"}</b></div>
        </div>

        <div class="stat-card">
          <div class="stat-label">UPCOMING RESULT &amp; DIVIDEND</div>
          <div style="font-size:12px;margin-top:4px;">📅 Next Result: <b style="color:#f59e0b;">${events.nextEarningsDate || "प्रतीक्षित"}</b></div>
          <div style="font-size:12px;margin-top:2px;">💰 Last Div: <b style="color:#10b981;">${events.lastDividendAmount || "-"}</b> (${events.exDividendDate || "-"})</div>
        </div>
      </div>

      <!-- DIRECT CONCALL PDF DOWNLOADS & IN-SITE NAVIGATION BAR -->
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:10px;border-radius:8px;background:rgba(148,163,184,0.06);border:1px solid var(--border-color);">
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button type="button" class="btn btn-primary btn-sm" onclick="window.jumpToProSection('${symbol}','tab_news')">🎙️ Direct Concall PDFs &amp; News</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.jumpToProSection('${symbol}','tab_fin')">📊 12Q &amp; Annual Results</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.jumpToProSection('${symbol}','tab_peers')">👥 Investors &amp; Peers</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.jumpToProSection('${symbol}','tab_custom')">✍️ मेरा रिसर्च नोट</button>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.speakStockSummary()">🔊 सुनें</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.print()">🖨️ PDF / Print</button>
        </div>
      </div>

      <!-- EASY TABS NAVIGATION -->
      <div id="proTabsBar_${symbol}" style="display:flex;flex-wrap:wrap;gap:6px;border-bottom:1px solid var(--border-color);padding-bottom:8px;">
        <button type="button" id="btn_${symbol}_tab_overview" class="btn btn-primary btn-sm" onclick="window.switchProTab('${symbol}','tab_overview',this)">🚀 Sales Outlook &amp; Overview</button>
        <button type="button" id="btn_${symbol}_tab_fin" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_fin',this)">📑 12Q Results, BS &amp; CF</button>
        <button type="button" id="btn_${symbol}_tab_news" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_news',this)">🎙️ Concall PDFs &amp; In-Site News</button>
        <button type="button" id="btn_${symbol}_tab_tech" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_tech',this)">🎯 Technical &amp; Levels</button>
        <button type="button" id="btn_${symbol}_tab_peers" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_peers',this)">🏢 Peers &amp; Investors</button>
        <button type="button" id="btn_${symbol}_tab_custom" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_custom',this)">✍️ Custom Research Studio</button>
      </div>

      <!-- TAB 1: SALES TRAJECTORY, OVERVIEW & PROS/CONS -->
      <div id="${symbol}_tab_overview" style="display:flex;flex-direction:column;gap:12px;">
        <div style="background:linear-gradient(135deg,rgba(14,165,233,0.12),rgba(16,185,129,0.08));border:1px solid ${outlook.badgeColor || '#38bdf8'};border-radius:10px;padding:14px;">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
            <div style="font-size:14.5px;font-weight:700;color:var(--text-main);">🧭 कंपनी की बिक्री की दिशा, कारण और भविष्य का रुझान</div>
            <span style="background:${outlook.badgeColor || '#38bdf8'};color:#0f172a;font-weight:700;font-size:11.5px;padding:4px 10px;border-radius:20px;">${outlook.direction || "स्थिर"}</span>
          </div>
          <div style="font-size:12.5px;color:var(--text-main);margin-bottom:8px;line-height:1.5;">${outlook.outlookSummary || ""}</div>
          <div style="font-size:12px;font-weight:700;color:#38bdf8;margin-bottom:4px;">📌 बिक्री बढ़ने या घटने के मुख्य कारण (Key Drivers):</div>
          <ul style="margin:0;padding-left:18px;font-size:12px;color:var(--text-main);line-height:1.6;">
            ${(outlook.drivers || []).map(d => `<li>${d}</li>`).join("")}
          </ul>
        </div>

        ${buildVisualChart(safeData.profitLoss, "📊 सालाना Sales vs Net Profit ट्रेंड (₹ Cr)")}
        ${safeData.businessOverview ? `<div class="fin-block"><h3>🏢 कंपनी का बिज़नेस प्रोफ़ाइल</h3><div class="fin-summary">${safeData.businessOverview}</div></div>` : ""}

        <div class="modal-grid">
          <div class="stat-card"><div class="stat-label">Market Cap</div><div class="stat-val">₹${formatNum(ratios.marketCap)} Cr</div></div>
          <div class="stat-card"><div class="stat-label">Stock P/E</div><div class="stat-val">${formatNum(ratios.pe)}</div></div>
          <div class="stat-card"><div class="stat-label">Price / Book</div><div class="stat-val">${formatNum(ratios.pb)}</div></div>
          <div class="stat-card"><div class="stat-label">ROE (%)</div><div class="stat-val">${formatNum(ratios.roe, "%")}</div></div>
          <div class="stat-card"><div class="stat-label">ROCE / ROA (%)</div><div class="stat-val">${formatNum(ratios.roce, "%")}</div></div>
          <div class="stat-card"><div class="stat-label">Debt / Equity</div><div class="stat-val">${formatNum(ratios.debtToEquity)}</div></div>
          <div class="stat-card"><div class="stat-label">3Y Sales CAGR</div><div class="stat-val">${safeData.growth?.salesCagr ?? "-"}%</div></div>
          <div class="stat-card"><div class="stat-label">3Y Profit CAGR</div><div class="stat-val">${safeData.growth?.profitCagr ?? "-"}%</div></div>
          <div class="stat-card"><div class="stat-label">Graham Fair Value</div><div class="stat-val">₹${formatNum(safeData.grahamFairValue)}</div></div>
          <div class="stat-card"><div class="stat-label">52W High / Low</div><div class="stat-val">₹${formatNum(ratios.fiftyTwoWeekHigh)} / ₹${formatNum(ratios.fiftyTwoWeekLow)}</div></div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px;">
          <div style="background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.35);border-radius:10px;padding:12px;">
            <div style="color:#10b981;font-weight:700;font-size:13.5px;margin-bottom:8px;">✅ मज़बूती (Pros — ब्यौरा सहित)</div>
            ${(safeData.pros?.length ? safeData.pros : [{title:"स्थिर बुनियादी ढांचा", detail:"मुख्य वित्तीय अनुपातों में कोई गंभीर गिरावट नहीं दिख रही है।"}]).map(p => `
              <div style="margin-bottom:8px;font-size:12.5px;">
                <div style="color:#10b981;font-weight:600;">• ${p.title}</div>
                <div style="color:var(--text-main);font-size:11.5px;padding-left:10px;opacity:0.9;">${p.detail}</div>
              </div>
            `).join("")}
          </div>

          <div style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.35);border-radius:10px;padding:12px;">
            <div style="color:#ef4444;font-weight:700;font-size:13.5px;margin-bottom:8px;">⚠️ सावधानियाँ (Cons — ब्यौरा सहित)</div>
            ${(safeData.cons?.length ? safeData.cons : [{title:"कोई बड़ा रेड फ्लैग नहीं", detail:"वर्तमान उपलब्ध डेटा के अनुसार कोई बड़ा नकारात्मक संकेत नहीं है।"}]).map(c => `
              <div style="margin-bottom:8px;font-size:12.5px;">
                <div style="color:#ef4444;font-weight:600;">• ${c.title}</div>
                <div style="color:var(--text-main);font-size:11.5px;padding-left:10px;opacity:0.9;">${c.detail}</div>
              </div>
            `).join("")}
          </div>
        </div>
      </div>

      <!-- TAB 2: 12 QUARTERS & 6-8 YEARS FINANCIALS -->
      <div id="${symbol}_tab_fin" style="display:none;flex-direction:column;gap:14px;">
        ${buildVisualChart(safeData.quarterlyResults, "📊 तिमाही Sales vs Net Profit विज़ुअल ग्राफ़ (₹ Cr)")}
        <div class="fin-block">
          <h3>📅 तिमाही नतीजे (Quarterly Results — QoQ % बदलाव सहित)</h3>
          ${buildFinancialTable(safeData.quarterlyResults, "तिमाही नतीजे", "PL")}
        </div>
        <div class="fin-block">
          <h3>📈 सालाना प्रॉफ़िट और लॉस (Annual Profit &amp; Loss — YoY % बदलाव सहित)</h3>
          ${buildFinancialTable(safeData.profitLoss, "सालाना नतीजे", "PL")}
        </div>
        <div class="fin-block">
          <h3>🏦 बैलेंस शीट (Balance Sheet)</h3>
          ${buildFinancialTable(safeData.balanceSheet, "बैलेंस शीट", "BS")}
        </div>
        <div class="fin-block">
          <h3>💵 कैश फ़्लो स्टेटमेंट (Cash Flow)</h3>
          ${buildFinancialTable(safeData.cashFlow, "कैश फ़्लो", "CF")}
        </div>
      </div>

      <!-- TAB 3: DIRECT CONCALL PDF DOWNLOADS & IN-SITE NEWS READER -->
      <div id="${symbol}_tab_news" style="display:none;flex-direction:column;gap:12px;">
        <div id="${symbol}_inapp_reader" style="display:none;background:rgba(14,165,233,0.12);border:1px solid #38bdf8;border-radius:10px;padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
            <span id="${symbol}_reader_meta" style="font-size:11.5px;color:#38bdf8;font-weight:700;"></span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="document.getElementById('${symbol}_inapp_reader').style.display='none'">✕ बंद करें</button>
          </div>
          <div id="${symbol}_reader_title" style="font-size:14.5px;font-weight:700;color:var(--text-main);margin-bottom:6px;"></div>
          <div id="${symbol}_reader_body" style="font-size:13px;color:var(--text-main);line-height:1.6;"></div>
        </div>

        <div class="fin-block">
          <h3>📥 Concall Transcripts, Investor PPT &amp; Results (सीधा PDF डाउनलोड)</h3>
          ${filings.length ? `
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
              ${filings.map(f => `
                <a href="${f.pdfUrl}" download target="_blank" rel="noopener" style="display:flex;justify-content:space-between;align-items:center;gap:10px;background:rgba(16,185,129,0.08);padding:10px 12px;border-radius:8px;text-decoration:none;border-left:3px solid #10b981;">
                  <div>
                    <div style="color:var(--text-main);font-size:13px;font-weight:700;">📄 [${f.type || "PDF"}] ${f.title}</div>
                    <div style="color:var(--text-muted);font-size:11px;margin-top:2px;">${f.detail || ""} • 📅 ${f.date}</div>
                  </div>
                  <span class="btn btn-primary btn-sm" style="white-space:nowrap;">⬇️ Download PDF</span>
                </a>
              `).join("")}
            </div>
          ` : `
            <div style="font-size:12.5px;color:var(--text-muted);margin-top:6px;">
              सीधे एक्सचेंज के PDF दस्तावेज़ खोलने के लिए नीचे क्लिक करें:
              <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;">
                <a href="${exchangeDirectUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">📥 ${safeData.exchange || "NSE/BSE"} Direct Announcements &amp; Concall PDFs ↗</a>
              </div>
            </div>
          `}
        </div>

        <div class="fin-block">
          <h3>📅 अपकमिंग रिजल्ट्स व डिविडेंड इतिहास</h3>
          <div class="modal-grid">
            <div class="stat-card"><div class="stat-label">अगला तिमाही रिजल्ट</div><div class="stat-val" style="color:#f59e0b;">${events.nextEarningsDate || "घोषणा प्रतीक्षित"}</div></div>
            <div class="stat-card"><div class="stat-label">Ex-Dividend Date</div><div class="stat-val">${events.exDividendDate || "-"}</div></div>
            <div class="stat-card"><div class="stat-label">पिछला डिविडेंड</div><div class="stat-val" style="color:#10b981;">${events.lastDividendAmount || "-"}</div></div>
            <div class="stat-card"><div class="stat-label">Dividend Yield</div><div class="stat-val">${ratios.dividendYield || 0}%</div></div>
          </div>
        </div>

        <div class="fin-block">
          <h3>🚀 ${cleanComp} का भविष्य का प्लान (Expansion, Capex &amp; Orders — निचोड़ सहित)</h3>
          <div id="${symbol}_future_box">${renderInAppNewsCards(safeData.futurePlans, "fut")}</div>
        </div>

        <div class="fin-block">
          <h3>🏦 ${cleanComp} पर फंड हाउस व ब्रोकरेज कमेंट्री (निचोड़ सहित)</h3>
          <div id="${symbol}_fund_box">${renderInAppNewsCards(safeData.fundHouseCommentary, "fnd")}</div>
        </div>

        <div class="fin-block">
          <h3>📰 ${cleanComp} की ताज़ा मार्केट न्यूज़ (निचोड़ व स्रोत सहित)</h3>
          <div id="${symbol}_news_box">${renderInAppNewsCards(safeData.morningNews, "morn")}</div>
        </div>
      </div>

      <!-- TAB 4: TECHNICAL -->
      <div id="${symbol}_tab_tech" style="display:none;flex-direction:column;gap:12px;">
        <div class="fin-block">
          <h3>🎯 टेक्निकल चार्ट पैटर्न और प्रमुख स्तर</h3>
          <div class="modal-grid">
            <div class="stat-card"><div class="stat-label">CMP</div><div class="stat-val">₹${formatNum(tech.cmp)}</div></div>
            <div class="stat-card"><div class="stat-label">20 EMA</div><div class="stat-val">₹${formatNum(tech.ema20)}</div></div>
            <div class="stat-card"><div class="stat-label">50 EMA</div><div class="stat-val">₹${formatNum(tech.ema50)}</div></div>
            <div class="stat-card"><div class="stat-label">200 EMA</div><div class="stat-val">₹${formatNum(tech.ema200)}</div></div>
            <div class="stat-card"><div class="stat-label">RSI (14)</div><div class="stat-val">${formatNum(tech.rsi)}</div></div>
            <div class="stat-card"><div class="stat-label">Support Zone</div><div class="stat-val" style="color:#f59e0b;">₹${formatNum(tech.support)}</div></div>
            <div class="stat-card"><div class="stat-label">Resistance Zone</div><div class="stat-val" style="color:#38bdf8;">₹${formatNum(tech.resistance)}</div></div>
          </div>
          <div style="margin-top:12px;padding:12px;border-radius:8px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.25);font-size:13px;">
            <div><b>चार्ट पैटर्न:</b> <span style="color:#38bdf8;font-weight:700;">${tech.pattern}</span></div>
            <div style="margin-top:6px;"><b>संभावित टारगेट 1:</b> <span style="color:#10b981;font-weight:700;">₹${tech.illustrativeTarget1}</span> &nbsp;|&nbsp; <b>टारगेट 2:</b> <span style="color:#10b981;font-weight:700;">₹${tech.illustrativeTarget2}</span> &nbsp;|&nbsp; <b>स्टॉप-लॉस:</b> <span style="color:#ef4444;font-weight:700;">₹${tech.illustrativeStopLoss}</span></div>
          </div>
        </div>
      </div>

      <!-- TAB 5: PEERS & INVESTORS -->
      <div id="${symbol}_tab_peers" style="display:none;flex-direction:column;gap:12px;">
        <div class="fin-block">
          <h3>👥 इन्वेस्टर्स व शेयरहोल्डिंग पैटर्न</h3>
          <div class="modal-grid">
            <div class="stat-card"><div class="stat-label">Promoters (प्रमोटर)</div><div class="stat-val" style="color:#f59e0b;">${sh.promoter || "-"}%</div></div>
            <div class="stat-card"><div class="stat-label">FII / DII / Mutual Funds</div><div class="stat-val" style="color:#38bdf8;">${sh.institutions || "-"}%</div></div>
            <div class="stat-card"><div class="stat-label">Public / Retail</div><div class="stat-val" style="color:#10b981;">${sh.public || "-"}%</div></div>
          </div>

          ${hasShBar ? `
          <div style="display:flex;height:12px;border-radius:6px;overflow:hidden;margin-top:10px;background:#1e293b;">
            <div title="Promoter: ${pVal}%" style="width:${pVal}%;background:#f59e0b;"></div>
            <div title="FII/DII: ${iVal}%" style="width:${iVal}%;background:#38bdf8;"></div>
            <div title="Public: ${rVal}%" style="width:${rVal}%;background:#10b981;"></div>
          </div>` : ""}

          ${topInvestors.length ? `
          <div style="margin-top:12px;">
            <div style="font-size:12.5px;font-weight:600;color:var(--text-muted);margin-bottom:6px;">🏦 प्रमुख बड़े निवेशक (Top Institutional / Mutual Fund Holders):</div>
            <div class="fin-table-wrap">
              <table class="fin-table">
                <thead><tr><th>निवेशक / फंड हाउस का नाम</th><th>हिस्सेदारी (%)</th></tr></thead>
                <tbody>
                  ${topInvestors.map(inv => `<tr><td><strong>${inv.name}</strong></td><td>${inv.pct}%</td></tr>`).join("")}
                </tbody>
              </table>
            </div>
          </div>` : ""}
        </div>

        <div class="fin-block">
          <h3>🏢 सेक्टर पीयर कंपैरिजन (${targetSector})</h3>
          <div class="fin-table-wrap">
            <table class="fin-table">
              <thead>
                <tr>
                  <th>कंपनी</th>
                  <th>CMP (₹)</th>
                  <th>M.Cap (Cr)</th>
                  <th>P/E</th>
                  <th>ROE %</th>
                  <th>Debt/Eq</th>
                  <th>F-Score</th>
                </tr>
              </thead>
              <tbody>
                ${peerRows.map(p => {
                  const isCur = p.symbol === symbol;
                  return `<tr style="background:${isCur ? 'rgba(56,189,248,0.14)' : 'transparent'};cursor:pointer;" onclick="window.renderProResearch('${p.symbol}','${containerId}',window.allStocks || [])">
                    <td><strong style="color:${isCur ? '#38bdf8' : 'inherit'};">${p.symbol}</strong></td>
                    <td>${p.cmp}</td>
                    <td>${p.mcap ? Number(p.mcap).toLocaleString('en-IN') : '-'}</td>
                    <td>${p.pe || '-'}</td>
                    <td>${p.roe || '-'}</td>
                    <td>${p.de ?? '-'}</td>
                    <td style="color:#10b981;font-weight:700;">${p.piotroski}/9</td>
                  </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- TAB 6: CUSTOM RESEARCH STUDIO -->
      <div id="${symbol}_tab_custom" style="display:none;flex-direction:column;gap:12px;">
        <div class="fin-block">
          <h3>✍️ मेरा निजी रिसर्च नोट व कस्टम डेटा (${symbol})</h3>
          <p style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">यहाँ आप इस कंपनी के बारे में अपनी खुद की रिसर्च, Concall का खास निचोड़, मैनेजमेंट गाइडेंस या बाइंग ज़ोन लिखकर सेव कर सकते हैं।</p>
          <textarea id="${symbol}_custom_note_input" rows="5" style="width:100%;padding:10px;border-radius:8px;border:1px solid var(--border-strong);background:var(--bg-input);color:var(--text-main);font-size:13px;" placeholder="उदाहरण: Q3 Concall में मैनेजमेंट ने अगले 2 साल में 25% रेवेन्यू ग्रोथ और नए प्लांट से मार्जिन सुधार का लक्ष्य दिया है...">${savedCustomNote}</textarea>
          <div style="display:flex;gap:8px;margin-top:8px;">
            <button type="button" class="btn btn-primary btn-sm" onclick="window.saveCustomResearchNote('${symbol}')">💾 मेरा नोट सेव करें</button>
            <span id="${symbol}_note_status" style="font-size:12px;color:#10b981;align-self:center;"></span>
          </div>
        </div>
      </div>

    </div>
  `;

  if (!safeData.futurePlans || !safeData.futurePlans.length) {
    fetchLiveNewsFallback(cleanComp, symbol, "expansion OR capex OR order OR future plan").then(items => {
      const el = document.getElementById(`${symbol}_future_box`);
      if (el && items.length) el.innerHTML = renderInAppNewsCards(items, "fut");
    });
  }
  if (!safeData.fundHouseCommentary || !safeData.fundHouseCommentary.length) {
    fetchLiveNewsFallback(cleanComp, symbol, "target price OR brokerage OR mutual fund").then(items => {
      const el = document.getElementById(`${symbol}_fund_box`);
      if (el && items.length) el.innerHTML = renderInAppNewsCards(items, "fnd");
    });
  }
  if (!safeData.morningNews || !safeData.morningNews.length) {
    fetchLiveNewsFallback(cleanComp, symbol, "share news OR results").then(items => {
      const el = document.getElementById(`${symbol}_news_box`);
      if (el && items.length) el.innerHTML = renderInAppNewsCards(items, "morn");
    });
  }
};

window.openInAppNewsReader = function (nid, symbol) {
  const item = (window.__inAppNewsStore || {})[nid];
  const box = document.getElementById(`${symbol}_inapp_reader`);
  if (!item || !box) return;
  document.getElementById(`${symbol}_reader_meta`).textContent = `📰 स्रोत: ${item.source} • 📅 ${item.date}`;
  document.getElementById(`${symbol}_reader_title`).textContent = item.title;
  document.getElementById(`${symbol}_reader_body`).textContent = item.summary || item.title;
  box.style.display = "block";
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
};

window.saveCustomResearchNote = function (symbol) {
  const inp = document.getElementById(`${symbol}_custom_note_input`);
  const st = document.getElementById(`${symbol}_note_status`);
  if (!inp) return;
  localStorage.setItem(`bharatstock_custom_${symbol}`, inp.value);
  if (st) {
    st.textContent = "✅ आपका निजी रिसर्च नोट सुरक्षित सेव हो गया है!";
    setTimeout(() => { st.textContent = ""; }, 3000);
  }
};

window.switchProTab = function (symbol, tabKey, btnEl) {
  const panes = document.querySelectorAll(`[id^="${symbol}_tab_"]`);
  panes.forEach(p => (p.style.display = "none"));
  const activePane = document.getElementById(`${symbol}_${tabKey}`);
  if (activePane) activePane.style.display = "flex";

  const bar = document.getElementById(`proTabsBar_${symbol}`);
  if (bar) {
    bar.querySelectorAll("button").forEach(b => {
      b.className = "btn btn-secondary btn-sm";
    });
  }
  if (btnEl) {
    btnEl.className = "btn btn-primary btn-sm";
  }
};

window.jumpToProSection = function (symbol, tabKey) {
  const btn = document.getElementById(`btn_${symbol}_${tabKey}`);
  window.switchProTab(symbol, tabKey, btn);
};

window.speakStockSummary = function () {
  const d = window.__currentResearchData;
  if (!d || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const text = `${d.name} का वर्तमान भाव ${d.technicalAnalysis?.cmp || ""} रुपये है। कंपनी की बिक्री की दिशा ${d.salesOutlook?.direction || "स्थिर"} है। पियोट्रोस्की स्कोर 9 में से ${d.piotroski?.score ?? "उपलब्ध नहीं"} है।`;
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "hi-IN";
  window.speechSynthesis.speak(utter);
};
