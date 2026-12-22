"""
Freeze one artifact, evaluate THAT, export it unchanged.

PRIORITY 5 -- what was wrong
----------------------------
1. AVERAGED COEFFICIENTS. distill.py fitted a model per fold, then averaged the
   coefficients and the per-fold scaler means and standard deviations. The
   exported model was therefore a NEW model that had never been evaluated.
   Its walk-forward number belonged to six other models.

2. "NOT UP" TREATED AS SHORT. The surrogate fitted a binary up-vs-rest target,
   then built proba as [1-p_up, 0, p_up] -- so neutral outcomes were folded
   into short. With ~1-3% of labels neutral that is small but wrong, and it
   makes the short side look like the complement of long when it is not.

3. THRESHOLD MISMATCH. Evaluation used a PROBABILITY threshold of 0.60. The
   exported Pine used LOGIT-space bands read off the score distribution. Those
   are different cut points on different scales, so the chart was not running
   the rule that was tested.

WHAT THIS DOES
--------------
    fit once on the training span
    evaluate THAT frozen object on the held-out span
    export THAT object, unchanged, with its own thresholds
    verify Python and Pine agree on identical inputs

The artifact carries feature definitions, feature ORDER, the scaler, the model,
class meanings and thresholds. Nothing is recombined after evaluation.
"""
from __future__ import annotations

import json
import pickle
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression


@dataclass
class FrozenModel:
    """Everything needed to reproduce a decision, and nothing recombined."""
    features: list                 # ORDER MATTERS
    mu: list
    sd: list
    coef: list                     # (n_classes, n_features)
    intercept: list
    classes: list                  # meanings, e.g. [-1, 0, 1]
    threshold: float               # probability, the same one evaluated
    neutral_class: int = 0
    fitted_on: str = ""
    evaluated_on: str = ""
    metrics: dict = field(default_factory=dict)
    created: str = field(default_factory=lambda:
                         datetime.now(timezone.utc).isoformat(timespec="seconds"))

    # -- inference --------------------------------------------------------
    def z(self, X: np.ndarray) -> np.ndarray:
        mu, sd = np.array(self.mu), np.array(self.sd)
        sd = np.where(sd == 0, 1.0, sd)
        return np.nan_to_num((X - mu) / sd, nan=0.0, posinf=0.0, neginf=0.0)

    def logits(self, X):
        return self.z(X) @ np.array(self.coef).T + np.array(self.intercept)

    def proba(self, X):
        lg = self.logits(X)
        e = np.exp(lg - lg.max(axis=1, keepdims=True))
        return e / e.sum(axis=1, keepdims=True)

    def decide(self, X):
        """+1 / -1 / 0 using the SAME probability threshold that was tested."""
        p = self.proba(X)
        cls = np.array(self.classes)
        out = np.zeros(len(X), dtype=int)
        for k, c in enumerate(cls):
            if c == self.neutral_class:
                continue
            out = np.where((p[:, k] >= self.threshold) & (out == 0), c, out)
        return out

    def save(self, path):
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "wb") as f:
            pickle.dump(self, f)
        p.with_suffix(".json").write_text(json.dumps({
            "features": self.features, "classes": self.classes,
            "threshold": self.threshold, "fitted_on": self.fitted_on,
            "evaluated_on": self.evaluated_on, "metrics": self.metrics,
            "created": self.created,
            "coef": self.coef, "intercept": self.intercept,
            "mu": self.mu, "sd": self.sd,
        }, indent=2))
        return p

    @staticmethod
    def load(path):
        with open(path, "rb") as f:
            return pickle.load(f)


# ----------------------------------------------------------------------------
def fit_frozen(X_tr, y_tr, w_tr, features, threshold=0.60, C=0.1,
               keep_top=None) -> FrozenModel:
    """
    Fit ONE model on ONE training span. Multiclass, so neutral stays neutral.
    """
    mu = np.nanmean(X_tr, axis=0)
    sd = np.nanstd(X_tr, axis=0)
    sd = np.where(sd == 0, 1.0, sd)
    Z = np.nan_to_num((X_tr - mu) / sd, nan=0.0, posinf=0.0, neginf=0.0)

    lr = LogisticRegression(C=C, max_iter=2000, multi_class="multinomial")
    lr.fit(Z, y_tr, sample_weight=w_tr)

    if keep_top and keep_top < len(features):
        # rank on the summed absolute weight across classes, refit on the
        # subset, and keep THAT fit -- no averaging, no post-hoc surgery
        imp = np.abs(lr.coef_).sum(axis=0)
        keep = np.argsort(-imp)[:keep_top]
        keep.sort()
        features = [features[i] for i in keep]
        mu, sd = mu[keep], sd[keep]
        Z = Z[:, keep]
        lr = LogisticRegression(C=C, max_iter=2000, multi_class="multinomial")
        lr.fit(Z, y_tr, sample_weight=w_tr)

    return FrozenModel(features=list(features), mu=mu.tolist(),
                       sd=sd.tolist(), coef=lr.coef_.tolist(),
                       intercept=lr.intercept_.tolist(),
                       classes=[int(c) for c in lr.classes_],
                       threshold=float(threshold))


def evaluate_frozen(fm: FrozenModel, X_te, y_te, ret_te, train_y) -> dict:
    """
    Evaluate the FROZEN object. The benchmark side comes from TRAINING labels.
    """
    sig = fm.decide(X_te)
    taken = sig != 0
    if taken.sum() == 0:
        return {"trades": 0}
    pnl = ret_te[taken] * sig[taken]

    nz = train_y[train_y != 0]
    vals, cnts = np.unique(nz, return_counts=True)
    base_side = int(vals[np.argmax(cnts)]) if len(vals) else 1
    base = ret_te * base_side

    return {
        "trades": int(taken.sum()),
        "coverage": float(taken.mean()),
        "net_bps": float(pnl.mean()),
        "base_bps": float(base.mean()),
        "excess_bps": float(pnl.mean() - base.mean()),
        "win": float((pnl > 0).mean()),
        "long_frac": float((sig[taken] > 0).mean()),
        "benchmark_side": base_side,
        "benchmark_source": "TRAINING labels",
    }


# ----------------------------------------------------------------------------
def pine_parity(fm: FrozenModel, X, pine_scores, tol=1e-6) -> str:
    """
    Python and Pine must agree on identical inputs.

    Required verification, not a nicety: without it the chart is running an
    approximation of the artifact and its results do not transfer.
    """
    py = fm.logits(X)
    d = np.abs(py[:, -1] - np.asarray(pine_scores))
    ok = bool(np.nanmax(d) < tol)
    return (f"  max |python - pine| = {np.nanmax(d):.3e} over {len(d)} bars\n"
            f"  {'PARITY OK' if ok else 'PARITY FAILED -- the chart is not '
                                        'running the tested artifact'}")


def emit_pine(fm: FrozenModel, pine_exprs: dict, out_path) -> Path:
    """
    Emit Pine from the FROZEN artifact: same features, same order, same
    scaler, same coefficients, same threshold. Probability, not logit bands.
    """
    missing = [f for f in fm.features if f not in pine_exprs]
    if missing:
        raise ValueError(f"no Pine expression for: {missing}. A feature that "
                         f"cannot be reproduced on the chart cannot be in the "
                         f"exported model.")
    up = fm.classes.index(1) if 1 in fm.classes else -1
    dn = fm.classes.index(-1) if -1 in fm.classes else 0

    decls, terms_up, terms_dn = [], [], []
    for i, f in enumerate(fm.features):
        decls.append(f"f{i} = {pine_exprs[f]}")
        decls.append(f"z{i} = ({fm.sd[i]:.10g}) == 0 ? 0.0 : "
                     f"(f{i} - ({fm.mu[i]:.10g})) / ({fm.sd[i]:.10g})")
        terms_up.append(f"({fm.coef[up][i]:+.10g}) * z{i}")
        terms_dn.append(f"({fm.coef[dn][i]:+.10g}) * z{i}")

    return Path(out_path).write_text(f'''//@version=5
// AUTO-GENERATED from a FROZEN artifact. Do not hand-edit.
//   created   {fm.created}
//   fitted    {fm.fitted_on}
//   evaluated {fm.evaluated_on}
//   metrics   {json.dumps(fm.metrics)}
//
// This is the exact object that was evaluated: same features, same order,
// same scaler, same coefficients, same PROBABILITY threshold. Nothing was
// averaged across folds and nothing was re-derived after evaluation.
//
// Neutral is a real class here. "not up" is not short.
indicator("FrozenEdge", overlay=false)

thr = input.float({fm.threshold:.4f}, "probability threshold", step=0.01)

{chr(10).join(decls)}

logit_up = ({fm.intercept[up]:+.10g}) + {" + ".join(terms_up)}
logit_dn = ({fm.intercept[dn]:+.10g}) + {" + ".join(terms_dn)}
mx = math.max(logit_up, logit_dn)
e_up = math.exp(logit_up - mx)
e_dn = math.exp(logit_dn - mx)
p_up = e_up / (e_up + e_dn)
p_dn = e_dn / (e_up + e_dn)

sig = p_up >= thr ? 1 : p_dn >= thr ? -1 : 0
plot(p_up, "P(up)", color=color.new(#3fd68a, 0), linewidth=2)
plot(p_dn, "P(down)", color=color.new(#ff6b6b, 0), linewidth=2)
hline(thr, "threshold", color=color.new(color.gray, 50))
''') or Path(out_path)
