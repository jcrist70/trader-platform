"""
Figure out WHY the pull is failing, without guessing.

    python -m qflow.diagnose

Runs four escalating checks and tells you which layer broke:

  1. Credential shape  -- is the key clean, or does it carry a smart quote,
                          stray space, or truncation from copy/paste?
  2. Account / auth    -- do these keys authenticate at all?
  3. IEX data          -- data access with the free feed. Works on every plan.
  4. SIP data          -- the feed you actually need. Requires Algo Trader Plus.

The IEX-vs-SIP comparison is the discriminator:

  IEX fails too        -> credentials or account problem, not a subscription one
  IEX works, SIP fails -> keys are fine; the SIP entitlement is not on THIS key's
                          account. Paper and live dashboards issue separate keys,
                          and a data subscription attaches to one account.

Never prints your secret.
"""
from __future__ import annotations

import sys
import traceback
from datetime import datetime, timedelta, timezone

from .env import (KEY_NAMES, describe, get_credentials, get_feed,
                  load_env)


def _hr(t):
    print(f"\n--- {t} " + "-" * max(0, 60 - len(t)))


def main():
    print("=" * 68)
    print("ALPACA CONNECTION DIAGNOSTIC")
    print("=" * 68)

    # 1 ------------------------------------------------------------------
    _hr("1. credential shape")
    loaded = load_env()
    if loaded:
        print(f"  loaded from .env: {sorted(loaded)}")
    else:
        print("  no .env found (using shell environment)")

    key, sec, kname, sname = get_credentials(with_source=True)
    print(f"  key    from {kname or '(none found)'}: {describe(key)}")
    print(f"  secret from {sname or '(none found)'}: {describe(sec)}")
    print(f"  data feed: {get_feed()}")
    import os as _os
    others = [n for n in KEY_NAMES if _os.environ.get(n) and n != kname]
    if others:
        print(f"  note: other key names also set and IGNORED: {others}")

    if not key or not sec:
        sys.exit("\n  STOP: credentials not set. Create a .env file "
                 "(see below) or export them.")
    if len(key) < 16:
        print("  !! key looks short -- possible truncated paste")
    if len(sec) < 32:
        print("  !! secret looks short -- possible truncated paste")

    # 2 ------------------------------------------------------------------
    _hr("2. authentication (trading API)")
    try:
        from alpaca.trading.client import TradingClient
        for paper in (True, False):
            label = "paper" if paper else "live"
            try:
                acct = TradingClient(key, sec, paper=paper).get_account()
                print(f"  {label:5s}: OK  account={acct.id} "
                      f"status={acct.status}")
            except Exception as exc:
                print(f"  {label:5s}: FAIL  {type(exc).__name__}: "
                      f"{str(exc)[:160]}")
    except ImportError:
        print("  alpaca-py not installed")

    # 3/4 ----------------------------------------------------------------
    from alpaca.data.enums import DataFeed
    from alpaca.data.historical import StockHistoricalDataClient
    from alpaca.data.requests import StockTradesRequest

    client = StockHistoricalDataClient(key, sec)
    end = datetime.now(timezone.utc) - timedelta(days=7)
    start = end - timedelta(minutes=30)

    for feed, name in ((DataFeed.IEX, "3. IEX feed (free tier)"),
                       (DataFeed.SIP, "4. SIP feed (Algo Trader Plus)")):
        _hr(name)
        try:
            req = StockTradesRequest(symbol_or_symbols="AAPL", start=start,
                                     end=end, feed=feed, limit=10)
            res = client.get_stock_trades(req)
            df = res.df
            n = 0 if df is None else len(df)
            print(f"  OK -- {n} trades returned")
        except Exception as exc:
            msg = str(exc)
            print(f"  FAIL  {type(exc).__name__}")
            print(f"  {msg[:400]}")
            if "401" in msg or "authoriz" in msg.lower():
                print("  -> 401: credentials rejected at the edge. Usually a "
                      "malformed header (stray quote/space) or wrong key pair.")
            if "403" in msg or "subscription" in msg.lower():
                print("  -> 403: keys are valid but this account lacks the "
                      "SIP entitlement.")

    _hr("what to do")
    print("""  Both IEX and SIP fail
    -> credential problem. Regenerate the key pair in the Alpaca dashboard
       and paste into .env with no quotes and no trailing space.

  IEX OK, SIP 403/401
    -> the SIP subscription is not on this key's account. Check whether you
       generated the keys from the PAPER dashboard while the Algo Trader Plus
       subscription sits on the LIVE account (or vice versa). Generate keys
       from the account that holds the subscription.

  Both OK
    -> credentials and entitlement are fine; the earlier failure was
       transient. Re-run the pull.""")

    print("""
  .env format -- put this at the project root, no quotes:

      APCA_API_KEY_ID=PKXXXXXXXXXXXXXXXXXX
      APCA_API_SECRET_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
""")


if __name__ == "__main__":
    main()
