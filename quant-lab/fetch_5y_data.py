"""
Descargador de 5 años reales de velas de Binance Futures (1H, 4H, 1D) con caché en quant-lab/data/.
Usa hilos en paralelo y respeta límites de API de Binance.
"""
import os
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
import pandas as pd
import requests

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
INTERVALS = ["1h", "4h", "1d"]
YEARS = 5
DATA_DIR = os.path.join(os.path.dirname(__file__), "data")
os.makedirs(DATA_DIR, exist_ok=True)


def fetch_klines(symbol: str, interval: str, days: int) -> pd.DataFrame:
    out_path = os.path.join(DATA_DIR, f"{symbol}_{interval}.csv")
    min_expected = {"1h": 44000, "4h": 11000, "1d": 1800}.get(interval, 500)
    if os.path.exists(out_path):
        df_old = pd.read_csv(out_path)
        if len(df_old) >= min_expected:
            return df_old

    end_ms = int(time.time() * 1000)
    start_ms = end_ms - days * 86_400_000
    cur_start = start_ms
    rows = []
    session = requests.Session()

    while cur_start < end_ms:
        url = (
            f"https://fapi.binance.com/fapi/v1/klines"
            f"?symbol={symbol}&interval={interval}&startTime={cur_start}&endTime={end_ms}&limit=1500"
        )
        data = []
        for attempt in range(6):
            try:
                r = session.get(url, timeout=15)
                if r.status_code in (429, 418):
                    time.sleep(2.5 * (attempt + 1))
                    continue
                data = r.json()
                break
            except Exception:
                time.sleep(1.5 * (attempt + 1))
                data = []
        if not isinstance(data, list) or len(data) == 0:
            break
        for k in data:
            rows.append(
                (
                    int(k[0]),
                    float(k[1]),
                    float(k[2]),
                    float(k[3]),
                    float(k[4]),
                    float(k[7]),
                    float(k[10]),
                )
            )
        last_t = int(data[-1][0])
        if last_t <= cur_start or len(data) < 1500:
            break
        cur_start = last_t + 1
        time.sleep(0.22)

    df = pd.DataFrame(rows, columns=["t", "o", "h", "l", "c", "vol", "buy_vol"])
    df = df.drop_duplicates(subset=["t"]).sort_values("t").reset_index(drop=True)
    df.to_csv(out_path, index=False)
    return df


def main():
    days = int(YEARS * 365 + 60)  # +60 días extra de calentamiento para EMA50 1D
    tasks = [(sym, iv) for sym in SYMBOLS for iv in INTERVALS]
    print(f"Descargando {YEARS} años reales ({days} días) de Binance Futures para {len(SYMBOLS)} monedas...")
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=2) as ex:
        futs = {ex.submit(fetch_klines, sym, iv, days): (sym, iv) for sym, iv in tasks}
        for fut in as_completed(futs):
            sym, iv = futs[fut]
            df = fut.result()
            if len(df) > 0:
                d0 = pd.to_datetime(df["t"].iloc[0], unit="ms").strftime("%Y-%m-%d")
                d1 = pd.to_datetime(df["t"].iloc[-1], unit="ms").strftime("%Y-%m-%d")
                print(f"  OK {sym:8s} {iv:3s}: {len(df):6d} velas ({d0} -> {d1})")
            else:
                print(f"  WARN {sym} {iv}: 0 velas")
    print(f"Descarga completada en {time.time() - t0:.1f}s.")


if __name__ == "__main__":
    main()
