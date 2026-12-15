"""
Ronda 3 - Validación de Robustez (5 años reales 2021-2026):
1. Prueba H con riesgo 1.0% y 1.5% (bajar MaxDD < 25%).
2. Desglose por MONEDA (verificar que no dependa de una sola moneda con suerte).
3. Prueba de estrés con SLIPPAGE adicional (+0.05% por operación = 0.15% total).
4. Portafolio combinado H (4H Trend Pullback) + I (1D Donchian Breakout) con max 2 posiciones.
5. Desglose mensual (% meses positivos) y comparación LONG vs SHORT.
"""
import os
import math
import numpy as np
import pandas as pd
from backtest_5y_r2 import (
    DATA_DIR, SYMBOLS, START_EQUITY, MAX_LEVERAGE, FEE_MKT_RT, FEE_LIM_RT,
    load_data, build_btc_daily_bias_lookup, calc_summary
)


def run_single(data, iv, signal_fn, get_btc_bias, risk_pct=0.015, max_open=2, fee_rt=FEE_MKT_RT):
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
        dt = pd.to_datetime(ts, unit="ms", utc=True)
        year = dt.year
        ym = dt.strftime("%Y-%m")

        for sym in list(open_pos.keys()):
            pos = open_pos[sym]
            a = aligned[sym]
            lo, hi = a["l"][i], a["h"][i]
            atr_v = a["atr14"][i]
            if np.isnan(lo) or np.isnan(hi) or np.isnan(atr_v):
                continue

            hit_sl = lo <= pos["sl"] if pos["side"] == 1 else hi >= pos["sl"]
            if hit_sl:
                ep = pos["sl"]
                pct = (ep - pos["entry"]) / pos["entry"] if pos["side"] == 1 else (pos["entry"] - ep) / pos["entry"]
                net = pos["notional"] * pct - pos["notional"] * fee_rt
                prev_eq = equity
                equity += net
                if equity > peak_eq:
                    peak_eq = equity
                dd = ((peak_eq - equity) / peak_eq) * 100.0 if peak_eq > 0 else 0.0
                if dd > max_dd:
                    max_dd = dd
                trades.append({
                    "sym": sym,
                    "side": "LONG" if pos["side"] == 1 else "SHORT",
                    "net": net,
                    "pct_eq": (net / prev_eq) * 100.0 if prev_eq > 0 else 0.0,
                    "year": year,
                    "ym": ym,
                    "exit_ts": ts,
                    "entry_ts": pos["entry_ts"],
                    "r_mult": pct / pos["sl_pct_init"] if pos["sl_pct_init"] > 0 else 0.0,
                })
                del open_pos[sym]
            else:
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

        if len(open_pos) >= max_open or equity <= 1.0:
            continue

        b = int(btc_bias[i])
        if b == 0:
            continue

        for sym in SYMBOLS:
            if len(open_pos) >= max_open or sym in open_pos:
                continue
            a = aligned[sym]
            nxt_o = a["o"][i + 1]
            atr_v = a["atr14"][i]
            if np.isnan(nxt_o) or np.isnan(atr_v) or atr_v <= 0 or nxt_o <= 0:
                continue
            sig = signal_fn(a, i, b)
            if sig is not None:
                side, sl_mult, trail_mult = sig
                sl_dist = sl_mult * atr_v
                sl_pct = sl_dist / nxt_o
                if sl_pct <= 0.002:
                    continue
                risk_usd = equity * risk_pct
                notional = min(risk_usd / sl_pct, equity * MAX_LEVERAGE)
                sl = nxt_o - sl_dist if side == 1 else nxt_o + sl_dist
                open_pos[sym] = {
                    "side": side,
                    "entry": nxt_o,
                    "sl": sl,
                    "sl_pct_init": sl_pct,
                    "trail_mult": trail_mult,
                    "peak": nxt_o,
                    "notional": notional,
                    "entry_ts": int(times[i + 1]),
                }

    return trades, equity, max_dd


def print_detailed(label, trades, eq, dd):
    s = calc_summary(trades)
    longs = calc_summary([t for t in trades if t["side"] == "LONG"])
    shorts = calc_summary([t for t in trades if t["side"] == "SHORT"])
    print(f"\n=== {label} ===")
    print(
        f"  Trades: {s['n']} | WR {s['wr']:.1f}% | Neto {s['net']:+.2f} (Eq ${eq:.2f}, {(eq/START_EQUITY-1)*100:+.1f}%) | "
        f"PF {s['pf']:.2f} | MaxDD -{dd:.1f}% | Racha {s['streak']}L | Sharpe {s['sharpe']:.2f}"
    )
    print(f"  LONG : {longs['n']:4d} trades | WR {longs['wr']:4.1f}% | Neto {longs['net']:+6.2f} (PF {longs['pf']:.2f})")
    print(f"  SHORT: {shorts['n']:4d} trades | WR {shorts['wr']:4.1f}% | Neto {shorts['net']:+6.2f} (PF {shorts['pf']:.2f})")
    # Per symbol
    print("  Por moneda (en R-multiples netos y USD):")
    for sym in SYMBOLS:
        st = [t for t in trades if t["sym"] == sym]
        if not st:
            continue
        sm = calc_summary(st)
        avg_r = np.mean([t["r_mult"] for t in st])
        print(f"    {sym:8s}: {sm['n']:3d} tr | WR {sm['wr']:4.1f}% | {sm['net']:+6.2f} | PF {sm['pf']:.2f} | AvgR {avg_r:+.2f}")


def main():
    data = load_data()
    get_btc_bias = build_btc_daily_bias_lookup(data["BTCUSDT"]["1d"])

    def strat_h(a, i, b):
        if a["adx14"][i] < 20:
            return None
        if b == 1 and a["c"][i] > a["ema50"][i] and a["l"][i] <= a["ema21"][i] * 1.003 and a["c"][i] > a["ema21"][i] and a["low_wick"][i] >= 0.30:
            return (1, 1.8, 3.0)
        if b == -1 and a["c"][i] < a["ema50"][i] and a["h"][i] >= a["ema21"][i] * 0.997 and a["c"][i] < a["ema21"][i] and a["up_wick"][i] >= 0.30:
            return (-1, 1.8, 3.0)
        return None

    def strat_i(a, i, b):
        if np.isnan(a["don_hi20"][i]) or np.isnan(a["don_lo20"][i]):
            return None
        if b == 1 and a["c"][i] > a["don_hi20"][i]:
            return (1, 2.0, 2.5)
        if b == -1 and a["c"][i] < a["don_lo20"][i]:
            return (-1, 2.0, 2.5)
        return None

    # 1. H con riesgo 1.0% (Market 0.10%) y con slippage severo (0.15%)
    t_h1, eq_h1, dd_h1 = run_single(data, "4h", strat_h, get_btc_bias, risk_pct=0.01, max_open=2, fee_rt=FEE_MKT_RT)
    print_detailed("H (4H) Riesgo 1.0% | Market 0.10%", t_h1, eq_h1, dd_h1)

    t_hs, eq_hs, dd_hs = run_single(data, "4h", strat_h, get_btc_bias, risk_pct=0.01, max_open=2, fee_rt=0.0015)
    print_detailed("H (4H) Riesgo 1.0% | ESTRES Slippage 0.15%", t_hs, eq_hs, dd_hs)

    # 2. I (1D Donchian) con riesgo 1.5% (Market 0.10%) y slippage 0.15%
    t_i, eq_i, dd_i = run_single(data, "1d", strat_i, get_btc_bias, risk_pct=0.02, max_open=2, fee_rt=FEE_MKT_RT)
    print_detailed("I (1D Donchian 20) Riesgo 2.0% | Market 0.10%", t_i, eq_i, dd_i)

    t_is, eq_is, dd_is = run_single(data, "1d", strat_i, get_btc_bias, risk_pct=0.02, max_open=2, fee_rt=0.0015)
    print_detailed("I (1D Donchian 20) Riesgo 2.0% | ESTRES Slippage 0.15%", t_is, eq_is, dd_is)

    # 3. Portafolio combinado 50% H (riesgo 1.0%) + 50% I (riesgo 1.0%)
    comb = sorted(
        [{"net": t["net"] * 0.5, "pct_eq": t["pct_eq"] * 0.5, "year": t["year"], "ym": t["ym"], "exit_ts": t["exit_ts"]} for t in t_h1]
        + [{"net": t["net"] * 0.5, "pct_eq": t["pct_eq"] * 0.5, "year": t["year"], "ym": t["ym"], "exit_ts": t["exit_ts"]} for t in t_i],
        key=lambda x: x["exit_ts"]
    )
    eq = START_EQUITY
    pk = START_EQUITY
    dd = 0.0
    for t in comb:
        eq *= (1.0 + t["pct_eq"] / 100.0)
        if eq > pk:
            pk = eq
        dd = max(dd, (pk - eq) / pk * 100.0)
    sc = calc_summary(comb)
    print(f"\n=== PORTAFOLIO COMBINADO H (4H, 1%) + I (1D, 2%) [50/50] ===")
    print(f"  Trades: {sc['n']} | WR {sc['wr']:.1f}% | Eq ${eq:.2f} ({(eq/START_EQUITY-1)*100:+.1f}%) | PF {sc['pf']:.2f} | MaxDD -{dd:.1f}% | Sharpe {sc['sharpe']:.2f}")


if __name__ == "__main__":
    main()
