(() => {
  let COP_PER_USDT = 3103;
  let pnlChart = null;
  let historySignature = "";
  let crossoverChart = null;
  let crossoverCurrency = localStorage.getItem("crossover_currency") || "COP";
  let latestStatusData = null;
  let latestWalletSplit = { manualUsdt: 25.0, botUsdt: 0, totalFreeUsdt: 0, copRate: 3103, manualCop: 77575, botCop: 0 };
  let latestRadarList = [];

  const LIFETIME_BINANCE_DEPOSITS = [
    { id: 1, date: "30 Oct 2025", cop: 50000, usdt: 15.71, note: "Depósito inicial Binance (PSE)" },
    { id: 2, date: "20 Nov 2025", cop: 50000, usdt: 15.71, note: "Depósito PSE Bancolombia" },
    { id: 3, date: "09 Dic 2025", cop: 50000, usdt: 15.71, note: "Depósito PSE Bancolombia" },
    { id: 4, date: "26 Ene 2026", cop: 100000, usdt: 31.42, note: "Recarga capital PSE" },
    { id: 5, date: "31 Ene 2026", cop: 50000, usdt: 15.71, note: "Recarga PSE Binance" },
    { id: 6, date: "31 Ene 2026", cop: 50000, usdt: 15.71, note: "Recarga PSE Binance" },
    { id: 7, date: "16 Oct 2026", cop: 50000, usdt: 15.72, note: "Inicio ciclo Spot Bot (PSE)" },
    { id: 8, date: "19 Oct 2026", cop: 50000, usdt: 15.71, note: "Ampliación Spot Bot (PSE)" },
    { id: 9, date: "22 Oct 2026", cop: 50000, usdt: 15.71, note: "Aprovechar caídas (Bre-B)" },
    { id: 10, date: "29 Oct 2026", cop: 50000, usdt: 16.11, note: "Capital oportunidad PEPE" }
  ];

  const BOT_CYCLE_DEPOSITS = [
    { id: 7, date: "16 Oct 2026", cop: 50000, usdt: 15.72, note: "Inicio ciclo Spot Bot (PSE)" },
    { id: 8, date: "19 Oct 2026", cop: 50000, usdt: 15.71, note: "Ampliación Spot Bot (PSE)" },
    { id: 9, date: "22 Oct 2026", cop: 50000, usdt: 15.71, note: "Aprovechar caídas (Bre-B)" },
    { id: 10, date: "29 Oct 2026", cop: 50000, usdt: 16.11, note: "Capital oportunidad PEPE" }
  ];

  let savedDeposits = JSON.parse(localStorage.getItem("bot_custom_deposits") || "null");
  if (!savedDeposits || savedDeposits.length <= 4) {
    savedDeposits = LIFETIME_BINANCE_DEPOSITS;
    localStorage.setItem("bot_custom_deposits", JSON.stringify(savedDeposits));
  }
  let customDeposits = savedDeposits;

  // ---------- utilidades ----------
  const $ = (id) => document.getElementById(id);

  function fmt(val, dec = 2) {
    if (val === undefined || val === null || isNaN(val)) return "—";
    const n = Number(val);
    const a = Math.abs(n);
    if (a === 0) return "0.00";
    if (a < 0.0001) return n.toFixed(8);
    if (a < 0.01) return n.toFixed(6);
    if (a < 1) return n.toFixed(4);
    return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: dec });
  }
  const cop = (v) => Math.round(v).toLocaleString("es-CO");

  // Escriben en el DOM solo si el valor cambió
  function setText(el, txt) { if (el && el.textContent !== txt) el.textContent = txt; }
  function setHTML(el, html) { if (el && el.__html !== html) { el.innerHTML = html; el.__html = html; } }
  function setClass(el, cls) { if (el && el.className !== cls) el.className = cls; }
  function setStyle(el, prop, val) { if (el && el.style[prop] !== val) el.style[prop] = val; }

  // ---------- reloj ----------
  setInterval(() => setText($("live-clock"), new Date().toLocaleTimeString("es-CO")), 1000);

  // ---------- estado de conexión ----------
  function setConnection(ok, fresh) {
    const label = !ok ? "RECONECTANDO…" : fresh ? "MONITOREO EN VIVO" : "PRECIOS DEMORADOS";
    setText($("system-status"), label);
    setClass($("status-pill"), "status-pill" + (ok && fresh ? "" : " offline"));
  }


  // ---------- SISTEMA MODULAR DE PESTAÑAS (TABS NAVIGATION) ----------
  function initTabNavigation() {
    const tabBtns = document.querySelectorAll(".main-tab-btn");
    const tabContents = document.querySelectorAll(".tab-content");

    const savedTab = localStorage.getItem("cazador_active_tab") || "tab-spot";

    function switchTab(targetId) {
      tabBtns.forEach(btn => {
        if (btn.getAttribute("data-tab") === targetId) {
          btn.classList.add("active");
        } else {
          btn.classList.remove("active");
        }
      });
      tabContents.forEach(content => {
        if (content.id === targetId) {
          content.classList.add("active");
        } else {
          content.classList.remove("active");
        }
      });
      localStorage.setItem("cazador_active_tab", targetId);

      if (targetId === "tab-spot" && pnlChart) {
        try { pnlChart.resize(); } catch(e) {}
      }
      if (targetId === "tab-ranges") {
        try { window.onMacroRangesTabActivated?.(); } catch(e) {}
      }
      if (targetId === "tab-practice") {
        try { window.practiceSim?.onTabActivated?.(); } catch(e) {}
      }
    }

    tabBtns.forEach(btn => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-tab");
        if (target) switchTab(target);
      });
    });

    switchTab(savedTab);
  }

  // ---------- ORQUESTADOR DE SESIONES & LIQUIDEZ ----------
  function renderSessionOrchestrator(d) {
    const sp = d.sessionPlan;
    const banner = $("session-orchestrator-banner");
    const pill = $("session-pill");
    if (!sp) {
      if (banner) banner.style.display = "none";
      if (pill) pill.style.display = "none";
      return;
    }

    if (banner) {
      banner.style.display = "block";
      const icon = sp.sessionKey === "NOCTURNO_DRENAJE" ? "🌙" : (sp.sessionKey === "LONDRES_REBOTE" ? "🏰" : (sp.sessionKey === "NY_IMPULSO" ? "🗽" : (sp.sessionKey === "COSECHA_PRENOCTURNA" ? "🌆" : "🔄")));
      setText($("session-icon"), icon);
      setText($("session-banner-title"), sp.sessionTitle);
      setText($("session-banner-reason"), sp.reason);
      setText($("session-reserved-val"), `${sp.reservedUsdt.toFixed(2)} USDT`);
      setText($("session-spendable-val"), `${sp.spendableUsdt.toFixed(2)} USDT`);
      setText($("session-banner-rec"), sp.recommendation);
    }

    if (pill) {
      pill.style.display = "inline-flex";
      const resText = sp.reservedUsdt > 0 ? `<b style="color:#fbbf24;margin-left:5px;">🔒 ${sp.reservedUsdt.toFixed(2)}</b>` : `<b style="color:#34d399;margin-left:5px;">🟢 100% Libre</b>`;
      pill.innerHTML = `<span>${sp.sessionTitle.split(" ")[0]} ${sp.sessionTitle.split(" ")[1] || ""}</span> ${resText}`;
      pill.title = `${sp.sessionTitle}\nReserva: ${sp.reservedUsdt.toFixed(2)} USDT | Disponible: ${sp.spendableUsdt.toFixed(2)} USDT\nFundamento: ${sp.reason}\nRecomendación: ${sp.recommendation}`;
    }
  }

  // ---------- error de autenticación con Binance ----------
  function renderAuthBanner(err) {
    const el = $("auth-banner");
    if (!el) return;
    if (err) {
      setText($("auth-banner-msg"), err);
      setStyle(el, "display", "block");
    } else {
      setStyle(el, "display", "none");
    }
  }

  // ---------- KPIs ----------
  function renderKpis(d) {
    if (d.recoveryTracker) {
      const pill = $("recovery-pill");
      if (pill) {
        const target = d.recoveryTracker.targetUsdt || 1;
        const rec = d.recoveryTracker.recoveredUsdt || 0;
        const pct = Math.min(100, (rec / target) * 100);
        const label = d.recoveryTracker.crisisMode
          ? `🛡️ Recuperación (${d.recoveryTracker.startedLabel || "Hoy"})`
          : "🛡️ Recuperación";
        pill.innerHTML = `${label}: <b>+${rec.toFixed(2)} / ${target.toFixed(2)} USDT</b> (${pct.toFixed(0)}%)`;
      }
      // Actualizar tarjeta KPI "Ganado desde Hoy"
      const earnedEl = $("kpi-crisis-earned-num");
      const tradesEl = $("kpi-crisis-trades");
      const remKpiEl = $("kpi-crisis-remaining");
      if (earnedEl) {
        const rec = d.recoveryTracker.recoveredUsdt || 0;
        earnedEl.textContent = `+$${rec.toFixed(2)}`;
      }
      if (tradesEl) {
        const cnt = d.recoveryTracker.tradesCount || 0;
        tradesEl.textContent = `${cnt} ${cnt === 1 ? "rebote" : "rebotes"}`;
      }
      if (remKpiEl) {
        const rem = d.recoveryTracker.remainingUsdt ?? Math.max(0, (d.recoveryTracker.targetUsdt || 0) - (d.recoveryTracker.recoveredUsdt || 0));
        remKpiEl.textContent = rem <= 0 ? "✅ ¡Deuda 100% cubierta!" : `Faltan $${rem.toFixed(2)} USDT por cubrir`;
      }
    }

    // Actualizar tarjeta KPI "Nivel de Pánico / Cautela (IA)"
    const macro = d.macroNewsState;
    const macroLvlEl = $("kpi-macro-level");
    const macroScoreEl = $("kpi-macro-score");
    const macroSumEl = $("kpi-macro-summary");
    if (macroLvlEl && macro) {
      const lvl = macro.riskLevel || "NORMAL";
      const score = macro.score ?? 0;
      if (lvl === "PANICO_MACRO") {
        macroLvlEl.innerHTML = `<span style="color:#f87171;">🚨 PÁNICO MACRO</span>`;
        if (macroScoreEl) {
          macroScoreEl.textContent = `${score}/100 · BLOQUEADO`;
          macroScoreEl.style.color = "#fca5a5";
          macroScoreEl.style.background = "rgba(239,68,68,0.22)";
        }
      } else if (lvl === "CAUTELA") {
        macroLvlEl.innerHTML = `<span style="color:#fbbf24;">⚠️ CAUTELA</span>`;
        if (macroScoreEl) {
          macroScoreEl.textContent = `${score}/100 · LOTES 50%`;
          macroScoreEl.style.color = "#fde68a";
          macroScoreEl.style.background = "rgba(245,158,11,0.22)";
        }
      } else {
        macroLvlEl.innerHTML = `<span style="color:#34d399;">🟢 NORMAL</span>`;
        if (macroScoreEl) {
          macroScoreEl.textContent = `${score}/100 · ACTIVO`;
          macroScoreEl.style.color = "#6ee7b7";
          macroScoreEl.style.background = "rgba(16,185,129,0.2)";
        }
      }
      if (macroSumEl) {
        const actionTag = macro.blockBuys ? "🛑 Compras bloqueadas" : (macro.lotSizeMultiplier < 1 ? "🛡️ Lotes al 50%" : "✅ Operación normal");
        macroSumEl.textContent = `${actionTag} · ${macro.summary || ""}`.slice(0, 110);
      }
    }
    const pf = d.portfolio;
    if (pf.copRate || pf.copPerUsdt) {
      COP_PER_USDT = pf.copRate || pf.copPerUsdt;
    }
    setText($("kpi-total-usdt-num"), `${fmt(pf.totalEstimatedUsdt)}`);
    setText($("kpi-total-cop"), `≈ ${cop(pf.totalEstimatedCop)} COP (@ ${Math.round(COP_PER_USDT)} Binance)`);

    if (d.accountAvailable) {
      const spotFree = (pf.usdtFree || 0) + (pf.usdtEarn || 0);
      const isFutReal = d.futuresTelemetry?.state?.isSimulated === false;
      const futFree = d.futuresTelemetry?.futuresBalance || pf.usdtFutures || (isFutReal ? (d.futuresTelemetry?.stats?.virtualBalanceUsdt || 14.57) : 0);
      const totalLiquidCash = spotFree + (isFutReal ? futFree : 0);

      setText($("kpi-free-usdt-num"), `$${fmt(totalLiquidCash)}`);
      const breakdownEl = $("kpi-cash-breakdown");
      if (breakdownEl) {
        if (isFutReal) {
          breakdownEl.innerHTML = `Spot: <b>$${fmt(spotFree)}</b> | Futuros (Real): <b style="color:#34d399">$${fmt(futFree)} USDT</b>`;
        } else {
          breakdownEl.innerHTML = `Spot: <b>$${fmt(spotFree)} USDT</b> | Futuros: (Simulado)`;
        }
      }
    }
    const totalLots = pf.totalLotsCount || pf.openPositionsCount || 0;
    setText($("kpi-slots"), `Monedas: ${pf.openPositionsCount} / ${pf.maxSlots || 7} (${totalLots} lotes)`);

    const perf = d.performance;
    if (perf) {
      const s = perf.totalPnlUsdt >= 0 ? "+" : "";
      setText($("kpi-realized-pnl-num"), `${s}${fmt(perf.totalPnlUsdt, 3)}`);
      if (typeof perf.grossWinsUsdt === "number") {
        setText($("kpi-realized-cop"), `Bruto: +$${fmt(perf.grossWinsUsdt, 2)} | Ant: -$${fmt(Math.abs(perf.grossLossesUsdt || 0), 2)} (≈ ${s}$${cop(perf.totalPnlCop)} COP)`);
      } else {
        setText($("kpi-realized-cop"), `≈ ${s}$${cop(perf.totalPnlCop)} COP acumulados`);
      }
      setText($("kpi-winrate"), `${perf.winRate}% Win Rate`);
      setText($("kpi-cycles-num"), `${perf.wins}`);

    // Render Fear & Greed
    const fng = d.marketSentiment;
    if (fng) {
      const fngEl = $("fng-text");
      if (fngEl) fngEl.textContent = `${fng.value} ${fng.classification}`;
      const fngPill = $("fng-pill");
      if (fngPill) {
        fngPill.style.color = fng.value <= 30 ? "#F87171" : fng.value >= 70 ? "#34D399" : "#FBBF24";
      }
    }

    // Render Night Mode Pill
    const nightEl = $("night-pill");
    if (nightEl) nightEl.style.display = d.nightMode ? "inline-flex" : "none";

    // Render Vault Amount
    const vEl = $("vault-amount");
    if (vEl && pf) vEl.textContent = `${fmt(pf.usdtEarn || 0)} USDT`;

    // Render Compound Projections
    const proj = d.projections;
    if (proj) {
      setText($("compound-rate-tag"), `+${fmt(proj.dailyAvgUsdt)} USDT/día prom.`);
      setText($("proj-30d-usdt"), `+${fmt(proj.p30dUsdt)} USDT`);
      setText($("proj-30d-cop"), `≈ +${cop(proj.p30dCop)} COP`);
      setText($("proj-60d-usdt"), `+${fmt(proj.p60dUsdt)} USDT`);
      setText($("proj-60d-cop"), `≈ +${cop(proj.p60dCop)} COP`);
      setText($("proj-90d-usdt"), `+${fmt(proj.p90dUsdt)} USDT`);
      setText($("proj-90d-cop"), `≈ +${cop(proj.p90dCop)} COP`);
    }
      setText($("kpi-cycles-total"), `de ${perf.cyclesCount} ganados`);
      setText($("kpi-losses"), `${perf.losses} operaciones perdidas`);
    }
  }

  // ---------- posiciones (reconciliación por símbolo) ----------
  function createPositionCard(p) {
    const card = document.createElement("div");
    card.className = "position-card";
    const cardKey = p.id || (p.symbol + (p.lotIndex && p.lotIndex > 1 ? "_lot_" + p.lotIndex : ""));
    card.dataset.id = cardKey;
    card.dataset.symbol = p.symbol;
    card.innerHTML = `
      <div class="pos-head">
        <div class="coin-badge">
          <div class="coin-avatar">${p.base.substring(0, 4)}</div>
          <div>
            <div class="coin-name">${p.symbol} <span class="strat-pill logic" style="font-size:9px;margin-left:4px;" data-f="stratbadge"></span></div>
            <div class="coin-qty" data-f="qty"></div>
          </div>
        </div>
        <span data-f="badge" class="trailing-status-pill pill-waiting"></span>
      </div>
      <div class="price-row">
        <div class="price-col"><span>Entrada</span><strong data-f="buy"></strong></div>
        <div class="price-col"><span>Precio actual</span><strong data-f="cur"></strong></div>
        <div class="price-col"><span>Meta (+0.8%)</span><strong data-f="target"></strong></div>
      </div>
      <div class="progress-wrapper">
        <div class="progress-info">
          <span style="color:var(--text-muted)">Progreso hacia la meta</span>
          <span style="font-family:var(--font-mono)" data-f="proginfo"></span>
        </div>
        <div class="progress-track"><div class="progress-fill" data-f="fill" style="width:0%"></div></div>
      </div>

      <!-- Control de Marco de Velas (Timeframe) Dinámico -->
      <div class="pos-timeframe-box">
        <div class="pos-tf-header">
          <span class="pos-tf-title">⏱️ Marco de Velas</span>
          <span class="pos-tf-val" data-f="tfval">--</span>
        </div>
        <div class="pos-tf-sugg" data-f="tfsuggbox">
          <span data-f="tfsuggtext">💡 Viable ahora: --</span>
          <button class="btn-apply-tf-sugg" data-f="btnapplytf">⚡ Usar Sugerido</button>
        </div>
        <div class="pos-tf-pills" data-f="tfpills">
          <button class="tf-pill-btn" data-v="15m">15m</button>
          <button class="tf-pill-btn" data-v="1h">1H</button>
          <button class="tf-pill-btn" data-v="4h">4H</button>
        </div>
      </div>

      <!-- Control de Objetivo Mínimo de Venta (Manual vs Automático Sugerido) -->
      <div class="pos-mingain-box">
        <div class="pos-mingain-header">
          <span class="pos-mingain-title">🎯 Objetivo Mínimo de Venta</span>
          <span class="pos-mingain-val" data-f="mgval">--%</span>
        </div>
        <div style="display:flex; gap:6px; margin:6px 0;">
          <button type="button" class="btn-mg-mode-auto" data-f="btnmgauto" style="flex:1; padding:5px 8px; border-radius:6px; font-size:0.72rem; font-weight:700; cursor:pointer; border:1px solid rgba(59,130,246,0.35); background:rgba(59,130,246,0.12); color:#93c5fd;">🤖 Auto (Sugerido)</button>
          <button type="button" class="btn-mg-mode-manual" data-f="btnmgmanual" style="flex:1; padding:5px 8px; border-radius:6px; font-size:0.72rem; font-weight:700; cursor:pointer; border:1px solid rgba(245,158,11,0.4); background:rgba(245,158,11,0.15); color:#fcd34d;">🔒 Objetivo Manual</button>
        </div>
        <div class="pos-mingain-sugg" data-f="mgsuggbox">
          <span data-f="mgsuggtext">💡 Viable ahora: --%</span>
          <button class="btn-apply-mg-sugg" data-f="btnapplymg">⚡ Usar Sugerido</button>
        </div>
        <div class="pos-mingain-pills" data-f="mgpills">
          <button class="mg-pill-btn" data-v="1.50">+1.5%</button>
          <button class="mg-pill-btn" data-v="2.00">+2.0%</button>
          <button class="mg-pill-btn" data-v="3.00">+3.0%</button>
          <button class="mg-pill-btn" data-v="5.00">+5.0%</button>
          <button class="mg-pill-btn" data-v="8.00">+8.0%</button>
        </div>
        <div style="display:flex; gap:6px; align-items:center; margin-top:6px;">
          <input type="number" step="0.5" min="0.5" max="25" placeholder="Ej: 3.0" class="mg-custom-input" data-f="mginput" style="flex:1; background:rgba(15,23,42,0.85); border:1px solid rgba(255,255,255,0.18); border-radius:6px; color:#f8fafc; padding:5px 8px; font-size:0.78rem; font-weight:700;" />
          <button type="button" class="btn-mg-custom-apply" style="background:linear-gradient(135deg,#f59e0b,#d97706); color:#0f172a; border:none; border-radius:6px; padding:5px 10px; font-size:0.75rem; font-weight:800; cursor:pointer;">✓ Fijar %</button>
        </div>
      </div>

      <!-- Control de Respiro Trailing (Callback) Dinámico -->
      <div class="pos-callback-box">
        <div class="pos-callback-header">
          <span class="pos-callback-title">🎯 Respiro Trailing (Callback Salida)</span>
          <span class="pos-callback-val" data-f="cbval">--%</span>
        </div>
        <div class="pos-callback-sugg" data-f="cbsuggbox">
          <span data-f="cbsuggtext">💡 Viable ahora: --%</span>
          <button class="btn-apply-cb-sugg" data-f="btnapplycb">⚡ Usar Sugerido</button>
        </div>
        <div class="pos-callback-pills" data-f="cbpills">
          <button class="cb-pill-btn" data-v="0.25">0.25%</button>
          <button class="cb-pill-btn" data-v="0.35">0.35%</button>
          <button class="cb-pill-btn" data-v="0.45">0.45%</button>
          <button class="cb-pill-btn" data-v="0.55">0.55%</button>
        </div>
      </div>

      <!-- Botón Asegurar Piso en Pico -->
      <div class="pos-lock-floor-box" data-f="lockfloorbox">
        <div>
          <div style="font-size:11px; font-weight:700; color:var(--accent-green); text-transform:uppercase; letter-spacing:0.5px;">🔒 Asegurar Pico</div>
          <div style="font-size:11px; color:var(--text-muted);" data-f="lockfloordesc">Sin piso amarrado</div>
        </div>
        <button class="btn-lock-floor" data-f="btnlockfloor">
          🔒 Asegurar Pico
        </button>
      </div>

      <!-- Botón Salida Manual (Vender Ahora) -->
      <div class="pos-manual-sell-box" style="margin-top:10px; display:flex; justify-content:space-between; align-items:center; padding:6px 12px; background:rgba(239, 68, 68, 0.06); border:1px solid rgba(239, 68, 68, 0.2); border-radius:8px;">
        <span style="font-size:11px; color:var(--text-muted);">Salida manual</span>
        <button class="btn-manual-sell" data-f="btnmanualsell" style="background:#ef4444; color:#fff; border:none; padding:5px 10px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer;">
          🛑 Vender Ahora
        </button>
      </div>

      <div class="pos-footer">
        <span class="pnl-label">Ganancia flotante</span>
        <div style="text-align:right">
          <div class="pnl-value" data-f="pnl"></div>
          <div class="pnl-cop" data-f="pnlcop"></div>
        </div>
      </div>`;
    card.addEventListener("click", async (e) => {
      const currentP = card._currentPos || p;

      // Click en botones de Timeframe
      const tfPillBtn = e.target.closest(".tf-pill-btn");
      const tfApplyBtn = e.target.closest(".btn-apply-tf-sugg");
      if (tfPillBtn || tfApplyBtn) {
        e.preventDefault();
        e.stopPropagation();
        const targetTf = tfPillBtn ? tfPillBtn.dataset.v : currentP.suggestedTimeframe;
        if (!targetTf) return;
        try {
          const res = await fetch("/api/strategies/timeframe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: currentP.id || currentP.lotId || currentP.symbol,
              symbol: currentP.symbol,
              timeframe: targetTf
            })
          });
          const d = await res.json();
          if (res.ok && d.success) {
            currentP.timeframe = targetTf;
            currentP.isTimeframeOptimal = (String(targetTf).toLowerCase() === String(currentP.suggestedTimeframe || "1h").toLowerCase());
            updatePositionCard(card, currentP);
            if (typeof showToast === "function") showToast(`⏱️ Marco de ${currentP.symbol} fijado en ${targetTf.toUpperCase()}`);
          } else {
            console.error("Error respuesta timeframe:", d);
          }
        } catch(err) {
          console.error("Error setting timeframe:", err);
        }
        return;
      }

      // Click en botón Vender Ahora (Salida Manual con Alerta Estricta si está en pérdida)
      const manualSellBtn = e.target.closest(".btn-manual-sell");
      if (manualSellBtn) {
        const id = currentP.id || currentP.lotId || currentP.symbol;
        const currentGain = currentP.gainPct || 0;
        const pnlVal = currentP.pnlUsdt || 0;

        if (currentGain < 0 || pnlVal < 0) {
          // ALERTA DE SEGURIDAD ESTRICTA: VENTA EN PÉRDIDA
          const alertLossMsg = "⚠️ ALERTA DE SEGURIDAD - VENTA EN PÉRDIDA ⚠️\n\n" +
            "• Moneda: " + currentP.symbol + "\n" +
            "• Pérdida flotante: " + pnlVal.toFixed(2) + " USDT (" + currentGain.toFixed(2) + "%)\n\n" +
            "🛑 El bot tiene estrictamente PROHIBIDO vender a pérdida de forma automática para proteger tu capital.\n\n" +
            "¿Estás absolutamente seguro de que deseas forzar el cierre manual y asumir esta pérdida ahora?";
          
          if (!confirm(alertLossMsg)) return;
          if (!confirm("🚨 ÚLTIMA CONFIRMACIÓN:\n¿Confirmas que deseas ejecutar la venta en PÉRDIDA de " + currentP.symbol + "?")) return;

          try {
            const res = await fetch("/api/positions/manual-sell", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id, allowLoss: true })
            });
            const d = await res.json();
            if (d.success && typeof showToast === "function") {
              showToast("🛑 Venta en pérdida autorizada para " + currentP.symbol);
            }
          } catch(err) {
            console.error("Error ejecutando venta manual:", err);
          }
        } else {
          // Venta en ganancia
          const ok = confirm("🎯 ¿Deseas cerrar la posición de " + currentP.symbol + " en GANANCIA (+" + currentGain.toFixed(2) + "% / +" + pnlVal.toFixed(2) + " USDT) ahora mismo?");
          if (ok) {
            try {
              const res = await fetch("/api/positions/manual-sell", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id, allowLoss: false })
              });
              const d = await res.json();
              if (d.success && typeof showToast === "function") {
                showToast("🚀 Venta de " + currentP.symbol + " enviada.");
              }
            } catch(err) {
              console.error("Error ejecutando venta manual:", err);
            }
          }
        }
        return;
      }

      // Click en botón Asegurar Piso (Acción Rápida en Ganancia)
      const lockFloorBtn = e.target.closest(".btn-lock-floor");
      if (lockFloorBtn) {
        const id = currentP.id || currentP.lotId || currentP.symbol;
        const currentGain = currentP.gainPct || 0;
        const peakGain = currentP.peakGainPct || currentGain;
        // Si ya está en ganancia, sugerir exactamente la ganancia actual en vivo (mínimo 0.30% para cubrir comisiones)
        const suggestedLock = Math.max(0.30, Math.floor(currentGain * 100) / 100);

        const ok = confirm(`🔒 ¿Deseas asegurar la ganancia en +${suggestedLock.toFixed(2)}% para ${currentP.symbol}?\n\n• Ganancia actual en vivo: +${currentGain.toFixed(2)}%\n• Pico alcanzado: +${peakGain.toFixed(2)}%\n\n👉 Si el precio retrocede, venderá asegurando este +${suggestedLock.toFixed(2)}% neto en tu bolsillo.\n👉 Si sigue subiendo, ¡seguirá persiguiendo la cima con Trailing Take Profit!`);

        if (ok) {
          try {
            const res = await fetch("/api/positions/lock-profit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id, symbol: currentP.symbol, targetGainPct: suggestedLock })
            });
            const d = await res.json();
            if (d.success) {
              currentP.lockedFloorGainPct = suggestedLock;
              updatePositionCard(card, currentP);
              if (typeof showToast === "function") showToast(`🔒 Piso de ${currentP.symbol} asegurado en +${suggestedLock.toFixed(2)}%`);
            }
          } catch(err) {
            console.error("Error locking profit floor:", err);
          }
        }
        return;
      }

      // Click en botones de Objetivo Mínimo (Auto / Manual / Presets / Input libre)
      const mgAutoBtn = e.target.closest(".btn-mg-mode-auto");
      const mgManualBtn = e.target.closest(".btn-mg-mode-manual");
      const mgCustomApplyBtn = e.target.closest(".btn-mg-custom-apply");
      const mgPillBtn = e.target.closest(".mg-pill-btn");
      const mgApplyBtn = e.target.closest(".btn-apply-mg-sugg");
      if (mgAutoBtn || mgManualBtn || mgCustomApplyBtn || mgPillBtn || mgApplyBtn) {
        e.preventDefault();
        e.stopPropagation();

        if (mgAutoBtn) {
          try {
            const res = await fetch("/api/strategies/min-gain", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                id: currentP.id || currentP.lotId || currentP.symbol,
                symbol: currentP.symbol,
                mode: "auto",
                minGainPct: null
              })
            });
            const d = await res.json();
            if (res.ok && d.success) {
              const autoVal = currentP.suggestedMinGain || 1.5;
              currentP.minGainPct = autoVal;
              currentP.isCustomMinGain = false;
              currentP.target08 = currentP.buyPrice * (1 + autoVal / 100);
              updatePositionCard(card, currentP);
              if (typeof showToast === "function") showToast(`🤖 ${currentP.symbol} en modo AUTO (rebote sugerido dinámico)`);
            }
          } catch (err) {
            console.error("Error setting auto min-gain:", err);
          }
          return;
        }

        let targetVal = null;
        if (mgPillBtn) {
          targetVal = parseFloat(mgPillBtn.dataset.v);
        } else if (mgApplyBtn) {
          targetVal = currentP.suggestedMinGain;
        } else if (mgCustomApplyBtn || mgManualBtn) {
          const inp = card.querySelector(".mg-custom-input");
          const typed = inp ? parseFloat(inp.value) : NaN;
          targetVal = !isNaN(typed) && typed >= 0.5 ? typed : (currentP.minGainPct || 3.0);
        }
        if (!targetVal || isNaN(targetVal)) return;
        targetVal = Math.max(0.5, Math.min(25.0, targetVal));

        try {
          const res = await fetch("/api/strategies/min-gain", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: currentP.id || currentP.lotId || currentP.symbol,
              symbol: currentP.symbol,
              mode: "manual",
              minGainPct: targetVal
            })
          });
          const d = await res.json();
          if (res.ok && d.success) {
            currentP.minGainPct = targetVal;
            currentP.isCustomMinGain = true;
            currentP.target08 = currentP.buyPrice * (1 + targetVal / 100);
            updatePositionCard(card, currentP);
            if (typeof showToast === "function") showToast(`🔒 Objetivo mínimo de ${currentP.symbol} fijado en +${targetVal.toFixed(2)}% (no venderá antes)`);
          } else {
            console.error("Error respuesta min-gain:", d);
          }
        } catch(err) {
          console.error("Error setting min-gain:", err);
        }
        return;
      }

      // Click en botones de Callback
      const pillBtn = e.target.closest(".cb-pill-btn");
      const applyBtn = e.target.closest(".btn-apply-cb-sugg");
      if (!pillBtn && !applyBtn) return;
      e.preventDefault();
      e.stopPropagation();

      const targetVal = pillBtn ? parseFloat(pillBtn.dataset.v) : currentP.suggestedCallback;
      if (!targetVal || isNaN(targetVal)) return;

      try {
        const res = await fetch("/api/strategies/callback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: currentP.id || currentP.lotId || currentP.symbol,
            symbol: currentP.symbol,
            callbackPct: targetVal
          })
        });
        const d = await res.json();
        if (res.ok && d.success) {
          currentP.callbackPct = targetVal;
          currentP.isCustomCallback = true;
          if (currentP.highestPrice) {
            currentP.stopPrice = currentP.highestPrice * (1 - targetVal / 100);
          }
          updatePositionCard(card, currentP);
          if (typeof showToast === "function") showToast(`🎯 Callback de ${currentP.symbol} fijado en ${targetVal.toFixed(2)}%`);
        } else {
          console.error("Error respuesta callback:", d);
        }
      } catch(err) {
        console.error("Error setting callback:", err);
      }
    });

    return card;
  }

  function updatePositionCard(card, p) {
    card._currentPos = p;
    const f = (k) => card.querySelector(`[data-f="${k}"]`);
    
    // Regla estricta de color:
    // Si pnlUsdt < -0.00001 o gainPct < -0.01 -> ES PÉRDIDA (ROJO)
    // Si pnlUsdt > 0.00001 o gainPct > 0.01 -> ES GANANCIA (VERDE)
    // De lo contrario -> NEUTRAL
    const isLoss = (p.pnlUsdt < -0.00001) || (p.gainPct < -0.01);
    const isGain = (p.pnlUsdt > 0.00001) || (p.gainPct > 0.01);

    const stratName = (p.isManual || p.strategy === "manual") ? "👤 Manual" : (p.strategy === "centinela_alpha" ? "🤖 Alpha (20%)" : (p.lotIndex > 1 ? `🛡️ Lote #${p.lotIndex}` : "🏹 Lote 1"));
    setText(f("stratbadge"), stratName);
    setText(f("qty"), `${fmt(p.qty)} ${p.base} • Invertido: ${fmt(p.investedUsdt)} USDT`);
    setText(f("buy"), `${fmt(p.buyPrice)}`);
    setText(f("cur"), `${fmt(p.curPrice)}`);
    setStyle(f("cur"), "color", isGain ? "var(--accent-green)" : (isLoss ? "var(--accent-rose)" : "var(--text-main)"));
    setText(f("target"), `${fmt(p.target08)}`);

    const badge = f("badge");
    const mgVal = p.minGainPct || 0.80;
    if (p.activated) {
      setClass(badge, "trailing-status-pill pill-active");
      setText(badge, "🚀 Trailing activo");
    } else {
      setClass(badge, "trailing-status-pill pill-waiting");
      setText(badge, `⏳ Esperando +${mgVal.toFixed(1)}%`);
    }

    const fill = f("fill");
    setStyle(fill, "width", `${Math.max(2, Math.min(100, p.progressPct)).toFixed(1)}%`);
    setClass(fill, "progress-fill" + (p.activated ? " trailing-mode" : ""));

    if (p.activated) {
      setText(f("proginfo"), `Pico ${fmt(p.highestPrice)} (+${p.peakGainPct.toFixed(2)}%) • Salida ${fmt(p.stopPrice)}`);
    } else {
      const falta = ((p.target08 - p.curPrice) / p.curPrice) * 100;
      setText(f("proginfo"), falta > 0 ? `Falta +${falta.toFixed(2)}%` : "Meta alcanzada");
    }

    // Formateo limpio blindado contra '+-'
    let pnlStr = fmt(p.pnlUsdt);
    if (isGain && !pnlStr.startsWith("+")) pnlStr = "+" + pnlStr;
    pnlStr = pnlStr.replace("+-", "-").replace("-+", "-");

    let pctStr = p.gainPct.toFixed(2);
    if (isGain && !pctStr.startsWith("+")) pctStr = "+" + pctStr;
    pctStr = pctStr.replace("+-", "-").replace("-+", "-");

    const pnl = f("pnl");
    setClass(pnl, "pnl-value " + (isGain ? "pos-profit" : (isLoss ? "pos-loss" : "")));
    setText(pnl, `${pnlStr} USDT (${pctStr}%)`);

    let copStr = cop(p.pnlCop);
    if (isGain) copStr = "+" + copStr;
    else if (isLoss && !copStr.startsWith("-")) copStr = "-" + copStr;
    copStr = copStr.replace("+-", "-").replace("-+", "-");
    setText(f("pnlcop"), `≈ ${copStr} COP`);

    // Regla de Visibilidad del Botón Asegurar Piso:
    // "si esta en negativo el boton no debe salir, es visible si es positivo"
    const lockBox = card.querySelector(".pos-lock-floor-box") || f("lockfloorbox");
    const gPct = typeof p.gainPct === "number" ? p.gainPct : 0;
    const pUsdt = typeof p.pnlUsdt === "number" ? p.pnlUsdt : 0;
    
    // POSITIVO: solo si la ganancia es mayor a +0.05% o PnL > $0.005
    const isStrictlyPositive = (gPct > 0.05) || (pUsdt > 0.005);

    if (lockBox) {
      if (!isStrictlyPositive) {
        // En negativo o breakeven: OCULTAR TOTALMENTE
        lockBox.classList.remove("is-positive");
        lockBox.style.setProperty("display", "none", "important");
      } else {
        // En positivo: MOSTRAR SIEMPRE
        lockBox.classList.add("is-positive");
        lockBox.style.setProperty("display", "flex", "important");

        const curGStr = "+" + gPct.toFixed(2) + "%";
        const hasFloor = p.lockedFloorGainPct && p.lockedFloorGainPct > 0;

        const descEl = f("lockfloordesc");
        const btnEl = f("btnlockfloor");

        if (hasFloor) {
          if (descEl) {
            descEl.textContent = "🛡️ Piso asegurado: +" + p.lockedFloorGainPct.toFixed(2) + "%";
            descEl.style.color = "var(--accent-green)";
          }
          if (btnEl) {
            if (gPct > p.lockedFloorGainPct) {
              btnEl.textContent = "🚀 Elevar Piso a " + curGStr;
              btnEl.title = "Piso actual +" + p.lockedFloorGainPct.toFixed(2) + "%. Pulsa para elevarlo a " + curGStr;
            } else {
              btnEl.textContent = "🔒 Modificar (+" + p.lockedFloorGainPct.toFixed(2) + "%)";
              btnEl.title = "Pulsa para ajustar el piso asegurado";
            }
            btnEl.style.background = "linear-gradient(135deg, #059669, #047857)";
          }
        } else {
          if (descEl) {
            descEl.textContent = "Ganancia actual: " + curGStr + " (Sin piso amarrado)";
            descEl.style.color = "var(--accent-green)";
          }
          if (btnEl) {
            btnEl.textContent = "🔒 Asegurar Pico (" + curGStr + ")";
            btnEl.title = "Pulsa para asegurar inmediatamente esta ganancia de " + curGStr + " sin esperar";
            btnEl.style.background = "linear-gradient(135deg, #10b981, #059669)";
          }
        }
      }
    }

    // Timeframe Dinámico y Sugerencia Centinela
    const tfVal = (p.timeframe || "1h").toLowerCase();
    const suggTf = (p.suggestedTimeframe || "1h").toLowerCase();
    const suggTfReason = p.suggestedTimeframeReason || "Velocidad analizada";

    setText(f("tfval"), `${tfVal.toUpperCase()} ${p.isTimeframeOptimal ? "(Óptimo)" : "(Personalizado)"}`);
    const tfSuggEl = f("tfsuggtext");
    if (tfSuggEl) {
      tfSuggEl.innerHTML = `💡 Viable ahora: <b>${suggTf.toUpperCase()}</b> <span style="opacity:0.8;font-size:10px;">(${suggTfReason})</span>`;
    }

    const btnApplyTf = f("btnapplytf");
    if (btnApplyTf) {
      if (tfVal === suggTf) {
        btnApplyTf.disabled = true;
        btnApplyTf.textContent = "✓ Óptimo";
        btnApplyTf.style.opacity = "0.5";
        btnApplyTf.style.pointerEvents = "none";
      } else {
        btnApplyTf.disabled = false;
        btnApplyTf.textContent = `⚡ Usar ${suggTf.toUpperCase()}`;
        btnApplyTf.style.opacity = "1";
        btnApplyTf.style.pointerEvents = "auto";
      }
    }

    card.querySelectorAll(".tf-pill-btn").forEach((btn) => {
      const v = btn.dataset.v.toLowerCase();
      if (v === tfVal) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });

    // Rebote Mínimo Dinámico y Sugerencia
    const curMgVal = p.minGainPct || 0.80;
    setText(f("mgval"), `+${curMgVal.toFixed(2)}% ${p.isCustomMinGain ? "(Manual)" : "(Auto)"}`);

    const suggMg = p.suggestedMinGain || 1.20;
    const reasonMg = p.suggestedMinGainReason || "Volatilidad analizada";
    const suggMgEl = f("mgsuggtext");
    if (suggMgEl) {
      suggMgEl.innerHTML = `💡 Viable ahora: <b>+${suggMg.toFixed(2)}%</b> <span style="opacity:0.8;font-size:10px;">(${reasonMg})</span>`;
    }

    const btnApplyMg = f("btnapplymg");
    if (btnApplyMg) {
      if (Math.abs(curMgVal - suggMg) < 0.05) {
        btnApplyMg.disabled = true;
        btnApplyMg.textContent = "✓ Calibrado";
        btnApplyMg.style.opacity = "0.5";
        btnApplyMg.style.pointerEvents = "none";
      } else {
        btnApplyMg.disabled = false;
        btnApplyMg.textContent = `⚡ Usar +${suggMg.toFixed(2)}%`;
        btnApplyMg.style.opacity = "1";
        btnApplyMg.style.pointerEvents = "auto";
      }
    }

    card.querySelectorAll(".mg-pill-btn").forEach((btn) => {
      const v = parseFloat(btn.dataset.v);
      if (p.isCustomMinGain && Math.abs(v - curMgVal) < 0.05) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });

    const btnMgAuto = f("btnmgauto");
    const btnMgManual = f("btnmgmanual");
    if (btnMgAuto && btnMgManual) {
      if (p.isCustomMinGain) {
        btnMgManual.style.background = "rgba(245,158,11,0.32)";
        btnMgManual.style.borderColor = "#f59e0b";
        btnMgManual.style.color = "#fef3c7";
        btnMgAuto.style.background = "rgba(255,255,255,0.04)";
        btnMgAuto.style.borderColor = "rgba(255,255,255,0.12)";
        btnMgAuto.style.color = "#94a3b8";
      } else {
        btnMgAuto.style.background = "rgba(59,130,246,0.32)";
        btnMgAuto.style.borderColor = "#3b82f6";
        btnMgAuto.style.color = "#dbeafe";
        btnMgManual.style.background = "rgba(255,255,255,0.04)";
        btnMgManual.style.borderColor = "rgba(255,255,255,0.12)";
        btnMgManual.style.color = "#94a3b8";
      }
    }
    const mgInput = f("mginput");
    if (mgInput && document.activeElement !== mgInput && p.isCustomMinGain) {
      mgInput.placeholder = `Activo: ${curMgVal.toFixed(1)}%`;
    }

    // Callback Dinámico y Sugerencia Centinela
    const cbVal = p.callbackPct || 0.35;
    setText(f("cbval"), `${cbVal.toFixed(2)}% ${p.isCustomCallback ? "(Manual)" : "(Auto)"}`);

    const sugg = p.suggestedCallback || 0.35;
    const reason = p.suggestedReason || "Volatilidad analizada";
    const suggEl = f("cbsuggtext");
    if (suggEl) {
      suggEl.innerHTML = `💡 Viable ahora: <b>${sugg.toFixed(2)}%</b> <span style="opacity:0.8;font-size:10px;">(${reason})</span>`;
    }

    const btnApply = f("btnapplycb");
    if (btnApply) {
      if (Math.abs(cbVal - sugg) < 0.01) {
        btnApply.disabled = true;
        btnApply.textContent = "✓ Calibrado";
        btnApply.style.opacity = "0.5";
        btnApply.style.pointerEvents = "none";
      } else {
        btnApply.disabled = false;
        btnApply.textContent = `⚡ Usar ${sugg.toFixed(2)}%`;
        btnApply.style.opacity = "1";
        btnApply.style.pointerEvents = "auto";
      }
    }

    card.querySelectorAll(".cb-pill-btn").forEach((btn) => {
      const v = parseFloat(btn.dataset.v);
      if (Math.abs(v - cbVal) < 0.02) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });
  }

  let lastCoinToggleSig = "";
  function renderCoinBuyToggles(d) {
    const container = $("coin-buy-toggles-list");
    const countEl = $("coin-toggles-count");
    if (!container) return;
    const allCoins = Array.isArray(d.watchlistSymbols) && d.watchlistSymbols.length > 0
      ? d.watchlistSymbols
      : ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "AVAXUSDT", "NEARUSDT", "SUIUSDT", "PEPEUSDT", "DOGEUSDT"];
    const disabledSet = new Set(Array.isArray(d.disabledBuySymbols) ? d.disabledBuySymbols : []);
    const sig = allCoins.join(",") + "|" + Array.from(disabledSet).sort().join(",");
    if (sig === lastCoinToggleSig) return;
    lastCoinToggleSig = sig;

    const enabledCount = allCoins.filter((s) => !disabledSet.has(s)).length;
    if (countEl) {
      countEl.textContent = `${enabledCount}/${allCoins.length} activas`;
    }

    container.innerHTML = "";
    allCoins.forEach((sym) => {
      const isEnabled = !disabledSet.has(sym);
      const shortName = sym.replace("USDT", "");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.sym = sym;
      btn.style.cssText = isEnabled
        ? "padding:6px 12px; border-radius:8px; font-size:0.78rem; font-weight:700; cursor:pointer; border:1px solid rgba(16,185,129,0.45); background:rgba(16,185,129,0.16); color:#6ee7b7; transition:all 0.15s;"
        : "padding:6px 12px; border-radius:8px; font-size:0.78rem; font-weight:700; cursor:pointer; border:1px solid rgba(239,68,68,0.45); background:rgba(239,68,68,0.14); color:#fca5a5; opacity:0.85; transition:all 0.15s;";
      btn.textContent = isEnabled ? `✅ ${shortName}` : `⛔ ${shortName} (Solo venta)`;
      btn.title = isEnabled
        ? `Click para PAUSAR futuras compras de ${shortName}`
        : `Click para REACTIVAR futuras compras de ${shortName}`;
      btn.addEventListener("click", async () => {
        const nextEnabled = !isEnabled;
        btn.disabled = true;
        btn.style.opacity = "0.5";
        try {
          const res = await fetch("/api/strategies/coin-toggle", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ symbol: sym, enabled: nextEnabled })
          });
          const resp = await res.json();
          if (res.ok && resp.success) {
            lastCoinToggleSig = "";
            d.disabledBuySymbols = resp.disabledBuySymbols || [];
            renderCoinBuyToggles(d);
            if (typeof showToast === "function") {
              showToast(nextEnabled
                ? `✅ ${shortName} reactivada para futuras compras`
                : `⛔ ${shortName} pausada para futuras compras (las abiertas siguen vendiéndose)`);
            }
          }
        } catch (err) {
          console.error("Error toggling coin:", err);
        } finally {
          btn.disabled = false;
        }
      });
      container.appendChild(btn);
    });
  }

  function renderShadowCaptures(d) {
    const box = $("shadow-captures-box");
    const listEl = $("shadow-captures-list");
    const countEl = $("shadow-captures-count");
    if (!box || !listEl) return;
    box.style.display = "block";
    const caps = Array.isArray(d.shadowCaptures) ? d.shadowCaptures : [];
    if (caps.length === 0) {
      if (countEl) {
        countEl.textContent = "🟢 ACTIVO · Escaneando (0 en espera)";
        countEl.style.color = "#34d399";
      }
      listEl.innerHTML = `<div style="font-size:0.76rem; color:#94a3b8;">🛡️ Seguro Doble Dinámico activo y vigilando tu watchlist. Apenas una moneda dé señal, aparecerá aquí con su precio de captura, caída requerida y progreso del doble seguro.</div>`;
      return;
    }
    if (countEl) {
      countEl.textContent = `📸 ${caps.length} en Captura Virtual`;
      countEl.style.color = "#ddd6fe";
    }
    listEl.innerHTML = caps.map((c) => {
      const shortSym = (c.symbol || "").replace("USDT", "");
      const capP = Number(c.capturePrice || 0);
      const lowP = Number(c.lowestPrice || capP);
      const curP = Number(c.curPrice || capP);
      const liveDropPct = capP > 0 ? ((curP - capP) / capP) * 100 : 0;
      const maxDropPct = capP > 0 ? ((lowP - capP) / capP) * 100 : 0;
      const reqDrop = Number(c.requiredDropPct || 2.0);
      const progressPct = Math.min(100, Math.max(0, (Math.abs(Math.min(0, maxDropPct)) / reqDrop) * 100));
      const statusHtml = c.dropReached
        ? `<span style="color:#34d399; font-weight:700;">✅ Seguro 1 cumplido (${maxDropPct.toFixed(2)}%) · Esperando rebote +${Number(c.requiredBouncePct || 0.4).toFixed(2)}% + 2 velas verdes</span>`
        : `<span style="color:#fcd34d; font-weight:700;">📉 Desde seguro: ${liveDropPct >= 0 ? "+" : ""}${liveDropPct.toFixed(2)}% (máx caída ${maxDropPct.toFixed(2)}% / Meta: -${reqDrop.toFixed(2)}%)</span>`;
      return `<div style="background:rgba(15,23,42,0.82); border:1px solid rgba(139,92,246,0.4); border-radius:8px; padding:10px 12px; font-size:0.78rem; color:#e2e8f0; min-width:255px; flex:1;">
        <div style="display:flex; justify-content:space-between; align-items:center; font-weight:700; margin-bottom:4px;">
          <span>🛡️ ASEGURADA: ${shortSym}</span>
          <button type="button" onclick="window.openManualBuyModal('${c.symbol}', ${curP}, 0, ${Math.abs(Math.min(0, liveDropPct)).toFixed(2)})" style="background:linear-gradient(135deg,#10b981,#059669); color:#fff; border:none; border-radius:6px; padding:3px 9px; font-size:0.72rem; font-weight:800; cursor:pointer;">🛒 Comprar</button>
        </div>
        <div style="font-size:0.73rem; color:#94a3b8; margin-bottom:4px;">Seguro inicial: <b>$${capP}</b> · Vivo: <b>$${curP}</b> · Piso: <b>$${lowP}</b></div>
        <div style="height:5px; background:rgba(148,163,184,0.2); border-radius:999px; overflow:hidden; margin-bottom:5px;">
          <div style="height:100%; width:${progressPct.toFixed(0)}%; background:${c.dropReached ? "#34d399" : "#a78bfa"};"></div>
        </div>
        <div style="font-size:0.73rem;">${statusHtml}</div>
      </div>`;
    }).join("");
  }

  function renderLossRecoveryMemory(d) {
    const box = $("sl-recovery-box");
    const listEl = $("sl-recovery-list");
    const countEl = $("sl-recovery-count");
    if (!box || !listEl) return;
    const items = Array.isArray(d.lossRecoveryMemory) ? d.lossRecoveryMemory : [];
    if (items.length === 0) {
      box.style.display = "none";
      return;
    }
    box.style.display = "block";
    if (countEl) countEl.textContent = `🛑 ${items.length} Post-SL`;
    listEl.innerHTML = items.map((m) => {
      const shortSym = (m.symbol || "").replace("USDT", "");
      const exitP = Number(m.exitPrice || 0);
      const curP = Number(m.curPrice || exitP);
      const chgSl = Number(m.changeFromSlPct ?? (exitP > 0 ? ((curP - exitP) / exitP) * 100 : 0));
      const isLower = chgSl < 0;
      const chgColor = isLower ? "#34d399" : "#fbbf24";
      const chgText = isLower
        ? `📉 Bajó ${chgSl.toFixed(2)}% adicional desde SL (más barata)`
        : `📈 Subió +${chgSl.toFixed(2)}% desde SL (rebotando)`;
      const capUsdt = Number(m.capitalUsdt || 0);
      const lossPct = Number(m.lossPct || 0);
      const lossUsdt = Number(m.lossUsdt || 0);
      return `<div style="background:rgba(15,23,42,0.88); border:1px solid rgba(248,113,113,0.45); border-radius:8px; padding:10px 12px; font-size:0.78rem; color:#e2e8f0; min-width:265px; flex:1;">
        <div style="display:flex; justify-content:space-between; align-items:center; font-weight:800; margin-bottom:5px; gap:6px;">
          <span style="color:#fecaca;">🛑 SL EN ${shortSym} (-${lossPct.toFixed(2)}% / -$${lossUsdt.toFixed(2)})</span>
          <button type="button" onclick="window.openManualBuyModal('${m.symbol}', ${curP}, 50, ${Math.abs(Math.min(0, chgSl)).toFixed(2)})" style="background:linear-gradient(135deg,#f59e0b,#d97706); color:#fff; border:none; border-radius:6px; padding:4px 9px; font-size:0.72rem; font-weight:800; cursor:pointer; white-space:nowrap;">🛒 Recomprar</button>
        </div>
        <div style="font-size:0.73rem; color:#94a3b8; margin-bottom:4px;">Precio SL: <b>$${exitP}</b> · Vivo: <b>$${curP}</b> · Capital: <b>$${capUsdt.toFixed(2)}</b></div>
        <div style="font-size:0.74rem; font-weight:700; color:${chgColor};">${chgText}</div>
      </div>`;
    }).join("");
  }

  function renderPositions(list) {
    window.latestPositions = list || [];
    const box = $("positions-container");
    const empty = $("positions-empty");
    setText($("active-positions-count"), `${list.length} lote(s) activo(s)`);

    if (!list || list.length === 0) {
      box.innerHTML = "";
      setStyle(empty, "display", "block");
      return;
    }

    const existing = new Map();
    box.querySelectorAll(".position-card").forEach((c) => {
      const key = c.dataset.id;
      if (key && !existing.has(key)) {
        existing.set(key, c);
      } else {
        c.remove(); // Eliminar de inmediato tarjetas duplicadas de ciclos anteriores
      }
    });

    list.forEach((p) => {
      const cardKey = p.id || (p.symbol + (p.lotIndex && p.lotIndex > 1 ? "_lot_" + p.lotIndex : ""));
      let card = existing.get(cardKey);
      if (!card) {
        card = createPositionCard(p);
        box.appendChild(card);
      }
      updatePositionCard(card, p);
      existing.delete(cardKey);
    });

    existing.forEach((card) => card.remove());
    setStyle(empty, "display", "none");
  }

  // ---------- MONITOR DE CAÍDA VS. CIERRE DEL VIERNES (BENCHMARK FIN DE SEMANA) ----------
  function renderFridayBenchmark(bench) {
    const box = $("friday-benchmark-box");
    const container = $("friday-benchmark-cards");
    const vedaPill = $("friday-benchmark-veda-pill");
    const badge = $("friday-benchmark-badge");
    if (!box || !container) return;

    // Visible SOLO sábados y domingos (hora Colombia). Días de semana oculto.
    const coWeekday = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Bogota",
      weekday: "short",
    }).format(new Date());
    const isWeekendCol = coWeekday === "Sat" || coWeekday === "Sun";
    if (!isWeekendCol) {
      box.style.display = "none";
      return;
    }
    box.style.display = "block";

    if (!bench || !bench.items || bench.items.length === 0) {
      // Fallback a currentRangesData si aún no cargó el bloque
      if (currentRangesData && Object.keys(currentRangesData).length > 0) {
        const fallbackItems = Object.keys(currentRangesData).map(sym => {
          const r = currentRangesData[sym];
          const curP = r.curPrice || 0;
          const anchor = r.fridayAnchorPrice || r.effectiveTecho || curP;
          const drop = anchor > 0 && curP > 0 ? Math.max(0, ((anchor - curP) / anchor) * 100) : 0;
          const minDrop = r.minRequiredDropPct || 2.0;
          return {
            symbol: sym,
            curPrice: curP,
            fridayAnchorPrice: anchor,
            fridayDropPct: Number(drop.toFixed(2)),
            minRequiredDropPct: minDrop,
            qualifiesDrop: drop >= minDrop,
            dynamicBouncePct: r.dynamicBounceTriggerPct || 0.35,
            piso: r.effectivePiso,
            techo: r.effectiveTecho,
            weekendRegime: r.weekendRegime
          };
        });
        bench = { isVeda: true, vedaLabel: "🛑 Veda de Compras Activa (Fin de Semana)", items: fallbackItems };
      } else {
        container.innerHTML = `<div style="padding:20px; text-align:center; color:#94a3b8; font-size:12px; grid-column:1/-1;">⏳ Sincronizando benchmark del cierre del viernes...</div>`;
        return;
      }
    }

    if (vedaPill) {
      if (bench.isVeda) {
        vedaPill.className = "semaforo-pill red";
        vedaPill.textContent = "🛑 Veda Activa (Compras Bloqueadas)";
      } else {
        vedaPill.className = "semaforo-pill green";
        vedaPill.textContent = "🟢 Cacería de Suelo Abierta";
      }
    }

    if (badge) {
      if (bench.isVeda) {
        badge.textContent = "⏱️ Desbloquea: Sábado 02:00 AM COT";
        badge.style.color = "#f87171";
        badge.style.borderColor = "rgba(239,68,68,0.3)";
        badge.style.background = "rgba(239,68,68,0.15)";
      } else {
        badge.textContent = "⚡ Ventana de Entrada Activa";
        badge.style.color = "#34d399";
        badge.style.borderColor = "rgba(16,185,129,0.3)";
        badge.style.background = "rgba(16,185,129,0.15)";
      }
    }

    container.innerHTML = bench.items.map(item => {
      const cleanSym = item.symbol.replace("USDT", "");
      const dropPct = item.fridayDropPct || 0;
      const minDrop = item.minRequiredDropPct || 2.0;
      const qualifies = dropPct >= minDrop;
      const isDeep = dropPct >= (minDrop * 1.85);

      const progress = Math.min(100, Math.max(0, (dropPct / minDrop) * 100));

      const statusColor = isDeep ? "#38bdf8" : (qualifies ? "#34d399" : "#f87171");
      const statusText = isDeep 
        ? "⚡ CAÍDA PROFUNDA (EMBOSCADA)" 
        : (qualifies ? "🟢 CALIFICA PARA CACERÍA" : "🔴 CAÍDA INSUFICIENTE (ESPERANDO PISO)");

      return `
        <div style="background:rgba(15,23,42,0.92); border:1px solid ${qualifies ? 'rgba(52,211,153,0.4)' : 'rgba(255,255,255,0.08)'}; border-radius:10px; padding:13px; display:flex; flex-direction:column; gap:8px; box-shadow:0 4px 14px rgba(0,0,0,0.35);">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:16px;">📉</span>
              <strong style="font-size:14px; color:#f8fafc;">${cleanSym} <span style="font-size:11px; color:#94a3b8; font-weight:normal;">/USDT</span></strong>
            </div>
            <span style="font-size:10px; font-weight:800; color:${statusColor}; background:rgba(0,0,0,0.4); padding:3px 8px; border-radius:6px; border:1px solid ${statusColor}55;">
              ${statusText}
            </span>
          </div>

          <!-- Barra de retroceso vs caída exigida -->
          <div>
            <div style="display:flex; justify-content:space-between; font-size:10px; color:#94a3b8; margin-bottom:3px;">
              <span>Caída vs. Ancla Viernes</span>
              <strong style="color:${dropPct > 0 ? '#f87171' : '#94a3b8'};">-${dropPct.toFixed(2)}% (Mín: -${minDrop.toFixed(2)}%)</strong>
            </div>
            <div style="height:6px; background:rgba(255,255,255,0.08); border-radius:3px; overflow:hidden;">
              <div style="width:${progress}%; height:100%; background:${qualifies ? 'linear-gradient(90deg, #f59e0b, #10b981)' : '#ef4444'}; transition:width 0.4s ease;"></div>
            </div>
          </div>

          <!-- Precios clave -->
          <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:6px; font-size:11px; background:rgba(0,0,0,0.35); padding:6px 8px; border-radius:8px; border:1px solid rgba(255,255,255,0.05); text-align:center;">
            <div>
              <span style="color:#64748b; display:block; font-size:9px; text-transform:uppercase;">Ancla Viernes</span>
              <b style="color:#cbd5e1;">$${fmt(item.fridayAnchorPrice)}</b>
            </div>
            <div>
              <span style="color:#64748b; display:block; font-size:9px; text-transform:uppercase;">Actual</span>
              <b style="color:#38bdf8;">$${fmt(item.curPrice)}</b>
            </div>
            <div>
              <span style="color:#64748b; display:block; font-size:9px; text-transform:uppercase;">Gatillo Rebote</span>
              <b style="color:#34d399;">+${(item.dynamicBouncePct || 0.35).toFixed(2)}%</b>
            </div>
          </div>
        </div>
      `;
    }).join("");
  }

  // ---------- radar (reconciliación por símbolo + semáforo en vivo) ----------
  function renderRadar(list) {
    const tbody = $("radar-tbody");
    const existing = new Map();
    tbody.querySelectorAll("tr").forEach((r) => existing.set(r.dataset.symbol, r));

    const huntingCoins = (list || []).filter((r) => r.isHunting && r.huntingData);
    const liveBox = $("caceria-live-box");
    const liveCards = $("caceria-live-cards");
    const liveBadge = $("caceria-live-badge");

    if (liveBox && liveCards) {
      liveBox.style.display = "block";
      if (huntingCoins.length > 0) {
        if (liveBadge) {
          liveBadge.textContent = `🎯 ${huntingCoins.length} cazando piso`;
          liveBadge.style.color = "#34d399";
          liveBadge.style.borderColor = "rgba(16,185,129,0.3)";
          liveBadge.style.background = "rgba(16,185,129,0.18)";
        }
        liveCards.innerHTML = huntingCoins.map((r) => {
          const h = r.huntingData;
          const scoreColor = h.score >= 5 ? "#10b981" : (h.score >= 3 ? "#fbbf24" : "#f87171");
          const pctProgress = (h.score / 5) * 100;
          
          // Detect missing requirements for tactical label
          const missing = [];
          if (h.bounceStatus !== "green") missing.push(`Rebote (${(h.bouncePct || 0).toFixed(2)}% / +${(h.reqBouncePct || 0.35).toFixed(2)}%)`);
          if (h.candleStatus !== "green") missing.push("Vela 5m verde");
          if (h.cvdStatus !== "green") missing.push(`CVD ballenas (${(h.cvdRatio || 50).toFixed(0)}% / 50%)`);
          if (h.obiStatus !== "green") missing.push(`Libro Depth (${(h.obiRatio || 50).toFixed(0)}% / 42%)`);
          if (h.btcStatus !== "green") missing.push(`BTC ${h.btcDesc}`);

          return `<div style="background:rgba(15,23,42,0.92); border:1px solid ${h.score === 5 ? 'rgba(16,185,129,0.5)' : 'rgba(255,255,255,0.1)'}; border-radius:10px; padding:14px; display:flex; flex-direction:column; gap:10px; box-shadow:0 4px 14px rgba(0,0,0,0.35);">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <div style="display:flex; align-items:center; gap:8px;">
                <span style="font-size:18px;">🎯</span>
                <strong style="font-size:15px; color:#f8fafc; letter-spacing:0.02em;">${r.symbol.replace("USDT", "")} <span style="font-size:11px; color:#94a3b8; font-weight:normal;">/USDT</span></strong>
              </div>
              <span style="font-size:11px; font-weight:800; color:${scoreColor}; background:rgba(0,0,0,0.45); padding:3px 8px; border-radius:6px; border:1px solid ${scoreColor}55;">
                ${h.score}/5 Listo ${h.score === 5 ? '⚡ DISPARO' : ''}
              </span>
            </div>

            <!-- Barra de progreso visual -->
            <div style="height:6px; background:rgba(255,255,255,0.08); border-radius:3px; overflow:hidden;">
              <div style="width:${pctProgress}%; height:100%; background:linear-gradient(90deg, #f87171, #fbbf24, #34d399); transition:width 0.4s ease;"></div>
            </div>

            <!-- Precios clave -->
            <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:6px; font-size:11px; background:rgba(0,0,0,0.35); padding:8px 10px; border-radius:8px; border:1px solid rgba(255,255,255,0.05);">
              <div><span style="color:#64748b; display:block; font-size:10px;">PISO MÍN</span><b style="color:#e2e8f0;">$${fmt(r.lowestPrice)}</b></div>
              <div><span style="color:#64748b; display:block; font-size:10px;">ACTUAL</span><b style="color:#38bdf8;">$${fmt(r.curPrice)}</b></div>
              <div><span style="color:#64748b; display:block; font-size:10px;">DISPARO</span><b style="color:#34d399;">$${fmt(h.triggerPrice)}</b></div>
            </div>

            <!-- Semáforo de 5 Requisitos Institucionales -->
            <div style="display:flex; flex-direction:column; gap:5px;">
              <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.02); padding:4px 8px; border-radius:5px;">
                <span style="font-size:11px; color:#cbd5e1;">1. Rebote Suelo (+${(h.reqBouncePct || 0.35).toFixed(2)}%)</span>
                <span class="semaforo-pill ${h.bounceStatus}">
                  ${h.bounceStatus === 'green' ? '🟢 Cumplido' : (h.bounceStatus === 'orange' ? '🟠 En camino' : '🔴 En el suelo')} (+${(h.bouncePct || 0).toFixed(2)}%)
                </span>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.02); padding:4px 8px; border-radius:5px;">
                <span style="font-size:11px; color:#cbd5e1;">2. Vela 5m (Absorción)</span>
                <span class="semaforo-pill ${h.candleStatus}">
                  ${h.candleStatus === 'green' ? '🟢 Verde ▲' : (h.candleStatus === 'orange' ? '🟠 Doji ▬' : '🔴 Roja ▼')}
                </span>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.02); padding:4px 8px; border-radius:5px;">
                <span style="font-size:11px; color:#cbd5e1;">3. CVD Ballenas (≥ 50%)</span>
                <span class="semaforo-pill ${h.cvdStatus}">
                  ${h.cvdStatus === 'green' ? '🟢 Compras' : (h.cvdStatus === 'orange' ? '🟠 Neutral' : '🔴 Ventas')} ${(h.cvdRatio || 50).toFixed(0)}%
                </span>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.02); padding:4px 8px; border-radius:5px;">
                <span style="font-size:11px; color:#cbd5e1;">4. Libro Profundidad (≥ 42%)</span>
                <span class="semaforo-pill ${h.obiStatus}">
                  ${h.obiStatus === 'green' ? '🟢 Camino Libre' : (h.obiStatus === 'orange' ? '🟠 Equilibrado' : '🔴 Muro Venta')} ${(h.obiRatio || 50).toFixed(0)}%
                </span>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.02); padding:4px 8px; border-radius:5px;">
                <span style="font-size:11px; color:#cbd5e1;">5. Filtro Bitcoin</span>
                <span class="semaforo-pill ${h.btcStatus}">
                  ${h.btcStatus === 'green' ? '🟢 Estable' : (h.btcStatus === 'orange' ? '🟠 Corrección' : '🔴 En caída')} (${h.btcDesc})
                </span>
              </div>
            </div>

            <!-- Resumen táctico -->
            <div style="font-size:10px; color:${missing.length === 0 ? '#34d399' : '#94a3b8'}; background:rgba(0,0,0,0.25); padding:6px 8px; border-radius:6px; border-left:3px solid ${scoreColor};">
              ${missing.length === 0 
                ? '⚡ <b>¡TODOS LOS REQUISITOS LISTOS!</b> Disparando orden Spot...' 
                : `⏳ <b>Falta confirmar:</b> ${missing.join(', ')}.`}
            </div>
          </div>`;
        }).join("");
      } else {
        if (liveBadge) {
          liveBadge.textContent = "📡 0 cazando (Vigilancia 24/7)";
          liveBadge.style.color = "#94a3b8";
          liveBadge.style.borderColor = "rgba(255,255,255,0.12)";
          liveBadge.style.background = "rgba(255,255,255,0.05)";
        }
        liveCards.innerHTML = `<div style="grid-column:1 / -1; padding:18px 20px; background:rgba(15,23,42,0.65); border:1px dashed rgba(255,255,255,0.12); border-radius:8px; text-align:center;">
          <div style="font-size:13px; font-weight:700; color:#f1f5f9; margin-bottom:5px;">
            🎯 Modo Cacería Institucional en Espera de Oportunidad
          </div>
          <div style="font-size:11px; color:#94a3b8; max-width:680px; margin:0 auto; line-height:1.5;">
            El bot está escaneando las monedas del radar esperando una caída institucional. En el momento en que una moneda comience a perseguir el piso, aquí se activará en vivo su tarjeta con el <b>Semáforo de 5 Requisitos</b> (🟢 Cumplido, 🟠 Casi listo, 🔴 Bloqueado) y solo comprará cuando los 5 se tornen verdes.
          </div>
        </div>`;
      }
    }

    list.forEach((r) => {
      let row = existing.get(r.symbol);
      if (!row) {
        row = document.createElement("tr");
        row.dataset.symbol = r.symbol;
        row.innerHTML = `<td><strong>${r.symbol.replace("USDT", "")}</strong></td>
          <td data-f="price"></td><td data-f="drop"></td>
          <td><span data-f="rsi" class="rsi-pill rsi-neutral"></span></td><td data-f="status"></td>
          <td data-f="action" style="text-align: right;"></td>`;
        tbody.appendChild(row);
      }
      existing.delete(r.symbol);
      const f = (k) => row.querySelector(`[data-f="${k}"]`);

      setText(f("price"), r.curPrice != null ? `$${fmt(r.curPrice)}` : "—");
      if (r.dropPct != null) {
        setText(f("drop"), `-${r.dropPct.toFixed(2)}%`);
        setStyle(f("drop"), "color", r.dropPct >= 1.5 ? "var(--accent-rose)" : "var(--text-muted)");
      }
      if (r.rsi != null) {
        setText(f("rsi"), `RSI ${r.rsi.toFixed(1)}`);
        setClass(f("rsi"), "rsi-pill " + (r.rsi <= 45 ? "rsi-dip" : "rsi-neutral"));
      }

      const statEl = f("status");
      if (r.isHunting && r.huntingData) {
        const h = r.huntingData;
        const scoreColor = h.score >= 4 ? "#34d399" : (h.score >= 2 ? "#fbbf24" : "#f87171");
        statEl.innerHTML = `<div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
          <span style="color:var(--accent-green); font-weight:700; font-size:0.75rem;">🎯 Cazando ($${fmt(r.lowestPrice)})</span>
          <span style="font-size:0.65rem; font-weight:700; color:${scoreColor}; background:rgba(0,0,0,0.3); padding:1px 5px; border-radius:3px;">${h.score}/5</span>
          <span class="semaforo-pill ${h.bounceStatus}">${h.bounceStatus === 'green' ? '🟢' : (h.bounceStatus === 'orange' ? '🟠' : '🔴')} Rebote</span>
          <span class="semaforo-pill ${h.candleStatus}">${h.candleStatus === 'green' ? '🟢' : (h.candleStatus === 'orange' ? '🟠' : '🔴')} Vela</span>
          <span class="semaforo-pill ${h.cvdStatus}">${h.cvdStatus === 'green' ? '🟢' : (h.cvdStatus === 'orange' ? '🟠' : '🔴')} CVD</span>
        </div>`;
      } else if (r.isHunting) {
        statEl.innerHTML = `<span style="color:var(--accent-green); font-weight:700;">🎯 Cazando piso ($${fmt(r.lowestPrice)})</span>`;
      } else if (r.dropPct != null && r.dropPct >= 1.5) {
        statEl.innerHTML = `<span style="color:var(--accent-blue);">🔻 Caída detectada</span>`;
      } else {
        statEl.innerHTML = `<span style="color:var(--text-dim);">📡 Escaneando</span>`;
      }

      const actEl = f("action");
      if (actEl) {
        actEl.innerHTML = `<button type="button" class="btn-radar-manual" onclick="window.openManualBuyModal('${r.symbol}', ${r.curPrice || 0}, ${r.rsi || 50}, ${r.dropPct || 0})" style="background: linear-gradient(135deg, #3b82f6, #1d4ed8); color: #fff; border: 1px solid rgba(255,255,255,0.2); padding: 5px 11px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 2px 6px rgba(37,99,235,0.3); transition: transform 0.15s;"><span>⚡ Operar</span></button>`;
      }
    });
    latestRadarList = list || [];
    existing.forEach((row) => row.remove());
  }

  // ---------- historial + gráfica (solo cuando hay ciclos nuevos) ----------
  function renderHistory(cycles) {
    if (!cycles) return;
    const sig = cycles.length + ":" + (cycles[0]?.orderId ?? "");
    if (sig === historySignature) return;
    historySignature = sig;

    $("history-tbody").innerHTML = cycles.map((c, i) => {
      const d = new Date(c.time).toLocaleString("es-CO", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const isWin = (c.pnlUsdt || 0) > 0.0001;
      const isLoss = (c.pnlUsdt || 0) < -0.0001;
      let pnlStr = fmt(c.pnlUsdt, 3);
      if (isWin && !pnlStr.startsWith("+")) pnlStr = "+" + pnlStr;
      pnlStr = pnlStr.replace("+-", "-").replace("-+", "-");
      let pctStr = (c.pnlPct || 0).toFixed(2);
      if (isWin && !pctStr.startsWith("+")) pctStr = "+" + pctStr;
      pctStr = pctStr.replace("+-", "-").replace("-+", "-");
      const cls = isWin ? "pos-profit" : (isLoss ? "pos-loss" : "");
      return `<tr>
        <td style="color:var(--text-dim)">${i + 1}</td>
        <td><strong>${c.symbol.replace("USDT", "")}</strong></td>
        <td style="color:var(--text-dim)">${d}</td>
        <td>${fmt(c.avgBuy)}</td><td>${fmt(c.avgSell)}</td>
        <td class="${cls}"><strong>${pnlStr} USDT</strong></td>
        <td class="${cls}">${pctStr}%</td>
        <td><span class="win-tag">${isWin ? "GANADO" : (isLoss ? "PÉRDIDA" : "BREAKEVEN")}</span></td></tr>`;
    }).join("");

    renderChart(cycles);
  }

  function renderChart(cycles) {
    if (typeof Chart === "undefined" || !cycles.length) return;
    const ordered = [...cycles].reverse();
    let acc = 0;
    const labels = ordered.map((c, i) => `#${i + 1} ${c.symbol.replace("USDT", "")}`);
    const points = ordered.map((c) => +(acc += c.pnlUsdt).toFixed(3));

    if (pnlChart) {
      pnlChart.data.labels = labels;
      pnlChart.data.datasets[0].data = points;
      pnlChart.update("none");
      return;
    }
    pnlChart = new Chart($("pnlChart").getContext("2d"), {
      type: "line",
      data: { labels, datasets: [{
        data: points, borderColor: "#10B981", backgroundColor: "rgba(16,185,129,0.12)",
        fill: true, tension: 0.35, borderWidth: 2.5, pointBackgroundColor: "#10B981", pointRadius: 4
      }] },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (c) => ` +${c.raw} USDT (≈ $${cop(c.raw * COP_PER_USDT)} COP)` } }
        },
        scales: {
          x: { grid: { color: "rgba(255,255,255,0.04)" }, ticks: { color: "#64748B", font: { size: 10 } } },
          y: { grid: { color: "rgba(255,255,255,0.04)" }, ticks: { color: "#64748B", callback: (v) => `+$${v}` } }
        }
      }
    });
  }

  // ---------- ciclo de refresco (sin solapamiento) ----------
  
  
  // ---------- Presupuesto por Estrategia (Allocations) ----------
  let latestFreeUsdt = 0;
  let userHasUnsavedBudgetChanges = false;

  function updateBudgetSum() {
    const sT = parseInt(document.getElementById("slider-trailing")?.value || "0", 10);
    const sD = parseInt(document.getElementById("slider-dca")?.value || "0", 10);
    const sG = parseInt(document.getElementById("slider-grid")?.value || "0", 10);
    const sW = parseInt(document.getElementById("slider-weekend")?.value || "0", 10);
    const sF = parseInt(document.getElementById("slider-futures")?.value || "0", 10);

    const sum = sT + sD + sG + sW + sF;
    const badge = document.getElementById("budget-sum-badge");
    const saveBtn = document.getElementById("btn-save-alloc");

    if (badge) {
      badge.textContent = sum + "%";
      if (sum === 100) {
        badge.className = "";
        if (saveBtn) saveBtn.style.opacity = "1";
      } else {
        badge.className = "error";
        badge.textContent = sum + "% (debe sumar 100%)";
        if (saveBtn) saveBtn.style.opacity = "0.5";
      }
    }
  }

  async function saveAllocations(t, d, g, w, f) {
    try {
      if (f === undefined) f = parseInt(document.getElementById("slider-futures")?.value || "0", 10);
      const payload = { trailing: t, dca: d, grid: g, weekend: w, futures: f };
      const res = await fetch("/api/strategies/allocation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        userHasUnsavedBudgetChanges = false;
        const btn = document.getElementById("btn-save-alloc");
        if (btn) {
          btn.textContent = "✅ ¡Guardado!";
          btn.style.boxShadow = "0 0 16px rgba(16, 185, 129, 0.6)";
          setTimeout(() => {
            btn.textContent = "💾 Guardar Porcentajes";
            btn.style.boxShadow = "none";
          }, 2000);
        }
        fetchStrategies();
      }
    } catch(e) {}
  }


  // ---------- Gestión de Riesgo (Stop-Loss) & Radar de Ondas ----------
  let selectedTimeframe = "1h";
  let userEditingRisk = false;

  
  // ---------- Módulos Autónomos: Stop-Loss, Timeframe & Sugerencias por Tarjeta ----------
  const strategyKeys = ["trailing_rebound", "smart_dca", "micro_grid", "cazador_weekend"];
  const stratShortMap = { trailing_rebound: "trailing", smart_dca: "dca", micro_grid: "grid", cazador_weekend: "weekend" };

  function initAutonomousStrategyControls() {
    strategyKeys.forEach(strat => {
      const short = stratShortMap[strat];

      // 1. Timeframe buttons per strategy
      const tfGroup = document.querySelector(`.mini-tf-group[data-strat="${strat}"]`);
      if (tfGroup) {
        tfGroup.querySelectorAll(".btn-mini-tf").forEach(btn => {
          btn.addEventListener("click", async () => {
            const tf = btn.getAttribute("data-tf");
            tfGroup.querySelectorAll(".btn-mini-tf").forEach(b => b.classList.remove("active"));
            btn.classList.add("active");
            const badgeTf = document.getElementById(`badge-tf-${short}`);
            if (badgeTf) badgeTf.textContent = `⏱️ ${tf.toUpperCase()}`;
            const lblTf = document.getElementById(`lbl-tf-${short}`);
            if (lblTf) lblTf.textContent = tf.toUpperCase();

            await updateModuleSettings(strat, { timeframe: tf });
          });
        });
      }

      // 2. Stop-Loss slider & toggle per strategy
      const sliderSl = document.getElementById(`slider-sl-${short}`);
      const toggleSl = document.getElementById(`toggle-sl-${short}`);
      const lblSl = document.getElementById(`lbl-sl-${short}`);
      const badgeSl = document.getElementById(`badge-sl-${short}`);

      if (sliderSl && lblSl) {
        sliderSl.addEventListener("input", () => {
          lblSl.textContent = `-${parseFloat(sliderSl.value).toFixed(1)}%`;
          if (badgeSl) badgeSl.textContent = `🛡️ Rescate DCA -${parseFloat(sliderSl.value).toFixed(1)}%`;
        });

        sliderSl.addEventListener("change", async () => {
          await updateModuleSettings(strat, { stopLossPct: parseFloat(sliderSl.value) });
        });
      }

      if (toggleSl) {
        toggleSl.addEventListener("change", async () => {
          if (badgeSl) {
            badgeSl.style.opacity = toggleSl.checked ? "1" : "0.4";
            badgeSl.textContent = toggleSl.checked ? `🛡️ Rescate DCA -${parseFloat(sliderSl.value).toFixed(1)}%` : "🛡️ 0% Venta en Rojo";
          }
          await updateModuleSettings(strat, { stopLossEnabled: toggleSl.checked });
        });
      }

      // 3. Bot Suggestion Buttons per strategy (Apply, Reject, Undo)
      const btnApply = document.getElementById(`btn-apply-${short}`);
      if (btnApply) {
        btnApply.addEventListener("click", async () => {
          await applyBotSuggestion(strat, btnApply);
        });
      }

      const btnReject = document.getElementById(`btn-reject-${short}`);
      if (btnReject) {
        btnReject.addEventListener("click", async () => {
          await rejectBotSuggestion(strat, btnReject);
        });
      }

      const btnUndo = document.querySelector(`.btn-undo-sugg[data-strat="${strat}"]`);
      if (btnUndo) {
        btnUndo.addEventListener("click", async () => {
          await undoRejectBotSuggestion(strat);
        });
      }
    });
  }

  async function updateModuleSettings(strategy, payload) {
    try {
      payload.strategy = strategy;
      await fetch("/api/strategies/module-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      fetchStrategies();
    } catch(e) {}
  }

  async function applyBotSuggestion(strategy, btn) {
    try {
      if (btn) btn.textContent = "⏳ Aplicando…";
      const res = await fetch("/api/strategies/apply-suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategy })
      });
      if (res.ok) {
        if (btn) {
          btn.textContent = "✅ ¡Sincronizado!";
          btn.classList.add("applied");
        }
        fetchStrategies();
      }
    } catch(e) {
      if (btn) btn.textContent = "⚠️ Error";
    }
  }

  async function rejectBotSuggestion(strategy, btn) {
    try {
      if (btn) btn.textContent = "⏳ Descartando…";
      const res = await fetch("/api/strategies/reject-suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategy })
      });
      if (res.ok) {
        fetchStrategies();
      }
    } catch(e) {
      if (btn) btn.textContent = "⚠️ Error";
    }
  }

  async function undoRejectBotSuggestion(strategy) {
    try {
      const res = await fetch("/api/strategies/undo-reject-suggestion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategy })
      });
      if (res.ok) {
        fetchStrategies();
      }
    } catch(e) {}
  }

  function syncModularStrategyControls(controls) {
    if (!controls) return;
    const settings = controls.strategySettings || {};
    const suggestions = controls.suggestions || {};
    const rejectedSuggestions = controls.rejectedSuggestions || {};

    strategyKeys.forEach(strat => {
      const short = stratShortMap[strat];
      const s = settings[strat] || {};
      const sugg = suggestions[strat];

      // Sync Timeframe
      if (s.timeframe) {
        const tfGroup = document.querySelector(`.mini-tf-group[data-strat="${strat}"]`);
        if (tfGroup) {
          tfGroup.querySelectorAll(".btn-mini-tf").forEach(b => {
            b.classList.toggle("active", b.getAttribute("data-tf") === s.timeframe);
          });
        }
        const badgeTf = document.getElementById(`badge-tf-${short}`);
        if (badgeTf) badgeTf.textContent = `⏱️ ${s.timeframe.toUpperCase()}`;
        const lblTf = document.getElementById(`lbl-tf-${short}`);
        if (lblTf) lblTf.textContent = s.timeframe.toUpperCase();
      }

      // Sync Stop-Loss
      const sliderSl = document.getElementById(`slider-sl-${short}`);
      const toggleSl = document.getElementById(`toggle-sl-${short}`);
      const lblSl = document.getElementById(`lbl-sl-${short}`);
      const badgeSl = document.getElementById(`badge-sl-${short}`);

      if (s.stopLossPct !== undefined && sliderSl && lblSl) {
        sliderSl.value = s.stopLossPct;
        lblSl.textContent = `-${parseFloat(s.stopLossPct).toFixed(1)}%`;
        if (badgeSl) badgeSl.textContent = `🛡️ Rescate DCA -${parseFloat(s.stopLossPct).toFixed(1)}%`;
      }
      if (s.stopLossEnabled !== undefined && toggleSl) {
        toggleSl.checked = s.stopLossEnabled;
        if (badgeSl) {
          badgeSl.style.opacity = s.stopLossEnabled ? "1" : "0.4";
          if (!s.stopLossEnabled) badgeSl.textContent = "🛡️ 0% Venta en Rojo";
        }
      }

      // Sync Suggestion Lifecycle (Dynamic: Synchronized / Actionable / Rejected)
      const isRejected = !!(rejectedSuggestions[strat] && rejectedSuggestions[strat] > Date.now());
      const suggBox = document.getElementById(`sugg-box-${short}`);
      const textSugg = document.getElementById(`sugg-text-${short}`);
      const critBox = document.getElementById(`sugg-criteria-${short}`);
      const whyBox = document.getElementById(`sugg-why-${short}`);
      const actionsBox = document.getElementById(`sugg-actions-${short}`);
      const rejectedMsg = document.getElementById(`sugg-rejected-${short}`);
      const tagBadge = document.getElementById(`sugg-tag-${short}`);
      const btnApply = document.getElementById(`btn-apply-${short}`);
      const btnReject = document.getElementById(`btn-reject-${short}`);

      if (isRejected) {
        if (rejectedMsg) rejectedMsg.style.display = "flex";
        if (actionsBox) actionsBox.style.display = "none";
        if (critBox) critBox.style.display = "none";
        if (whyBox) whyBox.style.display = "none";
        if (textSugg) textSugg.textContent = "Sugerencia descartada por el usuario (silenciada).";
        if (tagBadge) {
          tagBadge.textContent = "⚪ Rechazada";
          tagBadge.className = "sugg-status-tag rejected";
        }
        if (suggBox) suggBox.classList.remove("is-synced");
      } else if (sugg) {
        if (rejectedMsg) rejectedMsg.style.display = "none";
        if (critBox) critBox.style.display = "flex";
        if (whyBox) whyBox.style.display = "block";
        if (actionsBox) actionsBox.style.display = "flex";

        if (textSugg && sugg.reason) {
          textSugg.textContent = sugg.reason;
        }
        if (critBox && sugg.criterios && sugg.criterios.length) {
          critBox.innerHTML = sugg.criterios.map(c => `<div class="sugg-criteria-item">🔹 ${c}</div>`).join("");
        }
        if (whyBox && sugg.porQue) {
          whyBox.innerHTML = `<strong>¿Por qué?:</strong> ${sugg.porQue}`;
        }

        const isCurrent = (s.timeframe === sugg.timeframe);
        if (isCurrent) {
          // Estrategia ya está sintonizada y en su estado óptimo para el régimen de mercado actual
          if (suggBox) suggBox.classList.add("is-synced");
          if (tagBadge) {
            tagBadge.textContent = "🟢 Óptima";
            tagBadge.className = "sugg-status-tag synced";
          }
          if (btnApply) {
            btnApply.disabled = true;
            btnApply.textContent = `✅ Parámetros Óptimos (${s.timeframe.toUpperCase()})`;
            btnApply.classList.add("applied");
          }
          if (btnReject) {
            btnReject.style.display = "none";
          }
        } else {
          // Hay una recomendación de cambio pendiente
          if (suggBox) suggBox.classList.remove("is-synced");
          if (tagBadge) {
            tagBadge.textContent = "⚡ Cambio Sugerido";
            tagBadge.className = "sugg-status-tag pending";
          }
          if (btnApply) {
            btnApply.disabled = false;
            btnApply.textContent = `⚡ Aplicar Cambio a ${sugg.timeframe.toUpperCase()}`;
            btnApply.classList.remove("applied");
          }
          if (btnReject) {
            btnReject.style.display = "inline-flex";
            btnReject.textContent = "❌ Rechazar";
          }
        }
      }
    });
  }

  function initRiskControls() {
    const sliderSl = document.getElementById("slider-stoploss");
    const labelSl = document.getElementById("stoploss-val-label");
    const toggleSl = document.getElementById("toggle-stoploss");
    const badgeStatus = document.getElementById("risk-status-badge");
    const btnSaveRisk = document.getElementById("btn-save-risk");

    if (sliderSl && labelSl) {
      sliderSl.addEventListener("input", () => {
        userEditingRisk = true;
        labelSl.textContent = `-${parseFloat(sliderSl.value).toFixed(1)}%`;
      });
    }

    if (toggleSl && badgeStatus) {
      toggleSl.addEventListener("change", () => {
        userEditingRisk = true;
        updateRiskBadge(toggleSl.checked, sliderSl ? sliderSl.value : 4.0);
      });
    }

    // Timeframe buttons (15m, 1h, 4h)
    ["15m", "1h", "4h"].forEach(tf => {
      const btn = document.getElementById(`tf-${tf}`);
      if (btn) {
        btn.addEventListener("click", () => {
          userEditingRisk = true;
          selectedTimeframe = tf;
          document.querySelectorAll(".btn-tf").forEach(b => b.classList.remove("active"));
          btn.classList.add("active");
          const curBadge = document.getElementById("current-tf-badge");
          if (curBadge) {
            curBadge.textContent = tf === "1h" ? "1H (Base)" : tf.toUpperCase();
          }
        });
      }
    });

    if (btnSaveRisk) {
      btnSaveRisk.addEventListener("click", async () => {
        const slOn = toggleSl ? toggleSl.checked : true;
        const slPct = sliderSl ? parseFloat(sliderSl.value) : 4.0;
        await saveRiskSettings(slOn, slPct, selectedTimeframe);
      });
    }
  }

  function updateRiskBadge(enabled, pct) {
    const badgeStatus = document.getElementById("risk-status-badge");
    if (!badgeStatus) return;
    badgeStatus.className = "risk-badge-active";
    badgeStatus.textContent = `🛡️ Escudo Cero Pérdidas Activo (Umbral DCA -${parseFloat(pct).toFixed(1)}%)`;
    badgeStatus.style.background = "rgba(16, 185, 129, 0.15)";
    badgeStatus.style.color = "#34D399";
  }

  async function saveRiskSettings(slOn, slPct, tf) {
    const btn = document.getElementById("btn-save-risk");
    try {
      if (btn) btn.textContent = "⏳ Guardando…";
      const res = await fetch("/api/strategies/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stopLossEnabled: slOn,
          stopLossPct: slPct,
          timeframe: tf,
          cashReservePct: 25,
          maxPerCoinPct: 30
        })
      });
      if (res.ok) {
        userEditingRisk = false;
        if (btn) {
          btn.textContent = "✅ ¡Ajustes Guardados!";
          btn.style.boxShadow = "0 0 16px rgba(16, 185, 129, 0.6)";
          setTimeout(() => {
            btn.textContent = "💾 Guardar Ajustes de Riesgo";
            btn.style.boxShadow = "none";
          }, 2500);
        }
        fetchStrategies();
      }
    } catch(e) {
      if (btn) btn.textContent = "⚠️ Error al guardar";
    }
  }

  // ---------- Orquestador Multi-Estrategia & Oportunidad Pendiente ----------
  let currentOpportunity = null;

  async function fetchStrategies() {
    // sync autonomous controls

    try {
      const res = await fetch("/api/strategies", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.controls) return;
      syncModularStrategyControls(data.controls);

      const c = data.controls;
      const s = c.strategies || {};


      // Actualizar Gestión de Riesgo (Stop-Loss & Timeframe) si el usuario no está editando
      if (!userEditingRisk) {
        const toggleSl = document.getElementById("toggle-stoploss");
        const sliderSl = document.getElementById("slider-stoploss");
        const labelSl = document.getElementById("stoploss-val-label");
        const curBadge = document.getElementById("current-tf-badge");

        const slOn = c.stopLossEnabled !== false;
        const slVal = c.stopLossPct ?? 4.0;
        const tfVal = c.timeframe || "1h";

        if (toggleSl) toggleSl.checked = slOn;
        if (sliderSl) sliderSl.value = slVal;
        if (labelSl) labelSl.textContent = `-${parseFloat(slVal).toFixed(1)}%`;
        updateRiskBadge(slOn, slVal);

        selectedTimeframe = tfVal;
        document.querySelectorAll(".btn-tf").forEach(b => {
          b.classList.toggle("active", b.getAttribute("data-tf") === tfVal);
        });
        if (curBadge) {
          curBadge.textContent = tfVal === "1h" ? "1H (Base)" : tfVal.toUpperCase();
        }
      }

      // Actualizar toggles sólo si el usuario no los está arrastrando en este milisegundo
      const tTrailing = document.getElementById("toggle-trailing");
      const tDca = document.getElementById("toggle-dca");
      const tGrid = document.getElementById("toggle-grid");
      const tWeekend = document.getElementById("toggle-weekend");
      const tFutures = document.getElementById("toggle-futures");
      const tWideGap = document.getElementById("toggle-widegap") || document.getElementById("toggle-wide-gap");
      const tAuto = document.getElementById("toggle-autopilot");
      const modeLabel = document.getElementById("mode-label");

      const cardTrailing = document.getElementById("card-strat-trailing");
      const cardDca = document.getElementById("card-strat-dca");
      const cardGrid = document.getElementById("card-strat-grid");
      const cardWeekend = document.getElementById("card-strat-weekend");
      const cardWideGap = document.getElementById("card-strat-widegap");
      const cardFutures = document.getElementById("card-strat-futures");

      if (tTrailing && !tTrailing.matches(":focus")) tTrailing.checked = !!s.trailing_rebound;
      if (tDca && !tDca.matches(":focus")) tDca.checked = !!s.smart_dca;
      if (tGrid && !tGrid.matches(":focus")) tGrid.checked = !!s.micro_grid;
      if (tWeekend && !tWeekend.matches(":focus")) tWeekend.checked = !!s.cazador_weekend;
      if (tFutures && !tFutures.matches(":focus")) tFutures.checked = !!s.futures;
      if (tWideGap && !tWideGap.matches(":focus")) tWideGap.checked = s.wide_gap_sniper !== false;

      if (cardTrailing) cardTrailing.classList.toggle("active-strat", !!s.trailing_rebound);
      if (cardDca) cardDca.classList.toggle("active-strat", !!s.smart_dca);
      if (cardGrid) cardGrid.classList.toggle("active-strat", !!s.micro_grid);
      if (cardWeekend) cardWeekend.classList.toggle("active-strat", !!s.cazador_weekend);
      if (cardWideGap) cardWideGap.classList.toggle("active-strat", s.wide_gap_sniper !== false);
      if (cardFutures) cardFutures.classList.toggle("active-strat", !!s.futures);

      const wideAmountInput = document.getElementById("input-widegap-amount");
      if (wideAmountInput && !wideAmountInput.matches(":focus")) {
        wideAmountInput.value = c.wideGapLotSize || 50;
      }
      const wideAllocLabel = document.getElementById("alloc-widegap-amount");
      if (wideAllocLabel) {
        wideAllocLabel.textContent = (c.wideGapLotSize || 50) + ".00 USDT / trade";
      }
      const wideStatusLabel = document.getElementById("lbl-widegap-status");
      if (wideStatusLabel) {
        wideStatusLabel.textContent = s.wide_gap_sniper !== false ? `Activo ($${c.wideGapLotSize || 50})` : "Desactivado";
      }

      const isWeekendMode = !!data.weekendMode;

      // Actualizar Presupuestos y Porcentajes
      const a = c.allocations || { trailing_rebound: 50, smart_dca: 30, micro_grid: 0, cazador_weekend: 20 };
      const base = c.baseAllocations || { trailing_rebound: 50, smart_dca: 30, micro_grid: 0, cazador_weekend: 20 };
      const aT = a.trailing_rebound ?? 50;
      const aD = a.smart_dca ?? 30;
      const aG = a.micro_grid ?? 0;
      const aW = a.cazador_weekend ?? 20;
      const baseT = base.trailing_rebound ?? 50;
      const baseW = base.cazador_weekend ?? 20;
      const baseD = base.smart_dca ?? 30;
      const baseG = base.micro_grid ?? 0;

      const tBadge = document.getElementById("alloc-trailing-badge");
      const dBadge = document.getElementById("alloc-dca-badge");
      const gBadge = document.getElementById("alloc-grid-badge");
      const wBadge = document.getElementById("alloc-weekend-badge");

      const tBar = document.getElementById("alloc-trailing-bar");
      const dBar = document.getElementById("alloc-dca-bar");
      const gBar = document.getElementById("alloc-grid-bar");
      const wBar = document.getElementById("alloc-weekend-bar");

      const tAmt = document.getElementById("alloc-trailing-amount");
      const dAmt = document.getElementById("alloc-dca-amount");
      const gAmt = document.getElementById("alloc-grid-amount");
      const wAmt = document.getElementById("alloc-weekend-amount");

      if (tBadge) {
        if (!isWeekendMode && baseW > 0) {
          tBadge.textContent = aT + "% Activo (" + baseT + "% base + " + baseW + "% auto-transferido)";
        } else {
          tBadge.textContent = aT + "% Asignado";
        }
      }
      if (dBadge) dBadge.textContent = aD + "% Asignado";
      if (gBadge) gBadge.textContent = aG + "% Asignado";
      if (wBadge) {
        if (isWeekendMode && s.cazador_weekend) {
          wBadge.textContent = aW + "% Asignado (🟢 En Ventana)";
          wBadge.style.color = "#EC4899";
          wBadge.style.background = "rgba(236,72,153,0.15)";
        } else if (!isWeekendMode) {
          wBadge.textContent = aW + "% Asignado (⚪ En Espera hasta Viernes)";
          wBadge.style.color = "#9CA3AF";
          wBadge.style.background = "rgba(156,163,175,0.15)";
        } else {
          wBadge.textContent = aW + "% Asignado (🔴 Pausado)";
          wBadge.style.color = "#EF4444";
          wBadge.style.background = "rgba(239,68,68,0.15)";
        }
      }

      if (tBar) tBar.style.width = aT + "%";
      if (dBar) dBar.style.width = aD + "%";
      if (gBar) gBar.style.width = aG + "%";
      if (wBar) wBar.style.width = aW + "%";

      const botFree = (latestWalletSplit && typeof latestWalletSplit.botUsdt === "number")
        ? latestWalletSplit.botUsdt
        : latestFreeUsdt;

      if (tAmt) tAmt.textContent = "~$" + (botFree * (aT / 100)).toFixed(2) + " USDT libres";
      if (dAmt) dAmt.textContent = "~$" + (botFree * (aD / 100)).toFixed(2) + " USDT libres";
      if (gAmt) gAmt.textContent = "~$" + (botFree * (aG / 100)).toFixed(2) + " USDT libres";
      if (wAmt) wAmt.textContent = "~$" + (botFree * (aW / 100)).toFixed(2) + " USDT libres";

      if (!userHasUnsavedBudgetChanges) {
        const sT = document.getElementById("slider-trailing");
        const sD = document.getElementById("slider-dca");
        const sG = document.getElementById("slider-grid");
        const sW = document.getElementById("slider-weekend");

        if (sT) { sT.value = baseT; document.getElementById("slider-trailing-val").textContent = baseT + "%"; }
        if (sD) { sD.value = baseD; document.getElementById("slider-dca-val").textContent = baseD + "%"; }
        if (sG) { sG.value = baseG; document.getElementById("slider-grid-val").textContent = baseG + "%"; }
        if (sW) { sW.value = baseW; document.getElementById("slider-weekend-val").textContent = baseW + "%"; }
        const sF = document.getElementById("slider-futures");
        const baseF = base.futures ?? a.futures ?? 0;
        if (sF) { sF.value = baseF; const fVal = document.getElementById("slider-futures-val"); if (fVal) fVal.textContent = baseF + "%"; }
        updateBudgetSum();
      }
      if (tAuto && !tAuto.matches(":focus")) {
        const isAuto = c.autoPilot !== false && c.strategySettings?.autoPilot !== false;
        tAuto.checked = isAuto;
        if (modeLabel) modeLabel.textContent = isAuto ? "🟢 Piloto Automático" : "🟡 Modo Manual";
      }

      // Oportunidad pendiente
      const oppCard = document.getElementById("opportunity-card");
      const opp = data.pendingOpportunity;
      currentOpportunity = opp;

      if (opp && oppCard) {
        oppCard.style.display = "block";
        const symEl = document.getElementById("opp-symbol");
        const stratEl = document.getElementById("opp-strategy");
        const reasonEl = document.getElementById("opp-reason");
        const timerEl = document.getElementById("opp-countdown");

        if (symEl) symEl.textContent = opp.symbol;
        if (stratEl) stratEl.textContent = opp.strategyName;
        if (reasonEl) reasonEl.textContent = opp.reason;

        const remMs = Math.max(0, opp.expiresAt - (data.serverTime || Date.now()));
        const remSec = Math.floor(remMs / 1000);
        const mins = Math.floor(remSec / 60);
        const secs = remSec % 60;
        if (timerEl) {
          timerEl.textContent = `⏱️ ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} restantes`;
        }
      } else if (oppCard) {
        oppCard.style.display = "none";
      }
    } catch (e) {}
  }

  // Enviar cambio de estrategia al backend
  async function toggleStrategy(key, isAutoPilot = false, explicitState = null) {
    try {
      let payload;
      if (isAutoPilot) {
        payload = { autoPilot: document.getElementById("toggle-autopilot").checked };
      } else {
        payload = { strategy: key };
        if (typeof explicitState === "boolean") {
          payload.enabled = explicitState;
        }
      }
      await fetch("/api/strategies/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      fetchStrategies();
    } catch(e) {}
  }

  // Enviar acción sobre oportunidad pendiente
  async function handleOpportunityAction(action) {
    try {
      const oppCard = document.getElementById("opportunity-card");
      if (oppCard) oppCard.style.display = "none";
      await fetch("/api/opportunity/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action })
      });
      setTimeout(fetchStrategies, 500);
    } catch(e) {}
  }

  // Asignar eventos de botones una sola vez
  setTimeout(() => {

    const sT = document.getElementById("slider-trailing");
    const sD = document.getElementById("slider-dca");
    const sG = document.getElementById("slider-grid");
    const sW = document.getElementById("slider-weekend");

    const onSliderChange = () => {
      userHasUnsavedBudgetChanges = true;
      if (sT) document.getElementById("slider-trailing-val").textContent = sT.value + "%";
      if (sD) document.getElementById("slider-dca-val").textContent = sD.value + "%";
      if (sG) document.getElementById("slider-grid-val").textContent = sG.value + "%";
      if (sW) document.getElementById("slider-weekend-val").textContent = sW.value + "%";
      updateBudgetSum();
      const saveBtn = document.getElementById("btn-save-alloc");
      if (saveBtn) saveBtn.style.boxShadow = "0 0 14px rgba(245, 158, 11, 0.5)";
    };

    [sT, sD, sG, sW].forEach(s => {
      s?.addEventListener("input", onSliderChange);
      s?.addEventListener("change", onSliderChange);
    });

    document.getElementById("btn-save-alloc")?.addEventListener("click", () => {
      const t = parseInt(sT?.value || "0", 10);
      const d = parseInt(sD?.value || "0", 10);
      const g = parseInt(sG?.value || "0", 10);
      const w = parseInt(sW?.value || "0", 10);
      const f = parseInt(document.getElementById("slider-futures")?.value || "0", 10);
      saveAllocations(t, d, g, w, f);
    });

    document.querySelectorAll(".btn-preset").forEach(btn => {
      btn.addEventListener("click", () => {
        const t = parseInt(btn.dataset.t, 10);
        const d = parseInt(btn.dataset.d, 10);
        const g = parseInt(btn.dataset.g, 10);
        const w = parseInt(btn.dataset.w || "0", 10);
        if (sT) { sT.value = t; document.getElementById("slider-trailing-val").textContent = t + "%"; }
        if (sD) { sD.value = d; document.getElementById("slider-dca-val").textContent = d + "%"; }
        if (sG) { sG.value = g; document.getElementById("slider-grid-val").textContent = g + "%"; }
        if (sW) { sW.value = w; document.getElementById("slider-weekend-val").textContent = w + "%"; }
        updateBudgetSum();
        saveAllocations(t, d, g, w);
      });
    });

    document.getElementById("toggle-trailing")?.addEventListener("change", (e) => toggleStrategy("trailing_rebound", false, e.target.checked));
    document.getElementById("toggle-dca")?.addEventListener("change", (e) => toggleStrategy("smart_dca", false, e.target.checked));
    document.getElementById("toggle-grid")?.addEventListener("change", (e) => toggleStrategy("micro_grid", false, e.target.checked));
    document.getElementById("toggle-weekend")?.addEventListener("change", (e) => toggleStrategy("cazador_weekend", false, e.target.checked));
    document.getElementById("toggle-wide-gap")?.addEventListener("change", (e) => toggleStrategy("wide_gap_sniper", false, e.target.checked));
    document.getElementById("toggle-widegap")?.addEventListener("change", (e) => toggleStrategy("wide_gap_sniper", false, e.target.checked));
    document.getElementById("toggle-futures")?.addEventListener("change", (e) => toggleStrategy("futures", false, e.target.checked));

    document.getElementById("btn-save-widegap-amount")?.addEventListener("click", async () => {
      const val = parseInt(document.getElementById("input-widegap-amount")?.value || "50", 10);
      try {
        await fetch("/api/strategies/toggle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wideGapLotSize: val })
        });
        alert(`✅ Presupuesto de Cazador de Brechas actualizado a $${val} USDT.`);
      } catch (err) {
        alert("Error guardando presupuesto: " + err.message);
      }
    });

    const sF = document.getElementById("slider-futures");
    if (sF) {
      sF.addEventListener("input", () => {
        userHasUnsavedBudgetChanges = true;
        document.getElementById("slider-futures-val").textContent = sF.value + "%";
        updateBudgetSum();
      });
    }
    document.getElementById("toggle-autopilot")?.addEventListener("change", () => toggleStrategy(null, true));

    document.getElementById("btn-opp-approve")?.addEventListener("click", () => handleOpportunityAction("approve"));
    document.getElementById("btn-opp-ignore")?.addEventListener("click", () => handleOpportunityAction("ignore"));

  // ---------- Control de Modo Compacto & Acordeones ----------
  function initCompactUI() {
    const compactBtn = document.getElementById("btn-toggle-compact-view");
    const container = document.body;

    // Cargar preferencia guardada (por defecto modo compacto = true para máxima limpieza visual)
    const savedCompact = localStorage.getItem("dashboard_compact_mode");
    const isCompact = savedCompact !== "false";
    if (isCompact) {
      container.classList.add("compact-mode");
      if (compactBtn) {
        compactBtn.classList.add("active");
        compactBtn.innerHTML = "📦 Modo Compacto: <b>ACTIVO</b>";
      }
    } else {
      container.classList.remove("compact-mode");
      if (compactBtn) {
        compactBtn.classList.remove("active");
        compactBtn.innerHTML = "📖 Vista Detallada";
      }
    }

    compactBtn?.addEventListener("click", () => {
      const active = container.classList.toggle("compact-mode");
      localStorage.setItem("dashboard_compact_mode", active ? "true" : "false");
      if (active) {
        compactBtn.classList.add("active");
        compactBtn.innerHTML = "📦 Modo Compacto: <b>ACTIVO</b>";
        document.querySelectorAll(".strategy-details-section.open").forEach(el => el.classList.remove("open"));
        document.querySelectorAll(".btn-card-toggle.open").forEach(btn => {
          btn.classList.remove("open");
          btn.innerHTML = "👁️ Info ▾";
        });
        document.querySelectorAll(".sugg-expandable.open").forEach(el => el.classList.remove("open"));
        document.querySelectorAll(".btn-toggle-sugg.open").forEach(btn => {
          btn.classList.remove("open");
          btn.innerHTML = "🔍 Fundamentos ▾";
        });
      } else {
        compactBtn.classList.remove("active");
        compactBtn.innerHTML = "📖 Vista Detallada";
        document.querySelectorAll(".strategy-details-section").forEach(el => el.classList.add("open"));
        document.querySelectorAll(".btn-card-toggle").forEach(btn => {
          btn.classList.add("open");
          btn.innerHTML = "👁️ Ocultar ▴";
        });
      }
    });

    document.addEventListener("click", (e) => {
      const cardBtn = e.target.closest(".btn-card-toggle");
      if (cardBtn) {
        const card = cardBtn.closest(".strategy-item");
        const details = card?.querySelector(".strategy-details-section");
        if (details) {
          const isOpen = details.classList.toggle("open");
          cardBtn.classList.toggle("open", isOpen);
          cardBtn.innerHTML = isOpen ? "👁️ Ocultar ▴" : "👁️ Info ▾";
        }
        return;
      }

      const suggBtn = e.target.closest(".btn-toggle-sugg");
      if (suggBtn) {
        const suggBox = suggBtn.closest(".strat-sugg-box");
        const expandable = suggBox?.querySelector(".sugg-expandable");
        if (expandable) {
          const isOpen = expandable.classList.toggle("open");
          suggBtn.classList.toggle("open", isOpen);
          suggBtn.innerHTML = isOpen ? "🔍 Fundamentos ▴" : "🔍 Fundamentos ▾";
        }
        return;
      }
    });
  }

    initCompactUI();
    initAutonomousStrategyControls();

  // Controladores Sincronizados de Futuros (Card en Pestaña 1 y Laboratorio en Pestaña 3)
  const labModeSim = document.getElementById("lab-fut-mode-sim");
  const labModeReal = document.getElementById("lab-fut-mode-real");
  const labCapital = document.getElementById("lab-fut-capital");
  const labMargin = document.getElementById("lab-fut-margin");
  const labLev = document.getElementById("lab-fut-lev");
  const labSl = document.getElementById("lab-fut-sl");
  const labTp = document.getElementById("lab-fut-tp");
  const labSaveBtn = document.getElementById("lab-btn-save-cfg");
  const labResetBtn = document.getElementById("lab-btn-reset-custom") || document.getElementById("lab-btn-reset-100");

  const btnModeSim = document.getElementById("btn-fut-mode-sim");
  const btnModeReal = document.getElementById("btn-fut-mode-real");
  const inputFutCapital = document.getElementById("input-fut-capital");
  const inputFutMargin = document.getElementById("input-fut-margin");
  const selectFutLev = document.getElementById("select-fut-lev");
  const inputFutSl = document.getElementById("input-fut-sl");
  const inputFutTp = document.getElementById("input-fut-tp");
  const btnSaveFutCfg = document.getElementById("btn-save-fut-config");
  const btnResetFutCustom = document.getElementById("btn-reset-fut-custom") || document.getElementById("btn-reset-fut-100");

  function syncFuturesInputs(source) {
    if (source === "card") {
      if (labCapital && inputFutCapital) labCapital.value = inputFutCapital.value;
      if (labMargin && inputFutMargin) labMargin.value = inputFutMargin.value;
      if (labLev && selectFutLev) labLev.value = selectFutLev.value;
      if (labSl && inputFutSl) labSl.value = inputFutSl.value;
      if (labTp && inputFutTp) labTp.value = inputFutTp.value;
    } else if (source === "lab") {
      if (inputFutCapital && labCapital) inputFutCapital.value = labCapital.value;
      if (inputFutMargin && labMargin) inputFutMargin.value = labMargin.value;
      if (selectFutLev && labLev) selectFutLev.value = labLev.value;
      if (inputFutSl && labSl) inputFutSl.value = labSl.value;
      if (inputFutTp && labTp) inputFutTp.value = labTp.value;
    }
  }

  function setFuturesModeUI(isSim) {
    // UI Card
    if (btnModeSim && btnModeReal) {
      if (isSim) {
        btnModeSim.style.background = "#8b5cf6";
        btnModeSim.style.color = "#fff";
        btnModeReal.style.background = "transparent";
        btnModeReal.style.color = "#94a3b8";
      } else {
        btnModeReal.style.background = "#f59e0b";
        btnModeReal.style.color = "#000";
        btnModeSim.style.background = "transparent";
        btnModeSim.style.color = "#94a3b8";
      }
    }
    // UI Lab
    if (labModeSim && labModeReal) {
      if (isSim) {
        labModeSim.style.background = "#8b5cf6";
        labModeSim.style.color = "#fff";
        labModeReal.style.background = "transparent";
        labModeReal.style.color = "#94a3b8";
      } else {
        labModeReal.style.background = "#f59e0b";
        labModeReal.style.color = "#000";
        labModeSim.style.background = "transparent";
        labModeSim.style.color = "#94a3b8";
      }
    }
  }

  async function executeFuturesConfigChange(isSim, margin, capital, levMode, sl, tp, isReset = false) {
    try {
      const isEnabled = document.getElementById("toggle-futures")?.checked ?? true;
      const payload = {
        isSimulated: isSim,
        marginPerTrade: margin,
        startingBalance: capital,
        leverageMode: levMode,
        stopLossPct: sl,
        trailingTriggerPct: tp,
        reset: isReset,
        enabled: isEnabled
      };
      const res = await fetch("/api/futures/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        setFuturesModeUI(isSim);
        if (!isReset) {
          if (labSaveBtn) {
            labSaveBtn.textContent = "✅ ¡Parámetros Guardados!";
            setTimeout(() => labSaveBtn.textContent = "💾 Guardar Parámetros", 2000);
          }
          if (btnSaveFutCfg) {
            btnSaveFutCfg.textContent = "✅ ¡Guardado!";
            setTimeout(() => btnSaveFutCfg.textContent = "💾 Guardar Parámetros", 2000);
          }
        }
        // Actualizar visualmente capital inicial y balance de inmediato
        const initEl = document.getElementById("fut-dev-init-capital");
        const curEl = document.getElementById("fut-dev-cur-balance");
        const realPnlEl = document.getElementById("fut-dev-realized-pnl");
        const floatPnlEl = document.getElementById("fut-dev-floating-pnl");
        const wrEl = document.getElementById("fut-dev-winrate");
        if (initEl) initEl.textContent = "$" + capital.toFixed(2) + " USDT";
        if (curEl && isSim) curEl.textContent = "$" + capital.toFixed(2) + " USDT";
        if (isReset) {
          if (realPnlEl) { realPnlEl.textContent = "+0.000 USDT"; realPnlEl.style.color = "#34d399"; }
          if (floatPnlEl) { floatPnlEl.textContent = "$0.00 USDT"; floatPnlEl.style.color = "#c4b5fd"; }
          if (wrEl) wrEl.textContent = "0.0% (0W / 0L)";
          const liveStat = document.getElementById("futures-live-status");
          if (liveStat) {
            liveStat.innerHTML = `💼 Balance: <b>$${capital.toFixed(2)} USDT</b> | PnL Hoy: <b>+0.000 USDT</b> | Win Rate: <b>0.0% (0W / 0L)</b> | Posiciones: <b>0 / 3</b>`;
          }
          const posTb = document.getElementById("fut-dev-positions-tbody");
          if (posTb) posTb.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:18px; color:var(--text-muted);">Sin posiciones abiertas. El escáner está buscando el siguiente piso/techo…</td></tr>';
          const tradeTb = document.getElementById("fut-dev-trades-tbody");
          if (tradeTb) tradeTb.innerHTML = '<tr><td colspan="10" style="text-align:center; padding:18px; color:var(--text-muted);">Aún no hay operaciones cerradas. Las posiciones vivas están persiguiendo el pico de ganancia.</td></tr>';
        }
      }
    } catch(e) {
      console.error("Error guardando futuros:", e);
    }
  }

  function handleModeChange(targetSim) {
    if (targetSim) {
      setFuturesModeUI(true);
      const cap = parseFloat(inputFutCapital?.value || labCapital?.value || "10");
      const marg = parseFloat(inputFutMargin?.value || labMargin?.value || "2.5");
      const lev = selectFutLev?.value || labLev?.value || "fixed_3";
      const sl = parseFloat(inputFutSl?.value || labSl?.value || "1.5");
      const tp = parseFloat(inputFutTp?.value || labTp?.value || "1.8");
      executeFuturesConfigChange(true, marg, cap, lev, sl, tp);
    } else {
      const margVal = inputFutMargin?.value || labMargin?.value || "2.5";
      const ok = confirm("⚠️ ATENCIÓN: Vas a activar el modo REAL de Futuros en Binance.\n\nEl bot operará con dinero real a través de tu cuenta con margen de " + margVal + " USDT por orden.\n\n¿Deseas activar el modo REAL?");
      if (ok) {
        setFuturesModeUI(false);
        const cap = parseFloat(inputFutCapital?.value || labCapital?.value || "10");
        const marg = parseFloat(inputFutMargin?.value || labMargin?.value || "2.5");
        const lev = selectFutLev?.value || labLev?.value || "fixed_3";
        const sl = parseFloat(inputFutSl?.value || labSl?.value || "1.5");
        const tp = parseFloat(inputFutTp?.value || labTp?.value || "1.8");
        executeFuturesConfigChange(false, marg, cap, lev, sl, tp);
      }
    }
  }

  // Eventos Modo Simulado / Real (Card y Lab)
  btnModeSim?.addEventListener("click", () => handleModeChange(true));
  labModeSim?.addEventListener("click", () => handleModeChange(true));
  btnModeReal?.addEventListener("click", () => handleModeChange(false));
  labModeReal?.addEventListener("click", () => handleModeChange(false));

  // Eventos Guardar Parámetros (Card y Lab)
  btnSaveFutCfg?.addEventListener("click", () => {
    syncFuturesInputs("card");
    const isSim = btnModeReal ? btnModeReal.style.background !== "rgb(245, 158, 11)" : true;
    executeFuturesConfigChange(
      isSim,
      parseFloat(inputFutMargin?.value || "2.5"),
      parseFloat(inputFutCapital?.value || "10"),
      selectFutLev?.value || "fixed_3",
      parseFloat(inputFutSl?.value || "1.5"),
      parseFloat(inputFutTp?.value || "1.8")
    );
  });

  labSaveBtn?.addEventListener("click", () => {
    syncFuturesInputs("lab");
    const isSim = labModeReal ? labModeReal.style.background !== "rgb(245, 158, 11)" : true;
    executeFuturesConfigChange(
      isSim,
      parseFloat(labMargin?.value || "2.5"),
      parseFloat(labCapital?.value || "10"),
      labLev?.value || "fixed_3",
      parseFloat(labSl?.value || "1.5"),
      parseFloat(labTp?.value || "1.8")
    );
  });

  // Evento Reset (Card y Lab)
  async function handleResetAction(source) {
    syncFuturesInputs(source);
    const curCap = parseFloat((source === "card" ? inputFutCapital?.value : labCapital?.value) || "10");
    const curMarg = parseFloat((source === "card" ? inputFutMargin?.value : labMargin?.value) || "2.5");
    const curLev = (source === "card" ? selectFutLev?.value : labLev?.value) || "fixed_3";
    const curSl = parseFloat((source === "card" ? inputFutSl?.value : labSl?.value) || "1.5");
    const curTp = parseFloat((source === "card" ? inputFutTp?.value : labTp?.value) || "1.8");
    const ok = confirm(`¿Deseas BORRAR todo el historial de trades y reiniciar la simulación con $${curCap.toFixed(2)} USDT limpios y margen de $${curMarg.toFixed(2)} USDT por trade?`);
    if (ok) {
      if (btnResetFutCustom) btnResetFutCustom.textContent = "⏳ Reiniciando...";
      if (labResetBtn) labResetBtn.textContent = "⏳ Reiniciando...";
      await executeFuturesConfigChange(true, curMarg, curCap, curLev, curSl, curTp, true);
      if (btnResetFutCustom) {
        btnResetFutCustom.textContent = `✅ ¡Iniciado en $${curCap}!`;
        setTimeout(() => btnResetFutCustom.textContent = "🧹 Reiniciar Registros & Balance", 2500);
      }
      if (labResetBtn) {
        labResetBtn.textContent = `✅ ¡Iniciado en $${curCap}!`;
        setTimeout(() => labResetBtn.textContent = "🧹 Reiniciar Registros & Balance", 2500);
      }
    }
  }

  btnResetFutCustom?.addEventListener("click", () => handleResetAction("card"));
  labResetBtn?.addEventListener("click", () => handleResetAction("lab"));
  window._setFuturesModeUI = setFuturesModeUI;

  }, 1000);

  // Renderizar Telemetría del Laboratorio de Futuros (Modo Dev)
  function renderFuturesTelemetry(fut) {
    if (!fut) return;

    // A. Estadísticas Globales
    const stats = fut.stats || {};
    const st = fut.state || {};

    // Sincronizar botones de modo (Simulado vs Real)
    if (typeof window._setFuturesModeUI === "function") {
      window._setFuturesModeUI(st.isSimulated !== false);
    }

    const isRealMode = st.isSimulated === false;
    const modeBadge = document.getElementById("fut-dev-mode-badge");
    if (modeBadge) {
      if (isRealMode) {
        modeBadge.textContent = "🔥 DINERO REAL (FONDOS EN BINANCE)";
        modeBadge.style.background = "rgba(16, 185, 129, 0.25)";
        modeBadge.style.color = "#34d399";
        modeBadge.style.borderColor = "rgba(16, 185, 129, 0.5)";
      } else {
        modeBadge.textContent = "🧪 MODO DEV / SIMULACIÓN";
        modeBadge.style.background = "rgba(139, 92, 246, 0.25)";
        modeBadge.style.color = "#c4b5fd";
        modeBadge.style.borderColor = "rgba(139, 92, 246, 0.4)";
      }
    }

    const titleEl = document.getElementById("fut-dev-cur-balance-title");
    if (titleEl) {
      titleEl.textContent = isRealMode ? "Saldo Real en Binance" : "Balance Simulado";
    }

    // Inputs en Laboratorio (Pestaña 3)
    const labCapital = document.getElementById("lab-fut-capital");
    const labMargin = document.getElementById("lab-fut-margin");
    const labSl = document.getElementById("lab-fut-sl");
    const labTp = document.getElementById("lab-fut-tp");
    const labLev = document.getElementById("lab-fut-lev");
    if (labCapital && !labCapital.matches(":focus") && !labCapital.dataset.userEdited && st.startingBalanceUsdt) {
      labCapital.value = st.startingBalanceUsdt;
    }
    if (labMargin && !labMargin.matches(":focus") && !labMargin.dataset.userEdited && st.defaultMarginPerTrade) {
      labMargin.value = st.defaultMarginPerTrade;
    }
    if (labSl && !labSl.matches(":focus") && !labSl.dataset.userEdited && st.stopLossPct) {
      labSl.value = st.stopLossPct;
    }
    if (labTp && !labTp.matches(":focus") && !labTp.dataset.userEdited && st.trailingTriggerPct) {
      labTp.value = st.trailingTriggerPct;
    }
    if (labLev && !labLev.matches(":focus") && !labLev.dataset.userEdited && st.leverageMode) {
      labLev.value = st.leverageMode;
    }

    // Inputs en Card (Pestaña 1)
    const inputFutCapital = document.getElementById("input-fut-capital");
    const inputFutMargin = document.getElementById("input-fut-margin");
    const inputFutSl = document.getElementById("input-fut-sl");
    const inputFutTp = document.getElementById("input-fut-tp");
    const selectFutLev = document.getElementById("select-fut-lev");
    if (inputFutCapital && !inputFutCapital.matches(":focus") && st.startingBalanceUsdt) {
      inputFutCapital.value = st.startingBalanceUsdt;
    }
    if (inputFutMargin && !inputFutMargin.matches(":focus") && st.defaultMarginPerTrade) {
      inputFutMargin.value = st.defaultMarginPerTrade;
    }
    if (inputFutSl && !inputFutSl.matches(":focus") && st.stopLossPct) {
      inputFutSl.value = st.stopLossPct;
    }
    if (inputFutTp && !inputFutTp.matches(":focus") && st.trailingTriggerPct) {
      inputFutTp.value = st.trailingTriggerPct;
    }
    if (selectFutLev && !selectFutLev.matches(":focus") && st.leverageMode) {
      selectFutLev.value = st.leverageMode;
    }

    // Estado de encendido y telemetría en vivo en Card
    const cardPowerBadge = document.getElementById("card-fut-power-badge");
    const isEngineActive = st.enabled !== false;
    if (cardPowerBadge) {
      cardPowerBadge.textContent = isEngineActive ? "🟢 ENCENDIDO" : "🔴 APAGADO";
      cardPowerBadge.style.color = isEngineActive ? "#34d399" : "#f87171";
      cardPowerBadge.style.background = isEngineActive ? "rgba(16,185,129,0.2)" : "rgba(239,68,68,0.2)";
      cardPowerBadge.style.borderColor = isEngineActive ? "rgba(16,185,129,0.4)" : "rgba(239,68,68,0.4)";
    }

    const cardTagStatus = document.getElementById("futures-card-tag-status");
    if (cardTagStatus) {
      if (st.isSimulated !== false) {
        cardTagStatus.textContent = isEngineActive ? "MODO PAPER TRADING (ACTIVO)" : "MODO PAPER TRADING (PAUSADO)";
        cardTagStatus.style.color = isEngineActive ? "#34d399" : "#f59e0b";
        cardTagStatus.style.background = isEngineActive ? "rgba(16,185,129,0.2)" : "rgba(245,158,11,0.2)";
      } else {
        cardTagStatus.textContent = isEngineActive ? "🔥 DINERO REAL (ACTIVO)" : "🟡 DINERO REAL (PAUSADO)";
        cardTagStatus.style.color = isEngineActive ? "#34d399" : "#f59e0b";
        cardTagStatus.style.background = isEngineActive ? "rgba(16,185,129,0.25)" : "rgba(245,158,11,0.2)";
      }
    }

    const cardLiveStatus = document.getElementById("futures-live-status");
    if (cardLiveStatus) {
      const pnl = stats.realizedPnlUsdt || 0;
      const fpnl = stats.floatingPnlUsdt || 0;
      const pnlSign = pnl >= 0 ? "+" : "";
      const fpnlSign = fpnl >= 0 ? "+" : "";
      const wr = stats.winRate || "0.0";
      const w = stats.wins || 0;
      const l = stats.losses || 0;
      const openCount = (fut.positions || []).length;
      const freeBal = stats.virtualBalanceUsdt !== undefined ? stats.virtualBalanceUsdt : 10;
      const equity = stats.totalEquityUsdt !== undefined ? stats.totalEquityUsdt : (freeBal + (stats.lockedMarginUsdt || 0) + fpnl);
      cardLiveStatus.innerHTML = `💼 Patrimonio: <b>$${equity.toFixed(3)} USDT</b>${openCount > 0 ? ` <span style="opacity:0.8;">(Libre: $${freeBal.toFixed(2)})</span>` : ""} | ` +
        `PnL Cerrado: <b style="color:${pnl >= 0 ? '#34d399' : '#f87171'}">${pnlSign}${pnl.toFixed(3)} USDT</b> | ` +
        `Win Rate: <b>${wr}% (${w}W / ${l}L)</b> | ` +
        `Posiciones: <b>${openCount} / ${st.maxActivePositions || 3}</b>` +
        (openCount > 0 ? ` | Floating: <b style="color:${fpnl >= 0 ? '#34d399' : '#f87171'}">${fpnlSign}${fpnl.toFixed(3)} USDT</b>` : '');
    }

    const initEl = document.getElementById("fut-dev-init-capital");
    if (initEl) initEl.textContent = "$" + (stats.startingBalanceUsdt || 10).toFixed(2) + " USDT";

    const curEl = document.getElementById("fut-dev-cur-balance");
    if (curEl) {
      const freeBal = stats.virtualBalanceUsdt !== undefined ? stats.virtualBalanceUsdt : 10;
      const fpnl = stats.floatingPnlUsdt || 0;
      const equity = stats.totalEquityUsdt !== undefined ? stats.totalEquityUsdt : (freeBal + (stats.lockedMarginUsdt || 0) + fpnl);
      const openCount = (fut.positions || []).length;
      curEl.textContent = openCount > 0
        ? `$${equity.toFixed(3)} USDT (Libre $${freeBal.toFixed(2)})`
        : `$${freeBal.toFixed(3)} USDT`;
    }

    const realPnlEl = document.getElementById("fut-dev-realized-pnl");
    if (realPnlEl) {
      const pnl = stats.realizedPnlUsdt || 0;
      realPnlEl.textContent = (pnl >= 0 ? "+" : "") + pnl.toFixed(3) + " USDT";
      realPnlEl.style.color = pnl >= 0 ? "#34d399" : "#f87171";
    }

    const floatPnlEl = document.getElementById("fut-dev-floating-pnl");
    if (floatPnlEl) {
      const fpnl = stats.floatingPnlUsdt || 0;
      floatPnlEl.textContent = (fpnl >= 0 ? "+" : "") + fpnl.toFixed(3) + " USDT";
      floatPnlEl.style.color = fpnl >= 0 ? "#34d399" : "#f87171";
    }

    const wrEl = document.getElementById("fut-dev-winrate");
    if (wrEl) wrEl.textContent = (stats.winRate || "0.0") + "% (" + (stats.wins || 0) + "W / " + (stats.losses || 0) + "L)";

    const closingSet = window._simClosingIds || new Set();
    window._latestFutPositions = (fut.positions || []).filter((p) => !closingSet.has(p.id));
    updateScalpLivePnlBox();

    // B. Posiciones Vivas
    const posTbody = document.getElementById("fut-dev-positions-tbody");
    const posBadge = document.getElementById("fut-dev-pos-badge");
    const positions = fut.positions || [];

    if (posBadge) posBadge.textContent = positions.length + " activas";

    if (posTbody) {
      if (positions.length === 0) {
        posTbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:18px; color:var(--text-muted);">Sin posiciones abiertas. El escáner está buscando el siguiente piso/techo…</td></tr>';
      } else {
        posTbody.innerHTML = positions.map(p => {
          const isFutWin = (p.floatingPnlUsdt || 0) > 0.0001;
          const isFutLoss = (p.floatingPnlUsdt || 0) < -0.0001;
          const pnlColor = isFutWin ? "#34d399" : (isFutLoss ? "#f87171" : "var(--text-main)");
          let fPnlStr = (p.floatingPnlUsdt || 0).toFixed(3);
          if (isFutWin && !fPnlStr.startsWith("+")) fPnlStr = "+" + fPnlStr;
          fPnlStr = fPnlStr.replace("+-", "-").replace("-+", "-");
          let fRoeStr = (p.floatingRoePct || 0).toFixed(2);
          if (isFutWin && !fRoeStr.startsWith("+")) fRoeStr = "+" + fRoeStr;
          fRoeStr = fRoeStr.replace("+-", "-").replace("-+", "-");
          const sideColor = p.side === "LONG" ? "#34d399" : "#f87171";
          return `<tr>
            <td><b>${p.symbol}</b></td>
            <td><b style="color:${sideColor};">${p.side} ${p.leverage}x</b></td>
            <td>${p.entryPrice.toFixed(4)}</td>
            <td><b>${(p.curPrice || p.entryPrice).toFixed(4)}</b></td>
            <td style="color:#f87171;">${p.stopLossPrice.toFixed(4)}</td>
            <td style="color:#34d399;">${p.trailingTriggerPrice.toFixed(4)}</td>
            <td><b style="color:${pnlColor};">${fPnlStr} USDT (${fRoeStr}%)</b></td>
            <td style="font-size:11px; color:var(--text-muted);">${p.rationale || "Señal Cuantitativa"} ${st.isSimulated !== false ? `<button type="button" class="btn-fut-sim-close" data-id="${p.id}" style="margin-left:6px; background:#ef4444; color:#fff; border:none; border-radius:4px; padding:2px 7px; font-size:10px; font-weight:700; cursor:pointer;">⚡ Cerrar</button>` : ""}</td>
          </tr>`;
        }).join("");
      }
    }

    // C. Radar de 7 Pares
    const radarTbody = document.getElementById("fut-dev-radar-tbody");
    const radar = fut.radar || [];
    if (radarTbody && radar.length > 0) {
      radarTbody.innerHTML = radar.map(r => {
        const trendColor = r.trend === "ALCISTA" ? "#34d399" : "#f87171";
        const rsiColor = r.rsi15m <= 42 ? "#34d399" : (r.rsi15m >= 60 ? "#f87171" : "#94a3b8");
        const statusColor = r.status.includes("POSICIÓN") ? "#a78bfa" : (r.status.includes("ABSORCIÓN") ? "#34d399" : (r.status.includes("RECHAZO") ? "#f87171" : "#94a3b8"));
        return `<tr>
          <td><b>${r.symbol}</b></td>
          <td><b>${r.price}</b></td>
          <td><b style="color:${trendColor};">${r.trend} (>EMA50)</b></td>
          <td><b style="color:${rsiColor};">${r.rsi15m}</b></td>
          <td>${r.lowerWickPct}%</td>
          <td>${r.upperWickPct}%</td>
          <td style="font-size:11px;">${r.fundingRate}</td>
          <td><span style="font-size:11px; font-weight:600; color:${statusColor};">${r.status}</span></td>
        </tr>`;
      }).join("");
    }

    // D. Historial de Operaciones Cerradas
    const tradesTbody = document.getElementById("fut-dev-trades-tbody");
    const tradesBadge = document.getElementById("fut-dev-trades-count");
    const trades = fut.trades || [];
    if (tradesBadge) tradesBadge.textContent = trades.length + " operaciones";

    if (tradesTbody && trades.length > 0) {
      tradesTbody.innerHTML = trades.map((t, idx) => {
        const pnlColor = t.netPnlUsdt >= 0 ? "#34d399" : "#f87171";
        const pnlSign = t.netPnlUsdt >= 0 ? "+" : "";
        return `<tr>
          <td>${idx + 1}</td>
          <td><b>${t.symbol}</b></td>
          <td><b>${t.side} ${t.leverage}x</b></td>
          <td>${t.entryPrice.toFixed(4)}</td>
          <td>${t.exitPrice.toFixed(4)}</td>
          <td>${t.durationMin} min</td>
          <td>${t.feesUsdt.toFixed(4)} USDT</td>
          <td><b style="color:${pnlColor};">${pnlSign}${t.netPnlUsdt.toFixed(3)} USDT</b></td>
          <td><b style="color:${pnlColor};">${pnlSign}${t.roePct.toFixed(2)}% ROE</b></td>
          <td><span style="font-size:11px; padding:2px 6px; border-radius:4px; background:${t.exitReason === 'TRAILING_TP' ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)'}; color:${t.exitReason === 'TRAILING_TP' ? '#34d399' : '#f87171'};">${t.exitReason}</span></td>
        </tr>`;
      }).join("");
    }
  }

  // ---------- Módulo Misión de Superación: Ganancias vs Depósitos ----------
  function renderCrossoverDepositsTable() {
    const tbody = $("crossover-deposits-tbody");
    if (!tbody) return;
    tbody.innerHTML = customDeposits.map((d, i) => {
      const usdtVal = d.usdt ? Number(d.usdt).toFixed(2) : (Number(d.cop) / COP_PER_USDT).toFixed(2);
      return `<tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
        <td style="padding: 6px 8px; font-weight: 600; color: #60a5fa;">#${i + 1}</td>
        <td style="padding: 6px 8px; color: #cbd5e1;">${d.date || "—"}</td>
        <td style="padding: 6px 8px; font-weight: 700; color: #38bdf8;">${cop(d.cop)} COP</td>
        <td style="padding: 6px 8px; color: #94a3b8;">${usdtVal} USDT</td>
        <td style="padding: 6px 8px; color: #cbd5e1;">${d.note || "Depósito de bolsillo"}</td>
        <td style="padding: 6px 8px; text-align: right;">
          <button type="button" onclick="window.removeCustomDeposit(${d.id})" style="background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.3); color: #f87171; border-radius: 4px; padding: 2px 6px; font-size: 0.7rem; cursor: pointer;">✕</button>
        </td>
      </tr>`;
    }).join("");
  }

  window.removeCustomDeposit = function(id) {
    customDeposits = customDeposits.filter(d => d.id !== id);
    if (customDeposits.length === 0) {
      customDeposits = [{ id: Date.now(), date: "Hoy", cop: 0, usdt: 0, note: "Sin depósitos" }];
    }
    localStorage.setItem("bot_custom_deposits", JSON.stringify(customDeposits));
    renderCrossoverDepositsTable();
    if (latestStatusData) updateCrossoverSection(latestStatusData);
  };

  function renderCrossoverBarChart(depositedVal, netProfitVal, equityVal) {
    if (typeof Chart === "undefined") return;
    const canvas = $("crossoverBarChart");
    if (!canvas) return;

    const isCop = crossoverCurrency === "COP";
    const labels = isCop 
      ? ["Total Depositado (Bolsillo)", "Ganancia Neta (Bot)", "Saldo Total (Binance)"]
      : ["Total Invested (Deposits)", "Net Profit (Bot)", "Total Equity (Binance)"];
    const dataValues = [depositedVal, netProfitVal, equityVal];

    if (crossoverChart) {
      crossoverChart.data.labels = labels;
      crossoverChart.data.datasets[0].data = dataValues;
      crossoverChart.data.datasets[0].label = isCop ? "Pesos Colombianos (COP)" : "Dólares (USDT)";
      crossoverChart.update("none");
      return;
    }

    crossoverChart = new Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels,
        datasets: [{
          label: isCop ? "Pesos Colombianos (COP)" : "Dólares (USDT)",
          data: dataValues,
          backgroundColor: [
            "rgba(59, 130, 246, 0.85)",   // Azul para Depósitos
            "rgba(16, 185, 129, 0.85)",   // Verde para Ganancia Neta
            "rgba(168, 85, 247, 0.85)"    // Púrpura para Saldo Binance
          ],
          borderColor: [
            "#3b82f6",
            "#10b981",
            "#a855f7"
          ],
          borderWidth: 2,
          borderRadius: 8,
          borderSkipped: false
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (context) => {
                const v = context.raw;
                return isCop 
                  ? " $" + cop(v) + " COP"
                  : " $" + Number(v).toFixed(2) + " USDT";
              }
            }
          }
        },
        scales: {
          x: {
            grid: { color: "rgba(255, 255, 255, 0.05)" },
            ticks: { color: "#94a3b8", font: { size: 10, weight: "600" } }
          },
          y: {
            grid: { color: "rgba(255, 255, 255, 0.05)" },
            ticks: {
              color: "#94a3b8",
              callback: (v) => isCop ? ("$" + cop(v)) : ("$" + v)
            }
          }
        }
      }
    });
  }

  function updateCrossoverSection(d) {
    const isCop = crossoverCurrency === "COP";
    
    // 1. Sumar todos los depósitos
    const totalDepositedCop = customDeposits.reduce((acc, x) => acc + (Number(x.cop) || 0), 0);
    const totalDepositedUsdt = customDeposits.reduce((acc, x) => acc + (Number(x.usdt) || (Number(x.cop) / COP_PER_USDT)), 0);

    // 2. Sumar todas las ganancias (+) y todas las pérdidas (-) del historial completo auditado
    let grossGainsUsdt = 0;
    let grossLossesUsdt = 0;
    let winCount = 0;
    let lossCount = 0;

    if (d.performance && typeof d.performance.grossWinsUsdt === "number") {
      grossGainsUsdt = d.performance.grossWinsUsdt;
      grossLossesUsdt = d.performance.grossLossesUsdt || 0;
      winCount = d.performance.wins || 0;
      lossCount = d.performance.losses || 0;
    } else {
      const cycles = (d.recentCycles && d.recentCycles.length > 0) ? d.recentCycles : [];
      cycles.forEach(c => {
        const p = Number(c.pnlUsdt) || 0;
        if (p > 0.0001) {
          grossGainsUsdt += p;
          winCount++;
        } else if (p < -0.0001) {
          grossLossesUsdt += p;
          lossCount++;
        }
      });
    }

    // 3. Ganancia neta = Ganancias brutas cobradas + pérdidas
    const netBotUsdt = grossGainsUsdt + grossLossesUsdt;
    const grossGainsCop = grossGainsUsdt * COP_PER_USDT;
    const grossLossesCop = Math.abs(grossLossesUsdt) * COP_PER_USDT;
    const netBotCop = netBotUsdt * COP_PER_USDT;

    const equityUsdt = d.portfolio?.totalEstimatedUsdt || 181.25;
    if (d.portfolio?.copRate || d.portfolio?.copPerUsdt) COP_PER_USDT = d.portfolio.copRate || d.portfolio.copPerUsdt;
    const equityCop = d.portfolio?.totalEstimatedCop || (equityUsdt * COP_PER_USDT);

    // 4. Promediar (Rentabilidad %, Promedio por operación y Win Rate)
    // Fórmula exacta solicitada por el usuario:
    // (Ganancia Neta / Total Depositado) * 100
    // Si depositó 100 COP y generó 30 COP -> ROI = 30%
    const roiPct = totalDepositedUsdt > 0 ? (netBotUsdt / totalDepositedUsdt) * 100 : 0;
    const avgWinUsdt = winCount > 0 ? (grossGainsUsdt / winCount) : 0;
    const avgWinCop = avgWinUsdt * COP_PER_USDT;
    const totalOps = winCount + lossCount;
    const winRatePct = totalOps > 0 ? ((winCount / totalOps) * 100).toFixed(1) : "93.3";

    // 5. Progreso de la misión de superación (Ganancias > Depósitos)
    const crossoverProgress = Math.min(100, Math.max(0, roiPct));
    const remainingUsdt = Math.max(0, totalDepositedUsdt - netBotUsdt);
    const remainingCop = Math.max(0, totalDepositedCop - netBotCop);

    // 6. Actualizar elementos en DOM
    // Botones de moneda
    const btnCop = $("crossover-btn-cop");
    const btnUsdt = $("crossover-btn-usdt");
    if (btnCop && btnUsdt) {
      btnCop.style.background = isCop ? "#3b82f6" : "transparent";
      btnCop.style.color = isCop ? "#fff" : "#94a3b8";
      btnUsdt.style.background = !isCop ? "#3b82f6" : "transparent";
      btnUsdt.style.color = !isCop ? "#fff" : "#94a3b8";
    }

    const badgeCurrency = $("crossover-chart-currency-badge");
    if (badgeCurrency) badgeCurrency.textContent = isCop ? "Valores en COP" : "Valores en USDT";

    // Tarjeta 1: Total Depositado
    const cardDepVal = $("crossover-card-dep-val");
    const cardDepSub = $("crossover-card-dep-sub");
    if (cardDepVal) cardDepVal.textContent = isCop ? `${cop(totalDepositedCop)} COP` : `${totalDepositedUsdt.toFixed(2)} USDT`;
    if (cardDepSub) cardDepSub.textContent = isCop ? `≈ ${totalDepositedUsdt.toFixed(2)} USDT (${customDeposits.length} depósitos sumados)` : `≈ ${cop(totalDepositedCop)} COP (${customDeposits.length} depósitos)`;

    // Tarjeta 2: Ganancia Neta Real
    const cardNetVal = $("crossover-card-net-val");
    const cardNetSub = $("crossover-card-net-sub");
    if (cardNetVal) cardNetVal.textContent = isCop ? `+${cop(netBotCop)} COP` : `+${netBotUsdt.toFixed(2)} USDT`;
    if (cardNetSub) cardNetSub.textContent = isCop ? `≈ +${netBotUsdt.toFixed(2)} USDT (Ganancias - Pérdidas)` : `≈ +${cop(netBotCop)} COP (Ganancias - Pérdidas)`;

    // Desglose de Operaciones
    const tagWinRate = $("crossover-winrate-tag");
    const sumWins = $("crossover-sum-wins");
    const sumLosses = $("crossover-sum-losses");
    if (tagWinRate) tagWinRate.textContent = `${winRatePct}% Efectividad (${winCount}V / ${lossCount}D)`;
    if (sumWins) sumWins.textContent = isCop ? `+${cop(grossGainsCop)} COP (+${grossGainsUsdt.toFixed(2)} USDT)` : `+${grossGainsUsdt.toFixed(2)} USDT`;
    if (sumLosses) sumLosses.textContent = isCop ? `-${cop(grossLossesCop)} COP (-${Math.abs(grossLossesUsdt).toFixed(2)} USDT)` : `-${Math.abs(grossLossesUsdt).toFixed(2)} USDT`;

    // Promedio y Rentabilidad ROI
    const roiHeadline = $("crossover-roi-headline");
    const avgTrade = $("crossover-avg-trade");
    const expText = $("crossover-explanation-text");
    if (roiHeadline) roiHeadline.textContent = `+${roiPct.toFixed(1)}% Neto`;
    if (avgTrade) avgTrade.textContent = isCop ? `+${cop(avgWinCop)} COP (+${avgWinUsdt.toFixed(2)} USDT)` : `+${avgWinUsdt.toFixed(2)} USDT`;
    if (expText) {
      expText.innerHTML = `💡 <b>Relación:</b> Por cada 100 COP que depositaste en la cuenta, el bot ha producido <b>${roiPct.toFixed(1)} COP de ganancia limpia</b>.`;
    }

    // Barra de Progreso y Metas
    const progressBadge = $("crossover-progress-pct-badge");
    const progressFill = $("crossover-progress-bar-fill");
    const subLeft = $("crossover-progress-sub-left");
    const subRight = $("crossover-progress-sub-right");
    if (progressBadge) progressBadge.textContent = `${crossoverProgress.toFixed(1)}%`;
    if (progressFill) progressFill.style.width = `${crossoverProgress.toFixed(1)}%`;
    if (subLeft) subLeft.textContent = isCop ? `Depósito Invertido: ${cop(totalDepositedCop)} COP` : `Total Deposited: ${totalDepositedUsdt.toFixed(2)} USDT`;
    if (subRight) {
      if (remainingUsdt <= 0) {
        subRight.innerHTML = `<span style="color:#10b981; font-weight:800;">🎉 ¡GANANCIAS DEL BOT SUPERARON TODOS LOS DEPÓSITOS (ROI &gt; 100%)!</span>`;
      } else {
        subRight.textContent = isCop 
          ? `Faltan ${cop(remainingCop)} COP (${remainingUsdt.toFixed(2)} USDT) para que las ganancias superen los depósitos al 100%`
          : `Faltan ${remainingUsdt.toFixed(2)} USDT para superar depósitos al 100%`;
      }
    }

    // Actualizar la Gráfica de Barras
    renderCrossoverBarChart(
      isCop ? totalDepositedCop : totalDepositedUsdt,
      isCop ? netBotCop : netBotUsdt,
      isCop ? equityCop : equityUsdt
    );
  }

  function initCrossoverModule() {
    renderCrossoverDepositsTable();

    const btnCop = $("crossover-btn-cop");
    const btnUsdt = $("crossover-btn-usdt");
    if (btnCop) {
      btnCop.addEventListener("click", () => {
        crossoverCurrency = "COP";
        localStorage.setItem("crossover_currency", "COP");
        if (latestStatusData) updateCrossoverSection(latestStatusData);
      });
    }
    if (btnUsdt) {
      btnUsdt.addEventListener("click", () => {
        crossoverCurrency = "USDT";
        localStorage.setItem("crossover_currency", "USDT");
        if (latestStatusData) updateCrossoverSection(latestStatusData);
      });
    }

    const btnToggle = $("crossover-btn-toggle-deposits");
    const panel = $("crossover-deposits-panel");
    const chevron = $("crossover-deposits-chevron");
    if (btnToggle && panel) {
      btnToggle.addEventListener("click", () => {
        const isHidden = panel.style.display === "none";
        panel.style.display = isHidden ? "block" : "none";
        if (chevron) chevron.textContent = isHidden ? "▲" : "▼";
      });
    }

    const btnPresetLifetime = $("crossover-btn-preset-lifetime");
    if (btnPresetLifetime) {
      btnPresetLifetime.addEventListener("click", () => {
        customDeposits = [...LIFETIME_BINANCE_DEPOSITS];
        localStorage.setItem("bot_custom_deposits", JSON.stringify(customDeposits));
        renderCrossoverDepositsTable();
        if (latestStatusData) updateCrossoverSection(latestStatusData);
      });
    }

    const btnPresetBot = $("crossover-btn-preset-bot");
    if (btnPresetBot) {
      btnPresetBot.addEventListener("click", () => {
        customDeposits = [...BOT_CYCLE_DEPOSITS];
        localStorage.setItem("bot_custom_deposits", JSON.stringify(customDeposits));
        renderCrossoverDepositsTable();
        if (latestStatusData) updateCrossoverSection(latestStatusData);
      });
    }

    const btnPreset100 = $("crossover-btn-preset-100");
    if (btnPreset100) {
      btnPreset100.addEventListener("click", () => {
        customDeposits = [
          { id: Date.now(), date: "Hoy (Prueba)", cop: 100, usdt: 100 / COP_PER_USDT, note: "Ejemplo de prueba 100 COP" }
        ];
        localStorage.setItem("bot_custom_deposits", JSON.stringify(customDeposits));
        renderCrossoverDepositsTable();
        if (latestStatusData) updateCrossoverSection(latestStatusData);
      });
    }

    const btnReset = $("crossover-btn-reset-deposits");
    if (btnReset) {
      btnReset.addEventListener("click", () => {
        customDeposits = [...LIFETIME_BINANCE_DEPOSITS];
        localStorage.setItem("bot_custom_deposits", JSON.stringify(customDeposits));
        renderCrossoverDepositsTable();
        if (latestStatusData) updateCrossoverSection(latestStatusData);
      });
    }

    const btnAddDep = $("new-dep-btn-add");
    if (btnAddDep) {
      btnAddDep.addEventListener("click", () => {
        const copInp = $("new-dep-cop");
        const noteInp = $("new-dep-note");
        const copVal = Number(copInp?.value) || 0;
        if (copVal <= 0) {
          alert("Por favor ingresa un monto válido en COP.");
          return;
        }
        const noteVal = noteInp?.value.trim() || "Depósito manual de bolsillo";
        const todayStr = new Date().toLocaleDateString("es-CO", { day: "numeric", month: "short" });
        customDeposits.push({
          id: Date.now(),
          date: todayStr,
          cop: copVal,
          usdt: copVal / COP_PER_USDT,
          note: noteVal
        });
        localStorage.setItem("bot_custom_deposits", JSON.stringify(customDeposits));
        if (copInp) copInp.value = "";
        if (noteInp) noteInp.value = "";
        renderCrossoverDepositsTable();
        if (latestStatusData) updateCrossoverSection(latestStatusData);
      });
    }
  }

  // ---------- División de Saldo: Bot vs Manual & Modales ----------
  function updateWalletSplitUi(ws) {
    if (!ws) return;
    latestWalletSplit = ws;
    const botUsdtEl = $("split-bot-usdt");
    const botCopEl = $("split-bot-cop");
    const manualUsdtEl = $("split-manual-usdt");
    const manualCopEl = $("split-manual-cop");

    const cop = ws.copRate || COP_PER_USDT || 3103;
    if (botUsdtEl) botUsdtEl.textContent = "$" + fmt(ws.botUsdt) + " USDT";
    if (botCopEl) botCopEl.textContent = "≈ $" + copFmt(ws.botUsdt * cop) + " COP";
    if (manualUsdtEl) manualUsdtEl.textContent = "$" + fmt(ws.manualUsdt) + " USDT";
    if (manualCopEl) manualCopEl.textContent = "≈ $" + copFmt(ws.manualUsdt * cop) + " COP";
  }

  function copFmt(v) {
    return Math.round(v).toLocaleString("es-CO");
  }

  window.openWalletTransferModal = function() {
    const modal = $("wallet-transfer-modal");
    if (!modal) return;
    modal.style.display = "flex";
    window.updateTransferModalPreview();
  };

  window.closeWalletTransferModal = function() {
    const modal = $("wallet-transfer-modal");
    if (modal) modal.style.display = "none";
  };

  window.updateTransferModalPreview = function() {
    const dir = $("transfer-direction")?.value || "bot_to_manual";
    const originEl = $("transfer-avail-origin");
    const destEl = $("transfer-dest-current");
    const ws = latestWalletSplit;
    if (dir === "bot_to_manual") {
      if (originEl) originEl.textContent = "$" + fmt(ws.botUsdt) + " USDT (Saldo Bot)";
      if (destEl) destEl.textContent = "$" + fmt(ws.manualUsdt) + " USDT (Saldo Manual)";
    } else {
      if (originEl) originEl.textContent = "$" + fmt(ws.manualUsdt) + " USDT (Saldo Manual)";
      if (destEl) destEl.textContent = "$" + fmt(ws.botUsdt) + " USDT (Saldo Bot)";
    }
  };

  window.setTransferQuickAmount = function(amt) {
    const inp = $("transfer-amount-input");
    if (inp) inp.value = amt;
  };

  window.setTransferQuickPercent = function(pct) {
    const dir = $("transfer-direction")?.value || "bot_to_manual";
    const ws = latestWalletSplit;
    const maxVal = dir === "bot_to_manual" ? ws.botUsdt : ws.manualUsdt;
    const inp = $("transfer-amount-input");
    if (inp) inp.value = (maxVal * pct).toFixed(2);
  };

  window.executeWalletTransfer = async function() {
    const dir = $("transfer-direction")?.value || "bot_to_manual";
    const inp = $("transfer-amount-input");
    const amt = parseFloat(inp?.value || "0");
    if (isNaN(amt) || amt <= 0) {
      alert("Por favor ingresa un monto válido a transferir.");
      return;
    }

    const btn = $("btn-confirm-transfer");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Transfiriendo…";
    }

    try {
      const res = await fetch("/api/wallet-split/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: dir, amount: amt })
      });
      const data = await res.json();
      if (data.success && data.walletSplit) {
        updateWalletSplitUi(data.walletSplit);
        window.closeWalletTransferModal();
        if (inp) inp.value = "";
      } else {
        alert("Error en la transferencia: " + (data.error || "desconocido"));
      }
    } catch (e) {
      alert("Error de conexión: " + e.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Confirmar";
      }
    }
  };

  window.transferAllToBot = async function() {
    if (!latestWalletSplit || !latestWalletSplit.manualUsdt || latestWalletSplit.manualUsdt <= 0) {
      alert("Todo el saldo ya está asignado al Bot (Saldo Manual: $0.00 USDT).");
      return;
    }
    const amt = latestWalletSplit.manualUsdt;
    if (!confirm("¿Deseas transferir los $" + amt.toFixed(2) + " USDT del Saldo Manual al Bot para que opere al 100% en modo automático?")) {
      return;
    }
    try {
      const res = await fetch("/api/wallet-split/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "manual_to_bot", amount: amt })
      });
      const data = await res.json();
      if (data.success && data.walletSplit) {
        updateWalletSplitUi(data.walletSplit);
        alert("✅ ¡Éxito! $" + amt.toFixed(2) + " USDT transferidos al saldo 100% automático del Bot.");
        fetchStrategies();
      } else {
        alert("Error al transferir: " + (data.error || "desconocido"));
      }
    } catch (e) {
      alert("Error de conexión: " + e.message);
    }
  };

  // Modal de Operación Manual
  let manualBuySelectedSymbol = "ETHUSDT";

  window.openManualBuyModal = function(sym, price, rsi, drop) {
    const modal = $("manual-buy-modal");
    if (!modal) return;

    // Poblar selector de monedas
    const sel = $("manual-buy-symbol-select");
    if (sel) {
      const defaultCoins = ["ETHUSDT", "SOLUSDT", "AVAXUSDT", "PEPEUSDT", "DOGEUSDT", "BONKUSDT", "BTCUSDT", "BNBUSDT", "XRPUSDT", "WIFUSDT", "SHIBUSDT"];
      const radarCoins = latestRadarList.map(r => r.symbol);
      const allUnique = Array.from(new Set([...radarCoins, ...defaultCoins]));
      sel.innerHTML = allUnique.map(s => {
        const rad = latestRadarList.find(r => r.symbol === s);
        const dropStr = (rad && rad.dropPct) ? " (-" + rad.dropPct.toFixed(1) + "%)" : "";
        return "<option value=\"" + s + "\">" + s.replace("USDT", "") + " / USDT" + dropStr + "</option>";
      }).join("");

      if (sym && allUnique.includes(sym)) {
        sel.value = sym;
      }
    }

    manualBuySelectedSymbol = sel?.value || sym || "ETHUSDT";
    window.updateManualBuySymbolStats(price, rsi, drop);

    // Actualizar saldo manual disponible
    const availEl = $("manual-buy-avail-text");
    if (availEl) {
      availEl.textContent = "$" + fmt(latestWalletSplit.manualUsdt) + " USDT";
    }

    modal.style.display = "flex";
  };

  window.closeManualBuyModal = function() {
    const modal = $("manual-buy-modal");
    if (modal) modal.style.display = "none";
  };

  window.updateManualBuySymbolStats = function(overridePrice, overrideRsi, overrideDrop) {
    const sel = $("manual-buy-symbol-select");
    const sym = sel?.value || manualBuySelectedSymbol;
    manualBuySelectedSymbol = sym;

    const rad = latestRadarList.find(r => r.symbol === sym);
    const price = overridePrice || rad?.curPrice;
    const rsi = overrideRsi != null ? overrideRsi : rad?.rsi;
    const drop = overrideDrop != null ? overrideDrop : rad?.dropPct;

    const prEl = $("manual-buy-cur-price");
    const dropEl = $("manual-buy-cur-drop");
    const rsiEl = $("manual-buy-cur-rsi");

    if (prEl) prEl.textContent = price ? "$" + fmt(price) : "—";
    if (dropEl) {
      dropEl.textContent = drop != null ? "-" + Number(drop).toFixed(2) + "%" : "0.00%";
      dropEl.style.color = (drop != null && drop >= 1.5) ? "#f43f5e" : "#38bdf8";
    }
    if (rsiEl) {
      rsiEl.textContent = rsi != null ? Number(rsi).toFixed(1) : "50.0";
      rsiEl.style.color = (rsi != null && rsi <= 40) ? "#10b981" : "#94a3b8";
    }

    // 🚦 Consultar en vivo si la moneda sigue cayendo o está subiendo antes de confirmar la compra
    const warnEl = $("manual-buy-trend-warning");
    if (warnEl && sym) {
      warnEl.style.background = "rgba(148,163,184,0.12)";
      warnEl.style.borderColor = "rgba(148,163,184,0.35)";
      warnEl.style.color = "#cbd5e1";
      warnEl.innerHTML = `🚦 Analizando velas 15m de <b>${sym}</b> en vivo…`;
      fetch(`/api/spot/buy-check?symbol=${encodeURIComponent(sym)}`)
        .then((r) => r.json())
        .then((chk) => {
          if (!chk || chk.error || manualBuySelectedSymbol !== sym) return;
          if (prEl && chk.curPrice) prEl.textContent = "$" + fmt(chk.curPrice);
          if (rsiEl && typeof chk.rsi15m === "number") {
            rsiEl.textContent = chk.rsi15m.toFixed(1);
            rsiEl.style.color = chk.rsi15m <= 38 ? "#10b981" : (chk.rsi15m >= 68 ? "#f87171" : "#fbbf24");
          }
          if (chk.direction === "FALLING") {
            warnEl.style.background = "rgba(239,68,68,0.18)";
            warnEl.style.borderColor = "rgba(248,113,113,0.6)";
            warnEl.style.color = "#fecaca";
          } else if (chk.direction === "RISING") {
            warnEl.style.background = "rgba(16,185,129,0.18)";
            warnEl.style.borderColor = "rgba(52,211,153,0.6)";
            warnEl.style.color = "#a7f3d0";
          } else {
            warnEl.style.background = "rgba(245,158,11,0.16)";
            warnEl.style.borderColor = "rgba(251,191,36,0.55)";
            warnEl.style.color = "#fde68a";
          }
          warnEl.innerHTML = `<div style="font-weight:800; margin-bottom:2px;">${chk.headline}</div><div style="font-size:0.73rem; opacity:0.95;">${chk.detail}</div>`;
        })
        .catch(() => {
          warnEl.innerHTML = `⚠️ No se pudo verificar tendencia en vivo. Revisa el gráfico antes de comprar.`;
        });
    }
  };

  window.setManualBuyQuick = function(amt) {
    const inp = $("manual-buy-amount-input");
    if (inp) inp.value = amt;
  };

  window.setManualBuyQuickPercent = function(pct) {
    const inp = $("manual-buy-amount-input");
    const maxVal = latestWalletSplit.manualUsdt || 0;
    if (inp) inp.value = Math.max(10, Math.floor(maxVal * pct * 100) / 100).toFixed(2);
  };

  window.quickTransferToManual = function() {
    window.closeManualBuyModal();
    window.openWalletTransferModal();
  };

  window.executeManualBuy = async function() {
    const sym = manualBuySelectedSymbol;
    const inp = $("manual-buy-amount-input");
    const amt = parseFloat(inp?.value || "0");
    if (isNaN(amt) || amt < 10) {
      alert("El monto mínimo de compra en Binance Spot es 10.00 USDT.");
      return;
    }

    if (amt > latestWalletSplit.manualUsdt) {
      const diff = (amt - latestWalletSplit.manualUsdt).toFixed(2);
      if (confirm("Tu saldo manual es de $" + fmt(latestWalletSplit.manualUsdt) + " USDT. ¿Deseas transferir automáticamente $" + diff + " USDT desde el saldo del bot para completar esta compra?")) {
        try {
          await fetch("/api/wallet-split/transfer", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ direction: "bot_to_manual", amount: parseFloat(diff) })
          });
        } catch (e) {}
      } else {
        return;
      }
    }

    const btn = $("btn-confirm-manual-buy");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Enviando orden a Binance…";
    }

    try {
      const res = await fetch("/api/manual/buy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: sym,
          usdtAmount: amt,
          triggerGainPct: 0.8,
          callbackPct: 0.25
        })
      });
      const data = await res.json();
      if (data.success) {
        alert("🚀 ¡Orden de compra manual para " + sym + " por $" + amt.toFixed(2) + " USDT enviada al bot!\n\nEl Trailing Take Profit rastreará picos en tiempo real con candado estricto contra pérdidas.");
        window.closeManualBuyModal();
        if (inp) inp.value = "";
      } else {
        alert("Error al enviar compra: " + (data.error || "desconocido"));
      }
    } catch (e) {
      alert("Error de conexión: " + e.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🚀 Comprar Ahora";
      }
    }
  };

  let tickTimer = null;
  let tickInFlight = false;
  async function tick() {
    if (tickInFlight) return;
    tickInFlight = true;
    if (tickTimer) {
      clearTimeout(tickTimer);
      tickTimer = null;
    }
    const safeRender = (name, fn) => {
      try { fn(); } catch (err) { console.warn("[UI render]", name, err); }
    };
    fetchStrategies();
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch("/api/status", { cache: "no-store", signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) throw new Error(res.status);
      const d = await res.json();
      latestFreeUsdt = (d.portfolio?.usdtFree ?? 0) + (d.portfolio?.usdtEarn ?? 0);
      safeRender("authBanner", () => renderAuthBanner(d.authError));
      safeRender("kpis", () => renderKpis(d));
      safeRender("sessionOrchestrator", () => renderSessionOrchestrator(d));

    // Actualizar barra de recuperación Centinela Alpha (Amortización Real)
    const tracker = d.recoveryTracker || {};
    const historicalLoss = tracker.historicalLossesUsdt || 15.99;
    const grossRec = tracker.grossRecoveredUsdt || tracker.recoveredUsdt || 0;
    const remainingToBreakeven = Math.max(0, historicalLoss - grossRec);
    const amortizedPct = Math.min(100, Math.max(0, (grossRec / historicalLoss) * 100));

    const barEl = $("recovery-progress-bar");
    const statsEl = $("recovery-stats-text");
    const remEl = $("recovery-remaining-text");
    const badgeTargetEl = $("recovery-badge-target");

    if (badgeTargetEl) {
      badgeTargetEl.textContent = `DEUDA A CUBRIR: -$${historicalLoss.toFixed(2)} USDT`;
    }

    if (barEl) {
      barEl.style.width = amortizedPct.toFixed(1) + "%";
      barEl.style.background = remainingToBreakeven > 0 
        ? "linear-gradient(90deg, #ef4444, #f59e0b)" 
        : "linear-gradient(90deg, #f59e0b, #10b981)";
    }
    if (statsEl) {
      if (remainingToBreakeven > 0) {
        statsEl.innerHTML = `<span style="color:#f59e0b; font-weight:700;">+${grossRec.toFixed(2)} / ${historicalLoss.toFixed(2)} USDT (${amortizedPct.toFixed(0)}%)</span>`;
      } else {
        statsEl.innerHTML = `<span style="color:#10b981; font-weight:700;">+${grossRec.toFixed(2)} USDT (100% Saldado)</span>`;
      }
    }
    if (remEl) {
      if (tracker.crisisMode) {
        const sinceLbl = tracker.startedLabel || "5 dic 2026";
        if (remainingToBreakeven <= 0) {
          remEl.innerHTML = `<span style="color:#10b981; font-weight:700;">✅ ¡CRISIS DEL ${sinceLbl} 100% RECUPERADA! Ganancia neta desde hoy: +${(grossRec - historicalLoss).toFixed(2)} USDT</span>`;
        } else {
          remEl.innerHTML = `Faltan <b style="color:#fca5a5;">$${remainingToBreakeven.toFixed(2)} USDT</b> para recuperar la pérdida de hoy (${sinceLbl}) · <b>${tracker.tradesCount || 0}</b> rebotes cobrados desde hoy`;
        }
      } else if (remainingToBreakeven <= 0) {
        remEl.innerHTML = `<span style="color:#10b981; font-weight:700;">✅ ¡PÉRDIDAS ANTERIORES 100% SALDADAS! Generando beneficio puro (+${(grossRec - historicalLoss).toFixed(2)} USDT)</span>`;
      } else {
        remEl.innerHTML = `Faltan <b style="color:#fca5a5;">${remainingToBreakeven.toFixed(2)} USDT</b> para saldar errores pasados (${tracker.tradesCount || 0} operaciones cobradas)`;
      }
    }

    // Actualizar Misión de Superación: Ganancias del Bot vs Depósitos
    latestStatusData = d;
    if (d.walletSplit) safeRender("walletSplit", () => updateWalletSplitUi(d.walletSplit));
    safeRender("crossover", () => updateCrossoverSection(d));

      
      // Actualizar badges de pestañas
      const spotBadge = $("tab-spot-badge");
      if (spotBadge) {
        const cnt = d.positions ? d.positions.length : 0;
        spotBadge.textContent = `${cnt} ${cnt === 1 ? 'activa' : 'activas'}`;
        spotBadge.style.color = cnt > 0 ? "#34d399" : "#94a3b8";
        spotBadge.style.borderColor = cnt > 0 ? "rgba(16, 185, 129, 0.4)" : "rgba(255,255,255,0.1)";
      }
      const futBadge = $("tab-futures-badge");
      if (futBadge) {
        const isSim = d.futuresTelemetry?.state?.isSimulated !== false;
        const realBal = d.futuresTelemetry?.futuresBalance || d.futuresTelemetry?.stats?.virtualBalanceUsdt || 14.57;
        futBadge.textContent = isSim ? "🧪 SIM" : `⚡ REAL ($${fmt(realBal)})`;
        futBadge.style.background = isSim ? "rgba(139, 92, 246, 0.2)" : "rgba(16, 185, 129, 0.25)";
        futBadge.style.color = isSim ? "#c4b5fd" : "#34d399";
        futBadge.style.fontWeight = "700";
      }

      safeRender("positions", () => renderPositions(d.positions));
      safeRender("coinBuyToggles", () => renderCoinBuyToggles(d));
      const maxBuyEl = document.getElementById("spot-max-buy-input");
      if (maxBuyEl && document.activeElement !== maxBuyEl && typeof d.maxSpotBuyUsdt === "number") {
        maxBuyEl.value = String(d.maxSpotBuyUsdt);
      }
      safeRender("shadowCaptures", () => renderShadowCaptures(d));
      safeRender("lossRecoveryMemory", () => renderLossRecoveryMemory(d));
      safeRender("fridayBenchmark", () => renderFridayBenchmark(d.fridayBenchmark));

      // Sincronizar badges numéricos de la barra inferior móvil (Spot y Futuros)
      const mobSpotDot = document.getElementById("mob-spot-dot");
      if (mobSpotDot) {
        const sc = Array.isArray(d.positions) ? d.positions.length : 0;
        mobSpotDot.textContent = String(sc);
        mobSpotDot.style.display = sc > 0 ? "flex" : "none";
      }
      const mobFutDot = document.getElementById("mob-fut-dot");
      if (mobFutDot) {
        const fc = Array.isArray(d.futuresTelemetry?.positions) ? d.futuresTelemetry.positions.length : 0;
        mobFutDot.textContent = String(fc);
        mobFutDot.style.display = fc > 0 ? "flex" : "none";
      }
      safeRender("radar", () => renderRadar(d.radar));
      safeRender("history", () => renderHistory(d.recentCycles));
      if (d.futuresTelemetry) {
        safeRender("futuresTelemetry", () => renderFuturesTelemetry(d.futuresTelemetry));
      }
      setConnection(true, d.pricesFresh);
    } catch (err) {
      console.warn("[tick error]", err);
      // Si falla, se conserva lo que hay en pantalla: no se borra nada
      setConnection(false, false);
    } finally {
      tickInFlight = false;
      if (tickTimer) clearTimeout(tickTimer);
      tickTimer = setTimeout(tick, 2000);
    }
  }
  // ---------- SISTEMA DE OJOS (VER / COMPRIMIR CADA SECCIÓN SIN RUIDO VISUAL) ----------
  const EYE_STORAGE_KEY = "cazador_eye_collapsed_v1";

  function loadCompressedSet() {
    try {
      const raw = localStorage.getItem(EYE_STORAGE_KEY);
      if (!raw) return new Set();
      const arr = JSON.parse(raw);
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  }

  function saveCompressedSet(set) {
    try {
      localStorage.setItem(EYE_STORAGE_KEY, JSON.stringify(Array.from(set)));
    } catch {}
  }

  function applySectionEyeState(targetId, isCompressed) {
    const bodyEl = document.getElementById(targetId);
    const btnEl = document.querySelector(`.btn-eye-toggle[data-eye-target="${targetId}"]`);
    if (bodyEl) {
      if (isCompressed) {
        bodyEl.classList.add("is-compressed");
      } else {
        bodyEl.classList.remove("is-compressed");
      }
    }
    if (btnEl) {
      if (isCompressed) {
        btnEl.classList.add("is-compressed");
        btnEl.innerHTML = "👁️ Ver";
      } else {
        btnEl.classList.remove("is-compressed");
        btnEl.innerHTML = "👁️ Comprimir";
      }
    }
    if (!isCompressed && targetId === "sec-body-spot-chart" && pnlChart) {
      setTimeout(() => { try { pnlChart.resize(); } catch {} }, 60);
    }
    if (!isCompressed && targetId === "sec-body-crossover" && crossoverChart) {
      setTimeout(() => { try { crossoverChart.resize(); } catch {} }, 60);
    }
  }

  function syncMasterEyeButton(compressedSet) {
    const masterBtn = document.getElementById("btn-master-eye-clean");
    if (!masterBtn) return;
    const noiseTargets = [
      "sec-body-session",
      "sec-body-wallet",
      "sec-body-recovery",
      "sec-body-crossover",
      "sec-body-spot-chart",
      "sec-body-strat-guide"
    ];
    const allCompressed = noiseTargets.every(id => compressedSet.has(id));
    if (allCompressed) {
      masterBtn.classList.add("is-compressed");
      masterBtn.innerHTML = "👁️ Expandir Todo";
    } else {
      masterBtn.classList.remove("is-compressed");
      masterBtn.innerHTML = "👁️ Modo Sin Ruido";
    }
  }

  function initEyeCollapsibleSections() {
    const compressedSet = loadCompressedSet();
    const eyeBtns = document.querySelectorAll(".btn-eye-toggle[data-eye-target]");

    eyeBtns.forEach(btn => {
      const targetId = btn.getAttribute("data-eye-target");
      if (!targetId) return;
      applySectionEyeState(targetId, compressedSet.has(targetId));

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const currentSet = loadCompressedSet();
        const willCompress = !currentSet.has(targetId);
        if (willCompress) {
          currentSet.add(targetId);
        } else {
          currentSet.delete(targetId);
        }
        saveCompressedSet(currentSet);
        applySectionEyeState(targetId, willCompress);
        syncMasterEyeButton(currentSet);
      });
    });

    syncMasterEyeButton(compressedSet);
  }

  window.toggleMasterCleanView = function () {
    const currentSet = loadCompressedSet();
    const noiseTargets = [
      "sec-body-session",
      "sec-body-wallet",
      "sec-body-recovery",
      "sec-body-crossover",
      "sec-body-spot-chart",
      "sec-body-strat-guide"
    ];
    const allCompressed = noiseTargets.every(id => currentSet.has(id));

    if (allCompressed) {
      // Expandir todo
      const allButtons = document.querySelectorAll(".btn-eye-toggle[data-eye-target]");
      allButtons.forEach(btn => {
        const id = btn.getAttribute("data-eye-target");
        if (id) {
          currentSet.delete(id);
          applySectionEyeState(id, false);
        }
      });
    } else {
      // Comprimir paneles secundarios para dejar vista limpia
      noiseTargets.forEach(id => {
        currentSet.add(id);
        applySectionEyeState(id, true);
      });
    }
    saveCompressedSet(currentSet);
    syncMasterEyeButton(currentSet);
  };

  // ---------- MICRO-SCALPING SIMULADOR ($100 VIRTUAL) ON/OFF SWITCH ----------
  window.updateMicroScalperUi = function (state) {
    const isEnabled = state && state.enabled === true;
    const badges = document.querySelectorAll(".micro-scalper-badge");
    const toggleBtns = document.querySelectorAll(".btn-micro-scalper-toggle");

    badges.forEach(b => {
      if (isEnabled) {
        b.textContent = "🟢 ACTIVO";
        b.style.background = "rgba(16, 185, 129, 0.2)";
        b.style.color = "#34d399";
        b.style.border = "1px solid rgba(16, 185, 129, 0.4)";
      } else {
        b.textContent = "🔴 APAGADO";
        b.style.background = "rgba(239, 68, 68, 0.2)";
        b.style.color = "#f87171";
        b.style.border = "1px solid rgba(239, 68, 68, 0.4)";
      }
    });

    toggleBtns.forEach(btn => {
      const textEl = btn.querySelector(".micro-scalper-btn-text");
      if (isEnabled) {
        btn.style.background = "linear-gradient(135deg, #ef4444, #b91c1c)";
        if (textEl) textEl.textContent = "Apagar Micro-Scalping";
        else btn.textContent = "⏹️ Apagar";
      } else {
        btn.style.background = "linear-gradient(135deg, #10b981, #059669)";
        if (textEl) textEl.textContent = "Encender Micro-Scalping";
        else btn.textContent = "⚡ Encender";
      }
    });
  };

  window.toggleMicroScalper = async function () {
    try {
      const res = await fetch("/api/micro-scalper/toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });
      if (res.ok) {
        const data = await res.json();
        window.updateMicroScalperUi(data.state);
      }
    } catch (e) {
      console.error("Error al alternar estado de MicroScalper:", e);
    }
  };

  window.resetMicroScalper = async function () {
    if (!confirm("¿Reiniciar el simulador de micro-scalping a $100.00 USDT y borrar operaciones simuladas?")) return;
    try {
      const res = await fetch("/api/micro-scalper/reset", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        window.updateMicroScalperUi(data.state);
        alert("Simulador de Micro-scalping reiniciado a $100.00 USDT limpios.");
      }
    } catch (e) {
      console.error("Error al reiniciar MicroScalper:", e);
    }
  };

  fetch("/api/micro-scalper/state")
    .then(r => r.json())
    .then(s => window.updateMicroScalperUi(s))
    .catch(() => {});

  // ========================================================
  // MÓDULO VISUAL DE PISOS, TECHOS & DETECCIÓN DE PATRONES
  // ========================================================
  let currentRangesData = {};
  let currentRangeFilter = "ALL";

  async function fetchMarketRanges(forceRefresh = false) {
    try {
      const url = `/api/ranges${forceRefresh ? "?refresh=true" : ""}`;
      const res = await fetch(url);
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ranges) {
        currentRangesData = data.ranges;
        renderMarketRangesCards();
        const updateEl = document.getElementById("ranges-last-update");
        if (updateEl) {
          const d = new Date();
          updateEl.textContent = `Actualizado: ${d.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
        }
      }
    } catch (e) {
      console.warn("Error cargando rangos de mercado:", e);
    }
  }

  function renderMarketRangesCards() {
    const grid = document.getElementById("ranges-cards-grid");
    if (!grid) return;

    const symbols = Object.keys(currentRangesData);
    if (symbols.length === 0) {
      grid.innerHTML = `<div style="padding:40px; text-align:center; color:#94a3b8; font-size:13px; grid-column:1/-1;">⏳ Cargando y calculando canales institucionales...</div>`;
      return;
    }

    const filtered = currentRangeFilter === "ALL" 
      ? symbols 
      : symbols.filter(s => s === currentRangeFilter || s.replace("USDT","") === currentRangeFilter);

    let html = "";
    filtered.forEach(sym => {
      const r = currentRangesData[sym];
      if (!r) return;

      const isPiso = r.zone === "PISO_COMPRA";
      const isTecho = r.zone === "TECHO_RESISTENCIA";
      const isMedia = r.zone === "ZONA_MEDIA";
      const isDownBreak = r.zone === "RUPTURA_BAJISTA";
      const isUpBreak = r.zone === "RUPTURA_ALCISTA";

      const zoneClass = isPiso ? "zone-piso" : isTecho ? "zone-techo" : isMedia ? "zone-media" : "";
      const badgeClass = isPiso ? "piso" : isTecho ? "techo" : isMedia ? "media" : "alerta";
      const badgeText = isPiso ? "🟢 EN PISO (COMPRA)" : isTecho ? "🔴 EN TECHO (RESISTENCIA)" : isMedia ? "🟡 ZONA MEDIA (PRECAUCIÓN)" : isDownBreak ? "🚨 RUPTURA BAJISTA" : "🚀 RUPTURA ALCISTA";

      const priceFmt = sym.includes("PEPE") ? r.curPrice.toFixed(8) : r.curPrice.toFixed(2);
      const pisoFmt = sym.includes("PEPE") ? r.effectivePiso.toFixed(8) : r.effectivePiso.toFixed(2);
      const techoFmt = sym.includes("PEPE") ? r.effectiveTecho.toFixed(8) : r.effectiveTecho.toFixed(2);
      const maxBuyFmt = sym.includes("PEPE") ? r.maxAllowedBuyPrice.toFixed(8) : r.maxAllowedBuyPrice.toFixed(2);

      const maxBuyPct = r.maxBuyPct || 25;
      const midZoneWidth = Math.max(0, 72 - maxBuyPct);
      const topZoneWidth = 28;

      const pinLeft = Math.max(2, Math.min(98, r.posInBandPct));

      const adviceBg = isPiso 
        ? "rgba(16, 185, 129, 0.12); border-color: rgba(16, 185, 129, 0.35); color: #6ee7b7;" 
        : isMedia 
        ? "rgba(245, 158, 11, 0.12); border-color: rgba(245, 158, 11, 0.35); color: #fde68a;" 
        : isTecho
        ? "rgba(239, 68, 68, 0.12); border-color: rgba(239, 68, 68, 0.35); color: #fca5a5;"
        : "rgba(168, 85, 247, 0.12); border-color: rgba(168, 85, 247, 0.35); color: #d8b4fe;";

      const shieldBadge = r.shieldActive 
        ? `<span style="font-size:10px; background:rgba(16,185,129,0.2); color:#34d399; border:1px solid rgba(16,185,129,0.4); padding:2px 7px; border-radius:4px; font-weight:700;">🛡️ CANDADO ACTIVO</span>`
        : `<span style="font-size:10px; background:rgba(239,68,68,0.2); color:#f87171; border:1px solid rgba(239,68,68,0.4); padding:2px 7px; border-radius:4px; font-weight:700;">⚠️ CANDADO INACTIVO</span>`;

      html += `
        <div class="range-card ${zoneClass}" id="card-range-${sym}">
          <!-- Cabecera de la Moneda -->
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="font-size:1.15rem; font-weight:800; color:#ffffff;">${sym}</span>
              ${shieldBadge}
            </div>
            <span class="range-zone-badge ${badgeClass}">${badgeText}</span>
          </div>

          <!-- Precio Actual y Ubicación -->
          <div style="display:flex; justify-content:space-between; align-items:baseline; background:rgba(0,0,0,0.25); border-radius:8px; padding:8px 12px; border:1px solid rgba(255,255,255,0.06);">
            <div>
              <span style="font-size:11px; color:#94a3b8; font-weight:600;">Precio en Vivo:</span>
              <div style="font-size:1.25rem; font-weight:800; color:#38bdf8;">$${priceFmt}</div>
            </div>
            <div style="text-align:right;">
              <span style="font-size:11px; color:#94a3b8; font-weight:600;">Ubicación en Canal:</span>
              <div style="font-size:1.05rem; font-weight:800; color:${isPiso ? '#34d399' : isMedia ? '#fbbf24' : '#f87171'};">
                ${r.posInBandPct.toFixed(1)}%
              </div>
            </div>
          </div>

          <!-- Termómetro / Medidor Visual de Rango -->
          <div>
            <div style="display:flex; justify-content:space-between; font-size:10px; font-weight:700; color:#94a3b8; margin-bottom:2px;">
              <span style="color:#34d399;">PISO: $${pisoFmt}</span>
              <span style="color:#fbbf24;">LÍMITE COMPRA (${maxBuyPct}%): $${maxBuyFmt}</span>
              <span style="color:#f87171;">TECHO: $${techoFmt}</span>
            </div>

            <div class="range-gauge-track">
              <!-- Zona Verde (Piso / Compra) -->
              <div class="range-gauge-section buy-zone" style="width: ${maxBuyPct}%;" title="Zona de Compra Segura (0% a ${maxBuyPct}%)">
                ZONA COMPRA
              </div>
              <!-- Zona Amarilla (Zona Media / Trampa) -->
              <div class="range-gauge-section mid-zone" style="width: ${midZoneWidth}%;" title="Zona Media / Espera (${maxBuyPct}% a 72%)">
                ESPERAR (NO COMPRAR)
              </div>
              <!-- Zona Roja (Techo / Distribución) -->
              <div class="range-gauge-section top-zone" style="width: ${topZoneWidth}%;" title="Zona de Techo / Resistencia (72% a 100%)">
                TECHO
              </div>
              <!-- Pin indicador móvil -->
              <div class="range-gauge-needle" style="left: ${pinLeft}%;" title="Precio actual: $${priceFmt} (${r.posInBandPct.toFixed(1)}%)"></div>
            </div>

            <div style="text-align:center; font-size:10px; color:#94a3b8; margin-top:4px;">
              Ancho del Rango: <b style="color:#f8fafc;">+${r.rangeWidthPct}%</b> de margen entre piso y techo.
            </div>
          </div>

          <!-- Patrón y Consejo del Asesor -->
          <div class="range-pattern-callout" style="background:${adviceBg}">
            <div style="font-weight:700; font-size:12px; margin-bottom:4px; display:flex; align-items:center; gap:6px;">
              <span>${r.pattern}</span>
            </div>
            <div style="font-size:11px; line-height:1.4;">
              ${r.actionAdvice}
            </div>
            <div style="margin-top:8px; padding-top:8px; border-top:1px dashed rgba(255,255,255,0.12); display:flex; justify-content:space-between; align-items:center; font-size:10px; color:#cbd5e1; flex-wrap:wrap; gap:6px;">
              <span>📉 Caída vs. Viernes ($${r.fridayAnchorPrice || r.effectiveTecho}): <b style="color:${(r.fridayDropPct || 0) >= 2.0 ? '#34d399' : '#f87171'};">-${(r.fridayDropPct || 0).toFixed(2)}%</b></span>
              <span>🎯 Gatillo Rebote Dinámico: <b style="color:#38bdf8;">+${(r.dynamicBounceTriggerPct || 0.30).toFixed(2)}%</b></span>
            </div>
          </div>

          <!-- Panel de Ajuste Manual de Rangos -->
          <div style="border-top:1px solid rgba(255,255,255,0.08); padding-top:12px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; flex-wrap:wrap; gap:8px;">
              <label style="font-size:11px; font-weight:700; color:#cbd5e1; display:flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" id="range-use-manual-${sym}" ${r.useManual ? "checked" : ""} style="cursor:pointer;" onchange="window.onRangeToggleManual('${sym}')">
                <span>Modificar Piso/Techo Manualmente</span>
              </label>
              <label style="font-size:11px; font-weight:700; color:#38bdf8; display:flex; align-items:center; gap:6px; cursor:pointer;" title="Si está activo, el bot tiene prohibido comprar fuera de la zona de piso">
                <input type="checkbox" id="range-shield-${sym}" ${r.shieldActive ? "checked" : ""} style="cursor:pointer;">
                <span>🛡️ Candado de Compra</span>
              </label>
            </div>

            <div class="range-form-grid" id="range-inputs-box-${sym}" style="opacity:${r.useManual ? '1' : '0.6'}; pointer-events:${r.useManual ? 'auto' : 'none'};">
              <div class="range-form-group">
                <label>Piso Manual ($):</label>
                <input type="number" step="any" class="range-input" id="range-input-piso-${sym}" value="${r.manualPiso || r.autoPiso}">
                <span style="font-size:9px; color:#64748b;">Auto: $${r.autoPiso}</span>
              </div>
              <div class="range-form-group">
                <label>Techo Manual ($):</label>
                <input type="number" step="any" class="range-input" id="range-input-techo-${sym}" value="${r.manualTecho || r.autoTecho}">
                <span style="font-size:9px; color:#64748b;">Auto: $${r.autoTecho}</span>
              </div>
              <div class="range-form-group" style="grid-column:1/-1;">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <label>Zona de Compra Permitida:</label>
                  <span id="range-pct-val-${sym}" style="font-size:11px; font-weight:800; color:#34d399;">${maxBuyPct}% del rango</span>
                </div>
                <input type="range" min="10" max="45" step="5" value="${maxBuyPct}" id="range-slider-buy-${sym}" style="width:100%; cursor:pointer;" oninput="document.getElementById('range-pct-val-${sym}').textContent = this.value + '% del rango'">
              </div>
            </div>

            <!-- Botones de Acción de la Tarjeta -->
            <div style="display:flex; gap:8px; margin-top:10px;">
              <button onclick="window.saveRangeSettings('${sym}')" class="btn-refresh" style="flex:1; background:linear-gradient(135deg, #0284c7, #0369a1); color:#ffffff; font-weight:700; border:none; padding:8px 12px; border-radius:6px; cursor:pointer; font-size:11px;">
                💾 Guardar Rango & Candado
              </button>
              <button onclick="window.resetRangeSettings('${sym}')" style="background:rgba(255,255,255,0.08); color:#cbd5e1; border:1px solid rgba(255,255,255,0.15); padding:8px 10px; border-radius:6px; cursor:pointer; font-size:11px;" title="Restaurar a cálculo automático">
                🔄 Auto
              </button>
            </div>
          </div>
        </div>
      `;
    });

    grid.innerHTML = html;
  }

  window.onRangeToggleManual = function (sym) {
    const chk = document.getElementById(`range-use-manual-${sym}`);
    const box = document.getElementById(`range-inputs-box-${sym}`);
    if (chk && box) {
      box.style.opacity = chk.checked ? "1" : "0.6";
      box.style.pointerEvents = chk.checked ? "auto" : "none";
    }
  };

  window.saveRangeSettings = async function (sym) {
    try {
      const useManual = document.getElementById(`range-use-manual-${sym}`)?.checked ?? false;
      const shieldActive = document.getElementById(`range-shield-${sym}`)?.checked ?? true;
      const pisoVal = document.getElementById(`range-input-piso-${sym}`)?.value;
      const techoVal = document.getElementById(`range-input-techo-${sym}`)?.value;
      const sliderVal = document.getElementById(`range-slider-buy-${sym}`)?.value;

      const payload = {
        symbol: sym,
        useManual,
        shieldActive,
        manualPiso: useManual && pisoVal ? parseFloat(pisoVal) : null,
        manualTecho: useManual && techoVal ? parseFloat(techoVal) : null,
        maxBuyPct: sliderVal ? parseFloat(sliderVal) : 25
      };

      const res = await fetch("/api/ranges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const data = await res.json();
        if (data.range) {
          currentRangesData[sym] = data.range;
          renderMarketRangesCards();
        }
      }
    } catch (e) {
      console.error("Error guardando rango:", e);
    }
  };

  window.resetRangeSettings = async function (sym) {
    try {
      const payload = {
        symbol: sym,
        useManual: false,
        manualPiso: null,
        manualTecho: null
      };

      const res = await fetch("/api/ranges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const data = await res.json();
        if (data.range) {
          currentRangesData[sym] = data.range;
          renderMarketRangesCards();
          if (currentMacroSymbol === sym) {
            syncMacroChartLines();
          }
        }
      }
    } catch (e) {
      console.error("Error restaurando auto rango:", e);
    }
  };

  // ========================================================
  // GRÁFICO DE VELAS INTERACTIVO: CANAL MULTI-SEMANA
  // ========================================================
  let macroChart = null;
  let macroCandleSeries = null;
  let macroVolumeSeries = null;
  let macroPisoLine = null;
  let macroTechoLine = null;
  let macroIdealBuyLine = null;
  let macroIdealSellLine = null;
  let macroDcaLine = null;
  let macroEntryLine = null;
  let currentMacroSymbol = "BTCUSDT";
  let currentMacroTf = "4h";

  function initMacroRangesChart() {
    const container = document.getElementById("macro-ranges-chart");
    if (!container || !window.LightweightCharts) return;

    container.innerHTML = "";

    macroChart = window.LightweightCharts.createChart(container, {
      width: container.clientWidth || 800,
      height: 460,
      layout: {
        background: { type: "solid", color: "#0d111a" },
        textColor: "#94a3b8",
        fontSize: 12,
        fontFamily: "'JetBrains Mono', monospace"
      },
      grid: {
        vertLines: { color: "rgba(255, 255, 255, 0.04)" },
        horzLines: { color: "rgba(255, 255, 255, 0.04)" }
      },
      crosshair: {
        mode: window.LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: "rgba(56, 189, 248, 0.4)", width: 1, style: 3 },
        horzLine: { color: "rgba(56, 189, 248, 0.4)", width: 1, style: 3 }
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.1)",
        scaleMargins: { top: 0.1, bottom: 0.18 }
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.1)",
        timeVisible: true,
        secondsVisible: false
      }
    });

    macroCandleSeries = macroChart.addCandlestickSeries({
      upColor: "#10b981",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#10b981",
      wickDownColor: "#ef4444"
    });

    macroVolumeSeries = macroChart.addHistogramSeries({
      color: "rgba(56, 189, 248, 0.2)",
      priceFormat: { type: "volume" },
      priceScaleId: "",
      scaleMargins: { top: 0.85, bottom: 0 }
    });

    window.addEventListener("resize", () => {
      if (macroChart && container) {
        macroChart.applyOptions({ width: container.clientWidth });
      }
    });

    loadMacroChartData(currentMacroSymbol, currentMacroTf);
  }

  window.onMacroRangesTabActivated = function () {
    if (!macroChart) {
      initMacroRangesChart();
    } else {
      setTimeout(() => {
        const container = document.getElementById("macro-ranges-chart");
        if (container && macroChart) {
          macroChart.applyOptions({ width: container.clientWidth });
          macroChart.timeScale().fitContent();
        }
      }, 150);
    }
  };

  async function loadMacroChartData(symbol, tf) {
    currentMacroSymbol = symbol;
    currentMacroTf = tf;

    try {
      const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${tf}&limit=250`;
      const res = await fetch(url);
      if (!res.ok) return;
      const klines = await res.json();
      if (!Array.isArray(klines) || klines.length === 0) return;

      const candles = [];
      const volumes = [];
      for (const k of klines) {
        const t = Math.floor(k[0] / 1000);
        const o = parseFloat(k[1]), h = parseFloat(k[2]), l = parseFloat(k[3]), c = parseFloat(k[4]);
        const v = parseFloat(k[5]);
        candles.push({ time: t, open: o, high: h, low: l, close: c });
        volumes.push({
          time: t,
          value: v,
          color: c >= o ? "rgba(16, 185, 129, 0.25)" : "rgba(239, 68, 68, 0.25)"
        });
      }

      if (macroCandleSeries) macroCandleSeries.setData(candles);
      if (macroVolumeSeries) macroVolumeSeries.setData(volumes);
      if (macroChart) macroChart.timeScale().fitContent();

      const lastCandle = candles[candles.length - 1];
      const livePriceEl = document.getElementById("macro-chart-live-price");
      if (livePriceEl && lastCandle) {
        const pFmt = symbol.includes("PEPE") ? lastCandle.close.toFixed(8) : lastCandle.close.toFixed(2);
        livePriceEl.textContent = `$${pFmt}`;
      }

      // Sincronizar líneas de Piso, Techo y Compra
      syncMacroChartLines();
    } catch (e) {
      console.warn("Error cargando klines para gráfico macro:", e);
    }
  }

  function syncMacroChartLines() {
    if (!macroCandleSeries) return;

    const r = currentRangesData[currentMacroSymbol];
    const pisoInput = document.getElementById("macro-input-piso");
    const techoInput = document.getElementById("macro-input-techo");
    const shieldInput = document.getElementById("macro-input-shield");

    // Determinar valores de piso y techo
    let piso = r?.effectivePiso || 0;
    let techo = r?.effectiveTecho || 0;

    if (pisoInput && (!pisoInput.value || document.activeElement !== pisoInput)) {
      pisoInput.value = (r?.manualPiso || r?.autoPiso || piso) || "";
    }
    if (techoInput && (!techoInput.value || document.activeElement !== techoInput)) {
      techoInput.value = (r?.manualTecho || r?.autoTecho || techo) || "";
    }
    if (shieldInput && r) {
      shieldInput.checked = r.shieldActive !== false;
    }

    piso = parseFloat(pisoInput?.value) || piso;
    techo = parseFloat(techoInput?.value) || techo;

    // Buscar si tenemos posición abierta en esta moneda
    let entryPrice = null;
    let posQty = 0;
    if (window.latestPositions && Array.isArray(window.latestPositions)) {
      const pos = window.latestPositions.find(p => p.symbol === currentMacroSymbol || p.id === currentMacroSymbol);
      if (pos) {
        entryPrice = pos.buyPrice;
        posQty = pos.qty;
      }
    }

    // Calcular Puntos Ideales de Compra, Venta y DCA
    const rangeSpan = (techo > piso) ? (techo - piso) : 0;
    const isPepe = currentMacroSymbol.includes("PEPE");
    const idealBuy = r?.idealBuyPrice || Number((piso + rangeSpan * 0.10).toFixed(isPepe ? 8 : 2));
    const idealSell = r?.idealSellPrice || Number((techo - rangeSpan * 0.04).toFixed(isPepe ? 8 : 2));
    const dcaTarget = r?.dcaTargetPrice || Number((piso + rangeSpan * 0.05).toFixed(isPepe ? 8 : 2));
    const channelGain = (idealBuy > 0 && idealSell > idealBuy) ? (((idealSell - idealBuy) / idealBuy) * 100) : (rangeSpan > 0 ? (rangeSpan / piso) * 100 : 0);

    // Actualizar las 4 tarjetas de Puntos Ideales
    const cardBuy = document.getElementById("macro-ideal-buy-val");
    const cardSell = document.getElementById("macro-ideal-sell-val");
    const cardDca = document.getElementById("macro-ideal-dca-val");
    const cardGain = document.getElementById("macro-channel-gain-val");

    if (cardBuy && idealBuy > 0) cardBuy.textContent = `$${idealBuy.toFixed(2)}`;
    if (cardSell && idealSell > 0) cardSell.textContent = `$${idealSell.toFixed(2)}`;
    if (cardDca && dcaTarget > 0) cardDca.textContent = `$${dcaTarget.toFixed(2)}`;
    if (cardGain && channelGain > 0) cardGain.textContent = `+${channelGain.toFixed(2)}% NETO`;

    // Actualizar etiquetas visuales
    const lblPiso = document.getElementById("macro-live-piso-lbl");
    const lblTecho = document.getElementById("macro-live-techo-lbl");
    const lblEntry = document.getElementById("macro-live-entry-lbl");
    const tagEntry = document.getElementById("macro-entry-tag");
    const targetDca = document.getElementById("dca-piso-target");

    if (lblPiso) lblPiso.textContent = piso ? piso.toFixed(2) : "--";
    if (lblTecho) lblTecho.textContent = techo ? techo.toFixed(2) : "--";
    if (targetDca) targetDca.textContent = dcaTarget ? `$${dcaTarget.toFixed(2)}` : (piso ? `$${piso.toFixed(2)}` : "$58,500");

    if (entryPrice && lblEntry && tagEntry) {
      lblEntry.textContent = entryPrice.toFixed(2);
      tagEntry.style.display = "inline-flex";
    } else if (tagEntry) {
      tagEntry.style.display = "none";
    }

    // Remover líneas anteriores
    if (macroPisoLine) {
      try { macroCandleSeries.removePriceLine(macroPisoLine); } catch(e) {}
      macroPisoLine = null;
    }
    if (macroIdealBuyLine) {
      try { macroCandleSeries.removePriceLine(macroIdealBuyLine); } catch(e) {}
      macroIdealBuyLine = null;
    }
    if (macroTechoLine) {
      try { macroCandleSeries.removePriceLine(macroTechoLine); } catch(e) {}
      macroTechoLine = null;
    }
    if (macroIdealSellLine) {
      try { macroCandleSeries.removePriceLine(macroIdealSellLine); } catch(e) {}
      macroIdealSellLine = null;
    }
    if (macroDcaLine) {
      try { macroCandleSeries.removePriceLine(macroDcaLine); } catch(e) {}
      macroDcaLine = null;
    }
    if (macroEntryLine) {
      try { macroCandleSeries.removePriceLine(macroEntryLine); } catch(e) {}
      macroEntryLine = null;
    }

    // 1. Trazar línea de Piso
    if (piso > 0) {
      macroPisoLine = macroCandleSeries.createPriceLine({
        price: piso,
        color: "#059669",
        lineWidth: 1,
        lineStyle: window.LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: `PISO ($${piso.toFixed(2)})`
      });
    }

    // 2. Trazar línea de COMPRA IDEAL (zona de disparo recomendada)
    if (idealBuy > 0) {
      macroIdealBuyLine = macroCandleSeries.createPriceLine({
        price: idealBuy,
        color: "#10b981",
        lineWidth: 2,
        lineStyle: window.LightweightCharts.LineStyle.Solid,
        axisLabelVisible: true,
        title: `🟢 COMPRA IDEAL ($${idealBuy.toFixed(2)})`
      });
    }

    // 3. Trazar línea de Techo
    if (techo > 0) {
      macroTechoLine = macroCandleSeries.createPriceLine({
        price: techo,
        color: "#dc2626",
        lineWidth: 1,
        lineStyle: window.LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: `TECHO ($${techo.toFixed(2)})`
      });
    }

    // 4. Trazar línea de VENTA IDEAL (salida antes del rechazo)
    if (idealSell > 0) {
      macroIdealSellLine = macroCandleSeries.createPriceLine({
        price: idealSell,
        color: "#ef4444",
        lineWidth: 2,
        lineStyle: window.LightweightCharts.LineStyle.Solid,
        axisLabelVisible: true,
        title: `🔴 VENTA IDEAL ($${idealSell.toFixed(2)})`
      });
    }

    // 5. Trazar línea de RECOMPRA / DCA (si tenemos posición abierta y el precio está por encima)
    if (entryPrice && entryPrice > piso && dcaTarget > 0) {
      macroDcaLine = macroCandleSeries.createPriceLine({
        price: dcaTarget,
        color: "#38bdf8",
        lineWidth: 2,
        lineStyle: window.LightweightCharts.LineStyle.Dashed,
        axisLabelVisible: true,
        title: `💎 PROMEDIAR AQUÍ ($${dcaTarget.toFixed(2)})`
      });
    }

    // 6. Trazar línea de Entrada Actual
    if (entryPrice && entryPrice > 0) {
      macroEntryLine = macroCandleSeries.createPriceLine({
        price: entryPrice,
        color: "#f59e0b",
        lineWidth: 2,
        lineStyle: window.LightweightCharts.LineStyle.Dashed,
        axisLabelVisible: true,
        title: `📍 TU COMPRA ($${entryPrice.toFixed(2)})`
      });
    }

    // Actualizar Diagnóstico Didáctico DCA
    const dcaTextEl = document.getElementById("dca-explanation-text");
    if (dcaTextEl) {
      if (entryPrice && piso > 0 && techo > piso) {
        const distFromPisoPct = (((entryPrice - piso) / (techo - piso)) * 100).toFixed(0);
        const dcaHypotheticalQty = 50 / piso; // $50 invertidos en el piso
        const totalTokens = (posQty || 0.00159) + dcaHypotheticalQty;
        const totalInvested = ((posQty || 0.00159) * entryPrice) + 50;
        const newAvgBuyPrice = totalInvested / totalTokens;
        const dropPctToFloor = (((entryPrice - piso) / entryPrice) * 100).toFixed(2);

        dcaTextEl.innerHTML = `
          • Comprado en <b>$${entryPrice.toFixed(2)}</b> (ubicado al <b>${distFromPisoPct}% del canal</b>, zona alta).<br>
          • 💡 <b>Si el mercado visita el piso ($${piso.toFixed(2)} / -${dropPctToFloor}%):</b> compras un lote DCA de $50 y tu precio promedio baja a <b>$${newAvgBuyPrice.toFixed(2)}</b>.<br>
          • En el primer rebote al centro del canal ($${((piso + techo) / 2).toFixed(2)}) se vende todo en ganancia líquida asegurada en USDT.<br>
          • 🚫 <b>Por qué no comprar en $62k:</b> En canal lateral, comprar arriba te deja atrapado. El bot ahora respeta este piso y no comprará fuera de él.
        `;
      } else {
        dcaTextEl.innerHTML = `
          • Moneda sin posición abierta activa.<br>
          • Si el precio visita el piso ($${piso.toFixed(2)}), el bot tiene permiso de comprar con Trailing Buy.<br>
          • En zona media o techo, las compras permanecen bloqueadas para no atrapar capital.
        `;
      }
    }
  }

  window.onMacroChartChangeSymbol = function (sym) {
    const sel = document.getElementById("macro-chart-sym-select");
    if (sel) sel.value = sym;
    const inputPiso = document.getElementById("macro-input-piso");
    const inputTecho = document.getElementById("macro-input-techo");
    if (inputPiso) inputPiso.value = "";
    if (inputTecho) inputTecho.value = "";
    loadMacroChartData(sym, currentMacroTf);
  };

  window.onMacroChartChangeTf = function (tf) {
    const btns = document.querySelectorAll(".macro-tf-btn");
    btns.forEach(b => {
      if (b.getAttribute("data-tf") === tf) {
        b.style.background = "rgba(56,189,248,0.25)";
        b.style.border = "1px solid #38bdf8";
        b.style.color = "#38bdf8";
        b.classList.add("active");
      } else {
        b.style.background = "transparent";
        b.style.border = "none";
        b.style.color = "#94a3b8";
        b.classList.remove("active");
      }
    });
    loadMacroChartData(currentMacroSymbol, tf);
  };

  window.onMacroLinesInputChange = function () {
    syncMacroChartLines();
  };

  window.saveMacroChartRange = async function () {
    const sym = currentMacroSymbol;
    const piso = parseFloat(document.getElementById("macro-input-piso")?.value);
    const techo = parseFloat(document.getElementById("macro-input-techo")?.value);
    const shieldActive = document.getElementById("macro-input-shield")?.checked ?? true;

    if (!piso || !techo || piso <= 0 || techo <= piso) {
      alert("Por favor ingresa valores válidos (el Techo debe ser mayor al Piso).");
      return;
    }

    try {
      const payload = {
        symbol: sym,
        useManual: true,
        manualPiso: piso,
        manualTecho: techo,
        shieldActive,
        maxBuyPct: 25
      };

      const res = await fetch("/api/ranges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const data = await res.json();
        if (data.range) {
          currentRangesData[sym] = data.range;
          syncMacroChartLines();
          renderMarketRangesCards();
          alert(`✅ Rango de ${sym} guardado con éxito:\nPiso: $${piso} | Techo: $${techo}\nEl bot tiene el candado activo.`);
        }
      }
    } catch (e) {
      console.error("Error guardando rango desde gráfico:", e);
    }
  };

  window.autoDetectMacroChartRange = async function () {
    const sym = currentMacroSymbol;
    const r = currentRangesData[sym];
    if (r) {
      const pInput = document.getElementById("macro-input-piso");
      const tInput = document.getElementById("macro-input-techo");
      if (pInput) pInput.value = r.autoPiso;
      if (tInput) tInput.value = r.autoTecho;
      syncMacroChartLines();
    }
  };

  function initMarketRangesModule() {
    // Filtros por moneda
    const filterPills = document.querySelectorAll(".ranges-pill");
    filterPills.forEach(btn => {
      btn.addEventListener("click", () => {
        filterPills.forEach(b => {
          b.style.background = "rgba(255,255,255,0.08)";
          b.style.color = "#cbd5e1";
          b.classList.remove("active");
        });
        btn.style.background = "#38bdf8";
        btn.style.color = "#0f172a";
        btn.classList.add("active");
        currentRangeFilter = btn.getAttribute("data-sym") || "ALL";
        renderMarketRangesCards();
      });
    });

    // Botón recalcular todo
    const btnRecalc = document.getElementById("btn-recalc-all-ranges");
    if (btnRecalc) {
      btnRecalc.addEventListener("click", async () => {
        btnRecalc.textContent = "⏳ Calculando...";
        await fetchMarketRanges(true);
        btnRecalc.innerHTML = "<span>🔄</span> Recalcular Pisos/Techos Auto";
      });
    }

    // Carga inicial y timer cada 25s
    fetchMarketRanges().then(() => {
      initMacroRangesChart();
    });
    setInterval(() => {
      const tabRanges = document.getElementById("tab-ranges");
      if (tabRanges && tabRanges.classList.contains("active")) {
        fetchMarketRanges(false);
      }
    }, 25000);
  }

  // ---------- SALA DE ENTRENAMIENTO SCALPING MANUAL + GRÁFICO EN VIVO ----------
  let scalpChartTimer = null;
  let scalpLiveTickerTimer = null;
  let lastScalpChartData = null;
  let lastTutorNotifiedSig = "";
  let ignoredTutorSignalKey = "";
  window._scalpLivePrices = window._scalpLivePrices || {};
  window._simClosingIds = window._simClosingIds || new Set();

  async function closeSimulatedPosition(posId, triggerBtn, posSymbol) {
    const key = String(posId || posSymbol || "").trim();
    if (!key || window._simClosingIds.has(key)) return;
    window._simClosingIds.add(key);
    const origText = triggerBtn ? triggerBtn.textContent : "";
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "⏳ Cerrando…";
      triggerBtn.style.opacity = "0.7";
    }
    try {
      const posObj = (window._latestFutPositions || []).find((p) => (p.id && p.id === posId) || (posSymbol && p.symbol === posSymbol) || p.symbol === posId);
      const symToSend = posSymbol || (posObj ? posObj.symbol : undefined);
      const livePrice = symToSend && window._scalpLivePrices ? window._scalpLivePrices[symToSend] : undefined;
      const res = await fetch("/api/futures/sim-manual-close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: posId || symToSend, symbol: symToSend, livePrice })
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.success) {
        if (Array.isArray(d.openPositions)) {
          window._latestFutPositions = d.openPositions.filter((p) => !window._simClosingIds.has(p.id || p.symbol));
        } else {
          window._latestFutPositions = (window._latestFutPositions || []).filter(
            (p) => (posId ? p.id !== posId : p.symbol !== symToSend)
          );
        }
        updateScalpLivePnlBox();
        if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
        const net = Number(d.closedTrade?.netPnlUsdt || 0);
        const freeBal = d.virtualBalanceUsdt !== undefined ? Number(d.virtualBalanceUsdt) : null;
        const eqBal = d.totalEquityUsdt !== undefined ? Number(d.totalEquityUsdt) : freeBal;
        const curEl = document.getElementById("fut-dev-cur-balance");
        if (curEl && eqBal !== null) {
          curEl.textContent = (window._latestFutPositions || []).length > 0
            ? `$${eqBal.toFixed(3)} USDT (Libre $${freeBal.toFixed(2)})`
            : `$${freeBal.toFixed(3)} USDT`;
        }
        const balStr = eqBal !== null ? ` | Patrimonio: $${eqBal.toFixed(3)}` : "";
        if (typeof showToast === "function") showToast(`✅ Posición cerrada: ${net >= 0 ? "+" : ""}${net.toFixed(3)} USDT${balStr}`);
        tick();
        refreshScalpChart();
        refreshScalpRadar();
        setTimeout(() => {
          window._simClosingIds.delete(key);
        }, 2000);
      } else {
        window._simClosingIds.delete(key);
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.textContent = `⚠️ ${d.error || "Reintentar cerrar"}`;
          triggerBtn.style.opacity = "1";
        }
        if (typeof showToast === "function") showToast(`⚠️ ${d.error || "No se pudo cerrar la posición"}`);
      }
    } catch (err) {
      window._simClosingIds.delete(key);
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origText || "⚡ SALIR VOLUNTARIAMENTE";
        triggerBtn.style.opacity = "1";
      }
      if (typeof showToast === "function") showToast(`⚠️ Error de red al cerrar posición`);
    }
  }
  window._closeSimPos = closeSimulatedPosition;

  async function refreshScalpLivePrices() {
    const positions = window._latestFutPositions || [];
    const symEl = document.getElementById("scalp-symbol");
    const symSet = new Set(positions.map((p) => p.symbol));
    if (symEl && symEl.value) symSet.add(symEl.value);
    const syms = Array.from(symSet);
    if (syms.length === 0) return;
    try {
      const q = encodeURIComponent(JSON.stringify(syms));
      let arr = null;
      try {
        const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbols=${q}`);
        if (r.ok) arr = await r.json();
      } catch {}
      if (!Array.isArray(arr)) {
        const r2 = await fetch(`https://api.binance.com/api/v3/ticker/price?symbols=${q}`);
        if (r2.ok) arr = await r2.json();
      }
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const p = parseFloat(item.price || "0");
          if (item.symbol && p > 0) {
            window._scalpLivePrices[item.symbol] = p;
          }
        }
        const curSym = symEl ? symEl.value : "";
        if (curSym && window._scalpLivePrices[curSym]) {
          const pEl = document.getElementById("scalp-live-price");
          const lp = window._scalpLivePrices[curSym];
          if (pEl) pEl.textContent = "$" + lp.toFixed(lp < 1 ? 4 : 2);
        }
        if (positions.length > 0) {
          updateScalpLivePnlBox();
        }
      }
    } catch {}
  }

  function playTutorBeep(isExit) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = isExit ? 880 : 660;
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.22);
    } catch {}
  }

  async function refreshScalpRadar() {
    const box = document.getElementById("scalp-tutor-alert-box");
    const titleEl = document.getElementById("scalp-tutor-alert-title");
    const descEl = document.getElementById("scalp-tutor-alert-desc");
    const actEl = document.getElementById("scalp-tutor-alert-actions");
    if (!box || !titleEl || !descEl || !actEl) return;

    try {
      const res = await fetch("/api/futures/scalp-radar");
      if (!res.ok) return;
      const d = await res.json();
      const bal = Number(d.virtualBalanceUsdt ?? 10).toFixed(2);
      const autoBtn = document.getElementById("scalp-btn-auto-entry");
      if (autoBtn && typeof d.autoEntryManualExit === "boolean") {
        const on = d.autoEntryManualExit;
        autoBtn.dataset.enabled = on ? "1" : "0";
        autoBtn.textContent = on ? "🤖 Auto-Entradas: ON (Tú Sales)" : "🤖 Auto-Entradas: OFF";
        autoBtn.style.background = on ? "linear-gradient(135deg,#10b981,#059669)" : "rgba(148,163,184,0.15)";
        autoBtn.style.borderColor = on ? "#34d399" : "rgba(148,163,184,0.4)";
        autoBtn.style.color = on ? "#fff" : "#cbd5e1";
      }
      const invBtn = document.getElementById("scalp-btn-inverse");
      if (invBtn && typeof d.autoEntryInverse === "boolean") {
        const inv = d.autoEntryInverse;
        invBtn.dataset.enabled = inv ? "1" : "0";
        invBtn.textContent = inv ? "🔄 Inverso: ON (Fade)" : "🔄 Inverso: OFF";
        invBtn.style.background = inv ? "linear-gradient(135deg,#a855f7,#7c3aed)" : "rgba(148,163,184,0.15)";
        invBtn.style.borderColor = inv ? "#c084fc" : "rgba(148,163,184,0.4)";
        invBtn.style.color = inv ? "#fff" : "#cbd5e1";
      }
      if (Array.isArray(d.slClosed) && d.slClosed.length > 0) {
        d.slClosed.forEach((tr) => {
          if (typeof showToast === "function") {
            showToast(`🛑 Stop Loss automático ejecutado en ${tr.symbol} ${tr.side}: ${Number(tr.netPnlUsdt).toFixed(3)} USDT (${Number(tr.roePct).toFixed(1)}% ROE)`);
          }
        });
        tick();
      }
      if (d.autoEntered) {
        const ae = d.autoEntered;
        playTutorBeep(false);
        if (typeof showToast === "function") {
          showToast(`🤖 ¡Auto-Entrada! ${ae.symbol} ${ae.side} ${ae.leverage}x @ $${Number(ae.entryPrice).toFixed(4)} — ¡Ahora TÚ decides cuándo salir!`);
        }
        const symSel = document.getElementById("scalp-symbol");
        if (symSel) {
          if (!Array.from(symSel.options).some((o) => o.value === ae.symbol)) {
            const opt = document.createElement("option");
            opt.value = ae.symbol;
            opt.textContent = ae.symbol;
            symSel.appendChild(opt);
          }
          symSel.value = ae.symbol;
          refreshScalpChart();
        }
        tick();
      }
      if (Array.isArray(d.openPositions)) {
        window._latestFutPositions = d.openPositions.filter((p) => !window._simClosingIds.has(p.id || p.symbol));
        updateScalpLivePnlBox();
        if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
      }
      if (Array.isArray(d.hotCoins) && d.hotCoins.length > 0) {
        const hotEl = document.getElementById("scalp-hot-coins-list");
        const symSel = document.getElementById("scalp-symbol");
        if (hotEl) {
          hotEl.innerHTML = d.hotCoins.map((c) => {
            const shortName = c.symbol.replace("USDT", "");
            const isUp = c.chg24h >= 0;
            const col = isUp ? "#34d399" : "#f87171";
            const bg = isUp ? "rgba(16,185,129,0.14)" : "rgba(239,68,68,0.14)";
            const bd = isUp ? "rgba(16,185,129,0.4)" : "rgba(239,68,68,0.4)";
            return `<button type="button" class="btn-scalp-hot-coin" data-sym="${c.symbol}" style="background:${bg}; border:1px solid ${bd}; color:${col}; padding:4px 9px; border-radius:6px; font-size:11px; font-weight:700; cursor:pointer;" title="Volumen 24h: $${c.volumeM}M | Rango 24h: ${c.range24hPct}%">${isUp ? "🔥" : "⚡"} ${shortName} ${isUp ? "+" : ""}${c.chg24h}% <span style="opacity:0.8; font-size:10px;">(Rng ${c.range24hPct}%)</span></button>`;
          }).join("");
          hotEl.querySelectorAll(".btn-scalp-hot-coin").forEach((b) => {
            b.addEventListener("click", () => {
              const targetSym = b.dataset.sym;
              if (!targetSym || !symSel) return;
              if (!Array.from(symSel.options).some((o) => o.value === targetSym)) {
                const opt = document.createElement("option");
                opt.value = targetSym;
                opt.textContent = targetSym;
                symSel.appendChild(opt);
              }
              symSel.value = targetSym;
              refreshScalpChart();
              refreshScalpLivePrices();
            });
          });
        }
      }

      // Prioridad 1: Si hay posición abierta, mostrar Monitor de Salida del Tutor ("SALIR YA")
      if (d.exitAdvice) {
        const ex = d.exitAdvice;
        const isProfit = ex.liveNetUsdt >= 0;
        const borderCol = ex.shouldExitNow
          ? (ex.tone === "take_profit" ? "#10b981" : "#f59e0b")
          : "rgba(56,189,248,0.45)";
        box.style.borderColor = borderCol;
        box.style.background = ex.shouldExitNow
          ? (ex.tone === "take_profit" ? "rgba(16,185,129,0.14)" : "rgba(245,158,11,0.14)")
          : "rgba(15,23,42,0.92)";

        titleEl.innerHTML = `${ex.shouldExitNow ? "🔔" : "👁️"} Operación Activa: <b>${ex.symbol} ${ex.side}</b> · <span style="color:${isProfit ? "#34d399" : "#f87171"};">${isProfit ? "+" : ""}${ex.liveNetUsdt.toFixed(3)} USDT (${isProfit ? "+" : ""}${ex.roePct.toFixed(1)}% ROE)</span> · Saldo libre: $${bal}`;
        descEl.textContent = ex.message;

        const exitStateKey = `exit_${ex.positionId}_${ex.shouldExitNow ? "1" : "0"}`;
        if (actEl.dataset.stateKey !== exitStateKey) {
          actEl.dataset.stateKey = exitStateKey;
          actEl.innerHTML = `
            <button type="button" id="btn-tutor-view-pair" style="background:rgba(56,189,248,0.18); color:#7dd3fc; border:1px solid rgba(56,189,248,0.4); padding:7px 11px; border-radius:7px; font-size:11px; font-weight:700; cursor:pointer;">📊 Ver ${ex.symbol.replace("USDT", "")}</button>
            <button type="button" id="btn-tutor-exit-now" data-id="${ex.positionId}" style="background:${ex.shouldExitNow ? "linear-gradient(135deg,#10b981,#059669)" : "#ef4444"}; color:#fff; border:none; padding:8px 14px; border-radius:7px; font-size:12px; font-weight:800; cursor:pointer;">${ex.shouldExitNow ? "💰 SALIR YA (Recomendado)" : "⚡ SALIR AHORA"}</button>
          `;
          const viewBtn = document.getElementById("btn-tutor-view-pair");
          if (viewBtn) {
            viewBtn.onclick = () => {
              const symSel = document.getElementById("scalp-symbol");
              if (symSel && symSel.value !== ex.symbol) {
                symSel.value = ex.symbol;
                refreshScalpChart();
              }
            };
          }
          const exitBtn = document.getElementById("btn-tutor-exit-now");
          if (exitBtn) {
            exitBtn.onclick = () => closeSimulatedPosition(exitBtn.dataset.id, exitBtn);
          }
        }

        if (ex.shouldExitNow && lastTutorNotifiedSig !== `exit_${ex.positionId}_${ex.tone}`) {
          lastTutorNotifiedSig = `exit_${ex.positionId}_${ex.tone}`;
          playTutorBeep(true);
          if (typeof showToast === "function") showToast(`🔔 Tutor Scalping: ${ex.message}`);
        }
        return;
      }

      // Prioridad 2: Si hay señal clara de entrada ("ENTRAR YA")
      const sig = d.signal;
      const sigKey = sig ? `${sig.symbol}_${sig.side}` : "";
      if (sig && sigKey !== ignoredTutorSignalKey) {
        const isLong = sig.side === "LONG";
        box.style.borderColor = isLong ? "rgba(16,185,129,0.8)" : "rgba(239,68,68,0.8)";
        box.style.background = isLong ? "rgba(16,185,129,0.14)" : "rgba(239,68,68,0.14)";
        titleEl.innerHTML = `🔔 ¡OPORTUNIDAD DE SCALPING DETECTADA! — <span style="color:${isLong ? "#34d399" : "#f87171"};">${sig.symbol} ${sig.side} ${sig.suggestedLeverage}x</span> (Margen $${Number(sig.suggestedMargin).toFixed(2)} | SL -${sig.suggestedSlPct}% | TP +${sig.suggestedTpPct}%) · Saldo: $${bal}`;
        descEl.textContent = sig.reason;
        const enterStateKey = `enter_${sigKey}`;
        if (actEl.dataset.stateKey !== enterStateKey) {
          actEl.dataset.stateKey = enterStateKey;
          actEl.innerHTML = `
            <button type="button" id="btn-tutor-enter-now" style="background:${isLong ? "linear-gradient(135deg,#10b981,#059669)" : "linear-gradient(135deg,#ef4444,#dc2626)"}; color:#fff; border:none; padding:8px 14px; border-radius:7px; font-size:12px; font-weight:800; cursor:pointer; box-shadow:0 0 12px rgba(16,185,129,0.35);">🚀 ENTRAR YA (${sig.side} SIMULADO)</button>
            <button type="button" id="btn-tutor-ignore" style="background:rgba(255,255,255,0.08); color:#cbd5e1; border:1px solid rgba(255,255,255,0.18); padding:7px 10px; border-radius:7px; font-size:11px; font-weight:700; cursor:pointer;">⏭️ Ignorar</button>
          `;
        }

        // No sobreescribir los inputs del usuario (par, margen, apalancamiento, SL, TP) durante el refresco automático cada 3s.
        // El botón ENTRAR YA usa directamente la señal sugerida.

        const enterBtn = document.getElementById("btn-tutor-enter-now");
        if (enterBtn) {
          enterBtn.onclick = async () => {
            enterBtn.disabled = true;
            enterBtn.textContent = "Abriendo…";
            const rOpen = await fetch("/api/futures/sim-manual-open", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                symbol: sig.symbol,
                side: sig.side,
                marginUsdt: sig.suggestedMargin,
                leverage: sig.suggestedLeverage,
                slPct: sig.suggestedSlPct,
                tpPct: sig.suggestedTpPct
              })
            });
            const doRes = await rOpen.json();
            if (rOpen.ok && doRes.success) {
              if (doRes.position) {
                window._latestFutPositions = [...(window._latestFutPositions || []), { ...doRes.position, curPrice: doRes.position.entryPrice, priceMovePct: 0, floatingPnlUsdt: 0, floatingRoePct: 0 }];
                updateScalpLivePnlBox();
                if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
              }
              if (typeof showToast === "function") showToast(`🚀 ${sig.side} abierto en ${sig.symbol} (Simulador)`);
              tick();
              refreshScalpChart();
              refreshScalpRadar();
            } else {
              const boxEl = document.getElementById("scalp-live-pnl-content");
              if (boxEl) boxEl.innerHTML = `<span style="color:#f87171;">⚠️ ${doRes.error || "No se pudo abrir"}</span>`;
              if (typeof showToast === "function") showToast(`⚠️ ${doRes.error || "No se pudo abrir"}`);
              enterBtn.disabled = false;
              enterBtn.textContent = `🚀 ENTRAR YA (${sig.side} SIMULADO)`;
            }
          };
        }
        const ignBtn = document.getElementById("btn-tutor-ignore");
        if (ignBtn) {
          ignBtn.onclick = () => {
            ignoredTutorSignalKey = sigKey;
            refreshScalpRadar();
          };
        }

        if (lastTutorNotifiedSig !== `entry_${sigKey}`) {
          lastTutorNotifiedSig = `entry_${sigKey}`;
          playTutorBeep(false);
          if (typeof showToast === "function") showToast(`🔔 ¡Entrada ${sig.side} en ${sig.symbol} lista en tu Sala de Scalping!`);
        }
        return;
      }

      // Sin señal limpia todavía
      box.style.borderColor = "rgba(148,163,184,0.28)";
      box.style.background = "rgba(15,23,42,0.9)";
      titleEl.innerHTML = `📡 Escaneando ${d.scannedCount || 6} mercados en vivo · Saldo Simulado: <b style="color:#34d399;">$${bal} USDT</b>`;
      descEl.textContent = "Esperando alineación limpia (Tendencia 15m + Pullback/Giro 5m + RSI sano + CVD real). Apenas aparezca una oportunidad, saltará la alerta con botón ENTRAR YA.";
      actEl.dataset.stateKey = "idle";
      actEl.innerHTML = "";
    } catch {}
  }

  function updateScalpLivePnlBox() {
    const symEl = document.getElementById("scalp-symbol");
    const boxEl = document.getElementById("scalp-live-pnl-content");
    if (!symEl || !boxEl) return;
    const positions = (window._latestFutPositions || []).filter(
      (p) => !window._simClosingIds.has(p.id || p.symbol)
    );
    if (positions.length === 0) {
      if (boxEl.dataset.posKey !== "empty") {
        boxEl.dataset.posKey = "empty";
        boxEl.innerHTML = `Sin posición abierta en simulador. Analiza las tarjetas del Tutor y presiona <b>ENTRAR YA</b>, <b>LONG</b> o <b>SHORT</b>.`;
      }
      if (typeof window._syncFuturesFloatingPip === "function") {
        window._syncFuturesFloatingPip();
      }
      return;
    }

    const posKey = positions.map((p) => p.id || p.symbol).join("|");
    const needsRebuild = boxEl.dataset.posKey !== posKey;
    if (needsRebuild) {
      boxEl.dataset.posKey = posKey;
      boxEl.innerHTML = positions.map((pos) => {
        const pid = pos.id || pos.symbol;
        const sideColor = pos.side === "LONG" ? "#34d399" : "#f87171";
        return `
          <div class="scalp-live-card" data-pos-id="${pid}" style="border:1px solid rgba(148,163,184,0.4); background:rgba(15,23,42,0.5); border-radius:8px; padding:8px; margin-bottom:6px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
              <span><b>${pos.symbol}</b> <b style="color:${sideColor};">${pos.side} ${pos.leverage}x</b> ($${pos.marginUsdt.toFixed(2)})</span>
              <b class="slp-net" style="font-size:15px;">$0.000 USDT</b>
            </div>
            <div class="slp-row" style="display:flex; justify-content:space-between; font-size:12px; font-weight:700; margin-bottom:5px;">
              <span class="slp-move">Precio: 0.00%</span>
              <span class="slp-roe">Ganancia ROE: 0.00%</span>
            </div>
            <div style="font-size:10.5px; color:#94a3b8; display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px; margin-bottom:7px;">
              <span>Ent: <b>$${pos.entryPrice.toFixed(4)}</b></span>
              <span>Vivo: <b class="slp-price" style="color:#f8fafc;">$${pos.entryPrice.toFixed(4)}</b> <span class="slp-time" style="font-size:9px; color:#64748b;"></span></span>
              <span style="color:#f87171;">SL: $${pos.stopLossPrice.toFixed(4)}</span>
              <span style="color:#34d399;">TP: $${pos.trailingTriggerPrice.toFixed(4)}</span>
            </div>
            <button type="button" class="btn-fut-sim-close" data-id="${pid}" data-symbol="${pos.symbol}" style="width:100%; background:#ef4444; color:#fff; border:none; padding:7px; border-radius:6px; font-size:11.5px; font-weight:800; cursor:pointer;">⚡ SALIR VOLUNTARIAMENTE</button>
          </div>
        `;
      }).join("");
      boxEl.querySelectorAll(".btn-fut-sim-close").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          closeSimulatedPosition(btn.dataset.id, btn, btn.dataset.symbol);
        });
      });
    }

    const tickTime = new Date().toLocaleTimeString();
    positions.forEach((pos) => {
      const pid = pos.id || pos.symbol;
      const card = Array.from(boxEl.querySelectorAll(".scalp-live-card")).find((el) => el.dataset.posId === pid);
      if (!card) return;
      const liveTickerP = window._scalpLivePrices && window._scalpLivePrices[pos.symbol];
      const chartP = lastScalpChartData && lastScalpChartData.symbol === pos.symbol ? lastScalpChartData.curPrice : 0;
      const curP = liveTickerP || chartP || pos.curPrice || pos.entryPrice;
      const pctMove = pos.side === "LONG"
        ? (curP - pos.entryPrice) / pos.entryPrice
        : (pos.entryPrice - curP) / pos.entryPrice;
      const priceMovePct = pctMove * 100;
      const liveGross = pos.notionalUsdt * pctMove;
      const openFee = pos.openFeeUsdt !== undefined ? pos.openFeeUsdt : pos.notionalUsdt * 0.0005;
      const exitFee = pos.notionalUsdt * 0.0005;
      const liveNet = liveGross - openFee - exitFee;
      const roe = pos.marginUsdt > 0 ? (liveNet / pos.marginUsdt) * 100 : 0;
      const isWin = liveNet >= 0;
      const color = isWin ? "#34d399" : "#f87171";
      const sign = isWin ? "+" : "";
      const pSign = priceMovePct >= 0 ? "+" : "";

      card.style.borderColor = isWin ? "rgba(16,185,129,0.5)" : "rgba(239,68,68,0.5)";
      card.style.background = isWin ? "rgba(16,185,129,0.10)" : "rgba(239,68,68,0.10)";
      const netEl = card.querySelector(".slp-net");
      if (netEl) { netEl.textContent = `${sign}$${liveNet.toFixed(3)} USDT`; netEl.style.color = color; }
      const rowEl = card.querySelector(".slp-row");
      if (rowEl) rowEl.style.color = color;
      const moveEl = card.querySelector(".slp-move");
      if (moveEl) moveEl.textContent = `Precio: ${pSign}${priceMovePct.toFixed(2)}%`;
      const roeEl = card.querySelector(".slp-roe");
      if (roeEl) roeEl.textContent = `Ganancia ROE: ${sign}${roe.toFixed(2)}%`;
      const priceEl = card.querySelector(".slp-price");
      if (priceEl) priceEl.textContent = `$${curP.toFixed(4)}`;
      const timeEl = card.querySelector(".slp-time");
      if (timeEl) timeEl.textContent = `(${tickTime})`;
      const btnEl = card.querySelector(".btn-fut-sim-close");
      if (btnEl && !btnEl.disabled) {
        btnEl.style.background = isWin ? "linear-gradient(135deg,#10b981,#059669)" : "#ef4444";
        btnEl.textContent = `⚡ SALIR VOLUNTARIAMENTE (${sign}$${liveNet.toFixed(3)} | ${sign}${roe.toFixed(1)}%)`;
      }
    });
    if (typeof window._syncFuturesFloatingPip === "function") {
      window._syncFuturesFloatingPip();
    }
  }

  // 🎛️ Estado del Gráfico Pro Interactivo (Zoom, Pan, Crosshair, Regla y Planificador LONG/SHORT arrastrable)
  const scalpChartState = {
    visibleCount: 68,
    panOffset: 0,
    hover: null,
    tool: null, // null | "plan_long" | "plan_short" | "ruler"
    plan: null, // { side, symbol, entry, sl, tp, customEntry }
    ruler: null, // { x1, y1, p1, idx1, x2, y2, p2, idx2 }
    drag: null, // { kind: "tp"|"sl"|"entry"|"pan"|"ruler", startX, startPan }
    layout: null,
    listenersBound: false,
  };
  window._scalpChartState = scalpChartState;

  function fmtChartPrice(p) {
    if (!Number.isFinite(p)) return "0";
    if (p < 0.01) return p.toFixed(6);
    if (p < 1) return p.toFixed(4);
    if (p < 100) return p.toFixed(3);
    return p.toFixed(2);
  }

  function updateScalpPlanBar() {
    const bar = document.getElementById("scalp-plan-bar");
    const sumEl = document.getElementById("scalp-plan-summary");
    const execBtn = document.getElementById("scalp-btn-exec-plan");
    const clearBtn = document.getElementById("scalp-tool-clear");
    const bLong = document.getElementById("scalp-tool-plan-long");
    const bShort = document.getElementById("scalp-tool-plan-short");
    const bRuler = document.getElementById("scalp-tool-ruler");

    if (bLong) {
      bLong.style.background = scalpChartState.tool === "plan_long" ? "linear-gradient(135deg,#10b981,#059669)" : "rgba(16,185,129,0.14)";
      bLong.style.color = scalpChartState.tool === "plan_long" ? "#fff" : "#34d399";
    }
    if (bShort) {
      bShort.style.background = scalpChartState.tool === "plan_short" ? "linear-gradient(135deg,#ef4444,#dc2626)" : "rgba(239,68,68,0.14)";
      bShort.style.color = scalpChartState.tool === "plan_short" ? "#fff" : "#f87171";
    }
    if (bRuler) {
      bRuler.style.background = scalpChartState.tool === "ruler" ? "linear-gradient(135deg,#0284c7,#0369a1)" : "rgba(56,189,248,0.12)";
      bRuler.style.color = scalpChartState.tool === "ruler" ? "#fff" : "#7dd3fc";
    }
    if (clearBtn) {
      clearBtn.style.display = (scalpChartState.plan || scalpChartState.ruler || scalpChartState.tool) ? "inline-block" : "none";
    }
    if (typeof updateScalpRsiTrafficPill === "function" && lastScalpChartData) {
      updateScalpRsiTrafficPill(lastScalpChartData);
    }
    if (!bar || !sumEl) return;

    const plan = scalpChartState.plan;
    if (!plan) {
      if (scalpChartState.tool === "ruler") {
        bar.style.display = "flex";
        sumEl.innerHTML = "📐 <b>Regla activa:</b> haz clic y arrastra entre dos puntos del gráfico para medir % y velas.";
        if (execBtn) execBtn.style.display = "none";
      } else {
        bar.style.display = "none";
      }
      return;
    }

    const margin = parseFloat(document.getElementById("scalp-margin")?.value || "2.5") || 2.5;
    const lev = parseInt(document.getElementById("scalp-lev")?.value || "5", 10) || 5;
    const slPct = Math.abs((plan.sl - plan.entry) / plan.entry) * 100;
    const tpPct = Math.abs((plan.tp - plan.entry) / plan.entry) * 100;
    const rr = slPct > 0 ? tpPct / slPct : 0;
    const feeRoe = 0.1 * lev;
    const slRoe = slPct * lev + feeRoe;
    const tpRoe = Math.max(0, tpPct * lev - feeRoe);
    const slUsd = (margin * slRoe) / 100;
    const tpUsd = (margin * tpRoe) / 100;
    const isLong = plan.side === "LONG";

    bar.style.display = "flex";
    bar.style.borderColor = isLong ? "rgba(16,185,129,0.45)" : "rgba(239,68,68,0.45)";
    sumEl.innerHTML =
      `<b style="color:${isLong ? "#34d399" : "#f87171"};">${isLong ? "🟢 PLAN LONG" : "🔴 PLAN SHORT"}</b> · ` +
      `Ent: <b>$${fmtChartPrice(plan.entry)}</b> · ` +
      `<span style="color:#f87171;">SL $${fmtChartPrice(plan.sl)} (-${slPct.toFixed(2)}% / -$${slUsd.toFixed(2)})</span> · ` +
      `<span style="color:#34d399;">TP $${fmtChartPrice(plan.tp)} (+${tpPct.toFixed(2)}% / +$${tpUsd.toFixed(2)})</span> · ` +
      `<b style="color:${rr >= 2 ? "#34d399" : "#fbbf24"};">RR 1:${rr.toFixed(1)}</b>`;
    if (execBtn) {
      execBtn.style.display = "inline-block";
      execBtn.textContent = isLong ? "🚀 Ejecutar LONG" : "🚀 Ejecutar SHORT";
      execBtn.style.background = isLong
        ? "linear-gradient(135deg,#10b981,#059669)"
        : "linear-gradient(135deg,#ef4444,#dc2626)";
    }
  }

  function syncPlanToInputs() {
    const plan = scalpChartState.plan;
    if (!plan || !plan.entry) return;
    const slPct = Math.max(0.2, Math.min(10, Math.abs((plan.sl - plan.entry) / plan.entry) * 100));
    const tpPct = Math.max(0.5, Math.min(20, Math.abs((plan.tp - plan.entry) / plan.entry) * 100));
    const slEl = document.getElementById("scalp-sl");
    const tpEl = document.getElementById("scalp-tp");
    if (slEl) slEl.value = slPct.toFixed(2);
    if (tpEl) tpEl.value = tpPct.toFixed(2);
    if (slEl) slEl.dispatchEvent(new Event("input", { bubbles: true }));
    updateScalpPlanBar();
  }

  function startPlanOnChart(side) {
    const data = lastScalpChartData;
    if (!data || !data.curPrice) return;
    const entry = data.curPrice;
    const slPct = parseFloat(document.getElementById("scalp-sl")?.value || "0.9") || 0.9;
    const tpPct = parseFloat(document.getElementById("scalp-tp")?.value || "2.2") || 2.2;
    const sl = side === "LONG" ? entry * (1 - slPct / 100) : entry * (1 + slPct / 100);
    const tp = side === "LONG" ? entry * (1 + tpPct / 100) : entry * (1 - tpPct / 100);
    scalpChartState.tool = side === "LONG" ? "plan_long" : "plan_short";
    scalpChartState.ruler = null;
    scalpChartState.plan = { side, symbol: data.symbol, entry, sl, tp, customEntry: false };
    updateScalpPlanBar();
    drawScalpCanvas(data);
  }

  function bindScalpChartInteractions() {
    if (scalpChartState.listenersBound) return;
    const canvas = document.getElementById("scalp-chart-canvas");
    if (!canvas) return;
    scalpChartState.listenersBound = true;

    const getPos = (evt) => {
      const rect = canvas.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };
    const priceFromY = (y) => {
      const L = scalpChartState.layout;
      if (!L) return 0;
      const clamped = Math.max(L.padT, Math.min(L.padT + L.plotH, y));
      return L.maxP - ((clamped - L.padT) / L.plotH) * (L.maxP - L.minP);
    };
    const yFromPrice = (p) => {
      const L = scalpChartState.layout;
      if (!L) return 0;
      return L.padT + ((L.maxP - p) / (L.maxP - L.minP)) * L.plotH;
    };
    const idxFromX = (x) => {
      const L = scalpChartState.layout;
      if (!L) return 0;
      const rel = Math.floor((x - L.padL) / L.step);
      return Math.max(0, Math.min(L.sliceLen - 1, rel)) + L.startIdx;
    };

    const hitTestPlan = (y) => {
      const plan = scalpChartState.plan;
      if (!plan || !scalpChartState.layout) return null;
      const tol = 14;
      if (Math.abs(y - yFromPrice(plan.tp)) <= tol) return "tp";
      if (Math.abs(y - yFromPrice(plan.sl)) <= tol) return "sl";
      if (Math.abs(y - yFromPrice(plan.entry)) <= tol) return "entry";
      return null;
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (!lastScalpChartData || !scalpChartState.layout) return;
      canvas.setPointerCapture(e.pointerId);
      const { x, y } = getPos(e);

      if (scalpChartState.tool === "ruler") {
        const p = priceFromY(y);
        const idx = idxFromX(x);
        scalpChartState.ruler = { x1: x, y1: y, p1: p, idx1: idx, x2: x, y2: y, p2: p, idx2: idx };
        scalpChartState.drag = { kind: "ruler" };
        drawScalpCanvas(lastScalpChartData);
        return;
      }

      const handle = hitTestPlan(y);
      if (handle) {
        scalpChartState.drag = { kind: handle };
        canvas.style.cursor = "ns-resize";
        return;
      }

      // Pan (arrastrar velas izquierda/derecha)
      scalpChartState.drag = { kind: "pan", startX: x, startPan: scalpChartState.panOffset };
      canvas.style.cursor = "grabbing";
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!lastScalpChartData || !scalpChartState.layout) return;
      const { x, y } = getPos(e);
      scalpChartState.hover = { x, y };

      const drag = scalpChartState.drag;
      if (drag) {
        if (drag.kind === "ruler" && scalpChartState.ruler) {
          scalpChartState.ruler.x2 = x;
          scalpChartState.ruler.y2 = y;
          scalpChartState.ruler.p2 = priceFromY(y);
          scalpChartState.ruler.idx2 = idxFromX(x);
          drawScalpCanvas(lastScalpChartData);
          return;
        }
        if ((drag.kind === "tp" || drag.kind === "sl" || drag.kind === "entry") && scalpChartState.plan) {
          const p = priceFromY(y);
          const plan = scalpChartState.plan;
          if (drag.kind === "tp") {
            const minTp = plan.side === "LONG" ? plan.entry * 1.003 : plan.entry * 0.997;
            plan.tp = plan.side === "LONG" ? Math.max(minTp, p) : Math.min(minTp, p);
          } else if (drag.kind === "sl") {
            const maxSl = plan.side === "LONG" ? plan.entry * 0.998 : plan.entry * 1.002;
            plan.sl = plan.side === "LONG" ? Math.min(maxSl, p) : Math.max(maxSl, p);
          } else if (drag.kind === "entry") {
            const delta = p - plan.entry;
            plan.entry = p;
            plan.sl += delta;
            plan.tp += delta;
            plan.customEntry = true;
          }
          syncPlanToInputs();
          drawScalpCanvas(lastScalpChartData);
          return;
        }
        if (drag.kind === "pan") {
          const step = scalpChartState.layout.step || 8;
          const deltaBars = Math.round((x - drag.startX) / step);
          const total = (lastScalpChartData.candles || []).length;
          const maxPan = Math.max(0, total - scalpChartState.visibleCount);
          scalpChartState.panOffset = Math.max(0, Math.min(maxPan, drag.startPan + deltaBars));
          drawScalpCanvas(lastScalpChartData);
          return;
        }
      } else {
        const hit = hitTestPlan(y);
        canvas.style.cursor = hit ? "ns-resize" : (scalpChartState.tool === "ruler" ? "crosshair" : "crosshair");
      }
      drawScalpCanvas(lastScalpChartData);
    });

    const endDrag = () => {
      scalpChartState.drag = null;
      canvas.style.cursor = "crosshair";
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("pointerleave", () => {
      scalpChartState.hover = null;
      if (!scalpChartState.drag && lastScalpChartData) drawScalpCanvas(lastScalpChartData);
    });

    canvas.addEventListener("dblclick", () => {
      if (scalpChartState.plan && lastScalpChartData?.curPrice) {
        const plan = scalpChartState.plan;
        const delta = lastScalpChartData.curPrice - plan.entry;
        plan.entry = lastScalpChartData.curPrice;
        plan.sl += delta;
        plan.tp += delta;
        plan.customEntry = false;
        syncPlanToInputs();
        drawScalpCanvas(lastScalpChartData);
      }
    });

    canvas.addEventListener("wheel", (e) => {
      if (!lastScalpChartData) return;
      e.preventDefault();
      const total = (lastScalpChartData.candles || []).length;
      const stepZoom = e.deltaY > 0 ? 10 : -10;
      scalpChartState.visibleCount = Math.max(24, Math.min(total, scalpChartState.visibleCount + stepZoom));
      scalpChartState.panOffset = Math.min(scalpChartState.panOffset, Math.max(0, total - scalpChartState.visibleCount));
      drawScalpCanvas(lastScalpChartData);
    }, { passive: false });

    // Botones de la barra de herramientas Pro
    document.getElementById("scalp-tool-plan-long")?.addEventListener("click", () => {
      if (scalpChartState.tool === "plan_long") {
        scalpChartState.tool = null;
        scalpChartState.plan = null;
        updateScalpPlanBar();
        if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
      } else {
        startPlanOnChart("LONG");
      }
    });
    document.getElementById("scalp-tool-plan-short")?.addEventListener("click", () => {
      if (scalpChartState.tool === "plan_short") {
        scalpChartState.tool = null;
        scalpChartState.plan = null;
        updateScalpPlanBar();
        if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
      } else {
        startPlanOnChart("SHORT");
      }
    });
    document.getElementById("scalp-tool-ruler")?.addEventListener("click", () => {
      if (scalpChartState.tool === "ruler") {
        scalpChartState.tool = null;
        scalpChartState.ruler = null;
      } else {
        scalpChartState.tool = "ruler";
        scalpChartState.plan = null;
        scalpChartState.ruler = null;
      }
      updateScalpPlanBar();
      if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
    });
    document.getElementById("scalp-tool-clear")?.addEventListener("click", () => {
      scalpChartState.tool = null;
      scalpChartState.plan = null;
      scalpChartState.ruler = null;
      updateScalpPlanBar();
      if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
    });
    document.getElementById("scalp-zoom-in")?.addEventListener("click", () => {
      if (!lastScalpChartData) return;
      scalpChartState.visibleCount = Math.max(24, scalpChartState.visibleCount - 14);
      drawScalpCanvas(lastScalpChartData);
    });
    document.getElementById("scalp-zoom-out")?.addEventListener("click", () => {
      if (!lastScalpChartData) return;
      const total = (lastScalpChartData.candles || []).length;
      scalpChartState.visibleCount = Math.min(total, scalpChartState.visibleCount + 14);
      drawScalpCanvas(lastScalpChartData);
    });
    document.getElementById("scalp-zoom-reset")?.addEventListener("click", () => {
      scalpChartState.visibleCount = 68;
      scalpChartState.panOffset = 0;
      if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
    });
    document.getElementById("scalp-btn-exec-plan")?.addEventListener("click", () => {
      const plan = scalpChartState.plan;
      if (!plan) return;
      syncPlanToInputs();
      const targetBtn = document.getElementById(plan.side === "LONG" ? "scalp-btn-long" : "scalp-btn-short");
      scalpChartState.tool = null;
      scalpChartState.plan = null;
      updateScalpPlanBar();
      if (targetBtn) targetBtn.click();
    });

    // Sincronizar si el usuario cambia SL / TP desde los inputs o botones de modo
    ["scalp-sl", "scalp-tp", "scalp-margin", "scalp-lev"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", () => {
        if (scalpChartState.drag) return;
        const plan = scalpChartState.plan;
        if (!plan) return;
        const slPct = parseFloat(document.getElementById("scalp-sl")?.value || "0.9") || 0.9;
        const tpPct = parseFloat(document.getElementById("scalp-tp")?.value || "2.2") || 2.2;
        plan.sl = plan.side === "LONG" ? plan.entry * (1 - slPct / 100) : plan.entry * (1 + slPct / 100);
        plan.tp = plan.side === "LONG" ? plan.entry * (1 + tpPct / 100) : plan.entry * (1 - tpPct / 100);
        updateScalpPlanBar();
        if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
      });
    });
  }

  function drawScalpCanvas(data) {
    bindScalpChartInteractions();
    const canvas = document.getElementById("scalp-chart-canvas");
    if (!canvas || !data || !Array.isArray(data.candles) || data.candles.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 50) return;
    const H = Math.round(rect.height) || 365;
    const W = rect.width;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    const padL = 8, padR = 72, padT = 14, padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    ctx.clearRect(0, 0, W, H);

    const allCandles = data.candles;
    const allEma20 = data.ema20Series || [];
    const allEma50 = data.ema50Series || [];
    const total = allCandles.length;
    const vis = Math.max(24, Math.min(total, scalpChartState.visibleCount));
    const pan = Math.max(0, Math.min(total - vis, scalpChartState.panOffset));
    const endIdx = total - pan;
    const startIdx = Math.max(0, endIdx - vis);
    const candles = allCandles.slice(startIdx, endIdx);
    const ema20Slice = allEma20.slice(startIdx, endIdx);
    const ema50Slice = allEma50.slice(startIdx, endIdx);

    // Si cambió de moneda, limpiar plan/regla anterior
    if (scalpChartState.plan && scalpChartState.plan.symbol !== data.symbol) {
      scalpChartState.plan = null;
      scalpChartState.tool = null;
      updateScalpPlanBar();
    }
    // Si el plan sigue activo sin entrada personalizada, actualizar entrada al precio vivo
    if (scalpChartState.plan && !scalpChartState.plan.customEntry && data.curPrice > 0 && !scalpChartState.drag) {
      const p = scalpChartState.plan;
      const slPct = Math.abs((p.sl - p.entry) / p.entry);
      const tpPct = Math.abs((p.tp - p.entry) / p.entry);
      p.entry = data.curPrice;
      p.sl = p.side === "LONG" ? p.entry * (1 - slPct) : p.entry * (1 + slPct);
      p.tp = p.side === "LONG" ? p.entry * (1 + tpPct) : p.entry * (1 - tpPct);
      updateScalpPlanBar();
    }

    const positions = window._latestFutPositions || [];
    const activePos = positions.find((p) => p.symbol === data.symbol);

    let minP = Infinity, maxP = -Infinity, maxVol = 0;
    for (const c of candles) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
      if ((c.volQuote || 0) > maxVol) maxVol = c.volQuote || 0;
    }
    for (const e of ema20Slice) {
      if (e < minP) minP = e;
      if (e > maxP) maxP = e;
    }
    for (const e of ema50Slice) {
      if (e < minP) minP = e;
      if (e > maxP) maxP = e;
    }
    if (activePos) {
      minP = Math.min(minP, activePos.stopLossPrice, activePos.trailingTriggerPrice || activePos.entryPrice, activePos.entryPrice);
      maxP = Math.max(maxP, activePos.stopLossPrice, activePos.trailingTriggerPrice || activePos.entryPrice, activePos.entryPrice);
    }
    if (scalpChartState.plan) {
      const pl = scalpChartState.plan;
      minP = Math.min(minP, pl.sl, pl.tp, pl.entry);
      maxP = Math.max(maxP, pl.sl, pl.tp, pl.entry);
    }
    const span = maxP - minP || maxP * 0.01 || 1;
    minP -= span * 0.09;
    maxP += span * 0.09;
    const yOf = (price) => padT + ((maxP - price) / (maxP - minP)) * plotH;
    const step = plotW / candles.length;

    scalpChartState.layout = {
      W, H, padL, padR, padT, padB, plotW, plotH,
      minP, maxP, startIdx, sliceLen: candles.length, step
    };

    // Grid horizontal + eje Y derecho
    ctx.strokeStyle = "rgba(148,163,184,0.08)";
    ctx.lineWidth = 1;
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10.5px system-ui, sans-serif";
    for (let i = 0; i <= 5; i++) {
      const pVal = minP + ((maxP - minP) * i) / 5;
      const y = yOf(pVal);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.fillText(fmtChartPrice(pVal), W - padR + 6, y + 3.5);
    }

    // Histograma de volumen sutil en el 18% inferior
    if (maxVol > 0) {
      const volMaxH = plotH * 0.18;
      const bodyW = Math.max(2, step * 0.62);
      candles.forEach((c, idx) => {
        const cx = padL + idx * step + step / 2;
        const vh = ((c.volQuote || 0) / maxVol) * volMaxH;
        ctx.fillStyle = c.c >= c.o ? "rgba(16,185,129,0.16)" : "rgba(239,68,68,0.16)";
        ctx.fillRect(cx - bodyW / 2, padT + plotH - vh, bodyW, vh);
      });
    }

    // Velas japonesas
    const bodyW = Math.max(2, step * 0.64);
    candles.forEach((c, idx) => {
      const cx = padL + idx * step + step / 2;
      const isUp = c.c >= c.o;
      const col = isUp ? "#10b981" : "#ef4444";
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx, yOf(c.h));
      ctx.lineTo(cx, yOf(c.l));
      ctx.stroke();
      const yO = yOf(c.o);
      const yC = yOf(c.c);
      const top = Math.min(yO, yC);
      const h = Math.max(1.5, Math.abs(yO - yC));
      ctx.fillRect(cx - bodyW / 2, top, bodyW, h);
    });

    // EMA50 (violeta) + EMA20 (dorado)
    const drawLineSeries = (arr, color, width) => {
      if (arr.length !== candles.length) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      arr.forEach((val, idx) => {
        const cx = padL + idx * step + step / 2;
        const cy = yOf(val);
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
    };
    drawLineSeries(ema50Slice, "rgba(167,139,250,0.8)", 1.5);
    drawLineSeries(ema20Slice, "#f59e0b", 1.9);

    const drawPriceTagRight = (y, text, bgColor, textColor = "#fff") => {
      const boxH = 17;
      const boxY = Math.max(padT, Math.min(padT + plotH - boxH, y - boxH / 2));
      ctx.fillStyle = bgColor;
      ctx.fillRect(W - padR + 1, boxY, padR - 2, boxH);
      ctx.fillStyle = textColor;
      ctx.font = "bold 10px system-ui, sans-serif";
      ctx.fillText(text, W - padR + 5, boxY + 12);
    };

    const drawHLine = (price, color, label, dashed = true) => {
      const y = yOf(price);
      ctx.save();
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.restore();
      if (label) {
        ctx.fillStyle = color;
        ctx.font = "bold 10.5px system-ui, sans-serif";
        ctx.fillText(label, padL + 6, Math.max(padT + 11, y - 4));
      }
      drawPriceTagRight(y, fmtChartPrice(price), color, "#090d16");
    };

    // 🎯 CAJA DE PLANIFICACIÓN ESTILO TRADINGVIEW (ARRRASTRABLE ANTES DE ENTRAR)
    if (scalpChartState.plan) {
      const pl = scalpChartState.plan;
      const yEnt = yOf(pl.entry);
      const yTp = yOf(pl.tp);
      const ySl = yOf(pl.sl);
      const boxLeft = padL + plotW * 0.25;
      const boxW = plotW * 0.75;

      // Zona verde (Ganancia)
      ctx.fillStyle = "rgba(16,185,129,0.18)";
      ctx.fillRect(boxLeft, Math.min(yEnt, yTp), boxW, Math.abs(yTp - yEnt));
      // Zona roja (Pérdida)
      ctx.fillStyle = "rgba(239,68,68,0.18)";
      ctx.fillRect(boxLeft, Math.min(yEnt, ySl), boxW, Math.abs(ySl - yEnt));

      const margin = parseFloat(document.getElementById("scalp-margin")?.value || "2.5") || 2.5;
      const lev = parseInt(document.getElementById("scalp-lev")?.value || "5", 10) || 5;
      const slPct = Math.abs((pl.sl - pl.entry) / pl.entry) * 100;
      const tpPct = Math.abs((pl.tp - pl.entry) / pl.entry) * 100;
      const rr = slPct > 0 ? tpPct / slPct : 0;
      const slUsd = (margin * (slPct * lev + 0.1 * lev)) / 100;
      const tpUsd = (margin * Math.max(0, tpPct * lev - 0.1 * lev)) / 100;

      // Líneas + manijas arrastrables TP / SL / Entrada
      const drawDragHandle = (y, color, text, isCenter = false) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = isCenter ? 1.8 : 2.1;
        ctx.beginPath();
        ctx.moveTo(boxLeft, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();

        // Círculo manija a la izquierda de la caja
        ctx.fillStyle = "#090d16";
        ctx.beginPath();
        ctx.arc(boxLeft, y, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Etiqueta flotante clara
        ctx.font = "bold 10.5px system-ui, sans-serif";
        const tw = ctx.measureText(text).width + 12;
        const bx = boxLeft + 10;
        const by = Math.max(padT + 2, Math.min(padT + plotH - 18, y - 9));
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(bx, by, tw, 18, 4) : ctx.fillRect(bx, by, tw, 18);
        ctx.fill();
        ctx.fillStyle = "#090d16";
        ctx.fillText(text, bx + 6, by + 12.5);
        drawPriceTagRight(y, fmtChartPrice(isCenter ? pl.entry : (color === "#34d399" ? pl.tp : pl.sl)), color, "#090d16");
      };

      drawDragHandle(yTp, "#34d399", `🎯 TP +${tpPct.toFixed(2)}% (+$${tpUsd.toFixed(2)}) ↕`);
      drawDragHandle(ySl, "#f87171", `🛑 SL -${slPct.toFixed(2)}% (-$${slUsd.toFixed(2)}) ↕`);
      drawDragHandle(yEnt, "#38bdf8", `⚡ ${pl.side} · RR 1:${rr.toFixed(1)} ↕`, true);
    } else if (activePos) {
      drawHLine(activePos.entryPrice, "#38bdf8", `Entrada $${fmtChartPrice(activePos.entryPrice)}`);
      drawHLine(activePos.stopLossPrice, "#f87171", `SL $${fmtChartPrice(activePos.stopLossPrice)}`);
      if (activePos.trailingTriggerPrice > 0) {
        drawHLine(activePos.trailingTriggerPrice, "#34d399", `TP $${fmtChartPrice(activePos.trailingTriggerPrice)}`);
      }
    } else if (data.curPrice > 0) {
      drawHLine(data.curPrice, "#38bdf8", `Ahora $${fmtChartPrice(data.curPrice)}`);
    }

    // 📐 REGLA LIBRE (si el usuario midió entre 2 puntos)
    if (scalpChartState.ruler) {
      const r = scalpChartState.ruler;
      const rx = Math.min(r.x1, r.x2);
      const ry = Math.min(r.y1, r.y2);
      const rw = Math.abs(r.x2 - r.x1);
      const rh = Math.abs(r.y2 - r.y1);
      const pct = r.p1 > 0 ? ((r.p2 - r.p1) / r.p1) * 100 : 0;
      const isPos = pct >= 0;
      const rCol = isPos ? "#34d399" : "#f87171";
      ctx.fillStyle = isPos ? "rgba(16,185,129,0.16)" : "rgba(239,68,68,0.16)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = rCol;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(rx, ry, rw, rh);
      const bars = Math.abs((r.idx2 || 0) - (r.idx1 || 0));
      const lbl = `📐 ${isPos ? "+" : ""}${pct.toFixed(2)}% (${isPos ? "+" : ""}${fmtChartPrice(r.p2 - r.p1)}) · ${bars} velas`;
      ctx.font = "bold 11px system-ui, sans-serif";
      const lw = ctx.measureText(lbl).width + 14;
      const lx = Math.max(padL + 4, Math.min(W - padR - lw - 4, rx + rw / 2 - lw / 2));
      const ly = Math.max(padT + 4, ry - 22);
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(lx, ly, lw, 20);
      ctx.strokeStyle = rCol;
      ctx.strokeRect(lx, ly, lw, 20);
      ctx.fillStyle = rCol;
      ctx.fillText(lbl, lx + 7, ly + 14);
    }

    // Crosshair + OHLCV HUD al pasar el cursor
    const hudEl = document.getElementById("scalp-ohlc-hud");
    if (scalpChartState.hover) {
      const { x, y } = scalpChartState.hover;
      if (x >= padL && x <= W - padR && y >= padT && y <= padT + plotH) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = "rgba(226,232,240,0.35)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.moveTo(padL, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();
        ctx.restore();

        const hp = maxP - ((y - padT) / plotH) * (maxP - minP);
        drawPriceTagRight(y, fmtChartPrice(hp), "#334155", "#f8fafc");

        const relIdx = Math.max(0, Math.min(candles.length - 1, Math.floor((x - padL) / step)));
        const hc = candles[relIdx];
        if (hc && hudEl) {
          const chg = hc.o > 0 ? ((hc.c - hc.o) / hc.o) * 100 : 0;
          const col = chg >= 0 ? "#34d399" : "#f87171";
          hudEl.innerHTML =
            `O:<b>${fmtChartPrice(hc.o)}</b> H:<b>${fmtChartPrice(hc.h)}</b> L:<b>${fmtChartPrice(hc.l)}</b> C:<b style="color:${col};">${fmtChartPrice(hc.c)} (${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%)</b>`;
        }
      }
    } else if (hudEl) {
      hudEl.innerHTML = `🕯️ Velas (${candles.length}) · <span style="color:#f59e0b;">━━ EMA20</span> · <span style="color:#a78bfa;">━━ EMA50</span> · Arrastra para mover, rueda para zoom`;
    }

    // Marcas de tiempo en eje X
    const fmtT = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    ctx.fillStyle = "#64748b";
    ctx.font = "10px system-ui, sans-serif";
    const midIdx = Math.floor(candles.length / 2);
    ctx.fillText(fmtT(candles[0].t), padL, H - 6);
    if (candles[midIdx]) ctx.fillText(fmtT(candles[midIdx].t), padL + plotW / 2 - 16, H - 6);
    ctx.fillText(fmtT(candles[candles.length - 1].t), W - padR - 36, H - 6);
  }

  function updateScalpRsiTrafficPill(data) {
    const pill = document.getElementById("scalp-rsi-traffic-pill");
    if (!pill || !data || typeof data.rsi14 !== "number") return;
    const rsi = data.rsi14;
    const planSide = scalpChartState.plan?.side || null;
    const trendSide = (data.emaDiffPct || 0) >= 0 ? "LONG" : "SHORT";
    const refSide = planSide || trendSide;

    let tone = "neutral"; // "good" | "neutral" | "bad"
    let label = "Neutro";

    if (refSide === "LONG") {
      if (rsi <= 56) {
        tone = "good";
        label = rsi <= 30 ? "Favorable (Rebote LONG)" : "Favorable (LONG)";
      } else if (rsi < 68) {
        tone = "neutral";
        label = "Neutro (LONG)";
      } else {
        tone = "bad";
        label = "Poco favorable (Sobrecompra)";
      }
    } else {
      if (rsi >= 44) {
        tone = "good";
        label = rsi >= 70 ? "Favorable (Rechazo SHORT)" : "Favorable (SHORT)";
      } else if (rsi > 32) {
        tone = "neutral";
        label = "Neutro (SHORT)";
      } else {
        tone = "bad";
        label = "Poco favorable (Sobreventa)";
      }
    }

    if (tone === "good") {
      pill.textContent = `🟢 RSI ${rsi.toFixed(1)} · ${label}`;
      pill.style.color = "#34d399";
      pill.style.background = "rgba(16,185,129,0.16)";
      pill.style.borderColor = "rgba(52,211,153,0.55)";
    } else if (tone === "bad") {
      pill.textContent = `🔴 RSI ${rsi.toFixed(1)} · ${label}`;
      pill.style.color = "#f87171";
      pill.style.background = "rgba(239,68,68,0.16)";
      pill.style.borderColor = "rgba(248,113,113,0.55)";
    } else {
      pill.textContent = `🟠 RSI ${rsi.toFixed(1)} · ${label}`;
      pill.style.color = "#fb923c";
      pill.style.background = "rgba(251,146,60,0.15)";
      pill.style.borderColor = "rgba(251,146,60,0.5)";
    }
  }

  async function refreshScalpChart() {
    const symEl = document.getElementById("scalp-symbol");
    if (!symEl) return;
    const sym = symEl.value || "SOLUSDT";
    const activeTfBtn = document.querySelector(".scalp-tf-btn.active");
    const interval = activeTfBtn ? activeTfBtn.dataset.tf : "5m";
    try {
      const res = await fetch(`/api/futures/scalp-chart?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(interval)}`);
      if (!res.ok) return;
      const data = await res.json();
      lastScalpChartData = data;
      const pEl = document.getElementById("scalp-live-price");
      if (pEl && data.curPrice) {
        pEl.textContent = "$" + data.curPrice.toFixed(data.curPrice < 1 ? 4 : 2);
      }
      updateScalpRsiTrafficPill(data);
      const stEl = document.getElementById("scalp-chart-status");
      if (stEl) stEl.textContent = `Actualizado ${new Date().toLocaleTimeString()}`;

      if (data.hints) {
        const emaEl = document.getElementById("scalp-hint-ema");
        const rsiEl = document.getElementById("scalp-hint-rsi");
        const cvdEl = document.getElementById("scalp-hint-cvd");
        const verEl = document.getElementById("scalp-hint-verdict");
        const verCard = document.getElementById("scalp-verdict-card");
        if (emaEl) emaEl.textContent = data.hints.emaHint;
        if (rsiEl) rsiEl.textContent = data.hints.rsiHint;
        if (cvdEl) cvdEl.textContent = data.hints.cvdHint;
        if (verEl) verEl.textContent = data.hints.tutorVerdict;
        if (verCard) {
          verCard.style.borderColor = data.hints.verdictTone === "bull"
            ? "rgba(16,185,129,0.75)"
            : (data.hints.verdictTone === "bear" ? "rgba(239,68,68,0.75)" : "rgba(148,163,184,0.35)");
        }
      }
      drawScalpCanvas(data);
      updateScalpLivePnlBox();

      // 🚦 Semáforo Pre-Entrada en tiempo real (evita monedas locas, extremos RSI y ping-pong)
      const guardEl = document.getElementById("scalp-entry-guard-banner");
      if (guardEl && Array.isArray(data.candles) && data.candles.length >= 6) {
        const recent = data.candles.slice(-6);
        const ranges = recent.map((c) => (c.o > 0 ? ((c.h - c.l) / c.o) * 100 : 0));
        const avgRng = ranges.reduce((a, b) => a + b, 0) / ranges.length;
        const maxRng = Math.max(...ranges);
        const userSl = parseFloat(document.getElementById("scalp-sl")?.value || "0.5") || 0.5;
        const rsiVal = typeof data.rsi === "number" ? data.rsi : 50;
        const ema20Arr = Array.isArray(data.ema20) ? data.ema20 : [];
        const lastEma = ema20Arr.length ? ema20Arr[ema20Arr.length - 1] : data.curPrice;
        const aboveEma = data.curPrice >= lastEma;

        const warnings = [];
        if (avgRng > userSl * 1.35 || maxRng > 1.5) {
          warnings.push(`⚠️ <b>Moneda muy volátil</b> (velas ${avgRng.toFixed(2)}%, pico ${maxRng.toFixed(2)}%): tu SL ${userSl}% es corto aquí; usa otra más ordenada o sube SL.`);
        }
        if (rsiVal < 35) {
          warnings.push(`🚫 <b>Evita SHORT</b>: RSI en piso (${rsiVal.toFixed(0)}) — riesgo alto de rebote en contra.`);
        } else if (rsiVal > 68) {
          warnings.push(`🚫 <b>Evita LONG</b>: RSI en techo (${rsiVal.toFixed(0)}) — ya subió demasiado.`);
        }

        if (warnings.length > 0) {
          guardEl.style.background = "rgba(245, 158, 11, 0.14)";
          guardEl.style.borderColor = "rgba(245, 158, 11, 0.5)";
          guardEl.style.color = "#fde68a";
          guardEl.innerHTML = warnings.join("<br>");
        } else {
          const dirTxt = aboveEma
            ? `<b style="color:#34d399;">LONG</b> (encima de EMA 20 · RSI ${rsiVal.toFixed(0)})`
            : `<b style="color:#f87171;">SHORT</b> (debajo de EMA 20 · RSI ${rsiVal.toFixed(0)})`;
          guardEl.style.background = "rgba(16, 185, 129, 0.12)";
          guardEl.style.borderColor = "rgba(16, 185, 129, 0.4)";
          guardEl.style.color = "#d1fae5";
          guardEl.innerHTML = `✅ <b>Volatilidad sana</b> (velas ${avgRng.toFixed(2)}%) · Zona limpia para ${dirTxt} · Escudo BE en +1.8% y cierre auto +3%.`;
        }
      }
    } catch {}
  }

  function initScalpTrainer() {
    const symEl = document.getElementById("scalp-symbol");
    const btnLong = document.getElementById("scalp-btn-long");
    const btnShort = document.getElementById("scalp-btn-short");
    if (!symEl) return;

    symEl.addEventListener("change", () => refreshScalpChart());
    document.querySelectorAll(".scalp-tf-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".scalp-tf-btn").forEach((b) => {
          b.classList.remove("active");
          b.style.background = "transparent";
          b.style.color = "#94a3b8";
        });
        btn.classList.add("active");
        btn.style.background = "#0284c7";
        btn.style.color = "#fff";
        refreshScalpChart();
      });
    });

    const openManualOrder = async (side) => {
      // Auto-abrir ventana flotante siempre encima en PC al abrir operación (si el usuario no la cerró manualmente)
      if (
        window.innerWidth > 768 &&
        "documentPictureInPicture" in window &&
        (!window._futPipWin || window._futPipWin.closed) &&
        !window._futPipUserClosed &&
        typeof window.openFuturesFloatingWidget === "function"
      ) {
        window.openFuturesFloatingWidget(true);
      }
      const symbol = symEl.value || "SOLUSDT";
      const marginUsdt = parseFloat(document.getElementById("scalp-margin")?.value || "2.5");
      const leverage = parseInt(document.getElementById("scalp-lev")?.value || "5", 10);
      const slPct = parseFloat(document.getElementById("scalp-sl")?.value || "0.5");
      const tpPct = parseFloat(document.getElementById("scalp-tp")?.value || "1.3");
      const activeModeBtn = document.querySelector("#scalp-mode-selector .scalp-mode-btn.active");
      const tradeMode = activeModeBtn ? activeModeBtn.dataset.mode : "5m";
      const shieldToggle = document.getElementById("scalp-shield-toggle");
      const disableProfitShield = shieldToggle ? !shieldToggle.checked : false;
      try {
        const res = await fetch("/api/futures/sim-manual-open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol, side, marginUsdt, leverage, slPct, tpPct, tradeMode, disableProfitShield })
        });
        const d = await res.json();
        if (res.ok && d.success) {
          if (d.position) {
            window._latestFutPositions = [...(window._latestFutPositions || []), { ...d.position, curPrice: d.position.entryPrice, priceMovePct: 0, floatingPnlUsdt: 0, floatingRoePct: 0 }];
            updateScalpLivePnlBox();
            if (lastScalpChartData) drawScalpCanvas(lastScalpChartData);
          }
          if (typeof showToast === "function") showToast(`✅ ${side} ${leverage}x abierto en ${symbol} (Simulador)`);
          tick();
          setTimeout(() => { refreshScalpChart(); refreshScalpRadar(); }, 300);
        } else {
          const boxEl = document.getElementById("scalp-live-pnl-content");
          if (boxEl) boxEl.innerHTML = `<span style="color:#f87171;">⚠️ ${d.error || "No se pudo abrir"}</span>`;
          if (typeof showToast === "function") showToast(`⚠️ ${d.error || "No se pudo abrir"}`);
        }
      } catch (e) {
        console.error(e);
      }
    };

    if (btnLong) btnLong.addEventListener("click", () => openManualOrder("LONG"));
    if (btnShort) btnShort.addEventListener("click", () => openManualOrder("SHORT"));

    const btnAutoEntry = document.getElementById("scalp-btn-auto-entry");
    if (btnAutoEntry) {
      btnAutoEntry.addEventListener("click", async () => {
        const nextOn = btnAutoEntry.dataset.enabled !== "1";
        btnAutoEntry.disabled = true;
        try {
          const marginUsdt = parseFloat(document.getElementById("scalp-margin")?.value || "2.5");
          const leverage = parseInt(document.getElementById("scalp-lev")?.value || "5", 10);
          const slPct = parseFloat(document.getElementById("scalp-sl")?.value || "0.5");
          const tpPct = parseFloat(document.getElementById("scalp-tp")?.value || "1.3");
          const res = await fetch("/api/futures/sim-auto-entry", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: nextOn, marginUsdt, leverage, slPct, tpPct })
          });
          const d = await res.json();
          if (res.ok && d.success) {
            const on = !!d.autoEntryManualExit;
            btnAutoEntry.dataset.enabled = on ? "1" : "0";
            btnAutoEntry.textContent = on ? "🤖 Auto-Entradas: ON (Tú Sales)" : "🤖 Auto-Entradas: OFF";
            btnAutoEntry.style.background = on ? "linear-gradient(135deg,#10b981,#059669)" : "rgba(148,163,184,0.15)";
            btnAutoEntry.style.borderColor = on ? "#34d399" : "rgba(148,163,184,0.4)";
            btnAutoEntry.style.color = on ? "#fff" : "#cbd5e1";
            if (typeof showToast === "function") {
              showToast(on
                ? `🤖 Auto-Entradas ACTIVAS (${leverage}x | $${marginUsdt} | Máx 2 trades, 1 por moneda). El bot entra y TÚ decides cuándo salir.`
                : "⏸️ Auto-Entradas desactivadas (modo 100% manual).");
            }
            refreshScalpRadar();
          }
        } catch {} finally {
          btnAutoEntry.disabled = false;
        }
      });
    }

    const btnInverse = document.getElementById("scalp-btn-inverse");
    if (btnInverse) {
      btnInverse.addEventListener("click", async () => {
        const nextInv = btnInverse.dataset.enabled !== "1";
        btnInverse.disabled = true;
        try {
          const res = await fetch("/api/futures/sim-auto-entry", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ inverse: nextInv })
          });
          const d = await res.json();
          if (res.ok && d.success) {
            const inv = !!d.autoEntryInverse;
            btnInverse.dataset.enabled = inv ? "1" : "0";
            btnInverse.textContent = inv ? "🔄 Inverso: ON (Fade)" : "🔄 Inverso: OFF";
            btnInverse.style.background = inv ? "linear-gradient(135deg,#a855f7,#7c3aed)" : "rgba(148,163,184,0.15)";
            btnInverse.style.borderColor = inv ? "#c084fc" : "rgba(148,163,184,0.4)";
            btnInverse.style.color = inv ? "#fff" : "#cbd5e1";
            if (typeof showToast === "function") {
              showToast(inv
                ? "🔄 MODO INVERSO ACTIVO: señal LONG entra en SHORT y señal SHORT entra en LONG (prueba A/B)."
                : "➡️ Modo Normal restaurado (LONG→LONG, SHORT→SHORT).");
            }
            refreshScalpRadar();
          }
        } catch {} finally {
          btnInverse.disabled = false;
        }
      });
    }

    const btnReset10 = document.getElementById("scalp-btn-reset-10");
    if (btnReset10) {
      btnReset10.addEventListener("click", async () => {
        btnReset10.disabled = true;
        try {
          const res = await fetch("/api/futures/sim-reset-10", { method: "POST" });
          const d = await res.json();
          if (res.ok && d.success) {
            window._latestFutPositions = [];
            ignoredTutorSignalKey = "";
            lastTutorNotifiedSig = "";
            updateScalpLivePnlBox();
            if (typeof showToast === "function") showToast("✅ Cuenta de práctica reiniciada a $10.00 USDT simulados");
            tick();
            refreshScalpChart();
            refreshScalpRadar();
          }
        } catch {} finally {
          btnReset10.disabled = false;
        }
      });
    }

    document.addEventListener("click", (e) => {
      const closeBtn = e.target.closest(".btn-fut-sim-close");
      if (!closeBtn) return;
      e.preventDefault();
      e.stopPropagation();
      const id = closeBtn.dataset.id;
      const sym = closeBtn.dataset.symbol;
      if (!id && !sym) return;
      closeSimulatedPosition(id, closeBtn, sym);
    });

    refreshScalpChart();
    refreshScalpRadar();
    refreshScalpLivePrices();
    if (!scalpChartTimer) {
      scalpChartTimer = setInterval(() => {
        const tabFut = document.getElementById("tab-futures");
        if (tabFut && tabFut.classList.contains("active")) {
          refreshScalpChart();
          refreshScalpRadar();
        }
      }, 3000);
    }
    if (!scalpLiveTickerTimer) {
      scalpLiveTickerTimer = setInterval(() => {
        const tabFut = document.getElementById("tab-futures");
        const pipOpen = window._futPipWin && !window._futPipWin.closed;
        if ((tabFut && tabFut.classList.contains("active")) || pipOpen) {
          refreshScalpLivePrices();
        }
      }, 1500);
    }
  }

  function initMobileBrokerFuturesUI() {
    // 1. Sub-navegación móvil tipo App Broker (Operar / Activas / Radar / Historial)
    const subnav = document.getElementById("fut-app-subnav");
    if (subnav) {
      subnav.addEventListener("click", (e) => {
        const btn = e.target.closest(".fut-subnav-btn");
        if (!btn) return;
        const targetPane = btn.dataset.futPane;
        if (!targetPane) return;
        subnav.querySelectorAll(".fut-subnav-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        document.querySelectorAll("#tab-futures .fut-pane").forEach((pane) => {
          pane.classList.toggle("fut-pane-active", pane.dataset.futPaneId === targetPane);
        });
        if (targetPane === "trade") {
          setTimeout(() => {
            if (typeof refreshScalpChart === "function") refreshScalpChart();
          }, 80);
        }
      });
    }

    // 2. Modos de Operación (5m / 15m / 1H / 4H) + Calculadora didáctica en vivo de Riesgo vs Meta
    const TRADE_MODES = {
      "5m": {
        label: "⚡ Scalping 5m",
        tf: "5m",
        lev: "5",
        sl: "0.5",
        tp: "1.3",
        autoClose3: true,
        desc: "⚡ <b>Scalping 5m:</b> 5x · SL 0.5% · Auto-cierre rápido al +3.0% ROE · Escudo desde +1.2% ROE (persigue 0.9%).",
      },
      "15m": {
        label: "⏱️ Intradía 15m",
        tf: "15m",
        lev: "4",
        sl: "0.9",
        tp: "2.2",
        autoClose3: false,
        desc: "⏱️ <b>Intradía 15m:</b> 4x · SL 0.9% · TP 2.2% (sin techo +3%) · Escudo holgado desde +2.5% ROE.",
      },
      "1h": {
        label: "🌊 Swing 1H",
        tf: "1h",
        lev: "3",
        sl: "1.5",
        tp: "3.5",
        autoClose3: false,
        desc: "🌊 <b>Swing 1H (Recomendado):</b> 3x · SL 1.5% · TP 3.5% (sin techo +3%) · Escudo holgado desde +4.0% ROE.",
      },
      "4h": {
        label: "🏔️ Tendencia 4H",
        tf: "4h",
        lev: "2",
        sl: "2.5",
        tp: "6.0",
        autoClose3: false,
        desc: "🏔️ <b>Tendencia 4H:</b> 2x · SL 2.5% · TP 6.0% (sin techo +3%) · Escudo amplio desde +5.0% ROE.",
      },
    };

    let currentTradeMode = "5m";

    const updateShieldStatusUI = () => {
      const toggle = document.getElementById("scalp-shield-toggle");
      const stEl = document.getElementById("scalp-shield-status");
      if (!toggle || !stEl) return;
      if (toggle.checked) {
        stEl.textContent = "ON: asegura ganancia temprano y sube el SL";
        stEl.style.color = "#34d399";
      } else {
        stEl.textContent = "OFF: sin cierre temprano — corre libre hasta tu TP o SL";
        stEl.style.color = "#fbbf24";
      }
    };

    const updateRrPreview = () => {
      const box = document.getElementById("scalp-rr-preview");
      if (!box) return;
      const modeCfg = TRADE_MODES[currentTradeMode] || TRADE_MODES["5m"];
      const shieldToggle = document.getElementById("scalp-shield-toggle");
      const shieldOn = shieldToggle ? shieldToggle.checked : true;
      const margin = parseFloat(document.getElementById("scalp-margin")?.value || "2.5") || 2.5;
      const lev = parseInt(document.getElementById("scalp-lev")?.value || modeCfg.lev, 10) || 5;
      const slPct = parseFloat(document.getElementById("scalp-sl")?.value || modeCfg.sl) || 0.5;
      const minTpRr2 = Number((slPct * 2 + 0.3).toFixed(2));
      const rawTp = parseFloat(document.getElementById("scalp-tp")?.value || String(minTpRr2)) || minTpRr2;
      const tpPct = Math.max(minTpRr2, rawTp);
      const feeRoe = 0.1 * lev; // 0.05% + 0.05% ida+vuelta
      const slRoe = slPct * lev + feeRoe;
      const useAuto3 = shieldOn && modeCfg.autoClose3;
      const tpRoe = useAuto3 ? 3.0 : Math.max(0, tpPct * lev - feeRoe);
      const slUsd = (margin * slRoe) / 100;
      const tpUsd = (margin * tpRoe) / 100;
      const tpLabel = useAuto3
        ? `+3.0% Auto-Cierre (+$${tpUsd.toFixed(3)})`
        : `+${tpRoe.toFixed(1)}% (+$${tpUsd.toFixed(3)})`;
      box.innerHTML =
        `<span>🛡️ Riesgo: <b style="color:#f87171;">-${slRoe.toFixed(1)}% (-$${slUsd.toFixed(3)})</b></span>` +
        `<span>🎯 Meta: <b style="color:#34d399;">${tpLabel}</b></span>`;
    };

    const PREF_KEY = "fut_manual_defaults_v1";
    const fieldIds = ["scalp-margin", "scalp-lev", "scalp-sl", "scalp-tp"];
    const savePrefs = () => {
      try {
        const shieldToggle = document.getElementById("scalp-shield-toggle");
        const obj = {
          tradeMode: currentTradeMode,
          shieldEnabled: shieldToggle ? shieldToggle.checked : true,
        };
        fieldIds.forEach((id) => {
          const el = document.getElementById(id);
          if (el) obj[id] = el.value;
        });
        localStorage.setItem(PREF_KEY, JSON.stringify(obj));
      } catch {}
    };

    const applyTradeModeUI = (modeKey, { applyPresetValues = true, syncChart = true } = {}) => {
      const key = TRADE_MODES[modeKey] ? modeKey : "5m";
      currentTradeMode = key;
      const cfg = TRADE_MODES[key];

      document.querySelectorAll("#scalp-mode-selector .scalp-mode-btn").forEach((b) => {
        const isOn = b.dataset.mode === key;
        b.classList.toggle("active", isOn);
        b.style.background = isOn ? "linear-gradient(135deg,#0284c7,#0369a1)" : "#0f172a";
        b.style.color = isOn ? "#fff" : "#cbd5e1";
        b.style.borderColor = isOn ? "#38bdf8" : "rgba(148,163,184,0.28)";
      });

      const badge = document.getElementById("scalp-mode-badge");
      if (badge) badge.textContent = `${cfg.label} · RR 1:2`;
      const desc = document.getElementById("scalp-mode-desc");
      if (desc) desc.innerHTML = cfg.desc;

      if (applyPresetValues) {
        const levEl = document.getElementById("scalp-lev");
        const slEl = document.getElementById("scalp-sl");
        const tpEl = document.getElementById("scalp-tp");
        if (levEl) levEl.value = cfg.lev;
        if (slEl) slEl.value = cfg.sl;
        if (tpEl) tpEl.value = cfg.tp;
      }

      if (syncChart) {
        const tfBtn = document.querySelector(`.scalp-tf-btn[data-tf="${cfg.tf}"]`);
        if (tfBtn && !tfBtn.classList.contains("active")) {
          tfBtn.click();
        }
      }

      savePrefs();
      updateRrPreview();
    };

    const modeSelector = document.getElementById("scalp-mode-selector");
    if (modeSelector) {
      modeSelector.addEventListener("click", (e) => {
        const btn = e.target.closest(".scalp-mode-btn");
        if (!btn || !btn.dataset.mode) return;
        applyTradeModeUI(btn.dataset.mode, { applyPresetValues: true, syncChart: true });
        if (typeof showToast === "function") {
          const cfg = TRADE_MODES[btn.dataset.mode];
          if (cfg) showToast(`🎛️ ${cfg.label} activado (${cfg.lev}x · SL ${cfg.sl}% · TP ${cfg.tp}%)`);
        }
      });
    }

    // Restaurar modo y valores guardados (o 5m por defecto)
    try {
      const saved = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
      const savedMode = saved.tradeMode && TRADE_MODES[saved.tradeMode] ? saved.tradeMode : "5m";
      const modeDef = TRADE_MODES[savedMode];
      const defaults = { "scalp-margin": "2.5", "scalp-lev": modeDef.lev, "scalp-sl": modeDef.sl, "scalp-tp": modeDef.tp };
      fieldIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = saved[id] || defaults[id];
      });
      const shieldToggle = document.getElementById("scalp-shield-toggle");
      if (shieldToggle && typeof saved.shieldEnabled === "boolean") {
        shieldToggle.checked = saved.shieldEnabled;
      }
      updateShieldStatusUI();
      applyTradeModeUI(savedMode, { applyPresetValues: false, syncChart: true });
    } catch {
      updateShieldStatusUI();
      applyTradeModeUI("5m", { applyPresetValues: false, syncChart: false });
    }

    const shieldToggleEl = document.getElementById("scalp-shield-toggle");
    if (shieldToggleEl) {
      shieldToggleEl.addEventListener("change", () => {
        updateShieldStatusUI();
        savePrefs();
        updateRrPreview();
      });
    }

    fieldIds.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener("input", () => { savePrefs(); updateRrPreview(); });
        el.addEventListener("change", () => { savePrefs(); updateRrPreview(); });
      }
    });
    updateRrPreview();
  }

  function initFloatingPipWidget() {
    window._futPipWin = null;
    window._futPipUserClosed = false;

    const updateFloatBtnLabel = () => {
      const btn = document.getElementById("btn-fut-float-pip");
      if (!btn) return;
      const isOpen = window._futPipWin && !window._futPipWin.closed;
      btn.textContent = isOpen ? "🪟 Flotando (ON)" : "🪟 Flotar en PC";
      btn.style.background = isOpen ? "rgba(16,185,129,0.22)" : "rgba(56,189,248,0.16)";
      btn.style.borderColor = isOpen ? "rgba(16,185,129,0.6)" : "rgba(56,189,248,0.45)";
      btn.style.color = isOpen ? "#34d399" : "#7dd3fc";
    };

    window._syncFuturesFloatingPip = () => {
      const pipWin = window._futPipWin;
      if (!pipWin || pipWin.closed) {
        updateFloatBtnLabel();
        return;
      }
      const doc = pipWin.document;
      const bodyEl = doc.getElementById("pip-fut-body");
      const balEl = doc.getElementById("pip-fut-bal");
      if (!bodyEl) return;

      const curBalText = document.getElementById("fut-dev-cur-balance")?.textContent || "$10.000 USDT";
      if (balEl) balEl.textContent = curBalText;

      const positions = (window._latestFutPositions || []).filter(
        (p) => !window._simClosingIds.has(p.id || p.symbol)
      );

      if (positions.length === 0) {
        if (bodyEl.dataset.posKey !== "empty") {
          bodyEl.dataset.posKey = "empty";
          bodyEl.innerHTML = `<div style="padding:14px 10px; text-align:center; color:#94a3b8; font-size:12px; line-height:1.45;">
            📡 <b style="color:#e2e8f0;">Escuchando operaciones en vivo…</b><br>
            Abre en el <b>PC</b> o en el <b>Móvil</b> y aparecerá aquí al instante encima de todo.
          </div>`;
        }
        return;
      }

      const posKey = positions.map((p) => p.id || p.symbol).join("|");
      if (bodyEl.dataset.posKey !== posKey) {
        bodyEl.dataset.posKey = posKey;
        bodyEl.innerHTML = positions.map((pos) => {
          const pid = pos.id || pos.symbol;
          const sideColor = pos.side === "LONG" ? "#34d399" : "#f87171";
          return `
            <div class="pip-card" data-pos-id="${pid}" style="border:1px solid rgba(148,163,184,0.35); background:#111827; border-radius:10px; padding:10px; margin-bottom:8px;">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                <span style="font-size:13px;"><b>${pos.symbol}</b> <b style="color:${sideColor};">${pos.side} ${pos.leverage}x</b></span>
                <b class="pip-net" style="font-size:15px;">$0.000</b>
              </div>
              <div class="pip-row" style="display:flex; justify-content:space-between; font-size:12px; font-weight:800; margin-bottom:5px;">
                <span class="pip-move">Precio: 0.00%</span>
                <span class="pip-roe">ROE: 0.00%</span>
              </div>
              <div style="font-size:10.5px; color:#94a3b8; display:flex; justify-content:space-between; flex-wrap:wrap; gap:4px; margin-bottom:8px;">
                <span>Ent: $${pos.entryPrice.toFixed(4)}</span>
                <span>Vivo: <b class="pip-price" style="color:#f8fafc;">$${pos.entryPrice.toFixed(4)}</b></span>
                <span style="color:#f87171;">SL: $${pos.stopLossPrice.toFixed(4)}</span>
                <span style="color:#34d399;">TP: $${pos.trailingTriggerPrice.toFixed(4)}</span>
              </div>
              <button type="button" class="pip-close-btn" data-id="${pid}" data-symbol="${pos.symbol}" style="width:100%; background:#ef4444; color:#fff; border:none; padding:8px; border-radius:7px; font-size:12px; font-weight:800; cursor:pointer;">⚡ SALIR VOLUNTARIAMENTE</button>
            </div>
          `;
        }).join("");

        bodyEl.querySelectorAll(".pip-close-btn").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.preventDefault();
            closeSimulatedPosition(btn.dataset.id, btn, btn.dataset.symbol);
          });
        });
      }

      positions.forEach((pos) => {
        const pid = pos.id || pos.symbol;
        const card = Array.from(bodyEl.querySelectorAll(".pip-card")).find((el) => el.dataset.posId === pid);
        if (!card) return;
        const liveTickerP = window._scalpLivePrices && window._scalpLivePrices[pos.symbol];
        const chartP = lastScalpChartData && lastScalpChartData.symbol === pos.symbol ? lastScalpChartData.curPrice : 0;
        const curP = liveTickerP || chartP || pos.curPrice || pos.entryPrice;
        const pctMove = pos.side === "LONG"
          ? (curP - pos.entryPrice) / pos.entryPrice
          : (pos.entryPrice - curP) / pos.entryPrice;
        const priceMovePct = pctMove * 100;
        const liveGross = pos.notionalUsdt * pctMove;
        const openFee = pos.openFeeUsdt !== undefined ? pos.openFeeUsdt : pos.notionalUsdt * 0.0005;
        const exitFee = pos.notionalUsdt * 0.0005;
        const liveNet = liveGross - openFee - exitFee;
        const roe = pos.marginUsdt > 0 ? (liveNet / pos.marginUsdt) * 100 : 0;
        const isWin = liveNet >= 0;
        const color = isWin ? "#34d399" : "#f87171";
        const sign = isWin ? "+" : "";
        const pSign = priceMovePct >= 0 ? "+" : "";

        card.style.borderColor = isWin ? "rgba(16,185,129,0.55)" : "rgba(239,68,68,0.55)";
        card.style.background = isWin ? "rgba(16,185,129,0.12)" : "rgba(239,68,68,0.12)";
        const netEl = card.querySelector(".pip-net");
        if (netEl) { netEl.textContent = `${sign}$${liveNet.toFixed(3)} USDT`; netEl.style.color = color; }
        const rowEl = card.querySelector(".pip-row");
        if (rowEl) rowEl.style.color = color;
        const moveEl = card.querySelector(".pip-move");
        if (moveEl) moveEl.textContent = `Precio: ${pSign}${priceMovePct.toFixed(2)}%`;
        const roeEl = card.querySelector(".pip-roe");
        if (roeEl) roeEl.textContent = `ROE: ${sign}${roe.toFixed(2)}%`;
        const priceEl = card.querySelector(".pip-price");
        if (priceEl) priceEl.textContent = `$${curP.toFixed(4)}`;
        const btnEl = card.querySelector(".pip-close-btn");
        if (btnEl && !btnEl.disabled) {
          btnEl.style.background = isWin ? "linear-gradient(135deg,#10b981,#059669)" : "#ef4444";
          btnEl.textContent = `⚡ SALIR (${sign}$${liveNet.toFixed(3)} | ${sign}${roe.toFixed(1)}%)`;
        }
      });
    };

    window.openFuturesFloatingWidget = async (isAutoTrigger = false) => {
      try {
        if (window._futPipWin && !window._futPipWin.closed) {
          window._futPipWin.focus();
          return;
        }
        let pipWin = null;
        if ("documentPictureInPicture" in window) {
          pipWin = await window.documentPictureInPicture.requestWindow({
            width: 350,
            height: 295,
          });
        } else if (!isAutoTrigger) {
          pipWin = window.open("", "FuturosFlotante", "width=360,height=320,resizable=yes");
          if (!pipWin) {
            if (typeof showToast === "function") showToast("⚠️ Usa Chrome, Edge o Brave para ventana flotante siempre encima.");
            return;
          }
        } else {
          return;
        }

        window._futPipWin = pipWin;
        window._futPipUserClosed = false;
        pipWin.document.title = "⚡ Futuros en Vivo";
        pipWin.document.body.style.cssText =
          "margin:0; padding:10px; background:#0b0e14; color:#f8fafc; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; overflow-y:auto;";
        pipWin.document.body.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; padding-bottom:8px; margin-bottom:8px; border-bottom:1px solid rgba(255,255,255,0.1);">
            <span style="font-size:12px; font-weight:800; color:#38bdf8;">⚡ FUTUROS EN VIVO</span>
            <span id="pip-fut-bal" style="font-size:12px; font-weight:800; color:#34d399;">$10.000 USDT</span>
          </div>
          <div id="pip-fut-body"></div>
        `;
        pipWin.addEventListener("pagehide", () => {
          window._futPipWin = null;
          window._futPipUserClosed = true;
          updateFloatBtnLabel();
        });
        updateFloatBtnLabel();
        window._syncFuturesFloatingPip();
        refreshScalpLivePrices();
      } catch (e) {
        if (!isAutoTrigger && typeof showToast === "function") {
          showToast("⚠️ Tu navegador bloqueó la ventana flotante. Usa Chrome, Edge o Brave en PC.");
        }
      }
    };

    const floatBtn = document.getElementById("btn-fut-float-pip");
    if (floatBtn) {
      floatBtn.addEventListener("click", () => {
        if (window._futPipWin && !window._futPipWin.closed) {
          window._futPipWin.close();
          window._futPipWin = null;
          window._futPipUserClosed = true;
          updateFloatBtnLabel();
        } else {
          window._futPipUserClosed = false;
          window.openFuturesFloatingWidget(false);
        }
      });
    }
  }

  function initMobileExchangeAppShell() {
    // 1. Toggle compacto de Billetera, Depósitos y Régimen en móvil
    const sumBtn = document.getElementById("mob-summary-toggle");
    const sumChev = document.getElementById("mob-summary-chevron");
    if (sumBtn) {
      sumBtn.addEventListener("click", () => {
        const open = document.body.classList.toggle("mob-summary-open");
        if (sumChev) sumChev.textContent = open ? "Ocultar ▴" : "Ver ▾";
      });
    }

    // 2. Sub-tabs pegajosos de Spot en móvil (Activas / Seguro / Radar / Historial)
    const spotSub = document.getElementById("spot-mobile-subnav");
    if (spotSub) {
      spotSub.addEventListener("click", (e) => {
        const btn = e.target.closest(".spot-subnav-btn");
        if (!btn) return;
        const paneId = btn.dataset.spotPane;
        if (!paneId) return;
        spotSub.querySelectorAll(".spot-subnav-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        document.querySelectorAll("#tab-spot .spot-pane").forEach((p) => {
          p.classList.toggle("spot-pane-active", p.dataset.spotPaneId === paneId);
        });
        if (paneId === "radar" && typeof pnlChartInstance !== "undefined" && pnlChartInstance) {
          setTimeout(() => { try { pnlChartInstance.resize(); } catch {} }, 60);
        }
      });
    }

    // 3. Barra de Navegación Inferior Fija (delegación global para funcionar siempre en móvil)
    const syncMobActive = (tabId) => {
      document.querySelectorAll("#mobile-bottom-nav .mob-nav-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.mobTab === tabId);
      });
    };
    document.addEventListener("click", (e) => {
      const btn = e.target.closest("#mobile-bottom-nav .mob-nav-btn");
      if (!btn) return;
      const tabId = btn.dataset.mobTab;
      if (!tabId) return;
      const mainBtn = document.querySelector(`.main-tab-btn[data-tab="${tabId}"]`);
      if (mainBtn) {
        mainBtn.click();
      } else {
        document.querySelectorAll(".tab-content").forEach((p) => p.classList.toggle("active", p.id === tabId));
      }
      syncMobActive(tabId);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    document.querySelectorAll(".main-tab-btn").forEach((b) => {
      b.addEventListener("click", () => {
        const t = b.getAttribute("data-tab");
        if (t) syncMobActive(t);
      });
    });
    // 4. Guardar Tope Máximo por compra Spot ($45 default, editable hasta $500)
    const btnMaxBuy = document.getElementById("btn-save-spot-max-buy");
    if (btnMaxBuy) {
      btnMaxBuy.addEventListener("click", async () => {
        const inp = document.getElementById("spot-max-buy-input");
        const val = parseFloat(inp?.value || "45");
        if (!Number.isFinite(val) || val < 12) return;
        btnMaxBuy.disabled = true;
        try {
          const r = await fetch("/api/spot/max-buy", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ maxSpotBuyUsdt: val }),
          });
          const d = await r.json();
          if (r.ok && d.success && typeof showToast === "function") {
            showToast(`✅ Tope Spot guardado: $${d.maxSpotBuyUsdt} USDT (Memes máx $${(d.maxSpotBuyUsdt * 0.5).toFixed(0)})`);
          }
        } catch {} finally {
          btnMaxBuy.disabled = false;
        }
      });
    }
  }

  initFloatingPipWidget();
  initMobileBrokerFuturesUI();
  initMobileExchangeAppShell();
  initScalpTrainer();
  initMarketRangesModule();
  initEyeCollapsibleSections();
  initTabNavigation();
  initCrossoverModule();
  tick();
})();