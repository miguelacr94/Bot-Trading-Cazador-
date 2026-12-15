"""
Estudio Cuantitativo SPOT 5 Años (2021-10 -> 2026-12, velas 1H reales de Binance).
1. Comportamiento real por HORA del día (Hora Colombia, COT = UTC-5) en 5 años:
   - Retorno promedio, % de horas verdes, volatilidad (rango H-L %) y volumen relativo.
   - Enfoque en aperturas: Asia (19:00-20:00 COT), Londres (03:00 COT), Wall Street (09:30 COT), Cierre NY (16:00 COT).
2. Comportamiento real por DÍA de la semana (Lunes a Domingo, hora COT).
3. Backtest comparativo SPOT (SOLO LONG, sin apalancamiento, comisión real Spot 0.10% + 0.10% = 0.20% RT, capital base $100):
   - S1: Buy & Hold promedio de las 8 monedas.
   - S2: Spot Dip-Buy + TP fijo +1.5% SIN Stop-Loss (similar al bot actual).
   - S3: Spot Tendencia 4H (H solo LONG: BTC 1D > EMA50 + ADX >= 20 + Pullback EMA21 + Trailing 3×ATR).
   - S4: Spot Macro BTC 1D Filter (en BTC/ETH/SOL/BNB: estar dentro solo cuando 1D > EMA50, en USDT cuando < EMA50).
"""
import os
import math
import numpy as np
import pandas as pd

DATA_DIR = os.path.join(os.path.dirname(__file__), "data")
SYMBOLS = [
    "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT",
    "XRPUSDT", "DOGEUSDT", "AVAXUSDT", "LINKUSDT",
]
SPOT_FEE_RT = 0.0020  # 0.10% compra + 0.10% venta


def calc_ema(arr, period):
    return pd.Series(arr).ewm(span=period, adjust=False).mean().to_numpy()


def calc_rsi(closes, period=14):
    d = np.diff(closes, prepend=closes[0])
    g = np.where(d > 0, d, 0.0)
    l = np.where(d < 0, -d, 0.0)
    ag = pd.Series(g).ewm(alpha=1 / period, adjust=False).mean().to_numpy()
    al = pd.Series(l).ewm(alpha=1 / period, adjust=False).mean().to_numpy()
    rs = np.divide(ag, al, out=np.full_like(ag, 100.0), where=al > 0)
    return 100.0 - 100.0 / (1.0 + rs)


def calc_atr(h, l, c, period=14):
    pc = np.roll(c, 1)
    pc[0] = c[0]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    return pd.Series(tr).ewm(alpha=1 / period, adjust=False).mean().to_numpy()


def calc_adx(h, l, c, period=14):
    ph, pl, pc = np.roll(h, 1), np.roll(l, 1), np.roll(c, 1)
    ph[0], pl[0], pc[0] = h[0], l[0], c[0]
    up = h - ph
    dn = pl - l
    pdm = np.where((up > dn) & (up > 0), up, 0.0)
    mdm = np.where((dn > up) & (dn > 0), dn, 0.0)
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr_s = pd.Series(tr).ewm(alpha=1 / period, adjust=False).mean().to_numpy()
    p_s = pd.Series(pdm).ewm(alpha=1 / period, adjust=False).mean().to_numpy()
    m_s = pd.Series(mdm).ewm(alpha=1 / period, adjust=False).mean().to_numpy()
    pdi = np.divide(100 * p_s, atr_s, out=np.zeros_like(atr_s), where=atr_s > 0)
    mdi = np.divide(100 * m_s, atr_s, out=np.zeros_like(atr_s), where=atr_s > 0)
    s = pdi + mdi
    dx = np.divide(100 * np.abs(pdi - mdi), s, out=np.zeros_like(s), where=s > 0)
    return pd.Series(dx).ewm(alpha=1 / period, adjust=False).mean().to_numpy()


def main():
    frames_1h = []
    data_4h = {}
    data_1d = {}
    for sym in SYMBOLS:
        df = pd.read_csv(os.path.join(DATA_DIR, f"{sym}_1h.csv"))
        df["dt_cot"] = pd.to_datetime(df["t"], unit="ms", utc=True).dt.tz_convert("America/Bogota")
        df["hour_cot"] = df["dt_cot"].dt.hour
        df["dow"] = df["dt_cot"].dt.dayofweek  # 0=Lun .. 6=Dom
        df["ret_pct"] = (df["c"] - df["o"]) / df["o"] * 100.0
        df["rng_pct"] = (df["h"] - df["l"]) / df["o"] * 100.0
        df["is_green"] = df["c"] > df["o"]
        df["sym"] = sym
        frames_1h.append(df[["t", "sym", "hour_cot", "dow", "ret_pct", "rng_pct", "is_green", "vol", "o", "h", "l", "c"]])

        d4 = pd.read_csv(os.path.join(DATA_DIR, f"{sym}_4h.csv"))
        c4, h4, l4, o4 = d4["c"].to_numpy(), d4["h"].to_numpy(), d4["l"].to_numpy(), d4["o"].to_numpy()
        r4 = np.maximum(h4 - l4, 1e-12)
        d4["ema21"] = calc_ema(c4, 21)
        d4["ema50"] = calc_ema(c4, 50)
        d4["atr14"] = calc_atr(h4, l4, c4, 14)
        d4["adx14"] = calc_adx(h4, l4, c4, 14)
        d4["low_wick"] = (np.minimum(o4, c4) - l4) / r4
        data_4h[sym] = d4

        d1 = pd.read_csv(os.path.join(DATA_DIR, f"{sym}_1d.csv"))
        d1["ema50"] = calc_ema(d1["c"].to_numpy(), 50)
        data_1d[sym] = d1

    all_1h = pd.concat(frames_1h, ignore_index=True)

    # 1. PERFIL HORARIO (COT) - 5 AÑOS REALES
    hr = all_1h.groupby("hour_cot").agg(
        ret_avg=("ret_pct", "mean"),
        green_pct=("is_green", lambda s: s.mean() * 100),
        rng_avg=("rng_pct", "mean"),
        vol_avg=("vol", "mean"),
    )
    hr["vol_rel"] = hr["vol_avg"] / hr["vol_avg"].mean()

    print("=== 1. MEJORES Y PEORES HORAS (HORA COLOMBIA COT, 5 AÑOS, 8 MONEDAS) ===")
    print("  TOP 6 HORAS MÁS ALCISTAS (mejores para vender/rebote o mantener):")
    for h, row in hr.sort_values("ret_avg", ascending=False).head(6).iterrows():
        print(f"    {h:02d}:00 COT | Ret {row['ret_avg']:+.4f}% | Verdes {row['green_pct']:4.1f}% | Rango {row['rng_avg']:.2f}% | Vol {row['vol_rel']:.2f}x")
    print("  TOP 6 HORAS MÁS BAJISTAS (mejores para esperar caída/comprar suelo):")
    for h, row in hr.sort_values("ret_avg", ascending=True).head(6).iterrows():
        print(f"    {h:02d}:00 COT | Ret {row['ret_avg']:+.4f}% | Verdes {row['green_pct']:4.1f}% | Rango {row['rng_avg']:.2f}% | Vol {row['vol_rel']:.2f}x")
    print("  TOP 5 HORAS DE MAYOR VOLATILIDAD (aperturas institucionales):")
    for h, row in hr.sort_values("rng_avg", ascending=False).head(5).iterrows():
        print(f"    {h:02d}:00 COT | Rango {row['rng_avg']:.2f}% | Vol {row['vol_rel']:.2f}x | Ret {row['ret_avg']:+.4f}%")

    # 2. PERFIL POR DÍA DE LA SEMANA (COT) - 5 AÑOS REALES
    day_names = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"]
    dw = all_1h.groupby("dow").agg(
        ret_avg_h=("ret_pct", "mean"),
        green_pct=("is_green", lambda s: s.mean() * 100),
        rng_avg=("rng_pct", "mean"),
        vol_avg=("vol", "mean"),
    )
    dw["ret_day_est"] = dw["ret_avg_h"] * 24
    dw["vol_rel"] = dw["vol_avg"] / dw["vol_avg"].mean()
    print("\n=== 2. COMPORTAMIENTO POR DÍA DE LA SEMANA (COT, 5 AÑOS REALES) ===")
    for d_idx, row in dw.iterrows():
        print(
            f"    {day_names[d_idx]:9s} | Ret/día est {row['ret_day_est']:+.3f}% | "
            f"Horas verdes {row['green_pct']:4.1f}% | Rango/h {row['rng_avg']:.2f}% | Vol {row['vol_rel']:.2f}x"
        )

    # 3. BACKTEST SPOT (SOLO LONG, SIN APALANCAMIENTO, BASE $100)
    print("\n=== 3. COMPARATIVA DE ESTRATEGIAS SPOT (5 AÑOS, $100 BASE, FEE 0.20% RT) ===")

    # S1: Buy & Hold promedio 8 monedas
    bh_rets = []
    for sym in SYMBOLS:
        d1 = data_1d[sym]
        bh_rets.append(d1["c"].iloc[-1] / d1["o"].iloc[50] - 1.0)
    bh_eq = 100.0 * (1.0 + np.mean(bh_rets))
    print(f"  S1) Buy & Hold (8 monedas)                    : Eq ${bh_eq:7.2f} ({np.mean(bh_rets)*100:+6.1f}%)")

    # S2: Spot Dip-Buy + TP fijo +1.5% SIN Stop-Loss (simulando el comportamiento actual en 1H por moneda)
    s2_eqs = []
    s2_trades = 0
    s2_wins = 0
    for sym in SYMBOLS:
        df = all_1h[all_1h["sym"] == sym].reset_index(drop=True)
        c = df["c"].to_numpy()
        h = df["h"].to_numpy()
        o = df["o"].to_numpy()
        rsi = calc_rsi(c, 14)
        cash = 100.0
        qty = 0.0
        buy_p = 0.0
        for i in range(25, len(df) - 1):
            if qty > 0:
                tp = buy_p * 1.015
                if h[i] >= tp:
                    cash = qty * tp * (1 - 0.001)
                    qty = 0.0
                    s2_trades += 1
                    s2_wins += 1
            else:
                if rsi[i] <= 32:
                    buy_p = o[i + 1]
                    qty = (cash * (1 - 0.001)) / buy_p
                    cash = 0.0
        end_val = cash + qty * c[-1]
        s2_eqs.append(end_val)
    print(f"  S2) Dip-Buy RSI<=32 + TP +1.5% SIN SL (actual): Eq ${np.mean(s2_eqs):7.2f} ({(np.mean(s2_eqs)-100):+6.1f}%) | {s2_trades} salidas en verde")

    # S3: Spot Tendencia 4H (H solo LONG: BTC 1D > EMA50 + ADX >= 20 + Pullback EMA21 + Trailing 3×ATR)
    btc1d = data_1d["BTCUSDT"]
    btc_close_ts = btc1d["t"].to_numpy(dtype=np.int64) + 86_400_000
    btc_bull = (btc1d["c"].to_numpy() > btc1d["ema50"].to_numpy())
    btc_bull[:50] = False

    times4 = data_4h["BTCUSDT"]["t"].to_numpy(dtype=np.int64)
    idx_b = np.searchsorted(btc_close_ts, times4, side="right") - 1
    b_arr = np.where(idx_b >= 0, btc_bull[np.maximum(0, idx_b)], False)

    aligned = {s: data_4h[s].set_index("t").reindex(times4) for s in SYMBOLS}
    cash = 100.0
    peak_eq = 100.0
    max_dd = 0.0
    open_pos = {}
    s3_trades = []
    for i in range(60, len(times4) - 1):
        for sym in list(open_pos.keys()):
            pos = open_pos[sym]
            lo, hi, av = aligned[sym]["l"].iloc[i], aligned[sym]["h"].iloc[i], aligned[sym]["atr14"].iloc[i]
            if np.isnan(lo) or np.isnan(hi) or np.isnan(av):
                continue
            if lo <= pos["sl"]:
                proceeds = pos["qty"] * pos["sl"] * (1 - 0.001)
                net = proceeds - pos["cost"]
                cash += proceeds
                s3_trades.append(net)
                del open_pos[sym]
            else:
                pos["peak"] = max(pos["peak"], hi)
                pos["sl"] = max(pos["sl"], pos["peak"] - 3.0 * av)

        inv_val = sum(p["qty"] * aligned[s]["c"].iloc[i] for s, p in open_pos.items() if not np.isnan(aligned[s]["c"].iloc[i]))
        tot_eq = cash + inv_val
        peak_eq = max(peak_eq, tot_eq)
        max_dd = max(max_dd, (peak_eq - tot_eq) / peak_eq * 100)

        if len(open_pos) >= 2 or not b_arr[i]:
            continue
        for sym in SYMBOLS:
            if len(open_pos) >= 2 or sym in open_pos:
                continue
            row = aligned[sym].iloc[i]
            nxt_o = aligned[sym]["o"].iloc[i + 1]
            if np.isnan(nxt_o) or np.isnan(row["atr14"]) or row["adx14"] < 20:
                continue
            if row["c"] > row["ema50"] and row["l"] <= row["ema21"] * 1.003 and row["c"] > row["ema21"] and row["low_wick"] >= 0.30:
                alloc = tot_eq * 0.45
                if cash < alloc * 0.99:
                    alloc = cash
                if alloc < 5:
                    continue
                qty = (alloc * (1 - 0.001)) / nxt_o
                cash -= alloc
                open_pos[sym] = {"qty": qty, "cost": alloc, "sl": nxt_o - 1.8 * row["atr14"], "peak": nxt_o}

    s3_end = cash + sum(p["qty"] * aligned[s]["c"].iloc[-1] for s, p in open_pos.items())
    s3_wr = (sum(1 for x in s3_trades if x > 0) / len(s3_trades) * 100) if s3_trades else 0
    s3_gw = sum(x for x in s3_trades if x > 0)
    s3_gl = abs(sum(x for x in s3_trades if x < 0))
    print(f"  S3) Spot Tendencia 4H H (solo LONG, Trailing) : Eq ${s3_end:7.2f} ({s3_end-100:+6.1f}%) | {len(s3_trades)} tr | WR {s3_wr:.1f}% | PF {s3_gw/(s3_gl or 1):.2f} | MaxDD -{max_dd:.1f}%")

    # S4: Spot Macro Filter (BTC/ETH/SOL/BNB: estar en moneda solo si 1D > EMA50, si no en USDT)
    s4_eqs = []
    s4_dds = []
    for sym in ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"]:
        d1 = data_1d[sym]
        cash = 100.0
        qty = 0.0
        pk = 100.0
        dd = 0.0
        for i in range(52, len(d1) - 1):
            c_i, e_i = d1["c"].iloc[i], d1["ema50"].iloc[i]
            nxt_o = d1["o"].iloc[i + 1]
            if qty == 0 and c_i > e_i:
                qty = (cash * (1 - 0.001)) / nxt_o
                cash = 0.0
            elif qty > 0 and c_i < e_i:
                cash = qty * nxt_o * (1 - 0.001)
                qty = 0.0
            val = cash + qty * c_i
            pk = max(pk, val)
            dd = max(dd, (pk - val) / pk * 100)
        s4_eqs.append(cash + qty * d1["c"].iloc[-1])
        s4_dds.append(dd)
    print(f"  S4) Spot Macro 1D EMA50 (4 mayores, en USDT)  : Eq ${np.mean(s4_eqs):7.2f} ({np.mean(s4_eqs)-100:+6.1f}%) | MaxDD prom -{np.mean(s4_dds):.1f}%")


if __name__ == "__main__":
    main()
