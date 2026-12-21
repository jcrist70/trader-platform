## [0.6.1] — 2026-12-21 — flatten and cover

### Delivers

- **Cover or Flatten on every position row:** closes that position at market for its whole quantity (buy to cover a short, sell a long).
- **Flatten all** in the Positions header: cancels every open order, then closes every position at market, after one confirmation.
- **The order ticket** shows *Cover 100 RGTI MKT (buy)* or *Flatten 10 RGTI MKT (sell)* whenever the selected symbol has a position.
- **Order engine:** `POST /v1/positions/close` and `POST /v1/positions/close-all`, through Alpaca's own close-position calls, so the closing order is always exactly the opposite quantity. Closing reduces risk, so the risk gate does not limit it; every flatten is journaled with its click time. A live account asks before each flatten.
- **The published OpenAPI documents** now list the market, recorder, and trading routes added since 0.4.0, and a test keeps them complete.

### Observe it

- Sell 100 RGTI: the position row shows *Cover*; click it and the position closes, with the buy in *Fills today*.
