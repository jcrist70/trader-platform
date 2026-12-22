"""Synthetic end-to-end smoke test. Generates fake bars with a real embedded
signal, then runs the full build+train pipeline to prove the plumbing works."""
import numpy as np, pandas as pd
from pathlib import Path
from qflow.config import BARS_DIR
from qflow import io as qio

rng = np.random.default_rng(0)

def make_day(day, n=390, start_px=16.0, drift_state=None):
    idx = pd.date_range(f"{day} 13:30", periods=n, freq="60s", tz="UTC")
    # 2-state regime with persistence
    st = np.zeros(n, dtype=int); 
    for i in range(1,n):
        st[i] = st[i-1] if rng.random() < 0.97 else 1-st[i-1]
    mu = np.where(st==1, 0.00025, -0.00025)
    sig = np.where(st==1, 0.0015, 0.0022)
    r = rng.normal(mu, sig)
    c = start_px*np.exp(np.cumsum(r))
    o = np.concatenate([[start_px], c[:-1]])
    h = np.maximum(o,c)*(1+np.abs(rng.normal(0,0.0008,n)))
    l = np.minimum(o,c)*(1-np.abs(rng.normal(0,0.0008,n)))
    vol = rng.lognormal(9,0.6,n)
    # delta genuinely correlated with forward return -> signal must be findable
    delta_frac = np.tanh(np.roll(r,-1)*400 + rng.normal(0,0.9,n))
    delta = delta_frac*vol
    buy = (vol+delta)/2; sell=(vol-delta)/2
    return pd.DataFrame({"open":o,"high":h,"low":l,"close":c,"volume":vol,
        "trades":np.maximum(rng.poisson(120,n),1),"buy_vol":buy,"sell_vol":sell,
        "vwap":(o+c)/2,"mid_last":c,"spread_mean":np.full(n,0.02),
        "at_mid_frac":rng.uniform(0.1,0.3,n),"rel_pos_mean":delta_frac*0.5,
        "trade_size_med":np.full(n,100.0),"trade_size_p90":rng.lognormal(6,0.4,n),
        "trade_size_max":rng.lognormal(7,0.5,n),"delta":delta,
        "delta_frac":delta_frac}, index=idx)

days = pd.bdate_range("2025-01-02","2025-06-30")
for sym, px in [("RGTI",16.0),("IONQ",42.0)]:
    p = 0
    for d in days:
        df = make_day(d.date(), start_px=px*(1+0.01*rng.normal()))
        qio.write_df(df, BARS_DIR/sym/f"{d:%Y-%m-%d}")
    print(f"wrote {len(days)} days for {sym}")
