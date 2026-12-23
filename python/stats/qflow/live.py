"""
Live inference: persist a trained model, score a rolling bar buffer, and prove
the live feature path matches the backtest path.

    python -m qflow.live train         # fit on all symbols, save artifact
    python -m qflow.live parity        # how long must the buffer be?
    python -m qflow.live demo          # score the last N bars as if live

Then from tradeTutor:

    from qflow.live import LiveModel
    lm = LiveModel.load()
    sig = lm.predict(buffer_df)        # buffer_df = recent bars, oldest first
    # sig.p_up, sig.p_down, sig.action, sig.drivers, sig.stop, sig.target

TWO THINGS THIS MODULE EXISTS TO PREVENT
----------------------------------------
1. FEATURE DRIFT. If live features are computed by different code than
   backtest features, the edge silently evaporates and nothing tells you.
   So predict() calls the SAME build_features() the backtest calls -- there is
   no second implementation to drift. What can still differ is HISTORY LENGTH,
   which is what `parity` measures.

2. WARMUP MISMATCH. Training bars are RTH-only, concatenated across days. The
   rolling(100) and ema100 at 09:30 therefore span the PREVIOUS RTH SESSION,
   not premarket. Seeding the live buffer with premarket bars produces features
   the model has never seen. Seed with yesterday's RTH tail instead.

The action is advisory. p_up / p_down / drivers are exposed deliberately so the
output can be used as an indicator feeding your own judgement rather than as a
black box that must be obeyed.
"""
from __future__ import annotations

import argparse
import json
import pickle
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier

from . import io as qio
from .build import BASE_GROUPS
from .config import BARS_DIR, CFG, DATA, PRIMARY, SYMBOLS
from .features import atr, build_features
from .train import META, feature_cols, load_dataset

ARTIFACT = DATA / "live_model.pkl"

# Rolling windows in features.py top out at 100 bars, and ema100 is recursive.
# parity mode measures the deviation empirically; this is the default.
MIN_BUFFER = 500   # empirical: see parity_check(). Session-reset features
                   # (VWAP, cumdelta_sess) need the FULL current session in
                   # the buffer; ema100 needs ~300 more to converge.


# ----------------------------------------------------------------------------
@dataclass
class Signal:
    """One bar's output. Everything a discretionary trader would want to see."""
    timestamp: pd.Timestamp
    price: float
    p_up: float
    p_down: float
    p_flat: float
    action: str                  # "long" | "short" | "flat"
    confidence: float
    atr: float
    target: float | None = None
    stop: float | None = None
    max_bars: int = 20
    drivers: list = field(default_factory=list)
    warnings: list = field(default_factory=list)

    def __repr__(self):
        d = " | ".join(f"{k}={v:+.2f}" for k, v in self.drivers[:4])
        return (f"<{self.timestamp:%H:%M} {self.action.upper():5s} "
                f"p_up={self.p_up:.3f} p_dn={self.p_down:.3f} "
                f"px={self.price:.2f} tgt={self.target} stop={self.stop} | {d}>")

    def to_dict(self):
        return {"timestamp": str(self.timestamp), "price": self.price,
                "p_up": self.p_up, "p_down": self.p_down,
                "action": self.action, "confidence": self.confidence,
                "target": self.target, "stop": self.stop,
                "atr": self.atr, "drivers": self.drivers,
                "warnings": self.warnings}


# ----------------------------------------------------------------------------
class LiveModel:
    def __init__(self, model, cols, meta):
        self.model = model
        self.cols = cols
        self.meta = meta
        self.classes = list(model.classes_)
        self._ci = {c: i for i, c in enumerate(self.classes)}

    # -- persistence ------------------------------------------------------
    def save(self, path=ARTIFACT):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "wb") as f:
            pickle.dump({"model": self.model, "cols": self.cols,
                         "meta": self.meta}, f)
        with open(path.with_suffix(".json"), "w") as f:
            json.dump(self.meta, f, indent=2, default=str)
        return path

    @classmethod
    def load(cls, path=ARTIFACT):
        with open(path, "rb") as f:
            d = pickle.load(f)
        return cls(d["model"], d["cols"], d["meta"])

    # -- inference --------------------------------------------------------
    def features_for(self, buffer: pd.DataFrame) -> pd.Series:
        """
        Features for the LAST bar of the buffer, via the backtest code path.

        `buffer` must be bars oldest-first with the same columns pull.py
        produces, indexed by tz-aware timestamp.
        """
        X, _ = build_features(buffer, groups=BASE_GROUPS, hmm_model=None)
        return X.iloc[-1]

    def predict(self, buffer: pd.DataFrame, threshold=None) -> Signal:
        threshold = threshold or self.meta.get("threshold", 0.60)
        warnings = []
        if len(buffer) < MIN_BUFFER:
            warnings.append(
                f"buffer {len(buffer)} < {MIN_BUFFER}: rolling features are "
                "not fully converged; signal is unreliable")

        row = self.features_for(buffer)
        missing = [c for c in self.cols if c not in row.index]
        if missing:
            raise ValueError(f"missing features: {missing[:5]}")

        x = row.reindex(self.cols).to_numpy(float).reshape(1, -1)
        if not np.isfinite(x).any():
            warnings.append("all features NaN -- buffer likely too short")
        proba = self.model.predict_proba(x)[0]

        p_up = float(proba[self._ci[1]]) if 1 in self._ci else 0.0
        p_dn = float(proba[self._ci[-1]]) if -1 in self._ci else 0.0
        p_fl = float(proba[self._ci[0]]) if 0 in self._ci else 0.0

        action = "flat"
        if p_up >= threshold and p_up > p_dn:
            action = "long"
        elif p_dn >= threshold and p_dn > p_up:
            action = "short"

        px = float(buffer["close"].iloc[-1])
        a = float(atr(buffer, CFG.labels.atr_window).iloc[-1])
        target = stop = None
        if action == "long":
            target = round(px + CFG.labels.pt_atr * a, 2)
            stop = round(px - CFG.labels.sl_atr * a, 2)
        elif action == "short":
            target = round(px - CFG.labels.pt_atr * a, 2)
            stop = round(px + CFG.labels.sl_atr * a, 2)

        # session sanity
        ts = buffer.index[-1]
        mins = (ts - ts.normalize()).total_seconds() / 60 - 13 * 60 - 30
        if mins < 0 or mins > 390:
            warnings.append(f"bar is outside RTH ({mins:.0f} min from 09:30); "
                            "model was trained on RTH only")

        return Signal(timestamp=ts, price=px, p_up=p_up, p_down=p_dn,
                      p_flat=p_fl, action=action,
                      confidence=float(max(p_up, p_dn)), atr=a,
                      target=target, stop=stop,
                      max_bars=CFG.labels.max_bars,
                      drivers=self._drivers(row), warnings=warnings)

    def _drivers(self, row: pd.Series, n=6):
        """
        Which features are most unusual right now, by training z-score.

        This is the INSIGHT channel: not "what does the model say" but "what is
        abnormal about this bar". Usable as an indicator independent of whether
        you take the trade.
        """
        mu = self.meta.get("feat_mean", {})
        sd = self.meta.get("feat_std", {})
        out = []
        for c in self.cols:
            v = row.get(c)
            s = sd.get(c, 0)
            if v is None or not np.isfinite(v) or not s:
                continue
            out.append((c, float((v - mu.get(c, 0)) / s)))
        out.sort(key=lambda t: -abs(t[1]))
        return out[:n]


# ----------------------------------------------------------------------------
def train_and_save(symbols=None, threshold=0.60, drop_flow=True):
    """
    Fit on every available symbol and persist.

    Uses ALL symbols including RGTI: cross-symbol was the validation design,
    but for production you want every observation you have. The honest
    out-of-sample estimate still comes from train.py --cross-symbol.
    """
    symbols = symbols or SYMBOLS
    ds = load_dataset(symbols)
    cols = feature_cols(ds, drop_flow=drop_flow, drop_hmm=True)
    X = ds[cols].to_numpy(float)
    keep = np.array([np.unique(c[np.isfinite(c)]).size >= 2 for c in X.T])
    cols = [c for c, k in zip(cols, keep) if k]

    m = HistGradientBoostingClassifier(
        max_iter=300, learning_rate=0.05, max_depth=4, min_samples_leaf=60,
        l2_regularization=1.0, random_state=0)
    m.fit(ds[cols].to_numpy(float), ds["y"].to_numpy(),
          sample_weight=ds["w"].to_numpy())

    sub = ds[cols]
    meta = {
        "trained_at": datetime.utcnow().isoformat(),
        "symbols": symbols, "n_events": len(ds), "n_features": len(cols),
        "threshold": threshold, "drop_flow": drop_flow,
        "pt_atr": CFG.labels.pt_atr, "sl_atr": CFG.labels.sl_atr,
        "max_bars": CFG.labels.max_bars, "cost_bps": CFG.labels.cost_bps,
        "train_start": str(ds.index.min()), "train_end": str(ds.index.max()),
        "feat_mean": sub.mean(numeric_only=True).to_dict(),
        "feat_std": sub.std(numeric_only=True).to_dict(),
    }
    lm = LiveModel(m, cols, meta)
    p = lm.save()
    print(f"saved {p}")
    print(f"  events   {len(ds):,}   features {len(cols)}")
    print(f"  barriers pt={CFG.labels.pt_atr} sl={CFG.labels.sl_atr} "
          f"bars={CFG.labels.max_bars}  threshold={threshold}")
    return lm


# ----------------------------------------------------------------------------
def parity_check(symbol=PRIMARY, buffers=(120, 150, 200, 250, 400, 600),
                 n_test=200):
    """
    How long must the live buffer be?

    Backtest features see the ENTIRE history. Live features see a truncated
    buffer. For rolling(100) windows the two agree once the buffer exceeds 100.
    For ema100 -- recursive from series start -- they never agree exactly, they
    converge. So "bit for bit" is the wrong target; the right question is the
    buffer length at which the residual is small relative to feature scale.

    Prints max |z-deviation| per buffer length. Pick the shortest length where
    it is negligible (< ~0.01 sigma) and use that in production.
    """
    bars = qio.load_symbol(BARS_DIR, symbol)
    bars = bars[~bars.index.duplicated(keep="last")].sort_index()
    print(f"parity check on {symbol}: {len(bars):,} bars\n")

    full, _ = build_features(bars, groups=BASE_GROUPS, hmm_model=None)
    scale = full.std(numeric_only=True).replace(0, np.nan)
    test_idx = range(len(bars) - n_test, len(bars))

    print(f"{'buffer':>7} {'max z-dev':>11} {'median z-dev':>13}  worst feature")
    print("-" * 62)
    results = {}
    for B in buffers:
        devs = []
        worst_feat, worst_val = None, 0.0
        for i in list(test_idx)[::10]:
            if i - B < 0:
                continue
            win = bars.iloc[i - B + 1:i + 1]
            live, _ = build_features(win, groups=BASE_GROUPS, hmm_model=None)
            a, b = live.iloc[-1], full.iloc[i]
            d = ((a - b).abs() / scale).replace([np.inf, -np.inf], np.nan)
            d = d.dropna()
            if len(d):
                devs.append(d.max())
                if d.max() > worst_val:
                    worst_val, worst_feat = d.max(), d.idxmax()
        if devs:
            results[B] = (float(np.max(devs)), float(np.median(devs)))
            print(f"{B:>7} {np.max(devs):>11.5f} {np.median(devs):>13.5f}"
                  f"  {worst_feat}")

    ok = [b for b, (mx, _) in results.items() if mx < 0.01]
    print()
    if ok:
        print(f"RECOMMENDED MIN BUFFER: {min(ok)} bars "
              f"(max deviation < 0.01 sigma)")
    else:
        print("No tested buffer got under 0.01 sigma. Use the longest and "
              "inspect the worst feature above.")
    print("\nSeed the buffer with the PREVIOUS RTH SESSION's bars, not "
          "premarket: training features never saw premarket data.")
    return results


# ----------------------------------------------------------------------------
def demo(symbol=PRIMARY, n=40, buffer=MIN_BUFFER):
    """Replay recent bars through the live path, one bar at a time."""
    lm = LiveModel.load()
    bars = qio.load_symbol(BARS_DIR, symbol).sort_index()
    print(f"replaying last {n} bars of {symbol} through the LIVE path\n")
    fired = 0
    for i in range(len(bars) - n, len(bars)):
        win = bars.iloc[max(0, i - buffer + 1):i + 1]
        if len(win) < buffer:
            continue
        s = lm.predict(win)
        if s.action != "flat":
            fired += 1
            print(s)
    print(f"\n{fired} signals in {n} bars "
          f"({fired / n * 390:.1f}/day equivalent)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["train", "parity", "demo"])
    ap.add_argument("--threshold", type=float, default=0.60)
    ap.add_argument("--symbol", default=PRIMARY)
    ap.add_argument("--n", type=int, default=40)
    a = ap.parse_args()
    if a.mode == "train":
        train_and_save(threshold=a.threshold)
    elif a.mode == "parity":
        parity_check(a.symbol)
    else:
        demo(a.symbol, a.n)


if __name__ == "__main__":
    main()
