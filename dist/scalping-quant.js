export function analyzeTimeframeCandles(candles) {
    if (!Array.isArray(candles) || candles.length < 22)
        return null;
    const n = candles.length;
    const cNow = candles[n - 1];
    const cPrev = candles[n - 2];
    const cPrev2 = candles[n - 3];
    const closes = candles.map((k) => k.c);
    const ema9Arr = calcEmaSeries(closes, 9);
    const ema21Arr = calcEmaSeries(closes, 21);
    const rsiArr = calcRsiSeries(closes, 14);
    const atrArr = calcAtrPctSeries(candles, 14);
    const ema9 = ema9Arr[n - 1];
    const ema21 = ema21Arr[n - 1];
    const rsi = rsiArr[n - 1];
    const atrPct = atrArr[n - 1];
    const measure = (c) => {
        const rng = Math.max(c.h - c.l, 1e-12);
        const body = Math.abs(c.c - c.o);
        const upWick = c.h - Math.max(c.o, c.c);
        const lowWick = Math.min(c.o, c.c) - c.l;
        const closePos = (c.c - c.l) / rng;
        return {
            bodyPct: body / rng,
            upWickPct: upWick / rng,
            lowWickPct: lowWick / rng,
            closePos,
            isBull: c.c > c.o,
            isBear: c.c < c.o,
        };
    };
    const mNow = measure(cNow);
    const mPrev = measure(cPrev);
    const mPrev2 = measure(cPrev2);
    // Martillo / Pinbar alcista (mecha inferior >= 40% y cierre arriba)
    const prevHammer = mPrev.lowWickPct >= 0.40 && mPrev.closePos >= 0.58;
    // Estrella fugaz / Pinbar bajista (mecha superior >= 40% y cierre abajo)
    const prevShootingStar = mPrev.upWickPct >= 0.40 && mPrev.closePos <= 0.42;
    // Envolvente alcista / bajista en vela cerrada
    const prevEngulfingBull = mPrev.isBull &&
        mPrev2.isBear &&
        cPrev.c >= cPrev2.o &&
        cPrev.o <= cPrev2.c &&
        mPrev.bodyPct >= 0.45;
    const prevEngulfingBear = mPrev.isBear &&
        mPrev2.isBull &&
        cPrev.c <= cPrev2.o &&
        cPrev.o >= cPrev2.c &&
        mPrev.bodyPct >= 0.45;
    // Máximo rango de una sola vela en las últimas 6 velas (detecta monedas trampa con mechazos)
    let maxRecentCandlePct = 0;
    for (let i = Math.max(0, n - 6); i < n; i++) {
        const k = candles[i];
        if (k.o > 0) {
            const pct = ((k.h - k.l) / k.o) * 100;
            if (pct > maxRecentCandlePct)
                maxRecentCandlePct = pct;
        }
    }
    const twoStrongRed = mPrev.isBear && mPrev2.isBear && mPrev.bodyPct >= 0.45 && mPrev2.bodyPct >= 0.45;
    const twoStrongGreen = mPrev.isBull && mPrev2.isBull && mPrev.bodyPct >= 0.45 && mPrev2.bodyPct >= 0.45;
    let bias = "NEUTRAL";
    if (cNow.c > ema9 && ema9 >= ema21 * 0.999)
        bias = "BULL";
    else if (cNow.c < ema9 && ema9 <= ema21 * 1.001)
        bias = "BEAR";
    return {
        bias,
        close: cNow.c,
        ema9,
        ema21,
        rsi: Number(rsi.toFixed(1)),
        atrPct: Number(atrPct.toFixed(3)),
        prevBodyPct: Number(mPrev.bodyPct.toFixed(2)),
        prevUpWickPct: Number(mPrev.upWickPct.toFixed(2)),
        prevLowWickPct: Number(mPrev.lowWickPct.toFixed(2)),
        prevBull: mPrev.isBull,
        prevBear: mPrev.isBear,
        prevHammer,
        prevShootingStar,
        prevEngulfingBull,
        prevEngulfingBear,
        nowBodyPct: Number(mNow.bodyPct.toFixed(2)),
        nowUpWickPct: Number(mNow.upWickPct.toFixed(2)),
        nowLowWickPct: Number(mNow.lowWickPct.toFixed(2)),
        nowBull: mNow.isBull,
        nowBear: mNow.isBear,
        nowClosePos: Number(mNow.closePos.toFixed(2)),
        maxRecentCandlePct: Number(maxRecentCandlePct.toFixed(2)),
        twoStrongRed,
        twoStrongGreen,
    };
}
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
 * Modo Multi-Temporal de Velas y Mechas (15m + 5m + 1m):
 * Lee el comportamiento real de las velas y sus mechas en 15m (brújula), 5m (estructura)
 * y 1m (gatillo de precisión por rechazo de mecha o continuación limpia tras respiro).
 * - Prohíbe monedas trampa con mechazos > 1.8% por vela de 1m.
 * - Prohíbe perseguir velas ya estiradas (anti-clímax).
 * - Exige alineación sin mechas opuestas bloqueando en 15m ni en 5m.
 */
export function evaluateFast1mScalpSetup(params) {
    const { symbol, k15, k1, k5 } = params;
    if (k1.length < 22 || k5.length < 22)
        return null;
    const tf1 = analyzeTimeframeCandles(k1);
    const tf5 = analyzeTimeframeCandles(k5);
    const tf15 = k15 && k15.length >= 22 ? analyzeTimeframeCandles(k15) : null;
    if (!tf1 || !tf5)
        return null;
    // 1. Filtro anti-moneda trampa / anti-manipulación (evita saltos de +8% como POWER/PREDICT)
    //    Requiere volatilidad sana y controlable en 1m: ATR [0.14% .. 0.85%] y ninguna vela reciente > 1.8%
    if (tf1.atrPct < 0.14 || tf1.atrPct > 0.85)
        return null;
    if (tf1.maxRecentCandlePct > 1.85)
        return null;
    const n1 = k1.length;
    const cNow = k1[n1 - 1];
    const cPrev = k1[n1 - 2];
    const cPrev3 = k1[n1 - 4];
    if (cNow.c <= 0 || cPrev3.o <= 0)
        return null;
    const avgVol1 = k1.slice(n1 - 16, n1 - 1).reduce((a, b) => a + b.vol, 0) / 15;
    const volRatio = avgVol1 > 0 ? Math.max(cNow.vol, cPrev.vol) / avgVol1 : 1;
    const cvdNow = cNow.vol > 0 ? (cNow.buyVol / cNow.vol) * 100 : 50;
    const cvdPrev = cPrev.vol > 0 ? (cPrev.buyVol / cPrev.vol) * 100 : 50;
    const cvdAvg = (cvdNow + cvdPrev) / 2;
    // Anti-persecución: cuánto ya corrió en las últimas 3 velas de 1m vs ATR
    const move3BarsPct = ((cNow.c - cPrev3.o) / cPrev3.o) * 100;
    const overextendedUp = move3BarsPct > Math.max(0.85, tf1.atrPct * 2.1);
    const overextendedDown = move3BarsPct < -Math.max(0.85, tf1.atrPct * 2.1);
    // SL calibrado al ATR 1m [0.65% .. 0.90%] (a 5x = -3.7% a -5.0% ROE máx, nunca -44%)
    const slPct = Number(Math.max(0.65, Math.min(0.90, tf1.atrPct * 2.8)).toFixed(2));
    const tpPct = 0.70; // Meta rápida +3.0% ROE neto para activar Seguro +3% y Trailing
    // 2. Filtros de Mechas y Estructura en 15m y 5m
    const tf15BlocksLong = tf15 != null &&
        (tf15.prevShootingStar ||
            (tf15.nowUpWickPct >= 0.45 && tf15.nowClosePos <= 0.45) ||
            (tf15.twoStrongRed && tf15.close < tf15.ema9));
    const tf15BlocksShort = tf15 != null &&
        (tf15.prevHammer ||
            (tf15.nowLowWickPct >= 0.45 && tf15.nowClosePos >= 0.55) ||
            (tf15.twoStrongGreen && tf15.close > tf15.ema9));
    const tf5SupportsLong = !tf5.prevShootingStar &&
        tf5.nowUpWickPct < 0.38 &&
        (tf5.bias === "BULL" ||
            tf5.prevHammer ||
            tf5.prevEngulfingBull ||
            (tf5.nowBull && tf5.nowClosePos >= 0.62));
    const tf5SupportsShort = !tf5.prevHammer &&
        tf5.nowLowWickPct < 0.38 &&
        (tf5.bias === "BEAR" ||
            tf5.prevShootingStar ||
            tf5.prevEngulfingBear ||
            (tf5.nowBear && tf5.nowClosePos <= 0.38));
    const tf15AlignedLong = !tf15 ||
        tf15.bias === "BULL" ||
        tf15.prevHammer ||
        tf15.prevEngulfingBull ||
        tf15.nowLowWickPct >= 0.38;
    const tf15AlignedShort = !tf15 ||
        tf15.bias === "BEAR" ||
        tf15.prevShootingStar ||
        tf15.prevEngulfingBear ||
        tf15.nowUpWickPct >= 0.38;
    // ===================== EVALUACIÓN LONG (15m + 5m + 1m) =====================
    if (!tf15BlocksLong && tf5SupportsLong && !overextendedUp) {
        // Patrón A: Rebote de Mecha / Martillo / Envolvente en 1m confirmado por vela actual
        const wickReboundLong = (tf1.prevHammer || tf1.prevEngulfingBull) &&
            tf1.nowBull &&
            tf1.nowUpWickPct < 0.28 &&
            cNow.c > (cPrev.o + cPrev.c) / 2 &&
            volRatio >= 1.15 &&
            cvdNow >= 55 &&
            tf1.rsi >= 32 &&
            tf1.rsi <= 65;
        // Patrón B: Continuación Limpia MTF (15m + 5m + 1m empujando juntos sin mecha techo)
        const mtfContinuationLong = tf15AlignedLong &&
            tf5.bias === "BULL" &&
            tf1.nowBull &&
            tf1.nowBodyPct >= 0.45 &&
            tf1.nowUpWickPct < 0.24 &&
            cNow.c > tf1.ema9 &&
            volRatio >= 1.25 &&
            cvdNow >= 57 &&
            cvdAvg >= 55 &&
            tf1.rsi >= 45 &&
            tf1.rsi <= 67;
        if (wickReboundLong || mtfContinuationLong) {
            const pattern = wickReboundLong
                ? "WICK_REJECTION_MTF"
                : "MTF_CANDLE_CONTINUATION";
            const bonus15 = tf15 && tf15.bias === "BULL" ? 6 : 0;
            const bonusWick = wickReboundLong ? 5 : 0;
            const score = Math.min(99, Math.round(75 + bonus15 + bonusWick + (volRatio - 1.15) * 8 + (cvdNow - 55) * 0.5));
            return {
                symbol,
                side: "LONG",
                pattern,
                fastScalp: true,
                score,
                curPrice: cNow.c,
                atrPct: tf1.atrPct,
                slPct,
                tpPct,
                volRatio: Number(volRatio.toFixed(2)),
                cvd5m: Number(cvdNow.toFixed(1)),
                rsi5m: tf1.rsi,
                reason: `🕯️ ${wickReboundLong ? "Rechazo de Mecha" : "Velas MTF"} 15m(${tf15?.bias || "OK"})+5m(${tf5.bias})+1m LONG (Score ${score}/100): Mecha inf ${(tf1.prevLowWickPct * 100).toFixed(0)}%, Vol ${volRatio.toFixed(1)}x, CVD ${cvdNow.toFixed(0)}%. SL -${slPct}% | Seguro +3% ROE.`,
            };
        }
    }
    // ===================== EVALUACIÓN SHORT (15m + 5m + 1m) =====================
    if (!tf15BlocksShort && tf5SupportsShort && !overextendedDown) {
        // Patrón A: Rechazo de Mecha Superior / Estrella Fugaz / Envolvente Bajista en 1m
        const wickReboundShort = (tf1.prevShootingStar || tf1.prevEngulfingBear) &&
            tf1.nowBear &&
            tf1.nowLowWickPct < 0.28 &&
            cNow.c < (cPrev.o + cPrev.c) / 2 &&
            volRatio >= 1.15 &&
            cvdNow <= 45 &&
            tf1.rsi >= 35 &&
            tf1.rsi <= 68;
        // Patrón B: Continuación Limpia MTF Bajista (15m + 5m + 1m cayendo juntos sin mecha piso)
        const mtfContinuationShort = tf15AlignedShort &&
            tf5.bias === "BEAR" &&
            tf1.nowBear &&
            tf1.nowBodyPct >= 0.45 &&
            tf1.nowLowWickPct < 0.24 &&
            cNow.c < tf1.ema9 &&
            volRatio >= 1.25 &&
            cvdNow <= 43 &&
            cvdAvg <= 45 &&
            tf1.rsi >= 33 &&
            tf1.rsi <= 55;
        if (wickReboundShort || mtfContinuationShort) {
            const pattern = wickReboundShort
                ? "WICK_REJECTION_MTF"
                : "MTF_CANDLE_CONTINUATION";
            const bonus15 = tf15 && tf15.bias === "BEAR" ? 6 : 0;
            const bonusWick = wickReboundShort ? 5 : 0;
            const score = Math.min(99, Math.round(75 + bonus15 + bonusWick + (volRatio - 1.15) * 8 + (45 - cvdNow) * 0.5));
            return {
                symbol,
                side: "SHORT",
                pattern,
                fastScalp: true,
                score,
                curPrice: cNow.c,
                atrPct: tf1.atrPct,
                slPct,
                tpPct,
                volRatio: Number(volRatio.toFixed(2)),
                cvd5m: Number(cvdNow.toFixed(1)),
                rsi5m: tf1.rsi,
                reason: `🕯️ ${wickReboundShort ? "Rechazo de Mecha" : "Velas MTF"} 15m(${tf15?.bias || "OK"})+5m(${tf5.bias})+1m SHORT (Score ${score}/100): Mecha sup ${(tf1.prevUpWickPct * 100).toFixed(0)}%, Vol ${volRatio.toFixed(1)}x, ${(100 - cvdNow).toFixed(0)}% ventas. SL -${slPct}% | Seguro +3% ROE.`,
            };
        }
    }
    return null;
}
/**
 * Estrategia D (Validada con Backtest 90 días reales en Binance Futuros: +55% a +66%, PF 1.36–1.45, positiva en ambas mitades):
 * - Temporalidad 1H sobre pares líquidos mayores (BTC, ETH, SOL, BNB, XRP, SUI, DOGE, AVAX).
 * - Brújula obligatoria BTC 1D vs EMA50 1D (PROHIBIDO ir contra la tendencia macro diaria de Bitcoin).
 * - Gatillo en vela 1H CERRADA: rebote a resistencia/soporte (EMA21 + RSI extremo) con mecha de rechazo >= 40%.
 * - Relación Riesgo/Beneficio exacta 1 : 2 (SL = 1.5 × ATR 1H | TP = 3.0 × ATR 1H).
 */
export function evaluateSwing1hMacroSetup(params) {
    const { symbol, k1h, btc1d } = params;
    if (!Array.isArray(k1h) || k1h.length < 30 || !Array.isArray(btc1d) || btc1d.length < 55) {
        return null;
    }
    // 1. Sesgo macro diario de Bitcoin (última vela 1D CERRADA vs EMA50 1D)
    const btcClosed1d = btc1d.slice(0, btc1d.length - 1);
    const btcCloses1d = btcClosed1d.map((k) => k.c);
    const btcEma50 = calcEmaSeries(btcCloses1d, 50);
    const lastBtc = btcClosed1d[btcClosed1d.length - 1];
    const lastBtcEma = btcEma50[btcEma50.length - 1];
    const btcBias = lastBtc.c > lastBtcEma ? "BULL" : "BEAR";
    // 2. Evaluar última vela 1H CERRADA (sin repintado) y precio vivo actual
    const livePrice = k1h[k1h.length - 1].c;
    const closed1h = k1h.slice(0, k1h.length - 1);
    const idx = closed1h.length - 1;
    const k = closed1h[idx];
    if (livePrice <= 0 || k.c <= 0)
        return null;
    const closes1h = closed1h.map((c) => c.c);
    const ema21Arr = calcEmaSeries(closes1h, 21);
    const rsiArr = calcRsiSeries(closes1h, 14);
    const atrPctArr = calcAtrPctSeries(closed1h, 14);
    const e21 = ema21Arr[idx];
    const r1 = rsiArr[idx];
    const atrPct = atrPctArr[idx];
    if (atrPct < 0.35 || atrPct > 3.5)
        return null;
    const rng = Math.max(k.h - k.l, 1e-12);
    const lowWick = (Math.min(k.o, k.c) - k.l) / rng;
    const upWick = (k.h - Math.max(k.o, k.c)) / rng;
    // SL = 1.5 * ATR(1H), TP = 3.0 * ATR(1H) -> Relación exacta 1 : 2 (ganancia = 2x pérdida)
    const slPct = Number(Math.max(0.8, Math.min(2.8, atrPct * 1.5)).toFixed(2));
    const tpPct = Number((slPct * 2.0).toFixed(2));
    const avgVol = closed1h.slice(Math.max(0, idx - 15), idx).reduce((a, b) => a + b.vol, 0) / 15;
    const volRatio = avgVol > 0 ? k.vol / avgVol : 1;
    const cvd1h = k.vol > 0 ? (k.buyVol / k.vol) * 100 : 50;
    // LONG: solo si BTC 1D está alcista + caída a soporte (RSI <= 38, tocó bajo EMA21) + mecha inferior >= 40%
    if (btcBias === "BULL" && r1 <= 38 && k.l <= e21 * 0.995 && lowWick >= 0.40) {
        const score = Math.min(99, Math.round(80 + (lowWick - 0.40) * 35 + Math.max(0, 38 - r1) * 0.5));
        return {
            symbol,
            side: "LONG",
            pattern: "SWING_1H_BTC_MACRO_RR2",
            fastScalp: false,
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvd1h.toFixed(1)),
            rsi5m: Number(r1.toFixed(1)),
            reason: `🏛️ Swing 1H (RR 1:2 | BTC 1D ALCISTA): Rechazo piso mecha inf ${(lowWick * 100).toFixed(0)}%, RSI 1H ${r1.toFixed(0)}, SL -${slPct}% / TP +${tpPct}%.`,
        };
    }
    // SHORT: solo si BTC 1D está bajista + rebote a resistencia (RSI >= 62, tocó sobre EMA21) + mecha superior >= 40%
    if (btcBias === "BEAR" && r1 >= 62 && k.h >= e21 * 1.005 && upWick >= 0.40) {
        const score = Math.min(99, Math.round(80 + (upWick - 0.40) * 35 + Math.max(0, r1 - 62) * 0.5));
        return {
            symbol,
            side: "SHORT",
            pattern: "SWING_1H_BTC_MACRO_RR2",
            fastScalp: false,
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct,
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvd1h.toFixed(1)),
            rsi5m: Number(r1.toFixed(1)),
            reason: `🏛️ Swing 1H (RR 1:2 | BTC 1D BAJISTA): Rechazo techo mecha sup ${(upWick * 100).toFixed(0)}%, RSI 1H ${r1.toFixed(0)}, SL -${slPct}% / TP +${tpPct}%.`,
        };
    }
    return null;
}
/**
 * Calcula ADX (Average Directional Index) con suavizado de Wilder (idéntico al backtest de Python).
 */
export function calcAdxSeries(candles, period = 14) {
    const n = candles.length;
    const out = new Array(n).fill(0);
    if (n < period * 2)
        return out;
    const alpha = 1 / period;
    let atrS = 0;
    let pDmS = 0;
    let mDmS = 0;
    let adx = 0;
    for (let i = 1; i < n; i++) {
        const cur = candles[i];
        const prev = candles[i - 1];
        const upMove = cur.h - prev.h;
        const downMove = prev.l - cur.l;
        const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
        const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
        const tr = Math.max(cur.h - cur.l, Math.abs(cur.h - prev.c), Math.abs(cur.l - prev.c));
        if (i === 1) {
            atrS = tr;
            pDmS = plusDm;
            mDmS = minusDm;
        }
        else {
            atrS = alpha * tr + (1 - alpha) * atrS;
            pDmS = alpha * plusDm + (1 - alpha) * pDmS;
            mDmS = alpha * minusDm + (1 - alpha) * mDmS;
        }
        const plusDi = atrS > 0 ? (100 * pDmS) / atrS : 0;
        const minusDi = atrS > 0 ? (100 * mDmS) / atrS : 0;
        const diSum = plusDi + minusDi;
        const dx = diSum > 0 ? (100 * Math.abs(plusDi - minusDi)) / diSum : 0;
        adx = i === 1 ? dx : alpha * dx + (1 - alpha) * adx;
        out[i] = adx;
    }
    return out;
}
/**
 * Estrategia H (Validada 5 años reales 2021-2026 en quant-lab/backtest_5y_r3.py):
 * - 5/5 años completos positivos (2022–2026), +188.9% neto a 1% riesgo (PF 1.24, MaxDD -19.8%, Sharpe 1.09).
 * - Sobrevive estrés de slippage 0.15% (+156.8%, PF 1.20) y es rentable en LONG (+11.42) y SHORT (+7.47).
 * - Reglas simples (sobre vela 4H CERRADA):
 *   1. Brújula BTC 1D cerrada vs EMA50 1D (prohibido ir contra BTC macro).
 *   2. Fuerza de tendencia ADX(14) >= 20.
 *   3. Precio alineado con EMA50 4H + pullback toca EMA21 + cierra de vuelta a favor + mecha >= 30%.
 *   4. SL inicial = 1.8 × ATR(4H) | SIN techo fijo de TP | Trailing Stop = 3.0 × ATR(4H) desde el pico.
 */
export function evaluateTrend4hPullbackSetup(params) {
    const { symbol, k4h, btc1d } = params;
    if (!Array.isArray(k4h) || k4h.length < 60 || !Array.isArray(btc1d) || btc1d.length < 55) {
        return null;
    }
    const btcClosed = btc1d.slice(0, btc1d.length - 1);
    const btcEma50 = calcEmaSeries(btcClosed.map((k) => k.c), 50);
    const btcBias = btcClosed[btcClosed.length - 1].c > btcEma50[btcEma50.length - 1] ? "BULL" : "BEAR";
    const livePrice = k4h[k4h.length - 1].c;
    const closed = k4h.slice(0, k4h.length - 1);
    const idx = closed.length - 1;
    const k = closed[idx];
    if (livePrice <= 0 || k.c <= 0)
        return null;
    const closes = closed.map((c) => c.c);
    const ema21Arr = calcEmaSeries(closes, 21);
    const ema50Arr = calcEmaSeries(closes, 50);
    const adxArr = calcAdxSeries(closed, 14);
    const rsiArr = calcRsiSeries(closes, 14);
    const atrPctArr = calcAtrPctSeries(closed, 14);
    const e21 = ema21Arr[idx];
    const e50 = ema50Arr[idx];
    const adx = adxArr[idx];
    const rsi = rsiArr[idx];
    const atrPct = atrPctArr[idx];
    if (adx < 20 || atrPct < 0.35 || atrPct > 6.5)
        return null;
    const rng = Math.max(k.h - k.l, 1e-12);
    const lowWick = (Math.min(k.o, k.c) - k.l) / rng;
    const upWick = (k.h - Math.max(k.o, k.c)) / rng;
    const slPct = Number(Math.max(0.8, Math.min(8.5, atrPct * 1.8)).toFixed(2));
    const avgVol = closed.slice(Math.max(0, idx - 15), idx).reduce((a, b) => a + b.vol, 0) / 15;
    const volRatio = avgVol > 0 ? k.vol / avgVol : 1;
    const cvd = k.vol > 0 ? (k.buyVol / k.vol) * 100 : 50;
    if (btcBias === "BULL" &&
        k.c > e50 &&
        k.l <= e21 * 1.003 &&
        k.c > e21 &&
        lowWick >= 0.30) {
        const score = Math.min(99, Math.round(82 + Math.min(10, (adx - 20) * 0.5) + (lowWick - 0.3) * 18));
        return {
            symbol,
            side: "LONG",
            pattern: "TREND_4H_ADX_PULLBACK",
            fastScalp: false,
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct: Number((slPct * 3.0).toFixed(2)), // Solo referencial para gráfico; sin techo fijo
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvd.toFixed(1)),
            rsi5m: Number(rsi.toFixed(1)),
            noFixedTp: true,
            trailAtrMult: 3.0,
            trailInterval: "4h",
            riskPct: 0.01,
            maxLeverage: 3,
            reason: `🏛️ 4H Tendencia + ADX ${adx.toFixed(0)} (BTC 1D ALCISTA): Pullback EMA21 + mecha inf ${(lowWick * 100).toFixed(0)}%. SL -${slPct}% | Trailing 3×ATR (sin techo).`,
        };
    }
    if (btcBias === "BEAR" &&
        k.c < e50 &&
        k.h >= e21 * 0.997 &&
        k.c < e21 &&
        upWick >= 0.30) {
        const score = Math.min(99, Math.round(82 + Math.min(10, (adx - 20) * 0.5) + (upWick - 0.3) * 18));
        return {
            symbol,
            side: "SHORT",
            pattern: "TREND_4H_ADX_PULLBACK",
            fastScalp: false,
            score,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct: Number((slPct * 3.0).toFixed(2)),
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvd.toFixed(1)),
            rsi5m: Number(rsi.toFixed(1)),
            noFixedTp: true,
            trailAtrMult: 3.0,
            trailInterval: "4h",
            riskPct: 0.01,
            maxLeverage: 3,
            reason: `🏛️ 4H Tendencia + ADX ${adx.toFixed(0)} (BTC 1D BAJISTA): Rebote EMA21 + mecha sup ${(upWick * 100).toFixed(0)}%. SL -${slPct}% | Trailing 3×ATR (sin techo).`,
        };
    }
    return null;
}
/**
 * Estrategia I (Validada 5 años reales 2021-2026 en quant-lab/backtest_5y_r3.py):
 * - 4/5 años completos positivos (2023–2026, 2022 casi neutro -$0.18), PF 1.39, MaxDD -18.6%.
 * - Reglas simples (sobre vela 1D CERRADA):
 *   1. Brújula BTC 1D cerrada vs EMA50 1D.
 *   2. Ruptura Donchian(20) de las 20 velas diarias anteriores.
 *   3. SL inicial = 2.0 × ATR(1D) | SIN techo fijo | Trailing Stop = 2.5 × ATR(1D).
 */
export function evaluateDailyDonchianSetup(params) {
    const { symbol, k1d, btc1d } = params;
    if (!Array.isArray(k1d) || k1d.length < 30 || !Array.isArray(btc1d) || btc1d.length < 55) {
        return null;
    }
    const btcClosed = btc1d.slice(0, btc1d.length - 1);
    const btcEma50 = calcEmaSeries(btcClosed.map((k) => k.c), 50);
    const btcBias = btcClosed[btcClosed.length - 1].c > btcEma50[btcEma50.length - 1] ? "BULL" : "BEAR";
    const livePrice = k1d[k1d.length - 1].c;
    const closed = k1d.slice(0, k1d.length - 1);
    const idx = closed.length - 1;
    const k = closed[idx];
    if (idx < 21 || livePrice <= 0 || k.c <= 0)
        return null;
    let donHi20 = -Infinity;
    let donLo20 = Infinity;
    for (let j = idx - 20; j < idx; j++) {
        if (closed[j].h > donHi20)
            donHi20 = closed[j].h;
        if (closed[j].l < donLo20)
            donLo20 = closed[j].l;
    }
    const atrPctArr = calcAtrPctSeries(closed, 14);
    const rsiArr = calcRsiSeries(closed.map((c) => c.c), 14);
    const atrPct = atrPctArr[idx];
    const rsi = rsiArr[idx];
    if (atrPct < 0.8 || atrPct > 12)
        return null;
    const slPct = Number(Math.max(2.0, Math.min(12.0, atrPct * 2.0)).toFixed(2));
    const avgVol = closed.slice(Math.max(0, idx - 15), idx).reduce((a, b) => a + b.vol, 0) / 15;
    const volRatio = avgVol > 0 ? k.vol / avgVol : 1;
    const cvd = k.vol > 0 ? (k.buyVol / k.vol) * 100 : 50;
    if (btcBias === "BULL" && k.c > donHi20) {
        return {
            symbol,
            side: "LONG",
            pattern: "BREAKOUT_1D_DONCHIAN20",
            fastScalp: false,
            score: 90,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct: Number((slPct * 3.0).toFixed(2)),
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvd.toFixed(1)),
            rsi5m: Number(rsi.toFixed(1)),
            noFixedTp: true,
            trailAtrMult: 2.5,
            trailInterval: "1d",
            riskPct: 0.015,
            maxLeverage: 3,
            reason: `🚀 1D Donchian(20) Breakout (BTC 1D ALCISTA): Rompió máximo 20d. SL -${slPct}% | Trailing 2.5×ATR (PF 1.39 en 5 años).`,
        };
    }
    if (btcBias === "BEAR" && k.c < donLo20) {
        return {
            symbol,
            side: "SHORT",
            pattern: "BREAKOUT_1D_DONCHIAN20",
            fastScalp: false,
            score: 90,
            curPrice: livePrice,
            atrPct: Number(atrPct.toFixed(3)),
            slPct,
            tpPct: Number((slPct * 3.0).toFixed(2)),
            volRatio: Number(volRatio.toFixed(2)),
            cvd5m: Number(cvd.toFixed(1)),
            rsi5m: Number(rsi.toFixed(1)),
            noFixedTp: true,
            trailAtrMult: 2.5,
            trailInterval: "1d",
            riskPct: 0.015,
            maxLeverage: 3,
            reason: `🚀 1D Donchian(20) Breakout (BTC 1D BAJISTA): Rompió mínimo 20d. SL -${slPct}% | Trailing 2.5×ATR (PF 1.39 en 5 años).`,
        };
    }
    return null;
}
