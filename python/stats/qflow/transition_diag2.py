"""transition_diag2_v1: what the significant tick features mean in CENTS, and
whether px_vs_mid_sp is a stale-quote artefact.

    python -m qflow.transition_diag2 RGTI

Everything is conditional means of the MID change (cents) with a session
bootstrap CI (resample whole sessions, 2000 draws). No models.
"""
import sys

import numpy as np
import pandas as pd

from . import io as qio
from .intrabar import RAW_DIR
from .session import in_rth, session_minutes
from .transition import tick_features_day

SYM = sys.argv[1] if len(sys.argv) > 1 else "RGTI"
B = 2000
rng = np.random.default_rng(20260916)
pd.set_option("display.width", 220)


def load():
    frames = []
    d = RAW_DIR / SYM
    for ds in sorted({f.name.split(".")[0] for f in d.iterdir()
                      if f.suffix in (".parquet", ".gz")}):
        raw = qio.read_df(d / ds).sort_index()
        raw = raw[in_rth(raw.index)]
        if raw.empty:
            continue
        day0 = pd.Timestamp(f"{ds} 09:30", tz="America/New_York").tz_convert("UTC")
        fr = tick_features_day(raw, day0,
                               min(int(session_minutes(raw.index).max()) + 1, 390))
        if fr is not None:
            fr["date"] = ds
            frames.append(fr)
    df = pd.concat(frames, ignore_index=True)
    df["day"] = pd.factorize(df["date"], sort=True)[0]
    return df


def cond_means(df, bucket, ycol):
    """Mean of ycol per bucket, session-bootstrap 95% CI, and the CI of
    (bucket mean - overall mean)."""
    D = int(df["day"].max()) + 1
    labels = [b for b in bucket.cat.categories]
    code = bucket.cat.codes.to_numpy()
    ok = code >= 0
    y = df[ycol].to_numpy(float)
    day = df["day"].to_numpy()
    K = len(labels)
    cnt = np.zeros((D, K))
    sm = np.zeros((D, K))
    np.add.at(cnt, (day[ok], code[ok]), 1)
    np.add.at(sm, (day[ok], code[ok]), y[ok])
    W = rng.multinomial(D, np.full(D, 1 / D), size=B)
    cb, sb = W @ cnt, W @ sm
    mb = sb / np.maximum(cb, 1)
    allb = sb.sum(1) / np.maximum(cb.sum(1), 1)
    out = []
    tot = sm.sum() / cnt.sum()
    for k, lab in enumerate(labels):
        n = cnt[:, k].sum()
        if n == 0:
            out.append({"bucket": str(lab), "n": 0, "share": 0.0})
            continue
        m = sm[:, k].sum() / n
        lo, hi = np.percentile(mb[:, k], [2.5, 97.5])
        dlo, dhi = np.percentile(mb[:, k] - allb, [2.5, 97.5])
        out.append({"bucket": str(lab), "n": int(n), "share": n / cnt.sum(),
                    "mean_c": m, "ci_lo": lo, "ci_hi": hi,
                    "minus_all_c": m - tot, "d_lo": dlo, "d_hi": dhi})
    return pd.DataFrame(out)


def show(title, t):
    print(f"\n{title}")
    print(t.to_string(index=False, float_format=lambda v: f"{v:.4f}"))


def ic(a, b):
    return pd.Series(a).rank().corr(pd.Series(b).rank())


def ic_boot(sub, x, y):
    days = sub["day"].unique()
    g = {d: s for d, s in sub.groupby("day")}
    vals = []
    for _ in range(500):
        pick = rng.choice(days, len(days))
        s = pd.concat([g[d] for d in pick])
        vals.append(ic(s[x].to_numpy(), s[y].to_numpy()))
    return np.percentile(vals, [2.5, 97.5])


df = load()
print(f"== {SYM}: {len(df):,} anchors, {df['day'].max() + 1} sessions")

# --- A. where the last print sits relative to the mid attached to it --------
x = df["px_vs_mid_sp"]
edges = [-np.inf, -0.55, -0.45, 0.45, 0.55, np.inf]
names = ["below bid (<-0.55)", "at bid", "inside", "at ask", "above ask (>0.55)"]
df["px_bucket"] = pd.cut(x, edges, labels=names)
print("\nA. last-print position vs its attached NBBO (share of anchors)")
print(df["px_bucket"].value_counts(normalize=True).reindex(names)
      .to_string(float_format=lambda v: f"{v:.4f}"))
print("   outside the quote = the attached quote was already stale at the print")

for h in (5, 15):
    for off in (-15, 0):
        s = df[df.offset == off]
        show(f"B. mid change next {h}s (cents) by last-print position, offset {off}s",
             cond_means(s, s["px_bucket"], f"y_{h}s_c"))

# --- C. is the px_vs_mid effect only in stale-quote prints? -----------------
print("\nC. rank IC of px_vs_mid_sp with y_5s, split by whether the print sat at or")
print("   inside its quote (|x|<=0.55) and by seconds since the last print")
rows = []
for off in (-30, -15, -5, 0):
    s = df[df.offset == off]
    for lab, m in (("all", np.ones(len(s), bool)),
                   ("at/inside quote |x|<=0.55", (s.px_vs_mid_sp.abs() <= 0.55).to_numpy()),
                   ("outside quote |x|>0.55", (s.px_vs_mid_sp.abs() > 0.55).to_numpy()),
                   ("print <=0.25s old", (s.sec_since_print <= 0.25).to_numpy()),
                   ("print >1s old", (s.sec_since_print > 1.0).to_numpy())):
        ss = s[m]
        if len(ss) < 500:
            rows.append({"offset_s": off, "subset": lab, "n": len(ss)})
            continue
        lo, hi = ic_boot(ss, "px_vs_mid_sp", "y_5s_c")
        rows.append({"offset_s": off, "subset": lab, "n": len(ss),
                     "ic": ic(ss.px_vs_mid_sp, ss.y_5s_c), "ci_lo": lo, "ci_hi": hi})
print(pd.DataFrame(rows).to_string(index=False, float_format=lambda v: f"{v:.4f}"))
print("   bootstrap CIs in B-D are per row and uncorrected across rows.")

# --- D. recent mid change and 5-second imbalance, in cents -----------------
for off in (-15, 0):
    s = df[df.offset == off].copy()
    s["dmid5_bucket"] = pd.cut(s["dmid_5s_c"], [-np.inf, -0.75, -0.25, 0.25, 0.75, np.inf],
                               labels=["<=-1c", "-0.5c", "0", "+0.5c", ">=+1c"])
    show(f"D1. mid change next 5s by mid change over last 5s, offset {off}s",
         cond_means(s, s["dmid5_bucket"], "y_5s_c"))
    s["dmid30_bucket"] = pd.cut(s["dmid_30s_c"], [-np.inf, -1.75, -0.25, 0.25, 1.75, np.inf],
                                labels=["<=-2c", "-1.5..-0.5c", "0", "+0.5..+1.5c", ">=+2c"])
    show(f"D2. mid change next 15s by mid change over last 30s, offset {off}s",
         cond_means(s, s["dmid30_bucket"], "y_15s_c"))
    s["imb_q"] = pd.qcut(s["imb_5s"].rank(method="first"), 5,
                         labels=["q1 sell", "q2", "q3", "q4", "q5 buy"])
    show(f"D3. mid change next 5s by signed-volume imbalance quintile (last 5s), offset {off}s",
         cond_means(s, s["imb_q"], "y_5s_c"))
