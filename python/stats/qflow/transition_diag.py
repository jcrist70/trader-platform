"""transition_diag_v1: which tick features are significant, target distribution, drift, staleness.
    python -m qflow.transition_diag RGTI
"""
import numpy as np, pandas as pd
from qflow import io as qio
from qflow.config import REPORTS
from qflow.intrabar import RAW_DIR
from qflow.session import in_rth, session_minutes
from qflow.transition import tick_features_day
import sys
SYM = sys.argv[1] if len(sys.argv) > 1 else "RGTI"
pd.set_option("display.width", 200)

ic = pd.read_csv(REPORTS / f"transition_ticks_ic_{SYM}.csv")
sig = ic[(ic.q_bh < 0.05) & (ic.blocks_same_sign >= 4)].copy()
print("== significant tests by feature (count of offset x horizon cells, mean IC, sign agreement)")
g = sig.groupby(["kind", "feature"]).agg(cells=("ic", "size"), mean_ic=("ic", "mean"),
        min_ic=("ic", "min"), max_ic=("ic", "max"), best_q=("q_bh", "min"))
print(g.sort_values(["kind", "cells"], ascending=[True, False]).to_string(float_format=lambda v: f"{v:.4f}"))

print("\n== every significant test, horizon 5s and 15s")
cols = ["offset_s", "horizon_s", "kind", "feature", "ic", "ci_lo", "ci_hi", "q_bh", "blocks_same_sign"]
print(sig[sig.horizon_s <= 15].sort_values(["horizon_s", "offset_s", "kind", "ic"])[cols]
      .to_string(index=False, float_format=lambda v: f"{v:.4f}"))

frames = []
d = RAW_DIR / SYM
for ds in sorted({f.name.split(".")[0] for f in d.iterdir() if f.suffix in (".parquet", ".gz")}):
    raw = qio.read_df(d / ds).sort_index()
    raw = raw[in_rth(raw.index)]
    if raw.empty:
        continue
    day0 = pd.Timestamp(f"{ds} 09:30", tz="America/New_York").tz_convert("UTC")
    fr = tick_features_day(raw, day0, min(int(session_minutes(raw.index).max()) + 1, 390))
    if fr is not None:
        fr["date"] = ds
        frames.append(fr)
df = pd.concat(frames, ignore_index=True)

print("\n== target distribution by offset (cents of MID). top/bot means in the OOS table are NOT relative to these")
rows = []
for off, s in df.groupby("offset"):
    for h in (5, 15, 30, 60):
        y = s[f"y_{h}s_c"]
        rows.append({"offset_s": off, "horizon_s": h, "n": len(y), "mean_c": y.mean(),
                     "sd_c": y.std(), "mean_abs_c": y.abs().mean(), "nonzero": (y != 0).mean(),
                     "p05_c": y.quantile(.05), "p95_c": y.quantile(.95)})
print(pd.DataFrame(rows).to_string(index=False, float_format=lambda v: f"{v:.4f}"))

print("\n== staleness: seconds since the last print at the anchor (mid is only observed at prints)")
print(df.groupby("offset")["sec_since_print"].describe(percentiles=[.5, .9, .99])
      .to_string(float_format=lambda v: f"{v:.3f}"))
print("\n== per-session mean of y_5s (drift check), first/last 5 sessions and summary")
ps = df.groupby("date")["y_5s_c"].mean()
print(ps.describe().to_string(float_format=lambda v: f"{v:.4f}"))
