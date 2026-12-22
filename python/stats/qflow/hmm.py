"""
Diagonal-covariance Gaussian HMM, implemented here rather than pulled from a
library for one reason: control over CAUSALITY.

Most HMM libraries hand you smoothed posteriors (gamma) or a Viterbi path.
Both use the ENTIRE series -- including bars after t -- to decide the state at
t. Using them as features is lookahead. It produces a backtest that looks
extraordinary and a live system that does nothing. This module exposes:

    fit(X)            -- Baum-Welch on TRAIN DATA ONLY
    filter(X)         -- forward-only posteriors P(state_t | x_1..x_t)
    smooth(X)         -- forward-backward, FOR DIAGNOSIS ONLY, never features

Your Pine "HMM Enhanced" dots must be checked for the same property. If they
repaint, everything you have inferred from their colour is contaminated.
"""
from __future__ import annotations

import numpy as np

LOG_EPS = -1e300


def _logsumexp(a, axis=None, keepdims=False):
    m = np.max(a, axis=axis, keepdims=True)
    m = np.where(np.isfinite(m), m, 0.0)
    out = m + np.log(np.sum(np.exp(a - m), axis=axis, keepdims=True))
    if not keepdims:
        out = np.squeeze(out, axis=axis)
    return out


class GaussianHMM:
    """n_states x n_features diagonal Gaussian emissions."""

    def __init__(self, n_states=3, n_iter=60, tol=1e-4, seed=7,
                 min_self_transition=0.0, var_floor=1e-6):
        self.K = n_states
        self.n_iter = n_iter
        self.tol = tol
        self.seed = seed
        self.min_self = min_self_transition
        self.var_floor = var_floor
        self.means_ = None
        self.vars_ = None
        self.startprob_ = None
        self.transmat_ = None
        self.fitted_ = False

    # -- emissions ----------------------------------------------------------
    def _log_emission(self, X):
        """(T, K) log N(x_t | mu_k, diag(var_k))"""
        X = np.asarray(X, dtype=float)
        T, D = X.shape
        out = np.empty((T, self.K))
        for k in range(self.K):
            var = self.vars_[k]
            d = X - self.means_[k]
            out[:, k] = -0.5 * (
                D * np.log(2 * np.pi)
                + np.sum(np.log(var))
                + np.sum(d * d / var, axis=1)
            )
        return out

    # -- init ---------------------------------------------------------------
    def _init(self, X):
        rng = np.random.default_rng(self.seed)
        T, D = X.shape
        # quantile-based init on the first feature keeps states ordered-ish
        order = np.argsort(X[:, 0])
        chunks = np.array_split(order, self.K)
        self.means_ = np.vstack([X[c].mean(axis=0) for c in chunks])
        self.means_ += rng.normal(0, 1e-6, self.means_.shape)
        gv = X.var(axis=0) + self.var_floor
        self.vars_ = np.tile(gv, (self.K, 1))
        self.startprob_ = np.full(self.K, 1.0 / self.K)
        self.transmat_ = np.full((self.K, self.K), 0.1 / max(self.K - 1, 1))
        np.fill_diagonal(self.transmat_, 0.9)
        self.transmat_ /= self.transmat_.sum(axis=1, keepdims=True)

    # -- forward / backward -------------------------------------------------
    def _forward(self, logB):
        T = logB.shape[0]
        la = np.empty((T, self.K))
        lstart = np.log(np.maximum(self.startprob_, 1e-300))
        ltrans = np.log(np.maximum(self.transmat_, 1e-300))
        la[0] = lstart + logB[0]
        for t in range(1, T):
            la[t] = _logsumexp(la[t - 1][:, None] + ltrans, axis=0) + logB[t]
        return la, ltrans

    def _backward(self, logB, ltrans):
        T = logB.shape[0]
        lb = np.zeros((T, self.K))
        for t in range(T - 2, -1, -1):
            lb[t] = _logsumexp(ltrans + logB[t + 1][None, :] + lb[t + 1][None, :],
                               axis=1)
        return lb

    # -- fit ----------------------------------------------------------------
    def fit(self, X):
        X = np.asarray(X, dtype=float)
        X = np.nan_to_num(X, nan=0.0, posinf=0.0, neginf=0.0)
        self._init(X)
        T, D = X.shape
        prev_ll = -np.inf

        for _ in range(self.n_iter):
            logB = self._log_emission(X)
            la, ltrans = self._forward(logB)
            lb = self._backward(logB, ltrans)
            ll = _logsumexp(la[-1], axis=0)

            lgamma = la + lb
            lgamma -= _logsumexp(lgamma, axis=1, keepdims=True)
            gamma = np.exp(lgamma)

            # xi accumulation
            xi = np.zeros((self.K, self.K))
            for t in range(T - 1):
                m = (la[t][:, None] + ltrans
                     + logB[t + 1][None, :] + lb[t + 1][None, :])
                m -= _logsumexp(m.ravel(), axis=0)
                xi += np.exp(m)

            self.startprob_ = gamma[0] / gamma[0].sum()
            self.transmat_ = xi / np.maximum(xi.sum(axis=1, keepdims=True), 1e-300)
            if self.min_self > 0:
                for k in range(self.K):
                    if self.transmat_[k, k] < self.min_self:
                        rest = 1.0 - self.min_self
                        off = self.transmat_[k].copy()
                        off[k] = 0.0
                        s = off.sum()
                        self.transmat_[k] = (off / s * rest) if s > 0 else rest / (self.K - 1)
                        self.transmat_[k, k] = self.min_self

            w = gamma.sum(axis=0)[:, None]
            self.means_ = (gamma.T @ X) / np.maximum(w, 1e-300)
            for k in range(self.K):
                d = X - self.means_[k]
                self.vars_[k] = ((gamma[:, k][:, None] * d * d).sum(axis=0)
                                 / max(gamma[:, k].sum(), 1e-300))
            self.vars_ = np.maximum(self.vars_, self.var_floor)

            if abs(ll - prev_ll) < self.tol * max(abs(prev_ll), 1.0):
                break
            prev_ll = ll

        # order states by mean of first feature for stable labelling
        idx = np.argsort(self.means_[:, 0])
        self.means_ = self.means_[idx]
        self.vars_ = self.vars_[idx]
        self.startprob_ = self.startprob_[idx]
        self.transmat_ = self.transmat_[np.ix_(idx, idx)]
        self.fitted_ = True
        return self

    # -- inference ----------------------------------------------------------
    def filter(self, X):
        """CAUSAL. P(state_t | x_1..x_t). This is what features may use."""
        X = np.nan_to_num(np.asarray(X, dtype=float), nan=0.0,
                          posinf=0.0, neginf=0.0)
        logB = self._log_emission(X)
        la, _ = self._forward(logB)
        la = la - _logsumexp(la, axis=1, keepdims=True)
        return np.exp(la)

    def smooth(self, X):
        """NON-CAUSAL. Diagnosis only. Never feed to a model."""
        X = np.nan_to_num(np.asarray(X, dtype=float), nan=0.0,
                          posinf=0.0, neginf=0.0)
        logB = self._log_emission(X)
        la, ltrans = self._forward(logB)
        lb = self._backward(logB, ltrans)
        lg = la + lb
        lg -= _logsumexp(lg, axis=1, keepdims=True)
        return np.exp(lg)

    def expected_dwell(self):
        """1 / (1 - p_kk): mean bars spent in each state once entered."""
        p = np.clip(np.diag(self.transmat_), 0, 1 - 1e-9)
        return 1.0 / (1.0 - p)

    def effective_episodes(self, T):
        """Rough count of independent regime episodes in T bars.

        This is the number that actually bounds what you can learn about
        regime-conditional behaviour -- not the bar count.
        """
        return float(T / np.mean(self.expected_dwell()))
