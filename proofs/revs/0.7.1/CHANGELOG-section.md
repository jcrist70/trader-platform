## [0.7.1] — 2026-12-21 — every fill piece shown; reconciliation trimmed

### Delivers

- **Every execution is shown as Alpaca reported it.** Under each lot an *in* line lists its pieces (shares @ price, time); under each closed trade an *in* and an *out* line. A flatten or exit that fills in two transactions shows both, and the trade's exit price is their average. An exit that fills in pieces is one trade, not one per piece. An order that ends short shows *unfilled N*; for an exit, those shares stay open in the lot. A piece recovered from the order's totals because the update stream missed it is marked with *.
- **Reconciliation trimmed to the core:** detect, tell you at once, and correct only from Alpaca's own order reports. Removed: taking unexplained shares into a lot after a quiet minute, and undoing it later. Shares held from before today now show in the banner (*no order today*), and Flatten on that symbol closes them.
- Exit shares waiting for a late report no longer count as a disagreement, never pair with your own new entries, and expire at the end of the day.
- Contracts 0.5.1: `FillPiece`; `Lot.fills` and `Lot.unfilled`; `TradePair.entryFills`, `exitFills`, `unfilled`, `closedBy`.

### Observe it

- Buy or flatten during a fast market: the lot or trade lists each piece with its own price and time.
