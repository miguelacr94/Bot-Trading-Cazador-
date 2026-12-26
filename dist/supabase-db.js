import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import * as dotenv from "dotenv";
import fs from "fs";
import path from "path";
if (typeof globalThis.WebSocket === "undefined") {
    globalThis.WebSocket = WebSocket;
}
dotenv.config();
try {
    const f = path.resolve(process.cwd(), ".env");
    if (fs.existsSync(f))
        dotenv.config({ path: f });
}
catch { }
const SUPABASE_URL = process.env.SUPABASE_URL || "https://wfpcvuzzopjfgdtdhobp.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "";
export const DEFAULT_CORE_WATCHLIST = ["ETHUSDT", "SOLUSDT", "AVAXUSDT", "BTCUSDT", "BNBUSDT", "XRPUSDT"];
export const DEFAULT_MEME_WATCHLIST = ["PEPEUSDT", "DOGEUSDT", "BONKUSDT"];
export class SupabaseDbService {
    client = null;
    isConnected = false;
    // --- OPTIMIZACIÓN EGRESS/LOGS: Caché en RAM, deduplicación/throttling y Circuit Breaker 402/429 ---
    circuitOpenUntilMs = 0;
    CIRCUIT_COOLDOWN_MS = 15 * 60 * 1000; // 15 min pausa ante 402/429
    controlsCache = null;
    CONTROLS_TTL_MS = 5 * 60 * 1000; // 5 min caché lectura
    positionsCache = null;
    POSITIONS_TTL_MS = 2 * 60 * 1000; // 2 min caché lectura
    closedTradesCache = null;
    CLOSED_TRADES_TTL_MS = 15 * 60 * 1000; // 15 min caché lectura
    lastSavedControlsHash = "";
    lastControlsWriteMs = 0;
    pendingControlsSave = null;
    pendingControlsTimer = null;
    CONTROLS_WRITE_MIN_INTERVAL_MS = 45 * 1000; // Máx 1 escritura de controles cada 45s (salvo immediate)
    lastSavedPosHash = new Map();
    lastPosWriteMs = new Map();
    pendingPosSaves = new Map();
    pendingPosTimer = null;
    POS_WRITE_MIN_INTERVAL_MS = 60 * 1000; // Máx 1 update de pico trailing cada 60s
    lastSavedFuturesSimHash = "";
    lastFuturesSimWriteMs = 0;
    pendingFuturesSimSnap = null;
    pendingFuturesSimTimer = null;
    FUTURES_SIM_WRITE_MIN_INTERVAL_MS = 60 * 1000;
    constructor() {
        this.init();
    }
    init() {
        const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "https://wfpcvuzzopjfgdtdhobp.supabase.co";
        const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
        if (url && key) {
            try {
                this.client = createClient(url, key, {
                    auth: { persistSession: false }
                });
                this.isConnected = true;
            }
            catch (err) {
                console.error("⚠️ Error inicializando cliente Supabase:", err.message);
            }
        }
    }
    isCircuitOpen() {
        return Date.now() < this.circuitOpenUntilMs;
    }
    tripCircuitIfQuotaError(error) {
        if (!error)
            return false;
        const msg = `${error.status || ""} ${error.code || ""} ${error.message || ""} ${error.details || ""}`.toLowerCase();
        if (msg.includes("402") ||
            msg.includes("payment required") ||
            msg.includes("egress") ||
            msg.includes("exceeded") ||
            msg.includes("429") ||
            msg.includes("too many requests") ||
            msg.includes("quota")) {
            const wasClosed = !this.isCircuitOpen();
            this.circuitOpenUntilMs = Date.now() + this.CIRCUIT_COOLDOWN_MS;
            if (wasClosed) {
                console.warn("⚠️ [SUPABASE CIRCUIT BREAKER] Cuota/402/429 detectada. Pausando peticiones a Supabase por 15 min; operando en disco local.");
            }
            return true;
        }
        return false;
    }
    isAvailable() {
        if (this.isCircuitOpen())
            return false;
        if (!this.isConnected || !this.client) {
            this.init();
        }
        return this.isConnected && this.client !== null;
    }
    getClient() {
        return this.client;
    }
    // --- CONTROLES DE ESTRATEGIA (Reemplazo de .strategy-controls.json) ---
    async loadStrategyControls(forceRefresh = false) {
        if (!forceRefresh && this.controlsCache && Date.now() - this.controlsCache.ts < this.CONTROLS_TTL_MS) {
            return this.controlsCache.data;
        }
        if (!this.client || this.isCircuitOpen()) {
            return this.controlsCache?.data || null;
        }
        try {
            const { data, error } = await this.client
                .from("strategy_controls")
                .select("*")
                .eq("id", "current")
                .single();
            if (error) {
                if (!this.tripCircuitIfQuotaError(error) && error.code !== "PGRST116") { // No rows found
                    console.error("Error al cargar strategy_controls desde Supabase:", error.message);
                }
                return this.controlsCache?.data || null;
            }
            if (!data)
                return null;
            const settings = data.strategy_settings || {};
            const coreWatchlist = Array.isArray(settings.coreWatchlist) && settings.coreWatchlist.length > 0
                ? settings.coreWatchlist
                : DEFAULT_CORE_WATCHLIST;
            const memeWatchlist = Array.isArray(settings.memeWatchlist) && settings.memeWatchlist.length > 0
                ? settings.memeWatchlist
                : DEFAULT_MEME_WATCHLIST;
            const parsed = {
                strategies: data.strategies,
                autoPilot: settings.autoPilot ?? data.auto_pilot ?? true,
                approvalTimeoutSec: data.approval_timeout_sec ?? 180,
                maxPositions: settings.maxPositions ?? 7,
                allocations: data.allocations,
                baseAllocations: data.base_allocations,
                strategySettings: { ...settings, coreWatchlist, memeWatchlist },
                symbolTimeframes: settings.symbolTimeframes || {},
                rejectedSuggestions: settings.rejectedSuggestions || {},
                marketRanges: settings.marketRanges || {},
                suggestions: data.suggestions,
                trailingCallbacks: data.trailing_callbacks,
                recoveryTracker: data.recovery_tracker,
                stopLossEnabled: false, // SPOT BLINDADO: Siempre desactivado en spot
                stopLossPct: data.stop_loss_pct ?? 4.0,
                timeframe: data.timeframe ?? "1h",
                cashReservePct: data.cash_reserve_pct ?? 25.0,
                maxPerCoinPct: settings.maxPerCoinPct ?? data.max_per_coin_pct ?? 30.0,
                aiEnabled: settings.aiEnabled ?? data.ai_enabled ?? false,
                coreWatchlist,
                memeWatchlist,
                updatedAt: data.updated_at ? new Date(data.updated_at).getTime() : Date.now()
            };
            this.controlsCache = { data: parsed, ts: Date.now() };
            return parsed;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Excepción en loadStrategyControls:", err.message);
            }
            return this.controlsCache?.data || null;
        }
    }
    async saveStrategyControls(controls, opts) {
        if (!controls)
            return false;
        // Actualizar caché en RAM inmediatamente para que otros módulos locales lean el último valor sin ir a la red
        this.controlsCache = { data: controls, ts: Date.now() };
        if (!this.client || this.isCircuitOpen())
            return false;
        const coreWatchlist = controls.coreWatchlist || controls.strategySettings?.coreWatchlist || DEFAULT_CORE_WATCHLIST;
        const memeWatchlist = controls.memeWatchlist || controls.strategySettings?.memeWatchlist || DEFAULT_MEME_WATCHLIST;
        const strategySettingsPayload = {
            ...(controls.strategySettings || {}),
            maxPositions: controls.maxPositions ?? 7,
            maxPerCoinPct: controls.maxPerCoinPct ?? 30.0,
            autoPilot: controls.autoPilot !== false,
            aiEnabled: controls.aiEnabled === true,
            symbolTimeframes: controls.symbolTimeframes || controls.strategySettings?.symbolTimeframes || {},
            symbolMinGains: controls.strategySettings?.symbolMinGains || {},
            symbolContainmentSL: controls.strategySettings?.symbolContainmentSL || {},
            lossRecoveryMemory: controls.strategySettings?.lossRecoveryMemory || {},
            macroNewsState: controls.strategySettings?.macroNewsState || null,
            crisisRecovery: controls.strategySettings?.crisisRecovery || null,
            disabledBuySymbols: Array.isArray(controls.strategySettings?.disabledBuySymbols) ? controls.strategySettings.disabledBuySymbols : [],
            shadowCaptures: controls.strategySettings?.shadowCaptures || {},
            rejectedSuggestions: controls.rejectedSuggestions || controls.strategySettings?.rejectedSuggestions || {},
            marketRanges: controls.marketRanges || controls.strategySettings?.marketRanges || {},
            coreWatchlist,
            memeWatchlist
        };
        const comparableRecord = {
            strategies: controls.strategies,
            allocations: controls.allocations,
            base_allocations: controls.baseAllocations || controls.allocations,
            strategy_settings: strategySettingsPayload,
            suggestions: controls.suggestions,
            trailing_callbacks: controls.trailingCallbacks,
            recovery_tracker: controls.recoveryTracker,
            stop_loss_enabled: false,
            stop_loss_pct: controls.stopLossPct ?? 4.0,
            timeframe: controls.timeframe ?? "1h",
            cash_reserve_pct: controls.cashReservePct ?? 25.0
        };
        const hash = JSON.stringify(comparableRecord);
        if (hash === this.lastSavedControlsHash) {
            return true; // Sin cambios reales: ahorrar 1 request + egress + log
        }
        const now = Date.now();
        if (!opts?.immediate && now - this.lastControlsWriteMs < this.CONTROLS_WRITE_MIN_INTERVAL_MS) {
            this.pendingControlsSave = controls;
            if (!this.pendingControlsTimer) {
                const waitMs = Math.max(1000, this.CONTROLS_WRITE_MIN_INTERVAL_MS - (now - this.lastControlsWriteMs));
                this.pendingControlsTimer = setTimeout(() => {
                    this.pendingControlsTimer = null;
                    const pending = this.pendingControlsSave;
                    this.pendingControlsSave = null;
                    if (pending)
                        this.saveStrategyControls(pending, { immediate: true }).catch(() => { });
                }, waitMs);
            }
            return true;
        }
        try {
            const record = {
                id: "current",
                ...comparableRecord,
                updated_at: new Date().toISOString()
            };
            this.lastControlsWriteMs = Date.now();
            const { error } = await this.client
                .from("strategy_controls")
                .upsert(record, { onConflict: "id" });
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error("Error guardando strategy_controls en Supabase:", error.message);
                }
                return false;
            }
            this.lastSavedControlsHash = hash;
            return true;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Excepción en saveStrategyControls:", err.message);
            }
            return false;
        }
    }
    // --- POSICIONES ACTIVAS SPOT (Reemplazo de .trailing-positions.json) ---
    async loadActivePositions(forceRefresh = false) {
        if (!forceRefresh && this.positionsCache && Date.now() - this.positionsCache.ts < this.POSITIONS_TTL_MS) {
            return new Map(this.positionsCache.data);
        }
        const map = new Map();
        if (!this.client || this.isCircuitOpen()) {
            return this.positionsCache ? new Map(this.positionsCache.data) : map;
        }
        try {
            const { data, error } = await this.client
                .from("active_positions")
                .select("*");
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error("Error cargando active_positions desde Supabase:", error.message);
                }
                return this.positionsCache ? new Map(this.positionsCache.data) : map;
            }
            for (const row of data || []) {
                const isLot = (row.symbol || "").includes("_lot_");
                const cleanSym = (row.symbol || "").split("_")[0];
                const lotIndex = isLot ? parseInt(row.symbol.split("_lot_")[1] || "1", 10) : 1;
                const item = {
                    symbol: cleanSym,
                    lotId: row.symbol,
                    lotIndex,
                    buyPrice: parseFloat(row.buy_price),
                    qty: parseFloat(row.qty),
                    investedUsdt: parseFloat(row.invested_usdt),
                    highestPrice: parseFloat(row.highest_price),
                    activated: row.activated === true,
                    buyTime: row.buy_time ? parseInt(row.buy_time) : Date.now(),
                    strategy: row.strategy,
                    customCallbackPct: row.custom_callback_pct ? parseFloat(row.custom_callback_pct) : undefined,
                    customTimeframe: row.custom_timeframe || undefined,
                    customMinGainPct: row.custom_min_gain_pct ? parseFloat(row.custom_min_gain_pct) : undefined,
                    lockedFloorGainPct: row.locked_floor_gain_pct ? parseFloat(row.locked_floor_gain_pct) : undefined,
                    partialProfitTaken: row.partial_profit_taken === true
                };
                map.set(row.symbol, item);
            }
            this.positionsCache = { data: new Map(map), ts: Date.now() };
            return map;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Excepción en loadActivePositions:", err.message);
            }
            return this.positionsCache ? new Map(this.positionsCache.data) : map;
        }
    }
    async saveActivePosition(pos, opts) {
        const key = pos.lotId || pos.symbol;
        if (this.positionsCache) {
            this.positionsCache.data.set(key, { ...pos, lotId: key });
            this.positionsCache.ts = Date.now();
        }
        if (!this.client || this.isCircuitOpen())
            return false;
        const comparable = {
            symbol: key,
            buy_price: Number(pos.buyPrice || 0),
            qty: Number(pos.qty || 0),
            invested_usdt: Number(pos.investedUsdt || 0),
            highest_price: Number(pos.highestPrice || 0),
            activated: pos.activated === true,
            buy_time: pos.buyTime,
            strategy: pos.strategy || "trailing_rebound",
            custom_callback_pct: pos.customCallbackPct ?? null,
            custom_timeframe: pos.customTimeframe ?? null,
            partial_profit_taken: pos.partialProfitTaken === true
        };
        const hash = JSON.stringify(comparable);
        if (this.lastSavedPosHash.get(key) === hash) {
            return true; // Sin cambios reales: ahorrar request
        }
        const now = Date.now();
        const lastWrite = this.lastPosWriteMs.get(key) || 0;
        const isNewPosition = !this.lastSavedPosHash.has(key);
        if (!opts?.immediate && !isNewPosition && now - lastWrite < this.POS_WRITE_MIN_INTERVAL_MS) {
            this.pendingPosSaves.set(key, { ...pos, lotId: key });
            if (!this.pendingPosTimer) {
                this.pendingPosTimer = setTimeout(() => {
                    this.pendingPosTimer = null;
                    const batch = Array.from(this.pendingPosSaves.values());
                    this.pendingPosSaves.clear();
                    for (const item of batch) {
                        this.saveActivePosition(item, { immediate: true }).catch(() => { });
                    }
                }, this.POS_WRITE_MIN_INTERVAL_MS);
            }
            return true;
        }
        try {
            const row = {
                ...comparable,
                updated_at: new Date().toISOString()
            };
            this.lastPosWriteMs.set(key, Date.now());
            const { error } = await this.client
                .from("active_positions")
                .upsert(row, { onConflict: "symbol" });
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error(`Error guardando posición ${key} en Supabase:`, error.message);
                }
                return false;
            }
            this.lastSavedPosHash.set(key, hash);
            return true;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error(`Excepción en saveActivePosition (${pos.symbol}):`, err.message);
            }
            return false;
        }
    }
    async deleteActivePosition(symbolOrLotId) {
        this.lastSavedPosHash.delete(symbolOrLotId);
        this.lastPosWriteMs.delete(symbolOrLotId);
        this.pendingPosSaves.delete(symbolOrLotId);
        if (this.positionsCache) {
            this.positionsCache.data.delete(symbolOrLotId);
        }
        if (!this.client || this.isCircuitOpen())
            return false;
        try {
            const { error } = await this.client
                .from("active_positions")
                .delete()
                .eq("symbol", symbolOrLotId);
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error(`Error eliminando posición ${symbolOrLotId} en Supabase:`, error.message);
                }
                return false;
            }
            return true;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error(`Excepción en deleteActivePosition (${symbolOrLotId}):`, err.message);
            }
            return false;
        }
    }
    // --- HISTORIAL DE TRADES CERRADOS (Reemplazo de .closed-trades.json) ---
    async recordClosedTrade(trade) {
        if (this.closedTradesCache) {
            this.closedTradesCache.data = [trade, ...this.closedTradesCache.data].slice(0, this.closedTradesCache.limit);
            this.closedTradesCache.ts = Date.now();
        }
        if (!this.client || this.isCircuitOpen())
            return false;
        try {
            const row = {
                symbol: trade.symbol,
                order_id: trade.orderId ? parseInt(String(trade.orderId)) : null,
                time: trade.time || Date.now(),
                buy_price: trade.buyPrice,
                sell_price: trade.sellPrice,
                qty: trade.qty,
                cost_usdt: trade.costUsdt,
                proceeds_usdt: trade.proceedsUsdt,
                fees_usdt: trade.feesUsdt || 0,
                pnl_usdt: trade.pnlUsdt,
                pnl_pct: trade.pnlPct,
                strategy: trade.strategy || "trailing_rebound",
                source: trade.source || "bot_execution"
            };
            const { error } = await this.client
                .from("closed_trades")
                .insert(row);
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error("Error registrando closed_trade en Supabase:", error.message);
                }
                return false;
            }
            return true;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Excepción en recordClosedTrade:", err.message);
            }
            return false;
        }
    }
    async loadClosedTrades(limit = 100, forceRefresh = false) {
        if (!forceRefresh &&
            this.closedTradesCache &&
            this.closedTradesCache.limit >= limit &&
            Date.now() - this.closedTradesCache.ts < this.CLOSED_TRADES_TTL_MS) {
            return this.closedTradesCache.data.slice(0, limit);
        }
        if (!this.client || this.isCircuitOpen()) {
            return this.closedTradesCache ? this.closedTradesCache.data.slice(0, limit) : [];
        }
        try {
            const { data, error } = await this.client
                .from("closed_trades")
                .select("*")
                .order("time", { ascending: false })
                .limit(limit);
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error("Error cargando closed_trades desde Supabase:", error.message);
                }
                return this.closedTradesCache ? this.closedTradesCache.data.slice(0, limit) : [];
            }
            const parsed = (data || [])
                .filter((row) => row.order_id !== 999001 && row.source !== "TEST")
                .map((row) => ({
                symbol: row.symbol,
                orderId: row.order_id,
                time: parseInt(row.time),
                buyPrice: parseFloat(row.buy_price),
                sellPrice: parseFloat(row.sell_price),
                qty: parseFloat(row.qty),
                costUsdt: parseFloat(row.cost_usdt),
                proceedsUsdt: parseFloat(row.proceeds_usdt),
                feesUsdt: parseFloat(row.fees_usdt || "0"),
                pnlUsdt: parseFloat(row.pnl_usdt),
                pnlPct: parseFloat(row.pnl_pct),
                strategy: row.strategy,
                source: row.source
            }));
            this.closedTradesCache = { data: parsed, ts: Date.now(), limit };
            return parsed;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Excepción en loadClosedTrades:", err.message);
            }
            return this.closedTradesCache ? this.closedTradesCache.data.slice(0, limit) : [];
        }
    }
    async recordFuturesTrade(trade) {
        if (!this.client || this.isCircuitOpen())
            return false;
        try {
            const row = {
                symbol: trade.symbol,
                side: trade.side,
                entry_price: trade.entryPrice,
                exit_price: trade.exitPrice,
                leverage: trade.leverage,
                margin_usdt: trade.marginUsdt,
                notional_usdt: trade.notionalUsdt,
                net_pnl_usdt: trade.netPnlUsdt,
                roe_pct: trade.roePct,
                is_simulated: trade.isSimulated !== false,
                rationale: trade.rationale || null,
                time: trade.time || Date.now()
            };
            const { error } = await this.client
                .from("futures_trades")
                .insert(row);
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error("Error registrando futures_trade en Supabase:", error.message);
                }
                return false;
            }
            return true;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Excepción en recordFuturesTrade:", err.message);
            }
            return false;
        }
    }
    // --- PERSISTENCIA CLOUD DEL SIMULADOR DE SCALPING FUTUROS (Sobrevive reinicios/redeploys) ---
    async loadFuturesSimSnapshot() {
        if (!this.client || this.isCircuitOpen())
            return null;
        try {
            const { data, error } = await this.client
                .from("strategy_controls")
                .select("strategy_settings")
                .eq("id", "futures_sim_state")
                .maybeSingle();
            if (error) {
                this.tripCircuitIfQuotaError(error);
                return null;
            }
            if (!data || !data.strategy_settings)
                return null;
            const snap = data.strategy_settings;
            if (!snap || typeof snap !== "object" || !snap.state)
                return null;
            return {
                state: snap.state,
                positions: Array.isArray(snap.positions) ? snap.positions : [],
                trades: Array.isArray(snap.trades) ? snap.trades : []
            };
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Error cargando futures_sim_state desde Supabase:", err.message);
            }
            return null;
        }
    }
    async saveFuturesSimSnapshot(snapshot, opts) {
        if (!this.client || this.isCircuitOpen())
            return false;
        const trimmedTrades = (snapshot.trades || []).slice(-100);
        const hash = JSON.stringify({
            state: snapshot.state,
            positions: snapshot.positions || [],
            tradesCount: trimmedTrades.length,
            lastTradeId: trimmedTrades[trimmedTrades.length - 1]?.id || null
        });
        if (hash === this.lastSavedFuturesSimHash)
            return true;
        const now = Date.now();
        if (!opts?.immediate && now - this.lastFuturesSimWriteMs < this.FUTURES_SIM_WRITE_MIN_INTERVAL_MS) {
            this.pendingFuturesSimSnap = snapshot;
            if (!this.pendingFuturesSimTimer) {
                const waitMs = Math.max(1000, this.FUTURES_SIM_WRITE_MIN_INTERVAL_MS - (now - this.lastFuturesSimWriteMs));
                this.pendingFuturesSimTimer = setTimeout(() => {
                    this.pendingFuturesSimTimer = null;
                    const pending = this.pendingFuturesSimSnap;
                    this.pendingFuturesSimSnap = null;
                    if (pending)
                        this.saveFuturesSimSnapshot(pending, { immediate: true }).catch(() => { });
                }, waitMs);
            }
            return true;
        }
        try {
            const record = {
                id: "futures_sim_state",
                strategies: {},
                allocations: {},
                base_allocations: {},
                strategy_settings: {
                    state: snapshot.state,
                    positions: snapshot.positions || [],
                    trades: trimmedTrades,
                    updatedAt: Date.now()
                },
                suggestions: [],
                trailing_callbacks: {},
                recovery_tracker: {},
                stop_loss_enabled: false,
                stop_loss_pct: 4.0,
                timeframe: "5m",
                cash_reserve_pct: 25.0,
                updated_at: new Date().toISOString()
            };
            this.lastFuturesSimWriteMs = Date.now();
            const { error } = await this.client
                .from("strategy_controls")
                .upsert(record, { onConflict: "id" });
            if (error) {
                if (!this.tripCircuitIfQuotaError(error)) {
                    console.error("Error guardando futures_sim_state en Supabase:", error.message);
                }
                return false;
            }
            this.lastSavedFuturesSimHash = hash;
            return true;
        }
        catch (err) {
            if (!this.tripCircuitIfQuotaError(err)) {
                console.error("Excepción en saveFuturesSimSnapshot:", err.message);
            }
            return false;
        }
    }
    // --- MIGRACIÓN INICIAL DESDE ARCHIVOS JSON LOCALES ---
    async migrateAllLocalData() {
        const res = { closedTrades: 0, positions: 0, controls: false };
        if (!this.client)
            return res;
        const baseDir = path.resolve(__dirname, "..");
        // 1. Migrar .strategy-controls.json
        try {
            const ctrlF = path.join(baseDir, ".strategy-controls.json");
            if (fs.existsSync(ctrlF)) {
                const controls = JSON.parse(fs.readFileSync(ctrlF, "utf-8"));
                if (controls.recoveryTracker) {
                    controls.recoveryTracker.targetUsdt = 100.00;
                    controls.recoveryTracker.remainingUsdt = parseFloat((100.00 - (controls.recoveryTracker.recoveredUsdt || 6.11)).toFixed(3));
                }
                res.controls = await this.saveStrategyControls(controls);
                console.log(`[Supabase Migration] Strategy controls migrados: ${res.controls ? "ÉXITO" : "FALLO"}`);
            }
        }
        catch (e) {
            console.error("[Supabase Migration] Error migrando controls:", e.message);
        }
        // 2. Migrar .closed-trades.json
        try {
            const tradesF = path.join(baseDir, ".closed-trades.json");
            if (fs.existsSync(tradesF)) {
                const trades = JSON.parse(fs.readFileSync(tradesF, "utf-8"));
                for (const t of trades) {
                    const ok = await this.recordClosedTrade(t);
                    if (ok)
                        res.closedTrades++;
                }
                console.log(`[Supabase Migration] Trades cerrados migrados: ${res.closedTrades} de ${trades.length}`);
            }
        }
        catch (e) {
            console.error("[Supabase Migration] Error migrando trades:", e.message);
        }
        // 3. Migrar .trailing-positions.json
        try {
            const posF = path.join(baseDir, ".trailing-positions.json");
            if (fs.existsSync(posF)) {
                const raw = JSON.parse(fs.readFileSync(posF, "utf-8"));
                const list = Array.isArray(raw) && raw.length && Array.isArray(raw[0]) ? raw.map((r) => r[1]) : raw;
                for (const p of list) {
                    const ok = await this.saveActivePosition(p);
                    if (ok)
                        res.positions++;
                }
                console.log(`[Supabase Migration] Posiciones activas migradas: ${res.positions} de ${list.length}`);
            }
        }
        catch (e) {
            console.error("[Supabase Migration] Error migrando positions:", e.message);
        }
        return res;
    }
}
export const supabaseDb = new SupabaseDbService();
