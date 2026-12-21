## [0.6.2] — 2026-12-21 — day P/L

### Delivers

- **Day P/L in the Positions header,** whether or not anything is open: realized P/L from today's fills plus open P/L at live prices. Hover it for realized and open per symbol and shares traded.
- **The order engine computes realized P/L** (`GET /v1/pnl`, and a `pnl` event on the `orders` channel after each fill): today's fills matched first in, first out per symbol, long and short. A position carried from a previous day enters at its previous close; without one, those shares are left out and the result says so. Contracts 0.4.2 (`DayPnl`, `Position.lastdayPrice`).

### Observe it

- After today's RGTI short at 12.85 and cover at 12.83: *Day +$2.00*.
