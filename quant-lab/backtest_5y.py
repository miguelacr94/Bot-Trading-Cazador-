"""
Laboratorio Cuantitativo 5 Años (Binance Futures reales 2021-2026).
Reglas estrictas:
- Cero lookahead bias: señal en vela CERRADA i, entrada en apertura de vela i+1.
- Peor caso intra-vela: si SL y TP se tocan en la misma vela, se asume SL.
- Comisiones reales: Market (0.10% ida+vuelta) y Limit (0.04% ida+vuelta).
- Cartera realista: capital base $10, margen $2.50, apalancamiento 5x (y 3x), máx. 2 posiciones abiertas en paralelo.
- Desglose año por año (5 años completos) + Profit Factor, Max Drawdown %, Win Rate y Sharpe.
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

MARGIN = 2.5
LEVERAGE = 5
NOTIONAL = MARGIN * LEVERAGE  # $12.50
FEE_MKT = NOTIONAL * 0.0010   # 0.05% + 0.05%
FEE_LIM = NOTIONAL * 0.0004   # 0.02% + 0.02%
MAX_OPEN = 2


def calc_ema(series: np.ndarray, period: int) -> np.ndarray:
    return pd.Series(series).ewm(span=period, adjust=False).mean().to_numpy()


def calc_rsi(closes: np.ndarray, period: int = 14) -> np.ndarray:
    delta = np.diff(closes, prepend=closes[0])
    gain = np.where(delta > 0, delta, 0.0)
    loss = np.where(delta < 0, -delta, 0.0)
    avg_g = pd.Series(gain).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()
    avg_l = pd.Series(loss).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()
    rs = np.divide(avg_g, avg_l, out=np.full_like(avg_g, 100.0), where=avg_l > 0)
    return 100.0 - (100.0 / (1.0 + rs))


def calc_atr(h: np.ndarray, l: np.ndarray, c: np.ndarray, period: int = 14) -> np.ndarray:
    prev_c = np.roll(c, 1)
    prev_c[0] = c[0]
    tr = np.maximum(h - l, np.maximum(np.abs(h - prev_c), np.abs(l - prev_c)))
    return pd.Series(tr).ewm(alpha=1.0 / period, adjust=False).mean().to_numpy()


def load_data():
    data = {}
    for sym in SYMBOLS:
        data[sym] = {}
        for iv in ["1h", "4h", "1d"]:
            path = os.path.join(DATA_DIR, f"{sym}_{iv}.csv")
            df = pd.read_csv(path)
            c = df["c"].to_numpy(dtype=np.float64)
            h = df["h"].to_numpy(dtype=np.float64)
            l = df["l"].to_numpy(dtype=np.float64)
            o = df["o"].to_numpy(dtype=np.float64)
            rng = np.maximum(h - l, 1e-12)
            df["ema21"] = calc_ema(c, 21)
            df["ema50"] = calc_ema(c, 50)
            df["rsi14"] = calc_rsi(c, 14)
            df["atr14"] = calc_atr(h, l, c, 14)
            df["low_wick"] = (np.minimum(o, c) - l) / rng
            df["up_wick"] = (h - np.maximum(o, c)) / rng
            # Bollinger 20 width for squeeze
            s = pd.Series(c)
            ma20 = s.rolling(20).mean()
            sd20 = s.rolling(20).std()
            df["bb_up"] = (ma20 + 2.0 * sd20).to_numpy()
            df["bb_lo"] = (ma20 - 2.0 * sd20).to_numpy()
            df["bb_w"] = ((4.0 * sd20) / ma20).to_numpy()
            df["bb_w_med"] = pd.Series(df["bb_w"]).rolling(50).median().to_numpy()
            data[sym][iv] = df
    return data


def build_btc_daily_bias_lookup(btc_1d: pd.DataFrame):
    # Strictly closed daily candle: candle at time t closes at t + 86400000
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


def run_portfolio_backtest(name: str, data: dict, iv: str, signal_fn, get_btc_bias):
    # Align all symbols onto BTC's timestamp index for exact portfolio simulation (max 2 open positions)
    btc_df = data["BTCUSDT"][iv]
    times = btc_df["t"].to_numpy(dtype=np.int64)
    btc_bias = get_btc_bias(times)
    hours_utc = pd.to_datetime(times, unit="ms", utc=True).hour.to_numpy()

    # Map each symbol's bar arrays aligned by timestamp
    aligned = {}
    for sym in SYMBOLS:
        df = data[sym][iv].set_index("t").reindex(times)
        aligned[sym] = {col: df[col].to_numpy(dtype=np.float64) for col in df.columns}

    open_pos = {}
    trades = []

    for i in range(60, len(times) - 1):
        ts = int(times[i])
        # 1. Check exits on bar i (worst-case: SL checked before TP)
        for sym in list(open_pos.keys()):
            pos = open_pos[sym]
            lo = aligned[sym]["l"][i]
            hi = aligned[sym]["h"][i]
            if np.isnan(lo) or np.isnan(hi):
                continue
            hit_sl = lo <= pos["sl"] if pos["side"] == 1 else hi >= pos["sl"]
            hit_tp = hi >= pos["tp"] if pos["side"] == 1 else lo <= pos["tp"]
            if hit_sl or hit_tp:
                ep = pos["sl"] if hit_sl else pos["tp"]
                pct = (ep - pos["entry"]) / pos["entry"] if pos["side"] == 1 else (pos["entry"] - ep) / pos["entry"]
                trades.append(
                    {
                        "sym": sym,
                        "side": "LONG" if pos["side"] == 1 else "SHORT",
                        "gross": NOTIONAL * pct,
                        "exit_ts": ts,
                        "year": pd.to_datetime(ts, unit="ms", utc=True).year,
                    }
                )
                del open_pos[sym]

        if len(open_pos) >= MAX_OPEN:
            continue

        b = int(btc_bias[i])
        if b == 0:
            continue
        hr = int(hours_utc[i])

        # 2. Scan entries on closed candle i -> enter at open[i+1]
        for sym in SYMBOLS:
            if len(open_pos) >= MAX_OPEN or sym in open_pos:
                continue
            a = aligned[sym]
            nxt_o = a["o"][i + 1]
            if np.isnan(nxt_o) or np.isnan(a["atr14"][i]) or a["atr14"][i] <= 0:
                continue
            sig = signal_fn(a, i, b, hr)
            if sig is not None:
                side, sl_mult, tp_mult = sig
                atr_v = a["atr14"][i]
                sl = nxt_o - sl_mult * atr_v if side == 1 else nxt_o + sl_mult * atr_v
                tp = nxt_o + tp_mult * atr_v if side == 1 else nxt_o - tp_mult * atr_v
                open_pos[sym] = {"side": side, "entry": nxt_o, "sl": sl, "tp": tp}

    report(name, trades)


def calc_metrics(trades_list, fee):
    if not trades_list:
        return dict(n=0, wr=0, net=0, eq=10, pf=0, dd=0, streak=0, sharpe=0)
    eq = 10.0
    pk = 10.0
    max_dd = 0.0
    wins = 0
    gw = 0.0
    gl = 0.0
    st = 0
    mst = 0
    rets = []
    for t in trades_list:
        net = t["gross"] - fee
        rets.append(net / 10.0)
        eq += net
        if eq > pk:
            pk = eq
        dd = ((pk - eq) / pk) * 100.0 if pk > 0 else 0.0
        if dd > max_dd:
            max_dd = dd
        if net >= 0:
            wins += 1
            gw += net
            st = 0
        else:
            gl += abs(net)
            st += 1
            if st > mst:
                mst = st
    n = len(trades_list)
    wr = (wins / n) * 100.0
    pf = gw / gl if gl > 0 else (99.0 if gw > 0 else 0.0)
    r_arr = np.array(rets)
    sharpe = (r_arr.mean() / r_arr.std() * math.sqrt(n / 5.0)) if r_arr.std() > 0 else 0.0
    return dict(n=n, wr=wr, net=eq - 10.0, eq=eq, pf=pf, dd=max_dd, streak=mst, sharpe=sharpe)


def report(name: str, trades: list):
    m_mkt = calc_metrics(trades, FEE_MKT)
    m_lim = calc_metrics(trades, FEE_LIM)
    print(f"\n================ {name} ================")
    print(
        f"  5 ANOS MARKET (0.10%): {m_mkt['n']:4d} trades | WR {m_mkt['wr']:5.1f}% | "
        f"Neto {m_mkt['net']:+7.2f} (Eq ${m_mkt['eq']:6.2f}) | PF {m_mkt['pf']:.2f} | "
        f"MaxDD -{m_mkt['dd']:5.1f}% | Racha {m_mkt['streak']:2d}L | Sharpe {m_mkt['sharpe']:.2f}"
    )
    print(
        f"  5 ANOS LIMIT  (0.04%): {m_lim['n']:4d} trades | WR {m_lim['wr']:5.1f}% | "
        f"Neto {m_lim['net']:+7.2f} (Eq ${m_lim['eq']:6.2f}) | PF {m_lim['pf']:.2f} | "
        f"MaxDD -{m_lim['dd']:5.1f}%"
    )
    years = sorted(set(t["year"] for t in trades))
    print("  Desglose anual (comisión Market 0.10% / Limit 0.04%):")
    for y in years:
        yt = [t for t in trades if t["year"] == y]
        ym = calc_metrics(yt, FEE_MKT)
        yl = calc_metrics(yt, FEE_LIM)
        flag = "OK" if ym["net"] > 0 else "NO"
        print(
            f"    {y}: {ym['n']:4d} trades | WR {ym['wr']:5.1f}% | "
            f"MKT {ym['net']:+6.2f} (PF {ym['pf']:.2f}) | LIM {yl['net']:+6.2f} (PF {yl['pf']:.2f}) [{flag}]"
        )


def main():
    data = load_data()
    get_btc_bias = build_btc_daily_bias_lookup(data["BTCUSDT"]["1d"])

    # Estrategia D (Base actual): 1H + BTC 1D EMA50 + Pullback EMA21 + RSI extremo + Mecha >= 40% (RR 1:2)
    def strat_d(a, i, b, hr):
        if b == 1 and a["rsi14"][i] <= 38 and a["l"][i] <= a["ema21"][i] * 0.995 and a["low_wick"][i] >= 0.40:
            return (1, 1.5, 3.0)
        if b == -1 and a["rsi14"][i] >= 62 and a["h"][i] >= a["ema21"][i] * 1.005 and a["up_wick"][i] >= 0.40:
            return (-1, 1.5, 3.0)
        return None

    # Estrategia E: 4H Swing Macro (BTC 1D + Coin 4H EMA50 alineada + Pullback EMA21 + Mecha >= 35%, RR 1:2.33)
    def strat_e(a, i, b, hr):
        if b == 1 and a["c"][i] > a["ema50"][i] and a["l"][i] <= a["ema21"][i] * 1.002 and a["c"][i] > a["ema21"][i] and a["low_wick"][i] >= 0.35:
            return (1, 1.5, 3.5)
        if b == -1 and a["c"][i] < a["ema50"][i] and a["h"][i] >= a["ema21"][i] * 0.998 and a["c"][i] < a["ema21"][i] and a["up_wick"][i] >= 0.35:
            return (-1, 1.5, 3.5)
        return None

    # Estrategia F: 4H Compresión Bollinger Squeeze + Ruptura a favor de BTC 1D (RR 1:2)
    def strat_f(a, i, b, hr):
        if np.isnan(a["bb_w_med"][i]) or np.isnan(a["bb_up"][i]):
            return None
        squeezed = a["bb_w"][i - 1] < a["bb_w_med"][i - 1] * 0.85
        if not squeezed:
            return None
        if b == 1 and a["c"][i] > a["bb_up"][i] and a["c"][i] > a["ema50"][i]:
            return (1, 1.8, 3.6)
        if b == -1 and a["c"][i] < a["bb_lo"][i] and a["c"][i] < a["ema50"][i]:
            return (-1, 1.8, 3.6)
        return None

    # Estrategia G: Estrategia D filtrada SOLO a Sesiones de Liquidez Londres+NY (07:00-20:00 UTC)
    def strat_g(a, i, b, hr):
        if hr < 7 or hr > 20:
            return None
        return strat_d(a, i, b, hr)

    run_portfolio_backtest("D) 1H BTC-1D + Pullback EMA21 + Mecha >=40% (RR 1:2)", data, "1h", strat_d, get_btc_bias)
    run_portfolio_backtest("E) 4H Macro + Pullback EMA21 + Mecha >=35% (RR 1:2.33)", data, "4h", strat_e, get_btc_bias)
    run_portfolio_backtest("F) 4H Bollinger Squeeze + Ruptura BTC-1D (RR 1:2)", data, "4h", strat_f, get_btc_bias)
    run_portfolio_backtest("G) 1H Estrategia D solo Londres+NY (07-20 UTC)", data, "1h", strat_g, get_btc_bias)


if __name__ == "__main__":
    main()
