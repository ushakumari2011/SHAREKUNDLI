let allStocks = [];
let activeChart = null;

const state = {
  search: "",
  sector: "ALL",
  pattern: "ALL",
  rules: [],
  activePreset: null,
  showAll: false,
  scanned: false,
  sortKey: "marketCap",
  sortDir: "desc",
};

const PRESETS = {
  bullish_ema: [
    { field: "cmp", op: ">", targetType: "field", target: "ema20" },
    { field: "ema20", op: ">", targetType: "field", target: "ema50" },
    { field: "ema50", op: ">", targetType: "field", target: "ema200" },
  ],
  rsi_oversold: [{ field: "rsi", op: "<", targetType: "value", target: 35 }],
  rsi_momentum: [
    { field: "rsi", op: ">=", targetType: "value", target: 55 },
    { field: "rsi", op: "<=", targetType: "value", target: 75 },
  ],
  quality_fundamentals: [
    { field: "roe", op: ">", targetType: "value", target: 15 },
    { field: "debtToEquity", op: "<", targetType: "value", target: 1 },
  ],
  volume_breakout: [
    { field: "volRatio", op: ">", targetType: "value", target: 1.5 },
  ],
};

async function loadStocksData() {
  const badge = document.getElementById("status-badge");
  try {
    const res = await fetch(`stocks_data.json?t=${Date.now()}`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("stocks_data.json नहीं मिली");
    const raw = await res.json();

    allStocks = raw.map((s) => ({
      ...s,
      pattern: s.pattern || "None",
      patternSignal: s.patternSignal || "Neutral",
      volRatio: s.avgVolume > 0 ? +(s.volume / s.avgVolume).toFixed(2) : 0,
    }));

    const updated = allStocks.length > 0 ? allStocks[0].lastUpdated || "" : "";
    badge.textContent = `● ${allStocks.length} NSE Stocks • IST: ${updated}`;
    populateSectors();

    if (state.scanned || state.showAll) {
      applyFilters();
    } else {
      renderTable([]);
    }
  } catch (err) {
    badge.textContent = "● Data Load Error";
    document.getElementById("rows").innerHTML = `
      <tr>
        <td colspan="12" style="text-align:center; padding:32px; color:#f87171;">
          डेटा लोड नहीं हो सका। कृपया पेज रीफ्रेश करें या GitHub Actions अपडेट की प्रतीक्षा करें।
        </td>
      </tr>`;
  }
}

function populateSectors() {
  const sel = document.getElementById("sector-filter");
  const current = sel.value;
  const sectors = Array.from(
    new Set(allStocks.map((s) => s.sector).filter(Boolean))
  ).sort();
  sel.innerHTML =
    `<option value="ALL">All Sectors</option>` +
    sectors.map((sec) => `<option value="${sec}">${sec}</option>`).join("");
  if (sectors.includes(current)) sel.value = current;
}

function checkRule(s, r) {
  const left = Number(s[r.field]);
  const right =
    r.targetType === "field" ? Number(s[r.target]) : Number(r.target);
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

  const filtered = allStocks.filter((s) => {
    if (q) {
      const sym = (s.symbol || "").toLowerCase();
      const name = (s.name || "").toLowerCase();
      if (!sym.includes(q) && !name.includes(q)) return false;
    }
    if (state.sector !== "ALL" && s.sector !== state.sector) return false;

    if (state.pattern !== "ALL") {
      if (state.pattern === "ANY_BULLISH" && s.patternSignal !== "Bullish")
        return false;
      else if (state.pattern === "ANY_BEARISH" && s.patternSignal !== "Bearish")
        return false;
      else if (
        state.pattern !== "ANY_BULLISH" &&
        state.pattern !== "ANY_BEARISH" &&
        s.pattern !== state.pattern
      )
        return false;
    }

    return state.rules.every((r) => checkRule(s, r));
  });

  filtered.sort((a, b) => {
    const va = a[state.sortKey] ?? 0;
    const vb = b[state.sortKey] ?? 0;
    if (typeof va === "string") {
      return state.sortDir === "asc"
        ? va.localeCompare(vb)
        : vb.localeCompare(va);
    }
    return state.sortDir === "asc" ? va - vb : vb - va;
  });

  renderTable(filtered);
}

function getPatternBadgeHTML(pattern, signal) {
  if (!pattern || pattern === "None") {
    return `<span class="pat-pill pat-neutral">—</span>`;
  }
  const cls =
    signal === "Bullish"
      ? "pat-bullish"
      : signal === "Bearish"
      ? "pat-bearish"
      : "pat-neutral";
  const icon = signal === "Bullish" ? "▲" : signal === "Bearish" ? "▼" : "•";
  return `<span class="pat-pill ${cls}">${icon} ${pattern}</span>`;
}

function renderTable(rows) {
  const body = document.getElementById("rows");
  const countEl = document.getElementById("match-count");
  const summaryEl = document.getElementById("active-filter-summary");

  if (!state.scanned && !state.showAll) {
    countEl.textContent = `0 stocks shown (${allStocks.length} ready)`;
    summaryEl.textContent = "";
    body.innerHTML = `
      <tr>
        <td colspan="12" style="text-align:center; padding:44px; color:var(--text-muted);">
          ऊपर सर्च बॉक्स, पैटर्न या फ़िल्टर नियम चुनें और हरा बटन <b>🔍 Run Scan / Search</b> दबाएं।
        </td>
      </tr>`;
    return;
  }

  const tags = [];
  if (state.search.trim()) tags.push(`Search: "${state.search.trim()}"`);
  if (state.sector !== "ALL") tags.push(`Sector: ${state.sector}`);
  if (state.pattern !== "ALL") tags.push(`Pattern: ${state.pattern}`);
  if (state.rules.length) tags.push(`${state.rules.length} Custom Rule(s)`);
  summaryEl.textContent = tags.length ? `Active: ${tags.join(" | ")}` : "Showing All Stocks";

  countEl.textContent = `✔ ${rows.length} Stocks Found`;

  if (!rows.length) {
    body.innerHTML = `
      <tr>
        <td colspan="12" style="text-align:center; padding:34px; color:var(--text-muted);">
          कोई स्टॉक चुने गए फ़िल्टर या पैटर्न पर खरा नहीं उतरा। <b>Reset</b> दबाकर पुनः प्रयास करें।
        </td>
      </tr>`;
    return;
  }

  const list = state.showAll ? rows : rows.slice(0, 300);

  body.innerHTML = list
    .map((s) => {
      const chg = Number(s.changePct || 0);
      const cls = chg >= 0 ? "pos" : "neg";
      const sign = chg >= 0 ? "+" : "";
      return `
      <tr data-symbol="${s.symbol}" style="cursor:pointer;">
        <td>
          <strong>${s.symbol}</strong>
          <div style="font-size:11px; color:var(--text-muted); max-width:200px; overflow:hidden; text-overflow:ellipsis;">${s.name || ""}</div>
        </td>
        <td><strong>₹${Number(s.cmp || 0).toLocaleString("en-IN")}</strong></td>
        <td><span class="chg-pill ${cls}">${sign}${chg}%</span></td>
        <td>${getPatternBadgeHTML(s.pattern, s.patternSignal)}</td>
        <td>${formatNum(s.ema20)} / ${formatNum(s.ema50)}</td>
        <td>${formatNum(s.rsi)}</td>
        <td>${formatNum(s.volume)}</td>
        <td>${formatNum(s.marketCap)}</td>
        <td>${formatNum(s.pe)}</td>
        <td>${formatNum(s.roe, "%")}</td>
        <td>${formatNum(s.debtToEquity)}</td>
        <td><button type="button" class="btn-mini-chart">📊 Chart</button></td>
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
      ${r.field.toUpperCase()} ${r.op} ${r.target}
      <button type="button" data-del-rule="${i}">✕</button>
    </span>
  `
    )
    .join("");
}

function renderCandlestickChart(s) {
  const container = document.getElementById("tv-chart-container");
  const readout = document.getElementById("chart-ohlc-readout");
  container.innerHTML = "";

  if (activeChart) {
    activeChart.remove();
    activeChart = null;
  }

  if (!s.history || !s.history.length || typeof LightweightCharts === "undefined") {
    container.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:center; height:100%; color:var(--text-muted); text-align:center; padding:20px;">
        इस स्टॉक का कैंडलस्टिक इतिहास अगले ऑटो-अपडेट में उपलब्ध होगा। तब तक ऊपर <b>TradingView ↗</b> बटन से लाइव चार्ट देखें।
      </div>`;
    return;
  }

  const isLight = document.documentElement.getAttribute("data-theme") === "light";

  const chart = LightweightCharts.createChart(container, {
    width: container.clientWidth,
    height: 310,
    layout: {
      background: { color: isLight ? "#f8fafc" : "#0f172a" },
      textColor: isLight ? "#334155" : "#cbd5e1",
    },
    grid: {
      vertLines: { color: isLight ? "#e2e8f0" : "#1e293b" },
      horzLines: { color: isLight ? "#e2e8f0" : "#1e293b" },
    },
    timeScale: {
      borderColor: isLight ? "#cbd5e1" : "#334155",
    },
  });

  const candleSeries = chart.addCandlestickSeries({
    upColor: "#10b981",
    downColor: "#ef4444",
    borderVisible: false,
    wickUpColor: "#10b981",
    wickDownColor: "#ef4444",
  });

  const formattedData = s.history.map((item) => ({
    time: item[0],
    open: Number(item[1]),
    high: Number(item[2]),
    low: Number(item[3]),
    close: Number(item[4]),
  }));

  candleSeries.setData(formattedData);
  chart.timeScale().fitContent();

  chart.subscribeCrosshairMove((param) => {
    if (!param || !param.time || !param.seriesData) return;
    const data = param.seriesData.get(candleSeries);
    if (data) {
      readout.textContent = `${param.time} | O: ₹${data.open}  H: ₹${data.high}  L: ₹${data.low}  C: ₹${data.close}`;
    }
  });

  activeChart = chart;
}

function showModal(symbol) {
  const s = allStocks.find((item) => item.symbol === symbol);
  if (!s) return;

  const chg = Number(s.changePct || 0);
  const sign = chg >= 0 ? "+" : "";

  document.getElementById("modal-title").textContent = `${s.name} (${s.symbol})`;
  document.getElementById("modal-subtitle").textContent =
    `NSE CMP: ₹${Number(s.cmp || 0).toLocaleString("en-IN")} (${sign}${chg}%) • Sector: ${s.sector || "NSE Equity"}`;

  const patBadge = document.getElementById("modal-pattern-badge");
  if (s.pattern && s.pattern !== "None") {
    patBadge.className = `pat-pill ${
      s.patternSignal === "Bullish"
        ? "pat-bullish"
        : s.patternSignal === "Bearish"
        ? "pat-bearish"
        : "pat-neutral"
    }`;
    patBadge.textContent = `${s.patternSignal}: ${s.pattern}`;
  } else {
    patBadge.className = "pat-pill pat-neutral";
    patBadge.textContent = "Pattern: Normal Trend";
  }

  document.getElementById("tv-external-link").href =
    `https://www.tradingview.com/chart/?symbol=NSE%3A${encodeURIComponent(s.symbol)}`;

  document.getElementById("modal-body").innerHTML = `
    <div class="stat-card"><div class="stat-label">20 EMA</div><div class="stat-val">₹${formatNum(s.ema20)}</div></div>
    <div class="stat-card"><div class="stat-label">50 EMA</div><div class="stat-val">₹${formatNum(s.ema50)}</div></div>
    <div class="stat-card"><div class="stat-label">200 EMA</div><div class="stat-val">₹${formatNum(s.ema200)}</div></div>
    <div class="stat-card"><div class="stat-label">RSI (14)</div><div class="stat-val">${formatNum(s.rsi)}</div></div>
    <div class="stat-card"><div class="stat-label">Volume</div><div class="stat-val">${formatNum(s.volume)}</div></div>
    <div class="stat-card"><div class="stat-label">20D Avg Volume</div><div class="stat-val">${formatNum(s.avgVolume)}</div></div>
    <div class="stat-card"><div class="stat-label">Market Cap</div><div class="stat-val">₹${formatNum(s.marketCap)} Cr</div></div>
    <div class="stat-card"><div class="stat-label">P/E Ratio</div><div class="stat-val">${formatNum(s.pe)}</div></div>
    <div class="stat-card"><div class="stat-label">ROE (%)</div><div class="stat-val">${formatNum(s.roe, "%")}</div></div>
    <div class="stat-card"><div class="stat-label">ROCE (%)</div><div class="stat-val">${formatNum(s.roce, "%")}</div></div>
    <div class="stat-card"><div class="stat-label">Debt / Equity</div><div class="stat-val">${formatNum(s.debtToEquity)}</div></div>
    <div class="stat-card"><div class="stat-label">Last Updated (IST)</div><div class="stat-val" style="font-size:12px;">${s.lastUpdated || "-"}</div></div>
  `;

  document.getElementById("detail-modal").style.display = "flex";
  setTimeout(() => renderCandlestickChart(s), 40);
}

document.addEventListener("DOMContentLoaded", () => {
  // Theme Toggle
  const themeBtn = document.getElementById("btn-theme");
  themeBtn.addEventListener("click", () => {
    const html = document.documentElement;
    const isLight = html.getAttribute("data-theme") === "light";
    html.setAttribute("data-theme", isLight ? "dark" : "light");
    themeBtn.textContent = isLight ? "☀️ Light Mode" : "🌙 Dark Mode";
  });

  // Enter दबाने पर भी Run Scan चले
  document.getElementById("search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runScan();
    }
  });

  // मुख्य Run Scan / Search बटन
  document.getElementById("btn-run-scan").addEventListener("click", runScan);

  // Show All Stocks बटन
  document.getElementById("btn-show-all").addEventListener("click", () => {
    state.showAll = !state.showAll;
    state.scanned = state.showAll;
    document.getElementById("btn-show-all").textContent = state.showAll
      ? "🙈 Hide All"
      : "📋 Show All Stocks";
    applyFilters();
  });

  // Reset बटन
  document.getElementById("btn-clear").addEventListener("click", () => {
    state.search = "";
    state.sector = "ALL";
    state.pattern = "ALL";
    state.rules = [];
    state.activePreset = null;
    state.showAll = false;
    state.scanned = false;

    document.getElementById("search-input").value = "";
    document.getElementById("sector-filter").value = "ALL";
    document.getElementById("pattern-filter").value = "ALL";
    document.getElementById("btn-show-all").textContent = "📋 Show All Stocks";
    document
      .querySelectorAll(".chip")
      .forEach((c) => c.classList.remove("active"));
    renderRules();
    renderTable([]);
  });

  // Quick Presets (चुनने के बाद Run Scan दबाने या सीधे स्कैन करने दोनों के लिए तैयार)
  document.querySelectorAll(".chip[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-preset");
      document
        .querySelectorAll(".chip")
        .forEach((c) => c.classList.remove("active"));
      if (state.activePreset === key) {
        state.activePreset = null;
        state.rules = [];
      } else {
        state.activePreset = key;
        state.rules = PRESETS[key].map((r) => ({ ...r }));
        btn.classList.add("active");
      }
      renderRules();
    });
  });

  // Custom Filter Rule जोड़ना
  document.getElementById("rule-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const field = document.getElementById("rule-field").value;
    const op = document.getElementById("rule-op").value;
    const val = document.getElementById("rule-val").value;
    if (val !== "") {
      state.rules.push({ field, op, targetType: "value", target: Number(val) });
      document.getElementById("rule-val").value = "";
      renderRules();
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

  // कॉलम सॉर्टिंग
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.getAttribute("data-sort");
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      } else {
        state.sortKey = key;
        state.sortDir = "desc";
      }
      if (state.scanned || state.showAll) applyFilters();
    });
  });

  // स्टॉक पर क्लिक करने पर चार्ट मोडल खोलना
  document.getElementById("rows").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-symbol]");
    if (tr) showModal(tr.getAttribute("data-symbol"));
  });

  document.getElementById("close-modal").addEventListener("click", () => {
    document.getElementById("detail-modal").style.display = "none";
  });

  document.getElementById("detail-modal").addEventListener("click", (e) => {
    if (e.target.id === "detail-modal") {
      document.getElementById("detail-modal").style.display = "none";
    }
  });

  loadStocksData();
  setInterval(loadStocksData, 60000);
});
