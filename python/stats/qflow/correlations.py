# correlations_v1 -- one consistent correlation table: Spearman rho, session-bootstrap CI, BH q

import sys, numpy as np, pandas as pd
sym = sys.argv[1] if len(sys.argv) > 1 else "RGTI"
from qflow.transition import bh
rng = np.random.default_rng(20260917)
N = pd.read_csv(f"reports/entry_study_{sym}.csv")
E = pd.read_csv(f"reports/episode_bands_{sym}.csv")
N["episode"] = E.set_index(E.index)["date"].iloc[0:0].astype(str) if False else None
# rebuild episode key in entry_study row order (same groupby(date) iteration as entry_study)
keys = []
have = set(N.date)
for d, g in E.groupby("date"):
    if d in have:
        keys += list(d + " " + g.start_et)
N["episode"] = keys[:len(N)]
X = pd.read_csv(f"reports/exit_study_{sym}.csv"); X = X[X.kind == "EXIT"]
X = X[["episode", "elapsed_min", "pnl_c", "mfe_c", "giveback_c", "sec_since_mfe", "mom5_c", "mom15_c", "mom30_c",
       "px_vs_mid_sp", "ema9_dist_atr", "mid_dist_atr", "bb_pos_fav", "ema9_slope_fav", "bar_dir_atr", "sec_in_min"]]
X = X.rename(columns=lambda c: c if c == "episode" else "EXIT_" + c)
D = N.merge(X, on="episode", how="left")
D["dollars_per_share_c"] = D["realized_$"] / E.set_index(E.date + " " + E.start_et).loc[D.episode, "max_qty"].to_numpy() * 100
consequence = {"EXIT_elapsed_min", "EXIT_pnl_c", "EXIT_mfe_c", "EXIT_giveback_c", "EXIT_sec_since_mfe"}
feats = [c for c in D.columns if c not in ("date", "episode", "win", "realized_$", "entry60_c", "dollars_per_share_c")]
dates = np.array(sorted(D.date.unique())); H1 = D.date.isin(dates[: len(dates) // 2])
def rho(x, y):
    ok = x.notna() & y.notna()
    return x[ok].rank().corr(y[ok].rank()) if ok.sum() > 10 else np.nan
def boot_rho(df, f, y, B=1000):
    idx = {d: np.flatnonzero(df.date.to_numpy() == d) for d in dates}
    v = []
    for _ in range(B):
        pick = np.concatenate([idx[d] for d in rng.choice(dates, len(dates))])
        s = df.iloc[pick]; v.append(rho(s[f], s[y]))
    v = np.array(v); v = v[np.isfinite(v)]
    if len(v) < 100:
        return np.array([np.nan, np.nan]), np.nan
    return np.percentile(v, [2.5, 97.5]), 2 * min((v <= 0).mean(), (v >= 0).mean())
rows = []
for f in feats:
    for y in ("win", "dollars_per_share_c", "entry60_c"):
        yy = D[y].astype(float)
        r = rho(D[f], yy); ci, p = boot_rho(D.assign(**{y: yy}), f, y)
        rows.append({"variable": f, "timing": "EXIT (consequence of the trade)" if f in consequence else ("AT EXIT" if f.startswith("EXIT_") else "AT ENTRY"),
                     "outcome": y, "rho": r, "ci_lo": ci[0], "ci_hi": ci[1], "p_boot": max(p, 1 / 1000) if np.isfinite(p) else np.nan,
                     "rho_H1": rho(D.loc[H1, f], yy[H1]), "rho_H2": rho(D.loc[~H1, f], yy[~H1])})
T = pd.DataFrame(rows)
T["q_BH"] = bh(T.p_boot.to_numpy())
T["replicates"] = np.sign(T.rho_H1) == np.sign(T.rho_H2)
T["abs_rho"] = T.rho.abs()
pd.set_option("display.width", 220)
print(f"== {sym}: {len(D)} episodes. Spearman rho (effect size) with session-bootstrap 95% CI; q_BH over all {len(T)} tests ==")
print("   |rho| guide: 0.1 weak, 0.3 moderate, 0.5 strong. rho^2 = share of rank variance shared.")
for tm in ("AT ENTRY", "AT EXIT", "EXIT (consequence of the trade)"):
    s = T[T.timing == tm].sort_values("abs_rho", ascending=False)
    print(f"\n-- {tm} --")
    print(s.drop(columns=["timing", "abs_rho"]).to_string(index=False, float_format=lambda v: f"{v:.3f}"))
print("\n-- passing: q_BH < 0.10, CI excludes 0, same sign in both halves, and |rho| >= 0.10 --")
ok = T[(T.q_BH < 0.10) & ((T.ci_lo > 0) | (T.ci_hi < 0)) & T.replicates & (T.abs_rho >= 0.10)]
print(ok.sort_values("abs_rho", ascending=False).drop(columns="abs_rho").to_string(index=False, float_format=lambda v: f"{v:.3f}") if len(ok) else "  none")
T.drop(columns="abs_rho").to_csv(f"reports/correlations_{sym}.csv", index=False)
