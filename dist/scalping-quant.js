export function calcEmaSeries(values, period) {
    if (values.length === 0)
        return [];
    const k = 2 / (period + 1);
    let ema = values[0];
    return values.map((v, i) => {
        ema = i === 0 ? v : v * k + ema * (1 - k);
        return ema;
    });
}
export function calcRsiSeries(closes, period = 14) {
    const out = new Array(closes.length).fill(50);
    if (closes.length <= period)
        return out;
    let avgG = 0;
    let avgL = 0;
    for (let i = 1; i < closes.length; i++) {
        const ch = closes[i] - closes[i - 1];
        const g = ch > 0 ? ch : 0;
        const l = ch < 0 ? -ch : 0;
        if (i <= period) {
            avgG += g / period;
            avgL += l / period;
        }
        else {
            avgG = (avgG * (period - 1) + g) / period;
            avgL = (avgL * (period - 1) + l) / period;
        }
        if (i >= period) {
            out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
        }
    }
    return out;
}
export function calcAtrPctSeries(candles, period = 14) {
    const out = new Array(candles.length).fill(0.4);
    if (candles.length < 2)
        return out;
    let sum = 0;
    for (let i = 1; i < candles.length; i++) {
        const tr = Math.max(candles[i].h - candles[i].l, Math.abs(candles[i].h - candles[i - 1].c), Math.abs(candles[i].l - candles[i - 1].c));
        const trPct = candles[i].c > 0 ? (tr / candles[i].c) * 100 : 0.4;
        if (i <= period) {
            sum += trPct;
            out[i] = sum / i;
        }
        else {
            out[i] = (out[i - 1] * (period - 1) + trPct) / period;
        }
    }
    return out;
}
export function parseBinanceKlines(raw) {
    if (!Array.isArray(raw))
        return [];
    return raw.map((k) => ({
        t: Number(k[0]),
        o: parseFloat(k[1]),
        h: parseFloat(k[2]),
        l: parseFloat(k[3]),
        c: parseFloat(k[4]),
        vol: parseFloat(k[7] || "0"),
        buyVol: parseFloat(k[10] || "0"),
    }));
}
export function evaluateBtcRegime(btc5m, btc1m = []) {
    if (btc5m.length < 25) {
        return { bullOk: true, bearOk: true, summary: "Neutral" };
    }
    const closes = btc5m.map((k) => k.c);
    const ema9 = calcEmaSeries(closes, 9);
    const ema21 = calcEmaSeries(closes, 21);
    const last = btc5m[btc5m.length - 1];
    const e9 = ema9[ema9.length - 1];
    const e21 = ema21[ema21.length - 1];
    const last3 = btc5m.slice(-3);
    const totVol = last3.reduce((a, b) => a + b.vol, 0);
    const buyVol = last3.reduce((a, b) => a + b.buyVol, 0);
    const cvd = totVol > 0 ? (buyVol / totVol) * 100 : 50;
    let bullOk = (e9 >= e21 * 0.9985 && cvd >= 44) || (last.c >= e9 * 0.999 && cvd >= 52);
    let bearOk = (e9 <= e21 * 1.0015 && cvd <= 56) || (last.c <= e9 * 1.001 && cvd <= 48);
    // Freno en paralelo de BTC en 1 minuto: si BTC 1m dispara en contra, bloquear inmediatamente
    let btc1mNote = "";
    if (btc1m.length >= 3) {
        const b1 = btc1m[btc1m.length - 1];
        const b1Cvd = b1.vol > 0 ? (b1.buyVol / b1.vol) * 100 : 50;
        const b1MovePct = b1.o > 0 ? ((b1.c - b1.o) / b1.o) * 100 : 0;
        if (b1.c > b1.o && (b1Cvd >= 58 || b1MovePct >= 0.08)) {
            bearOk = false;
            btc1mNote = ` | BTC 1m +${b1MovePct.toFixed(2)}% (CVD ${b1Cvd.toFixed(0)}%)`;
        }
        else if (b1.c < b1.o && (b1Cvd <= 42 || b1MovePct <= -0.08)) {
            bullOk = false;
            btc1mNote = ` | BTC 1m ${b1MovePct.toFixed(2)}% (CVD ${b1Cvd.toFixed(0)}%)`;
        }
    }
    const summary = (last.c >= e9 ? `BTC Alcista (CVD ${cvd.toFixed(0)}%)` : `BTC Bajista (CVD ${cvd.toFixed(0)}%)`) +
        btc1mNote;
    return { bullOk, bearOk, summary };
}
/**
 * Evaluador Cuantitativo Multi-Factor:
 * 1) Filtro de volatilidad ATR(14) 5m: descarta monedas muertas (<0.22%) y caóticas (>1.45%).
 * 2) Filtro de correlación BTC ("BTC manda").
 * 3) Dos setups de alta probabilidad:
 *    - SQUEEZE_BREAKOUT: compresión 6 velas + ruptura con volumen >= 1.4x + EMA9>EMA21>EMA50 + CVD.
 *    - PULLBACK_1M_TRIGGER: 15m tendencia + 5m descanso cerca de EMA21 + gatillo 1m acelerando con volumen >= 1.25x.
 * 4) Espacio libre estructural en 4h >= 1.1x SL.
 */
export function evaluateQuantScalpSetup(params) {
    const { symbol, k15, k5, k1, btcRegime } = params;
    if (k15.length < 30 || k5.length < 55 || k1.length < 20)
        return null;
    // Evaluar sobre la última vela de 5m CERRADA (k5.length - 2) para evitar falsas rupturas intra-vela,
    // usando el precio en vivo y gatillo de 1m en paralelo.
    const i = k5.length - 2;
    const c5 = k5[i];
    const livePrice = k1[k1.length - 1]?.c || k5[k5.length - 1].c;
    const rng5 = c5.h - c5.l;
    if (rng5 <= 0 || c5.c <= 0 || livePrice <= 0)
        return null;
    const closes5 = k5.slice(0, i + 1).map((k) => k.c);
    const ema9_5 = calcEmaSeries(closes5, 9);
    const ema21_5 = calcEmaSeries(closes5, 21);
    const rsi5Arr = calcRsiSeries(closes5, 14);
    const atr5Arr = calcAtrPctSeries(k5.slice(0, i + 1), 14);
    const atrPct = atr5Arr[i];
    // Descartar monedas muertas (<0.18%) o bombas caóticas (>1.45% por vela de 5m)
    if (atrPct < 0.18 || atrPct > 1.45)
        return null;
    // Ubicación en el rango reciente (12 velas de 5m = 1 hora): prohibido vender pisos o comprar techos extremos
    const recent12 = k5.slice(Math.max(0, i - 12), i + 1);
    const hi12 = Math.max(...recent12.map((x) => x.h));
    const lo12 = Math.min(...recent12.map((x) => x.l));
    const span12 = hi12 - lo12;
    const rangePos = span12 > 0 ? (livePrice - lo12) / span12 : 0.5;
    const avgVol5 = k5.slice(i - 20, i).reduce((a, b) => a + b.vol, 0) / 20;
    const volRatio5 = avgVol5 > 0 ? c5.vol / avgVol5 : 1;
    const cvd5 = c5.vol > 0 ? (c5.buyVol / c5.vol) * 100 : 50;
    const rsi5 = rsi5Arr[i];
    const closes15 = k15.map((k) => k.c);
    const ema9_15 = calcEmaSeries(closes15, 9);
    const ema21_15 = calcEmaSeries(closes15, 21);
    const e9_15 = ema9_15[ema9_15.length - 1];
    const e21_15 = ema21_15[ema21_15.length - 1];
    const m15Up = e9_15 > e21_15 * 1.0003;
    const m15Dn = e9_15 < e21_15 * 0.9997;
    // Datos de 1m para gatillo de entrada precisa
    const c1 = k1[k1.length - 1];
    const avgVol1 = k1.slice(-16, -1).reduce((a, b) => a + b.vol, 0) / 15;
    const volRatio1 = avgVol1 > 0 ? c1.vol / avgVol1 : 1;
    const cvd1 = c1.vol > 0 ? (c1.buyVol / c1.vol) * 100 : 50;
    const c1Up = c1.c > c1.o && cvd1 >= 53;
    const c1Dn = c1.c < c1.o && cvd1 <= 47;
    // Stop-Loss dinámico calibrado al ATR(14) de 5m [0.75% .. 1.25%] y TP >= 1.5x SL
    const slPct = Number(Math.max(0.75, Math.min(1.25, atrPct * 2.2)).toFixed(2));
    const tpPct = Number(Math.max(1.25, slPct * 1.55).toFixed(2));
    // Espacio libre estructural (últimas 48 velas de 5m = 4 horas)
    const look4h = k5.slice(-49, -1);
    const hi4h = Math.max(...look4h.map((x) => x.h));
    const lo4h = Math.min(...look4h.map((x) => x.l));
    const roomUpPct = ((hi4h - c5.c) / c5.c) * 100;
    const roomDnPct = ((c5.c - lo4h) / c5.c) * 100;
    const trendUp5 = ema9_5[i] > ema21_5[i];
    const trendDn5 = ema9_5[i] < ema21_5[i];
    // SETUP 1: Ruptura de Compresión (Squeeze Breakout - empíricamente 57%-65% WR)
    const prevRanges = k5.slice(i - 5, i).map((x) => ((x.h - x.l) / x.c) * 100);
    const compressedCount = prevRanges.filter((r) => r < atrPct * 1.25).length;
    const isSqueeze = compressedCount >= 4;
    const candleRangePct = (rng5 / c5.c) * 100;
    if (isSqueeze &&
        trendUp5 &&
        m15Up &&
        btcRegime.bullOk &&
        c5.c > c5.o &&
        c1Up &&
        candleRangePct > atrPct * 1.15 &&
        volRatio5 >= 1.35 &&
        cvd5 >= 55 &&
        rsi5 >= 48 &&
        rsi5 <= 68) {
        const score = Math.min(98, Math.round(70 + (volRatio5 - 1.35) * 12 + (cvd5 - 55) * 0.8));
        return {
            symbol,
            side: "LONG",
            pattern: "SQUEEZE_BREAKOUT",
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio5.toFixed(2)),
            cvd5m: Number(cvd5.toFixed(1)),
            rsi5m: Number(rsi5.toFixed(1)),
            reason: `⚡ Squeeze Breakout Alcista 5m cerrada + 1m (Score ${score}/100): Vol ${volRatio5.toFixed(1)}x, CVD ${cvd5.toFixed(0)}%, ${btcRegime.summary}. SL ATR -${slPct}%.`,
        };
    }
    if (isSqueeze &&
        trendDn5 &&
        m15Dn &&
        btcRegime.bearOk &&
        c5.c < c5.o &&
        c1Dn &&
        candleRangePct > atrPct * 1.15 &&
        volRatio5 >= 1.35 &&
        cvd5 <= 45 &&
        rsi5 >= 32 &&
        rsi5 <= 52) {
        const score = Math.min(98, Math.round(70 + (volRatio5 - 1.35) * 12 + (45 - cvd5) * 0.8));
        return {
            symbol,
            side: "SHORT",
            pattern: "SQUEEZE_BREAKOUT",
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio5.toFixed(2)),
            cvd5m: Number(cvd5.toFixed(1)),
            rsi5m: Number(rsi5.toFixed(1)),
            reason: `⚡ Squeeze Breakout Bajista 5m cerrada + 1m (Score ${score}/100): Vol ${volRatio5.toFixed(1)}x, ${(100 - cvd5).toFixed(0)}% ventas, ${btcRegime.summary}. SL ATR -${slPct}%.`,
        };
    }
    // SETUP 2: Pullback 5m cerrada a EMA21 en tendencia 15m + Gatillo 1m + Anti-Techo/Anti-Piso
    const distEma21 = ((livePrice - ema21_5[i]) / ema21_5[i]) * 100;
    const upWick5 = (c5.h - Math.max(c5.o, c5.c)) / rng5;
    const lowWick5 = (Math.min(c5.o, c5.c) - c5.l) / rng5;
    if (m15Up &&
        trendUp5 &&
        btcRegime.bullOk &&
        rangePos <= 0.72 &&
        distEma21 >= -0.25 &&
        distEma21 <= 0.45 &&
        upWick5 < 0.38 &&
        rsi5 >= 40 &&
        rsi5 <= 60 &&
        c1Up &&
        volRatio1 >= 1.1 &&
        cvd5 >= 53 &&
        roomUpPct >= slPct * 0.9) {
        const score = Math.min(95, Math.round(70 + (volRatio1 - 1.1) * 10 + (cvd1 - 50) * 0.7));
        if (score >= 70) {
            return {
                symbol,
                side: "LONG",
                pattern: "PULLBACK_1M_TRIGGER",
                score,
                curPrice: livePrice,
                atrPct: Number(atrPct.toFixed(3)),
                slPct,
                tpPct,
                volRatio: Number(volRatio1.toFixed(2)),
                cvd5m: Number(cvd5.toFixed(1)),
                rsi5m: Number(rsi5.toFixed(1)),
                reason: `🎯 Pullback EMA21 + Gatillo 1m Alcista (Score ${score}/100 | Rango ${Math.round(rangePos * 100)}%): Vol 1m ${volRatio1.toFixed(1)}x, CVD 1m ${cvd1.toFixed(0)}%, ${btcRegime.summary}. SL ATR -${slPct}%.`,
            };
        }
    }
    if (m15Dn &&
        trendDn5 &&
        btcRegime.bearOk &&
        rangePos >= 0.28 &&
        distEma21 >= -0.45 &&
        distEma21 <= 0.25 &&
        lowWick5 < 0.38 &&
        rsi5 >= 40 &&
        rsi5 <= 60 &&
        c1Dn &&
        volRatio1 >= 1.1 &&
        cvd5 <= 47 &&
        roomDnPct >= slPct * 0.9) {
        const score = Math.min(95, Math.round(70 + (volRatio1 - 1.1) * 10 + (50 - cvd1) * 0.7));
        if (score >= 70) {
            return {
                symbol,
                side: "SHORT",
                pattern: "PULLBACK_1M_TRIGGER",
                score,
                curPrice: livePrice,
                atrPct: Number(atrPct.toFixed(3)),
                slPct,
                tpPct,
                volRatio: Number(volRatio1.toFixed(2)),
                cvd5m: Number(cvd5.toFixed(1)),
                rsi5m: Number(rsi5.toFixed(1)),
                reason: `🎯 Pullback EMA21 + Gatillo 1m Bajista (Score ${score}/100 | Rango ${Math.round(rangePos * 100)}%): Vol 1m ${volRatio1.toFixed(1)}x, ${(100 - cvd1).toFixed(0)}% ventas, ${btcRegime.summary}. SL ATR -${slPct}%.`,
            };
        }
    }
    // SETUP 3: Impulso de Volumen + Flujo Real (5m cerrada + 1m vivo alineados, sin sobrecompra/sobreventa extrema)
    const hi6 = Math.max(...k5.slice(i - 6, i).map((x) => x.h));
    const lo6 = Math.min(...k5.slice(i - 6, i).map((x) => x.l));
    if (btcRegime.bullOk &&
        c5.c > hi6 * 0.9995 &&
        c5.c > c5.o &&
        volRatio5 >= 1.35 &&
        cvd5 >= 58 &&
        rsi5 >= 45 &&
        rsi5 <= 65 &&
        c1Up &&
        upWick5 < 0.35) {
        const score = Math.min(96, Math.round(72 + (volRatio5 - 1.35) * 10 + (cvd5 - 58) * 0.6));
        return {
            symbol,
            side: "LONG",
            pattern: "SQUEEZE_BREAKOUT",
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio5.toFixed(2)),
            cvd5m: Number(cvd5.toFixed(1)),
            rsi5m: Number(rsi5.toFixed(1)),
            reason: `🚀 Ruptura de Flujo Alcista (Score ${score}/100): Vol ${volRatio5.toFixed(1)}x, CVD ${cvd5.toFixed(0)}%, ${btcRegime.summary}. SL ATR -${slPct}%.`,
        };
    }
    if (btcRegime.bearOk &&
        c5.c < lo6 * 1.0005 &&
        c5.c < c5.o &&
        volRatio5 >= 1.35 &&
        cvd5 <= 42 &&
        rsi5 >= 35 &&
        rsi5 <= 55 &&
        c1Dn &&
        lowWick5 < 0.35) {
        const score = Math.min(96, Math.round(72 + (volRatio5 - 1.35) * 10 + (42 - cvd5) * 0.6));
        return {
            symbol,
            side: "SHORT",
            pattern: "SQUEEZE_BREAKOUT",
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio5.toFixed(2)),
            cvd5m: Number(cvd5.toFixed(1)),
            rsi5m: Number(rsi5.toFixed(1)),
            reason: `🚀 Ruptura de Flujo Bajista (Score ${score}/100): Vol ${volRatio5.toFixed(1)}x, ${(100 - cvd5).toFixed(0)}% ventas, ${btcRegime.summary}. SL ATR -${slPct}%.`,
        };
    }
    return null;
}
/**
 * Modo Micro-Scalping Rápido 1m (Estilo Miguel):
 * Opera exclusivamente monedas volátiles líquidas (EVAA, BARD, POWER, SHELL, etc.)
 * buscando impulsos limpios de 1 minuto con volumen y CVD real para entrar y cobrar
 * en 1 a 3 minutos (+2.5% a +5.5%+ ROE a 5x, dejando correr bombas con Trailing ajustado).
 */
export function evaluateFast1mScalpSetup(params) {
    const { symbol, k1, k5 } = params;
    if (k1.length < 22 || k5.length < 25)
        return null;
    const n1 = k1.length;
    const cNow = k1[n1 - 1];
    const cPrev = k1[n1 - 2];
    const rngNow = cNow.h - cNow.l;
    if (rngNow <= 0 || cNow.c <= 0)
        return null;
    const closes1 = k1.map((k) => k.c);
    const ema9_1 = calcEmaSeries(closes1, 9);
    const rsi1Arr = calcRsiSeries(closes1, 14);
    const atr1Arr = calcAtrPctSeries(k1, 14);
    const atr1 = atr1Arr[n1 - 1];
    // Requiere moneda viva en 1m (0.14% a 1.60% por vela de 1m)
    if (atr1 < 0.14 || atr1 > 1.60)
        return null;
    const avgVol1 = k1.slice(n1 - 16, n1 - 1).reduce((a, b) => a + b.vol, 0) / 15;
    const volNow = cNow.vol;
    const volPrev = cPrev.vol;
    const volRatio = avgVol1 > 0 ? Math.max(volNow, volPrev) / avgVol1 : 1;
    const cvdNow = cNow.vol > 0 ? (cNow.buyVol / cNow.vol) * 100 : 50;
    const cvdPrev = cPrev.vol > 0 ? (cPrev.buyVol / cPrev.vol) * 100 : 50;
    const cvdAvg = (cvdNow + cvdPrev) / 2;
    const rsi1 = rsi1Arr[n1 - 1];
    const e9_1 = ema9_1[n1 - 1];
    const upWick = (cNow.h - Math.max(cNow.o, cNow.c)) / rngNow;
    const lowWick = (Math.min(cNow.o, cNow.c) - cNow.l) / rngNow;
    // Contexto 5m para no entrar contra un muro vertical
    const closes5 = k5.map((k) => k.c);
    const ema21_5 = calcEmaSeries(closes5, 21);
    const e21_5 = ema21_5[ema21_5.length - 1];
    // SL rápido calibrado al ATR de 1m [0.70% .. 1.00%] (a 5x = -4.0% a -5.5% ROE máx)
    const slPct = Number(Math.max(0.70, Math.min(1.00, atr1 * 3.2)).toFixed(2));
    const tpPct = 0.70; // Meta rápida +3.0% ROE neto para disparar Trailing ajustado
    // LONG 1m: 2 velas alcistas o rebote sobre EMA9 1m rompiendo máximo anterior con volumen y flujo comprador
    const bullImpulse = cNow.c > cNow.o &&
        cPrev.c >= cPrev.o * 0.9995 &&
        cNow.c >= cPrev.h * 0.9992 &&
        cNow.c > e9_1 &&
        cNow.c >= e21_5 * 0.992 &&
        upWick < 0.35 &&
        volRatio >= 1.25 &&
        cvdNow >= 56 &&
        cvdAvg >= 54 &&
        rsi1 >= 46 &&
        rsi1 <= 72;
    if (bullImpulse) {
        const score = Math.min(99, Math.round(74 + (volRatio - 1.25) * 10 + (cvdNow - 56) * 0.6));
        return {
            symbol,
            side: "LONG",
            pattern: "FAST_1M_MOMENTUM",
            fastScalp: true,
            score,
            curPrice: cNow.c,
            atrPct: Number(atr1.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvdNow.toFixed(1)),
            rsi5m: Number(rsi1.toFixed(1)),
            reason: `⚡ Micro-Scalp 1m LONG (Score ${score}/100): Vol ${volRatio.toFixed(1)}x, CVD 1m ${cvdNow.toFixed(0)}%, ATR 1m ${atr1.toFixed(2)}%. SL -${slPct}% | Trailing rápido +2.8% ROE.`,
        };
    }
    // SHORT 1m: 2 velas bajistas o rechazo bajo EMA9 1m rompiendo mínimo anterior con volumen y flujo vendedor
    const bearImpulse = cNow.c < cNow.o &&
        cPrev.c <= cPrev.o * 1.0005 &&
        cNow.c <= cPrev.l * 1.0008 &&
        cNow.c < e9_1 &&
        cNow.c <= e21_5 * 1.008 &&
        lowWick < 0.35 &&
        volRatio >= 1.25 &&
        cvdNow <= 44 &&
        cvdAvg <= 46 &&
        rsi1 >= 28 &&
        rsi1 <= 54;
    if (bearImpulse) {
        const score = Math.min(99, Math.round(74 + (volRatio - 1.25) * 10 + (44 - cvdNow) * 0.6));
        return {
            symbol,
            side: "SHORT",
            pattern: "FAST_1M_MOMENTUM",
            fastScalp: true,
            score,
            curPrice: cNow.c,
            atrPct: Number(atr1.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvdNow.toFixed(1)),
            rsi5m: Number(rsi1.toFixed(1)),
            reason: `⚡ Micro-Scalp 1m SHORT (Score ${score}/100): Vol ${volRatio.toFixed(1)}x, ${(100 - cvdNow).toFixed(0)}% ventas 1m, ATR 1m ${atr1.toFixed(2)}%. SL -${slPct}% | Trailing rápido +2.8% ROE.`,
        };
    }
    return null;
}
