let allStocks = [];

const state = {
  search: "",
  sector: "ALL",
  rules: [],
  activePreset: null,
  showAll: false,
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
      volRatio: s.avgVolume > 0 ? +(s.volume / s.avgVolume).toFixed(2) : 0,
    }));

    const updated = allStocks.length > 0 ? allStocks[0].lastUpdated || "" : "";
    badge.textContent = `${allStocks.length} NSE Stocks • ${updated}`;
    populateSectors();
    applyFilters();
  } catch (err) {
    badge.textContent = "Server / JSON Error";
    document.getElementById("rows").innerHTML = `
      <tr>
        <td colspan="11" style="text-align:center; padding:32px; color:#f87171;">
          डेटा लोड नहीं हो सका। टर्मिनल में <b>python -m http.server 8000</b> और <b>python fetch_nse_data.py</b> चालू करें।
        </td>
      </tr>`;
  }
}

function populateSectors() {
  const sel = document.getElementById("sector-filter");
  const current = sel.value;
  const sectors = Array.from(
    new Set(allStocks.map((s) => s.sector).filter(Boolean)),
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

function applyFilters() {
  const q = state.search.trim().toLowerCase();

  const filtered = allStocks.filter((s) => {
    if (q) {
      const sym = (s.symbol || "").toLowerCase();
      const name = (s.name || "").toLowerCase();
      if (!sym.includes(q) && !name.includes(q)) return false;
    }
    if (state.sector !== "ALL" && s.sector !== state.sector) return false;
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

function renderTable(rows) {
  const body = document.getElementById("rows");
  const countEl = document.getElementById("match-count");

  const hasInput =
    state.search.trim().length > 0 ||
    state.sector !== "ALL" ||
    state.rules.length > 0 ||
    state.activePreset !== null ||
    state.showAll;

  if (!hasInput) {
    countEl.textContent = `0 shown (${allStocks.length} stocks ready)`;
    body.innerHTML = `
      <tr>
        <td colspan="11" style="text-align:center; padding:42px; color:#94a3b8;">
          ऊपर सर्च बॉक्स में कंपनी का नाम लिखें, कोई फ़िल्टर चुनें, या <b>Show All Stocks</b> दबाएं।
        </td>
      </tr>`;
    return;
  }

  countEl.textContent = `${rows.length} stocks matched`;

  if (!rows.length) {
    body.innerHTML = `
      <tr>
        <td colspan="11" style="text-align:center; padding:32px; color:#94a3b8;">
          कोई स्टॉक इस सर्च या फ़िल्टर पर खरा नहीं उतरा।
        </td>
      </tr>`;
    return;
  }

  const list =
    state.showAll && !state.search && state.rules.length === 0
      ? rows
      : rows.slice(0, 250);

  body.innerHTML = list
    .map((s) => {
      const chg = Number(s.changePct || 0);
      const cls = chg >= 0 ? "pos" : "neg";
      const sign = chg >= 0 ? "+" : "";
      return `
      <tr data-symbol="${s.symbol}" style="cursor:pointer;">
        <td>
          <strong>${s.symbol}</strong>
          <div style="font-size:11px; color:#94a3b8;">${s.name || ""}</div>
        </td>
        <td>${s.sector || "-"}</td>
        <td>₹${Number(s.cmp || 0).toLocaleString("en-IN")}</td>
        <td class="${cls}">${sign}${chg}%</td>
        <td>${formatNum(s.ema20)} / ${formatNum(s.ema50)}</td>
        <td>${formatNum(s.rsi)}</td>
        <td>${formatNum(s.volume)}</td>
        <td>${formatNum(s.marketCap)}</td>
        <td>${formatNum(s.pe)}</td>
        <td>${formatNum(s.roe, "%")}</td>
        <td>${formatNum(s.debtToEquity)}</td>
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
  `,
    )
    .join("");
}

function showModal(symbol) {
  const s = allStocks.find((item) => item.symbol === symbol);
  if (!s) return;
  document.getElementById("modal-title").textContent =
    `${s.name} (${s.symbol}) — ₹${s.cmp}`;
  document.getElementById("modal-body").innerHTML = `
    <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:14px; font-size:14px;">
      <div><strong>20 EMA:</strong> ₹${formatNum(s.ema20)}</div>
      <div><strong>50 EMA:</strong> ₹${formatNum(s.ema50)}</div>
      <div><strong>200 EMA:</strong> ₹${formatNum(s.ema200)}</div>
      <div><strong>RSI (14):</strong> ${formatNum(s.rsi)}</div>
      <div><strong>Volume:</strong> ${formatNum(s.volume)}</div>
      <div><strong>Avg Vol (20D):</strong> ${formatNum(s.avgVolume)}</div>
      <div><strong>Market Cap:</strong> ₹${formatNum(s.marketCap)} Cr</div>
      <div><strong>P/E Ratio:</strong> ${formatNum(s.pe)}</div>
      <div><strong>ROE:</strong> ${formatNum(s.roe, "%")}</div>
      <div><strong>ROCE:</strong> ${formatNum(s.roce, "%")}</div>
      <div><strong>Debt/Equity:</strong> ${formatNum(s.debtToEquity)}</div>
      <div><strong>Updated:</strong> ${s.lastUpdated || "-"}</div>
    </div>`;
  document.getElementById("detail-modal").style.display = "flex";
}

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    applyFilters();
  });

  document.getElementById("sector-filter").addEventListener("change", (e) => {
    state.sector = e.target.value;
    applyFilters();
  });

  document.getElementById("btn-show-all").addEventListener("click", () => {
    state.showAll = !state.showAll;
    document.getElementById("btn-show-all").textContent = state.showAll
      ? "Hide All"
      : "Show All Stocks";
    applyFilters();
  });

  document.getElementById("btn-clear").addEventListener("click", () => {
    state.search = "";
    state.sector = "ALL";
    state.rules = [];
    state.activePreset = null;
    state.showAll = false;
    document.getElementById("search-input").value = "";
    document.getElementById("sector-filter").value = "ALL";
    document.getElementById("btn-show-all").textContent = "Show All Stocks";
    document
      .querySelectorAll(".chip")
      .forEach((c) => c.classList.remove("active"));
    renderRules();
    applyFilters();
  });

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
      applyFilters();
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
      applyFilters();
    }
  });

  document.getElementById("active-rules").addEventListener("click", (e) => {
    const del = e.target.closest("[data-del-rule]");
    if (del) {
      state.rules.splice(Number(del.getAttribute("data-del-rule")), 1);
      if (!state.rules.length) state.activePreset = null;
      renderRules();
      applyFilters();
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
      applyFilters();
    });
  });

  document.getElementById("rows").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-symbol]");
    if (tr) showModal(tr.getAttribute("data-symbol"));
  });

  document.getElementById("close-modal").addEventListener("click", () => {
    document.getElementById("detail-modal").style.display = "none";
  });

  loadStocksData();
  setInterval(loadStocksData, 60000); // हर 1 मिनट में लोकल JSON से ऑटो-रिफ्रेश
});
