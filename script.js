let allStocks = [];
let activeChart = null;
let currentModalStock = null;
let currentHistoryRaw = [];
let currentChartMode = "NSE";
let currentTF = "1D";
let lastFilteredRows = [];

const SK_SCRIPT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyCjSpYU40CN3r8JJfzM24XmHbyLtthszpA",
  authDomain: "sharekundli-db.firebaseapp.com",
  projectId: "sharekundli-db",
  storageBucket: "sharekundli-db.firebasestorage.app",
  messagingSenderId: "930942289267",
  appId: "1:930942289267:web:918a7801b8e8800f99f106"
};

async function fetchAllStockOverrides() {
  try {
    const { initializeApp, getApps } = await import("https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js");
    const { getFirestore, collection, getDocs } = await import("https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js");
    const app = getApps().find((a) => a.name === "sharekundli-db") || initializeApp(SK_SCRIPT_FIREBASE_CONFIG, "sharekundli-db");
    const db = getFirestore(app);
    const snap = await getDocs(collection(db, "stock_overrides"));
    const map = {};
    snap.forEach((d) => {
      map[d.id.toUpperCase()] = d.data();
    });
    return map;
  } catch (e) {
    console.warn("Firebase overrides fetch skipped:", e);
    return {};
  }
}

const state = {
  search: "",
  sector: "ALL",
  pattern: "ALL",
  logic: "AND",
  rules: [],
  activePreset: null,
  showAll: false,
  scanned: false,
  sortKey: "marketCap",
  sortDir: "desc",
};

const SPECIAL_PICKS_SYMBOLS = ["3MINDIA", "RELIANCE", "TCS", "INFY", "HDFCBANK", "ITC", "LT", "HAL", "BEL", "BAJFINANCE"];

const PRESETS = {
  zero_pledge_quality: [
    { field: "promoterPledge", op: "==", targetType: "value", target: 0 },
    { field: "roe", op: ">", targetType: "value", target: 15 },
    { field: "debtToEquity", op: "<", targetType: "value", target: 1 },
  ],
  dvm_champions: [
    { field: "dvmScore", op: ">=", targetType: "value", target: 65 },
  ],
  bullish_ema: [
    { field: "cmp", op: ">", targetType: "field", target: "ema20" },
    { field: "ema20", op: ">", targetType: "field", target: "ema50" },
    { field: "ema50", op: ">", targetType: "field", target: "ema200" },
  ],
  weekly_breakout: [
    { field: "rsi", op: ">=", targetType: "value", target: 55 },
    { field: "weeklyRsi", op: ">=", targetType: "value", target: 55 },
    { field: "cmp", op: ">", targetType: "field", target: "ema50" },
  ],
  rsi_oversold: [{ field: "rsi", op: "<", targetType: "value", target: 35 }],
  volume_breakout: [
    { field: "volRatio", op: ">", targetType: "value", target: 1.5 },
  ],
  value_graham: [
    { field: "pe", op: ">", targetType: "value", target: 0 },
    { field: "pe", op: "<", targetType: "value", target: 22 },
    { field: "debtToEquity", op: "<", targetType: "value", target: 0.6 },
  ],
  mauka_stocks: [
    { field: "promoterPledge", op: "==", targetType: "value", target: 0 },
    { field: "roe", op: ">=", targetType: "value", target: 15 },
    { field: "debtToEquity", op: "<=", targetType: "value", target: 0.8 },
    { field: "rsi", op: "<=", targetType: "value", target: 45 },
  ],
  turnaround_story: [
    { field: "cmp", op: ">", targetType: "field", target: "ema50" },
    { field: "rsi", op: ">=", targetType: "value", target: 50 },
    { field: "volRatio", op: ">=", targetType: "value", target: 1.2 },
  ],
  best_results_20: [
    { field: "roe", op: ">=", targetType: "value", target: 18 },
    { field: "dvmScore", op: ">=", targetType: "value", target: 65 },
  ],
  breakout_stocks: [
    { field: "cmp", op: ">", targetType: "field", target: "ema20" },
    { field: "ema20", op: ">", targetType: "field", target: "ema50" },
    { field: "volRatio", op: ">=", targetType: "value", target: 1.3 },
  ],
};

function computeStockQVM(s) {
  if (typeof s.dvmScore === "number" && s.dvmScore > 0) {
    return {
      total: s.dvmScore,
      d: s.durabilityScore || 50,
      v: s.valuationScore || 50,
      m: s.momentumScore || 50,
    };
  }
  let d = 50;
  if ((s.roe || 0) >= 18) d += 20;
  else if ((s.roe || 0) >= 12) d += 10;
  else if ((s.roe || 0) < 6 && (s.roe || 0) !== 0) d -= 12;

  if ((s.debtToEquity ?? 0) <= 0.3) d += 15;
  else if ((s.debtToEquity ?? 0) > 1.5) d -= 15;

  if ((s.promoterPledge ?? 0) === 0) d += 10;
  else if ((s.promoterPledge ?? 0) > 10) d -= 15;
  d = Math.max(10, Math.min(98, d));

  let v = 50;
  const pe = Number(s.pe || 0);
  if (pe > 0 && pe <= 18) v += 25;
  else if (pe > 18 && pe <= 30) v += 10;
  else if (pe > 55) v -= 20;
  v = Math.max(10, Math.min(98, v));

  let m = 50;
  if ((s.cmp || 0) > (s.ema20 || 0) && (s.ema20 || 0) > 0) m += 15;
  if ((s.cmp || 0) > (s.ema50 || 0) && (s.ema50 || 0) > 0) m += 10;
  if ((s.cmp || 0) > (s.ema200 || 0) && (s.ema200 || 0) > 0) m += 10;
  if ((s.rsi || 50) >= 55 && (s.rsi || 50) <= 72) m += 10;
  else if ((s.rsi || 50) < 35) m -= 10;
  m = Math.max(10, Math.min(98, m));

  const total = Math.round((d + v + m) / 3);
  return { total, d, v, m };
}

function getWatchlist() {
  try {
    return JSON.parse(localStorage.getItem("bharatstock_watchlist") || "[]");
  } catch {
    return [];
  }
}
function saveWatchlist(list) {
  localStorage.setItem("bharatstock_watchlist", JSON.stringify(list));
  const el = document.getElementById("wl-count");
  if (el) el.textContent = list.length;
}
window.toggleWatchlist = function (symbol, ev) {
  if (ev) ev.stopPropagation();
  const list = getWatchlist();
  const idx = list.findIndex((x) => x.symbol === symbol);
  if (idx >= 0) list.splice(idx, 1);
  else list.push({ symbol, buyPrice: 0, qty: 1 });
  saveWatchlist(list);
  if (state.scanned || state.showAll) applyFilters();
  renderWatchlistView();
};

function getCompareList() {
  try {
    return JSON.parse(localStorage.getItem("bharatstock_compare") || "[]");
  } catch {
    return [];
  }
}
function saveCompareList(list) {
  localStorage.setItem("bharatstock_compare", JSON.stringify(list));
  const el = document.getElementById("cmp-count");
  if (el) el.textContent = list.length;
}
window.toggleCompare = function (symbol, ev) {
  if (ev) ev.stopPropagation();
  const list = getCompareList();
  const idx = list.indexOf(symbol);
  if (idx >= 0) list.splice(idx, 1);
  else {
    if (list.length >= 4) list.shift();
    list.push(symbol);
  }
  saveCompareList(list);
  if (state.scanned || state.showAll) applyFilters();
  renderCompareView();
};
window.clearCompareList = function () {
  saveCompareList([]);
  renderCompareView();
  if (state.scanned || state.showAll) applyFilters();
};

function getChartThemeColors() {
  const theme = document.documentElement.getAttribute("data-theme") || "dark";
  if (theme === "light") {
    return { bg: "#f8fafc", text: "#334155", grid: "#e2e8f0", border: "#cbd5e1", up: "#10b981", down: "#ef4444", tvTheme: "light" };
  }
  if (theme === "bw") {
    return { bg: "#0a0a0a", text: "#e5e5e5", grid: "#262626", border: "#525252", up: "#ffffff", down: "#737373", tvTheme: "dark" };
  }
  if (theme === "colorful") {
    return { bg: "#1e1138", text: "#e9d5ff", grid: "#3b216b", border: "#7c3aed", up: "#10b981", down: "#f43f5e", tvTheme: "dark" };
  }
  return { bg: "#0f172a", text: "#cbd5e1", grid: "#1e293b", border: "#334155", up: "#10b981", down: "#ef4444", tvTheme: "dark" };
}

async function loadStocksData() {
  const badge = document.getElementById("status-badge");
  try {
    const [res, overridesMap] = await Promise.all([
      fetch(`stocks_data.json?t=${Date.now()}`, { cache: "no-store" }),
      fetchAllStockOverrides(),
    ]);
    if (!res.ok) throw new Error("stocks_data.json not found");
    const raw = await res.json();

    allStocks = raw.map((s) => {
      const ov = overridesMap[(s.symbol || "").toUpperCase()] || null;
      const merged = { ...s };

      if (ov) {
        if (ov.companyName) merged.name = ov.companyName;
        if (ov.promoterHolding !== null && ov.promoterHolding !== undefined) merged.promoterHolding = Number(ov.promoterHolding);
        if (ov.promoterPledge !== null && ov.promoterPledge !== undefined) merged.promoterPledge = Number(ov.promoterPledge);
        if (ov.fiiHolding !== null && ov.fiiHolding !== undefined) merged.fiiHolding = Number(ov.fiiHolding);
        if (ov.diiHolding !== null && ov.diiHolding !== undefined) merged.diiHolding = Number(ov.diiHolding);
        if (ov.ttmEps !== null && ov.ttmEps !== undefined && Number(ov.ttmEps) > 0) {
          merged.ttmEps = Number(ov.ttmEps);
          if (merged.cmp > 0) merged.pe = +(merged.cmp / merged.ttmEps).toFixed(2);
        }
        if (ov.totalSharesCr !== null && ov.totalSharesCr !== undefined && Number(ov.totalSharesCr) > 0) {
          merged.totalSharesCr = Number(ov.totalSharesCr);
          if (merged.cmp > 0) merged.marketCap = +(merged.cmp * merged.totalSharesCr).toFixed(2);
        }
        if (ov.period) merged.period = ov.period;
        if (ov.revenueCr !== null && ov.revenueCr !== undefined) merged.revenueCr = Number(ov.revenueCr);
        if (ov.netProfitCr !== null && ov.netProfitCr !== undefined) merged.netProfitCr = Number(ov.netProfitCr);
        if (ov.orderBook) merged.orderBook = ov.orderBook;
        if (ov.keyCustomers) merged.keyCustomers = ov.keyCustomers;
        if (ov.adminNotes) merged.adminNotes = ov.adminNotes;
        if (ov.latestPdfUrl) merged.latestPdfUrl = ov.latestPdfUrl;
        if (ov.latestXbrlUrl) merged.latestXbrlUrl = ov.latestXbrlUrl;
      }

      const dvm = computeStockQVM(merged);
      return {
        ...merged,
        exchange: merged.exchange || "NSE",
        listedOn: merged.listedOn || merged.exchange || "NSE",
        promoterPledge: merged.promoterPledge ?? 0,
        weeklyRsi: merged.weeklyRsi || merged.rsi || 50,
        dvmScore: dvm.total,
        durabilityScore: dvm.d,
        valuationScore: dvm.v,
        momentumScore: dvm.m,
        pattern: merged.pattern || "None",
        patternSignal: merged.patternSignal || "Neutral",
        volRatio: merged.avgVolume > 0 ? +(merged.volume / merged.avgVolume).toFixed(2) : 0,
      };
    });
    window.allStocks = allStocks;

    const updated = allStocks.length > 0 ? allStocks[0].lastUpdated || "" : "";
    const bseCount = allStocks.filter((s) => s.exchange === "BSE").length;
    badge.textContent = `● ${allStocks.length} ${bseCount > 0 ? "NSE & BSE" : "NSE"} Stocks • IST: ${updated}`;

    saveWatchlist(getWatchlist());
    saveCompareList(getCompareList());
    populateSectors();
    renderSavedScansBar();
    renderHeatmapView();
    renderSuperstarsView();

    if (state.scanned || state.showAll) {
      applyFilters();
    } else {
      state.scanned = true;
      state.sortKey = "marketCap";
      state.sortDir = "desc";
      const top20 = [...allStocks].sort((a, b) => (b.marketCap || 0) - (a.marketCap || 0)).slice(0, 20);
      lastFilteredRows = top20;
      renderTable(top20);
    }
  } catch (err) {
    badge.textContent = "● Data Load Error";
  }
}

function populateSectors() {
  const sel = document.getElementById("sector-filter");
  const current = sel.value;
  const sectors = Array.from(new Set(allStocks.map((s) => s.sector).filter(Boolean))).sort();
  sel.innerHTML = `<option value="ALL">All Sectors</option>` + sectors.map((sec) => `<option value="${sec}">${sec}</option>`).join("");
  if (sectors.includes(current)) sel.value = current;
}

function checkRule(s, r) {
  const left = Number(s[r.field]);
  const right = r.targetType === "field" ? Number(s[r.target]) : Number(r.target);
  if (Number.isNaN(left) || Number.isNaN(right)) return false;
  if (r.op === ">") return left > right;
  if (r.op === ">=") return left >= right;
  if (r.op === "<") return left < right;
  if (r.op === "<=") return left <= right;
  if (r.op === "==") return left === right;
  return true;
}

function formatNum(val, suffix = "") {
  if (val === null || val === undefined || val === 0) return "-";
  return `${Number(val).toLocaleString("en-IN", { maximumFractionDigits: 2 })}${suffix}`;
}

function syncInputsToState() {
  state.search = document.getElementById("search-input").value;
  state.sector = document.getElementById("sector-filter").value;
  state.pattern = document.getElementById("pattern-filter").value;
  state.logic = document.getElementById("rule-logic")?.value || "AND";
}

function runScan() {
  syncInputsToState();
  state.scanned = true;
  state.showAll = false;
  document.getElementById("btn-show-all").textContent = "📋 Show All Stocks";
  applyFilters();
}

function applyFilters() {
  const q = state.search.trim().toLowerCase();
  const exFilter = document.getElementById("exchange-quick-filter")?.value || "ALL";
  const logicMode = document.getElementById("rule-logic")?.value || state.logic || "AND";

  const filtered = allStocks.filter((s) => {
    if (exFilter !== "ALL" && s.exchange !== exFilter) return false;
    if (q) {
      const sym = (s.symbol || "").toLowerCase();
      const name = (s.name || "").toLowerCase();
      const bse = String(s.bseCode || "").toLowerCase();
      if (!sym.includes(q) && !name.includes(q) && !bse.includes(q)) return false;
    }
    if (state.sector !== "ALL" && s.sector !== state.sector) return false;

    if (state.pattern !== "ALL") {
      if (state.pattern === "ANY_BULLISH" && s.patternSignal !== "Bullish") return false;
      else if (state.pattern === "ANY_BEARISH" && s.patternSignal !== "Bearish") return false;
      else if (state.pattern !== "ANY_BULLISH" && state.pattern !== "ANY_BEARISH" && s.pattern !== state.pattern) return false;
    }

    if (!state.rules.length) return true;
    return logicMode === "OR"
      ? state.rules.some((r) => checkRule(s, r))
      : state.rules.every((r) => checkRule(s, r));
  });

  filtered.sort((a, b) => {
    const va = a[state.sortKey] ?? 0;
    const vb = b[state.sortKey] ?? 0;
    if (typeof va === "string") {
      return state.sortDir === "asc" ? va.localeCompare(vb) : vb.localeCompare(va);
    }
    return state.sortDir === "asc" ? va - vb : vb - va;
  });

  lastFilteredRows = filtered;
  renderTable(filtered);
}

function getPatternBadgeHTML(pattern, signal) {
  if (!pattern || pattern === "None") return `<span class="pat-pill pat-neutral">—</span>`;
  const cls = signal === "Bullish" ? "pat-bullish" : signal === "Bearish" ? "pat-bearish" : "pat-neutral";
  const icon = signal === "Bullish" ? "▲" : signal === "Bearish" ? "▼" : "•";
  return `<span class="pat-pill ${cls}">${icon} ${pattern}</span>`;
}

function renderTable(rows) {
  const body = document.getElementById("rows");
  const countEl = document.getElementById("match-count");
  const summaryEl = document.getElementById("active-filter-summary");

  if (!state.scanned && !state.showAll) {
    countEl.textContent = `0 stocks shown (${allStocks.length} NSE + BSE ready)`;
    summaryEl.textContent = "";
    body.innerHTML = `
      <tr>
        <td colspan="13" style="text-align:center; padding:42px; color:var(--text-muted);">
          Use the search bar, select a <b>Smart Scan</b> preset, or add custom rules and click <b>🔍 Search</b>.
        </td>
      </tr>`;
    return;
  }

  const tags = [];
  if (state.search.trim()) tags.push(`Search: "${state.search.trim()}"`);
  if (state.sector !== "ALL") tags.push(`Sector: ${state.sector}`);
  if (state.pattern !== "ALL") tags.push(`Pattern: ${state.pattern}`);
  if (state.rules.length) tags.push(`${state.rules.length} Rule(s) [${state.logic}]`);
  summaryEl.textContent = tags.length ? `Active: ${tags.join(" | ")}` : "Showing All Unique Stocks";

  countEl.textContent = `✔ ${rows.length} Stocks Found`;

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="13" style="text-align:center; padding:34px; color:var(--text-muted);">No stocks matched your criteria. Click <b>Reset</b> and try again.</td></tr>`;
    return;
  }

  const wlSet = new Set(getWatchlist().map((x) => x.symbol));
  const cmpSet = new Set(getCompareList());
  const list = state.showAll ? rows : rows.slice(0, 300);

  body.innerHTML = list
    .map((s) => {
      const chg = Number(s.changePct || 0);
      const cls = chg >= 0 ? "pos" : "neg";
      const sign = chg >= 0 ? "+" : "";
      const exTag = s.exchange === "BSE"
        ? `<span style="font-size:9.5px;background:rgba(245,158,11,0.2);color:#f59e0b;padding:1px 5px;border-radius:4px;margin-left:4px;">BSE</span>`
        : (s.listedOn === "NSE + BSE" ? `<span style="font-size:9.5px;background:rgba(56,189,248,0.18);color:#38bdf8;padding:1px 5px;border-radius:4px;margin-left:4px;">NSE+BSE</span>` : "");
      const dvmColor = s.dvmScore >= 65 ? "#10b981" : s.dvmScore >= 45 ? "#f59e0b" : "#ef4444";
      const pledgeVal = s.promoterPledge ?? 0;
      const pledgeHtml = pledgeVal === 0
        ? `<span style="color:#10b981;font-weight:700;">0% 🛡️</span>`
        : `<span style="color:#ef4444;font-weight:700;">${pledgeVal}% ⚠️</span>`;

      return `
      <tr data-symbol="${s.symbol}" style="cursor:pointer;">
        <td>
          <button type="button" title="Watchlist" onclick="window.toggleWatchlist('${s.symbol}',event)" style="background:none;border:none;cursor:pointer;font-size:15px;color:${wlSet.has(s.symbol) ? '#f59e0b' : 'var(--text-muted)'};">${wlSet.has(s.symbol) ? '★' : '☆'}</button>
          <button type="button" title="Compare" onclick="window.toggleCompare('${s.symbol}',event)" style="background:none;border:none;cursor:pointer;font-size:13px;color:${cmpSet.has(s.symbol) ? '#38bdf8' : 'var(--text-muted)'};">⚖️</button>
        </td>
        <td>
          <strong>${s.symbol}</strong>${exTag}
          <div style="font-size:11px; color:var(--text-muted); max-width:200px; overflow:hidden; text-overflow:ellipsis;">${s.name || ""}</div>
        </td>
        <td><strong>₹${Number(s.cmp || 0).toLocaleString("en-IN")}</strong></td>
        <td><span class="chg-pill ${cls}">${sign}${chg}%</span></td>
        <td><span class="dvm-pill" style="background:rgba(56,189,248,0.12);color:${dvmColor};">${s.dvmScore}/100</span></td>
        <td>${getPatternBadgeHTML(s.pattern, s.patternSignal)}</td>
        <td>${formatNum(s.ema20)} / ${formatNum(s.ema50)}</td>
        <td>${formatNum(s.rsi)} / ${formatNum(s.weeklyRsi)}</td>
        <td>${formatNum(s.marketCap)}</td>
        <td>${formatNum(s.pe)}</td>
        <td>${formatNum(s.roe, "%")}</td>
        <td>${pledgeHtml}</td>
        <td><button type="button" class="btn-mini-chart">📊 360°</button></td>
      </tr>`;
    })
    .join("");
}

function renderRules() {
  const box = document.getElementById("active-rules");
  box.innerHTML = state.rules
    .map(
      (r, i) => `
    <span class="rule-tag">
      ${r.field.toUpperCase()} ${r.op} ${String(r.target).toUpperCase()}
      <button type="button" data-del-rule="${i}">✕</button>
    </span>`
    )
    .join("");
}

window.toggleRuleTargetInput = function () {
  const t = document.getElementById("rule-target-type").value;
  document.getElementById("rule-val").style.display = t === "value" ? "inline-block" : "none";
  document.getElementById("rule-target-field").style.display = t === "field" ? "inline-block" : "none";
};

function renderSavedScansBar() {
  const bar = document.getElementById("saved-scans-bar");
  if (!bar) return;
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem("bharatstock_saved_scans") || "[]"); } catch { saved = []; }
  if (!saved.length) {
    bar.innerHTML = "";
    return;
  }
  bar.innerHTML = `<span style="font-size:11.5px;color:var(--text-muted);font-weight:700;">📌 My Saved Scans:</span>` +
    saved.map((sc, idx) => `
      <span class="chip" onclick="window.applySavedScan(${idx})">${sc.name} <b onclick="event.stopPropagation();window.deleteSavedScan(${idx})" style="color:#ef4444;margin-left:4px;">✕</b></span>
    `).join("");
}

window.applySavedScan = function (idx) {
  const saved = JSON.parse(localStorage.getItem("bharatstock_saved_scans") || "[]");
  const sc = saved[idx];
  if (!sc) return;
  state.rules = sc.rules || [];
  state.logic = sc.logic || "AND";
  document.getElementById("rule-logic").value = state.logic;
  renderRules();
  runScan();
};

window.deleteSavedScan = function (idx) {
  const saved = JSON.parse(localStorage.getItem("bharatstock_saved_scans") || "[]");
  saved.splice(idx, 1);
  localStorage.setItem("bharatstock_saved_scans", JSON.stringify(saved));
  renderSavedScansBar();
};

window.exportFilteredCSV = function () {
  const data = lastFilteredRows.length ? lastFilteredRows : allStocks.slice(0, 500);
  if (!data.length) return;
  const headers = ["Symbol", "Name", "Exchange", "Sector", "CMP", "ChangePct", "QVMScore", "Pattern", "RSI", "WeeklyRSI", "MarketCap", "PE", "ROE", "DebtToEquity", "PromoterPledge"];
  const lines = [headers.join(",")];
  data.forEach((s) => {
    lines.push([
      s.symbol,
      `"${(s.name || "").replace(/"/g, "")}"`,
      s.exchange,
      `"${(s.sector || "").replace(/"/g, "")}"`,
      s.cmp,
      s.changePct,
      s.dvmScore,
      `"${s.pattern}"`,
      s.rsi,
      s.weeklyRsi,
      s.marketCap,
      s.pe,
      s.roe,
      s.debtToEquity,
      s.promoterPledge ?? 0
    ].join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `ShareKundli_Screener_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
};

window.switchMainView = function (viewKey, btnEl) {
  document.querySelectorAll(".nav-tab").forEach((b) => b.classList.remove("active"));
  if (btnEl) btnEl.classList.add("active");
  ["screener", "heatmap", "watchlist", "compare", "superstars"].forEach((v) => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.style.display = v === viewKey ? "block" : "none";
  });
  if (viewKey === "heatmap") renderHeatmapView();
  if (viewKey === "watchlist") renderWatchlistView();
  if (viewKey === "compare") renderCompareView();
  if (viewKey === "superstars") renderSuperstarsView();
};

function renderHeatmapView() {
  const box = document.getElementById("heatmap-container");
  if (!box || !allStocks.length) return;
  const map = new Map();
  allStocks.forEach((s) => {
    const sec = s.sector || "Other";
    if (!map.has(sec)) map.set(sec, { count: 0, chgSum: 0, mcapSum: 0 });
    const g = map.get(sec);
    g.count += 1;
    g.chgSum += Number(s.changePct || 0);
    g.mcapSum += Number(s.marketCap || 0);
  });
  const tiles = Array.from(map.entries())
    .filter(([, v]) => v.count >= 3)
    .map(([sec, v]) => ({ sec, count: v.count, avgChg: +(v.chgSum / v.count).toFixed(2), mcap: v.mcapSum }))
    .sort((a, b) => b.mcap - a.mcap)
    .slice(0, 24);

  box.innerHTML = tiles
    .map((t) => {
      const bg = t.avgChg >= 0.8 ? "rgba(16,185,129,0.28)" : t.avgChg > 0 ? "rgba(16,185,129,0.14)" : t.avgChg <= -0.8 ? "rgba(239,68,68,0.28)" : "rgba(239,68,68,0.14)";
      const clr = t.avgChg >= 0 ? "#10b981" : "#ef4444";
      return `
        <div class="heat-tile" style="background:${bg};" onclick="window.openSectorFromHeatmap('${t.sec.replace(/'/g, "\\'")}')">
          <div style="font-weight:700;font-size:13px;">${t.sec}</div>
          <div style="font-size:18px;font-weight:800;color:${clr};margin:4px 0;">${t.avgChg >= 0 ? "+" : ""}${t.avgChg}%</div>
          <div style="font-size:11px;color:var(--text-muted);">${t.count} Stocks • M.Cap ₹${Math.round(t.mcap).toLocaleString("en-IN")} Cr</div>
        </div>`;
    })
    .join("");
}

window.openSectorFromHeatmap = function (sec) {
  window.switchMainView("screener", document.querySelector('.nav-tab[data-view="screener"]'));
  document.getElementById("sector-filter").value = sec;
  runScan();
};

function renderWatchlistView() {
  const box = document.getElementById("watchlist-container");
  if (!box) return;
  const wl = getWatchlist();
  if (!wl.length) {
    box.innerHTML = `<div style="padding:20px;color:var(--text-muted);">Your watchlist is currently empty. Click <b>☆</b> next to any stock in the screener table to add it.</div>`;
    return;
  }
  let totalInv = 0, totalCur = 0;
  const rowsHtml = wl.map((item, idx) => {
    const s = allStocks.find((x) => x.symbol === item.symbol) || { symbol: item.symbol, name: item.symbol, cmp: 0, changePct: 0, dvmScore: 50 };
    const buy = Number(item.buyPrice || 0);
    const qty = Number(item.qty || 1);
    const curVal = (s.cmp || 0) * qty;
    const invVal = buy * qty;
    const pnl = buy > 0 ? curVal - invVal : 0;
    if (buy > 0) { totalInv += invVal; totalCur += curVal; }
    return `
      <tr>
        <td onclick="showModal('${s.symbol}')" style="cursor:pointer;"><strong>${s.symbol}</strong><div style="font-size:11px;color:var(--text-muted);">${s.name}</div></td>
        <td>₹${s.cmp}</td>
        <td><input type="number" value="${buy || ""}" placeholder="Buy ₹" onchange="window.updateWlField(${idx},'buyPrice',this.value)" style="width:90px;padding:4px 7px;" /></td>
        <td><input type="number" value="${qty}" onchange="window.updateWlField(${idx},'qty',this.value)" style="width:70px;padding:4px 7px;" /></td>
        <td style="color:${pnl >= 0 ? '#10b981' : '#ef4444'};font-weight:700;">${buy > 0 ? `₹${pnl.toFixed(2)}` : "-"}</td>
        <td><button type="button" class="btn btn-danger btn-sm" onclick="window.toggleWatchlist('${s.symbol}')">Remove</button></td>
      </tr>`;
  }).join("");

  box.innerHTML = `
    ${totalInv > 0 ? `<div style="margin-bottom:10px;font-size:13px;">Total Invested: <b>₹${totalInv.toLocaleString("en-IN")}</b> • Current Value: <b>₹${totalCur.toLocaleString("en-IN")}</b> • Net P&amp;L: <b style="color:${totalCur - totalInv >= 0 ? '#10b981' : '#ef4444'};">₹${(totalCur - totalInv).toFixed(2)}</b></div>` : ""}
    <div class="table-wrap"><table><thead><tr><th>Stock</th><th>Live CMP</th><th>My Buy Price</th><th>Qty</th><th>Net P&amp;L</th><th>Action</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
}

window.updateWlField = function (idx, field, val) {
  const wl = getWatchlist();
  if (wl[idx]) {
    wl[idx][field] = Number(val) || 0;
    saveWatchlist(wl);
    renderWatchlistView();
  }
};

function renderCompareView() {
  const box = document.getElementById("compare-container");
  if (!box) return;
  const syms = getCompareList();
  if (!syms.length) {
    box.innerHTML = `<div style="padding:20px;color:var(--text-muted);">No stocks selected for comparison. Click the <b>⚖️</b> icon in the screener table to select 2 to 4 stocks.</div>`;
    return;
  }
  const list = syms.map((sym) => allStocks.find((s) => s.symbol === sym)).filter(Boolean);
  const metrics = [
    { label: "Current Price (CMP)", fn: (s) => `₹${formatNum(s.cmp)}` },
    { label: "Market Cap (Cr)", fn: (s) => `₹${formatNum(s.marketCap)}` },
    { label: "QVM Total Score", fn: (s) => `${s.dvmScore}/100` },
    { label: "P/E Ratio", fn: (s) => formatNum(s.pe) },
    { label: "ROE %", fn: (s) => formatNum(s.roe, "%") },
    { label: "ROCE %", fn: (s) => formatNum(s.roce, "%") },
    { label: "Debt / Equity", fn: (s) => formatNum(s.debtToEquity) },
    { label: "Promoter Pledge %", fn: (s) => `${s.promoterPledge ?? 0}%` },
    { label: "Daily / Weekly RSI", fn: (s) => `${s.rsi} / ${s.weeklyRsi}` },
    { label: "Candlestick Pattern", fn: (s) => s.pattern },
  ];
  box.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr><th>Metric</th>${list.map((s) => `<th onclick="showModal('${s.symbol}')">${s.symbol} <div style="font-weight:400;font-size:10px;">${s.name}</div></th>`).join("")}</tr></thead>
      <tbody>${metrics.map((m) => `<tr><td><b>${m.label}</b></td>${list.map((s) => `<td>${m.fn(s)}</td>`).join("")}</tr>`).join("")}</tbody>
    </table></div>`;
}

function renderSuperstarsView() {
  const box = document.getElementById("superstars-container");
  if (!box || !allStocks.length) return;
  const gems = allStocks
    .filter((s) => (s.promoterPledge ?? 0) === 0 && s.dvmScore >= 65 && (s.marketCap || 0) > 100)
    .sort((a, b) => b.dvmScore - a.dvmScore)
    .slice(0, 30);
  box.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr><th>Stock</th><th>CMP</th><th>QVM Score</th><th>ROE %</th><th>P/E</th><th>Pledge %</th><th>Pattern</th></tr></thead>
      <tbody>${gems.map((s) => `
        <tr onclick="showModal('${s.symbol}')" style="cursor:pointer;">
          <td><strong>${s.symbol}</strong><div style="font-size:11px;color:var(--text-muted);">${s.name}</div></td>
          <td>₹${formatNum(s.cmp)}</td>
          <td style="color:#10b981;font-weight:800;">${s.dvmScore}/100</td>
          <td>${formatNum(s.roe, "%")}</td>
          <td>${formatNum(s.pe)}</td>
          <td style="color:#10b981;font-weight:700;">0% 🛡️</td>
          <td>${getPatternBadgeHTML(s.pattern, s.patternSignal)}</td>
        </tr>`).join("")}
      </tbody>
    </table></div>`;
}

window.openCommandPalette = function () {
  const m = document.getElementById("cmd-modal");
  const inp = document.getElementById("cmd-input");
  m.style.display = "flex";
  inp.value = "";
  inp.focus();
  window.filterCommandPalette("");
};

window.filterCommandPalette = function (q) {
  const box = document.getElementById("cmd-results");
  const term = q.trim().toLowerCase();
  const matches = (term
    ? allStocks.filter((s) => s.symbol.toLowerCase().includes(term) || (s.name || "").toLowerCase().includes(term) || String(s.bseCode || "").includes(term))
    : allStocks.slice(0, 12)
  ).slice(0, 15);

  box.innerHTML = matches.map((s) => `
    <div onclick="document.getElementById('cmd-modal').style.display='none';showModal('${s.symbol}')" style="padding:9px 12px;border-radius:8px;background:var(--bg-input);cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
      <div><strong>${s.symbol}</strong> <span style="font-size:11px;color:var(--text-muted);">${s.name}</span></div>
      <div style="font-weight:700;color:#10b981;">₹${s.cmp}</div>
    </div>`).join("");
};

function aggregateCandles(raw, tf) {
  if (tf === "1D") {
    return raw.map((d) => ({ time: d[0], open: Number(d[1]), high: Number(d[2]), low: Number(d[3]), close: Number(d[4]) }));
  }
  const groups = new Map();
  for (const d of raw) {
    const dt = new Date(d[0]);
    if (Number.isNaN(dt.getTime())) continue;
    let key = d[0];
    if (tf === "1W") {
      const day = dt.getUTCDay();
      const diff = dt.getUTCDate() - day + (day === 0 ? -6 : 1);
      key = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), diff)).toISOString().slice(0, 10);
    } else if (tf === "1M") {
      key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-01`;
    } else if (tf === "3M") {
      const qMonth = Math.floor(dt.getUTCMonth() / 3) * 3 + 1;
      key = `${dt.getUTCFullYear()}-${String(qMonth).padStart(2, "0")}-01`;
    }
    if (!groups.has(key)) {
      groups.set(key, { time: key, open: Number(d[1]), high: Number(d[2]), low: Number(d[3]), close: Number(d[4]) });
    } else {
      const g = groups.get(key);
      g.high = Math.max(g.high, Number(d[2]));
      g.low = Math.min(g.low, Number(d[3]));
      g.close = Number(d[4]);
    }
  }
  return Array.from(groups.values());
}

function drawNSEChart() {
  const container = document.getElementById("tv-chart-container");
  const readout = document.getElementById("chart-ohlc-readout");
  container.innerHTML = "";
  if (activeChart) { activeChart.remove(); activeChart = null; }

  if (!currentHistoryRaw.length || typeof LightweightCharts === "undefined") {
    container.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-muted);text-align:center;padding:20px;">Chart history for this stock is currently syncing. Check back shortly.</div>`;
    return;
  }

  const c = getChartThemeColors();
  const chart = LightweightCharts.createChart(container, {
    width: container.clientWidth || 800,
    height: 420,
    layout: { background: { color: c.bg }, textColor: c.text },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.border, scaleMargins: { top: 0.08, bottom: 0.22 } },
    timeScale: { borderColor: c.border, rightOffset: 6, barSpacing: 9, minBarSpacing: 1.5 },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true },
    handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: true, pinch: true },
  });

  const candleSeries = chart.addCandlestickSeries({ upColor: c.up, downColor: c.down, borderVisible: false, wickUpColor: c.up, wickDownColor: c.down });
  const candles = aggregateCandles(currentHistoryRaw, currentTF);
  candleSeries.setData(candles);

  const hasVol = currentHistoryRaw.some((row) => row.length >= 6 && Number(row[5]) > 0);
  if (hasVol && currentTF === "1D") {
    const volSeries = chart.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "", scaleMargins: { top: 0.82, bottom: 0 } });
    volSeries.setData(currentHistoryRaw.map((d) => ({ time: d[0], value: Number(d[5] || 0), color: Number(d[4]) >= Number(d[1]) ? "rgba(16,185,129,0.45)" : "rgba(239,68,68,0.45)" })));
  }

  const calcEMA = (arr, period) => {
    const k = 2 / (period + 1);
    let ema = arr[0]?.close || 0;
    return arr.map((pt) => { ema = pt.close * k + ema * (1 - k); return { time: pt.time, value: +ema.toFixed(2) }; });
  };
  chart.addLineSeries({ color: "#38bdf8", lineWidth: 1.8, priceLineVisible: false, lastValueVisible: false }).setData(calcEMA(candles, 20));
  chart.addLineSeries({ color: "#f59e0b", lineWidth: 1.8, priceLineVisible: false, lastValueVisible: false }).setData(calcEMA(candles, 50));
  chart.addLineSeries({ color: "#a855f7", lineWidth: 2, priceLineVisible: false, lastValueVisible: false }).setData(calcEMA(candles, 200));

  if (candles.length > 130 && currentTF === "1D") {
    chart.timeScale().setVisibleLogicalRange({ from: candles.length - 130, to: candles.length + 5 });
  } else {
    chart.timeScale().fitContent();
  }

  const lastC = candles[candles.length - 1];
  readout.innerHTML = lastC
    ? `<b>${currentModalStock?.exchange || "NSE"} (${currentTF})</b> | ${lastC.time} | O: <b>₹${lastC.open}</b> H: <b>₹${lastC.high}</b> L: <b>₹${lastC.low}</b> C: <b>₹${lastC.close}</b> &nbsp;•&nbsp; <span style="color:#38bdf8;">━ 20 EMA</span> <span style="color:#f59e0b;">━ 50 EMA</span> <span style="color:#a855f7;">━ 200 EMA</span>`
    : "";
  activeChart = chart;
}

function drawTradingViewLive(symbol) {
  return;
}

async function loadFinancialsTab(s) {
  if (typeof window.renderProResearch === "function") {
    await window.renderProResearch(s.symbol, "financials-content", allStocks);
  }
}

async function renderCandlestickChart(s) {
  currentModalStock = s;
  try {
    const res = await fetch(`charts/${encodeURIComponent(s.symbol)}.json?t=${Date.now()}`);
    currentHistoryRaw = res.ok ? await res.json() : [];
  } catch {
    currentHistoryRaw = [];
  }
  if (currentChartMode === "NSE") drawNSEChart();
  else if (currentChartMode === "TV") drawTradingViewLive(s.symbol);
}

function setModalTab(mode) {
  currentChartMode = mode;
  document.getElementById("tab-nse-chart").className = mode === "NSE" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";
  document.getElementById("tab-financials").className = mode === "FIN" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";

  document.getElementById("nse-tf-buttons").style.display = mode === "NSE" ? "flex" : "none";
  document.getElementById("chart-view-section").style.display = mode === "FIN" ? "none" : "block";
  document.getElementById("financials-view-section").style.display = mode === "FIN" ? "block" : "none";

  if (!currentModalStock) return;
  if (mode === "NSE") drawNSEChart();
  else if (mode === "TV") drawTradingViewLive(currentModalStock.symbol);
  else if (mode === "FIN") loadFinancialsTab(currentModalStock);
}

function showModal(symbol) {
  const s = allStocks.find((item) => item.symbol === symbol);
  if (!s) return;
  const chg = Number(s.changePct || 0);
  const sign = chg >= 0 ? "+" : "";
  const exch = s.exchange || "NSE";

  document.getElementById("modal-title").textContent = `${s.name} (${s.symbol})`;
  document.getElementById("modal-subtitle").textContent =
    `${exch} CMP: ₹${Number(s.cmp || 0).toLocaleString("en-IN")} (${sign}${chg}%) • Sector: ${s.sector || "Equity"} • QVM: ${s.dvmScore}/100`;

  const patBadge = document.getElementById("modal-pattern-badge");
  if (s.pattern && s.pattern !== "None") {
    patBadge.className = `pat-pill ${s.patternSignal === "Bullish" ? "pat-bullish" : s.patternSignal === "Bearish" ? "pat-bearish" : "pat-neutral"}`;
    patBadge.textContent = `${s.patternSignal}: ${s.pattern}`;
  } else {
    patBadge.className = "pat-pill pat-neutral";
    patBadge.textContent = "Pattern: Normal Trend";
  }

  document.getElementById("modal-body").innerHTML = `
    <div class="stat-card"><div class="stat-label">QVM Score (D / V / M)</div><div class="stat-val" style="color:#38bdf8;">${s.dvmScore} (${s.durabilityScore}/${s.valuationScore}/${s.momentumScore})</div></div>
    <div class="stat-card"><div class="stat-label">Promoter Pledge %</div><div class="stat-val" style="color:${(s.promoterPledge ?? 0) === 0 ? '#10b981' : '#ef4444'};">${s.promoterPledge ?? 0}%</div></div>
    <div class="stat-card"><div class="stat-label">20 / 50 / 200 EMA</div><div class="stat-val" style="font-size:12.5px;">₹${formatNum(s.ema20)} / ₹${formatNum(s.ema50)} / ₹${formatNum(s.ema200)}</div></div>
    <div class="stat-card"><div class="stat-label">Daily / Weekly RSI</div><div class="stat-val">${formatNum(s.rsi)} / ${formatNum(s.weeklyRsi)}</div></div>
    <div class="stat-card"><div class="stat-label">Market Cap</div><div class="stat-val">₹${formatNum(s.marketCap)} Cr</div></div>
    <div class="stat-card"><div class="stat-label">P/E Ratio</div><div class="stat-val">${formatNum(s.pe)}</div></div>
    <div class="stat-card"><div class="stat-label">ROE / ROCE</div><div class="stat-val">${formatNum(s.roe, "%")} / ${formatNum(s.roce, "%")}</div></div>
    <div class="stat-card"><div class="stat-label">Debt / Equity</div><div class="stat-val">${formatNum(s.debtToEquity)}</div></div>
  `;

  document.getElementById("detail-modal").style.display = "flex";
  setModalTab("NSE");
  setTimeout(() => renderCandlestickChart(s), 40);
}

function zoomChartByRange(rangeKey) {
  if (!activeChart || !currentHistoryRaw.length) return;
  const ts = activeChart.timeScale();
  if (rangeKey === "ALL") { ts.fitContent(); return; }
  const lastStr = currentHistoryRaw[currentHistoryRaw.length - 1][0];
  const start = new Date(lastStr);
  if (rangeKey === "6M") start.setMonth(start.getMonth() - 6);
  else if (rangeKey === "1Y") start.setFullYear(start.getFullYear() - 1);
  else if (rangeKey === "5Y") start.setFullYear(start.getFullYear() - 5);
  const fromStr = start.toISOString().slice(0, 10);
  const firstStr = currentHistoryRaw[0][0];
  ts.setVisibleRange({ from: fromStr < firstStr ? firstStr : fromStr, to: lastStr });
}

document.addEventListener("DOMContentLoaded", () => {
  const themeSelect = document.getElementById("theme-select");
  const savedTheme = localStorage.getItem("bharatstock_theme") || "dark";
  document.documentElement.setAttribute("data-theme", savedTheme);
  themeSelect.value = savedTheme;

  themeSelect.addEventListener("change", () => {
    document.documentElement.setAttribute("data-theme", themeSelect.value);
    localStorage.setItem("bharatstock_theme", themeSelect.value);
    if (document.getElementById("detail-modal").style.display === "flex" && currentModalStock) {
      if (currentChartMode === "NSE") drawNSEChart();
      else if (currentChartMode === "TV") drawTradingViewLive(currentModalStock.symbol);
    }
  });

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      window.openCommandPalette();
    }
  });

  document.getElementById("tab-nse-chart").addEventListener("click", () => setModalTab("NSE"));
  document.getElementById("tab-financials").addEventListener("click", () => setModalTab("FIN"));

  document.querySelectorAll("#nse-tf-buttons .chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tf = btn.getAttribute("data-tf");
      const zoomDir = btn.getAttribute("data-zoom");
      const rangeKey = btn.getAttribute("data-range");
      if (tf) {
        document.querySelectorAll("#nse-tf-buttons .chip[data-tf]").forEach((c) => c.classList.remove("active"));
        btn.classList.add("active");
        currentTF = tf;
        drawNSEChart();
      } else if (zoomDir && activeChart) {
        const ts = activeChart.timeScale();
        const lr = ts.getVisibleLogicalRange();
        if (lr) {
          const span = lr.to - lr.from;
          const step = zoomDir === "in" ? span * 0.25 : -span * 0.35;
          ts.setVisibleLogicalRange({ from: lr.from + step, to: lr.to - step });
        }
      } else if (rangeKey) zoomChartByRange(rangeKey);
    });
  });

  document.getElementById("search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runScan(); }
  });

  document.getElementById("btn-run-scan").addEventListener("click", runScan);

  document.getElementById("btn-save-scan").addEventListener("click", () => {
    if (!state.rules.length) { alert("Please add at least one rule (+ Add Rule) first."); return; }
    const name = prompt("Enter a name for this custom scan (e.g., Zero Pledge Breakout):");
    if (!name) return;
    const saved = JSON.parse(localStorage.getItem("bharatstock_saved_scans") || "[]");
    saved.push({ name: name.trim(), logic: document.getElementById("rule-logic").value, rules: state.rules });
    localStorage.setItem("bharatstock_saved_scans", JSON.stringify(saved));
    renderSavedScansBar();
  });

  document.getElementById("btn-show-all").addEventListener("click", () => {
    state.showAll = !state.showAll;
    state.scanned = state.showAll;
    document.getElementById("btn-show-all").textContent = state.showAll ? "🙈 Hide All" : "📋 Show All Stocks";
    applyFilters();
  });

  document.getElementById("btn-clear").addEventListener("click", () => {
    state.search = ""; state.sector = "ALL"; state.pattern = "ALL"; state.rules = []; state.activePreset = null; state.showAll = false; state.scanned = false;
    document.getElementById("search-input").value = "";
    document.getElementById("sector-filter").value = "ALL";
    document.getElementById("pattern-filter").value = "ALL";
    document.getElementById("btn-show-all").textContent = "📋 Show All Stocks";
    document.querySelectorAll(".presets-bar .chip").forEach((c) => c.classList.remove("active"));
    renderRules();
    renderTable([]);
  });

  document.querySelectorAll(".presets-bar .chip[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-preset");
      document.querySelectorAll(".presets-bar .chip").forEach((c) => c.classList.remove("active"));
      if (state.activePreset === key) {
        state.activePreset = null;
        state.rules = [];
        runScan();
      } else {
        state.activePreset = key;
        btn.classList.add("active");
        if (key === "special_picks") {
          state.rules = [];
          const specials = allStocks.filter((s) => SPECIAL_PICKS_SYMBOLS.includes(s.symbol));
          state.scanned = true;
          lastFilteredRows = specials;
          renderTable(specials);
        } else if (key === "best_results_20") {
          state.rules = PRESETS[key].map((r) => ({ ...r }));
          state.scanned = true;
          state.sortKey = "roe";
          state.sortDir = "desc";
          applyFilters();
          const top20 = lastFilteredRows.slice(0, 20);
          lastFilteredRows = top20;
          renderTable(top20);
        } else {
          state.rules = (PRESETS[key] || []).map((r) => ({ ...r }));
          renderRules();
          runScan();
        }
      }
      renderRules();
    });
  });

  document.getElementById("rule-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const field = document.getElementById("rule-field").value;
    const op = document.getElementById("rule-op").value;
    const tType = document.getElementById("rule-target-type").value;
    if (tType === "field") {
      const tf = document.getElementById("rule-target-field").value;
      state.rules.push({ field, op, targetType: "field", target: tf });
      renderRules();
    } else {
      const val = document.getElementById("rule-val").value;
      if (val !== "") {
        state.rules.push({ field, op, targetType: "value", target: Number(val) });
        document.getElementById("rule-val").value = "";
        renderRules();
      }
    }
  });

  document.getElementById("active-rules").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del-rule]");
    if (del) {
      state.rules.splice(Number(del.getAttribute("data-del-rule")), 1);
      if (!state.rules.length) state.activePreset = null;
      renderRules();
      if (state.scanned) applyFilters();
    }
  });

  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.getAttribute("data-sort");
      if (state.sortKey === key) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      else { state.sortKey = key; state.sortDir = "desc"; }
      if (state.scanned || state.showAll) applyFilters();
    });
  });

  document.getElementById("rows").addEventListener("click", (e) => {
    if (e.target.closest("button[onclick]")) return;
    const tr = e.target.closest("tr[data-symbol]");
    if (tr) showModal(tr.getAttribute("data-symbol"));
  });

  document.getElementById("close-modal").addEventListener("click", () => {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    document.getElementById("detail-modal").style.display = "none";
  });

  document.getElementById("detail-modal").addEventListener("click", (e) => {
    if (e.target.id === "detail-modal") {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      document.getElementById("detail-modal").style.display = "none";
    }
  });

  loadStocksData();
  setInterval(loadStocksData, 1200000);
});
