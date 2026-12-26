import { supabaseDb } from "./supabase-db.js";
import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import * as dotenv from "dotenv";
import { Spot } from "@binance/connector";
import { computeRealizedPnl, PNL_SYMBOLS } from "./pnl.js";
import { marketRangesManager } from "./market-ranges.js";
import { TelegramNotifier } from "./notifier.js";
import { analyzeTimeframeCandles, calcAtrPctSeries, evaluateDailyDonchianSetup, evaluateTrend4hPullbackSetup, parseBinanceKlines, } from "./scalping-quant.js";
dotenv.config();
const PORT = parseInt(process.env.DASHBOARD_PORT || process.env.PORT || "25573", 10);
const COP_PER_USDT = 4200;
const BINANCE_PUBLIC = "https://api.binance.com";
/**
 * Dashboard de solo lectura.
 * Los datos se refrescan en segundo plano y se guardan en caché:
 * /api/status responde al instante y nunca devuelve datos vacíos por un error puntual.
 */
export class DashboardServer {
    server = null;
    notifier = new TelegramNotifier();
    client;
    publicDir;
    port;
    timers = [];
    getCopRate() {
        return this.prices["USDTCOP"] && this.prices["USDTCOP"] > 1000
            ? this.prices["USDTCOP"]
            : 3103;
    }
    getWalletSplit(totalFreeUsdt = 0) {
        let manualUsdt = 0.0;
        try {
            const f = path.resolve(process.cwd(), ".wallet-split.json");
            if (fs.existsSync(f)) {
                const data = JSON.parse(fs.readFileSync(f, "utf-8"));
                if (typeof data.manualUsdt === "number")
                    manualUsdt = data.manualUsdt;
            }
        }
        catch { }
        if (totalFreeUsdt > 0) {
            manualUsdt = Math.max(0, Math.min(totalFreeUsdt, manualUsdt));
        }
        else {
            manualUsdt = Math.max(0, manualUsdt);
        }
        const botUsdt = Math.max(0, totalFreeUsdt - manualUsdt);
        const copRate = this.getCopRate();
        return {
            manualUsdt,
            botUsdt,
            totalFreeUsdt,
            copRate,
            manualCop: Math.round(manualUsdt * copRate),
            botCop: Math.round(botUsdt * copRate),
        };
    }
    saveWalletSplit(manualUsdt, lastKnownTotalFreeUsdt) {
        try {
            const f = path.resolve(process.cwd(), ".wallet-split.json");
            let prev = {};
            if (fs.existsSync(f)) {
                try {
                    prev = JSON.parse(fs.readFileSync(f, "utf-8"));
                }
                catch { }
            }
            const data = {
                ...prev,
                manualUsdt,
                lastKnownTotalFreeUsdt: lastKnownTotalFreeUsdt !== undefined
                    ? lastKnownTotalFreeUsdt
                    : prev.lastKnownTotalFreeUsdt || 0,
                autoQuarantineDeposits: false,
                lastUpdated: Date.now(),
            };
            fs.writeFileSync(f, JSON.stringify(data, null, 2), "utf-8");
            const ctrl = this.readControlsJson();
            if (ctrl) {
                if (!ctrl.strategySettings)
                    ctrl.strategySettings = {};
                ctrl.strategySettings.walletSplit = data;
                this.saveControls(ctrl).catch(() => { });
            }
        }
        catch (e) {
            console.error("Error guardando wallet-split:", e.message);
        }
    }
    // Caché (último valor bueno conocido)
    prices = {};
    radarMeta = {};
    huntingTelemetry = {};
    usdtFree = null;
    usdtEarn = null;
    realSpotBalances = [];
    futuresBalance = null;
    futuresAvailable = null;
    pnl = null;
    lastPriceOk = 0;
    authError = null;
    busy = {};
    fng = null;
    cachedDbTrades = [];
    cachedRecoveryTracker = null;
    cachedCrisisRecovery = null;
    cachedMacroNewsState = null;
    cachedDisabledBuySymbols = [];
    cachedShadowCaptures = {};
    cachedLossRecoveryMemory = {};
    cachedMaxSpotBuyUsdt = 45;
    cachedHotFuturesCoins = {
        ts: 0,
        list: [],
    };
    lastAutoEntryBySymbol = {};
    cachedWatchlistSymbols = [
        "BTCUSDT",
        "ETHUSDT",
        "SOLUSDT",
        "BNBUSDT",
        "XRPUSDT",
        "AVAXUSDT",
        "NEARUSDT",
        "SUIUSDT",
        "PEPEUSDT",
        "DOGEUSDT",
    ];
    cachedPositions = [];
    constructor(port = PORT) {
        this.port = port;
        this.publicDir = path.resolve(process.cwd(), "public");
        this.client = new Spot(process.env.BINANCE_API_KEY, process.env.BINANCE_API_SECRET, { recvWindow: 60000 });
    }
    readJson(file) {
        try {
            const f = path.resolve(process.cwd(), file);
            if (fs.existsSync(f))
                return JSON.parse(fs.readFileSync(f, "utf-8"));
        }
        catch { }
        return [];
    }
    readControlsJson() {
        try {
            const f = path.resolve(process.cwd(), ".strategy-controls.json");
            if (fs.existsSync(f))
                return JSON.parse(fs.readFileSync(f, "utf-8"));
        }
        catch { }
        return null;
    }
    async loadControls() {
        // 1. Lectura local instantánea (0 egress; dashboard y bot comparten el mismo servidor)
        const localCtrl = this.readControlsJson();
        if (localCtrl && localCtrl.strategies)
            return localCtrl;
        // 2. Fallback a Supabase (con caché de 5 min en RAM) si el archivo local aún no existe
        if (supabaseDb.isAvailable()) {
            try {
                const dbCtrl = await supabaseDb.loadStrategyControls();
                if (dbCtrl && dbCtrl.strategies) {
                    try {
                        fs.writeFileSync(path.resolve(process.cwd(), ".strategy-controls.json"), JSON.stringify(dbCtrl, null, 2), "utf-8");
                    }
                    catch { }
                    return dbCtrl;
                }
            }
            catch (err) {
                console.error("Error cargando strategy_controls desde Supabase en dashboard:", err.message);
            }
        }
        return {
            strategies: {
                trailing_rebound: true,
                smart_dca: true,
                micro_grid: true,
                cazador_weekend: true,
            },
            allocations: {
                trailing_rebound: 40,
                smart_dca: 30,
                micro_grid: 15,
                cazador_weekend: 15,
            },
            baseAllocations: {
                trailing_rebound: 40,
                smart_dca: 30,
                micro_grid: 15,
                cazador_weekend: 15,
            },
            autoPilot: true,
            approvalTimeoutSec: 180,
        };
    }
    async saveControls(controls) {
        controls.updatedAt = Date.now();
        try {
            const ctrlFile = path.resolve(process.cwd(), ".strategy-controls.json");
            fs.writeFileSync(ctrlFile, JSON.stringify(controls, null, 2), "utf-8");
        }
        catch { }
        if (supabaseDb.isAvailable()) {
            try {
                await supabaseDb.saveStrategyControls(controls, { immediate: true });
            }
            catch (err) {
                console.error("Error sincronizando strategy_controls en Supabase desde dashboard:", err.message);
            }
        }
    }
    trackedSymbols() {
        const pos = (this.cachedPositions.length > 0
            ? this.cachedPositions
            : this.readJson(".trailing-positions.json")).map(([s]) => (s || "").split("_")[0]);
        const buys = this.readJson(".trailing-buys.json").map(([s]) => (s || "").split("_")[0]);
        let dbCoins = [];
        try {
            const ctrl = this.readControlsJson();
            if (ctrl) {
                const c1 = ctrl.coreWatchlist || ctrl.strategySettings?.coreWatchlist || [];
                const c2 = ctrl.memeWatchlist || ctrl.strategySettings?.memeWatchlist || [];
                dbCoins = [...c1, ...c2];
            }
        }
        catch { }
        const allKnown = [
            "ETHUSDT",
            "SOLUSDT",
            "AVAXUSDT",
            "NEARUSDT",
            "SUIUSDT",
            "BTCUSDT",
            "BNBUSDT",
            "XRPUSDT",
            "PEPEUSDT",
            "DOGEUSDT",
            "BONKUSDT",
            "SHIBUSDT",
            "USDTCOP",
        ];
        const set = new Set([
            ...PNL_SYMBOLS,
            ...allKnown,
            ...dbCoins,
            ...pos,
            ...buys,
        ]);
        return Array.from(set)
            .map((s) => (s || "").trim().toUpperCase())
            .filter((s) => /^[A-Z0-9]+$/.test(s) && (s.endsWith("USDT") || s === "USDTCOP"));
    }
    /** Ejecuta una tarea de refresco sin solaparla consigo misma */
    async guarded(name, fn) {
        if (this.busy[name])
            return;
        this.busy[name] = true;
        try {
            await fn();
        }
        catch {
        }
        finally {
            this.busy[name] = false;
        }
    }
    async refreshPrices() {
        try {
            const syms = this.trackedSymbols();
            if (!syms.length)
                return;
            const url = `${BINANCE_PUBLIC}/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(syms))}`;
            const res = await fetch(url);
            if (res.ok) {
                const arr = await res.json();
                for (const t of arr)
                    this.prices[t.symbol] = parseFloat(t.price);
                this.lastPriceOk = Date.now();
            }
            else {
                const errText = await res.text();
                console.error(`⚠️ Error en lote de precios Binance (${res.status}): ${errText}`);
                // Fallback robusto: consultar endpoint global
                const fallbackRes = await fetch(`${BINANCE_PUBLIC}/api/v3/ticker/price`);
                if (fallbackRes.ok) {
                    const allArr = await fallbackRes.json();
                    const targetSet = new Set(syms);
                    for (const t of allArr) {
                        if (targetSet.has(t.symbol))
                            this.prices[t.symbol] = parseFloat(t.price);
                    }
                    this.lastPriceOk = Date.now();
                    console.log(`✅ Precios recuperados vía fallback para ${Object.keys(this.prices).length} pares.`);
                }
            }
        }
        catch (err) {
            console.error("⚠️ Excepción en refreshPrices:", err.message);
        }
    }
    async refreshRadar() {
        const symbolsToScan = this.trackedSymbols().filter((s) => s !== "USDTCOP");
        for (const sym of symbolsToScan) {
            try {
                const res = await fetch(`${BINANCE_PUBLIC}/api/v3/klines?symbol=${sym}&interval=15m&limit=35`);
                if (!res.ok)
                    continue;
                const data = await res.json();
                const closes = data.map((k) => parseFloat(k[4]));
                const highs = data.map((k) => parseFloat(k[2]));
                const cur = closes[closes.length - 1];
                const maxRecent = Math.max(...highs.slice(-20));
                this.radarMeta[sym] = {
                    rsi: this.calculateRSI(closes, 14),
                    dropPct: maxRecent > 0 ? ((maxRecent - cur) / maxRecent) * 100 : 0,
                };
            }
            catch { }
        }
    }
    async refreshHuntingTelemetry() {
        const rawBuys = this.readJson(".trailing-buys.json");
        if (!Array.isArray(rawBuys) || rawBuys.length === 0) {
            this.huntingTelemetry = {};
            return;
        }
        let btcDrop5 = 0;
        try {
            const bRes = await fetch(`${BINANCE_PUBLIC}/api/v3/klines?symbol=BTCUSDT&interval=5m&limit=3`);
            if (bRes.ok) {
                const btcK = await bRes.json();
                if (btcK.length > 0) {
                    const lB = btcK[btcK.length - 1];
                    btcDrop5 =
                        ((parseFloat(lB[4]) - parseFloat(lB[1])) / parseFloat(lB[1])) * 100;
                }
            }
        }
        catch { }
        const nextTelem = {};
        for (const [sym, w] of rawBuys) {
            try {
                const [kRes, dRes] = await Promise.all([
                    fetch(`${BINANCE_PUBLIC}/api/v3/klines?symbol=${sym}&interval=5m&limit=4`),
                    fetch(`${BINANCE_PUBLIC}/api/v3/depth?symbol=${sym}&limit=50`),
                ]);
                const k5 = kRes.ok ? await kRes.json() : [];
                const depth = dRes.ok ? await dRes.json() : { bids: [], asks: [] };
                const curPrice = this.prices[sym] || w.lowestPrice;
                const bounce = ((curPrice - w.lowestPrice) / w.lowestPrice) * 100;
                const reqBounce = 0.35;
                let score = 0;
                // 1. Rebote
                let bounceStatus = "red";
                if (bounce >= reqBounce) {
                    bounceStatus = "green";
                    score++;
                }
                else if (bounce >= reqBounce * 0.45) {
                    bounceStatus = "orange";
                }
                // 2. Vela 5m (incluye absorción por mecha o avance sobre vela previa)
                let isGreen = false;
                let candleStatus = "red";
                let candleDesc = "Roja";
                let cvdRatio = 50;
                let cvdStatus = "red";
                if (k5.length > 0) {
                    const l5 = k5[k5.length - 1];
                    const p5 = k5.length >= 2 ? k5[k5.length - 2] : l5;
                    const o5 = parseFloat(l5[1]), h5 = parseFloat(l5[2]), low5 = parseFloat(l5[3]), c5 = parseFloat(l5[4]);
                    const pc5 = parseFloat(p5[4]);
                    const wick5 = h5 - low5 > 0 ? (Math.min(o5, c5) - low5) / (h5 - low5) : 0;
                    isGreen = c5 >= o5 || (c5 > pc5 && wick5 >= 0.2) || wick5 >= 0.3;
                    if (isGreen) {
                        candleStatus = "green";
                        candleDesc = "Verde";
                        score++;
                    }
                    else if (Math.abs((c5 - o5) / o5) * 100 <= 0.08) {
                        candleStatus = "orange";
                        candleDesc = "Doji";
                    }
                    const totQ = parseFloat(l5[7] || "0");
                    const buyQ = parseFloat(l5[10] || "0");
                    const curCvd = totQ > 0 ? (buyQ / totQ) * 100 : 50;
                    const prevTotQ = parseFloat(p5[7] || "0");
                    const prevBuyQ = parseFloat(p5[10] || "0");
                    const combTot = totQ + prevTotQ;
                    const combCvd = combTot > 0 ? ((buyQ + prevBuyQ) / combTot) * 100 : 50;
                    cvdRatio = Math.max(curCvd, combCvd);
                    if (cvdRatio >= 50) {
                        cvdStatus = "green";
                        score++;
                    }
                    else if (cvdRatio >= 42) {
                        cvdStatus = "orange";
                    }
                }
                // 3. Depth (50 niveles para no apagarse al despegar del piso)
                const bids = depth.bids || [];
                const asks = depth.asks || [];
                const bVal = bids.reduce((acc, [p, q]) => acc + parseFloat(p) * parseFloat(q), 0);
                const aVal = asks.reduce((acc, [p, q]) => acc + parseFloat(p) * parseFloat(q), 0);
                const obi = bVal + aVal > 0 ? (bVal / (bVal + aVal)) * 100 : 50;
                let obiStatus = "red";
                if (obi >= 42) {
                    obiStatus = "green";
                    score++;
                }
                else if (obi >= 32) {
                    obiStatus = "orange";
                }
                // 4. Bitcoin
                let btcStatus = "green";
                let btcDesc = "Estable";
                if (btcDrop5 <= -0.25) {
                    btcStatus = "red";
                    btcDesc = "En caída";
                }
                else if (btcDrop5 <= -0.15) {
                    btcStatus = "orange";
                    btcDesc = "Corrección";
                }
                else {
                    score++;
                }
                const triggerPrice = w.lowestPrice * (1 + reqBounce / 100);
                nextTelem[sym] = {
                    symbol: sym,
                    curPrice,
                    lowestPrice: w.lowestPrice,
                    armedPrice: w.armedPrice,
                    triggerPrice,
                    bouncePct: bounce,
                    reqBouncePct: reqBounce,
                    bounceStatus,
                    isGreen,
                    candleStatus,
                    candleDesc,
                    cvdRatio,
                    cvdStatus,
                    obiRatio: obi,
                    obiStatus,
                    btcStatus,
                    btcDesc,
                    score,
                    totalScore: 5,
                };
            }
            catch { }
        }
        this.huntingTelemetry = nextTelem;
    }
    describeError(e) {
        const d = e?.response?.data;
        return d?.msg
            ? `${d.msg} (código ${d.code})`
            : e?.message || "Error desconocido";
    }
    async refreshAccount() {
        let acc;
        try {
            acc = await this.client.account({ recvWindow: 60000 });
            this.authError = null;
        }
        catch (e) {
            this.authError = this.describeError(e);
            return;
        }
        const b = acc.data.balances || [];
        this.usdtFree = parseFloat(b.find((x) => x.asset === "USDT")?.free || "0");
        this.usdtEarn = parseFloat(b.find((x) => x.asset === "LDUSDT")?.free || "0");
        this.realSpotBalances = b
            .map((x) => ({
            asset: String(x.asset || "").toUpperCase(),
            qty: parseFloat(x.free || "0") + parseFloat(x.locked || "0"),
        }))
            .filter((x) => x.qty > 0);
        // Sincronizar Billetera de Futuros USD-M en Binance en tiempo real
        try {
            const apiKey = process.env.BINANCE_API_KEY || "";
            const secret = process.env.BINANCE_API_SECRET || "";
            if (apiKey && secret) {
                const timestamp = Date.now();
                const query = `timestamp=${timestamp}&recvWindow=60000`;
                const signature = crypto
                    .createHmac("sha256", secret)
                    .update(query)
                    .digest("hex");
                const url = `https://fapi.binance.com/fapi/v2/account?${query}&signature=${signature}`;
                const res = await fetch(url, { headers: { "X-MBX-APIKEY": apiKey } });
                if (res.ok) {
                    const fAcc = await res.json();
                    this.futuresBalance = parseFloat(fAcc.totalWalletBalance || "0");
                    this.futuresAvailable = parseFloat(fAcc.availableBalance || "0");
                }
                // Sincronizar posiciones de futuros reales para el dashboard SOLO cuando NO está en Modo Simulación
                let isSimModeNow = true;
                try {
                    const stFile = path.resolve(process.cwd(), ".futures-sim-state.json");
                    if (fs.existsSync(stFile)) {
                        const stParsed = JSON.parse(fs.readFileSync(stFile, "utf-8"));
                        isSimModeNow = stParsed.isSimulated !== false;
                    }
                }
                catch { }
                const fPosUrl = `https://fapi.binance.com/fapi/v2/positionRisk?${query}&signature=${signature}`;
                const fPosRes = isSimModeNow
                    ? null
                    : await fetch(fPosUrl, {
                        headers: { "X-MBX-APIKEY": apiKey },
                    });
                if (fPosRes && fPosRes.ok) {
                    const livePos = await fPosRes.json();
                    if (Array.isArray(livePos)) {
                        const activePos = livePos.filter((p) => Math.abs(parseFloat(p.positionAmt || "0")) > 0);
                        const pFile = path.resolve(process.cwd(), ".futures-sim-positions.json");
                        let existing = [];
                        try {
                            if (fs.existsSync(pFile))
                                existing = JSON.parse(fs.readFileSync(pFile, "utf-8"));
                        }
                        catch { }
                        const activeSyms = new Set(activePos.map((p) => p.symbol));
                        existing = existing.filter((p) => {
                            const isSimScalp = !!p.manualExitOnly ||
                                (typeof p.id === "string" &&
                                    (p.id.startsWith("sim_manual_") ||
                                        p.id.startsWith("sim_auto_")));
                            return isSimScalp || activeSyms.has(p.symbol);
                        });
                        for (const p of activePos) {
                            const sym = p.symbol;
                            const amt = parseFloat(p.positionAmt);
                            const side = amt > 0 ? "LONG" : "SHORT";
                            const contracts = Math.abs(amt);
                            const entry = parseFloat(p.entryPrice);
                            const lev = parseInt(p.leverage, 10) || 3;
                            const margin = parseFloat(p.isolatedMargin || "0") ||
                                parseFloat(p.isolatedWallet || "0") ||
                                (contracts * entry) / lev;
                            let found = existing.find((e) => e.symbol === sym);
                            if (found) {
                                found.contracts = contracts;
                                found.entryPrice = entry;
                                found.marginUsdt = margin;
                                found.notionalUsdt = contracts * entry;
                                found.leverage = lev;
                                found.side = side;
                            }
                            else {
                                existing.push({
                                    id: `fut_real_${sym}_${p.updateTime || Date.now()}`,
                                    symbol: sym,
                                    side,
                                    entryPrice: entry,
                                    marginUsdt: margin,
                                    leverage: lev,
                                    notionalUsdt: contracts * entry,
                                    contracts,
                                    stopLossPrice: side === "LONG" ? entry * 0.985 : entry * 1.015,
                                    stopLossPct: 1.5,
                                    trailingTriggerPrice: side === "LONG" ? entry * 1.018 : entry * 0.982,
                                    trailingTriggerPct: 1.8,
                                    trailingCallbackPct: 0.35,
                                    trailingActive: false,
                                    peakPrice: entry,
                                    trailingStopPrice: null,
                                    openTime: parseInt(p.updateTime, 10) || Date.now(),
                                    status: "OPEN",
                                    rationale: `⚡ Posición real ejecutada en Binance (${side} ${lev}x Isolated)`,
                                });
                            }
                        }
                        try {
                            fs.writeFileSync(pFile, JSON.stringify(existing, null, 2), "utf-8");
                        }
                        catch { }
                    }
                }
            }
        }
        catch (e) {
            console.error("Error sincronizando saldo de Futuros en dashboard:", e.message);
        }
        // Sincronizar automáticamente posiciones activas desde Binance (incluye Spot y Simple Earn LD*)
        try {
            const pFile = path.resolve(process.cwd(), ".trailing-positions.json");
            let diskPositions = fs.existsSync(pFile)
                ? JSON.parse(fs.readFileSync(pFile, "utf-8"))
                : [];
            let updated = false;
            let candidates = [
                "ETH",
                "SOL",
                "AVAX",
                "BTC",
                "BNB",
                "XRP",
                "PEPE",
                "DOGE",
                "BONK",
            ];
            try {
                const ctrl = this.readControlsJson();
                if (ctrl) {
                    const c1 = (ctrl.coreWatchlist ||
                        ctrl.strategySettings?.coreWatchlist ||
                        []).map((s) => s.replace("USDT", ""));
                    const c2 = (ctrl.memeWatchlist ||
                        ctrl.strategySettings?.memeWatchlist ||
                        []).map((s) => s.replace("USDT", ""));
                    if (c1.length || c2.length) {
                        candidates = Array.from(new Set([...candidates, ...c1, ...c2]));
                    }
                }
            }
            catch { }
            for (const base of candidates) {
                const sym = base + "USDT";
                // 🛡️ Si ya existe CUALQUIER lote o posición de esta moneda en el disco, NO TOCAR
                if (diskPositions.some(([s, p]) => s === sym ||
                    s.startsWith(base + "_") ||
                    (p && p.symbol && p.symbol.startsWith(base))))
                    continue;
                const spotBal = parseFloat(b.find((x) => x.asset === base)?.free || "0");
                const earnBal = parseFloat(b.find((x) => x.asset === "LD" + base)?.free || "0");
                const totalQty = spotBal + earnBal;
                const curPrice = this.prices[sym] || 0;
                if (totalQty > 0 && curPrice > 0 && totalQty * curPrice >= 10) {
                    let buyPrice = curPrice;
                    let buyTime = Date.now();
                    try {
                        const tr = await this.client.myTrades(sym, { limit: 5 });
                        const lastBuy = (tr.data || [])
                            .reverse()
                            .find((t) => t.isBuyer);
                        if (lastBuy) {
                            buyPrice = parseFloat(lastBuy.price);
                            buyTime = lastBuy.time;
                        }
                    }
                    catch { }
                    diskPositions.push([
                        sym,
                        {
                            symbol: sym,
                            buyPrice,
                            qty: totalQty,
                            investedUsdt: totalQty * buyPrice,
                            highestPrice: Math.max(buyPrice, curPrice),
                            activated: ((curPrice - buyPrice) / buyPrice) * 100 >= 0.8,
                            buyTime,
                        },
                    ]);
                    updated = true;
                    console.log("🔗 [AUTO-DETECT] " +
                        sym +
                        " sincronizado en dashboard: " +
                        totalQty +
                        " " +
                        base +
                        " a $" +
                        buyPrice);
                }
            }
            if (updated) {
                fs.writeFileSync(pFile, JSON.stringify(diskPositions, null, 2), "utf-8");
            }
        }
        catch (e) {
            console.error("Error auto-sincronizando posiciones:", e.message);
        }
    }
    async refreshPnl() {
        // computeRealizedPnl ignora errores por símbolo; si la cuenta no autentica, no tiene sentido llamarlo
        await this.refreshAccount();
        if (this.authError)
            return;
        const s = await computeRealizedPnl(this.client);
        this.pnl = s;
    }
    calculateRSI(closes, period = 14) {
        if (closes.length <= period)
            return 50;
        let gains = 0, losses = 0;
        for (let i = 1; i <= period; i++) {
            const diff = closes[i] - closes[i - 1];
            if (diff >= 0)
                gains += diff;
            else
                losses += Math.abs(diff);
        }
        let avgGain = gains / period;
        let avgLoss = losses / period;
        for (let i = period + 1; i < closes.length; i++) {
            const diff = closes[i] - closes[i - 1];
            if (diff >= 0) {
                avgGain = (avgGain * (period - 1) + diff) / period;
                avgLoss = (avgLoss * (period - 1)) / period;
            }
            else {
                avgGain = (avgGain * (period - 1)) / period;
                avgLoss = (avgLoss * (period - 1) + Math.abs(diff)) / period;
            }
        }
        if (avgLoss === 0)
            return 100;
        return 100 - 100 / (1 + avgGain / avgLoss);
    }
    isWeekendMode() {
        try {
            const now = new Date();
            const dayStr = now.toLocaleDateString("en-US", {
                timeZone: "America/Bogota",
                weekday: "short",
            });
            const parts = new Intl.DateTimeFormat("en-US", {
                timeZone: "America/Bogota",
                hour: "numeric",
                minute: "numeric",
                hour12: false,
            }).formatToParts(now);
            const h = parseInt(parts.find((p) => p.type === "hour")?.value || "0", 10);
            const m = parseInt(parts.find((p) => p.type === "minute")?.value || "0", 10);
            const timeDec = (h === 24 ? 0 : h) + m / 60;
            if (dayStr === "Sat" && timeDec >= 0.5)
                return true;
            if (dayStr === "Sun" && timeDec < 18.0)
                return true;
            return false;
        }
        catch {
            return false;
        }
    }
    isNightMode() {
        try {
            const hour = new Date().toLocaleString("en-US", {
                timeZone: "America/Bogota",
                hour: "numeric",
                hour12: false,
            });
            const h = parseInt(hour, 10);
            return h >= 1 && h < 6;
        }
        catch {
            return false;
        }
    }
    async refreshFng() {
        try {
            const res = await fetch("https://api.alternative.me/fng/?limit=1");
            const d = await res.json();
            const item = d.data?.[0];
            if (item) {
                this.fng = {
                    value: parseInt(item.value, 10),
                    classification: item.value_classification,
                    updatedAt: Date.now(),
                };
            }
        }
        catch (e) { }
    }
    getSuggestedTimeframe(symbol) {
        if (symbol.includes("PEPE") ||
            symbol.includes("BONK") ||
            symbol.includes("DOGE") ||
            false) {
            return {
                timeframe: "15m",
                reason: "Alta velocidad meme (15m aprovecha impulsos rápidos)",
            };
        }
        if (symbol.includes("BTC") || symbol.includes("ETH")) {
            return {
                timeframe: "1h",
                reason: "Filtro de ruido institucional (1H confirma soportes y volumen)",
            };
        }
        if (symbol.includes("AVAX") ||
            symbol.includes("SOL") ||
            symbol.includes("LINK")) {
            return {
                timeframe: "1h",
                reason: "Onda swing equilibrada",
            };
        }
        return {
            timeframe: "1h",
            reason: "Estructura estándar de tendencia",
        };
    }
    getSuggestedMinGain(symbol, pos) {
        const isMeme = symbol.includes("PEPE") ||
            symbol.includes("BONK") ||
            symbol.includes("DOGE");
        const isHighVol = symbol.includes("AVAX") ||
            symbol.includes("SOL") ||
            symbol.includes("NEAR") ||
            symbol.includes("SUI");
        const gap = pos?.upsideGapPct || 0;
        if (isMeme) {
            return {
                minGain: 2.5,
                reason: "Meme de alta velocidad (meta amplia +2.5%)",
            };
        }
        if (gap >= 4.0) {
            return {
                minGain: 2.0,
                reason: `Brecha amplia al techo (+${gap.toFixed(1)}%)`,
            };
        }
        if (isHighVol) {
            return {
                minGain: 1.5,
                reason: "Altcoin dinámica (impulso recomendado +1.5%)",
            };
        }
        if (symbol.includes("ETH")) {
            return {
                minGain: 1.25,
                reason: "Ethereum (rebote viable +1.25%)",
            };
        }
        if (symbol.includes("BTC")) {
            return {
                minGain: 1.0,
                reason: "Bitcoin (rotación ágil +1.0%)",
            };
        }
        return {
            minGain: 1.2,
            reason: "Estructura estándar de rebote",
        };
    }
    getTimeframeForSymbol(symbol, pos) {
        if (pos && pos.customTimeframe)
            return pos.customTimeframe;
        const ctrlFile = path.resolve(process.cwd(), ".strategy-controls.json");
        if (fs.existsSync(ctrlFile)) {
            try {
                const controls = JSON.parse(fs.readFileSync(ctrlFile, "utf-8"));
                if (controls.symbolTimeframes && controls.symbolTimeframes[symbol]) {
                    return controls.symbolTimeframes[symbol];
                }
            }
            catch (e) { }
        }
        return this.getSuggestedTimeframe(symbol).timeframe;
    }
    getRecoveryTracker() {
        if (this.cachedRecoveryTracker)
            return this.cachedRecoveryTracker;
        const ctrlFile = path.resolve(process.cwd(), ".strategy-controls.json");
        if (fs.existsSync(ctrlFile)) {
            try {
                const controls = JSON.parse(fs.readFileSync(ctrlFile, "utf-8"));
                return (controls.recoveryTracker || {
                    targetUsdt: 100.0,
                    recoveredUsdt: 0,
                    tradesCount: 0,
                });
            }
            catch (e) { }
        }
        return { targetUsdt: 100.0, recoveredUsdt: 0, tradesCount: 0 };
    }
    getCallbackPct(symbol, pos) {
        if (pos &&
            typeof pos.customCallbackPct === "number" &&
            pos.customCallbackPct > 0) {
            return pos.customCallbackPct;
        }
        const ctrlFile = path.resolve(process.cwd(), ".strategy-controls.json");
        if (fs.existsSync(ctrlFile)) {
            try {
                const controls = JSON.parse(fs.readFileSync(ctrlFile, "utf-8"));
                if (controls.trailingCallbacks &&
                    typeof controls.trailingCallbacks[symbol] === "number") {
                    return controls.trailingCallbacks[symbol];
                }
                if (controls.trailingCallbacks &&
                    typeof controls.trailingCallbacks["default"] === "number") {
                    return controls.trailingCallbacks["default"];
                }
            }
            catch (e) { }
        }
        if (symbol.includes("PEPE") ||
            symbol.includes("BONK") ||
            symbol.includes("DOGE") ||
            false)
            return 0.45;
        if (symbol.includes("AVAX") || symbol.includes("SOL"))
            return 0.35;
        return 0.25;
    }
    /**
     * Calcula el plan de liquidez institucional y cosecha según el horario de los mercados (Horario Colombia / COT)
     */
    computeSessionPlan(freeUsdt = 0) {
        const now = new Date();
        const cotHour = parseInt(now.toLocaleTimeString("en-US", {
            timeZone: "America/Bogota",
            hour12: false,
            hour: "numeric",
        }), 10);
        const cotMin = parseInt(now.toLocaleTimeString("en-US", {
            timeZone: "America/Bogota",
            minute: "numeric",
        }), 10);
        const isLondon = cotHour >= 3 && cotHour < 7; // 03:00 - 07:00 COT (Apertura Europea)
        const isNY = (cotHour === 8 && cotMin >= 30) || (cotHour > 8 && cotHour < 14); // 08:30 - 14:00 COT (Wall Street)
        const isAfternoonSlide = cotHour >= 14 && cotHour < 17; // 14:00 - 17:00 COT (Cierre NY y deslizamiento)
        const isPreNight = cotHour >= 17 && cotHour < 20; // 17:00 - 20:00 COT (Cosecha previa a Asia)
        const isNight = cotHour >= 20 || cotHour < 3; // 20:00 - 03:00 COT (Drenaje nocturno y trampas)
        let sessionKey = "REGULAR";
        let sessionTitle = "🔄 Sesión Regular / Transición";
        let reservePct = 0.25;
        let lotFractionPct = 0.4;
        let trailingBounceTrigger = 0.35;
        let harvestCallbackPct = undefined;
        let reason = "Flujo estándar intradía. Manteniendo colchón de reserva protegido del 25%.";
        let recommendation = "🔄 Operación cautelosa. El 25% del capital queda blindado ante caídas imprevistas.";
        if (isNight) {
            sessionKey = "NOCTURNO_DRENAJE";
            sessionTitle = "🌙 Drenaje Nocturno (Caza de Stops / Vacío de Liquidez)";
            reservePct = 0.5; // CONGELAR EL 50% PARA LONDRES A LAS 03:00 COT
            lotFractionPct = 0.2;
            trailingBounceTrigger = 0.45;
            reason =
                "Bajo volumen y alto riesgo de caza de stops. El 50% de la caja queda CONGELADA para aprovechar los suelos de Londres a las 03:00 COT.";
            recommendation =
                "🌙 Mantener reserva congelada. Compras bloqueadas salvo pánico extremo (RSI <= 26 con vela de rechazo).";
        }
        else if (isLondon) {
            sessionKey = "LONDRES_REBOTE";
            sessionTitle = "🏰 Rebote de Londres (Apertura Europea / Absorción)";
            reservePct = 0.15;
            lotFractionPct = 0.6;
            trailingBounceTrigger = 0.25;
            reason =
                "Máxima tasa de acierto del ciclo (64%-71%). La liquidez guardada en la noche se despliega en los suelos confirmados.";
            recommendation =
                "🏰 Modo Ofensivo Activo: Despliegue de lotes al 60% cazando suelos con Trailing Buy sensible (+0.25%).";
        }
        else if (isNY) {
            sessionKey = "NY_IMPULSO";
            sessionTitle = "🗽 Impulso Wall Street (Máxima Liquidez y Volumen)";
            reservePct = 0.25;
            lotFractionPct = 0.5;
            trailingBounceTrigger = 0.35;
            reason =
                "Mayor volumen y liquidez institucional del día. Se acompaña la tendencia con Trailing Take Profit expansivo (+0.80% a +3.5%).";
            recommendation =
                "🗽 Dejar correr posiciones vivas con Trailing Take Profit y reservar 25% para retrocesos.";
        }
        else if (isAfternoonSlide) {
            sessionKey = "COSECHA_PRENOCTURNA";
            sessionTitle = "📉 Enfriamiento Post-Wall Street (14:00 - 17:00 COT)";
            reservePct = 0.35;
            lotFractionPct = 0.3;
            trailingBounceTrigger = 0.4;
            reason =
                "Volumen institucional descendente. Desacelerar compras nuevas para no quedar atrapado en deslizamientos de fin de sesión.";
            recommendation =
                "📉 Proteger ganancias del día y ceñir stops en posiciones que alcancen metas.";
        }
        else if (isPreNight) {
            sessionKey = "COSECHA_PRENOCTURNA";
            sessionTitle = "🌆 Cosecha Pre-Nocturna (17:00 - 20:00 COT)";
            reservePct = 0.45;
            lotFractionPct = 0.25;
            trailingBounceTrigger = 0.4;
            harvestCallbackPct = 0.2;
            reason =
                "Ventana dorada de cosecha. Ceñir el Trailing al 0.20% y tomar ganancias con +0.65% para asegurar USDT en el bolsillo antes del corte asiático.";
            recommendation =
                "🌆 Vender y recoger ganancias del día. Maximizar saldo en USDT para recibir la sesión asiática en liquidez.";
        }
        const reservedUsdt = Math.round(freeUsdt * reservePct * 100) / 100;
        const spendableUsdt = Math.max(0, Math.round((freeUsdt - reservedUsdt) * 100) / 100);
        return {
            sessionKey,
            sessionTitle,
            totalFreeUsdt: freeUsdt,
            reservedUsdt,
            spendableUsdt,
            lotFractionPct,
            trailingBounceTrigger,
            harvestCallbackPct,
            reason,
            recommendation,
            updatedAt: Date.now(),
        };
    }
    /** Construye la respuesta a partir de la caché (síncrono, instantáneo) */
    getStatusData() {
        const rawPositions = this.cachedPositions.length > 0
            ? this.cachedPositions
            : this.readJson(".trailing-positions.json");
        const rawBuys = this.readJson(".trailing-buys.json");
        const copRate = this.getCopRate();
        let totalInvested = 0;
        let positionsValue = 0;
        let symMinGains = {};
        try {
            const ctrlFile = path.resolve(process.cwd(), ".strategy-controls.json");
            if (fs.existsSync(ctrlFile)) {
                const parsedCtrl = JSON.parse(fs.readFileSync(ctrlFile, "utf-8"));
                symMinGains = parsedCtrl?.strategySettings?.symbolMinGains || {};
            }
        }
        catch { }
        const positions = rawPositions.map(([symbolOrId, pos]) => {
            const sym = pos.symbol || symbolOrId.split("_")[0];
            const curPrice = this.prices[sym] || pos.buyPrice;
            // 🩺 Auto-corrección visual si buyPrice quedó corrupto (> 2% diferente a investedUsdt / qty)
            const effectiveBuyPrice = pos.qty > 0 &&
                pos.investedUsdt > 0 &&
                Math.abs(pos.buyPrice - pos.investedUsdt / pos.qty) /
                    (pos.investedUsdt / pos.qty) >
                    0.02
                ? Number((pos.investedUsdt / pos.qty).toFixed(8))
                : pos.buyPrice;
            const savedMinGain = pos.customMinGainPct ||
                (typeof symMinGains[sym] === "number" ? symMinGains[sym] : undefined);
            const minGainPct = savedMinGain || (pos.strategy === "cazador_weekend" ? 1.5 : 0.8);
            const target08 = effectiveBuyPrice * (1 + minGainPct / 100);
            let gainPct = ((curPrice - effectiveBuyPrice) / effectiveBuyPrice) * 100;
            const progressPct = ((curPrice - effectiveBuyPrice) / (target08 - effectiveBuyPrice)) * 100;
            let pnlUsdt = pos.qty * curPrice - pos.investedUsdt;
            // Eliminar micro-ruido de redondeo de Binance (ej: -0.00003769 cuando curPrice == buyPrice)
            if (Math.abs(gainPct) < 0.0001 ||
                Math.abs(curPrice - effectiveBuyPrice) < 0.00000001) {
                gainPct = 0;
                pnlUsdt = 0;
            }
            const callback = this.getCallbackPct(sym, pos);
            const suggMg = this.getSuggestedMinGain(sym, pos);
            totalInvested += pos.investedUsdt;
            positionsValue += pos.qty * curPrice;
            const safeHighest = pos.highestPrice > effectiveBuyPrice * 1.15 || pos.highestPrice < effectiveBuyPrice
                ? Math.max(effectiveBuyPrice, curPrice)
                : pos.highestPrice;
            return {
                id: pos.lotId || (pos.id && pos.id !== sym ? pos.id : symbolOrId),
                symbol: sym,
                lotIndex: pos.lotIndex || 1,
                strategy: pos.strategy || "trailing_rebound",
                base: sym.replace("USDT", ""),
                qty: pos.qty,
                investedUsdt: pos.investedUsdt,
                buyPrice: effectiveBuyPrice,
                curPrice,
                target08,
                targetPrice: target08,
                minGainPct,
                isCustomMinGain: !!pos.customMinGainPct,
                suggestedMinGain: suggMg.minGain,
                suggestedMinGainReason: suggMg.reason,
                progressPct: Math.max(0, Math.min(100, progressPct)),
                gainPct,
                pnlUsdt,
                pnlCop: pnlUsdt * copRate,
                highestPrice: safeHighest,
                peakGainPct: ((safeHighest - effectiveBuyPrice) / effectiveBuyPrice) * 100,
                stopPrice: safeHighest * (1 - callback / 100),
                lockedFloorGainPct: pos.lockedFloorGainPct || null,
                callbackPct: callback,
                isCustomCallback: !!pos.customCallbackPct,
                suggestedCallback: sym.includes("PEPE") ||
                    sym.includes("BONK") ||
                    sym.includes("DOGE") ||
                    false
                    ? 0.45
                    : sym.includes("AVAX") || sym.includes("SOL")
                        ? 0.35
                        : 0.25,
                suggestedReason: sym.includes("PEPE") ||
                    sym.includes("BONK") ||
                    sym.includes("DOGE") ||
                    false
                    ? "Alta volatilidad Meme (tolerar micro-retrocesos)"
                    : sym.includes("AVAX") || sym.includes("SOL")
                        ? "Volatilidad media"
                        : "Mercado clásico (salida ágil)",
                timeframe: this.getTimeframeForSymbol(sym, pos),
                suggestedTimeframe: this.getSuggestedTimeframe(sym).timeframe,
                suggestedTimeframeReason: this.getSuggestedTimeframe(sym).reason,
                isTimeframeOptimal: this.getTimeframeForSymbol(sym, pos) ===
                    this.getSuggestedTimeframe(sym).timeframe,
                activated: !!pos.activated,
            };
        });
        const activeSymbolsSet = new Set(rawPositions.map(([p]) => (p || "").split("_")[0]));
        const radarSymbols = this.trackedSymbols().filter((s) => s !== "USDTCOP" && !activeSymbolsSet.has(s));
        const radar = radarSymbols.map((sym) => {
            const meta = this.radarMeta[sym];
            const watch = rawBuys.find(([s]) => s === sym)?.[1];
            const telem = this.huntingTelemetry[sym];
            return {
                symbol: sym,
                curPrice: this.prices[sym] ?? null,
                rsi: meta ? meta.rsi : null,
                dropPct: meta ? meta.dropPct : null,
                isHunting: !!watch,
                lowestPrice: watch?.lowestPrice ?? null,
                armedPrice: watch?.armedPrice ?? null,
                huntingData: telem ?? null,
            };
        });
        // TELEMETRÍA DE FUTUROS (MODO DESARROLLADOR / SIMULACIÓN)
        let futuresState = {
            isSimulated: true,
            enabled: true,
            virtualBalanceUsdt: 30.0,
            startingBalanceUsdt: 30.0,
            maxActivePositions: 2,
            defaultMarginPerTrade: 5.0,
            defaultLeverage: 2,
            stopLossPct: 1.2,
            trailingTriggerPct: 0.8,
        };
        try {
            const f = path.resolve(process.cwd(), ".futures-sim-state.json");
            if (fs.existsSync(f))
                futuresState = {
                    ...futuresState,
                    ...JSON.parse(fs.readFileSync(f, "utf-8")),
                };
        }
        catch { }
        let rawFutPositions = [];
        try {
            const f = path.resolve(process.cwd(), ".futures-sim-positions.json");
            if (fs.existsSync(f))
                rawFutPositions = JSON.parse(fs.readFileSync(f, "utf-8"));
        }
        catch { }
        let rawFutTrades = [];
        try {
            const f = path.resolve(process.cwd(), ".futures-sim-trades.json");
            if (fs.existsSync(f))
                rawFutTrades = JSON.parse(fs.readFileSync(f, "utf-8"));
        }
        catch { }
        let futuresRadar = [];
        try {
            const f = path.resolve(process.cwd(), ".futures-radar.json");
            if (fs.existsSync(f))
                futuresRadar = JSON.parse(fs.readFileSync(f, "utf-8"));
        }
        catch { }
        // Calcular PnL flotante tick a tick en posiciones vivas
        const enrichedFutPositions = rawFutPositions.map((pos) => {
            const curPrice = this.prices[pos.symbol] || pos.entryPrice;
            let floatingPnlUsdt = 0;
            if (pos.side === "LONG") {
                floatingPnlUsdt = (curPrice - pos.entryPrice) * pos.contracts;
            }
            else {
                floatingPnlUsdt = (pos.entryPrice - curPrice) * pos.contracts;
            }
            const floatingRoePct = pos.marginUsdt > 0 ? (floatingPnlUsdt / pos.marginUsdt) * 100 : 0;
            return {
                ...pos,
                curPrice,
                floatingPnlUsdt,
                floatingRoePct,
            };
        });
        const futWins = rawFutTrades.filter((t) => t.netPnlUsdt > 0).length;
        const futLosses = rawFutTrades.filter((t) => t.netPnlUsdt <= 0).length;
        const futWinRate = rawFutTrades.length > 0
            ? ((futWins / rawFutTrades.length) * 100).toFixed(1)
            : "0.0";
        const futRealizedPnl = rawFutTrades.reduce((acc, t) => acc + (t.netPnlUsdt || 0), 0);
        const futFloatingPnl = enrichedFutPositions.reduce((acc, p) => acc + (p.floatingPnlUsdt || 0), 0);
        const futLockedMargin = enrichedFutPositions.reduce((acc, p) => acc + (p.marginUsdt || 0), 0);
        const isSim = futuresState.isSimulated !== false;
        const realFutBal = this.futuresBalance !== null
            ? this.futuresBalance
            : futuresState.virtualBalanceUsdt || 14.57;
        const displayedBalance = isSim
            ? (futuresState.virtualBalanceUsdt ?? 10)
            : realFutBal;
        const totalEquityUsdt = isSim
            ? Number((displayedBalance + futLockedMargin + futFloatingPnl).toFixed(4))
            : realFutBal;
        const futuresTelemetry = {
            state: futuresState,
            isSimulated: isSim,
            futuresBalance: realFutBal,
            futuresAvailable: this.futuresAvailable !== null ? this.futuresAvailable : realFutBal,
            positions: enrichedFutPositions,
            trades: rawFutTrades.slice(-25).reverse(),
            radar: futuresRadar,
            stats: {
                startingBalanceUsdt: isSim ? futuresState.startingBalanceUsdt : 14.57,
                virtualBalanceUsdt: displayedBalance,
                lockedMarginUsdt: Number(futLockedMargin.toFixed(4)),
                totalEquityUsdt,
                realizedPnlUsdt: futRealizedPnl,
                floatingPnlUsdt: futFloatingPnl,
                wins: futWins,
                losses: futLosses,
                winRate: futWinRate,
            },
        };
        const spotCash = (this.usdtFree ?? 0) + (this.usdtEarn ?? 0);
        const futCash = !isSim ? realFutBal : 0;
        let realSpotPortfolioUsdt = 0;
        if (this.realSpotBalances.length > 0) {
            for (const bal of this.realSpotBalances) {
                if (bal.asset === "USDT" ||
                    bal.asset === "LDUSDT" ||
                    bal.asset === "USDC" ||
                    bal.asset === "FDUSD") {
                    realSpotPortfolioUsdt += bal.qty;
                }
                else {
                    const cleanAsset = bal.asset.startsWith("LD")
                        ? bal.asset.slice(2)
                        : bal.asset;
                    const pLive = this.prices[`${cleanAsset}USDT`] || 0;
                    if (pLive > 0)
                        realSpotPortfolioUsdt += bal.qty * pLive;
                }
            }
        }
        const total = realSpotPortfolioUsdt > 0
            ? realSpotPortfolioUsdt + futCash
            : positionsValue + spotCash + futCash;
        const p = this.pnl;
        // SINCRONIZACIÓN HÍBRIDA: Fusionar trades locales del bot con la auditoría de Binance
        let localLedger = this.cachedDbTrades && this.cachedDbTrades.length > 0
            ? this.cachedDbTrades
            : [];
        if (!localLedger.length) {
            try {
                const f = path.resolve(process.cwd(), ".closed-trades.json");
                if (fs.existsSync(f))
                    localLedger = JSON.parse(fs.readFileSync(f, "utf-8"));
            }
            catch { }
        }
        const binanceCycles = p ? p.cycles : [];
        const syncMap = new Map();
        // 1. Cargar ciclos de Binance
        for (const c of binanceCycles) {
            const key = String(c.orderId || c.symbol + "_" + Math.round(c.time / 1000));
            syncMap.set(key, {
                symbol: c.symbol,
                orderId: c.orderId,
                time: c.time,
                qty: c.qty,
                avgBuy: c.avgBuy,
                avgSell: c.avgSell,
                costUsdt: c.costUsdt,
                proceedsUsdt: c.proceedsUsdt,
                feesUsdt: c.feesUsdt,
                pnlUsdt: c.pnlUsdt,
                pnlPct: c.pnlPct,
            });
        }
        // 2. Fusionar trades locales (Supabase) con deduplicación e igualación de costo por sub-lote
        for (const l of localLedger) {
            let matchedKey = null;
            let cOrderIdMatched = false;
            for (const [k, c] of syncMap.entries()) {
                if (c.orderId && l.orderId && String(c.orderId) === String(l.orderId)) {
                    matchedKey = k;
                    cOrderIdMatched = true;
                    break;
                }
                if (c.symbol === l.symbol) {
                    const priceDiff = Math.abs((c.avgSell || 0) - (l.sellPrice || 0)) / (c.avgSell || 1);
                    const timeDiff = Math.abs((c.time || 0) - (l.time || 0));
                    if (priceDiff < 0.01 && timeDiff < 6 * 3600 * 1000) {
                        matchedKey = k;
                        break;
                    }
                }
            }
            if (matchedKey) {
                const existing = syncMap.get(matchedKey);
                if (existing && typeof l.pnlUsdt === "number") {
                    existing.avgBuy = l.buyPrice || existing.avgBuy;
                    existing.avgSell = l.sellPrice || existing.avgSell;
                    existing.costUsdt =
                        l.costUsdt || existing.qty * (l.buyPrice || existing.avgBuy);
                    existing.proceedsUsdt = l.proceedsUsdt || existing.proceedsUsdt;
                    existing.feesUsdt =
                        l.feesUsdt !== undefined ? l.feesUsdt : existing.feesUsdt;
                    existing.pnlUsdt = l.pnlUsdt;
                    existing.pnlPct = l.pnlPct !== undefined ? l.pnlPct : existing.pnlPct;
                }
            }
            else {
                const key = String(l.orderId || l.symbol + "_" + Math.round(l.time / 1000));
                if (!syncMap.has(key)) {
                    syncMap.set(key, {
                        symbol: l.symbol,
                        orderId: l.orderId,
                        time: l.time,
                        qty: l.qty,
                        avgBuy: l.buyPrice,
                        avgSell: l.sellPrice,
                        costUsdt: l.costUsdt,
                        proceedsUsdt: l.proceedsUsdt,
                        feesUsdt: l.feesUsdt,
                        pnlUsdt: l.pnlUsdt,
                        pnlPct: l.pnlPct,
                    });
                }
            }
        }
        const allMergedCycles = Array.from(syncMap.values()).sort((a, b) => a.time - b.time);
        const grossWinsUsdt = allMergedCycles
            .filter((c) => (c.pnlUsdt || 0) >= 0)
            .reduce((acc, c) => acc + (c.pnlUsdt || 0), 0);
        const grossLossesUsdt = allMergedCycles
            .filter((c) => (c.pnlUsdt || 0) < 0)
            .reduce((acc, c) => acc + (c.pnlUsdt || 0), 0);
        const totalMergedPnl = grossWinsUsdt + grossLossesUsdt;
        const totalWins = allMergedCycles.filter((c) => (c.pnlUsdt || 0) >= 0).length;
        const totalLosses = allMergedCycles.filter((c) => (c.pnlUsdt || 0) < 0).length;
        const totalCycles = allMergedCycles.length;
        const calculatedWinRate = totalCycles > 0 ? Math.round((totalWins / totalCycles) * 100) : 100;
        const uniqueOpenCoins = new Set(positions.map((pos) => pos.symbol))
            .size;
        return {
            updatedAt: new Date().toISOString(),
            pricesFresh: Date.now() - this.lastPriceOk < 15000,
            accountAvailable: this.usdtFree !== null,
            authError: this.authError,
            walletSplit: this.getWalletSplit(this.usdtFree ?? 0),
            portfolio: {
                totalEstimatedUsdt: total,
                totalEstimatedCop: total * copRate,
                copRate: copRate,
                copPerUsdt: copRate,
                p2pCopRate: 4200,
                usdtFree: this.usdtFree,
                usdtEarn: this.usdtEarn,
                usdtFutures: this.futuresBalance !== null ? this.futuresBalance : 0,
                totalInvested,
                openPositionsCount: uniqueOpenCoins,
                totalLotsCount: positions.length,
                maxSlots: 7,
            },
            positions,
            radar,
            huntingWatches: Object.values(this.huntingTelemetry),
            performance: {
                totalPnlUsdt: totalMergedPnl,
                totalPnlCop: totalMergedPnl * copRate,
                grossWinsUsdt: grossWinsUsdt,
                grossLossesUsdt: grossLossesUsdt,
                wins: totalWins,
                losses: totalLosses,
                cyclesCount: totalCycles,
                winRate: calculatedWinRate,
            },
            marketSentiment: this.fng || {
                value: 50,
                classification: "Neutral",
                updatedAt: Date.now(),
            },
            nightMode: this.isNightMode(),
            weekendMode: this.isWeekendMode(),
            sessionPlan: (() => {
                try {
                    const spFile = path.resolve(process.cwd(), ".session-liquidity-plan.json");
                    if (fs.existsSync(spFile)) {
                        const data = JSON.parse(fs.readFileSync(spFile, "utf-8"));
                        if (Date.now() - (data.updatedAt || 0) < 60000)
                            return data;
                    }
                }
                catch (e) { }
                return this.computeSessionPlan(spotCash);
            })(),
            projections: allMergedCycles.length > 0
                ? (() => {
                    const firstTime = allMergedCycles[0].time || Date.now() - 7 * 86400 * 1000;
                    const days = Math.max(1, (Date.now() - firstTime) / (86400 * 1000));
                    const dailyRunRate = Math.max(0.1, grossWinsUsdt / days);
                    return {
                        daysTracked: Math.round(days),
                        dailyAvgUsdt: dailyRunRate,
                        dailyAvgCop: dailyRunRate * copRate,
                        p30dUsdt: dailyRunRate * 30,
                        p30dCop: dailyRunRate * 30 * copRate,
                        p60dUsdt: dailyRunRate * 60,
                        p60dCop: dailyRunRate * 60 * copRate,
                        p90dUsdt: dailyRunRate * 90,
                        p90dCop: dailyRunRate * 90 * copRate,
                    };
                })()
                : null,
            recentCycles: (() => {
                const resetAt = Number(this.cachedCrisisRecovery?.historyResetAt || 0);
                const filtered = resetAt > 0
                    ? allMergedCycles.filter((c) => Number(c.time || c.timestamp || 0) >= resetAt)
                    : allMergedCycles;
                return filtered.slice(-70).reverse();
            })(),
            macroNewsState: this.cachedMacroNewsState || null,
            disabledBuySymbols: this.cachedDisabledBuySymbols || [],
            maxSpotBuyUsdt: this.cachedMaxSpotBuyUsdt || 45,
            shadowCaptures: Object.values(this.cachedShadowCaptures || {}),
            lossRecoveryMemory: Object.values(this.cachedLossRecoveryMemory || {}).map((m) => {
                const curP = this.prices[m.symbol] || m.exitPrice || 0;
                const exitP = Number(m.exitPrice || 0);
                const changeFromSlPct = exitP > 0 && curP > 0 ? ((curP - exitP) / exitP) * 100 : 0;
                return {
                    ...m,
                    curPrice: curP,
                    changeFromSlPct: Number(changeFromSlPct.toFixed(2)),
                };
            }),
            watchlistSymbols: this.cachedWatchlistSymbols || [
                "BTCUSDT",
                "ETHUSDT",
                "SOLUSDT",
                "BNBUSDT",
                "XRPUSDT",
                "AVAXUSDT",
                "NEARUSDT",
                "SUIUSDT",
                "PEPEUSDT",
                "DOGEUSDT",
            ],
            futuresTelemetry,
            recoveryTracker: (() => {
                const baseTracker = this.cachedRecoveryTracker ||
                    this.getRecoveryTracker() || {
                    targetUsdt: 100.0,
                    recoveredUsdt: 0,
                    tradesCount: 0,
                };
                const crisis = this.cachedCrisisRecovery;
                if (crisis &&
                    crisis.enabled &&
                    (crisis.historyResetAt || crisis.startedAt)) {
                    const sinceTs = Number(crisis.historyResetAt || crisis.startedAt) || 0;
                    let crisisWinsUsdt = 0;
                    let crisisWinsCount = 0;
                    let newLossesSinceResetUsdt = 0;
                    for (const c of allMergedCycles) {
                        const tMs = Number(c.time || c.timestamp || 0);
                        if (tMs >= sinceTs) {
                            const p = Number(c.pnlUsdt ?? c.netProfitUsdt ?? 0);
                            if (p > 0) {
                                crisisWinsUsdt += p;
                                crisisWinsCount += 1;
                            }
                            else if (p < 0) {
                                newLossesSinceResetUsdt += Math.abs(p);
                            }
                        }
                    }
                    const baseDebt = Number(crisis.targetDebtUsdt ?? crisis.initialLossUsdt ?? 37.95);
                    const crisisTarget = parseFloat((baseDebt + newLossesSinceResetUsdt).toFixed(4));
                    const grossRecovered = parseFloat(crisisWinsUsdt.toFixed(4));
                    const debtRemaining = Math.max(0, parseFloat((crisisTarget - grossRecovered).toFixed(4)));
                    const amortizedPct = crisisTarget > 0
                        ? Math.min(100, Math.round((grossRecovered / crisisTarget) * 100))
                        : 100;
                    const netRecovered = parseFloat((grossRecovered - crisisTarget).toFixed(4));
                    return {
                        crisisMode: true,
                        startedAt: sinceTs,
                        startedLabel: crisis.startedLabel || "5 dic 2026",
                        initialLossUsdt: baseDebt,
                        realizedLossesSinceStartUsdt: parseFloat(newLossesSinceResetUsdt.toFixed(4)),
                        targetUsdt: crisisTarget,
                        historicalLossesUsdt: crisisTarget,
                        grossRecoveredUsdt: grossRecovered,
                        netRecoveredUsdt: netRecovered,
                        debtRemainingUsdt: debtRemaining,
                        debtAmortizedPct: amortizedPct,
                        recoveredUsdt: grossRecovered,
                        remainingUsdt: debtRemaining,
                        tradesCount: crisisWinsCount,
                    };
                }
                const debtTarget = baseTracker.targetUsdt || 100.0;
                const grossRecovered = Math.max(0, parseFloat(grossWinsUsdt.toFixed(4)));
                const historicalLosses = Math.max(15.38, parseFloat(Math.abs(grossLossesUsdt).toFixed(4)));
                const debtRemaining = Math.max(0, parseFloat((historicalLosses - grossRecovered).toFixed(4)));
                const amortizedPct = Math.min(100, Math.round((grossRecovered / historicalLosses) * 100));
                const netRecovered = parseFloat((grossRecovered - historicalLosses).toFixed(4));
                return {
                    crisisMode: false,
                    targetUsdt: debtTarget,
                    historicalLossesUsdt: historicalLosses,
                    grossRecoveredUsdt: grossRecovered,
                    netRecoveredUsdt: netRecovered,
                    debtRemainingUsdt: debtRemaining,
                    debtAmortizedPct: amortizedPct,
                    recoveredUsdt: grossRecovered,
                    remainingUsdt: debtRemaining,
                    tradesCount: totalWins,
                };
            })(),
            fridayBenchmark: (() => {
                try {
                    const cachedRanges = marketRangesManager.getCalculatedRanges();
                    const symbols = [
                        "BTCUSDT",
                        "ETHUSDT",
                        "SOLUSDT",
                        "BNBUSDT",
                        "DOGEUSDT",
                        "PEPEUSDT",
                    ];
                    const items = symbols.map((sym) => {
                        const curP = this.prices[sym] || cachedRanges[sym]?.curPrice || 0;
                        const dyn = marketRangesManager.getWeekendDynamicBounce(sym, curP);
                        const r = cachedRanges[sym];
                        return {
                            symbol: sym,
                            curPrice: curP,
                            fridayAnchorPrice: dyn.fridayAnchorPrice,
                            fridayDropPct: dyn.fridayDropPct,
                            minRequiredDropPct: dyn.minRequiredDropPct,
                            qualifiesDrop: dyn.qualifiesDrop,
                            dynamicBouncePct: dyn.dynamicBouncePct,
                            piso: r?.effectivePiso || 0,
                            techo: r?.effectiveTecho || dyn.fridayAnchorPrice,
                            weekendRegime: r?.weekendRegime || "HIBERNACION_LATERAL",
                        };
                    });
                    const d = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Bogota" }));
                    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
                    const dayStr = days[d.getDay()];
                    const timeDec = d.getHours() + d.getMinutes() / 60;
                    const isVeda = dayStr === "Fri" || (dayStr === "Sat" && timeDec < 2.0);
                    return {
                        isVeda,
                        dayStr,
                        timeDec,
                        vedaLabel: isVeda
                            ? "🛑 Veda de Compras Activa (Esperando Sábado 02:00 AM COT)"
                            : "🟢 Cacería de Suelo Habilitada",
                        items,
                        updatedAt: Date.now(),
                    };
                }
                catch {
                    return null;
                }
            })(),
        };
    }
    queuePositionAction(payload) {
        try {
            const actionFile = path.resolve(process.cwd(), ".position-action.json");
            let list = [];
            if (fs.existsSync(actionFile)) {
                try {
                    const prev = JSON.parse(fs.readFileSync(actionFile, "utf-8"));
                    if (Array.isArray(prev))
                        list = prev;
                    else if (prev && typeof prev === "object")
                        list = [prev];
                }
                catch { }
            }
            list.push({ ...payload, time: payload.time || Date.now() });
            fs.writeFileSync(actionFile, JSON.stringify(list, null, 2), "utf-8");
        }
        catch (e) {
            console.error("Error escribiendo .position-action.json:", e.message);
        }
    }
    async updatePositionCustomParams(opts) {
        const cleanSym = (opts.symbol || "").split("_")[0];
        const matchesPos = (k, p) => (opts.id && (k === opts.id || p?.lotId === opts.id)) ||
            (cleanSym &&
                ((p?.symbol || k).split("_")[0] === cleanSym || k === cleanSym));
        // 1. Actualizar caché en memoria del dashboard para que /api/status responda al instante
        const updatedPositions = [];
        for (const [k, p] of this.cachedPositions) {
            if (matchesPos(k, p)) {
                if (opts.customCallbackPct !== undefined)
                    p.customCallbackPct = opts.customCallbackPct;
                if (opts.customTimeframe !== undefined)
                    p.customTimeframe = opts.customTimeframe;
                if (opts.customMinGainPct === null) {
                    delete p.customMinGainPct;
                }
                else if (opts.customMinGainPct !== undefined) {
                    p.customMinGainPct = opts.customMinGainPct;
                }
                updatedPositions.push({ ...p, lotId: p.lotId || k });
            }
        }
        // 2. Actualizar archivo local .trailing-positions.json (soporta múltiples lotes)
        const posFile = path.resolve(process.cwd(), ".trailing-positions.json");
        if (fs.existsSync(posFile)) {
            try {
                const positions = JSON.parse(fs.readFileSync(posFile, "utf-8"));
                const map = new Map(positions);
                let changed = false;
                for (const [k, p] of map.entries()) {
                    if (matchesPos(k, p)) {
                        if (opts.customCallbackPct !== undefined)
                            p.customCallbackPct = opts.customCallbackPct;
                        if (opts.customTimeframe !== undefined)
                            p.customTimeframe = opts.customTimeframe;
                        if (opts.customMinGainPct !== undefined)
                            p.customMinGainPct = opts.customMinGainPct;
                        map.set(k, p);
                        changed = true;
                        if (!updatedPositions.some((u) => (u.lotId || u.symbol) === (p.lotId || k))) {
                            updatedPositions.push({ ...p, lotId: p.lotId || k });
                        }
                    }
                }
                if (changed) {
                    fs.writeFileSync(posFile, JSON.stringify(Array.from(map.entries()), null, 2), "utf-8");
                }
            }
            catch { }
        }
        // 3. Persistir en Supabase para que refreshCloudData() no revierta el cambio
        if (supabaseDb.isAvailable()) {
            for (const up of updatedPositions) {
                try {
                    await supabaseDb.saveActivePosition(up);
                }
                catch { }
            }
        }
        // 4. Notificar al motor del bot en memoria vía cola .position-action.json
        this.queuePositionAction({
            action: "update_pos_params",
            id: opts.id || cleanSym,
            symbol: cleanSym,
            customCallbackPct: opts.customCallbackPct,
            customTimeframe: opts.customTimeframe,
            customMinGainPct: opts.customMinGainPct,
        });
    }
    lastClosedTradesCloudSyncMs = 0;
    applyControlsToDashboardCache(controls) {
        if (!controls)
            return;
        if (controls.recoveryTracker) {
            this.cachedRecoveryTracker = controls.recoveryTracker;
        }
        if (controls.strategySettings?.crisisRecovery) {
            this.cachedCrisisRecovery = controls.strategySettings.crisisRecovery;
        }
        if (controls.strategySettings?.macroNewsState) {
            this.cachedMacroNewsState = controls.strategySettings.macroNewsState;
        }
        if (controls.strategySettings) {
            if (Array.isArray(controls.strategySettings.disabledBuySymbols)) {
                this.cachedDisabledBuySymbols = controls.strategySettings.disabledBuySymbols;
            }
            if (typeof controls.strategySettings.maxSpotBuyUsdt === "number" &&
                controls.strategySettings.maxSpotBuyUsdt >= 12) {
                this.cachedMaxSpotBuyUsdt = controls.strategySettings.maxSpotBuyUsdt;
            }
            if (controls.strategySettings.shadowCaptures &&
                typeof controls.strategySettings.shadowCaptures === "object") {
                this.cachedShadowCaptures = controls.strategySettings.shadowCaptures;
            }
            else {
                this.cachedShadowCaptures = {};
            }
            if (controls.strategySettings.lossRecoveryMemory &&
                typeof controls.strategySettings.lossRecoveryMemory === "object") {
                this.cachedLossRecoveryMemory = controls.strategySettings.lossRecoveryMemory;
            }
            else {
                this.cachedLossRecoveryMemory = {};
            }
            const coreW = Array.isArray(controls.coreWatchlist || controls.strategySettings.coreWatchlist)
                ? controls.coreWatchlist || controls.strategySettings.coreWatchlist
                : [
                    "BTCUSDT",
                    "ETHUSDT",
                    "SOLUSDT",
                    "BNBUSDT",
                    "XRPUSDT",
                    "AVAXUSDT",
                    "NEARUSDT",
                    "SUIUSDT",
                ];
            const memeW = Array.isArray(controls.memeWatchlist || controls.strategySettings.memeWatchlist)
                ? controls.memeWatchlist || controls.strategySettings.memeWatchlist
                : ["PEPEUSDT", "DOGEUSDT"];
            this.cachedWatchlistSymbols = Array.from(new Set([...coreW, ...memeW]));
        }
    }
    async refreshLocalMirror() {
        try {
            const localPosPath = path.resolve(process.cwd(), ".trailing-positions.json");
            if (fs.existsSync(localPosPath)) {
                const localPos = this.readJson(".trailing-positions.json");
                if (Array.isArray(localPos)) {
                    this.cachedPositions = localPos;
                }
            }
            const localCtrl = this.readControlsJson();
            if (localCtrl) {
                this.applyControlsToDashboardCache(localCtrl);
            }
            const localTrades = this.readJson(".closed-trades.json");
            if (Array.isArray(localTrades) && localTrades.length > this.cachedDbTrades.length) {
                this.cachedDbTrades = localTrades.slice(0, 100);
            }
        }
        catch { }
    }
    async refreshCloudData() {
        if (!supabaseDb.isAvailable())
            return;
        try {
            const activeMap = await supabaseDb.loadActivePositions();
            if (activeMap && activeMap.size > 0) {
                this.cachedPositions = Array.from(activeMap.entries()).map(([k, p]) => [
                    k,
                    {
                        ...p,
                        id: p.lotId || k,
                        lotId: p.lotId || k,
                        symbol: (p.symbol || k).split("_")[0],
                        buyPrice: p.buyPrice || p.buy_price || 0,
                        qty: p.qty || 0,
                        investedUsdt: p.investedUsdt || p.invested_usdt || 0,
                        highestPrice: p.highestPrice ||
                            p.highest_price ||
                            p.buyPrice ||
                            p.buy_price ||
                            0,
                        activated: p.activated === true,
                        buyTime: p.buyTime || p.buy_time || Date.now(),
                        strategy: p.strategy || "trailing_rebound",
                        customCallbackPct: p.customCallbackPct ?? p.custom_callback_pct ?? null,
                        customTimeframe: p.customTimeframe ?? p.custom_timeframe ?? null,
                        partialProfitTaken: p.partialProfitTaken === true ||
                            p.partial_profit_taken === true,
                    },
                ]);
            }
            const controls = await supabaseDb.loadStrategyControls();
            if (controls) {
                this.applyControlsToDashboardCache(controls);
            }
            // Cargar historial cerrado desde Supabase solo al arrancar o cada 30 min (evita 1.7M filas/día de egress)
            const now = Date.now();
            if (this.cachedDbTrades.length === 0 || now - this.lastClosedTradesCloudSyncMs >= 30 * 60 * 1000) {
                const closed = await supabaseDb.loadClosedTrades(100);
                if (closed && closed.length > 0) {
                    this.cachedDbTrades = closed;
                    this.lastClosedTradesCloudSyncMs = now;
                }
            }
        }
        catch (e) {
            console.error("Error sincronizando cloudData desde Supabase:", e.message);
        }
    }
    simLock = Promise.resolve();
    lastSimSlCooldownBySymbol = {};
    consecutiveAutoSlCount = 0;
    async fetchFuturesKlinesParsed(sym, tf, limit = 70) {
        try {
            const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${tf}&limit=${limit}`, { signal: AbortSignal.timeout(4000) });
            const d = await r.json();
            if (Array.isArray(d) && d.length > 0)
                return parseBinanceKlines(d);
        }
        catch { }
        try {
            const r2 = await fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${tf}&limit=${limit}`, { signal: AbortSignal.timeout(4000) });
            const d2 = await r2.json();
            if (Array.isArray(d2) && d2.length > 0)
                return parseBinanceKlines(d2);
        }
        catch { }
        return [];
    }
    async getQuantScalpUniverse() {
        const watchSyms = [
            "BTCUSDT",
            "ETHUSDT",
            "SOLUSDT",
            "XRPUSDT",
            "DOGEUSDT",
            "BNBUSDT",
            "AVAXUSDT",
            "SUIUSDT",
            "ADAUSDT",
            "LINKUSDT",
        ];
        let hotCoins = this.cachedHotFuturesCoins.list || [];
        if (Date.now() - this.cachedHotFuturesCoins.ts > 20000 || hotCoins.length === 0) {
            try {
                const rAll = await fetch("https://fapi.binance.com/fapi/v1/ticker/24hr", {
                    signal: AbortSignal.timeout(4500),
                });
                const allTickers = await rAll.json();
                if (Array.isArray(allTickers)) {
                    const excluded = new Set([
                        "USDCUSDT",
                        "FDUSDUSDT",
                        "TUSDUSDT",
                        "USDPUSDT",
                        "BUSDUSDT",
                        "BTCDOMUSDT",
                        "DEFIUSDT",
                    ]);
                    hotCoins = allTickers
                        .filter((t) => {
                        const sym = String(t.symbol || "");
                        if (!sym.endsWith("USDT") || sym.includes("_") || excluded.has(sym))
                            return false;
                        const vol = parseFloat(t.quoteVolume || "0");
                        const hi = parseFloat(t.highPrice || "0");
                        const lo = parseFloat(t.lowPrice || "0");
                        // Incluir Top volátiles líquidas (>= $80M vol) pero EXCLUIR monedas trampa/manipuladas (> 35% rango 24h)
                        const rng24 = lo > 0 ? ((hi - lo) / lo) * 100 : 999;
                        return vol >= 80_000_000 && hi > lo && lo > 0 && rng24 <= 35;
                    })
                        .map((t) => {
                        const price = parseFloat(t.lastPrice || "0");
                        const hi = parseFloat(t.highPrice || "0");
                        const lo = parseFloat(t.lowPrice || "0");
                        const chg24h = parseFloat(t.priceChangePercent || "0");
                        const range24hPct = ((hi - lo) / lo) * 100;
                        const volumeM = parseFloat(t.quoteVolume || "0") / 1_000_000;
                        const score = range24hPct * 0.7 + Math.abs(chg24h) * 0.6;
                        return {
                            symbol: t.symbol,
                            price,
                            chg24h: Number(chg24h.toFixed(1)),
                            range24hPct: Number(range24hPct.toFixed(1)),
                            volumeM: Math.round(volumeM),
                            score,
                        };
                    })
                        .sort((a, b) => b.score - a.score)
                        .slice(0, 6);
                    this.cachedHotFuturesCoins = { ts: Date.now(), list: hotCoins };
                }
            }
            catch { }
        }
        const scanSet = Array.from(new Set([...watchSyms, ...hotCoins.slice(0, 4).map((c) => c.symbol)]));
        return { scanSet, hotCoins };
    }
    lastTrailAtrUpdateByPos = {};
    async findBestQuantScalpSignal(openSymbols, inverseMode) {
        const { hotCoins } = await this.getQuantScalpUniverse();
        // Portafolio Combinado Validado 5 años reales (2021-2026) en quant-lab/backtest_5y_r3.py:
        // +127.2% neto | MaxDD -14.3% | Sharpe 1.32 | 5/5 años positivos en H (4H) y 4/5 en I (1D).
        const hUniverse = [
            "BTCUSDT",
            "ETHUSDT",
            "SOLUSDT",
            "BNBUSDT",
            "DOGEUSDT",
            "AVAXUSDT",
            "LINKUSDT",
        ];
        const iUniverse = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"];
        const allSyms = Array.from(new Set([...hUniverse, ...iUniverse]));
        const btc1d = await this.fetchFuturesKlinesParsed("BTCUSDT", "1d", 75);
        const nowMs = Date.now();
        const candidates = [];
        await Promise.all(allSyms.map(async (sym) => {
            if (openSymbols.has(sym))
                return;
            const slCoolUntil = this.lastSimSlCooldownBySymbol[sym] || 0;
            if (nowMs < slCoolUntil)
                return;
            try {
                const sigList = [];
                if (hUniverse.includes(sym)) {
                    const k4h = await this.fetchFuturesKlinesParsed(sym, "4h", 75);
                    const sigH = evaluateTrend4hPullbackSetup({ symbol: sym, k4h, btc1d });
                    if (sigH)
                        sigList.push(sigH);
                }
                if (iUniverse.includes(sym)) {
                    const k1d = sym === "BTCUSDT" ? btc1d : await this.fetchFuturesKlinesParsed(sym, "1d", 40);
                    const sigI = evaluateDailyDonchianSetup({ symbol: sym, k1d, btc1d });
                    if (sigI)
                        sigList.push(sigI);
                }
                for (const sig of sigList) {
                    if (sig.score >= 75) {
                        const finalSide = inverseMode
                            ? sig.side === "LONG"
                                ? "SHORT"
                                : "LONG"
                            : sig.side;
                        candidates.push({
                            ...sig,
                            side: finalSide,
                            originalSide: sig.side,
                            isInverse: inverseMode,
                            reason: inverseMode
                                ? `🔄 MODO INVERSO (${sig.side}→${finalSide}): ${sig.reason}`
                                : sig.reason,
                        });
                    }
                }
            }
            catch { }
        }));
        candidates.sort((a, b) => b.score - a.score);
        const best = candidates[0] || null;
        return { bestSignal: best, scanSet: allSyms, hotCoins };
    }
    /**
     * Escáner 24/7 en segundo plano para Auto-Entradas Cuantitativas (corre incluso con el navegador cerrado).
     */
    async scanAndAutoEnterQuantScalp() {
        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
        const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
        let st = { isSimulated: true, virtualBalanceUsdt: 10, defaultMarginPerTrade: 2.5, defaultLeverage: 5 };
        if (fs.existsSync(futStateF)) {
            try {
                st = { ...st, ...JSON.parse(fs.readFileSync(futStateF, "utf-8")) };
            }
            catch { }
        }
        if (!st.autoEntryManualExit || st.isSimulated === false)
            return;
        let openPositions = [];
        if (fs.existsSync(futPosF)) {
            try {
                openPositions = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
            }
            catch { }
        }
        const maxSemiAutoPositions = 2;
        if (openPositions.length >= maxSemiAutoPositions)
            return;
        const openSet = new Set(openPositions.map((p) => p.symbol));
        const { bestSignal } = await this.findBestQuantScalpSignal(openSet, !!st.autoEntryInverse);
        if (!bestSignal)
            return;
        const nowMs = Date.now();
        const lastSymTs = this.lastAutoEntryBySymbol[bestSignal.symbol] || 0;
        // Cooldown según temporalidad (4H en Estrategia H, 24H en Estrategia I) para no repetir la misma vela
        const coolMs = bestSignal.trailInterval === "1d" ? 24 * 3_600_000 : 4 * 3_600_000;
        if (nowMs - lastSymTs < coolMs)
            return;
        const entryP = bestSignal.curPrice;
        if (entryP <= 0)
            return;
        const slPct = bestSignal.slPct || 2.5;
        const tpPct = bestSignal.tpPct || Number((slPct * 3.0).toFixed(2));
        // Sizing institucional por riesgo fijo (1.0% en 4H, 1.5% en 1D), tope 3x apalancamiento
        const curEquity = Math.max(1, st.virtualBalanceUsdt || st.startingBalanceUsdt || 10);
        const riskPct = typeof bestSignal.riskPct === "number" ? bestSignal.riskPct : 0.01;
        const maxLev = typeof bestSignal.maxLeverage === "number" ? bestSignal.maxLeverage : 3;
        const riskUsd = curEquity * riskPct;
        const rawNotional = slPct > 0 ? riskUsd / (slPct / 100) : curEquity * maxLev;
        const maxNotional = curEquity * maxLev;
        const notional = Number(Math.max(2.0, Math.min(rawNotional, maxNotional)).toFixed(2));
        const leverage = Math.max(1, Math.min(maxLev, 3));
        const marginUsdt = Number(Math.max(1.0, notional / leverage).toFixed(2));
        const openFee = notional * 0.0005;
        const stopLossPrice = bestSignal.side === "LONG" ? entryP * (1 - slPct / 100) : entryP * (1 + slPct / 100);
        const tpPrice = bestSignal.side === "LONG" ? entryP * (1 + tpPct / 100) : entryP * (1 - tpPct / 100);
        const newPos = {
            id: `sim_auto_${bestSignal.symbol}_${nowMs}`,
            symbol: bestSignal.symbol,
            side: bestSignal.side,
            pattern: bestSignal.pattern || "TREND_4H_ADX_PULLBACK",
            entryPrice: entryP,
            marginUsdt,
            leverage,
            notionalUsdt: notional,
            openFeeUsdt: Number(openFee.toFixed(4)),
            contracts: notional / entryP,
            stopLossPrice,
            stopLossPct: slPct,
            trailingTriggerPrice: bestSignal.noFixedTp ? 0 : tpPrice,
            trailingTriggerPct: tpPct,
            trailingCallbackPct: 0.22,
            trailingActive: !!bestSignal.noFixedTp,
            noFixedTp: !!bestSignal.noFixedTp,
            trailAtrMult: bestSignal.trailAtrMult || 0,
            trailInterval: bestSignal.trailInterval || "4h",
            peakPrice: entryP,
            trailingStopPrice: bestSignal.noFixedTp ? stopLossPrice : null,
            openTime: nowMs,
            status: "OPEN",
            manualExitOnly: true,
            fastScalp: false,
            rationale: bestSignal.reason,
        };
        let opened = false;
        await this.withSimLock(() => {
            let latestPos = [];
            if (fs.existsSync(futPosF)) {
                try {
                    latestPos = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                }
                catch { }
            }
            if (latestPos.length >= maxSemiAutoPositions || latestPos.some((p) => p.symbol === bestSignal.symbol)) {
                return;
            }
            let latestSt = { ...st };
            if (fs.existsSync(futStateF)) {
                try {
                    latestSt = { ...latestSt, ...JSON.parse(fs.readFileSync(futStateF, "utf-8")) };
                }
                catch { }
            }
            if ((latestSt.virtualBalanceUsdt ?? 0) < marginUsdt + openFee)
                return;
            latestPos.push(newPos);
            latestSt.isSimulated = true;
            latestSt.virtualBalanceUsdt = Number(((latestSt.virtualBalanceUsdt ?? 10) - marginUsdt - openFee).toFixed(4));
            fs.writeFileSync(futPosF, JSON.stringify(latestPos, null, 2), "utf-8");
            fs.writeFileSync(futStateF, JSON.stringify(latestSt, null, 2), "utf-8");
            opened = true;
            this.persistFuturesSimToCloud();
        });
        if (opened) {
            this.lastAutoEntryBySymbol[bestSignal.symbol] = nowMs;
            const sideEmoji = newPos.side === "LONG" ? "🟢" : "🔴";
            this.notifier
                .send(`🤖 ⚡ <b>AUTO-ENTRADA QUANT 24/7 (SIMULADOR)</b>\n\n` +
                `• Moneda: <b>${newPos.symbol}</b> ${sideEmoji} <b>${newPos.side} ${leverage}x</b>\n` +
                `• Entrada: <code>$${entryP.toFixed(4)}</code> | Margen: <b>$${marginUsdt.toFixed(2)} USDT</b>\n` +
                `• 🛡️ Stop-Loss ATR: <code>$${stopLossPrice.toFixed(4)}</code> (-${slPct}%)\n` +
                `• 🏆 Meta Trailing TP: <code>$${tpPrice.toFixed(4)}</code> (+${tpPct}%)\n` +
                `• 📊 ${bestSignal.reason}`)
                .catch(() => { });
        }
    }
    withSimLock(fn) {
        const prev = this.simLock;
        let release;
        this.simLock = new Promise((resolve) => {
            release = resolve;
        });
        return prev.then(async () => {
            try {
                return await fn();
            }
            finally {
                release();
            }
        });
    }
    persistFuturesSimToCloud() {
        try {
            const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
            const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
            const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
            const state = fs.existsSync(futStateF)
                ? JSON.parse(fs.readFileSync(futStateF, "utf-8"))
                : {
                    isSimulated: true,
                    virtualBalanceUsdt: 10,
                    startingBalanceUsdt: 10,
                };
            const positions = fs.existsSync(futPosF)
                ? JSON.parse(fs.readFileSync(futPosF, "utf-8"))
                : [];
            const trades = fs.existsSync(futTradesF)
                ? JSON.parse(fs.readFileSync(futTradesF, "utf-8"))
                : [];
            supabaseDb
                .saveFuturesSimSnapshot({ state, positions, trades })
                .catch(() => { });
        }
        catch { }
    }
    async hydrateFuturesSimFromCloud() {
        try {
            const snap = await supabaseDb.loadFuturesSimSnapshot();
            if (!snap || !snap.state)
                return;
            await this.withSimLock(() => {
                const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
                const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
                // Auto-cuadre exacto al arrancar: balance libre = inicio + PnL cerrado - margen/fees en abiertas
                const tradesArr = Array.isArray(snap.trades) ? snap.trades : [];
                const posArr = Array.isArray(snap.positions) ? snap.positions : [];
                const startBal = Number(snap.state.startingBalanceUsdt || 10);
                const realizedSum = tradesArr.reduce((a, t) => a + Number(t.netPnlUsdt || 0), 0);
                const lockedSum = posArr.reduce((a, p) => a + Number(p.marginUsdt || 0) + Number(p.openFeeUsdt ?? Number(p.notionalUsdt || 0) * 0.0005), 0);
                snap.state.virtualBalanceUsdt = Number((startBal + realizedSum - lockedSum).toFixed(4));
                fs.writeFileSync(futStateF, JSON.stringify(snap.state, null, 2), "utf-8");
                fs.writeFileSync(futPosF, JSON.stringify(posArr, null, 2), "utf-8");
                fs.writeFileSync(futTradesF, JSON.stringify(tradesArr, null, 2), "utf-8");
                console.log(`☁️ [SUPABASE SIM] Estado restaurado y cuadrado desde nube: Balance $${Number(snap.state.virtualBalanceUsdt ?? 10).toFixed(3)} | ${posArr.length} abiertas | ${tradesArr.length} cerradas.`);
            });
        }
        catch { }
    }
    startRefreshLoops() {
        this.hydrateFuturesSimFromCloud().catch(() => { });
        const every = (name, ms, fn) => {
            const run = () => this.guarded(name, fn);
            run();
            this.timers.push(setInterval(run, ms));
        };
        every("localMirror", 5000, () => this.refreshLocalMirror());
        every("cloudData", 10 * 60 * 1000, () => this.refreshCloudData());
        every("prices", 2000, () => this.refreshPrices());
        every("hunting", 3000, () => this.refreshHuntingTelemetry());
        every("simScalpExitManager", 3000, () => this.manageSimScalpExits());
        every("simQuantAutoEntry", 10000, () => this.scanAndAutoEnterQuantScalp());
        every("ranges", 30000, async () => {
            try {
                await marketRangesManager.getMarketRanges([
                    "BTCUSDT",
                    "ETHUSDT",
                    "SOLUSDT",
                    "BNBUSDT",
                    "DOGEUSDT",
                    "PEPEUSDT",
                ]);
            }
            catch { }
        });
        every("account", 15000, () => this.refreshAccount());
        every("radar", 60000, () => this.refreshRadar());
        every("fng", 300000, () => this.refreshFng());
        every("pnl", 30000, () => this.pnl && !this.authError ? Promise.resolve() : this.refreshPnl());
        every("pnlFull", 120000, () => this.refreshPnl());
    }
    /**
     * Gestor Autónomo 24/7 de Salidas para Scalping Simulado (Paper Trading):
     * Corre cada 5s en el servidor (incluso con el navegador cerrado).
     * - Periodo de gracia de 20s tras abrir: jamás cierra una operación recién abierta por ruido de entrada.
     * - Lock atómico (re-lee disco antes de guardar): jamás borra operaciones abiertas en paralelo.
     * - Stop-Loss SIEMPRE activo + Auto-Breakeven + Trailing TP siempre > SL + persistencia en Supabase Cloud.
     */
    async manageSimScalpExits() {
        const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
        const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
        if (!fs.existsSync(futPosF))
            return;
        let snapshotPositions = [];
        try {
            snapshotPositions = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
        }
        catch {
            return;
        }
        if (!Array.isArray(snapshotPositions) || snapshotPositions.length === 0)
            return;
        // 1. Obtener precios en vivo FUERA del lock para no bloquear aperturas/cierres
        const livePriceMap = {};
        const syms = Array.from(new Set(snapshotPositions.map((p) => p.symbol).filter(Boolean)));
        await Promise.all(syms.map(async (sym) => {
            let curP = 0;
            try {
                const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${sym}`, { signal: AbortSignal.timeout(3000) });
                const d = await r.json();
                const fp = parseFloat(d.price || "0");
                if (fp > 0)
                    curP = fp;
            }
            catch { }
            if (curP > 0)
                livePriceMap[sym] = curP;
        }));
        // Pre-cargar ATR actualizado (máx 1 vez cada 5 min por posición) para posiciones 4H/1D con Trailing Stop ATR sin techo
        const atrMap = {};
        const nowPreMs = Date.now();
        await Promise.all(snapshotPositions
            .filter((p) => p.status === "OPEN" && p.noFixedTp && p.trailAtrMult > 0)
            .map(async (p) => {
            const lastUpd = this.lastTrailAtrUpdateByPos[p.id] || 0;
            if (nowPreMs - lastUpd < 5 * 60_000)
                return;
            try {
                const iv = p.trailInterval === "1d" ? "1d" : "4h";
                const kl = await this.fetchFuturesKlinesParsed(p.symbol, iv, 30);
                if (kl.length >= 20) {
                    const closed = kl.slice(0, kl.length - 1);
                    const atrPctArr = calcAtrPctSeries(closed, 14);
                    const lastC = closed[closed.length - 1].c;
                    const atrAbs = lastC * (atrPctArr[atrPctArr.length - 1] / 100);
                    if (atrAbs > 0) {
                        atrMap[p.id] = atrAbs;
                        this.lastTrailAtrUpdateByPos[p.id] = nowPreMs;
                    }
                }
            }
            catch { }
        }));
        // 2. Re-leer disco DENTRO del lock y aplicar cambios SOLO por pos.id (sin sobrescribir nuevas entradas)
        const notificationsToSend = [];
        const tradesToCloud = [];
        await this.withSimLock(() => {
            if (!fs.existsSync(futPosF))
                return;
            let posArr = [];
            try {
                posArr = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
            }
            catch {
                return;
            }
            if (!Array.isArray(posArr) || posArr.length === 0)
                return;
            let st = {
                isSimulated: true,
                virtualBalanceUsdt: 10,
                startingBalanceUsdt: 10,
            };
            if (fs.existsSync(futStateF)) {
                try {
                    st = { ...st, ...JSON.parse(fs.readFileSync(futStateF, "utf-8")) };
                }
                catch { }
            }
            if (st.isSimulated === false)
                return;
            let dirtyPositions = false;
            const kept = [];
            const closedItems = [];
            const nowMs = Date.now();
            for (const pos of posArr) {
                if (pos.status !== "OPEN") {
                    kept.push(pos);
                    continue;
                }
                const isManualPos = typeof pos.id === "string" && pos.id.startsWith("sim_manual_");
                const curP = livePriceMap[pos.symbol] || 0;
                if (curP <= 0) {
                    kept.push(pos);
                    continue;
                }
                const pctMove = pos.side === "LONG"
                    ? (curP - pos.entryPrice) / pos.entryPrice
                    : (pos.entryPrice - curP) / pos.entryPrice;
                const grossPnl = pos.notionalUsdt * pctMove;
                const openFee = pos.openFeeUsdt !== undefined
                    ? pos.openFeeUsdt
                    : pos.notionalUsdt * 0.0005;
                const exitFee = pos.notionalUsdt * 0.0005;
                const netPnl = grossPnl - openFee - exitFee;
                const roePct = pos.marginUsdt > 0 ? (netPnl / pos.marginUsdt) * 100 : 0;
                // 1. Verificar Stop-Loss inmediato / Liquidación / Take-Profit 1:2 (solo en manual / sin Trailing infinito)
                const hitSl = pos.stopLossPrice > 0 &&
                    (pos.side === "LONG"
                        ? curP <= pos.stopLossPrice
                        : curP >= pos.stopLossPrice);
                const hitLiq = roePct <= -90;
                const hitTp = !pos.noFixedTp &&
                    pos.trailingTriggerPrice > 0 &&
                    (pos.side === "LONG"
                        ? curP >= pos.trailingTriggerPrice
                        : curP <= pos.trailingTriggerPrice);
                if (hitSl || hitLiq) {
                    const isProfitLock = netPnl >= 0;
                    if (hitSl && !isProfitLock) {
                        // Cooldown de 60 min tras SL en la misma moneda
                        this.lastSimSlCooldownBySymbol[pos.symbol] = nowMs + 60 * 60_000;
                    }
                    const closedTrade = {
                        id: pos.id,
                        symbol: pos.symbol,
                        side: pos.side,
                        entryPrice: pos.entryPrice,
                        exitPrice: curP,
                        marginUsdt: pos.marginUsdt,
                        leverage: pos.leverage,
                        notionalUsdt: pos.notionalUsdt,
                        openTime: pos.openTime,
                        closeTime: nowMs,
                        durationMin: Math.max(1, Math.round((nowMs - pos.openTime) / 60000)),
                        exitReason: isProfitLock ? "BREAKEVEN_PROFIT" : "STOP_LOSS",
                        grossPnlUsdt: Number(grossPnl.toFixed(4)),
                        feesUsdt: Number((openFee + exitFee).toFixed(4)),
                        netPnlUsdt: Number(netPnl.toFixed(4)),
                        roePct: Number(roePct.toFixed(2)),
                    };
                    closedItems.push({
                        trade: closedTrade,
                        creditBack: pos.marginUsdt + grossPnl - exitFee,
                        reasonLabel: isProfitLock
                            ? "🔒 BREAKEVEN ASEGURADO"
                            : "🛑 STOP-LOSS AUTOMÁTICO",
                    });
                    dirtyPositions = true;
                    continue;
                }
                // 2. Take Profit 1:2 alcanzado (Manual: +6.0% ROE = 2x SL | Auto Swing 1H: 3.0 x ATR = 2x SL)
                if (hitTp) {
                    const closedTrade = {
                        id: pos.id,
                        symbol: pos.symbol,
                        side: pos.side,
                        entryPrice: pos.entryPrice,
                        exitPrice: curP,
                        marginUsdt: pos.marginUsdt,
                        leverage: pos.leverage,
                        notionalUsdt: pos.notionalUsdt,
                        openTime: pos.openTime,
                        closeTime: nowMs,
                        durationMin: Math.max(1, Math.round((nowMs - pos.openTime) / 60000)),
                        exitReason: "TAKE_PROFIT_RR2",
                        grossPnlUsdt: Number(grossPnl.toFixed(4)),
                        feesUsdt: Number((openFee + exitFee).toFixed(4)),
                        netPnlUsdt: Number(netPnl.toFixed(4)),
                        roePct: Number(roePct.toFixed(2)),
                    };
                    closedItems.push({
                        trade: closedTrade,
                        creditBack: pos.marginUsdt + grossPnl - exitFee,
                        reasonLabel: "🎯 TAKE PROFIT 1:2 ALCANZADO (GANANCIA > PÉRDIDA)",
                    });
                    dirtyPositions = true;
                    continue;
                }
                // 3. Cierre automático INMEDIATO en operaciones MANUALES modo 5m al alcanzar >= +3.0% ROE
                //    (Desactivado si el usuario apagó el Escudo/Auto-TP o usa modo 15m/1H/4H)
                const allowAutoClose3 = !pos.disableProfitShield &&
                    (pos.autoClose3Pct !== undefined
                        ? !!pos.autoClose3Pct
                        : (pos.trailingTriggerPct || 1.3) < 1.6);
                if (isManualPos && allowAutoClose3 && roePct >= 3.0) {
                    const closedTrade = {
                        id: pos.id,
                        symbol: pos.symbol,
                        side: pos.side,
                        entryPrice: pos.entryPrice,
                        exitPrice: curP,
                        marginUsdt: pos.marginUsdt,
                        leverage: pos.leverage,
                        notionalUsdt: pos.notionalUsdt,
                        openTime: pos.openTime,
                        closeTime: nowMs,
                        durationMin: Math.max(1, Math.round((nowMs - pos.openTime) / 60000)),
                        exitReason: "TAKE_PROFIT_3PCT",
                        grossPnlUsdt: Number(grossPnl.toFixed(4)),
                        feesUsdt: Number((openFee + exitFee).toFixed(4)),
                        netPnlUsdt: Number(netPnl.toFixed(4)),
                        roePct: Number(roePct.toFixed(2)),
                    };
                    closedItems.push({
                        trade: closedTrade,
                        creditBack: pos.marginUsdt + grossPnl - exitFee,
                        reasonLabel: "🎯 GANANCIA COBRADA AUTOMÁTICAMENTE (+3% ROE — 5m)",
                    });
                    dirtyPositions = true;
                    continue;
                }
                // 3b. Escudo DINÁMICO en ganancia (MANUAL — calibrado según modo 5m / 15m / 1H / 4H):
                //     5m: activa +1.2% ROE (persigue 0.9%) | 15m: +2.5% (1.5%) | 1H: +4.0% (2.2%) | 4H: +5.0% (3.0%)
                const shieldTrigger = typeof pos.shieldTriggerRoe === "number" ? pos.shieldTriggerRoe : 1.2;
                const shieldTrail = typeof pos.shieldTrailRoe === "number" ? pos.shieldTrailRoe : 0.9;
                const shieldMin = typeof pos.shieldMinRoe === "number" ? pos.shieldMinRoe : 0.3;
                if (isManualPos && !pos.disableProfitShield && roePct >= shieldTrigger) {
                    const lev = pos.leverage || 5;
                    const lockedRoe = Math.max(shieldMin, roePct - shieldTrail);
                    const lockPriceMove = (lockedRoe / lev + 0.1) / 100; // +0.10% cubre comisiones ida+vuelta
                    const candidateSl = pos.side === "LONG"
                        ? pos.entryPrice * (1 + lockPriceMove)
                        : pos.entryPrice * (1 - lockPriceMove);
                    const improved = pos.side === "LONG"
                        ? candidateSl > pos.stopLossPrice
                        : candidateSl < pos.stopLossPrice;
                    if (improved) {
                        pos.breakevenLocked = true;
                        pos.stopLossPrice = candidateSl;
                        dirtyPositions = true;
                    }
                }
                // 4. Trailing Stop ATR dinámico (SIN techo fijo de TP) para Estrategia H (4H) e I (1D)
                if (pos.noFixedTp && pos.trailAtrMult > 0) {
                    const isNewPeak = pos.side === "LONG"
                        ? curP > (pos.peakPrice || pos.entryPrice)
                        : curP < (pos.peakPrice || pos.entryPrice);
                    if (isNewPeak) {
                        pos.peakPrice = curP;
                        dirtyPositions = true;
                    }
                    const atrAbs = atrMap[pos.id];
                    if (atrAbs && atrAbs > 0) {
                        const pk = pos.peakPrice || pos.entryPrice;
                        const candidateSl = pos.side === "LONG"
                            ? pk - pos.trailAtrMult * atrAbs
                            : pk + pos.trailAtrMult * atrAbs;
                        const improved = pos.side === "LONG"
                            ? candidateSl > pos.stopLossPrice
                            : candidateSl < pos.stopLossPrice;
                        if (improved) {
                            pos.stopLossPrice = candidateSl;
                            pos.trailingStopPrice = candidateSl;
                            dirtyPositions = true;
                        }
                    }
                }
                kept.push(pos);
            }
            if (dirtyPositions) {
                fs.writeFileSync(futPosF, JSON.stringify(kept, null, 2), "utf-8");
            }
            if (closedItems.length > 0) {
                for (const item of closedItems) {
                    st.virtualBalanceUsdt = Number(((st.virtualBalanceUsdt ?? 10) + item.creditBack).toFixed(4));
                }
                fs.writeFileSync(futStateF, JSON.stringify(st, null, 2), "utf-8");
                let trArr = [];
                if (fs.existsSync(futTradesF)) {
                    try {
                        trArr = JSON.parse(fs.readFileSync(futTradesF, "utf-8"));
                    }
                    catch { }
                }
                trArr.push(...closedItems.map((x) => x.trade));
                fs.writeFileSync(futTradesF, JSON.stringify(trArr, null, 2), "utf-8");
                for (const item of closedItems) {
                    const tr = item.trade;
                    tradesToCloud.push(tr);
                    // Cortacircuitos automático: 2 Stop-Loss seguidos en modo auto -> pausa Auto-Entradas y avisa
                    const isAutoTrade = typeof tr.id === "string" && tr.id.startsWith("sim_auto_");
                    if (isAutoTrade) {
                        if (tr.exitReason === "STOP_LOSS" && tr.netPnlUsdt < 0) {
                            this.consecutiveAutoSlCount += 1;
                        }
                        else if (tr.netPnlUsdt > 0) {
                            this.consecutiveAutoSlCount = 0;
                        }
                    }
                    const sign = tr.netPnlUsdt >= 0 ? "+" : "";
                    notificationsToSend.push(`${item.reasonLabel}\n\n` +
                        `• Moneda: <b>${tr.symbol}</b> (${tr.side} ${tr.leverage}x)\n` +
                        `• Entrada: <code>$${Number(tr.entryPrice).toFixed(4)}</code> → Salida: <code>$${Number(tr.exitPrice).toFixed(4)}</code>\n` +
                        `• 💵 Resultado neto: <b>${sign}${Number(tr.netPnlUsdt).toFixed(3)} USDT (${sign}${Number(tr.roePct).toFixed(1)}% ROE)</b>\n` +
                        `• 💼 Saldo libre simulado: <b>$${Number(st.virtualBalanceUsdt).toFixed(3)} USDT</b>`);
                }
                if (this.consecutiveAutoSlCount >= 2 && st.autoEntryManualExit) {
                    st.autoEntryManualExit = false;
                    fs.writeFileSync(futStateF, JSON.stringify(st, null, 2), "utf-8");
                    this.consecutiveAutoSlCount = 0;
                    notificationsToSend.push(`🛑 <b>FRENO DE EMERGENCIA ACTIVADO (2 SL SEGUIDOS)</b>\n\n` +
                        `• El modo <b>Auto-Entradas</b> se pausó automáticamente para proteger tu balance (<b>$${Number(st.virtualBalanceUsdt).toFixed(3)} USDT</b>).\n` +
                        `• Reactívalo manualmente cuando quieras volver a escanear.`);
                }
            }
            if (dirtyPositions || closedItems.length > 0) {
                this.persistFuturesSimToCloud();
            }
        });
        for (const tr of tradesToCloud) {
            supabaseDb.recordFuturesTrade(tr).catch(() => { });
        }
        for (const msg of notificationsToSend) {
            this.notifier.send(msg).catch(() => { });
        }
    }
    // ---------- MÓDULO ACADEMIA & SIMULADOR DE VELAS EN TIEMPO REAL ----------
    getPracticeStateFile() {
        return path.resolve(process.cwd(), ".practice-trades.json");
    }
    getPracticeState() {
        const f = this.getPracticeStateFile();
        if (fs.existsSync(f)) {
            try {
                const parsed = JSON.parse(fs.readFileSync(f, "utf-8"));
                if (parsed && typeof parsed.balance === "number")
                    return parsed;
            }
            catch { }
        }
        return {
            balance: 1000.0,
            initialBalance: 1000.0,
            realizedPnl: 0.0,
            fees: 0.0,
            positions: [],
            history: [],
            drawnLines: {
                BTCUSDT: { piso: null, techo: null },
                SOLUSDT: { piso: null, techo: null },
                ETHUSDT: { piso: null, techo: null },
            },
            stats: {
                totalTrades: 0,
                wins: 0,
                losses: 0,
                winRate: 0,
                averageScore: 0,
            },
        };
    }
    savePracticeState(state) {
        const f = this.getPracticeStateFile();
        try {
            fs.writeFileSync(f, JSON.stringify(state, null, 2), "utf-8");
        }
        catch (e) {
            console.error("Error guardando practice state:", e.message);
        }
    }
    start() {
        this.startRefreshLoops();
        this.server = http.createServer(async (req, res) => {
            const parsedUrl = new URL(req.url || "/", `http://${req.headers.host}`);
            if (parsedUrl.pathname === "/api/status") {
                try {
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store",
                    });
                    res.end(JSON.stringify(this.getStatusData()));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            // --- APIS DE MICRO-SCALPING SIMULADOR ($100 VIRTUAL) ---
            if (parsedUrl.pathname === "/api/micro-scalper/state" &&
                req.method === "GET") {
                try {
                    const f = path.resolve(process.cwd(), ".micro-scalper-sim.json");
                    let state = {
                        enabled: false,
                        initialBalance: 100.0,
                        balanceUsdt: 100.0,
                        inTradeUsdt: 0.0,
                        totalNetPnlUsdt: 0.0,
                        totalTrades: 0,
                        wins: 0,
                        losses: 0,
                        winRatePct: 0.0,
                        positions: [],
                        history: [],
                    };
                    if (fs.existsSync(f)) {
                        state = { ...state, ...JSON.parse(fs.readFileSync(f, "utf-8")) };
                    }
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store",
                    });
                    res.end(JSON.stringify(state));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/micro-scalper/toggle" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const f = path.resolve(process.cwd(), ".micro-scalper-sim.json");
                        let state = {
                            enabled: false,
                            initialBalance: 100.0,
                            balanceUsdt: 100.0,
                            inTradeUsdt: 0.0,
                            totalNetPnlUsdt: 0.0,
                            totalTrades: 0,
                            wins: 0,
                            losses: 0,
                            winRatePct: 0.0,
                            positions: [],
                            history: [],
                        };
                        if (fs.existsSync(f)) {
                            state = { ...state, ...JSON.parse(fs.readFileSync(f, "utf-8")) };
                        }
                        if (typeof data.enabled === "boolean") {
                            state.enabled = data.enabled;
                        }
                        else {
                            state.enabled = !state.enabled;
                        }
                        state.lastUpdate = Date.now();
                        fs.writeFileSync(f, JSON.stringify(state, null, 2), "utf-8");
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ ok: true, enabled: state.enabled, state }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/micro-scalper/reset" &&
                req.method === "POST") {
                try {
                    const f = path.resolve(process.cwd(), ".micro-scalper-sim.json");
                    const state = {
                        enabled: false,
                        initialBalance: 100.0,
                        balanceUsdt: 100.0,
                        inTradeUsdt: 0.0,
                        totalNetPnlUsdt: 0.0,
                        totalTrades: 0,
                        wins: 0,
                        losses: 0,
                        winRatePct: 0.0,
                        positions: [],
                        history: [],
                        lastUpdate: Date.now(),
                    };
                    fs.writeFileSync(f, JSON.stringify(state, null, 2), "utf-8");
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ ok: true, state }));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            // --- APIS DE ACADEMIA & SIMULADOR DE VELAS ---
            if (parsedUrl.pathname === "/api/practice/state" &&
                req.method === "GET") {
                try {
                    const state = this.getPracticeState();
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store",
                    });
                    res.end(JSON.stringify(state));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/practice/klines" &&
                req.method === "GET") {
                try {
                    const symbol = (parsedUrl.searchParams.get("symbol") || "SOLUSDT").toUpperCase();
                    const interval = parsedUrl.searchParams.get("interval") || "1m";
                    const limit = parsedUrl.searchParams.get("limit") || "150";
                    const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
                    const response = await fetch(url);
                    const data = await response.json();
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                        "Access-Control-Allow-Origin": "*",
                    });
                    res.end(JSON.stringify(data));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/practice/lines" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const state = this.getPracticeState();
                        if (!state.drawnLines)
                            state.drawnLines = {};
                        if (data.symbol) {
                            state.drawnLines[data.symbol] = {
                                piso: data.piso !== undefined
                                    ? data.piso
                                    : (state.drawnLines[data.symbol]?.piso ?? null),
                                techo: data.techo !== undefined
                                    ? data.techo
                                    : (state.drawnLines[data.symbol]?.techo ?? null),
                            };
                        }
                        this.savePracticeState(state);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ ok: true, state }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/practice/reset" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const initialBal = parseFloat(data.initialBalance) || 1000.0;
                        const state = {
                            balance: initialBal,
                            initialBalance: initialBal,
                            realizedPnl: 0.0,
                            fees: 0.0,
                            positions: [],
                            history: [],
                            drawnLines: {},
                            stats: {
                                totalTrades: 0,
                                wins: 0,
                                losses: 0,
                                winRate: 0,
                                averageScore: 0,
                            },
                        };
                        this.savePracticeState(state);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ ok: true, state }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/practice/trade" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const state = this.getPracticeState();
                        if (data.type === "OPEN") {
                            const trade = data.trade;
                            state.balance = Math.max(0, state.balance - trade.amount);
                            state.fees = (state.fees || 0) + (trade.entryFee || 0);
                            if (!state.positions)
                                state.positions = [];
                            state.positions.push(trade);
                        }
                        else if (data.type === "CLOSE") {
                            const closed = data.trade;
                            state.positions = (state.positions || []).filter((p) => p.id !== closed.id);
                            state.balance = (state.balance || 0) + closed.returnedAmount;
                            state.realizedPnl = (state.realizedPnl || 0) + closed.pnl;
                            state.fees = (state.fees || 0) + (closed.exitFee || 0);
                            if (!state.history)
                                state.history = [];
                            state.history.unshift(closed);
                            if (state.history.length > 50)
                                state.history.pop();
                            // Recalcular estadísticas
                            const total = state.history.length;
                            const wins = state.history.filter((h) => h.pnl > 0).length;
                            const losses = state.history.filter((h) => h.pnl < 0).length;
                            const winRate = total > 0 ? parseFloat(((wins / total) * 100).toFixed(1)) : 0;
                            const scores = state.history
                                .filter((h) => typeof h.evaluation?.score === "number")
                                .map((h) => h.evaluation.score);
                            const avgScore = scores.length > 0
                                ? parseFloat((scores.reduce((a, b) => a + b, 0) /
                                    scores.length).toFixed(1))
                                : 0;
                            state.stats = {
                                totalTrades: total,
                                wins,
                                losses,
                                winRate,
                                averageScore: avgScore,
                            };
                        }
                        else if (data.type === "EVALUATE_ONLY") {
                            if (!state.evaluations)
                                state.evaluations = [];
                            state.evaluations.unshift(data.evaluation);
                            if (state.evaluations.length > 30)
                                state.evaluations.pop();
                        }
                        this.savePracticeState(state);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ ok: true, state }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            // --- APIS DE RANGOS DE MERCADO (PISOS, TECHOS Y PATRONES) ---
            if (parsedUrl.pathname === "/api/ranges" && req.method === "GET") {
                try {
                    const controls = await this.loadControls();
                    const core = controls?.coreWatchlist || [
                        "BTCUSDT",
                        "ETHUSDT",
                        "SOLUSDT",
                        "BNBUSDT",
                    ];
                    const meme = controls?.memeWatchlist || ["DOGEUSDT", "PEPEUSDT"];
                    const symbols = Array.from(new Set([...core, ...meme, "BTCUSDT", "ETHUSDT"]));
                    const forceRefresh = parsedUrl.searchParams.get("refresh") === "true";
                    const ranges = await marketRangesManager.getMarketRanges(symbols, forceRefresh);
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store",
                    });
                    res.end(JSON.stringify({ ok: true, ranges, symbols }));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/ranges" && req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        if (!data.symbol) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({ error: "Falta symbol" }));
                            return;
                        }
                        const sym = data.symbol.toUpperCase();
                        const updated = await marketRangesManager.saveSettings(sym, {
                            manualPiso: data.manualPiso !== undefined
                                ? data.manualPiso === null || data.manualPiso === ""
                                    ? null
                                    : parseFloat(data.manualPiso)
                                : undefined,
                            manualTecho: data.manualTecho !== undefined
                                ? data.manualTecho === null || data.manualTecho === ""
                                    ? null
                                    : parseFloat(data.manualTecho)
                                : undefined,
                            useManual: data.useManual !== undefined
                                ? Boolean(data.useManual)
                                : undefined,
                            maxBuyPct: data.maxBuyPct !== undefined
                                ? parseFloat(data.maxBuyPct)
                                : undefined,
                            shieldActive: data.shieldActive !== undefined
                                ? Boolean(data.shieldActive)
                                : undefined,
                        });
                        // Sincronizar en controles de la app
                        const controls = await this.loadControls();
                        if (controls) {
                            controls.marketRanges = updated;
                            await this.saveControls(controls);
                        }
                        const refreshed = await marketRangesManager.getMarketRanges([sym], true);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({
                            ok: true,
                            range: refreshed[sym],
                            allSettings: updated,
                        }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/ranges/auto-detect" &&
                req.method === "POST") {
                try {
                    const controls = await this.loadControls();
                    const core = controls?.coreWatchlist || [
                        "BTCUSDT",
                        "ETHUSDT",
                        "SOLUSDT",
                        "BNBUSDT",
                    ];
                    const meme = controls?.memeWatchlist || ["DOGEUSDT", "PEPEUSDT"];
                    const symbols = Array.from(new Set([...core, ...meme, "BTCUSDT", "ETHUSDT"]));
                    const ranges = await marketRangesManager.getMarketRanges(symbols, true);
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ ok: true, ranges }));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if ((parsedUrl.pathname === "/api/ranges/study-weekend" ||
                parsedUrl.pathname === "/api/ranges/study") &&
                (req.method === "POST" || req.method === "GET")) {
                try {
                    const controls = await this.loadControls();
                    const core = controls?.coreWatchlist || [
                        "BTCUSDT",
                        "ETHUSDT",
                        "SOLUSDT",
                        "BNBUSDT",
                    ];
                    const meme = controls?.memeWatchlist || ["DOGEUSDT", "PEPEUSDT"];
                    const symbols = Array.from(new Set([...core, ...meme, "BTCUSDT", "ETHUSDT"]));
                    const ranges = await marketRangesManager.getMarketRanges(symbols, true);
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ ok: true, ranges, timestamp: Date.now() }));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/strategies" && req.method === "GET") {
                try {
                    const oppFile = path.resolve(process.cwd(), ".pending-opportunity.json");
                    const controls = await this.loadControls();
                    if (controls) {
                        controls.autoPilot =
                            controls.autoPilot !== false &&
                                controls.strategySettings?.autoPilot !== false;
                        if (!controls.strategySettings)
                            controls.strategySettings = {};
                        controls.strategySettings.autoPilot = controls.autoPilot;
                    }
                    const pending = fs.existsSync(oppFile)
                        ? JSON.parse(fs.readFileSync(oppFile, "utf-8"))
                        : null;
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                        "Cache-Control": "no-store",
                    });
                    res.end(JSON.stringify({
                        controls,
                        pendingOpportunity: pending,
                        weekendMode: this.isWeekendMode(),
                        serverTime: Date.now(),
                    }));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/strategies/allocation" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        let t = Math.max(0, parseInt(data.trailing || "0", 10));
                        let d = Math.max(0, parseInt(data.dca || "0", 10));
                        let g = Math.max(0, parseInt(data.grid || "0", 10));
                        let w = Math.max(0, parseInt(data.weekend || "0", 10));
                        let f = Math.max(0, parseInt(data.futures || "0", 10));
                        const sum = t + d + g + w + f;
                        if (sum === 0) {
                            t = 50;
                            d = 30;
                            g = 0;
                            w = 20;
                        }
                        else if (sum !== 100) {
                            t = Math.round((t / sum) * 100);
                            d = Math.round((d / sum) * 100);
                            g = Math.round((g / sum) * 100);
                            w = 100 - t - d - g;
                        }
                        const controls = await this.loadControls();
                        controls.baseAllocations = {
                            trailing_rebound: t,
                            smart_dca: d,
                            micro_grid: g,
                            cazador_weekend: w,
                            futures: f,
                        };
                        const isW = this.isWeekendMode();
                        if (!isW) {
                            controls.allocations = {
                                trailing_rebound: t + w,
                                smart_dca: d,
                                micro_grid: g,
                                cazador_weekend: 0,
                                futures: f,
                            };
                            controls.strategies.cazador_weekend = w > 0;
                        }
                        else {
                            controls.allocations = {
                                trailing_rebound: t,
                                smart_dca: d,
                                micro_grid: g,
                                cazador_weekend: w,
                                futures: f,
                            };
                            controls.strategies.cazador_weekend = w > 0;
                        }
                        // Sincronizar switches con los porcentajes asignados
                        controls.strategies.trailing_rebound = t > 0;
                        controls.strategies.smart_dca = d > 0;
                        controls.strategies.micro_grid = g > 0;
                        controls.strategies.futures = f > 0;
                        try {
                            const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                            if (fs.existsSync(futStateF)) {
                                const futSt = JSON.parse(fs.readFileSync(futStateF, "utf-8"));
                                futSt.enabled = f > 0;
                                fs.writeFileSync(futStateF, JSON.stringify(futSt, null, 2), "utf-8");
                            }
                        }
                        catch { }
                        await this.saveControls(controls);
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true, controls }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            // Actualizar ajustes independientes de un módulo de estrategia
            if (parsedUrl.pathname === "/api/strategies/module-settings" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const controls = await this.loadControls();
                        if (!controls.strategySettings)
                            controls.strategySettings = {};
                        const strat = data.strategy;
                        if (strat &&
                            [
                                "trailing_rebound",
                                "smart_dca",
                                "micro_grid",
                                "cazador_weekend",
                            ].includes(strat)) {
                            if (!controls.strategySettings[strat]) {
                                controls.strategySettings[strat] = {
                                    timeframe: "1h",
                                    stopLossEnabled: false,
                                    stopLossPct: 4.0,
                                };
                            }
                            if (data.timeframe)
                                controls.strategySettings[strat].timeframe = data.timeframe;
                            if (data.stopLossEnabled !== undefined)
                                controls.strategySettings[strat].stopLossEnabled =
                                    !!data.stopLossEnabled;
                            if (data.stopLossPct !== undefined)
                                controls.strategySettings[strat].stopLossPct = Math.max(1, Math.min(20, parseFloat(data.stopLossPct)));
                        }
                        await this.saveControls(controls);
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true, controls }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            // Aplicar sugerencia inteligente del bot a una estrategia específica
            if (parsedUrl.pathname === "/api/strategies/apply-suggestion" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const strat = data.strategy;
                        const controls = await this.loadControls();
                        if (strat && controls.suggestions && controls.suggestions[strat]) {
                            if (!controls.strategySettings)
                                controls.strategySettings = {};
                            if (!controls.strategySettings[strat]) {
                                controls.strategySettings[strat] = {
                                    timeframe: "1h",
                                    stopLossEnabled: false,
                                    stopLossPct: 4.0,
                                };
                            }
                            const sugg = controls.suggestions[strat];
                            controls.strategySettings[strat].timeframe = sugg.timeframe;
                            controls.strategySettings[strat].stopLossPct = sugg.stopLossPct;
                            // SEGURIDAD SPOT: NO forzar venta a pérdida; preservar el switch de stopLossEnabled que decidió el usuario
                            if (controls.strategySettings[strat].stopLossEnabled === undefined) {
                                controls.strategySettings[strat].stopLossEnabled = false;
                            }
                            // Si estaba rechazada, limpiar rechazo
                            if (controls.rejectedSuggestions &&
                                controls.rejectedSuggestions[strat]) {
                                delete controls.rejectedSuggestions[strat];
                            }
                            if (controls.suggestions[strat]) {
                                controls.suggestions[strat].status = "applied";
                                controls.suggestions[strat].isCurrent = true;
                            }
                            await this.saveControls(controls);
                            res.writeHead(200, {
                                "Content-Type": "application/json; charset=utf-8",
                            });
                            res.end(JSON.stringify({ success: true, controls, applied: sugg }));
                        }
                        else {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                error: "Sugerencia no encontrada para " + strat,
                            }));
                        }
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            // Descartar / Rechazar sugerencia de Centinela (silenciar por 4h)
            if (parsedUrl.pathname === "/api/strategies/reject-suggestion" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const strat = data.strategy;
                        const controls = await this.loadControls();
                        if (!controls.rejectedSuggestions)
                            controls.rejectedSuggestions = {};
                        if (strat) {
                            // Silenciar por 4 horas
                            controls.rejectedSuggestions[strat] =
                                Date.now() + 4 * 3600 * 1000;
                            if (controls.suggestions && controls.suggestions[strat]) {
                                controls.suggestions[strat].status = "rejected";
                            }
                            controls.updatedAt = Date.now();
                            await this.saveControls(controls);
                            res.writeHead(200, {
                                "Content-Type": "application/json; charset=utf-8",
                            });
                            res.end(JSON.stringify({ success: true, controls, rejected: strat }));
                        }
                        else {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({ error: "Parámetro strategy faltante" }));
                        }
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            // Deshacer rechazo de sugerencia de Centinela
            if (parsedUrl.pathname === "/api/strategies/undo-reject-suggestion" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const strat = data.strategy;
                        const controls = await this.loadControls();
                        if (controls.rejectedSuggestions && strat) {
                            delete controls.rejectedSuggestions[strat];
                            if (controls.suggestions && controls.suggestions[strat]) {
                                const s = controls.strategySettings?.[strat];
                                const isCurrent = s?.timeframe === controls.suggestions[strat].timeframe;
                                controls.suggestions[strat].status = isCurrent
                                    ? "applied"
                                    : "pending";
                            }
                            controls.updatedAt = Date.now();
                            await this.saveControls(controls);
                            res.writeHead(200, {
                                "Content-Type": "application/json; charset=utf-8",
                            });
                            res.end(JSON.stringify({ success: true, controls, unrejected: strat }));
                        }
                        else {
                            res.writeHead(200, {
                                "Content-Type": "application/json; charset=utf-8",
                            });
                            res.end(JSON.stringify({ success: true, controls }));
                        }
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/strategies/timeframe" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const rawSym = String(data.symbol || data.id || "")
                            .trim()
                            .toUpperCase()
                            .split("_")[0];
                        const sym = rawSym
                            ? rawSym.endsWith("USDT") || rawSym === "default"
                                ? rawSym
                                : rawSym + "USDT"
                            : null;
                        const tf = data.timeframe &&
                            ["15m", "1h", "4h", "1d"].includes(String(data.timeframe).toLowerCase())
                            ? String(data.timeframe).toLowerCase()
                            : null;
                        if (!sym || !tf) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                error: "Símbolo y timeframe válidos ('15m', '1h', '4h') requeridos.",
                            }));
                            return;
                        }
                        const controls = await this.loadControls();
                        if (!controls.symbolTimeframes)
                            controls.symbolTimeframes = {};
                        controls.symbolTimeframes[sym] = tf;
                        await this.saveControls(controls);
                        await this.updatePositionCustomParams({
                            id: data.id,
                            symbol: sym,
                            customTimeframe: tf,
                        });
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true, symbol: sym, timeframe: tf }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/strategies/callback" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const rawSym = String(data.symbol || data.id || "")
                            .trim()
                            .toUpperCase()
                            .split("_")[0];
                        const sym = rawSym
                            ? rawSym.endsWith("USDT") || rawSym === "default"
                                ? rawSym
                                : rawSym + "USDT"
                            : null;
                        const cbPct = data.callbackPct !== undefined &&
                            !isNaN(parseFloat(data.callbackPct))
                            ? Math.max(0.1, Math.min(3.0, parseFloat(data.callbackPct)))
                            : null;
                        if (!sym || cbPct === null) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                error: "Símbolo y callbackPct (0.10% a 3.00%) requeridos.",
                            }));
                            return;
                        }
                        const controls = await this.loadControls();
                        if (!controls.trailingCallbacks)
                            controls.trailingCallbacks = {};
                        controls.trailingCallbacks[sym] = cbPct;
                        await this.saveControls(controls);
                        await this.updatePositionCustomParams({
                            id: data.id,
                            symbol: sym,
                            customCallbackPct: cbPct,
                        });
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            symbol: sym,
                            callbackPct: cbPct,
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/strategies/coin-toggle" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const rawSym = String(data.symbol || "")
                            .trim()
                            .toUpperCase()
                            .split("_")[0];
                        const sym = rawSym
                            ? rawSym.endsWith("USDT")
                                ? rawSym
                                : rawSym + "USDT"
                            : "";
                        const enabled = data.enabled !== false;
                        if (!sym) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({ error: "Símbolo requerido." }));
                            return;
                        }
                        const controls = await this.loadControls();
                        if (!controls.strategySettings)
                            controls.strategySettings = {};
                        const currentDisabled = Array.isArray(controls.strategySettings.disabledBuySymbols)
                            ? [...controls.strategySettings.disabledBuySymbols]
                            : [];
                        const nextSet = new Set(currentDisabled);
                        if (enabled)
                            nextSet.delete(sym);
                        else
                            nextSet.add(sym);
                        const nextDisabled = Array.from(nextSet);
                        controls.strategySettings.disabledBuySymbols = nextDisabled;
                        this.cachedDisabledBuySymbols = nextDisabled;
                        await this.saveControls(controls);
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            symbol: sym,
                            enabled,
                            disabledBuySymbols: nextDisabled,
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/strategies/min-gain" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const rawSym = String(data.symbol || data.id || "")
                            .trim()
                            .toUpperCase()
                            .split("_")[0];
                        const sym = rawSym
                            ? rawSym.endsWith("USDT") || rawSym === "default"
                                ? rawSym
                                : rawSym + "USDT"
                            : null;
                        const isAutoMode = data.mode === "auto" || data.minGainPct === null;
                        const mgPct = !isAutoMode &&
                            data.minGainPct !== undefined &&
                            !isNaN(parseFloat(data.minGainPct))
                            ? Math.max(0.5, Math.min(25.0, parseFloat(data.minGainPct)))
                            : null;
                        if (!sym || (!isAutoMode && mgPct === null)) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                error: "Símbolo y minGainPct (0.50% a 25.00%) o mode='auto' requeridos.",
                            }));
                            return;
                        }
                        const controls = await this.loadControls();
                        if (!controls.strategySettings)
                            controls.strategySettings = {};
                        if (!controls.strategySettings.symbolMinGains)
                            controls.strategySettings.symbolMinGains = {};
                        if (isAutoMode) {
                            delete controls.strategySettings.symbolMinGains[sym];
                        }
                        else {
                            controls.strategySettings.symbolMinGains[sym] = mgPct;
                        }
                        await this.saveControls(controls);
                        await this.updatePositionCustomParams({
                            id: data.id,
                            symbol: sym,
                            customMinGainPct: isAutoMode ? null : mgPct,
                        });
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            symbol: sym,
                            mode: isAutoMode ? "auto" : "manual",
                            minGainPct: isAutoMode ? null : mgPct,
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/strategies/settings" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const controls = await this.loadControls();
                        if (data.stopLossEnabled !== undefined)
                            controls.stopLossEnabled = !!data.stopLossEnabled;
                        if (data.stopLossPct !== undefined)
                            controls.stopLossPct = Math.max(1, Math.min(20, parseFloat(data.stopLossPct)));
                        if (data.timeframe &&
                            ["15m", "1h", "4h", "1d"].includes(data.timeframe))
                            controls.timeframe = data.timeframe;
                        if (data.cashReservePct !== undefined)
                            controls.cashReservePct = Math.max(5, Math.min(50, parseInt(data.cashReservePct, 10)));
                        if (data.maxPerCoinPct !== undefined)
                            controls.maxPerCoinPct = Math.max(10, Math.min(60, parseInt(data.maxPerCoinPct, 10)));
                        if (data.autoPilot !== undefined)
                            controls.autoPilot = !!data.autoPilot;
                        await this.saveControls(controls);
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true, controls }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/futures/config" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                        const ctrlFile = path.resolve(process.cwd(), ".strategy-controls.json");
                        let futSt = {
                            isSimulated: true,
                            enabled: true,
                            virtualBalanceUsdt: 100,
                            startingBalanceUsdt: 100,
                            maxActivePositions: 2,
                            defaultMarginPerTrade: 15,
                            defaultLeverage: 3,
                            leverageMode: "dynamic",
                            stopLossPct: 1.2,
                            trailingTriggerPct: 1.2,
                            trailingCallbackPct: 0.35,
                            lastScanTime: 0,
                        };
                        if (fs.existsSync(futStateF)) {
                            try {
                                futSt = JSON.parse(fs.readFileSync(futStateF, "utf-8"));
                            }
                            catch { }
                        }
                        let controls = {};
                        if (fs.existsSync(ctrlFile)) {
                            try {
                                controls = JSON.parse(fs.readFileSync(ctrlFile, "utf-8"));
                            }
                            catch { }
                        }
                        if (!controls.strategies)
                            controls.strategies = {};
                        if (!controls.strategySettings)
                            controls.strategySettings = {};
                        if (!controls.strategySettings.futures) {
                            controls.strategySettings.futures = {
                                timeframe: "15m",
                                stopLossEnabled: true,
                                stopLossPct: 1.2,
                                leverage: 3,
                                isSimulated: true,
                            };
                        }
                        if (data.enabled !== undefined) {
                            futSt.enabled = !!data.enabled;
                            controls.strategies.futures = !!data.enabled;
                        }
                        if (data.isSimulated !== undefined) {
                            futSt.isSimulated = !!data.isSimulated;
                            controls.strategySettings.futures.isSimulated =
                                !!data.isSimulated;
                        }
                        if (data.marginPerTrade !== undefined) {
                            const m = parseFloat(data.marginPerTrade);
                            if (!isNaN(m) && m > 0) {
                                futSt.defaultMarginPerTrade = m;
                                if (!controls.strategySettings.futures)
                                    controls.strategySettings.futures = {};
                                controls.strategySettings.futures.marginPerTrade = m;
                            }
                        }
                        if (data.startingBalance !== undefined) {
                            const b = parseFloat(data.startingBalance);
                            if (!isNaN(b) && b > 0) {
                                futSt.startingBalanceUsdt = b;
                                if (data.reset)
                                    futSt.virtualBalanceUsdt = b;
                                if (!controls.strategySettings.futures)
                                    controls.strategySettings.futures = {};
                                controls.strategySettings.futures.startingBalance = b;
                            }
                        }
                        if (data.stopLossPct !== undefined) {
                            const sl = parseFloat(data.stopLossPct);
                            if (!isNaN(sl) && sl > 0) {
                                futSt.stopLossPct = sl;
                                if (!controls.strategySettings.futures)
                                    controls.strategySettings.futures = {};
                                controls.strategySettings.futures.stopLossPct = sl;
                            }
                        }
                        if (data.trailingTriggerPct !== undefined) {
                            const tp = parseFloat(data.trailingTriggerPct);
                            if (!isNaN(tp) && tp > 0) {
                                futSt.trailingTriggerPct = tp;
                                if (!controls.strategySettings.futures)
                                    controls.strategySettings.futures = {};
                                controls.strategySettings.futures.trailingTriggerPct = tp;
                            }
                        }
                        if (data.defaultLeverage !== undefined) {
                            const lev = parseInt(data.defaultLeverage, 10);
                            if (!isNaN(lev) && lev >= 1 && lev <= 50) {
                                futSt.defaultLeverage = lev;
                                if (!controls.strategySettings.futures)
                                    controls.strategySettings.futures = {};
                                controls.strategySettings.futures.leverage = lev;
                            }
                        }
                        if (data.reset) {
                            futSt.virtualBalanceUsdt = futSt.startingBalanceUsdt || 10;
                            // Limpiar posiciones simuladas abiertas al reiniciar
                            const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
                            try {
                                fs.writeFileSync(futPosF, "[]", "utf-8");
                            }
                            catch { }
                            // Limpiar trades anteriores al reiniciar registros para balance limpio
                            const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
                            try {
                                fs.writeFileSync(futTradesF, "[]", "utf-8");
                            }
                            catch { }
                        }
                        if (data.leverageMode) {
                            futSt.leverageMode = data.leverageMode;
                            if (!controls.strategySettings.futures)
                                controls.strategySettings.futures = {};
                            controls.strategySettings.futures.leverageMode =
                                data.leverageMode;
                        }
                        controls.updatedAt = Date.now();
                        fs.writeFileSync(futStateF, JSON.stringify(futSt, null, 2), "utf-8");
                        supabaseDb.saveStrategyControls(controls).catch(() => { });
                        fs.writeFileSync(ctrlFile, JSON.stringify(controls, null, 2), "utf-8");
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            state: futSt,
                            controls: controls.strategies,
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: false, error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/futures/scalp-chart" &&
                req.method === "GET") {
                (async () => {
                    try {
                        const sym = String(parsedUrl.searchParams.get("symbol") || "BTCUSDT")
                            .trim()
                            .toUpperCase();
                        const interval = ["1m", "5m", "15m", "1h", "4h"].includes(String(parsedUrl.searchParams.get("interval") || "5m"))
                            ? String(parsedUrl.searchParams.get("interval") || "5m")
                            : "5m";
                        let rawKlines = [];
                        try {
                            const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${interval}&limit=150`);
                            const d = await r.json();
                            if (Array.isArray(d))
                                rawKlines = d;
                        }
                        catch { }
                        if (rawKlines.length === 0) {
                            const r2 = await fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${interval}&limit=150`);
                            const d2 = await r2.json();
                            if (Array.isArray(d2))
                                rawKlines = d2;
                        }
                        const candles = rawKlines.map((k) => ({
                            t: Number(k[0]),
                            o: parseFloat(k[1]),
                            h: parseFloat(k[2]),
                            l: parseFloat(k[3]),
                            c: parseFloat(k[4]),
                            volQuote: parseFloat(k[7] || "0"),
                            buyQuote: parseFloat(k[10] || "0"),
                        }));
                        const closes = candles.map((c) => c.c);
                        const curPrice = closes.length > 0 ? closes[closes.length - 1] : 0;
                        // Calcular EMA20 y EMA50 series
                        const kEma = 2 / 21;
                        const kEma50 = 2 / 51;
                        const ema20Series = [];
                        const ema50Series = [];
                        for (let i = 0; i < closes.length; i++) {
                            if (i === 0) {
                                ema20Series.push(closes[0]);
                                ema50Series.push(closes[0]);
                            }
                            else {
                                ema20Series.push(closes[i] * kEma + ema20Series[i - 1] * (1 - kEma));
                                ema50Series.push(closes[i] * kEma50 + ema50Series[i - 1] * (1 - kEma50));
                            }
                        }
                        const ema20 = ema20Series.length > 0
                            ? ema20Series[ema20Series.length - 1]
                            : curPrice;
                        // Calcular RSI(14)
                        let rsi14 = 50;
                        if (closes.length >= 15) {
                            let gains = 0, losses = 0;
                            for (let i = closes.length - 14; i < closes.length; i++) {
                                const diff = closes[i] - closes[i - 1];
                                if (diff > 0)
                                    gains += diff;
                                else
                                    losses -= diff;
                            }
                            const rs = losses === 0 ? 100 : gains / losses;
                            rsi14 = 100 - 100 / (1 + rs);
                        }
                        // Calcular CVD últimas 3 velas
                        const last3 = candles.slice(-3);
                        const totQ = last3.reduce((a, b) => a + b.volQuote, 0);
                        const buyQ = last3.reduce((a, b) => a + b.buyQuote, 0);
                        const cvdPct = totQ > 0 ? (buyQ / totQ) * 100 : 50;
                        const emaDiffPct = ema20 > 0 ? ((curPrice - ema20) / ema20) * 100 : 0;
                        const lastCandle = candles[candles.length - 1];
                        const isGreen = lastCandle ? lastCandle.c >= lastCandle.o : false;
                        // Evaluar auto-cierre por SL/TP en posiciones simuladas abiertas
                        const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
                        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                        const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
                        if (fs.existsSync(futPosF) && curPrice > 0) {
                            try {
                                const posArr = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                                const remaining = [];
                                const newlyClosed = [];
                                for (const pos of posArr) {
                                    if (pos.symbol === sym && pos.status === "OPEN") {
                                        const pctMoveNow = pos.side === "LONG"
                                            ? (curPrice - pos.entryPrice) / pos.entryPrice
                                            : (pos.entryPrice - curPrice) / pos.entryPrice;
                                        const roeNow = pos.marginUsdt > 0
                                            ? ((pos.notionalUsdt * pctMoveNow) / pos.marginUsdt) *
                                                100
                                            : 0;
                                        // Los cierres automáticos (SL / Breakeven / Trailing TP) los gestiona de forma atómica
                                        // manageSimScalpExits() cada 5s (con periodo de gracia de 20s) para evitar race conditions.
                                    }
                                    remaining.push(pos);
                                }
                                if (newlyClosed.length > 0) {
                                    fs.writeFileSync(futPosF, JSON.stringify(remaining, null, 2), "utf-8");
                                    let st = {
                                        isSimulated: true,
                                        enabled: false,
                                        virtualBalanceUsdt: 10,
                                        startingBalanceUsdt: 10,
                                    };
                                    if (fs.existsSync(futStateF))
                                        st = JSON.parse(fs.readFileSync(futStateF, "utf-8"));
                                    for (const c of newlyClosed) {
                                        st.virtualBalanceUsdt = Number(((st.virtualBalanceUsdt ?? 10) +
                                            (c._creditBack ?? c.marginUsdt + c.netPnlUsdt)).toFixed(4));
                                        delete c._creditBack;
                                    }
                                    fs.writeFileSync(futStateF, JSON.stringify(st, null, 2), "utf-8");
                                    let tr = [];
                                    if (fs.existsSync(futTradesF))
                                        tr = JSON.parse(fs.readFileSync(futTradesF, "utf-8"));
                                    tr.push(...newlyClosed);
                                    fs.writeFileSync(futTradesF, JSON.stringify(tr, null, 2), "utf-8");
                                }
                            }
                            catch { }
                        }
                        // Mensajes educativos contextuales en tiempo real
                        const emaHint = emaDiffPct > 0.12
                            ? `🟢 Alcista (+${emaDiffPct.toFixed(2)}% sobre EMA20): la tendencia corta sube. Prioriza LONGs cuando el precio descanse cerca de la línea dorada (EMA20).`
                            : emaDiffPct < -0.12
                                ? `🔴 Bajista (${emaDiffPct.toFixed(2)}% bajo EMA20): la presión cae. Prioriza SHORTs cuando rebote hacia la línea dorada sin poder cruzarla.`
                                : `🟡 Lateral pegado a EMA20 (${emaDiffPct.toFixed(2)}%): zona de indecisión. Espera que cierre una vela clara arriba o abajo antes de entrar.`;
                        const rsiHint = rsi14 >= 68
                            ? `🔥 RSI ${rsi14.toFixed(1)} (Sobrecompra): el precio se estiró demasiado arriba. NO abras LONG aquí; vigila si cierra vela roja para posible SHORT.`
                            : rsi14 <= 32
                                ? `💎 RSI ${rsi14.toFixed(1)} (Sobreventa): caída agotada. NO abras SHORT aquí; espera vela verde de giro para buscar un LONG.`
                                : `⚖️ RSI ${rsi14.toFixed(1)} (Zona neutral): hay espacio sano para moverse en dirección de la tendencia sin estar sobreextendido.`;
                        const cvdHint = cvdPct >= 56
                            ? `💪 Compradores dominan (${cvdPct.toFixed(0)}%): entra dinero real comprando al mercado (respalda entradas LONG).`
                            : cvdPct <= 44
                                ? `📉 Vendedores dominan (${(100 - cvdPct).toFixed(0)}% ventas): presión vendedora activa (respalda SHORT o esperar para LONG).`
                                : `🤝 Flujo equilibrado (${cvdPct.toFixed(0)}% compras): aún no hay explosión clara de volumen.`;
                        let tutorVerdict = "⏳ Esperar confirmación: sin señal limpia todavía.";
                        let verdictTone = "neutral";
                        if (emaDiffPct > 0.05 &&
                            rsi14 >= 38 &&
                            rsi14 <= 60 &&
                            isGreen &&
                            cvdPct >= 54) {
                            tutorVerdict =
                                "🟢 SEÑAL DE LONG (Pullback alcista): Precio > EMA20 + RSI sano + vela verde con compras reales. Buen punto para practicar LONG con SL corto.";
                            verdictTone = "bull";
                        }
                        else if (emaDiffPct < -0.05 &&
                            rsi14 >= 40 &&
                            rsi14 <= 62 &&
                            !isGreen &&
                            cvdPct <= 46) {
                            tutorVerdict =
                                "🔴 SEÑAL DE SHORT (Rechazo bajista): Precio < EMA20 + RSI sano + vela roja con ventas reales. Buen punto para practicar SHORT con SL corto.";
                            verdictTone = "bear";
                        }
                        else if (rsi14 >= 70 && !isGreen) {
                            tutorVerdict =
                                "⚠️ POSIBLE SHORT CONTRA-TENDENCIA: Sobrecompra extrema + vela roja de rechazo. Solo con SL muy pegado arriba del pico.";
                            verdictTone = "bear";
                        }
                        else if (rsi14 <= 30 && isGreen) {
                            tutorVerdict =
                                "💎 POSIBLE LONG DE REBOTE: Sobreventa extrema + primera vela verde. Entra con SL debajo del mínimo de la vela.";
                            verdictTone = "bull";
                        }
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            symbol: sym,
                            interval,
                            curPrice,
                            ema20,
                            ema20Series,
                            ema50Series,
                            rsi14: Number(rsi14.toFixed(1)),
                            cvdPct: Number(cvdPct.toFixed(1)),
                            emaDiffPct: Number(emaDiffPct.toFixed(2)),
                            candles,
                            hints: { emaHint, rsiHint, cvdHint, tutorVerdict, verdictTone },
                        }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                })();
                return;
            }
            if (parsedUrl.pathname === "/api/futures/scalp-radar" &&
                req.method === "GET") {
                (async () => {
                    try {
                        const watchSyms = [
                            "BTCUSDT",
                            "SOLUSDT",
                            "ETHUSDT",
                            "XRPUSDT",
                            "BNBUSDT",
                            "DOGEUSDT",
                        ];
                        const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
                        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                        let openPositions = [];
                        if (fs.existsSync(futPosF)) {
                            try {
                                openPositions = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                            }
                            catch { }
                        }
                        let st = {
                            isSimulated: true,
                            virtualBalanceUsdt: 10,
                            startingBalanceUsdt: 10,
                            defaultMarginPerTrade: 2.5,
                            defaultLeverage: 5,
                            stopLossPct: 0.5,
                            trailingTriggerPct: 1.0,
                        };
                        if (fs.existsSync(futStateF)) {
                            try {
                                st = {
                                    ...st,
                                    ...JSON.parse(fs.readFileSync(futStateF, "utf-8")),
                                };
                            }
                            catch { }
                        }
                        if ((st.virtualBalanceUsdt || 0) < 1 &&
                            openPositions.length === 0) {
                            st.virtualBalanceUsdt = 10;
                            st.startingBalanceUsdt = 10;
                            st.defaultMarginPerTrade = 2.5;
                            st.isSimulated = true;
                            try {
                                fs.writeFileSync(futStateF, JSON.stringify(st, null, 2), "utf-8");
                            }
                            catch { }
                        }
                        const calcMetrics = (klines) => {
                            const closes = klines.map((k) => parseFloat(k[4]));
                            const opens = klines.map((k) => parseFloat(k[1]));
                            const highs = klines.map((k) => parseFloat(k[2]));
                            const lows = klines.map((k) => parseFloat(k[3]));
                            const cur = closes[closes.length - 1] || 0;
                            const kEma = 2 / 21;
                            let ema20 = closes[0] || cur;
                            for (let i = 1; i < closes.length; i++)
                                ema20 = closes[i] * kEma + ema20 * (1 - kEma);
                            let g = 0, l = 0;
                            if (closes.length >= 15) {
                                for (let i = closes.length - 14; i < closes.length; i++) {
                                    const d = closes[i] - closes[i - 1];
                                    if (d > 0)
                                        g += d;
                                    else
                                        l -= d;
                                }
                            }
                            const rsi = l === 0 ? (g > 0 ? 100 : 50) : 100 - 100 / (1 + g / l);
                            const last3 = klines.slice(-3);
                            const totQ = last3.reduce((a, b) => a + parseFloat(b[7] || "0"), 0);
                            const buyQ = last3.reduce((a, b) => a + parseFloat(b[10] || "0"), 0);
                            const cvd = totQ > 0 ? (buyQ / totQ) * 100 : 50;
                            const lastOpen = opens[opens.length - 1] || cur;
                            const lastHigh = highs[highs.length - 1] || cur;
                            const lastLow = lows[lows.length - 1] || cur;
                            const rng = lastHigh - lastLow;
                            const upperWickRatio = rng > 0 ? (lastHigh - Math.max(lastOpen, cur)) / rng : 0;
                            const lowerWickRatio = rng > 0 ? (Math.min(lastOpen, cur) - lastLow) / rng : 0;
                            return {
                                cur,
                                ema20,
                                emaDiffPct: ema20 > 0 ? ((cur - ema20) / ema20) * 100 : 0,
                                rsi,
                                cvd,
                                isGreen: cur >= lastOpen,
                                upperWickRatio,
                                lowerWickRatio,
                            };
                        };
                        const fetchKlines = async (sym, tf) => {
                            try {
                                const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=${tf}&limit=35`);
                                const d = await r.json();
                                if (Array.isArray(d) && d.length > 0)
                                    return d;
                            }
                            catch { }
                            const r2 = await fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=${tf}&limit=35`);
                            const d2 = await r2.json();
                            return Array.isArray(d2) ? d2 : [];
                        };
                        // 1. Evaluar TODAS las posiciones abiertas en vivo + Stop-Loss automático global + consejo de salida
                        let exitAdvice = null;
                        const liveOpenPositions = [];
                        const slClosedNow = [];
                        const keptOpenPositions = [];
                        for (let idx = 0; idx < openPositions.length; idx++) {
                            const pos = openPositions[idx];
                            const k5 = await fetchKlines(pos.symbol, "5m");
                            const m5 = k5.length > 0
                                ? calcMetrics(k5)
                                : {
                                    cur: this.prices[pos.symbol] || pos.entryPrice,
                                    rsi: 50,
                                    cvd: 50,
                                    isGreen: true,
                                    upperWickRatio: 0,
                                    lowerWickRatio: 0,
                                };
                            const curP = m5.cur > 0 ? m5.cur : pos.entryPrice;
                            const pctMove = pos.side === "LONG"
                                ? (curP - pos.entryPrice) / pos.entryPrice
                                : (pos.entryPrice - curP) / pos.entryPrice;
                            const priceMovePct = pctMove * 100;
                            const gross = pos.notionalUsdt * pctMove;
                            const openFee = pos.openFeeUsdt !== undefined
                                ? pos.openFeeUsdt
                                : pos.notionalUsdt * 0.0005;
                            const exitFee = pos.notionalUsdt * 0.0005;
                            const net = gross - openFee - exitFee;
                            const roe = pos.marginUsdt > 0 ? (net / pos.marginUsdt) * 100 : 0;
                            const openMin = Math.max(0, Math.round((Date.now() - pos.openTime) / 60000));
                            // Protección Stop-Loss automática en TODAS las posiciones abiertas (aunque mires otro gráfico)
                            // Los cierres automáticos (SL / Breakeven / Trailing TP) los maneja exclusivamente
                            // manageSimScalpExits() con lock atómico y gracia de 20s (evita race conditions).
                            keptOpenPositions.push(pos);
                            liveOpenPositions.push({
                                ...pos,
                                curPrice: curP,
                                priceMovePct: Number(priceMovePct.toFixed(2)),
                                floatingPnlUsdt: Number(net.toFixed(4)),
                                floatingRoePct: Number(roe.toFixed(2)),
                                openMin,
                            });
                            if (idx === 0) {
                                let shouldExitNow = false;
                                let tone = "hold";
                                let message = `Mantener ${pos.side}: movimiento ${priceMovePct >= 0 ? "+" : ""}${priceMovePct.toFixed(2)}% | ROE ${roe >= 0 ? "+" : ""}${roe.toFixed(2)}% | RSI 5m ${m5.rsi.toFixed(1)}.`;
                                if (priceMovePct >= 0.45 &&
                                    ((pos.side === "LONG" &&
                                        (m5.rsi >= 67 ||
                                            m5.upperWickRatio >= 0.38 ||
                                            m5.cvd <= 44)) ||
                                        (pos.side === "SHORT" &&
                                            (m5.rsi <= 33 ||
                                                m5.lowerWickRatio >= 0.38 ||
                                                m5.cvd >= 56)))) {
                                    shouldExitNow = true;
                                    tone = "take_profit";
                                    message = `💰 ¡MOMENTO DE COBRAR! Llevas +${priceMovePct.toFixed(2)}% (+$${net.toFixed(3)} USDT / +${roe.toFixed(1)}% ROE) y aparece agotamiento (RSI ${m5.rsi.toFixed(1)}). Recomendado SALIR YA.`;
                                }
                                else if (priceMovePct >= 0.75) {
                                    shouldExitNow = true;
                                    tone = "take_profit";
                                    message = `🎯 ¡BUENA GANANCIA (+$${net.toFixed(3)} USDT / +${roe.toFixed(1)}% ROE)! Ya estás cerca de la meta; puedes asegurar ganancia ahora mismo.`;
                                }
                                else if (openMin >= 25 && Math.abs(priceMovePct) < 0.25) {
                                    shouldExitNow = true;
                                    tone = "warning";
                                    message = `⏱️ Lleva ${openMin} min lateral sin despegar (${priceMovePct >= 0 ? "+" : ""}${priceMovePct.toFixed(2)}%). En scalping puedes salir ahora y buscar otro par.`;
                                }
                                else if (priceMovePct <= -0.35 &&
                                    ((pos.side === "LONG" && m5.cvd <= 40 && !m5.isGreen) ||
                                        (pos.side === "SHORT" && m5.cvd >= 60 && m5.isGreen))) {
                                    tone = "warning";
                                    message = `⚠️ Presión en contra (${priceMovePct.toFixed(2)}%, CVD ${m5.cvd.toFixed(0)}%). Puedes esperar tu Stop-Loss automático o salir voluntariamente ahora.`;
                                }
                                exitAdvice = {
                                    positionId: pos.id,
                                    symbol: pos.symbol,
                                    side: pos.side,
                                    curPrice: curP,
                                    priceMovePct: Number(priceMovePct.toFixed(2)),
                                    liveNetUsdt: Number(net.toFixed(3)),
                                    roePct: Number(roe.toFixed(2)),
                                    openMin,
                                    shouldExitNow,
                                    tone,
                                    message,
                                };
                            }
                        }
                        // Persistir cierres automáticos por Stop-Loss si alguno saltó en este ciclo
                        if (slClosedNow.length > 0) {
                            openPositions = keptOpenPositions;
                            fs.writeFileSync(futPosF, JSON.stringify(openPositions, null, 2), "utf-8");
                            for (const item of slClosedNow) {
                                st.virtualBalanceUsdt = Number(((st.virtualBalanceUsdt ?? 10) + item.creditBack).toFixed(4));
                            }
                            fs.writeFileSync(futStateF, JSON.stringify(st, null, 2), "utf-8");
                            const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
                            let trArr = [];
                            if (fs.existsSync(futTradesF)) {
                                try {
                                    trArr = JSON.parse(fs.readFileSync(futTradesF, "utf-8"));
                                }
                                catch { }
                            }
                            trArr.push(...slClosedNow.map((x) => x.trade));
                            fs.writeFileSync(futTradesF, JSON.stringify(trArr, null, 2), "utf-8");
                            for (const item of slClosedNow) {
                                const tr = item.trade;
                                this.notifier
                                    .send(`🛑 <b>STOP-LOSS AUTOMÁTICO (SCALPING SIM)</b>\n\n` +
                                    `• Moneda: <b>${tr.symbol}</b> (${tr.side} ${tr.leverage}x)\n` +
                                    `• Entrada: <code>$${Number(tr.entryPrice).toFixed(4)}</code> → Salida: <code>$${Number(tr.exitPrice).toFixed(4)}</code>\n` +
                                    `• 💸 Resultado neto: <b>${tr.netPnlUsdt >= 0 ? "+" : ""}${Number(tr.netPnlUsdt).toFixed(3)} USDT (${tr.roePct >= 0 ? "+" : ""}${Number(tr.roePct).toFixed(1)}% ROE)</b>\n` +
                                    `• 💼 Saldo libre simulado: <b>$${Number(st.virtualBalanceUsdt).toFixed(3)} USDT</b>`)
                                    .catch(() => { });
                            }
                        }
                        // 1.5 Detectar Top 6 monedas más volátiles y líquidas en Binance Futures (caché 20s)
                        let hotCoins = this.cachedHotFuturesCoins.list || [];
                        if (Date.now() - this.cachedHotFuturesCoins.ts > 20000 ||
                            hotCoins.length === 0) {
                            try {
                                const rAll = await fetch("https://fapi.binance.com/fapi/v1/ticker/24hr");
                                const allTickers = await rAll.json();
                                if (Array.isArray(allTickers)) {
                                    const excluded = new Set([
                                        "USDCUSDT",
                                        "FDUSDUSDT",
                                        "TUSDUSDT",
                                        "USDPUSDT",
                                        "BUSDUSDT",
                                        "BTCDOMUSDT",
                                        "DEFIUSDT",
                                    ]);
                                    hotCoins = allTickers
                                        .filter((t) => {
                                        const sym = String(t.symbol || "");
                                        if (!sym.endsWith("USDT") ||
                                            sym.includes("_") ||
                                            excluded.has(sym))
                                            return false;
                                        const vol = parseFloat(t.quoteVolume || "0");
                                        const hi = parseFloat(t.highPrice || "0");
                                        const lo = parseFloat(t.lowPrice || "0");
                                        return vol >= 80_000_000 && hi > lo && lo > 0;
                                    })
                                        .map((t) => {
                                        const price = parseFloat(t.lastPrice || "0");
                                        const hi = parseFloat(t.highPrice || "0");
                                        const lo = parseFloat(t.lowPrice || "0");
                                        const chg24h = parseFloat(t.priceChangePercent || "0");
                                        const range24hPct = ((hi - lo) / lo) * 100;
                                        const volumeM = parseFloat(t.quoteVolume || "0") / 1_000_000;
                                        const score = range24hPct * 0.7 + Math.abs(chg24h) * 0.6;
                                        return {
                                            symbol: t.symbol,
                                            price,
                                            chg24h: Number(chg24h.toFixed(1)),
                                            range24hPct: Number(range24hPct.toFixed(1)),
                                            volumeM: Math.round(volumeM),
                                            score,
                                        };
                                    })
                                        .sort((a, b) => b.score - a.score)
                                        .slice(0, 6);
                                    this.cachedHotFuturesCoins = {
                                        ts: Date.now(),
                                        list: hotCoins,
                                    };
                                }
                            }
                            catch { }
                        }
                        // 2. Escanear universo Quant (10 pares nobles + Top 4 volátiles sanas, sin bombas >35%)
                        const openSet = new Set(openPositions.map((p) => p.symbol));
                        const inverseMode = !!st.autoEntryInverse;
                        const quantRes = await this.findBestQuantScalpSignal(openSet, inverseMode);
                        hotCoins = quantRes.hotCoins;
                        const scanSet = quantRes.scanSet;
                        const bestSignal = quantRes.bestSignal
                            ? {
                                ...quantRes.bestSignal,
                                suggestedMargin: Math.min(st.virtualBalanceUsdt || 2.5, st.defaultMarginPerTrade || 2.5),
                                suggestedLeverage: st.defaultLeverage || 5,
                                suggestedSlPct: quantRes.bestSignal.slPct,
                                suggestedTpPct: quantRes.bestSignal.tpPct,
                            }
                            : null;
                        // 3. MODO SEMI-AUTOMÁTICO (100% SIMULADOR): Bot entra automáticamente, Usuario decide cuándo salir
                        let autoEntered = null;
                        const autoEntryEnabled = !!st.autoEntryManualExit && st.isSimulated !== false;
                        const maxSemiAutoPositions = 2;
                        if (autoEntryEnabled &&
                            bestSignal &&
                            openPositions.length < maxSemiAutoPositions &&
                            !openSet.has(bestSignal.symbol)) {
                            const nowMs = Date.now();
                            const lastSymTs = this.lastAutoEntryBySymbol[bestSignal.symbol] || 0;
                            const cooldownOk = nowMs - lastSymTs >= 90_000;
                            const maxMarginByRisk = Math.max(2.5, Number(((st.startingBalanceUsdt || 10) * 0.25).toFixed(2)));
                            const marginUsdt = Math.max(1, Math.min(maxMarginByRisk, parseFloat(String(st.autoEntryMarginUsdt || st.defaultMarginPerTrade || 2.5)) || 2.5));
                            const leverage = Math.max(1, Math.min(20, parseInt(String(st.autoEntryLeverage || st.defaultLeverage || 5), 10) || 5));
                            const slPct = bestSignal.slPct ||
                                Math.max(0.6, Math.min(1.5, parseFloat(String(st.autoEntrySlPct || 0.85)) || 0.85));
                            const tpPct = bestSignal.tpPct ||
                                Math.max(1.25, Number((slPct * 1.55).toFixed(2)));
                            const notional = marginUsdt * leverage;
                            const openFee = notional * 0.0005;
                            if (cooldownOk &&
                                (st.virtualBalanceUsdt ?? 0) >= marginUsdt + openFee &&
                                bestSignal.curPrice > 0) {
                                const entryP = bestSignal.curPrice;
                                const stopLossPrice = bestSignal.side === "LONG"
                                    ? entryP * (1 - slPct / 100)
                                    : entryP * (1 + slPct / 100);
                                const tpPrice = bestSignal.side === "LONG"
                                    ? entryP * (1 + tpPct / 100)
                                    : entryP * (1 - tpPct / 100);
                                const newPos = {
                                    id: `sim_auto_${bestSignal.symbol}_${nowMs}`,
                                    symbol: bestSignal.symbol,
                                    side: bestSignal.side,
                                    entryPrice: entryP,
                                    marginUsdt,
                                    leverage,
                                    notionalUsdt: notional,
                                    openFeeUsdt: Number(openFee.toFixed(4)),
                                    contracts: notional / entryP,
                                    stopLossPrice,
                                    stopLossPct: slPct,
                                    trailingTriggerPrice: tpPrice,
                                    trailingTriggerPct: tpPct,
                                    trailingCallbackPct: 0.25,
                                    trailingActive: false,
                                    peakPrice: entryP,
                                    trailingStopPrice: null,
                                    openTime: nowMs,
                                    status: "OPEN",
                                    manualExitOnly: true,
                                    rationale: inverseMode
                                        ? `🔄 Auto-Inverso (${leverage}x | Fade ${bestSignal.originalSide}→${bestSignal.side})`
                                        : `🤖 Quant ${bestSignal.pattern === "SQUEEZE_BREAKOUT" ? "Squeeze" : "Pullback 1m"} (${bestSignal.score || 75}/100 | SL ATR -${slPct}%)`,
                                };
                                let autoOpenedOk = false;
                                await this.withSimLock(() => {
                                    let latestPos = [];
                                    if (fs.existsSync(futPosF)) {
                                        try {
                                            latestPos = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                                        }
                                        catch { }
                                    }
                                    if (latestPos.length >= maxSemiAutoPositions ||
                                        latestPos.some((p) => p.symbol === bestSignal.symbol)) {
                                        return;
                                    }
                                    let latestSt = { ...st };
                                    if (fs.existsSync(futStateF)) {
                                        try {
                                            latestSt = {
                                                ...latestSt,
                                                ...JSON.parse(fs.readFileSync(futStateF, "utf-8")),
                                            };
                                        }
                                        catch { }
                                    }
                                    if ((latestSt.virtualBalanceUsdt ?? 0) < marginUsdt + openFee)
                                        return;
                                    latestPos.push(newPos);
                                    latestSt.isSimulated = true;
                                    latestSt.virtualBalanceUsdt = Number(((latestSt.virtualBalanceUsdt ?? 10) -
                                        marginUsdt -
                                        openFee).toFixed(4));
                                    fs.writeFileSync(futPosF, JSON.stringify(latestPos, null, 2), "utf-8");
                                    fs.writeFileSync(futStateF, JSON.stringify(latestSt, null, 2), "utf-8");
                                    st = latestSt;
                                    openPositions = latestPos;
                                    autoOpenedOk = true;
                                    this.persistFuturesSimToCloud();
                                });
                                if (autoOpenedOk) {
                                    this.lastAutoEntryBySymbol[bestSignal.symbol] = nowMs;
                                    liveOpenPositions.push({
                                        ...newPos,
                                        curPrice: entryP,
                                        priceMovePct: 0,
                                        floatingPnlUsdt: Number((-openFee * 2).toFixed(4)),
                                        floatingRoePct: Number((((-openFee * 2) / marginUsdt) * 100).toFixed(2)),
                                    });
                                    autoEntered = {
                                        id: newPos.id,
                                        symbol: newPos.symbol,
                                        side: newPos.side,
                                        entryPrice: entryP,
                                        leverage,
                                        marginUsdt,
                                        reason: bestSignal.reason,
                                    };
                                    const sideEmoji = newPos.side === "LONG" ? "🟢" : "🔴";
                                    this.notifier
                                        .send(`🤖 ⚡ <b>NUEVA AUTO-ENTRADA SCALPING (SIMULADOR)</b>\n\n` +
                                        `• Moneda: <b>${newPos.symbol}</b> ${sideEmoji} <b>${newPos.side} ${leverage}x</b>\n` +
                                        `• Entrada: <code>$${entryP.toFixed(4)}</code> | Margen: <b>$${marginUsdt.toFixed(2)} USDT</b>\n` +
                                        `• 🛡️ Stop-Loss automático: <code>$${stopLossPrice.toFixed(4)}</code> (-${slPct}%)\n` +
                                        `• 🎯 Referencia TP (salida manual): <code>$${tpPrice.toFixed(4)}</code> (+${tpPct}%)\n` +
                                        `• 📊 Motivo: ${bestSignal.reason}\n\n` +
                                        `👉 Abre el dashboard para vigilar y cobrar cuando quieras.`)
                                        .catch(() => { });
                                }
                            }
                        }
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            scannedCount: scanSet.length,
                            virtualBalanceUsdt: st.virtualBalanceUsdt ?? 10,
                            autoEntryManualExit: autoEntryEnabled,
                            autoEntryInverse: inverseMode,
                            autoEntered,
                            slClosed: slClosedNow.map((x) => x.trade),
                            openPositions: liveOpenPositions,
                            hotCoins,
                            signal: autoEntered ? null : bestSignal,
                            exitAdvice,
                        }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                })();
                return;
            }
            if (parsedUrl.pathname === "/api/spot/max-buy" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const val = Math.max(12, Math.min(500, Number(parseFloat(data.maxSpotBuyUsdt || "45").toFixed(2)) || 45));
                        const controls = await this.loadControls();
                        if (!controls.strategySettings)
                            controls.strategySettings = {};
                        controls.strategySettings.maxSpotBuyUsdt = val;
                        this.cachedMaxSpotBuyUsdt = val;
                        await this.saveControls(controls);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: true, maxSpotBuyUsdt: val }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: false, error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/spot/buy-check" &&
                req.method === "GET") {
                (async () => {
                    try {
                        const sym = String(parsedUrl.searchParams.get("symbol") || "BTCUSDT")
                            .trim()
                            .toUpperCase();
                        const r = await fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=15m&limit=25`);
                        const kl = await r.json();
                        if (!Array.isArray(kl) || kl.length < 15) {
                            throw new Error("Sin velas suficientes");
                        }
                        const closes = kl.map((c) => parseFloat(c[4]));
                        const opens = kl.map((c) => parseFloat(c[1]));
                        const curPrice = closes[closes.length - 1];
                        const kE = 2 / 21;
                        let ema20 = closes[0];
                        for (let i = 1; i < closes.length; i++) {
                            ema20 = closes[i] * kE + ema20 * (1 - kE);
                        }
                        let gains = 0, losses = 0;
                        for (let i = closes.length - 14; i < closes.length; i++) {
                            const d = closes[i] - closes[i - 1];
                            if (d > 0)
                                gains += d;
                            else
                                losses -= d;
                        }
                        const rsi15m = 100 - 100 / (1 + gains / (losses || 1e-9));
                        const last = kl[kl.length - 1];
                        const prev = kl[kl.length - 2];
                        const totV = parseFloat(last[7] || "0") + parseFloat(prev[7] || "0");
                        const buyV = parseFloat(last[10] || "0") + parseFloat(prev[10] || "0");
                        const cvd = totV > 0 ? (buyV / totV) * 100 : 50;
                        const last2Red = closes[closes.length - 1] < opens[opens.length - 1] && closes[closes.length - 2] < opens[opens.length - 2];
                        const last2Green = closes[closes.length - 1] > opens[opens.length - 1] && closes[closes.length - 2] > opens[opens.length - 2];
                        let direction = "NEUTRAL";
                        let headline = "🟠 LATERAL / INDECISO";
                        let detail = `Precio cerca de EMA20 15m · RSI ${rsi15m.toFixed(1)} · Compras CVD ${cvd.toFixed(0)}%. Espera confirmación clara antes de comprar.`;
                        if ((curPrice < ema20 && cvd < 49) || (last2Red && cvd < 48)) {
                            direction = "FALLING";
                            headline = "🔴 ADVERTENCIA: LA MONEDA SIGUE CAYENDO";
                            detail = `Debajo de EMA20 15m ($${ema20.toFixed(ema20 < 1 ? 4 : 2)}) · Ventas dominando (CVD ${cvd.toFixed(0)}%) · RSI ${rsi15m.toFixed(1)}. Riesgo alto de seguir bajando si compras ahora.`;
                        }
                        else if ((curPrice > ema20 && cvd >= 53) || (last2Green && cvd >= 55)) {
                            direction = "RISING";
                            headline = "🟢 SEÑAL POSITIVA: LA MONEDA ESTÁ SUBIENDO / REBOTANDO";
                            detail = `Impulso comprador activo (CVD ${cvd.toFixed(0)}%) · RSI ${rsi15m.toFixed(1)} · ${last2Green ? "2 velas 15m verdes" : "encima de EMA20 15m"}. Mejor momento para recomprar.`;
                        }
                        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                        res.end(JSON.stringify({
                            symbol: sym,
                            direction,
                            headline,
                            detail,
                            curPrice,
                            ema20,
                            rsi15m: Number(rsi15m.toFixed(1)),
                            cvd: Number(cvd.toFixed(0)),
                        }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                })();
                return;
            }
            if (parsedUrl.pathname === "/api/spot/shadow-capture" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const sym = String(data.symbol || "").trim().toUpperCase();
                        if (!sym || !sym.endsWith("USDT")) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({ success: false, error: "Símbolo inválido" }));
                            return;
                        }
                        let curPrice = this.prices[sym] || 0;
                        if (curPrice <= 0) {
                            const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${sym}`);
                            const d = await r.json();
                            curPrice = parseFloat(d.price || "0");
                        }
                        if (curPrice <= 0)
                            throw new Error("Sin precio disponible");
                        const amountUsdt = Math.max(12, parseFloat(data.amountUsdt || "32") || 32);
                        const requiredDropPct = Math.max(1.5, Math.min(6, parseFloat(data.requiredDropPct || "3") || 3));
                        const controls = await this.loadControls();
                        if (!controls.strategySettings)
                            controls.strategySettings = {};
                        if (!controls.strategySettings.shadowCaptures || typeof controls.strategySettings.shadowCaptures !== "object") {
                            controls.strategySettings.shadowCaptures = {};
                        }
                        const now = Date.now();
                        const cap = {
                            symbol: sym,
                            capturePrice: curPrice,
                            lowestPrice: curPrice,
                            curPrice,
                            amountUsdt,
                            source: String(data.source || "🛡️ Asegurada Manualmente (Seguro Doble)"),
                            strategy: "trailing_rebound",
                            capturedAt: now,
                            expiresAt: now + 4 * 3600 * 1000,
                            requiredDropPct,
                            requiredBouncePct: 0.40,
                            range24hPct: 6.0,
                            dropReached: false,
                        };
                        controls.strategySettings.shadowCaptures[sym] = cap;
                        this.cachedShadowCaptures = controls.strategySettings.shadowCaptures;
                        await this.saveControls(controls);
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: true, capture: cap }));
                    }
                    catch (e) {
                        res.writeHead(500, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: false, error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/futures/sim-manual-open" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const sym = String(data.symbol || "BTCUSDT")
                            .trim()
                            .toUpperCase();
                        const side = data.side === "SHORT" ? "SHORT" : "LONG";
                        const marginUsdt = Math.max(1, Math.min(500, parseFloat(data.marginUsdt || "2.5") || 2.5));
                        const leverage = Math.max(1, Math.min(20, parseInt(data.leverage || "5", 10) || 5));
                        // Parámetros Manuales con relación Riesgo/Beneficio >= 1:2 garantizada (ganancia neta SIEMPRE >= 2x pérdida neta):
                        // Ej. a 5x: SL 0.50% precio (-3.0% ROE neto) vs TP 1.30% precio (+6.0% ROE neto)
                        const slPct = Math.max(0.2, Math.min(10, parseFloat(data.slPct || "0.5") || 0.5));
                        const minTpForRr2 = Number((slPct * 2 + 0.3).toFixed(2));
                        const rawTpPct = Math.max(0.3, Math.min(25, parseFloat(data.tpPct || String(minTpForRr2)) || minTpForRr2));
                        const tpPct = Math.max(minTpForRr2, rawTpPct);
                        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                        const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
                        let st = {
                            isSimulated: true,
                            enabled: false,
                            virtualBalanceUsdt: 10,
                            startingBalanceUsdt: 10,
                            maxActivePositions: 3,
                            defaultMarginPerTrade: marginUsdt,
                            defaultLeverage: leverage,
                            stopLossPct: slPct,
                            trailingTriggerPct: tpPct,
                            trailingCallbackPct: 0.25,
                            lastScanTime: Date.now(),
                        };
                        if (fs.existsSync(futStateF)) {
                            try {
                                st = {
                                    ...st,
                                    ...JSON.parse(fs.readFileSync(futStateF, "utf-8")),
                                };
                            }
                            catch { }
                        }
                        let posArr = [];
                        if (fs.existsSync(futPosF)) {
                            try {
                                posArr = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                            }
                            catch { }
                        }
                        if ((st.virtualBalanceUsdt || 0) < marginUsdt &&
                            posArr.length === 0) {
                            st.virtualBalanceUsdt = 10;
                            st.startingBalanceUsdt = 10;
                            st.defaultMarginPerTrade = 2.5;
                            st.isSimulated = true;
                        }
                        if ((st.virtualBalanceUsdt || 0) < marginUsdt) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                success: false,
                                error: `Saldo virtual insuficiente ($${(st.virtualBalanceUsdt || 0).toFixed(2)} USDT). Usa el botón Reiniciar a $10 USDT.`,
                            }));
                            return;
                        }
                        let curPrice = this.prices[sym] || 0;
                        if (curPrice <= 0) {
                            const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${sym}`);
                            const d = await r.json();
                            curPrice = parseFloat(d.price || "0");
                        }
                        if (curPrice <= 0)
                            throw new Error("No se pudo obtener precio en vivo.");
                        const notional = marginUsdt * leverage;
                        const openFee = notional * 0.0005;
                        const stopLossPrice = side === "LONG"
                            ? curPrice * (1 - slPct / 100)
                            : curPrice * (1 + slPct / 100);
                        const tpPrice = side === "LONG"
                            ? curPrice * (1 + tpPct / 100)
                            : curPrice * (1 - tpPct / 100);
                        const rawMode = String(data.tradeMode || "").toLowerCase();
                        const tradeMode = rawMode === "5m" || rawMode === "15m" || rawMode === "1h" || rawMode === "4h"
                            ? rawMode
                            : tpPct >= 4.5
                                ? "4h"
                                : tpPct >= 2.8
                                    ? "1h"
                                    : tpPct >= 1.6
                                        ? "15m"
                                        : "5m";
                        const modeRules = {
                            "5m": { label: "Scalping 5m", autoClose3Pct: true, trigger: 1.2, trail: 0.9, min: 0.3 },
                            "15m": { label: "Intradía 15m", autoClose3Pct: false, trigger: 2.5, trail: 1.5, min: 0.4 },
                            "1h": { label: "Swing 1H", autoClose3Pct: false, trigger: 4.0, trail: 2.2, min: 0.5 },
                            "4h": { label: "Tendencia 4H", autoClose3Pct: false, trigger: 5.0, trail: 3.0, min: 0.8 },
                        };
                        const mCfg = modeRules[tradeMode];
                        const disableProfitShield = Boolean(data.disableProfitShield);
                        const pos = {
                            id: `sim_manual_${sym}_${Date.now()}`,
                            symbol: sym,
                            side,
                            entryPrice: curPrice,
                            marginUsdt,
                            leverage,
                            notionalUsdt: notional,
                            openFeeUsdt: Number(openFee.toFixed(4)),
                            contracts: notional / curPrice,
                            stopLossPrice,
                            stopLossPct: slPct,
                            trailingTriggerPrice: tpPrice,
                            trailingTriggerPct: tpPct,
                            trailingCallbackPct: 0.25,
                            trailingActive: false,
                            peakPrice: curPrice,
                            trailingStopPrice: null,
                            openTime: Date.now(),
                            status: "OPEN",
                            tradeMode,
                            disableProfitShield,
                            autoClose3Pct: disableProfitShield ? false : mCfg.autoClose3Pct,
                            shieldTriggerRoe: disableProfitShield ? 0 : mCfg.trigger,
                            shieldTrailRoe: mCfg.trail,
                            shieldMinRoe: mCfg.min,
                            rationale: `${mCfg.label} Manual (${leverage}x | SL -${slPct}% | TP +${tpPct}%${disableProfitShield ? " | Sin Escudo" : ""})`,
                        };
                        let openErr = null;
                        await this.withSimLock(() => {
                            let latestPos = [];
                            if (fs.existsSync(futPosF)) {
                                try {
                                    latestPos = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                                }
                                catch { }
                            }
                            let latestSt = { ...st };
                            if (fs.existsSync(futStateF)) {
                                try {
                                    latestSt = { ...latestSt, ...JSON.parse(fs.readFileSync(futStateF, "utf-8")) };
                                }
                                catch { }
                            }
                            if ((latestSt.virtualBalanceUsdt || 0) < marginUsdt && latestPos.length === 0) {
                                latestSt.virtualBalanceUsdt = 10;
                                latestSt.startingBalanceUsdt = 10;
                                latestSt.defaultMarginPerTrade = 2.5;
                                latestSt.isSimulated = true;
                            }
                            if ((latestSt.virtualBalanceUsdt || 0) < marginUsdt) {
                                openErr = `Saldo virtual insuficiente ($${(latestSt.virtualBalanceUsdt || 0).toFixed(2)} USDT). Usa el botón Reiniciar a $10 USDT.`;
                                return;
                            }
                            latestPos.push(pos);
                            latestSt.isSimulated = true;
                            latestSt.virtualBalanceUsdt = Number((latestSt.virtualBalanceUsdt - marginUsdt - openFee).toFixed(4));
                            fs.writeFileSync(futPosF, JSON.stringify(latestPos, null, 2), "utf-8");
                            fs.writeFileSync(futStateF, JSON.stringify(latestSt, null, 2), "utf-8");
                            st = latestSt;
                            this.persistFuturesSimToCloud();
                        });
                        if (openErr) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({ success: false, error: openErr }));
                            return;
                        }
                        const sideEmoji = side === "LONG" ? "🟢" : "🔴";
                        this.notifier
                            .send(`⚡ <b>SCALPING MANUAL ABIERTO (SIMULADOR)</b>\n\n` +
                            `• Moneda: <b>${sym}</b> ${sideEmoji} <b>${side} ${leverage}x</b>\n` +
                            `• Entrada: <code>$${curPrice.toFixed(4)}</code> | Margen: <b>$${marginUsdt.toFixed(2)} USDT</b>\n` +
                            `• 🛡️ Stop-Loss: <code>$${stopLossPrice.toFixed(4)}</code> (-${slPct}%)\n` +
                            `• 🎯 Take Profit: <code>$${tpPrice.toFixed(4)}</code> (+${tpPct}%)`)
                            .catch(() => { });
                        // Grabadora silenciosa de tu patrón manual (foto exacta de velas y mechas 15m + 5m + 1m)
                        void (async () => {
                            try {
                                const [k15, k5, k1] = await Promise.all([
                                    this.fetchFuturesKlinesParsed(sym, "15m", 30),
                                    this.fetchFuturesKlinesParsed(sym, "5m", 30),
                                    this.fetchFuturesKlinesParsed(sym, "1m", 30),
                                ]);
                                const snap = {
                                    id: pos.id,
                                    ts: pos.openTime,
                                    symbol: sym,
                                    side,
                                    entryPrice: curPrice,
                                    tf15: analyzeTimeframeCandles(k15),
                                    tf5: analyzeTimeframeCandles(k5),
                                    tf1: analyzeTimeframeCandles(k1),
                                };
                                const patFile = path.resolve(process.cwd(), ".manual-pattern-log.json");
                                let arr = [];
                                if (fs.existsSync(patFile)) {
                                    try {
                                        arr = JSON.parse(fs.readFileSync(patFile, "utf-8"));
                                    }
                                    catch { }
                                }
                                if (!Array.isArray(arr))
                                    arr = [];
                                arr.unshift(snap);
                                if (arr.length > 100)
                                    arr = arr.slice(0, 100);
                                fs.writeFileSync(patFile, JSON.stringify(arr, null, 2), "utf-8");
                            }
                            catch { }
                        })();
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            position: pos,
                            virtualBalanceUsdt: st.virtualBalanceUsdt,
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: false, error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/futures/manual-patterns" &&
                req.method === "GET") {
                try {
                    const patFile = path.resolve(process.cwd(), ".manual-pattern-log.json");
                    let patterns = [];
                    if (fs.existsSync(patFile)) {
                        try {
                            patterns = JSON.parse(fs.readFileSync(patFile, "utf-8"));
                        }
                        catch { }
                    }
                    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                    res.end(JSON.stringify({ ok: true, count: patterns.length, patterns }));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ ok: false, error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/futures/sim-manual-close" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const posId = String(data.id || "").trim();
                        const posSym = String(data.symbol || "")
                            .trim()
                            .toUpperCase();
                        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                        const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
                        const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
                        let posArr = [];
                        if (fs.existsSync(futPosF)) {
                            try {
                                posArr = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                            }
                            catch { }
                        }
                        const idx = posArr.findIndex((p) => (posId && (p.id === posId || p.symbol === posId)) ||
                            (posSym && p.symbol === posSym));
                        if (idx === -1) {
                            res.writeHead(404, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                success: false,
                                error: "Posición no encontrada.",
                            }));
                            return;
                        }
                        const pos = posArr[idx];
                        const clientLivePrice = parseFloat(String(data.livePrice || "0")) || 0;
                        let curPrice = this.prices[pos.symbol] || clientLivePrice || 0;
                        try {
                            const r = await fetch(`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${pos.symbol}`, {
                                signal: AbortSignal.timeout(3500),
                            });
                            const d = await r.json();
                            if (parseFloat(d.price || "0") > 0)
                                curPrice = parseFloat(d.price);
                        }
                        catch { }
                        if (curPrice <= 0)
                            curPrice = clientLivePrice || pos.entryPrice;
                        const pctMove = pos.side === "LONG"
                            ? (curPrice - pos.entryPrice) / pos.entryPrice
                            : (pos.entryPrice - curPrice) / pos.entryPrice;
                        const grossPnl = pos.notionalUsdt * pctMove;
                        const openFee = pos.openFeeUsdt !== undefined
                            ? pos.openFeeUsdt
                            : pos.notionalUsdt * 0.0005;
                        const exitFee = pos.notionalUsdt * 0.0005;
                        const netPnl = grossPnl - openFee - exitFee;
                        const roePct = pos.marginUsdt > 0 ? (netPnl / pos.marginUsdt) * 100 : 0;
                        const closedTrade = {
                            id: pos.id,
                            symbol: pos.symbol,
                            side: pos.side,
                            entryPrice: pos.entryPrice,
                            exitPrice: curPrice,
                            marginUsdt: pos.marginUsdt,
                            leverage: pos.leverage,
                            notionalUsdt: pos.notionalUsdt,
                            openTime: pos.openTime,
                            closeTime: Date.now(),
                            durationMin: Math.max(1, Math.round((Date.now() - pos.openTime) / 60000)),
                            exitReason: netPnl >= 0 ? "TRAILING_TP" : "STOP_LOSS",
                            grossPnlUsdt: Number(grossPnl.toFixed(4)),
                            feesUsdt: Number((openFee + exitFee).toFixed(4)),
                            netPnlUsdt: Number(netPnl.toFixed(4)),
                            roePct: Number(roePct.toFixed(2)),
                        };
                        let closeResult = null;
                        await this.withSimLock(() => {
                            let latestPos = [];
                            if (fs.existsSync(futPosF)) {
                                try {
                                    latestPos = JSON.parse(fs.readFileSync(futPosF, "utf-8"));
                                }
                                catch { }
                            }
                            const freshIdx = latestPos.findIndex((p) => (posId && (p.id === posId || p.symbol === posId)) ||
                                (posSym && p.symbol === posSym));
                            if (freshIdx === -1)
                                return; // Ya fue cerrada por el gestor automático (evita doble abono de margen)
                            const freshPos = latestPos[freshIdx];
                            latestPos.splice(freshIdx, 1);
                            fs.writeFileSync(futPosF, JSON.stringify(latestPos, null, 2), "utf-8");
                            let latestSt = {
                                isSimulated: true,
                                enabled: false,
                                virtualBalanceUsdt: 10,
                                startingBalanceUsdt: 10,
                            };
                            if (fs.existsSync(futStateF)) {
                                try {
                                    latestSt = { ...latestSt, ...JSON.parse(fs.readFileSync(futStateF, "utf-8")) };
                                }
                                catch { }
                            }
                            latestSt.virtualBalanceUsdt = Number(((latestSt.virtualBalanceUsdt ?? 0) + freshPos.marginUsdt + grossPnl - exitFee).toFixed(4));
                            fs.writeFileSync(futStateF, JSON.stringify(latestSt, null, 2), "utf-8");
                            let tr = [];
                            if (fs.existsSync(futTradesF)) {
                                try {
                                    tr = JSON.parse(fs.readFileSync(futTradesF, "utf-8"));
                                }
                                catch { }
                            }
                            tr.push(closedTrade);
                            fs.writeFileSync(futTradesF, JSON.stringify(tr, null, 2), "utf-8");
                            this.persistFuturesSimToCloud();
                            const remainingLocked = latestPos.reduce((acc, p) => acc + (p.marginUsdt || 0), 0);
                            closeResult = {
                                success: true,
                                closedTrade,
                                virtualBalanceUsdt: latestSt.virtualBalanceUsdt,
                                totalEquityUsdt: Number((latestSt.virtualBalanceUsdt + remainingLocked).toFixed(4)),
                                openPositions: latestPos,
                            };
                        });
                        if (!closeResult) {
                            res.writeHead(404, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                success: false,
                                error: "La posición ya fue cerrada automáticamente.",
                            }));
                            return;
                        }
                        supabaseDb.recordFuturesTrade(closedTrade).catch(() => { });
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify(closeResult));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: false, error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/futures/sim-auto-entry" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                        let st = {
                            isSimulated: true,
                            enabled: false,
                            virtualBalanceUsdt: 10,
                            startingBalanceUsdt: 10,
                            maxActivePositions: 3,
                            defaultMarginPerTrade: 2.5,
                            defaultLeverage: 5,
                            stopLossPct: 0.6,
                            trailingTriggerPct: 1.2,
                            trailingCallbackPct: 0.25,
                            lastScanTime: Date.now(),
                        };
                        if (fs.existsSync(futStateF)) {
                            try {
                                st = {
                                    ...st,
                                    ...JSON.parse(fs.readFileSync(futStateF, "utf-8")),
                                };
                            }
                            catch { }
                        }
                        st.isSimulated = true;
                        if (data.enabled !== undefined) {
                            st.autoEntryManualExit = !!data.enabled;
                        }
                        else if (data.inverse === undefined) {
                            st.autoEntryManualExit = !st.autoEntryManualExit;
                        }
                        if (st.autoEntryManualExit) {
                            this.consecutiveAutoSlCount = 0;
                        }
                        if (data.inverse !== undefined) {
                            st.autoEntryInverse = !!data.inverse;
                        }
                        if (data.marginUsdt)
                            st.autoEntryMarginUsdt = Math.max(1, Math.min(500, parseFloat(data.marginUsdt) || 2.5));
                        if (data.leverage)
                            st.autoEntryLeverage = Math.max(1, Math.min(20, parseInt(data.leverage, 10) || 5));
                        if (data.slPct)
                            st.autoEntrySlPct = Math.max(0.3, Math.min(5, parseFloat(data.slPct) || 1.5));
                        if (data.tpPct)
                            st.autoEntryTpPct = Math.max(0.5, Math.min(15, parseFloat(data.tpPct) || 2.0));
                        fs.writeFileSync(futStateF, JSON.stringify(st, null, 2), "utf-8");
                        this.persistFuturesSimToCloud();
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            autoEntryManualExit: !!st.autoEntryManualExit,
                            autoEntryInverse: !!st.autoEntryInverse,
                            state: st,
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ success: false, error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/futures/sim-reset-10" &&
                req.method === "POST") {
                try {
                    const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                    const futPosF = path.resolve(process.cwd(), ".futures-sim-positions.json");
                    const futTradesF = path.resolve(process.cwd(), ".futures-sim-trades.json");
                    let prevAutoEntry = false;
                    let prevInverse = false;
                    if (fs.existsSync(futStateF)) {
                        try {
                            const prev = JSON.parse(fs.readFileSync(futStateF, "utf-8"));
                            prevAutoEntry = !!prev.autoEntryManualExit;
                            prevInverse = !!prev.autoEntryInverse;
                        }
                        catch { }
                    }
                    const cleanState = {
                        isSimulated: true,
                        enabled: false,
                        autoEntryManualExit: prevAutoEntry,
                        autoEntryInverse: prevInverse,
                        virtualBalanceUsdt: 10,
                        startingBalanceUsdt: 10,
                        maxActivePositions: 3,
                        defaultMarginPerTrade: 2.5,
                        defaultLeverage: 5,
                        leverageMode: "fixed_5",
                        stopLossPct: 0.6,
                        trailingTriggerPct: 1.2,
                        trailingCallbackPct: 0.25,
                        lastScanTime: Date.now(),
                    };
                    fs.writeFileSync(futStateF, JSON.stringify(cleanState, null, 2), "utf-8");
                    fs.writeFileSync(futPosF, "[]", "utf-8");
                    fs.writeFileSync(futTradesF, "[]", "utf-8");
                    this.persistFuturesSimToCloud();
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                    });
                    res.end(JSON.stringify({ success: true, state: cleanState }));
                }
                catch (e) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ success: false, error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/strategies/toggle" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", async () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const controls = await this.loadControls();
                        if (!controls.strategies)
                            controls.strategies = {};
                        if (!controls.allocations)
                            controls.allocations = {
                                trailing_rebound: 50,
                                smart_dca: 30,
                                micro_grid: 0,
                                cazador_weekend: 20,
                            };
                        if (!controls.baseAllocations)
                            controls.baseAllocations = { ...controls.allocations };
                        if (data.strategy) {
                            const currentVal = !!controls.strategies[data.strategy];
                            const newVal = typeof data.enabled === "boolean" ? data.enabled : !currentVal;
                            controls.strategies[data.strategy] = newVal;
                            if (data.strategy === "smart_dca") {
                                if (newVal) {
                                    if ((controls.allocations.smart_dca || 0) < 15) {
                                        const needed = 25 - (controls.allocations.smart_dca || 0);
                                        controls.allocations.trailing_rebound = Math.max(10, (controls.allocations.trailing_rebound || 50) - needed);
                                        controls.allocations.smart_dca = 25;
                                        controls.baseAllocations.trailing_rebound =
                                            controls.allocations.trailing_rebound;
                                        controls.baseAllocations.smart_dca = 25;
                                    }
                                }
                                else {
                                    const freed = controls.allocations.smart_dca || 0;
                                    controls.allocations.trailing_rebound =
                                        (controls.allocations.trailing_rebound || 50) + freed;
                                    controls.allocations.smart_dca = 0;
                                    controls.baseAllocations.trailing_rebound =
                                        controls.allocations.trailing_rebound;
                                    controls.baseAllocations.smart_dca = 0;
                                }
                            }
                            if (data.strategy === "micro_grid") {
                                if (newVal) {
                                    if ((controls.allocations.micro_grid || 0) < 15) {
                                        const needed = 15 - (controls.allocations.micro_grid || 0);
                                        controls.allocations.trailing_rebound = Math.max(10, (controls.allocations.trailing_rebound || 50) - needed);
                                        controls.allocations.micro_grid = 15;
                                        controls.baseAllocations.trailing_rebound =
                                            controls.allocations.trailing_rebound;
                                        controls.baseAllocations.micro_grid = 15;
                                    }
                                }
                                else {
                                    const freed = controls.allocations.micro_grid || 0;
                                    controls.allocations.trailing_rebound =
                                        (controls.allocations.trailing_rebound || 50) + freed;
                                    controls.allocations.micro_grid = 0;
                                    controls.baseAllocations.trailing_rebound =
                                        controls.allocations.trailing_rebound;
                                    controls.baseAllocations.micro_grid = 0;
                                }
                            }
                            if (data.strategy === "cazador_weekend") {
                                if (newVal) {
                                    if ((controls.allocations.cazador_weekend || 0) < 15) {
                                        const needed = 15 - (controls.allocations.cazador_weekend || 0);
                                        controls.allocations.trailing_rebound = Math.max(10, (controls.allocations.trailing_rebound || 50) - needed);
                                        controls.allocations.cazador_weekend = 15;
                                        controls.baseAllocations.trailing_rebound =
                                            controls.allocations.trailing_rebound;
                                        controls.baseAllocations.cazador_weekend = 15;
                                    }
                                }
                                else {
                                    const freed = controls.allocations.cazador_weekend || 0;
                                    controls.allocations.trailing_rebound =
                                        (controls.allocations.trailing_rebound || 50) + freed;
                                    controls.allocations.cazador_weekend = 0;
                                    controls.baseAllocations.trailing_rebound =
                                        controls.allocations.trailing_rebound;
                                    controls.baseAllocations.cazador_weekend = 0;
                                }
                            }
                            if (data.strategy === "futures") {
                                try {
                                    const futStateF = path.resolve(process.cwd(), ".futures-sim-state.json");
                                    if (fs.existsSync(futStateF)) {
                                        const futSt = JSON.parse(fs.readFileSync(futStateF, "utf-8"));
                                        futSt.enabled = newVal;
                                        fs.writeFileSync(futStateF, JSON.stringify(futSt, null, 2), "utf-8");
                                    }
                                }
                                catch { }
                            }
                        }
                        else if (data.autoPilot !== undefined) {
                            controls.autoPilot = !!data.autoPilot;
                            if (!controls.strategySettings)
                                controls.strategySettings = {};
                            controls.strategySettings.autoPilot = controls.autoPilot;
                        }
                        if (data.wideGapLotSize !== undefined) {
                            controls.wideGapLotSize = Math.max(10, Math.min(100, Number(data.wideGapLotSize) || 50));
                        }
                        await this.saveControls(controls);
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true, controls }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/positions/lock-floor" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const actionFile = path.resolve(process.cwd(), ".opportunity-action.json");
                        fs.writeFileSync(actionFile, JSON.stringify({
                            action: "lock_floor",
                            symbol: data.symbol,
                            pct: data.pct,
                            time: Date.now(),
                        }, null, 2), "utf-8");
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/wallet-split" && req.method === "GET") {
                try {
                    const freeUsdt = this.usdtFree ?? 0;
                    const split = this.getWalletSplit(freeUsdt);
                    res.writeHead(200, {
                        "Content-Type": "application/json; charset=utf-8",
                    });
                    res.end(JSON.stringify(split));
                }
                catch (e) {
                    res.writeHead(500, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: e.message }));
                }
                return;
            }
            if (parsedUrl.pathname === "/api/wallet-split/transfer" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const freeUsdt = this.usdtFree ?? 0;
                        const currentSplit = this.getWalletSplit(freeUsdt);
                        const amt = Math.max(0, parseFloat(data.amount) || 0);
                        let newManual = currentSplit.manualUsdt;
                        if (data.direction === "bot_to_manual") {
                            const maxFromBot = Math.max(0, freeUsdt - currentSplit.manualUsdt);
                            const toMove = Math.min(amt, maxFromBot);
                            newManual += toMove;
                        }
                        else if (data.direction === "manual_to_bot") {
                            const toMove = Math.min(amt, currentSplit.manualUsdt);
                            newManual -= toMove;
                        }
                        this.saveWalletSplit(newManual, freeUsdt);
                        const updated = this.getWalletSplit(freeUsdt);
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true, walletSplit: updated }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/manual/buy" && req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const sym = (data.symbol || "").trim().toUpperCase();
                        const amount = parseFloat(data.usdtAmount);
                        if (!sym || isNaN(amount) || amount < 10) {
                            res.writeHead(400, { "Content-Type": "application/json" });
                            res.end(JSON.stringify({
                                error: "Monto inválido (mínimo 10 USDT) o símbolo requerido.",
                            }));
                            return;
                        }
                        this.queuePositionAction({
                            action: "manual_buy",
                            symbol: sym,
                            usdtAmount: amount,
                            triggerGainPct: data.triggerGainPct || 0.8,
                            callbackPct: data.callbackPct || 0.25,
                            time: Date.now(),
                        });
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            message: "Orden de compra manual enviada al bot.",
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/positions/manual-sell" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        this.queuePositionAction({
                            action: "manual_sell",
                            id: data.id,
                            allowLoss: data.allowLoss === true,
                            time: Date.now(),
                        });
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            message: "Orden de venta manual enviada al bot.",
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/positions/lock-profit" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        this.queuePositionAction({
                            action: "lock_profit",
                            id: data.id,
                            targetGainPct: data.targetGainPct,
                            time: Date.now(),
                        });
                        // Sincronizar de inmediato el archivo local de posiciones para que el frontend lo vea al instante
                        const pFile = path.resolve(process.cwd(), ".trailing-positions.json");
                        if (fs.existsSync(pFile)) {
                            try {
                                const list = JSON.parse(fs.readFileSync(pFile, "utf-8"));
                                const map = new Map(list);
                                for (const [k, p] of map.entries()) {
                                    if (k === data.id ||
                                        p.lotId === data.id ||
                                        p.symbol === data.id) {
                                        p.activated = true;
                                        p.lockedFloorGainPct = data.targetGainPct;
                                        p.customMinGainPct = data.targetGainPct;
                                        const floorPrice = p.buyPrice * (1 + data.targetGainPct / 100);
                                        if ((p.highestPrice || 0) < floorPrice)
                                            p.highestPrice = floorPrice;
                                    }
                                }
                                fs.writeFileSync(pFile, JSON.stringify(Array.from(map.entries()), null, 2), "utf-8");
                            }
                            catch (e) { }
                        }
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({
                            success: true,
                            message: "Candado de ganancia registrado",
                        }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            if (parsedUrl.pathname === "/api/opportunity/action" &&
                req.method === "POST") {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    try {
                        const data = JSON.parse(body || "{}");
                        const actionFile = path.resolve(process.cwd(), ".opportunity-action.json");
                        fs.writeFileSync(actionFile, JSON.stringify({ action: data.action, time: Date.now() }, null, 2), "utf-8");
                        res.writeHead(200, {
                            "Content-Type": "application/json; charset=utf-8",
                        });
                        res.end(JSON.stringify({ success: true }));
                    }
                    catch (e) {
                        res.writeHead(400, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ error: e.message }));
                    }
                });
                return;
            }
            const rel = parsedUrl.pathname === "/"
                ? "index.html"
                : parsedUrl.pathname.replace(/^\/+/, "");
            const filePath = path.resolve(this.publicDir, rel);
            if (filePath.startsWith(this.publicDir) &&
                fs.existsSync(filePath) &&
                fs.statSync(filePath).isFile()) {
                const mime = {
                    ".html": "text/html; charset=utf-8",
                    ".css": "text/css; charset=utf-8",
                    ".js": "application/javascript; charset=utf-8",
                    ".json": "application/json",
                    ".svg": "image/svg+xml",
                    ".png": "image/png",
                };
                res.writeHead(200, {
                    "Content-Type": mime[path.extname(filePath).toLowerCase()] || "text/plain",
                    "Cache-Control": "no-cache, no-store, must-revalidate",
                    Pragma: "no-cache",
                    Expires: "0",
                });
                fs.createReadStream(filePath).pipe(res);
                return;
            }
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end("404 Not Found");
        });
        this.server.on("error", (e) => {
            console.error(`⚠️ Dashboard no pudo iniciar en el puerto ${this.port}: ${e.message}`);
        });
        this.server.listen(this.port, () => {
            console.log(`🌐 Dashboard web disponible en: http://localhost:${this.port}`);
        });
        return this.server;
    }
    stop() {
        this.timers.forEach(clearInterval);
        this.server?.close();
    }
}
if (process.env.DASHBOARD_STANDALONE === "1") {
    new DashboardServer().start();
}
