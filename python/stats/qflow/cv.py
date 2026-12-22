"""
Chronological walk-forward. Training data may never post-date the test block.

PRIORITY 1 -- what was wrong
----------------------------
The previous splitter took events on BOTH sides of each test block:

    cand = np.concatenate([np.arange(0, lo), np.arange(hi, n)])

so a fold testing March trained on April through August. Purging removes labels
whose [t0, t1] span OVERLAPS the test window, but an event starting in June has
no overlap with March and was kept. Its features encode market structure that
did not exist in March, and the model learned it.

Purging is not a substitute for chronology. It solves label leakage across a
boundary; it cannot solve training on the future.

Results from that splitter did not establish forward performance. Every
walk-forward number produced before this fix should be treated as void.

WHAT THIS DOES
--------------
Per fold:

    train    events whose LABEL RESOLVES (t1) strictly before the test block
             begins. Not t0 -- an event opened before the boundary whose
             outcome is only known afterwards is still future information.
    embargo  a gap before the boundary, because adjacent bars are near copies.
    test     the block itself.

Nothing after the test block is used for training, ever.

FITTING BELONGS INSIDE THE BOUNDARY. This returns indices only; callers must
fit scalers, selection and models on the train indices alone.
fit_transform_guard() makes that checkable rather than assumed, and raises
instead of warning.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd


@dataclass
class Fold:
    k: int
    train: np.ndarray
    test: np.ndarray
    train_end: pd.Timestamp
    test_start: pd.Timestamp
    test_end: pd.Timestamp
    n_dropped_embargo: int
    n_dropped_future: int


class ChronologicalPurged:
    """Anchored or rolling walk-forward, strictly forward in time."""

    def __init__(self, n_folds=6, embargo="30min", expanding=True,
                 min_train=500, train_window=None):
        self.n_folds = n_folds
        self.embargo = (pd.Timedelta(embargo) if isinstance(embargo, str)
                        else embargo)
        self.expanding = expanding
        self.min_train = min_train
        self.train_window = (pd.Timedelta(train_window)
                             if isinstance(train_window, str)
                             else train_window)

    def split(self, t0, t1):
        t0 = pd.DatetimeIndex(t0)
        # pd.Series(...).values on a tz-aware series drops the tz, which then
        # makes every comparison against t0 raise. Go through to_list().
        t1v = pd.DatetimeIndex(pd.Series(t1).to_list())
        if t0.tz is not None and t1v.tz is None:
            t1v = t1v.tz_localize(t0.tz)
        if len(t0) != len(t1v):
            raise ValueError("t0 and t1 must be the same length")

        order = np.argsort(t0.values)
        t0s = t0[order]
        t1s = t1v[order]
        n = len(order)
        edges = np.linspace(0, n, self.n_folds + 1).astype(int)

        for k in range(self.n_folds):
            lo, hi = edges[k], edges[k + 1]
            if hi - lo < 5:
                continue
            test_start = t0s[lo]
            test_end = max(t0s[hi - 1], t1s[lo:hi].max())
            boundary = test_start - self.embargo

            resolved_before = t1s < boundary
            starts_before = t0s < boundary
            train_mask = resolved_before & starts_before
            if not self.expanding and self.train_window is not None:
                train_mask &= (t0s >= boundary - self.train_window)

            n_embargo = int((starts_before & ~resolved_before).sum())
            n_future = int((t0s > test_end).sum())

            train_idx = order[np.where(train_mask)[0]]
            test_idx = order[np.arange(lo, hi)]
            if len(train_idx) < self.min_train:
                continue
            yield Fold(k=k, train=train_idx, test=test_idx,
                       train_end=(t1s[train_mask].max()
                                  if train_mask.any() else pd.NaT),
                       test_start=test_start, test_end=test_end,
                       n_dropped_embargo=n_embargo,
                       n_dropped_future=n_future)

    def describe(self, t0, t1):
        rows = []
        for f in self.split(t0, t1):
            rows.append({"fold": f.k, "n_train": len(f.train),
                         "n_test": len(f.test),
                         "train_ends": str(f.train_end)[:16],
                         "test_start": str(f.test_start)[:16],
                         "test_end": str(f.test_end)[:16],
                         "embargoed": f.n_dropped_embargo,
                         "future_excluded": f.n_dropped_future})
        return pd.DataFrame(rows)


def fit_transform_guard(fit_idx, apply_idx, t0, t1):
    """Raise if anything fitted on fit_idx could have seen apply_idx."""
    t0 = pd.DatetimeIndex(t0)
    t1 = pd.DatetimeIndex(pd.Series(t1).to_list())
    if t0.tz is not None and t1.tz is None:
        t1 = t1.tz_localize(t0.tz)
    fit_max = t1[fit_idx].max()
    apply_min = t0[apply_idx].min()
    if fit_max >= apply_min:
        raise AssertionError(
            f"LEAKAGE: training labels resolve at {fit_max}, not before the "
            f"first test event at {apply_min}.")
    return True


def leakage_report(folds):
    tot_f = sum(f.n_dropped_future for f in folds)
    tot_e = sum(f.n_dropped_embargo for f in folds)
    return (f"chronological constraint excluded {tot_f:,} future events the "
            f"previous splitter included; embargo dropped {tot_e:,} "
            f"unresolved events")


# ----------------------------------------------------------------------------
def make_cv(cfg=None):
    """
    Compatibility shim for callers written against the old API.

    Returns a ChronologicalPurged, NOT the old PurgedWalkForward. Anything
    calling this now gets strictly forward-in-time folds, so previously
    reported numbers will not reproduce -- that is the point.
    """
    if cfg is None:
        from .config import CFG
        cfg = CFG.cv
    return ChronologicalPurged(
        n_folds=getattr(cfg, "n_folds", 6),
        embargo=pd.Timedelta(minutes=getattr(cfg, "embargo_bars", 60)),
        expanding=getattr(cfg, "expanding", True),
        min_train=getattr(cfg, "min_train_events", 500))
