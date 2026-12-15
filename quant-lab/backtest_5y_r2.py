"""
Ronda 2 - Laboratorio Cuantitativo 5 Años (Binance Futures reales 2021-2026).
Enfoque institucional:
- Temporalidades limpias: 4H y 1D (bajo ruido, comisiones mínimas frente al movimiento).
- Gestión de riesgo real: 2% del equity actual por operación (sizing dinámico según distancia al SL),
  con tope de apalancamiento 3x (sin Martingala, sin lotaje fijo suicida).
- Cero lookahead bias: señal en vela CERRADA i, entrada en apertura de vela i+1.
- Peor caso intra-vela: SL siempre evaluado antes que TP o actualización del Trailing Stop.
- Comisiones reales: Market (0.10% RT) y Limit (0.04% RT).
- Máximo 2 posiciones simultáneas en toda la cartera.
"""
import os
import math
import numpy as np
import pandas as pd

DATA_DIR = os.path.join(os.path.dirname(__file__), "data")
SYMBOLS = [
    "BTCUSDT",
    "ETHUSDT",
    "SOLUSDT",
    "BNBUSDT",
    "XRPUSDT",
    "DOGEUSDT",
    "AVAXUSDT",
    "LINKUSDT",
]

START_EQUITY = 10.0
RISK_PER_TRADE = 0.02   # 2% del capital por operación
MAX_LEVERAGE = 3.0      # Tope conservador 3x
MAX_OPEN = 2
FEE_MKT_RT = 0.0010     # 0.05% + 0.05%
FEE_LIM_RT = 0.0004     # 0.02% + 0.02%


def calc_ema(series: np.ndarray, period: int) -> np.ndarray:
    return pd.Series(series).ewm(span=period, adjust=False).mean().to_numpy()


def calc_atr(h: np.ndarray, l: np.ndarray, c: np.ndarray, period: int = 14) -> np.ndarray:
    prev_c = np.roll(c, 1)
    prev_c[0] = c[0]
    tr = np.maximum(h - l, np.maximum(np.abs(h - prev_c), np.abs(l - prev_c)))
    return pd.Series(tr).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()


def calc_adx(h: np.ndarray, l: np.ndarray, c: np.ndarray, period: int = 14) -> np.ndarray:
    prev_h = np.roll(h, 1)
    prev_l = np.roll(l, 1)
    prev_c = np.roll(c, 1)
    prev_h[0], prev_l[0], prev_c[0] = h[0], l[0], c[0]

    up_move = h - prev_h
    down_move = prev_l - l
    plus_dm = np.where((up_move > down_move) & (up_move > 0), up_move, 0.0)
    minus_dm = np.where((down_move > up_move) & (down_move > 0), down_move, 0.0)

    tr = np.maximum(h - l, np.maximum(np.abs(h - prev_c), np.abs(l - prev_c)))
    atr_s = pd.Series(tr).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()
    p_dm_s = pd.Series(plus_dm).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()
    m_dm_s = pd.Series(minus_dm).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()

    plus_di = np.divide(100.0 * p_dm_s, atr_s, out=np.zeros_like(atr_s), where=atr_s > 0)
    minus_di = np.divide(100.0 * m_dm_s, atr_s, out=np.zeros_like(atr_s), where=atr_s > 0)
    di_sum = plus_di + minus_di
    dx = np.divide(100.0 * np.abs(plus_di - minus_di), di_sum, out=np.zeros_like(di_sum), where=di_sum > 0)
    return pd.Series(dx).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()


def load_data():
    data = {}
    for sym in SYMBOLS:
        data[sym] = {}
        for iv in ["4h", "1d"]:
            path = os.path.join(DATA_DIR, f"{sym}_{iv}.csv")
            df = pd.read_csv(path)
            c = df["c"].to_numpy(dtype=np.float64)
            h = df["h"].to_numpy(dtype=np.float64)
            l = df["l"].to_numpy(dtype=np.float64)
            o = df["o"].to_numpy(dtype=np.float64)
            rng = np.maximum(h - l, 1e-12)

            df["ema21"] = calc_ema(c, 21)
            df["ema50"] = calc_ema(c, 50)
            df["ema55"] = calc_ema(c, 55)
            df["atr14"] = calc_atr(h, l, c, 14)
            df["adx14"] = calc_adx(h, l, c, 14)
            df["low_wick"] = (np.minimum(o, c) - l) / rng
            df["up_wick"] = (h - np.maximum(o, c)) / rng

            # Donchian 20 / 10 (strictly shifted by 1 so bar i doesn't include itself)
            df["don_hi20"] = pd.Series(h).shift(1).rolling(20).max().to_numpy()
            df["don_lo20"] = pd.Series(l).shift(1).rolling(20).min().to_numpy()
            df["don_hi10"] = pd.Series(h).shift(1).rolling(10).max().to_numpy()
            df["don_lo10"] = pd.Series(l).shift(1).rolling(10).min().to_numpy()
            data[sym][iv] = df
    return data


def build_btc_daily_bias_lookup(btc_1d: pd.DataFrame):
    close_ts = btc_1d["t"].to_numpy(dtype=np.int64) + 86_400_000
    bias = np.where(btc_1d["c"].to_numpy() > btc_1d["ema50"].to_numpy(), 1, -1)
    bias[:50] = 0

    def get_bias_array(bar_times: np.ndarray) -> np.ndarray:
        idx = np.searchsorted(close_ts, bar_times, side="right") - 1
        out = np.zeros(len(bar_times), dtype=np.int8)
        valid = idx >= 0
        out[valid] = bias[idx[valid]]
        return out

    return get_bias_array


def run_backtest_r2(name: str, data: dict, iv: str, signal_fn, get_btc_bias, fee_rt: float = FEE_MKT_RT):
    btc_df = data["BTCUSDT"][iv]
    times = btc_df["t"].to_numpy(dtype=np.int64)
    btc_bias = get_btc_bias(times)

    aligned = {}
    for sym in SYMBOLS:
        df = data[sym][iv].set_index("t").reindex(times)
        aligned[sym] = {col: df[col].to_numpy(dtype=np.float64) for col in df.columns}

    equity = START_EQUITY
    peak_eq = START_EQUITY
    max_dd = 0.0
    open_pos = {}
    trades = []

    for i in range(60, len(times) - 1):
        ts = int(times[i])
        year = pd.to_datetime(ts, unit="ms", utc=True).year

        # 1. Revisar salidas en vela i (peor caso: SL primero, luego TP, luego actualizar Trailing)
        for sym in list(open_pos.keys()):
            pos = open_pos[sym]
            a = aligned[sym]
            lo, hi = a["l"][i], a["h"][i]
            atr_v = a["atr14"][i]
            if np.isnan(lo) or np.isnan(hi) or np.isnan(atr_v):
                continue

            hit_sl = lo <= pos["sl"] if pos["side"] == 1 else hi >= pos["sl"]
            hit_tp = (
                (hi >= pos["tp"] if pos["side"] == 1 else lo <= pos["tp"])
                if pos["tp"] is not None
                else False
            )

            if hit_sl or hit_tp:
                ep = pos["sl"] if hit_sl else pos["tp"]
                pct = (ep - pos["entry"]) / pos["entry"] if pos["side"] == 1 else (pos["entry"] - ep) / pos["entry"]
                net = pos["notional"] * pct - pos["notional"] * fee_rt
                equity += net
                if equity > peak_eq:
                    peak_eq = equity
                dd = ((peak_eq - equity) / peak_eq) * 100.0 if peak_eq > 0 else 0.0
                if dd > max_dd:
                    max_dd = dd
                trades.append(
                    {
                        "sym": sym,
                        "side": "LONG" if pos["side"] == 1 else "SHORT",
                        "net": net,
                        "pct_eq": (net / (equity - net)) * 100.0 if (equity - net) > 0 else 0.0,
                        "year": year,
                        "exit_ts": ts,
                    }
                )
                del open_pos[sym]
            elif pos["trail_mult"] is not None:
                # Actualizar Trailing Stop al cierre de la vela i (solo en la dirección ganadora)
                if pos["side"] == 1:
                    pos["peak"] = max(pos["peak"], hi)
                    new_sl = pos["peak"] - pos["trail_mult"] * atr_v
                    if new_sl > pos["sl"]:
                        pos["sl"] = new_sl
                else:
                    pos["peak"] = min(pos["peak"], lo)
                    new_sl = pos["peak"] + pos["trail_mult"] * atr_v
                    if new_sl < pos["sl"]:
                        pos["sl"] = new_sl

        if len(open_pos) >= MAX_OPEN or equity <= 1.0:
            continue

        b = int(btc_bias[i])
        if b == 0:
            continue

        # 2. Escaneo de nuevas entradas sobre vela CERRADA i -> entrada en apertura de i+1
        for sym in SYMBOLS:
            if len(open_pos) >= MAX_OPEN or sym in open_pos:
                continue
            a = aligned[sym]
            nxt_o = a["o"][i + 1]
            atr_v = a["atr14"][i]
            if np.isnan(nxt_o) or np.isnan(atr_v) or atr_v <= 0 or nxt_o <= 0:
                continue
            sig = signal_fn(a, i, b)
            if sig is not None:
                side, sl_mult, tp_mult, trail_mult = sig
                sl_dist = sl_mult * atr_v
                sl_pct = sl_dist / nxt_o
                if sl_pct <= 0.002:
                    continue
                # Sizing dinámico: arriesgar exactamente 2% del equity actual, tope apalancamiento 3x
                risk_usd = equity * RISK_PER_TRADE
                notional = min(risk_usd / sl_pct, equity * MAX_LEVERAGE)
                sl = nxt_o - sl_dist if side == 1 else nxt_o + sl_dist
                tp = (
                    (nxt_o + tp_mult * atr_v if side == 1 else nxt_o - tp_mult * atr_v)
                    if tp_mult is not None
                    else None
                )
                open_pos[sym] = {
                    "side": side,
                    "entry": nxt_o,
                    "sl": sl,
                    "tp": tp,
                    "trail_mult": trail_mult,
                    "peak": nxt_o,
                    "notional": notional,
                }

    return trades, equity, max_dd


def calc_summary(trades):
    if not trades:
        return dict(n=0, wr=0, net=0, pf=0, streak=0, sharpe=0)
    wins = 0
    gw = 0.0
    gl = 0.0
    st = 0
    mst = 0
    rets = []
    for t in trades:
        n = t["net"]
        rets.append(t["pct_eq"] / 100.0)
        if n >= 0:
            wins += 1
            gw += n
            st = 0
        else:
            gl += abs(n)
            st += 1
            if st > mst:
                mst = st
    total = len(trades)
    wr = (wins / total) * 100.0
    pf = gw / gl if gl > 0 else (99.0 if gw > 0 else 0.0)
    r_arr = np.array(rets)
    sharpe = (r_arr.mean() / r_arr.std() * math.sqrt(total / 5.0)) if r_arr.std() > 0 else 0.0
    return dict(n=total, wr=wr, net=gw - gl, pf=pf, streak=mst, sharpe=sharpe)


def print_report(name: str, data: dict, iv: str, signal_fn, get_btc_bias):
    t_mkt, eq_mkt, dd_mkt = run_backtest_r2(name, data, iv, signal_fn, get_btc_bias, FEE_MKT_RT)
    t_lim, eq_lim, dd_lim = run_backtest_r2(name, data, iv, signal_fn, get_btc_bias, FEE_LIM_RT)
    sm = calc_summary(t_mkt)
    sl = calc_summary(t_lim)

    print(f"\n================ {name} ================")
    print(
        f"  5 AÑOS MARKET (0.10%): {sm['n']:4d} trades | WR {sm['wr']:5.1f}% | "
        f"Neto {sm['net']:+7.2f} (Eq ${eq_mkt:6.2f}, {(eq_mkt/START_EQUITY-1)*100:+6.1f}%) | "
        f"PF {sm['pf']:.2f} | MaxDD -{dd_mkt:5.1f}% | Racha {sm['streak']:2d}L | Sharpe {sm['sharpe']:.2f}"
    )
    print(
        f"  5 AÑOS LIMIT  (0.04%): {sl['n']:4d} trades | WR {sl['wr']:5.1f}% | "
        f"Neto {sl['net']:+7.2f} (Eq ${eq_lim:6.2f}, {(eq_lim/START_EQUITY-1)*100:+6.1f}%) | "
        f"PF {sl['pf']:.2f} | MaxDD -{dd_lim:5.1f}%"
    )
    years = sorted(set(t["year"] for t in t_mkt))
    ok_years = 0
    print("  Desglose anual (Market 0.10% / Limit 0.04%):")
    for y in years:
        ym = calc_summary([t for t in t_mkt if t["year"] == y])
        yl = calc_summary([t for t in t_lim if t["year"] == y])
        if ym["net"] > 0:
            ok_years += 1
        flag = "OK" if ym["net"] > 0 else "NO"
        print(
            f"    {y}: {ym['n']:4d} trades | WR {ym['wr']:5.1f}% | "
            f"MKT {ym['net']:+6.2f} (PF {ym['pf']:.2f}) | LIM {yl['net']:+6.2f} (PF {yl['pf']:.2f}) [{flag}]"
        )
    print(f"  --> Años positivos (Market): {ok_years}/{len(years)}")


def main():
    data = load_data()
    get_btc_bias = build_btc_daily_bias_lookup(data["BTCUSDT"]["1d"])

    # H) 4H Trend-Following + ADX >= 20 + Pullback EMA21 + Trailing Stop ATR (3.0x)
    def strat_h(a, i, b):
        if a["adx14"][i] < 20:
            return None
        if b == 1 and a["c"][i] > a["ema50"][i] and a["l"][i] <= a["ema21"][i] * 1.003 and a["c"][i] > a["ema21"][i] and a["low_wick"][i] >= 0.30:
            return (1, 1.8, None, 3.0)
        if b == -1 and a["c"][i] < a["ema50"][i] and a["h"][i] >= a["ema21"][i] * 0.997 and a["c"][i] < a["ema21"][i] and a["up_wick"][i] >= 0.30:
            return (-1, 1.8, None, 3.0)
        return None

    # I) 1D Donchian(20) Breakout + Trailing Stop ATR (2.5x) a favor de BTC 1D
    def strat_i(a, i, b):
        if np.isnan(a["don_hi20"][i]) or np.isnan(a["don_lo20"][i]):
            return None
        if b == 1 and a["c"][i] > a["don_hi20"][i]:
            return (1, 2.0, None, 2.5)
        if b == -1 and a["c"][i] < a["don_lo20"][i]:
            return (-1, 2.0, None, 2.5)
        return None

    # J) 4H Cruce EMA(21/55) + ADX >= 22 + BTC 1D + Trailing Stop ATR (3.0x)
    def strat_j(a, i, b):
        if a["adx14"][i] < 22:
            return None
        if b == 1 and a["ema21"][i] > a["ema55"][i] and a["ema21"][i - 1] <= a["ema55"][i - 1]:
            return (1, 2.0, None, 3.0)
        if b == -1 and a["ema21"][i] < a["ema55"][i] and a["ema21"][i - 1] >= a["ema55"][i - 1]:
            return (-1, 2.0, None, 3.0)
        return None

    # K) 4H Estrategia E mejorada (ADX >= 18 + Pullback EMA21 + Mecha >= 35% + RR 1:2.5 + 2% riesgo)
    def strat_k(a, i, b):
        if a["adx14"][i] < 18:
            return None
        if b == 1 and a["c"][i] > a["ema50"][i] and a["l"][i] <= a["ema21"][i] * 1.002 and a["c"][i] > a["ema21"][i] and a["low_wick"][i] >= 0.35:
            return (1, 1.5, 3.75, None)
        if b == -1 and a["c"][i] < a["ema50"][i] and a["h"][i] >= a["ema21"][i] * 0.998 and a["c"][i] < a["ema21"][i] and a["up_wick"][i] >= 0.35:
            return (-1, 1.5, 3.75, None)
        return None

    print_report("H) 4H Trend + ADX>=20 + Pullback EMA21 + Trailing 3xATR (Riesgo 2%)", data, "4h", strat_h, get_btc_bias)
    print_report("I) 1D Donchian(20) Breakout + Trailing 2.5xATR (Riesgo 2%)", data, "1d", strat_i, get_btc_bias)
    print_report("J) 4H Cruce EMA21/55 + ADX>=22 + Trailing 3xATR (Riesgo 2%)", data, "4h", strat_j, get_btc_bias)
    print_report("K) 4H E-Mejorada (ADX>=18 + Mecha>=35% + RR 1:2.5, Riesgo 2%)", data, "4h", strat_k, get_btc_bias)


if __name__ == "__main__":
    main()
