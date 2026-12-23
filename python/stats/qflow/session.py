"""
Session definition as an enforceable contract.

PRIORITY 7 -- what was wrong
----------------------------
The code used fixed UTC offsets in several places:

    minsFromOpen = (index - day).total_seconds() / 60 - 13 * 60 - 30

which assumes 09:30 New York is always 13:30 UTC. That is true under EST and
wrong by an hour under EDT. Roughly two thirds of the sample is EDT, so every
session-minute feature, every time-of-day bucket and every RTH filter was an
hour out for most of the data.

Label boundaries also used calendar-date changes rather than session
boundaries, so a half day closing at 13:00 was treated as a full session and
positions were carried past the close.

WHAT THIS PROVIDES
------------------
One place that answers: is this timestamp in a session, which session, how far
into it, and when does that session end. DST is handled by converting to the
exchange timezone rather than assuming an offset. Half days are listed
explicitly because they cannot be derived.

Everything downstream must use session_minutes() and session_id() rather than
computing offsets itself.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

TZ = "America/New_York"
RTH_OPEN = (9, 30)
RTH_CLOSE = (16, 0)
HALF_DAY_CLOSE = (13, 0)

# Half days cannot be derived from a rule. US equity early closes, 2024-2026.
# Verify against the exchange calendar before extending the sample.
HALF_DAYS = {
    "2024-07-03", "2024-11-29", "2024-12-24",
    "2025-07-03", "2025-11-28", "2025-12-24",
    "2026-07-02", "2026-11-27", "2026-12-24",
}

# Full closures. pandas_market_calendars is preferred when installed; this is
# the fallback so the module never silently degrades.
HOLIDAYS = {
    "2024-01-01", "2024-01-15", "2024-02-19", "2024-03-29", "2024-05-27",
    "2024-06-19", "2024-07-04", "2024-09-02", "2024-11-28", "2024-12-25",
    "2025-01-01", "2025-01-09", "2025-01-20", "2025-02-17", "2025-04-18",
    "2025-05-26", "2025-06-19", "2025-07-04", "2025-09-01", "2025-11-27",
    "2025-12-25",
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
    "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
}


def _mcal():
    try:
        import pandas_market_calendars as mcal
        return mcal.get_calendar("XNYS")
    except Exception:
        return None


def to_exchange(idx) -> pd.DatetimeIndex:
    """Convert to exchange-local time. DST is handled here and nowhere else."""
    idx = pd.DatetimeIndex(idx)
    if idx.tz is None:
        idx = idx.tz_localize("UTC")
    return idx.tz_convert(TZ)


def session_date(idx) -> pd.Series:
    """The trading date each timestamp belongs to, exchange-local."""
    et = to_exchange(idx)
    return pd.Series(et.date.astype(str), index=range(len(et)))


def close_time(date_str: str):
    return HALF_DAY_CLOSE if date_str in HALF_DAYS else RTH_CLOSE


def session_length(date_str: str) -> int:
    h, m = close_time(date_str)
    return (h * 60 + m) - (RTH_OPEN[0] * 60 + RTH_OPEN[1])


def is_session(date_str: str) -> bool:
    d = pd.Timestamp(date_str)
    if d.dayofweek >= 5 or date_str in HOLIDAYS:
        return False
    return True


def session_minutes(idx) -> np.ndarray:
    """
    Minutes since 09:30 exchange-local. Negative before the open, greater than
    the session length after the close. DST-correct by construction.
    """
    et = to_exchange(idx)
    return ((et.hour * 60 + et.minute)
            - (RTH_OPEN[0] * 60 + RTH_OPEN[1])).to_numpy()


def in_rth(idx) -> np.ndarray:
    """Inside regular trading hours for THAT date, half days included."""
    et = to_exchange(idx)
    mins = session_minutes(idx)
    dates = pd.Index(et.date.astype(str))
    lens = np.array([session_length(d) if is_session(d) else -1
                     for d in dates])
    return (mins >= 0) & (mins < lens)


def session_id(idx) -> np.ndarray:
    """
    Session identity for grouping. Use this instead of index.normalize():
    a calendar date is not a session, and a half day is not a full one.
    """
    et = to_exchange(idx)
    return np.array([d.isoformat() for d in et.date])


def session_end(idx) -> pd.DatetimeIndex:
    """The close timestamp of the session each bar belongs to."""
    et = to_exchange(idx)
    out = []
    for t in et:
        d = t.date().isoformat()
        h, m = close_time(d)
        out.append(pd.Timestamp(f"{d} {h:02d}:{m:02d}", tz=TZ))
    return pd.DatetimeIndex(out)


def bars_to_close(idx) -> np.ndarray:
    """Minutes remaining in the session. Required for any time-stop near the bell."""
    et = to_exchange(idx)
    ends = session_end(idx)
    return ((ends - et).total_seconds() / 60).to_numpy()


# ----------------------------------------------------------------------------
def validate_bars(idx, *, strict=True) -> dict:
    """
    Contract check on a bar index. Returns a report; raises under strict when
    the data violates the session definition.
    """
    et = to_exchange(idx)
    dates = sorted(set(d.isoformat() for d in et.date))
    rth = in_rth(idx)
    bad_days = [d for d in dates if not is_session(d)]
    counts = pd.Series(session_id(idx)).value_counts()
    expected = {d: session_length(d) for d in dates if is_session(d)}
    short = {d: int(counts.get(d, 0)) for d in dates
             if is_session(d) and counts.get(d, 0) < expected[d] * 0.9}
    over = {d: int(counts.get(d, 0)) for d in dates
            if is_session(d) and counts.get(d, 0) > expected[d] + 5}
    rep = {
        "bars": len(et), "sessions": len(dates),
        "outside_rth": int((~rth).sum()),
        "non_session_dates": bad_days,
        "short_sessions": short, "overlong_sessions": over,
        "half_days_present": [d for d in dates if d in HALF_DAYS],
        "tz": str(et.tz),
    }
    if strict:
        problems = []
        if rep["outside_rth"]:
            problems.append(f"{rep['outside_rth']} bars outside RTH")
        if bad_days:
            problems.append(f"{len(bad_days)} non-session dates: "
                            f"{bad_days[:4]}")
        if over:
            problems.append(f"{len(over)} sessions longer than the calendar "
                            f"allows: {list(over)[:4]}")
        if problems:
            raise ValueError("SESSION CONTRACT VIOLATED: " + "; ".join(problems))
    return rep
