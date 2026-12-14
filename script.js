let allStocks = [];
let activeChart = null;
let currentModalStock = null;
let currentHistoryRaw = [];
let currentChartMode = "NSE"; // "NSE", "TV", or "FIN"
let currentTF = "1D";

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

function getChartThemeColors() {
  const theme = document.documentElement.getAttribute("data-theme") || "dark";
  if (theme === "light") {
    return {
      bg: "#f8fafc",
      text: "#334155",
      grid: "#e2e8f0",
      border: "#cbd5e1",
      up: "#10b981",
      down: "#ef4444",
      tvTheme: "light",
    };
  }
  if (theme === "bw") {
    return {
      bg: "#0a0a0a",
      text: "#e5e5e5",
      grid: "#262626",
      border: "#525252",
      up: "#ffffff",
      down: "#737373",
      tvTheme: "dark",
    };
  }
  if (theme === "colorful") {
    return {
      bg: "#1e1138",
      text: "#e9d5ff",
      grid: "#3b216b",
      border: "#7c3aed",
      up: "#10b981",
      down: "#f43f5e",
      tvTheme: "dark",
    };
  }
  return {
    bg: "#0f172a",
    text: "#cbd5e1",
    grid: "#1e293b",
    border: "#334155",
    up: "#10b981",
    down: "#ef4444",
    tvTheme: "dark",
  };
}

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
      exchange: s.exchange || "NSE",
      listedOn: s.listedOn || s.exchange || "NSE",
      pattern: s.pattern || "None",
      patternSignal: s.patternSignal || "Neutral",
      volRatio: s.avgVolume > 0 ? +(s.volume / s.avgVolume).toFixed(2) : 0,
    }));
    window.allStocks = allStocks;

    const updated = allStocks.length > 0 ? allStocks[0].lastUpdated || "" : "";
    const bseOnlyCount = allStocks.filter((s) => s.exchange === "BSE").length;
    const labelPrefix = bseOnlyCount > 0 ? "NSE & BSE Stocks" : "NSE Stocks";
    badge.textContent = `● ${allStocks.length} ${labelPrefix} • IST: ${updated}`;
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
      const bse = String(s.bseCode || "").toLowerCase();
      if (!sym.includes(q) && !name.includes(q) && !bse.includes(q)) return false;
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
    countEl.textContent = `0 stocks shown (${allStocks.length} NSE + BSE ready)`;
    summaryEl.textContent = "";
    body.innerHTML = `
      <tr>
        <td colspan="12" style="text-align:center; padding:44px; color:var(--text-muted);">
          ऊपर सर्च बॉक्स (NSE/BSE नाम, सिंबल या BSE कोड), पैटर्न या फ़िल्टर नियम चुनें और हरा बटन <b>🔍 Run Scan / Search</b> दबाएं।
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

  countEl.textContent = `✔ ${rows.length} Unique Stocks Found`;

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
      const exTag = s.exchange === "BSE"
        ? `<span style="font-size:9.5px;background:rgba(245,158,11,0.2);color:#f59e0b;padding:1px 5px;border-radius:4px;margin-left:4px;">BSE</span>`
        : (s.listedOn === "NSE + BSE" ? `<span style="font-size:9.5px;background:rgba(56,189,248,0.18);color:#38bdf8;padding:1px 5px;border-radius:4px;margin-left:4px;">NSE+BSE</span>` : "");
      return `
      <tr data-symbol="${s.symbol}" style="cursor:pointer;">
        <td>
          <strong>${s.symbol}</strong>${exTag}
          <div style="font-size:11px; color:var(--text-muted); max-width:210px; overflow:hidden; text-overflow:ellipsis;">${s.name || ""}</div>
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
        <td><button type="button" class="btn-mini-chart">📊 Open</button></td>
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

function aggregateCandles(raw, tf) {
  if (tf === "1D") {
    return raw.map((d) => ({
      time: d[0],
      open: Number(d[1]),
      high: Number(d[2]),
      low: Number(d[3]),
      close: Number(d[4]),
    }));
  }

  const groups = new Map();
  for (const d of raw) {
    const dt = new Date(d[0]);
    if (Number.isNaN(dt.getTime())) continue;
    let key = d[0];
    if (tf === "1W") {
      const day = dt.getUTCDay();
      const diff = dt.getUTCDate() - day + (day === 0 ? -6 : 1);
      const mon = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), diff));
      key = mon.toISOString().slice(0, 10);
    } else if (tf === "1M") {
      key = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-01`;
    } else if (tf === "3M") {
      const qMonth = Math.floor(dt.getUTCMonth() / 3) * 3 + 1;
      key = `${dt.getUTCFullYear()}-${String(qMonth).padStart(2, "0")}-01`;
    }

    if (!groups.has(key)) {
      groups.set(key, {
        time: key,
        open: Number(d[1]),
        high: Number(d[2]),
        low: Number(d[3]),
        close: Number(d[4]),
      });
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

  if (activeChart) {
    activeChart.remove();
    activeChart = null;
  }

  if (!currentHistoryRaw.length || typeof LightweightCharts === "undefined") {
    container.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:center; height:100%; color:var(--text-muted); text-align:center; padding:20px;">
        इस स्टॉक का चार्ट इतिहास अभी लोड नहीं हुआ है। ऊपर <b>📈 TradingView Chart</b> पर क्लिक करके लाइव चार्ट देखें।
      </div>`;
    return;
  }

  const c = getChartThemeColors();
  const chart = LightweightCharts.createChart(container, {
    width: container.clientWidth || 800,
    height: 390,
    layout: {
      background: { color: c.bg },
      textColor: c.text,
    },
    grid: {
      vertLines: { color: c.grid },
      horzLines: { color: c.grid },
    },
    crosshair: {
      mode: LightweightCharts.CrosshairMode.Normal,
    },
    rightPriceScale: {
      borderColor: c.border,
      scaleMargins: { top: 0.08, bottom: 0.22 },
    },
    timeScale: {
      borderColor: c.border,
      rightOffset: 6,
      barSpacing: 9,
      minBarSpacing: 1.5,
    },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
    handleScale: { axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true }, mouseWheel: true, pinch: true },
  });

  const candleSeries = chart.addCandlestickSeries({
    upColor: c.up,
    downColor: c.down,
    borderVisible: false,
    wickUpColor: c.up,
    wickDownColor: c.down,
  });

  const candles = aggregateCandles(currentHistoryRaw, currentTF);
  candleSeries.setData(candles);

  const hasVol = currentHistoryRaw.some((row) => row.length >= 6 && Number(row[5]) > 0);
  if (hasVol && currentTF === "1D") {
    const volSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "",
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    const volData = currentHistoryRaw.map((d) => {
      const o = Number(d[1]);
      const cl = Number(d[4]);
      return {
        time: d[0],
        value: Number(d[5] || 0),
        color: cl >= o ? "rgba(16, 185, 129, 0.45)" : "rgba(239, 68, 68, 0.45)",
      };
    });
    volSeries.setData(volData);
  }

  const calcEMA = (arr, period) => {
    const k = 2 / (period + 1);
    let ema = arr[0]?.close || 0;
    return arr.map((pt) => {
      ema = pt.close * k + ema * (1 - k);
      return { time: pt.time, value: +ema.toFixed(2) };
    });
  };

  chart.addLineSeries({ color: "#38bdf8", lineWidth: 1.8, priceLineVisible: false, lastValueVisible: false }).setData(calcEMA(candles, 20));
  chart.addLineSeries({ color: "#f59e0b", lineWidth: 1.8, priceLineVisible: false, lastValueVisible: false }).setData(calcEMA(candles, 50));
  chart.addLineSeries({ color: "#a855f7", lineWidth: 2, priceLineVisible: false, lastValueVisible: false }).setData(calcEMA(candles, 200));

  if (candles.length > 130 && currentTF === "1D") {
    chart.timeScale().setVisibleLogicalRange({ from: candles.length - 130, to: candles.length + 5 });
  } else {
    chart.timeScale().fitContent();
  }

  const exLabel = currentModalStock?.exchange || "NSE";
  const lastC = candles[candles.length - 1];
  readout.innerHTML = lastC
    ? `<b>${exLabel} Original (${currentTF})</b> | ${lastC.time} | O: <b>₹${lastC.open}</b> H: <b>₹${lastC.high}</b> L: <b>₹${lastC.low}</b> C: <b>₹${lastC.close}</b> &nbsp;•&nbsp; <span style="color:#38bdf8;">━ 20 EMA</span> <span style="color:#f59e0b;">━ 50 EMA</span> <span style="color:#a855f7;">━ 200 EMA</span>`
    : "";

  chart.subscribeCrosshairMove((param) => {
    if (!param || !param.time || !param.seriesData) return;
    const data = param.seriesData.get(candleSeries);
    if (data) {
      readout.innerHTML = `<b>${exLabel} (${currentTF})</b> | ${param.time} | O: <b>₹${data.open}</b> H: <b>₹${data.high}</b> L: <b>₹${data.low}</b> C: <b>₹${data.close}</b> &nbsp;•&nbsp; <span style="color:#38bdf8;">━ 20 EMA</span> <span style="color:#f59e0b;">━ 50 EMA</span> <span style="color:#a855f7;">━ 200 EMA</span>`;
    }
  });

  activeChart = chart;
}

function drawTradingViewLive(symbol) {
  const container = document.getElementById("tv-chart-container");
  const readout = document.getElementById("chart-ohlc-readout");
  if (activeChart) {
    activeChart.remove();
    activeChart = null;
  }
  const c = getChartThemeColors();
  readout.textContent = `TradingView Daily Chart — इंट्राडे (1m/5m/15m) देखने के लिए ऊपर 'TradingView ↗' दबाएं`;

  container.innerHTML = `
    <iframe
      src="https://s.tradingview.com/widgetembed/?frameElementId=tv_embed&symbol=BSE%3A${encodeURIComponent(symbol)}&interval=D&hidetoptoolbar=1&hidesidetoolbar=0&symboledit=1&saveimage=0&toolbarbg=f1f3f6&studies=MASimple%40tv-basicstudies&theme=${c.tvTheme}&style=1&timezone=Asia%2FKolkata&withdateranges=1&showpopupbutton=1"
      style="width:100%; height:390px; border:none; border-radius:8px;"
      allowtransparency="true"
      scrolling="no"
    ></iframe>`;
}

async function loadFinancialsTab(s) {
  if (typeof window.renderProResearch === "function") {
    await window.renderProResearch(s.symbol, "financials-content", allStocks);
    return;
  }
  const box = document.getElementById("financials-content");
  box.innerHTML = `<div style="padding:20px; text-align:center; color:var(--text-muted);">${s.symbol} का डेटा लोड हो रहा है...</div>`;
}

async function renderCandlestickChart(s) {
  currentModalStock = s;
  const readout = document.getElementById("chart-ohlc-readout");
  readout.textContent = `${s.symbol} का लिस्टिंग से अब तक का डेटा लोड हो रहा है...`;

  try {
    const res = await fetch(`charts/${encodeURIComponent(s.symbol)}.json?t=${Date.now()}`);
    if (res.ok) {
      currentHistoryRaw = await res.json();
    } else {
      currentHistoryRaw = s.history || [];
    }
  } catch {
    currentHistoryRaw = s.history || [];
  }

  if (currentChartMode === "NSE") {
    drawNSEChart();
  } else if (currentChartMode === "TV") {
    drawTradingViewLive(s.symbol);
  }
}

function setModalTab(mode) {
  currentChartMode = mode;
  document.getElementById("tab-nse-chart").className =
    mode === "NSE" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";
  document.getElementById("tab-tv-live").className =
    mode === "TV" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";
  document.getElementById("tab-financials").className =
    mode === "FIN" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";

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
  const bseInfo = s.bseCode ? ` • BSE: ${s.bseCode}` : "";

  document.getElementById("modal-title").textContent = `${s.name} (${s.symbol})`;
  document.getElementById("modal-subtitle").textContent =
    `${exch} CMP: ₹${Number(s.cmp || 0).toLocaleString("en-IN")} (${sign}${chg}%) • Sector: ${s.sector || "Equity"}${bseInfo}`;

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

  const tvPrefix = exch === "BSE" ? "BSE" : "NSE";
  document.getElementById("tv-external-link").href =
    `https://www.tradingview.com/chart/?symbol=${tvPrefix}%3A${encodeURIComponent(s.symbol)}`;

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
  setModalTab("NSE");
  setTimeout(() => renderCandlestickChart(s), 40);
}

function zoomChartByRange(rangeKey) {
  if (!activeChart || !currentHistoryRaw.length) return;
  const ts = activeChart.timeScale();
  if (rangeKey === "ALL") {
    ts.fitContent();
    return;
  }
  const lastStr = currentHistoryRaw[currentHistoryRaw.length - 1][0];
  const end = new Date(lastStr);
  const start = new Date(end);
  if (rangeKey === "6M") start.setMonth(start.getMonth() - 6);
  else if (rangeKey === "1Y") start.setFullYear(start.getFullYear() - 1);
  else if (rangeKey === "5Y") start.setFullYear(start.getFullYear() - 5);

  const fromStr = start.toISOString().slice(0, 10);
  const firstStr = currentHistoryRaw[0][0];
  ts.setVisibleRange({
    from: fromStr < firstStr ? firstStr : fromStr,
    to: lastStr,
  });
}

document.addEventListener("DOMContentLoaded", () => {
  const themeSelect = document.getElementById("theme-select");
  const savedTheme = localStorage.getItem("bharatstock_theme") || "dark";
  document.documentElement.setAttribute("data-theme", savedTheme);
  themeSelect.value = savedTheme;

  themeSelect.addEventListener("change", () => {
    const newTheme = themeSelect.value;
    document.documentElement.setAttribute("data-theme", newTheme);
    localStorage.setItem("bharatstock_theme", newTheme);
    if (document.getElementById("detail-modal").style.display === "flex" && currentModalStock) {
      if (currentChartMode === "NSE") drawNSEChart();
      else if (currentChartMode === "TV") drawTradingViewLive(currentModalStock.symbol);
    }
  });

  document.getElementById("tab-nse-chart").addEventListener("click", () => setModalTab("NSE"));
  document.getElementById("tab-tv-live").addEventListener("click", () => setModalTab("TV"));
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
      } else if (rangeKey) {
        zoomChartByRange(rangeKey);
      }
    });
  });

  document.getElementById("search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runScan();
    }
  });

  document.getElementById("btn-run-scan").addEventListener("click", runScan);

  document.getElementById("btn-show-all").addEventListener("click", () => {
    state.showAll = !state.showAll;
    state.scanned = state.showAll;
    document.getElementById("btn-show-all").textContent = state.showAll
      ? "🙈 Hide All"
      : "📋 Show All Stocks";
    applyFilters();
  });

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
      .querySelectorAll(".presets-bar .chip")
      .forEach((c) => c.classList.remove("active"));
    renderRules();
    renderTable([]);
  });

  document.querySelectorAll(".presets-bar .chip[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-preset");
      document
        .querySelectorAll(".presets-bar .chip")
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

  document.getElementById("rows").addEventListener("click", (e) => {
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
