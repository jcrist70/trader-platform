"""
One stateful decision engine, used identically by replay and by live.

PRIORITY 3 -- what was wrong
----------------------------
The labelling pipeline entered at an event candle's CLOSE. That is not the
decision being tested. The real requirement is deciding while the candle is
still developing, from a stream of updates, with the knowledge that a position
may already be open and orders may already be working.

Two systems also existed in parallel -- the backtest loop and shadow mode --
with separate entry logic. Any divergence between them is invisible and
guarantees that the thing validated is not the thing run.

WHAT THIS PROVIDES
------------------
A single class consuming timestamped MarketUpdate and ExecutionEvent objects
and returning a compact Decision:

    WAIT | ENTER_LONG | ENTER_SHORT | HOLD | FLATTEN

with one reason and the relevant price level.

Properties that matter:

  * State is explicit: setup, position, pending orders, invalidation level.
  * Positions change only on FILLS, never on indicator updates. A repeated
    signal while an order is working cannot create a second entry -- that was
    the bug class the previous design invited.
  * Intrabar updates are accepted. The engine distinguishes a DEVELOPING bar
    from a CONFIRMED one and will not treat a provisional value as final
    unless explicitly told it may.
  * Deterministic: the same ordered inputs always produce the same outputs, so
    replay and live cannot diverge.

HISTORICAL VERIFICATION NOTE
----------------------------
Verifying this needs the intrabar inputs the engine consumes. Pine's developing
values change before confirmation, and enabling calc_on_every_tick does not
preserve the original tick sequence across a reload -- so a Pine strategy
cannot serve as the reference. Feed recorded trade prints through
replay_from_trades() instead; that is the only source where the sequence is
reproducible.
"""
from __future__ import annotations

from dataclasses import dataclass, field, asdict
from enum import Enum

import numpy as np
import pandas as pd


class Action(str, Enum):
    WAIT = "WAIT"
    ENTER_LONG = "ENTER_LONG"
    ENTER_SHORT = "ENTER_SHORT"
    HOLD = "HOLD"
    FLATTEN = "FLATTEN"


@dataclass
class MarketUpdate:
    """One observation. `confirmed` marks the close of a completed bar."""
    ts: pd.Timestamp
    price: float
    bar_open: float
    bar_high: float
    bar_low: float
    confirmed: bool = False
    bid: float | None = None
    ask: float | None = None
    volume: float = 0.0
    signed_volume: float = 0.0


@dataclass
class ExecutionEvent:
    """From the broker. The ONLY thing that changes position."""
    ts: pd.Timestamp
    kind: str                # fill | partial | cancel | reject
    side: int                # +1 buy, -1 sell
    qty: int
    price: float
    order_id: str = ""


@dataclass
class Decision:
    ts: pd.Timestamp
    action: Action
    reason: str
    level: float | None = None      # the price that matters for this decision
    qty: int = 0
    stop: float | None = None
    target: float | None = None
    state: str = ""

    def __repr__(self):
        lv = f" @ {self.level:.2f}" if self.level is not None else ""
        return f"<{self.ts:%H:%M:%S} {self.action.value}{lv} · {self.reason}>"

    def to_dict(self):
        d = asdict(self)
        d["ts"] = str(self.ts)
        d["action"] = self.action.value
        return d


@dataclass
class EngineState:
    position: int = 0                 # signed shares, changed only by fills
    avg_px: float = 0.0
    entry_ts: pd.Timestamp | None = None
    bars_held: int = 0
    pending: dict = field(default_factory=dict)   # order_id -> side
    invalidation: float | None = None
    target: float | None = None
    setup: str = ""
    setup_since: pd.Timestamp | None = None
    extreme: float | None = None
    atr: float = 0.0
    last_confirmed_ts: pd.Timestamp | None = None

    def flat(self):
        return self.position == 0 and not self.pending

    def describe(self):
        if self.pending:
            return f"pending({len(self.pending)})"
        if self.position > 0:
            return f"long {self.position}"
        if self.position < 0:
            return f"short {abs(self.position)}"
        return self.setup or "flat"


class DecisionEngine:
    """
    Subclass and implement evaluate_setup(). Everything else -- position
    bookkeeping, duplicate suppression, exits -- is handled here so it cannot
    diverge between replay and live.
    """

    def __init__(self, qty=1000, target_atr=1.0, stop_atr=0.75,
                 max_bars=20, allow_unconfirmed_entry=False,
                 flat_before_close_min=5):
        self.qty = qty
        self.target_atr = target_atr
        self.stop_atr = stop_atr
        self.max_bars = max_bars
        self.allow_unconfirmed_entry = allow_unconfirmed_entry
        self.flat_before_close_min = flat_before_close_min
        self.s = EngineState()
        self.log: list[Decision] = []

    # -- execution: the ONLY path that changes position --------------------
    def on_execution(self, ev: ExecutionEvent):
        if ev.kind in ("cancel", "reject"):
            self.s.pending.pop(ev.order_id, None)
            return
        if ev.kind not in ("fill", "partial"):
            return
        signed = ev.side * ev.qty
        new_pos = self.s.position + signed
        if self.s.position == 0 and new_pos != 0:
            self.s.avg_px = ev.price
            self.s.entry_ts = ev.ts
            self.s.bars_held = 0
            self.s.extreme = ev.price
        elif self.s.position != 0 and np.sign(new_pos) == np.sign(self.s.position):
            tot = abs(self.s.position) + ev.qty
            self.s.avg_px = ((self.s.avg_px * abs(self.s.position)
                              + ev.price * ev.qty) / tot)
        self.s.position = new_pos
        if new_pos == 0:
            self.s.entry_ts = None
            self.s.invalidation = None
            self.s.target = None
            self.s.extreme = None
        if ev.kind == "fill":
            self.s.pending.pop(ev.order_id, None)

    # -- market data -------------------------------------------------------
    def on_update(self, u: MarketUpdate, minutes_to_close: float | None = None
                  ) -> Decision:
        if u.confirmed:
            if (self.s.last_confirmed_ts is None
                    or u.ts > self.s.last_confirmed_ts):
                self.s.last_confirmed_ts = u.ts
                if self.s.position != 0:
                    self.s.bars_held += 1
            self.update_indicators(u)

        if self.s.position != 0 and self.s.extreme is not None:
            self.s.extreme = (max(self.s.extreme, u.price)
                              if self.s.position > 0
                              else min(self.s.extreme, u.price))

        d = self._decide(u, minutes_to_close)
        d.state = self.s.describe()
        self.log.append(d)
        return d

    def _decide(self, u, minutes_to_close):
        # an order is working: never stack another on top of it
        if self.s.pending:
            return Decision(u.ts, Action.WAIT, "order working",
                            level=u.price)

        if self.s.position != 0:
            if (minutes_to_close is not None
                    and minutes_to_close <= self.flat_before_close_min):
                return Decision(u.ts, Action.FLATTEN, "session close",
                                level=u.price, qty=abs(self.s.position))
            if self.s.invalidation is not None:
                hit = (u.price <= self.s.invalidation if self.s.position > 0
                       else u.price >= self.s.invalidation)
                if hit:
                    return Decision(u.ts, Action.FLATTEN, "invalidated",
                                    level=self.s.invalidation,
                                    qty=abs(self.s.position))
            if self.s.target is not None:
                hit = (u.price >= self.s.target if self.s.position > 0
                       else u.price <= self.s.target)
                if hit:
                    return Decision(u.ts, Action.FLATTEN, "target",
                                    level=self.s.target,
                                    qty=abs(self.s.position))
            if self.s.bars_held >= self.max_bars:
                return Decision(u.ts, Action.FLATTEN, "time stop",
                                level=u.price, qty=abs(self.s.position))
            ex = self.exit_signal(u)
            if ex:
                return Decision(u.ts, Action.FLATTEN, ex, level=u.price,
                                qty=abs(self.s.position))
            return Decision(u.ts, Action.HOLD,
                            f"bar {self.s.bars_held}/{self.max_bars}",
                            level=self.s.invalidation)

        if not u.confirmed and not self.allow_unconfirmed_entry:
            return Decision(u.ts, Action.WAIT, "bar developing",
                            level=u.price)
        if (minutes_to_close is not None
                and minutes_to_close <= self.flat_before_close_min):
            return Decision(u.ts, Action.WAIT, "too close to the bell",
                            level=u.price)

        side, reason = self.evaluate_setup(u)
        if side == 0:
            return Decision(u.ts, Action.WAIT, reason or "no setup",
                            level=u.price)
        stop = (u.price - side * self.stop_atr * self.s.atr
                if self.s.atr > 0 else None)
        tgt = (u.price + side * self.target_atr * self.s.atr
               if self.s.atr > 0 else None)
        self.s.invalidation, self.s.target = stop, tgt
        return Decision(u.ts,
                        Action.ENTER_LONG if side > 0 else Action.ENTER_SHORT,
                        reason, level=u.price, qty=self.qty,
                        stop=stop, target=tgt)

    def mark_sent(self, order_id: str, side: int):
        """Call when an order is transmitted, so duplicates are suppressed."""
        self.s.pending[order_id] = side

    # -- to implement ------------------------------------------------------
    def update_indicators(self, u: MarketUpdate):
        """Called on confirmed bars only. Maintain self.s.atr and any state."""
        raise NotImplementedError

    def evaluate_setup(self, u: MarketUpdate) -> tuple[int, str]:
        """Return (+1 | -1 | 0, reason)."""
        raise NotImplementedError

    def exit_signal(self, u: MarketUpdate) -> str | None:
        return None


# ----------------------------------------------------------------------------
def replay_from_bars(engine, bars, atr, intrabar=0, session_minutes_left=None):
    """
    Drive the engine from bars. intrabar > 0 synthesises that many developing
    updates per bar between open and close.

    Fills are modelled at the decision price. Real fills differ, which is what
    replay_from_trades exists for.
    """
    o, h, l, c = (bars["open"].to_numpy(), bars["high"].to_numpy(),
                  bars["low"].to_numpy(), bars["close"].to_numpy())
    idx = bars.index
    a = np.asarray(atr)
    out = []
    oid = 0
    for i in range(len(bars)):
        mtc = (session_minutes_left[i]
               if session_minutes_left is not None else None)
        for k in range(intrabar):
            frac = (k + 1) / (intrabar + 1)
            px = o[i] + (c[i] - o[i]) * frac
            u = MarketUpdate(idx[i], float(px), o[i], h[i], l[i],
                             confirmed=False)
            engine.s.atr = float(a[i]) if np.isfinite(a[i]) else 0.0
            d = engine.on_update(u, mtc)
            out.append(d)
            _apply(engine, d, idx[i], px, oid)
            oid += 1
        u = MarketUpdate(idx[i], float(c[i]), o[i], h[i], l[i], confirmed=True)
        engine.s.atr = float(a[i]) if np.isfinite(a[i]) else 0.0
        d = engine.on_update(u, mtc)
        out.append(d)
        _apply(engine, d, idx[i], c[i], oid)
        oid += 1
    return out


def _apply(engine, d, ts, px, oid):
    if d.action in (Action.ENTER_LONG, Action.ENTER_SHORT):
        side = 1 if d.action == Action.ENTER_LONG else -1
        engine.mark_sent(str(oid), side)
        engine.on_execution(ExecutionEvent(ts, "fill", side, d.qty, px,
                                           str(oid)))
    elif d.action == Action.FLATTEN and engine.s.position != 0:
        side = -int(np.sign(engine.s.position))
        engine.mark_sent(str(oid), side)
        engine.on_execution(ExecutionEvent(ts, "fill", side,
                                           abs(engine.s.position), px,
                                           str(oid)))


def decisions_to_trades(log):
    """Collapse a decision log into round-trip trades."""
    rows, open_d = [], None
    for d in log:
        if d.action in (Action.ENTER_LONG, Action.ENTER_SHORT):
            open_d = d
        elif d.action == Action.FLATTEN and open_d is not None:
            side = 1 if open_d.action == Action.ENTER_LONG else -1
            rows.append({"entry_ts": open_d.ts, "exit_ts": d.ts, "side": side,
                         "entry_px": open_d.level, "exit_px": d.level,
                         "reason": d.reason,
                         "gross_bps": (d.level - open_d.level) / open_d.level
                         * side * 1e4})
            open_d = None
    return pd.DataFrame(rows)
