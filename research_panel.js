async function fetchLiveNewsFallback(cleanComp, sym, keywords) {
  try {
    const query = `"${cleanComp}" ${keywords}`.trim();
    const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;
    const apiUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rssUrl)}`;
    const res = await fetch(apiUrl);
    if (!res.ok) return [];
    const json = await res.json();
    if (json.status !== "ok" || !Array.isArray(json.items)) return [];

    const fullCompLow = cleanComp.toLowerCase().trim();
    const symLow = sym.toLowerCase().trim();

    return json.items
      .filter(it => {
        const titleLow = (it.title || "").toLowerCase();
        const cleanedTitle = titleLow.replace(/\b(icici direct|hdfc securities|kotak securities|axis direct|motilal oswal|sharekhan)\b/g, "");
        const hasExactName = fullCompLow.length >= 3 && cleanedTitle.includes(fullCompLow);
        const hasSymbol = symLow.length >= 3 && new RegExp(`\\b${symLow}\\b`, "i").test(cleanedTitle);
        return hasExactName || hasSymbol;
      })
      .slice(0, 4)
      .map(it => ({
        title: it.title || "",
        summary: (it.description || it.content || it.title || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 380),
        link: it.link || "",
        date: (it.pubDate || "").slice(0, 16),
        source: it.author || "Market News"
      }));
  } catch {
    return [];
  }
}

// =====================================================
// FIREBASE OVERRIDE LOADER (sharekundli-db)
// =====================================================
const SK_FIREBASE_CONFIG = {
  apiKey: "AIzaSyCjSpYU40CN3r8JJfzM24XmHbyLtthszpA",
  authDomain: "sharekundli-db.firebaseapp.com",
  projectId: "sharekundli-db",
  storageBucket: "sharekundli-db.firebasestorage.app",
  messagingSenderId: "930942289267",
  appId: "1:930942289267:web:918a7801b8e8800f99f106"
};

let __skDbPromise = null;
function getShareKundliFirestore() {
  if (!__skDbPromise) {
    __skDbPromise = (async () => {
      try {
        const { initializeApp, getApps } = await import("https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js");
        const { getFirestore, doc, getDoc } = await import("https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js");
        const app = getApps().find(a => a.name === "sharekundli-db") || initializeApp(SK_FIREBASE_CONFIG, "sharekundli-db");
        return { db: getFirestore(app), doc, getDoc };
      } catch (e) {
        console.warn("Firebase load skipped:", e);
        return null;
      }
    })();
  }
  return __skDbPromise;
}

async function fetchStockOverride(symbol) {
  try {
    const fb = await getShareKundliFirestore();
    if (!fb) return null;
    const snap = await fb.getDoc(fb.doc(fb.db, "stock_overrides", symbol.toUpperCase()));
    return snap.exists() ? snap.data() : null;
  } catch (e) {
    console.warn("Override fetch error:", e);
    return null;
  }
}

window.switchEcQuarterTab = function (symbol, qKey, btnEl) {
  const wrap = document.getElementById(`${symbol}_ec_wrap`);
  if (!wrap) return;
  wrap.querySelectorAll(".ec-q-pane").forEach(p => (p.style.display = "none"));
  const target = document.getElementById(`${symbol}_ec_pane_${qKey.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
  if (target) target.style.display = "block";
  wrap.querySelectorAll(".ec-q-btn").forEach(b => (b.className = "btn btn-secondary btn-sm ec-q-btn"));
  if (btnEl) btnEl.className = "btn btn-primary btn-sm ec-q-btn";
};

function buildImportantNewsHTML(symbol, fbOverride) {
  const list = Array.isArray(fbOverride?.importantNews) ? [...fbOverride.importantNews] : [];
  if (!list.length) return "";

  const escapeHtml = (str) => String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  list.sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  return `
    <div class="fin-block" style="border:1px solid rgba(56,189,248,0.4);background:var(--bg-card);border-radius:10px;padding:12px;">
      <h3 style="margin-top:0;color:var(--accent);">📌 Important News &amp; Corporate Updates (${symbol})</h3>
      <div style="font-size:11.5px;color:var(--text-muted);margin:-4px 0 10px 0;">
        Verified timeline of key company announcements • <b>Source: NSE / BSE Corporate Filing</b>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${list.map(n => `
          <div style="background:rgba(148,163,184,0.08);border-left:3px solid #10b981;border-radius:8px;padding:10px 12px;">
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:5px;font-size:11px;">
              <span style="background:rgba(56,189,248,0.16);color:#38bdf8;font-weight:700;padding:2px 8px;border-radius:12px;">📅 ${escapeHtml(n.date || "-")}</span>
              <span style="background:rgba(16,185,129,0.16);color:#10b981;font-weight:700;padding:2px 8px;border-radius:12px;">${escapeHtml(n.category || "Update")}</span>
            </div>
            <div style="font-size:13px;line-height:1.55;color:var(--text-main);white-space:pre-line;">${escapeHtml(n.text || "")}</div>
            ${n.link ? `<a href="${escapeHtml(n.link)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:6px;font-size:11.5px;color:#38bdf8;text-decoration:none;font-weight:600;">📄 View Source / Filing ↗</a>` : ""}
          </div>
        `).join("")}
      </div>
    </div>`;
}

function buildEarningsCallSummaryHTML(symbol, fbOverride, fallbackOutlook) {
  const ecMap = {};
  if (fbOverride && fbOverride.earningsCalls && typeof fbOverride.earningsCalls === "object") {
    Object.keys(fbOverride.earningsCalls).forEach(k => {
      if (fbOverride.earningsCalls[k]) ecMap[k] = fbOverride.earningsCalls[k];
    });
  }
  // बैकवर्ड कम्पैटिबिलिटी: अगर पुराने रिकॉर्ड में सीधे orderBook/keyCustomers/adminNotes हैं
  if (!Object.keys(ecMap).length && fbOverride && (fbOverride.orderBook || fbOverride.keyCustomers || fbOverride.adminNotes)) {
    const fallbackKey = (fbOverride.period || "Latest").trim();
    ecMap[fallbackKey] = {
      orderBook: fbOverride.orderBook || "",
      keyCustomers: fbOverride.keyCustomers || "",
      adminNotes: fbOverride.adminNotes || "",
      pdfUrl: fbOverride.latestPdfUrl || "",
      xbrlUrl: fbOverride.latestXbrlUrl || ""
    };
  }

  const qKeys = Object.keys(ecMap).sort((a, b) => b.localeCompare(a));
  if (!qKeys.length) {
    return `
      <div class="fin-block" style="border:1px solid var(--border-color);background:rgba(56,189,248,0.04);">
        <h3 style="margin-top:0;">🎙️ Earnings Call Summary</h3>
        <div style="font-size:12.5px;color:var(--text-muted);line-height:1.6;">
          इस कंपनी का मैनुअल <b>Earnings Call Summary</b> अभी अपडेट नहीं किया गया है। अभी के लिए <b>Yahoo Finance / Auto-Sync</b> से प्राप्त सारांश:
          <div style="margin-top:8px;padding:10px 12px;border-radius:8px;background:var(--bg-card);border-left:3px solid #38bdf8;color:var(--text-main);">
            <b>Outlook:</b> ${fallbackOutlook?.direction || "Stable Trend"} — ${fallbackOutlook?.outlookSummary || "Revenue trajectory will be updated after quarterly filings."}
          </div>
        </div>
      </div>`;
  }

  const cardsConfig = [
    { key: "orderBook", title: "📦 Order Book / Deal Pipeline / Loan Book", color: "#10b981", bg: "rgba(16,185,129,0.08)" },
    { key: "marginCost", title: "📊 Margin & Cost Pressure", color: "#38bdf8", bg: "rgba(56,189,248,0.08)" },
    { key: "capexInvestments", title: "🏗️ Capex & Investments", color: "#a855f7", bg: "rgba(168,85,247,0.08)" },
    { key: "keyCustomers", title: "👥 Key Customers & Segments", color: "#0ea5e9", bg: "rgba(14,165,233,0.08)" },
    { key: "operationalHighlights", title: "⚙️ Operational Highlights & Network", color: "#14b8a6", bg: "rgba(20,184,166,0.08)" },
    { key: "managementGuidance", title: "🧭 Management Guidance & Future Roadmap", color: "#6366f1", bg: "rgba(99,102,241,0.08)" },
    { key: "adminNotes", title: "🛡️ Important Notes & Risks (Debt, Cash Flow, Dividend & Auditor)", color: "#f59e0b", bg: "rgba(245,158,11,0.08)", fullWidth: true }
  ];

  const tabsHtml = qKeys.map((q, idx) => `
    <button type="button" class="btn ${idx === 0 ? "btn-primary" : "btn-secondary"} btn-sm ec-q-btn" onclick="window.switchEcQuarterTab('${symbol}','${q.replace(/'/g, "\\'")}',this)">
      📅 ${q}
    </button>
  `).join("");

  const panesHtml = qKeys.map((q, idx) => {
    const ec = ecMap[q] || {};
    const safeId = `${symbol}_ec_pane_${q.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const visibleCards = cardsConfig.filter(c => (ec[c.key] || "").trim() !== "");

    const cardsHtml = visibleCards.length
      ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-top:10px;">
          ${visibleCards.map(c => `
            <div style="background:${c.bg};border:1px solid ${c.color};border-radius:10px;padding:12px;${c.fullWidth ? "grid-column:1 / -1;" : ""}">
              <div style="font-size:11.5px;font-weight:700;color:${c.color};text-transform:uppercase;letter-spacing:0.3px;margin-bottom:6px;">${c.title}</div>
              <div style="font-size:12.5px;line-height:1.6;color:var(--text-main);white-space:pre-line;">${ec[c.key]}</div>
            </div>
          `).join("")}
        </div>`
      : `<div style="font-size:12.5px;color:var(--text-muted);padding:10px 0;">इस क्वार्टर (${q}) के लिए अभी कोई नोट्स नहीं जोड़े गए हैं।</div>`;

    const linksHtml = (ec.pdfUrl || ec.xbrlUrl)
      ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;">
          ${ec.pdfUrl ? `<a href="${ec.pdfUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="text-decoration:none;">📄 Concall / Result PDF (${q}) ↗</a>` : ""}
          ${ec.xbrlUrl ? `<a href="${ec.xbrlUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="text-decoration:none;">🧾 XBRL Filing (${q}) ↗</a>` : ""}
        </div>`
      : "";

    return `
      <div id="${safeId}" class="ec-q-pane" style="display:${idx === 0 ? "block" : "none"};">
        ${cardsHtml}
        ${linksHtml}
      </div>`;
  }).join("");

  return `
    <div id="${symbol}_ec_wrap" class="fin-block" style="border:1px solid rgba(56,189,248,0.35);background:var(--bg-card);">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
        <h3 style="margin:0;color:var(--accent);">🎙️ Earnings Call Summary (Quarter-wise)</h3>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">${tabsHtml}</div>
      </div>
      ${panesHtml}
    </div>`;
}

window.renderProResearch = async function (symbol, containerId, allStocksList = []) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const liveStock = (allStocksList || []).find(s => s.symbol === symbol) || {};
  container.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-muted);">⏳ Loading 360° Institutional Research Dashboard for ${symbol}...</div>`;

  let data = null;
  let fundCache = window.__fundCache || null;
  let fbOverride = null;

  try {
    const reqs = [
      fetch(`fundamentals/${encodeURIComponent(symbol)}.json`).catch(() => null),
      fetchStockOverride(symbol)
    ];
    if (!fundCache) reqs.push(fetch(`fundamentals_cache.json`).catch(() => null));
    const [res, ovrRes, cacheRes] = await Promise.all(reqs);
    if (res && res.ok) data = await res.json();
    fbOverride = ovrRes || null;
    if (cacheRes && cacheRes.ok) {
      fundCache = await cacheRes.json();
      window.__fundCache = fundCache;
    }
  } catch {
    data = null;
  }
  fundCache = fundCache || {};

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
    healthScore: "-",
    grahamFairValue: 0,
    salesOutlook: {
      direction: "Consolidation / Sync Queued",
      badgeColor: "#38bdf8",
      qoqChange: null,
      yoyChange: null,
      drivers: ["Detailed quarterly analysis for this company is queued in the nightly auto-sync batch."],
      outlookSummary: "Revenue trajectory will be determined by upcoming quarterly results and volume growth."
    },
    nseFilings: [],
    upcomingEvents: { nextEarningsDate: "Awaited", exDividendDate: "-", lastDividendAmount: "-", dividendHistory: [] },
    piotroski: { score: "-", maxScore: 9, rating: "Synced", points: ["Financial checks in progress"] },
    growth: { salesCagr: "-", profitCagr: "-" },
    shareholding: { promoter: "-", institutions: "-", public: "-", pledgePct: liveStock.promoterPledge ?? 0, topInvestors: [] },
    technicalAnalysis: {
      cmp: liveStock.cmp || 0, ema20: liveStock.ema20 || 0, ema50: liveStock.ema50 || 0, ema200: liveStock.ema200 || 0,
      rsi: liveStock.rsi || 50, pattern: liveStock.pattern || "Consolidation", trend: liveStock.patternSignal || "Neutral",
      support: liveStock.cmp ? +(liveStock.cmp * 0.94).toFixed(2) : "-",
      resistance: liveStock.cmp ? +(liveStock.cmp * 1.07).toFixed(2) : "-"
    },
    pros: [], cons: [], morningNews: [], futurePlans: [], fundHouseCommentary: [], corporateNews: [],
    ratios: {
      marketCap: liveStock.marketCap || 0, pe: liveStock.pe || 0, pb: 0, peg: 0, evEbitda: 0,
      roe: liveStock.roe || 0, roce: liveStock.roce || 0, debtToEquity: liveStock.debtToEquity ?? 0,
      dividendYield: liveStock.dy ?? 0, faceValue: liveStock.fv ?? null,
      bookValue: 0, eps: 0, fiftyTwoWeekHigh: 0, fiftyTwoWeekLow: 0
    },
    quarterlyResults: {}, profitLoss: {}, balanceSheet: {}, cashFlow: {}
  };

  // =====================================================
  // MERGE FIREBASE OVERRIDE + AUTO-CALC + NEW QTR COLUMN
  // =====================================================
  const liveCmp = Number(liveStock.cmp || safeData.technicalAnalysis?.cmp || 0);
  if (fbOverride) {
    if (fbOverride.companyName) safeData.name = fbOverride.companyName;
    safeData.shareholding = safeData.shareholding || {};
    if (fbOverride.promoterHolding !== null && fbOverride.promoterHolding !== undefined) {
      safeData.shareholding.promoter = fbOverride.promoterHolding;
    }
    if (fbOverride.promoterPledge !== null && fbOverride.promoterPledge !== undefined) {
      safeData.shareholding.pledgePct = fbOverride.promoterPledge;
    }
    const fii = Number(fbOverride.fiiHolding || 0);
    const dii = Number(fbOverride.diiHolding || 0);
    if (fii > 0 || dii > 0) {
      safeData.shareholding.institutions = +(fii + dii).toFixed(2);
    }
    safeData.ratios = safeData.ratios || {};
    if (fbOverride.ttmEps !== null && fbOverride.ttmEps !== undefined && Number(fbOverride.ttmEps) !== 0) {
      safeData.ratios.eps = Number(fbOverride.ttmEps);
      if (liveCmp > 0 && Number(fbOverride.ttmEps) > 0) {
        safeData.ratios.pe = +(liveCmp / Number(fbOverride.ttmEps)).toFixed(2);
      }
    }
    if (fbOverride.totalSharesCr !== null && fbOverride.totalSharesCr !== undefined && Number(fbOverride.totalSharesCr) > 0) {
      if (liveCmp > 0) {
        safeData.ratios.marketCap = +(liveCmp * Number(fbOverride.totalSharesCr)).toFixed(2);
      }
    }

    // सभी सेव किए गए क्वार्टर्स के पूरे P&L कॉलम ऑटो-मर्ज करें
    safeData.quarterlyResults = safeData.quarterlyResults || {};
    const applyQtrToTable = (qKey, qObj) => {
      if (!qKey || !qObj) return;
      const existingQ = safeData.quarterlyResults[qKey] || {};
      if (qObj.revenueCr !== null && qObj.revenueCr !== undefined) {
        existingQ["Total Revenue"] = Number(qObj.revenueCr);
        existingQ["Operating Revenue"] = Number(qObj.revenueCr);
      }
      if (qObj.expensesCr !== null && qObj.expensesCr !== undefined) {
        existingQ["Total Expenses"] = Number(qObj.expensesCr);
      }
      if (qObj.ebitdaCr !== null && qObj.ebitdaCr !== undefined) {
        existingQ["EBITDA"] = Number(qObj.ebitdaCr);
        existingQ["Operating Income"] = Number(qObj.ebitdaCr);
      }
      if (qObj.interestCr !== null && qObj.interestCr !== undefined) {
        existingQ["Interest Expense"] = Number(qObj.interestCr);
      }
      if (qObj.depreciationCr !== null && qObj.depreciationCr !== undefined) {
        existingQ["Reconciled Depreciation"] = Number(qObj.depreciationCr);
      }
      if (qObj.pbtCr !== null && qObj.pbtCr !== undefined) {
        existingQ["Pretax Income"] = Number(qObj.pbtCr);
      }
      if (qObj.taxCr !== null && qObj.taxCr !== undefined) {
        existingQ["Tax Provision"] = Number(qObj.taxCr);
      }
      if (qObj.netProfitCr !== null && qObj.netProfitCr !== undefined) {
        existingQ["Net Income"] = Number(qObj.netProfitCr);
      }
      if (qObj.ttmEps !== null && qObj.ttmEps !== undefined) {
        existingQ["Basic EPS"] = Number(qObj.ttmEps);
      }
      if (Object.keys(existingQ).length) {
        safeData.quarterlyResults[qKey] = existingQ;
      }
    };

    if (fbOverride.earningsCalls && typeof fbOverride.earningsCalls === "object") {
      Object.keys(fbOverride.earningsCalls).forEach(qKey => {
        applyQtrToTable(qKey.trim(), fbOverride.earningsCalls[qKey]);
      });
    }
    if (fbOverride.period) {
      applyQtrToTable(fbOverride.period.trim(), fbOverride);
    }
  }

  window.__currentResearchData = safeData;
  window.__inAppNewsStore = {};

  const pScore = safeData.piotroski?.score ?? "-";
  const pColor = typeof pScore === "number" ? (pScore >= 7 ? "#10b981" : pScore >= 4 ? "#f59e0b" : "#ef4444") : "#38bdf8";
  const ratios = { ...(safeData.ratios || {}) };

  if (ratios.pe > 0 && (safeData.growth?.profitCagr || 0) > 0) {
    ratios.peg = +(ratios.pe / safeData.growth.profitCagr).toFixed(2);
  }
  if ((!ratios.evEbitda || ratios.evEbitda === 0) && ratios.marketCap > 0 && safeData.profitLoss) {
    const plKeys = Object.keys(safeData.profitLoss).sort((a, b) => b.localeCompare(a));
    if (plKeys.length > 0) {
      const latestPl = safeData.profitLoss[plKeys[0]] || {};
      const ebitdaVal = latestPl["EBITDA"] ?? latestPl["Normalized EBITDA"] ?? latestPl["Operating Income"] ?? latestPl["OperatingIncome"] ?? 0;
      if (ebitdaVal > 0) ratios.evEbitda = +(ratios.marketCap / ebitdaVal).toFixed(2);
    }
  }

  const sh = safeData.shareholding || {};
  const pledgePct = sh.pledgePct ?? liveStock.promoterPledge ?? fundCache[symbol]?.promoterPledge ?? 0;
  const topInvestors = sh.topInvestors || [];
  const events = safeData.upcomingEvents || {};
  const filings = safeData.nseFilings || [];
  const outlook = safeData.salesOutlook || {};
  const cleanComp = (safeData.name || symbol).replace(/Limited|Ltd\.?/gi, "").trim();

  const filterStrictCompanyNews = (items) => {
    if (!Array.isArray(items) || !items.length) return [];
    const compLow = cleanComp.toLowerCase().trim();
    const symLow = symbol.toLowerCase().trim();

    return items.filter(n => {
      const titleLow = (n.title || "").toLowerCase();
      const cleanedTitle = titleLow.replace(/\b(icici direct|hdfc securities|kotak securities|axis direct|motilal oswal|sharekhan)\b/g, "");
      const hasFullName = compLow.length >= 3 && cleanedTitle.includes(compLow);
      const hasSymbol = symLow.length >= 3 && new RegExp(`\\b${symLow}\\b`, "i").test(cleanedTitle);
      return hasFullName || hasSymbol;
    });
  };

  const cleanFuture = filterStrictCompanyNews(safeData.futurePlans);
  const cleanFund = filterStrictCompanyNews(safeData.fundHouseCommentary);
  const cleanNews = filterStrictCompanyNews(safeData.morningNews);

  const dvmTotal = liveStock.dvmScore || 55;
  const dScore = liveStock.durabilityScore || 55;
  const vScore = liveStock.valuationScore || 55;
  const mScore = liveStock.momentumScore || 55;

  const peVal = Number(ratios.pe || 0);
  const valZone = peVal <= 0 ? "N/A" : peVal < 18 ? "🟢 Undervalued Zone" : peVal <= 35 ? "🟡 Fairly Valued" : "🔴 Expensive / High P/E";

  const targetSector = safeData.sector || liveStock.sector || "";
  const sectorPeers = (allStocksList || []).filter(s => (s.sector === targetSector) || (fundCache[s.symbol]?.sector === targetSector));
  const peerPEs = sectorPeers.map(x => Number(x.pe || 0)).filter(v => v > 0 && v < 150).sort((a, b) => a - b);
  const peerROEs = sectorPeers.map(x => Number(x.roe || 0)).filter(v => v !== 0).sort((a, b) => a - b);
  const medianPE = peerPEs.length ? peerPEs[Math.floor(peerPEs.length / 2)].toFixed(1) : "-";
  const medianROE = peerROEs.length ? peerROEs[Math.floor(peerROEs.length / 2)].toFixed(1) + "%" : "-";

  const exchangeDirectUrl = (safeData.exchange === "BSE" && safeData.bseCode)
    ? `https://www.bseindia.com/stock-share-price/x/y/${encodeURIComponent(safeData.bseCode)}/corp-announcements/`
    : `https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=${encodeURIComponent(symbol)}`;

  const formatNumLocal = (val, suffix = "") => {
    if (val === null || val === undefined || val === 0 || val === "-") return "-";
    return `${Number(val).toLocaleString("en-IN", { maximumFractionDigits: 2 })}${suffix}`;
  };

  const buildVisualChart = (plObj, headingTitle = "📊 Sales vs Net Profit Visual Trend (₹ Cr)") => {
    const periods = Object.keys(plObj || {}).sort((a, b) => a.localeCompare(b));
    if (!periods.length) return "";
    const points = periods.map(p => {
      const row = plObj[p] || {};
      const rev = row["Total Revenue"] ?? row["TotalRevenue"] ?? row["Operating Revenue"] ?? row["OperatingRevenue"] ?? 0;
      const net = row["Net Income"] ?? row["NetIncome"] ?? row["Net Income Common Stockholders"] ?? 0;
      const dt = new Date(p);
      const lbl = Number.isNaN(dt.getTime()) ? p.slice(0, 7) : dt.toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
      return { label: lbl, rev, net };
    }).filter(p => p.rev > 0 || p.net !== 0);
    if (!points.length) return "";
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
              </div>`;
          }).join("")}
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:5px;">🔵 Blue: Total Sales (₹ Cr) &nbsp;|&nbsp; 🟢 Green: Net Profit (₹ Cr)</div>
      </div>`;
  };

  const buildFinancialTable = (objData, title, tableType = "PL") => {
    const periods = Object.keys(objData || {}).filter(p => {
      const row = objData[p] || {};
      return Object.keys(row).length > 0 && Object.values(row).some(v => Number(v) !== 0);
    }).sort((a, b) => a.localeCompare(b));
    if (!periods.length) {
      return `<div style="padding:12px;border-radius:8px;background:rgba(56,189,248,0.06);border:1px solid var(--border-color);font-size:12.5px;color:var(--text-muted);">Detailed ${title} data for this company is queued for sync. Check the <b>Concall PDFs &amp; Filings</b> tab for the latest reports.</div>`;
    }
    const formatPeriodHeader = (p) => {
      const d = new Date(p);
      return Number.isNaN(d.getTime()) ? p : d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
    };
    const pickVal = (periodObj, keys) => {
      for (const k of keys) {
        if (periodObj && periodObj[k] !== undefined && periodObj[k] !== null) return Number(periodObj[k]);
      }
      return null;
    };
    const fmtCellWithGrowth = (val, prevVal, isPct = false, colorize = false, showGrowth = false) => {
      if (val === null || val === undefined || Number.isNaN(val)) return `<span style="color:var(--text-muted);">-</span>`;
      const formatted = Number(val).toLocaleString("en-IN", { maximumFractionDigits: 2 }) + (isPct ? "%" : "");
      let mainText = colorize ? `<span style="color:${val > 0 ? "#10b981" : val < 0 ? "#ef4444" : "inherit"};font-weight:700;">${formatted}</span>` : formatted;
      let growthTag = "";
      if (showGrowth && prevVal !== null && prevVal !== undefined && prevVal !== 0 && !isPct) {
        const diffPct = ((val - prevVal) / Math.abs(prevVal)) * 100;
        if (Number.isFinite(diffPct)) {
          growthTag = `<div style="font-size:10px;color:${diffPct >= 0 ? "#10b981" : "#ef4444"};font-weight:600;margin-top:2px;">${diffPct >= 0 ? "▲" : "▼"} ${Math.abs(diffPct).toFixed(1)}%</div>`;
        }
      }
      return `<div>${mainText}${growthTag}</div>`;
    };

    if (tableType === "PL") {
      const cleanRows = [
        { label: "Sales (₹ Cr)", keys: ["Total Revenue", "TotalRevenue", "Operating Revenue", "OperatingRevenue"], bold: true, showGrowth: true },
        { label: "Expenses (₹ Cr)", keys: ["Total Expenses", "TotalExpenses", "Cost Of Revenue"] },
        { label: "Operating Profit (EBITDA)", keys: ["EBITDA", "Normalized EBITDA", "Operating Income", "OperatingIncome"], bold: true, highlight: true, showGrowth: true },
        { label: "OPM % (Operating Margin)", isOpm: true, isPct: true },
        { label: "Interest Expense", keys: ["Interest Expense", "InterestExpense"] },
        { label: "Depreciation", keys: ["Reconciled Depreciation", "ReconciledDepreciation"] },
        { label: "Profit Before Tax (PBT)", keys: ["Pretax Income", "PretaxIncome"], bold: true },
        { label: "Tax Provision", keys: ["Tax Provision", "TaxProvision"] },
        { label: "Net Profit (₹ Cr)", keys: ["Net Income", "NetIncome", "Net Income Common Stockholders"], bold: true, highlight: true, colorize: true, showGrowth: true },
        { label: "NPM % (Net Margin)", isNpm: true, isPct: true },
        { label: "EPS (₹)", keys: ["Basic EPS", "BasicEPS"] }
      ];
      let html = `<div style="font-size:11.5px;color:var(--text-muted);margin:6px 0;">Comparative data across <b>${periods.length}</b> periods (₹ Cr)</div>
        <div style="overflow-x:auto;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-card);">
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;text-align:right;white-space:nowrap;">
        <thead><tr style="background:rgba(14,165,233,0.16);color:#38bdf8;">
        <th style="position:sticky;left:0;z-index:2;background:var(--bg-input);text-align:left;padding:10px 14px;">Metric (₹ Cr)</th>
        ${periods.map(p => `<th style="padding:10px 14px;">${formatPeriodHeader(p)}<div style="font-size:10px;color:var(--text-muted);font-weight:400;">${p}</div></th>`).join("")}
        </tr></thead><tbody>`;
      cleanRows.forEach(rowDef => {
        const vals = periods.map(p => {
          const pObj = objData[p] || {};
          const sales = pickVal(pObj, ["Total Revenue", "TotalRevenue", "Operating Revenue", "OperatingRevenue"]);
          const ebitda = pickVal(pObj, ["EBITDA", "Normalized EBITDA", "Operating Income", "OperatingIncome"]);
          const net = pickVal(pObj, ["Net Income", "NetIncome", "Net Income Common Stockholders"]);
          if (rowDef.isOpm) return (sales && ebitda !== null && sales > 0) ? +((ebitda / sales) * 100).toFixed(1) : null;
          if (rowDef.isNpm) return (sales && net !== null && sales > 0) ? +((net / sales) * 100).toFixed(1) : null;
          return pickVal(pObj, rowDef.keys);
        });
        if (vals.every(v => v === null)) return;
        html += `<tr style="border-bottom:1px solid var(--border-color);background:${rowDef.highlight ? "rgba(56,189,248,0.07)" : "transparent"};">
          <td style="position:sticky;left:0;z-index:1;background:var(--bg-card);text-align:left;padding:9px 14px;font-weight:${rowDef.bold ? "700" : "500"};">${rowDef.label}</td>
          ${vals.map((v, idx) => `<td style="padding:9px 14px;font-weight:${rowDef.bold ? "700" : "500"};">${fmtCellWithGrowth(v, idx > 0 ? vals[idx - 1] : null, rowDef.isPct, rowDef.colorize, rowDef.showGrowth)}</td>`).join("")}
        </tr>`;
      });
      html += `</tbody></table></div>`;
      return html;
    }

    const allMetrics = Array.from(new Set(periods.flatMap(p => Object.keys(objData[p] || {}))));
    return `<div style="overflow-x:auto;margin-top:8px;border:1px solid var(--border-color);border-radius:10px;background:var(--bg-card);">
      <table style="width:100%;border-collapse:collapse;font-size:12.5px;text-align:right;white-space:nowrap;">
      <thead><tr style="background:rgba(14,165,233,0.16);color:#38bdf8;"><th style="position:sticky;left:0;z-index:2;background:var(--bg-input);text-align:left;padding:10px 14px;">Metric (₹ Cr)</th>${periods.map(p => `<th style="padding:10px 14px;">${formatPeriodHeader(p)}</th>`).join("")}</tr></thead>
      <tbody>${allMetrics.map(m => `<tr style="border-bottom:1px solid var(--border-color);"><td style="position:sticky;left:0;z-index:1;background:var(--bg-card);text-align:left;padding:8px 14px;font-weight:600;">${m}</td>${periods.map(p => `<td style="padding:8px 14px;">${fmtCellWithGrowth(objData[p]?.[m], null)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  };

  const renderInAppNewsCards = (items, sectionPrefix) => {
    if (!items || !items.length) return `<p style="color:var(--text-muted);font-size:12.5px;margin:8px 0;">Recent news for this company is currently syncing.</p>`;
    return `<div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
      ${items.map((n, idx) => {
        const nid = `${symbol}_${sectionPrefix}_${idx}`;
        window.__inAppNewsStore[nid] = n;
        const rawUrl = (n.link && n.link !== "#") ? n.link : (n.url && n.url !== "#" ? n.url : "");
        const externalUrl = rawUrl || `https://www.google.com/search?q=${encodeURIComponent((n.title || "") + " " + cleanComp)}`;
        return `
          <div style="background:rgba(148,163,184,0.08);padding:11px 13px;border-radius:8px;border-left:3px solid #38bdf8;">
            <a href="${externalUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:var(--text-main);font-size:13px;font-weight:700;display:block;">
              ${n.title} ↗
            </a>
            <div style="color:var(--text-muted);font-size:12px;margin-top:5px;">${n.summary || n.title}</div>
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;font-size:11px;">
              <span style="color:var(--text-muted);">📰 ${n.source} • 📅 ${n.date}</span>
              <div style="display:flex;gap:10px;align-items:center;">
                <span onclick="window.openInAppNewsReader('${nid}','${symbol}')" style="cursor:pointer;color:#0284c7;font-weight:600;">📖 Quick Summary</span>
                <a href="${externalUrl}" target="_blank" rel="noopener noreferrer" style="color:#10b981;font-weight:700;text-decoration:none;">🌐 Read Full Article ↗</a>
              </div>
            </div>
          </div>`;
      }).join("")}
    </div>`;
  };

  const peerRows = sectorPeers
    .map(s => ({ symbol: s.symbol, cmp: s.cmp || "-", mcap: s.marketCap || 0, pe: s.pe || "-", roe: s.roe || "-", de: s.debtToEquity ?? "-", pledge: s.promoterPledge ?? 0, dvm: s.dvmScore || 50 }))
    .sort((a, b) => (b.mcap || 0) - (a.mcap || 0))
    .slice(0, 8);

  const pVal = Number(sh.promoter) || 0;
  const iVal = Number(sh.institutions) || 0;
  const rVal = Number(sh.public) || 0;
  const savedCustomNote = localStorage.getItem(`bharatstock_custom_${symbol}`) || "";
  const validFutureTitle = cleanFuture[0]?.title;

  const detailedValuationHtml = (() => {
    const r = safeData.ratios || {};
    const sortLatest = (obj) => Object.keys(obj || {}).sort((a, b) => new Date(b) - new Date(a));
    const bsKeys = sortLatest(safeData.balanceSheet);
    const latestBS = bsKeys.length ? safeData.balanceSheet[bsKeys[0]] : {};
    const cfKeys = sortLatest(safeData.cashFlow);
    const latestCF = cfKeys.length ? safeData.cashFlow[cfKeys[0]] : {};
    const plKeys = sortLatest(safeData.profitLoss).filter(k => {
      const row = safeData.profitLoss[k] || {};
      return (row["Total Revenue"] || row["Operating Revenue"] || 0) > 0;
    });
    const latestPL = plKeys.length ? safeData.profitLoss[plKeys[0]] : {};
    const pick = (obj, keys) => {
      for (const k of keys) {
        if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return Number(obj[k]);
      }
      return null;
    };
    const debt = pick(latestBS, ["Total Debt", "Long Term Debt"]) ?? 0;
    const cash = pick(latestBS, ["Cash Cash Equivalents And Short Term Investments", "Cash And Cash Equivalents"]) ?? 0;
    const netDebt = (debt - cash).toFixed(2);
    const fcfVal = pick(latestCF, ["Free Cash Flow"]);
    const ocfVal = pick(latestCF, ["Operating Cash Flow"]);
    const fcf = fcfVal !== null ? `₹${fcfVal.toFixed(2)} Cr` : "-";
    const ocf = ocfVal !== null ? `₹${ocfVal.toFixed(2)} Cr` : "-";
    const revenue = pick(latestPL, ["Total Revenue", "Operating Revenue"]);
    const netIncome = pick(latestPL, ["Net Income", "Net Income Common Stockholders"]);
    const ebitda = pick(latestPL, ["EBITDA", "Normalized EBITDA", "Operating Income"]);
    const ebit = pick(latestPL, ["EBIT", "Operating Income"]);
    const intExp = pick(latestPL, ["Interest Expense", "Interest Expense Non Operating"]);
    const curAssets = pick(latestBS, ["Current Assets"]);
    const curLiab = pick(latestBS, ["Current Liabilities"]);

    const opmVal = (r.opm !== undefined && r.opm !== null && r.opm !== 0) ? Number(r.opm).toFixed(2) : (revenue && ebitda !== null && revenue > 0 ? ((ebitda / revenue) * 100).toFixed(2) : null);
    const npmVal = (r.npm !== undefined && r.npm !== null && r.npm !== 0) ? Number(r.npm).toFixed(2) : (revenue && netIncome !== null && revenue > 0 ? ((netIncome / revenue) * 100).toFixed(2) : null);
    const curRatioVal = (r.currentRatio !== undefined && r.currentRatio !== null && r.currentRatio !== 0) ? Number(r.currentRatio).toFixed(2) : (curAssets && curLiab && curLiab > 0 ? (curAssets / curLiab).toFixed(2) : null);
    const intCovVal = (r.interestCoverage !== undefined && r.interestCoverage !== null && r.interestCoverage !== 0) ? Number(r.interestCoverage).toFixed(2) : (ebit !== null && intExp && Math.abs(intExp) > 0 ? (ebit / Math.abs(intExp)).toFixed(2) : null);
    const psVal = (r.priceToSales !== undefined && r.priceToSales !== null && r.priceToSales !== 0) ? Number(r.priceToSales).toFixed(2) : (r.marketCap > 0 && revenue && revenue > 0 ? (r.marketCap / revenue).toFixed(2) : null);
    const evVal = (r.enterpriseValue !== undefined && r.enterpriseValue !== null && r.enterpriseValue !== 0) ? Number(r.enterpriseValue).toFixed(2) : (r.marketCap > 0 ? (r.marketCap + debt - cash).toFixed(2) : null);

    let rawDy = Number(r.dividendYield || liveStock.dy || fundCache[symbol]?.dy || 0);
    if (rawDy > 100) rawDy = +(rawDy / 100).toFixed(2);
    const dyVal = rawDy > 0 ? rawDy : 0;
    const fvVal = r.faceValue ?? liveStock.fv ?? fundCache[symbol]?.fv ?? null;
    const fmt = (v, s = "") => (v !== undefined && v !== null && v !== "" && v !== 0 && v !== "0") ? `${v}${s}` : "-";

    const cards = [
      ["EPS (₹)", fmt(r.eps, "")],
      ["BOOK VALUE (₹)", fmt(r.bookValue, "")],
      ["DIVIDEND YIELD", fmt(dyVal, "%")],
      ["FACE VALUE", fmt(fvVal, " ₹")],
      ["OPM %", fmt(opmVal, "%")],
      ["NPM %", fmt(npmVal, "%")],
      ["CURRENT RATIO", fmt(curRatioVal, "")],
      ["INT. COVERAGE", fmt(intCovVal, "x")],
      ["PRICE / SALES", fmt(psVal, "")],
      ["EV (Cr)", evVal ? `₹${evVal} Cr` : "-"],
      ["OPERATING CF", ocf],
      ["FREE CASH FLOW", fcf],
      ["TOTAL DEBT", debt ? `₹${debt.toFixed(2)} Cr` : "-"],
      ["CASH & INV.", cash ? `₹${cash.toFixed(2)} Cr` : "-"],
      ["NET DEBT", (debt || cash) ? `₹${netDebt} Cr` : "-"],
    ];

    return `
      <div style="background:var(--bg-input); border:1px solid var(--border-color); border-radius:10px; padding:12px;">
        <h4 style="margin:0 0 10px 0; color:var(--accent); font-size:14px;">📊 Detailed Valuation, Safety &amp; Cash Flow</h4>
        <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(130px, 1fr)); gap:8px;">
          ${cards.map(([label, val]) => `
            <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:6px; padding:8px;">
              <div style="font-size:10px; color:var(--text-muted); font-weight:600;">${label}</div>
              <div style="font-size:13px; color:var(--text-main); font-weight:700; margin-top:2px;">${val}</div>
            </div>
          `).join("")}
        </div>
      </div>`;
  })();

  container.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:14px;">

      <!-- TOP INSTITUTIONAL BAR -->
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:9px 12px;border-radius:8px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.25);font-size:12px;">
        <div>
          <span style="background:#38bdf8;color:#0f172a;font-weight:700;padding:2px 8px;border-radius:12px;">🏛️ ${safeData.listedOn || safeData.exchange || liveStock.exchange || "NSE"}</span>
          <span style="margin-left:6px;font-weight:700;">Symbol: ${symbol}</span>
          <span style="margin-left:8px;padding:2px 8px;border-radius:12px;background:${pledgePct === 0 ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)'};color:${pledgePct === 0 ? '#10b981' : '#ef4444'};font-weight:700;">
            ${pledgePct === 0 ? "🛡️ Zero Promoter Pledge (0%)" : `⚠️ Promoter Pledge: ${pledgePct}%`}
          </span>
          ${fbOverride ? `<span style="margin-left:6px;padding:2px 8px;border-radius:12px;background:rgba(16,185,129,0.18);color:#10b981;font-weight:700;">✅ Verified Admin Data</span>` : ""}
        </div>
        <div style="font-weight:700;color:#38bdf8;">Valuation Meter: ${valZone}</div>
      </div>

      <!-- ACTION & TABS BAR -->
      <div id="proTabsBar_${symbol}" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;border-bottom:1px solid var(--border-color);padding-bottom:8px;">
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button type="button" id="btn_${symbol}_tab_overview" class="btn btn-primary btn-sm" onclick="window.switchProTab('${symbol}','tab_overview',this)">📌 Overview &amp; Ratios</button>
          <button type="button" id="btn_${symbol}_tab_fin" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_fin',this)">📑 Results &amp; Balance Sheet</button>
          <button type="button" id="btn_${symbol}_tab_news" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_news',this)">📰 News &amp; Concalls</button>
          <button type="button" id="btn_${symbol}_tab_peers" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_peers',this)">🏢 Investors &amp; Peers</button>
          <button type="button" id="btn_${symbol}_tab_custom" class="btn btn-secondary btn-sm" onclick="window.switchProTab('${symbol}','tab_custom',this)">✍️ My Note</button>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.speakStockSummary()">🔊 Listen</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="window.print()">🖨️ PDF</button>
        </div>
      </div>

      <!-- TAB 1: OVERVIEW -->
      <div id="${symbol}_tab_overview" style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;">
          <div class="stat-card" style="border-color:#38bdf8;">
            <div class="stat-label">QVM COMPOSITE SCORE</div>
            <div class="stat-val" style="color:#38bdf8;font-size:18px;">${dvmTotal}/100</div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:3px;">Durability: <b>${dScore}</b> • Valuation: <b>${vScore}</b> • Momentum: <b>${mScore}</b></div>
          </div>
          <div class="stat-card" style="border-color:${pColor};">
            <div class="stat-label">PIOTROSKI &amp; HEALTH SCORE</div>
            <div class="stat-val" style="color:${pColor};font-size:18px;">F-Score: ${pScore}/9 • Health: ${safeData.healthScore || "-"}/10</div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:3px;">${(safeData.piotroski?.points || []).slice(0, 2).join(" • ")}</div>
          </div>
          <div class="stat-card" style="border-color:${outlook.badgeColor || '#38bdf8'};">
            <div class="stat-label">SALES OUTLOOK</div>
            <div class="stat-val" style="color:${outlook.badgeColor || '#38bdf8'};font-size:13px;">${outlook.direction || "Stable Trend"}</div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:3px;">QoQ: ${outlook.qoqChange ?? "-"}% | YoY: ${outlook.yoyChange ?? "-"}%</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">UPCOMING RESULT &amp; DIVIDEND</div>
            <div style="font-size:12px;margin-top:4px;">📅 Next Result: <b style="color:#f59e0b;">${events.nextEarningsDate || "Awaited"}</b></div>
            <div style="font-size:12px;margin-top:2px;">💰 Last Div: <b style="color:#10b981;">${events.lastDividendAmount || "-"}</b></div>
          </div>
        </div>

        ${safeData.businessOverview ? `
          <div style="background:rgba(255,255,255,0.04);border:1px solid var(--border-color);border-radius:10px;padding:14px;">
            <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
              <h4 style="margin:0;color:var(--accent);">🏢 Business Overview</h4>
              <a href="https://www.google.com/search?q=${encodeURIComponent(cleanComp + ' major clients customers investor presentation')}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="text-decoration:none;">👥 View Key Clients ↗</a>
            </div>
            <div style="margin:0;font-size:13px;line-height:1.6;color:var(--text-main);">${safeData.businessOverview}</div>
          </div>` : ''}

        ${detailedValuationHtml}

        <div style="background:linear-gradient(135deg,rgba(14,165,233,0.12),rgba(16,185,129,0.08));border:1px solid ${outlook.badgeColor || '#38bdf8'};border-radius:10px;padding:14px;">
          <div style="font-size:14.5px;font-weight:700;margin-bottom:6px;">🧭 Revenue Direction, Key Drivers &amp; Outlook</div>
          <div style="font-size:12.5px;margin-bottom:8px;">${outlook.outlookSummary || ""}</div>
          <ul style="margin:0;padding-left:18px;font-size:12px;line-height:1.6;">
            ${(outlook.drivers || []).map(d => `<li>${d}</li>`).join("")}
          </ul>
        </div>

        <div style="padding:10px 14px;border-radius:8px;background:var(--bg-input);border:1px solid var(--border-color);font-size:12.5px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;">
          <span>🏭 <b>Industry Benchmark (${targetSector}):</b></span>
          <span>Median P/E: <b style="color:#38bdf8;">${medianPE}</b> (Stock P/E: <b>${formatNumLocal(ratios.pe)}</b>)</span>
          <span>Median ROE: <b style="color:#10b981;">${medianROE}</b> (Stock ROE: <b>${formatNumLocal(ratios.roe, "%")}</b>)</span>
        </div>

        ${buildVisualChart(safeData.profitLoss, "📊 Annual Sales vs Net Profit Trend (₹ Cr)")}

        <div class="modal-grid">
          <div class="stat-card"><div class="stat-label">Market Cap</div><div class="stat-val">₹${formatNumLocal(ratios.marketCap)} Cr</div></div>
          <div class="stat-card"><div class="stat-label">Stock P/E</div><div class="stat-val">${formatNumLocal(ratios.pe)}</div></div>
          <div class="stat-card"><div class="stat-label">PEG Ratio</div><div class="stat-val">${formatNumLocal(ratios.peg)}</div></div>
          <div class="stat-card"><div class="stat-label">EV / EBITDA</div><div class="stat-val">${formatNumLocal(ratios.evEbitda)}</div></div>
          <div class="stat-card"><div class="stat-label">Price / Book</div><div class="stat-val">${formatNumLocal(ratios.pb)}</div></div>
          <div class="stat-card"><div class="stat-label">ROE (%)</div><div class="stat-val">${formatNumLocal(ratios.roe, "%")}</div></div>
          <div class="stat-card"><div class="stat-label">ROCE (%)</div><div class="stat-val">${formatNumLocal(ratios.roce, "%")}</div></div>
          <div class="stat-card"><div class="stat-label">Debt / Equity</div><div class="stat-val">${formatNumLocal(ratios.debtToEquity)}</div></div>
          <div class="stat-card"><div class="stat-label">3Y Sales CAGR</div><div class="stat-val">${safeData.growth?.salesCagr ?? "-"}%</div></div>
          <div class="stat-card"><div class="stat-label">3Y Profit CAGR</div><div class="stat-val">${safeData.growth?.profitCagr ?? "-"}%</div></div>
          <div class="stat-card"><div class="stat-label">Graham Fair Value</div><div class="stat-val">₹${formatNumLocal(safeData.grahamFairValue)}</div></div>
          <div class="stat-card"><div class="stat-label">52W High / Low</div><div class="stat-val">₹${formatNumLocal(ratios.fiftyTwoWeekHigh)} / ₹${formatNumLocal(ratios.fiftyTwoWeekLow)}</div></div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;">
          <div style="background:rgba(16,185,129,0.08);border:1px solid rgba(16,185,129,0.35);border-radius:10px;padding:12px;">
            <div style="color:#10b981;font-weight:700;margin-bottom:6px;">💪 Strengths</div>
            ${(safeData.pros?.length ? safeData.pros : [{title:"Strong Fundamentals", detail:"Key financial ratios appear balanced."}]).map(p => `<div style="font-size:12px;margin-bottom:5px;"><b>• ${p.title}:</b> ${p.detail}</div>`).join("")}
          </div>
          <div style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.35);border-radius:10px;padding:12px;">
            <div style="color:#ef4444;font-weight:700;margin-bottom:6px;">⚠️ Weaknesses</div>
            ${(safeData.cons?.length ? safeData.cons : [{title:"No Major Red Flags", detail:"No severe deterioration visible in current data."}]).map(c => `<div style="font-size:12px;margin-bottom:5px;"><b>• ${c.title}:</b> ${c.detail}</div>`).join("")}
          </div>
          <div style="background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.35);border-radius:10px;padding:12px;">
            <div style="color:#38bdf8;font-weight:700;margin-bottom:6px;">🚀 Opportunities</div>
            <div style="font-size:12px;">• ${validFutureTitle || `Capacity expansion (Capex), new orders, and margin improvements may act as growth triggers for ${cleanComp}.`}</div>
          </div>
          <div style="background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.35);border-radius:10px;padding:12px;">
            <div style="color:#f59e0b;font-weight:700;margin-bottom:6px;">🛡️ Threats &amp; Governance</div>
            <div style="font-size:12px;">• Promoter Pledge: <b>${pledgePct}%</b> • Monitor input cost fluctuations and sector competition.</div>
          </div>
        </div>
      </div>

      <!-- TAB 2: QUARTERLY & ANNUAL FINANCIALS + EARNINGS CALL SUMMARY -->
      <div id="${symbol}_tab_fin" style="display:none;flex-direction:column;gap:14px;">
        ${buildVisualChart(safeData.quarterlyResults, "📊 Quarterly Sales vs Net Profit Chart (₹ Cr)")}
        <div class="fin-block"><h3>📅 Quarterly Results (with QoQ % Change)</h3>${buildFinancialTable(safeData.quarterlyResults, "Quarterly Results", "PL")}</div>
        ${buildEarningsCallSummaryHTML(symbol, fbOverride, outlook)}
        <div class="fin-block"><h3>📈 Annual Profit &amp; Loss</h3>${buildFinancialTable(safeData.profitLoss, "Annual Profit & Loss", "PL")}</div>
        <details style="background:var(--bg-card);border:1px solid var(--border-color);border-radius:10px;padding:10px;">
          <summary style="cursor:pointer;font-weight:700;color:var(--accent);font-size:14px;">🏦 + View Full Balance Sheet</summary>
          <div style="margin-top:8px;">${buildFinancialTable(safeData.balanceSheet, "Balance Sheet", "BS")}</div>
        </details>
        <details style="background:var(--bg-card);border:1px solid var(--border-color);border-radius:10px;padding:10px;">
          <summary style="cursor:pointer;font-weight:700;color:var(--accent);font-size:14px;">💵 + View Cash Flow Statement</summary>
          <div style="margin-top:8px;">${buildFinancialTable(safeData.cashFlow, "Cash Flow", "CF")}</div>
        </details>
      </div>

      <!-- TAB 3: NSE/BSE DAILY UPDATES, XBRL, PDF & NEWS -->
      <div id="${symbol}_tab_news" style="display:none;flex-direction:column;gap:12px;">
        <div class="fin-block" style="background:rgba(14,165,233,0.08);border:1px solid rgba(56,189,248,0.35);border-radius:10px;padding:12px;">
          <h3 style="margin-top:0;">🏛️ NSE / BSE Daily Updates, XBRL &amp; PDF Download Hub (${symbol})</h3>
          <p style="font-size:12px;color:var(--text-muted);margin:4px 0 10px 0;">
            यहाँ से कंपनी के लेटेस्ट तिमाही रिजल्ट, कॉर्पोरेट अनाउंसमेंट, PDF और XBRL फ़ाइलें सीधे डाउनलोड करें:
          </p>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <a href="https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=${encodeURIComponent(symbol)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm" style="text-decoration:none;">📥 NSE Daily Updates &amp; PDFs ↗</a>
            <a href="https://www.nseindia.com/companies-listing/corporate-filings-financial-results?symbol=${encodeURIComponent(symbol)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="text-decoration:none;">📊 NSE Results &amp; XBRL ↗</a>
            <a href="https://www.nseindia.com/companies-listing/corporate-filings-shareholding-pattern?symbol=${encodeURIComponent(symbol)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="text-decoration:none;">👥 NSE Shareholding XBRL ↗</a>
            <a href="https://www.bseindia.com/corporates/ann.html" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="text-decoration:none;">🏛️ BSE Daily Announcements ↗</a>
            ${fbOverride?.latestPdfUrl ? `<a href="${fbOverride.latestPdfUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-success btn-sm" style="text-decoration:none;">📄 Download Saved PDF ↗</a>` : ""}
            ${fbOverride?.latestXbrlUrl ? `<a href="${fbOverride.latestXbrlUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-success btn-sm" style="text-decoration:none;">🧾 Download Saved XBRL ↗</a>` : ""}
          </div>
        </div>

        ${buildImportantNewsHTML(symbol, fbOverride)}

        <div id="${symbol}_inapp_reader" style="display:none;background:rgba(14,165,233,0.12);border:1px solid #38bdf8;border-radius:10px;padding:14px;">
          <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
            <span id="${symbol}_reader_meta" style="font-size:11.5px;color:#38bdf8;font-weight:700;"></span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="document.getElementById('${symbol}_inapp_reader').style.display='none'">✕ Close</button>
          </div>
          <div id="${symbol}_reader_title" style="font-size:14.5px;font-weight:700;margin-bottom:6px;"></div>
          <div id="${symbol}_reader_body" style="font-size:13px;line-height:1.6;"></div>
          <a id="${symbol}_reader_ext" href="#" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm" style="display:inline-block;margin-top:10px;text-decoration:none;">🌐 Read Full Article on Source Website ↗</a>
        </div>

        <div class="fin-block">
          <h3>📥 Concall Transcripts, Investor PPT &amp; Results (Direct PDF)</h3>
          ${filings.length ? `
            <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
              ${filings.map(f => `
                <a href="${f.pdfUrl}" download target="_blank" rel="noopener" style="display:flex;justify-content:space-between;align-items:center;gap:10px;background:rgba(16,185,129,0.08);padding:10px 12px;border-radius:8px;text-decoration:none;border-left:3px solid #10b981;">
                  <div>
                    <div style="color:var(--text-main);font-size:13px;font-weight:700;">📄 [${f.type || "PDF"}] ${f.title}</div>
                    <div style="color:var(--text-muted);font-size:11px;margin-top:2px;">${f.detail || ""} • 📅 ${f.date}</div>
                  </div>
                  <span class="btn btn-primary btn-sm">⬇️ Download PDF</span>
                </a>`).join("")}
            </div>` : `<a href="${exchangeDirectUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm" style="margin-top:8px;">📥 ${safeData.exchange || "NSE/BSE"} Direct Announcements &amp; Concall PDFs ↗</a>`}
        </div>

        <div class="fin-block"><h3>🚀 ${cleanComp} Expansion, Capex &amp; Orders</h3><div id="${symbol}_future_box">${renderInAppNewsCards(cleanFuture, "fut")}</div></div>
        <div class="fin-block"><h3>🏦 Brokerage &amp; Fund House Commentary</h3><div id="${symbol}_fund_box">${renderInAppNewsCards(cleanFund, "fnd")}</div></div>
        <div class="fin-block"><h3>📰 Latest ${cleanComp} Market News</h3><div id="${symbol}_news_box">${renderInAppNewsCards(cleanNews, "morn")}</div></div>
      </div>

      <!-- TAB 4: INVESTORS & PEERS -->
      <div id="${symbol}_tab_peers" style="display:none;flex-direction:column;gap:12px;">
        <div class="fin-block">
          <h3>👥 Shareholding Pattern &amp; Promoter Pledge</h3>
          <div class="modal-grid">
            <div class="stat-card"><div class="stat-label">Promoters</div><div class="stat-val" style="color:#f59e0b;">${sh.promoter || "-"}%</div></div>
            <div class="stat-card"><div class="stat-label">Promoter Pledge %</div><div class="stat-val" style="color:${pledgePct === 0 ? '#10b981' : '#ef4444'};">${pledgePct}%</div></div>
            <div class="stat-card"><div class="stat-label">FII / DII / Mutual Funds</div><div class="stat-val" style="color:#38bdf8;">${sh.institutions || "-"}%</div></div>
            <div class="stat-card"><div class="stat-label">Public / Retail</div><div class="stat-val" style="color:#10b981;">${sh.public || "-"}%</div></div>
          </div>
          ${(pVal + iVal + rVal) > 0 ? `<div style="display:flex;height:12px;border-radius:6px;overflow:hidden;margin-top:10px;"><div style="width:${pVal}%;background:#f59e0b;"></div><div style="width:${iVal}%;background:#38bdf8;"></div><div style="width:${rVal}%;background:#10b981;"></div></div>` : ""}
          ${topInvestors.length ? `<div class="fin-table-wrap" style="margin-top:12px;"><table class="fin-table"><thead><tr><th>Top Institutional Investor / Fund House</th><th>Holding (%)</th></tr></thead><tbody>${topInvestors.map(inv => `<tr><td><strong>${inv.name}</strong></td><td>${inv.pct}%</td></tr>`).join("")}</tbody></table></div>` : ""}
        </div>

        <div class="fin-block">
          <h3>🏢 Sector Peer Comparison (${targetSector})</h3>
          <div class="fin-table-wrap">
            <table class="fin-table">
              <thead><tr><th>Company</th><th>CMP</th><th>M.Cap (Cr)</th><th>QVM</th><th>P/E</th><th>ROE %</th><th>Pledge %</th></tr></thead>
              <tbody>
                ${peerRows.map(p => `<tr style="background:${p.symbol === symbol ? 'rgba(56,189,248,0.14)' : 'transparent'};cursor:pointer;" onclick="window.renderProResearch('${p.symbol}','${containerId}',window.allStocks || [])"><td><strong>${p.symbol}</strong></td><td>₹${p.cmp}</td><td>${p.mcap ? Number(p.mcap).toLocaleString('en-IN') : '-'}</td><td>${p.dvm}/100</td><td>${p.pe}</td><td>${p.roe}</td><td>${p.pledge}%</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- TAB 5: CUSTOM RESEARCH NOTE -->
      <div id="${symbol}_tab_custom" style="display:none;flex-direction:column;gap:12px;">
        <div class="fin-block">
          <h3>✍️ My Personal Research Note (${symbol})</h3>
          <textarea id="${symbol}_custom_note_input" rows="5" placeholder="Write your concall takeaways, management guidance, or target zone here...">${savedCustomNote}</textarea>
          <div style="display:flex;gap:8px;margin-top:8px;">
            <button type="button" class="btn btn-primary btn-sm" onclick="window.saveCustomResearchNote('${symbol}')">💾 Save Note</button>
            <span id="${symbol}_note_status" style="font-size:12px;color:#10b981;align-self:center;"></span>
          </div>
        </div>
      </div>

    </div>
  `;

  if (!cleanFuture.length) fetchLiveNewsFallback(cleanComp, symbol, "expansion OR capex OR order").then(items => { const el = document.getElementById(`${symbol}_future_box`); if (el && items.length) el.innerHTML = renderInAppNewsCards(items, "fut"); });
  if (!cleanFund.length) fetchLiveNewsFallback(cleanComp, symbol, "target price OR brokerage OR mutual fund").then(items => { const el = document.getElementById(`${symbol}_fund_box`); if (el && items.length) el.innerHTML = renderInAppNewsCards(items, "fnd"); });
  if (!cleanNews.length) fetchLiveNewsFallback(cleanComp, symbol, "share news OR results").then(items => { const el = document.getElementById(`${symbol}_news_box`); if (el && items.length) el.innerHTML = renderInAppNewsCards(items, "morn"); });
};

window.openInAppNewsReader = function (nid, symbol) {
  const item = (window.__inAppNewsStore || {})[nid];
  const box = document.getElementById(`${symbol}_inapp_reader`);
  if (!item || !box) return;
  document.getElementById(`${symbol}_reader_meta`).textContent = `📰 Source: ${item.source} • 📅 ${item.date}`;
  document.getElementById(`${symbol}_reader_title`).textContent = item.title;
  document.getElementById(`${symbol}_reader_body`).textContent = item.summary || item.title;
  const extBtn = document.getElementById(`${symbol}_reader_ext`);
  if (extBtn) {
    const rawUrl = (item.link && item.link !== "#") ? item.link : (item.url && item.url !== "#" ? item.url : "");
    extBtn.href = rawUrl || `https://www.google.com/search?q=${encodeURIComponent((item.title || "") + " " + symbol)}`;
  }
  box.style.display = "block";
};

window.saveCustomResearchNote = function (symbol) {
  const inp = document.getElementById(`${symbol}_custom_note_input`);
  const st = document.getElementById(`${symbol}_note_status`);
  if (!inp) return;
  localStorage.setItem(`bharatstock_custom_${symbol}`, inp.value);
  if (st) { st.textContent = "✅ Note saved!"; setTimeout(() => { st.textContent = ""; }, 3000); }
};

window.switchProTab = function (symbol, tabKey, btnEl) {
  document.querySelectorAll(`[id^="${symbol}_tab_"]`).forEach(p => (p.style.display = "none"));
  const activePane = document.getElementById(`${symbol}_${tabKey}`);
  if (activePane) activePane.style.display = "flex";
  const bar = document.getElementById(`proTabsBar_${symbol}`);
  if (bar) bar.querySelectorAll("button").forEach(b => (b.className = "btn btn-secondary btn-sm"));
  if (btnEl) btnEl.className = "btn btn-primary btn-sm";
};

window.speakStockSummary = function () {
  const d = window.__currentResearchData;
  if (!d || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(`${d.name} is trading at ${d.technicalAnalysis?.cmp || ""} rupees. Sales outlook is ${d.salesOutlook?.direction || "stable"}.`);
  utter.lang = "en-IN";
  window.speechSynthesis.speak(utter);
};
