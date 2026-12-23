# tradeTutor v01 features under review

The tutor's screens on the platform (0.16.1) are tradeTutor v01's own, copied unchanged except where `SOURCE.json` lists. They run on the master's replay of a recorded day and on the order engine's built-in `sim` account, which fills against that replay (ADR-0023). Each v01 control the platform does not honour yet is listed here, and decided one at a time, as for Trader (`apps/trader/REVIEW.md`): **re-add** (redesigned, as an order-engine or simulator rule where it touches orders, with a test), **leave out**, or **later**.

| # | Feature | State on the platform | Decision |
|---|---|---|---|
| 1 | Intra ticks (modelled ticks inside each bar) | Shown, no effect: the replay plays the recorded trades and quotes themselves | open: explained to the owner (0.16.7), recommend leave out |
| 2 | Fill delay (0–5 s) | Removed from the screen (0.16.7) | Left out (owner, 0.16.7) |
| 3 | Tol | Shown, not applied: entries are a limit at the touch at the click | Shelved (owner, 0.16.7) |
| 4 | Stop loss / take profit on FIRE (bracket) | Hidden (0.16.7) | Shelved (owner, 0.16.7) |
| 5 | Arm exit (Exit $) | Hidden (0.16.7) | Shelved (owner, 0.16.7) |
| 6 | Clear ledger | Works (0.16.6): clears the sim account's closed trades, asks first; open positions and the record stay | Re-added (owner, 0.16.6) |
| 7 | Lee–Ready DualVol by minute (from quotes) | The DV row is gone from session assist (0.16.7) | Left out (owner, 0.16.7) |
| 8 | Footprint (tick-rule buy/sell per bar) | Works (0.16.6): built from the replayed trades; Buy / Sell / Δ Vol panes draw | Re-added (owner, 0.16.6) |
| 9 | "Paper (next)" badge | Shown, inert (as in v01) | open |
| 10 | Quotes modelled from trade prints (hist-trade+model) | Replaced: the recorded NBBO quotes are used (hist-nbbo) | open |
| 11 | Fill at the limit price (v01's HistoricOrderAdapter) | Replaced by the simulator's rules: at the touch on arrival, at the limit when resting (ADR-0023) | open |
| 13 | Pre-market warm-up | Works (0.16.6): a day without pre-market bars gets its 04:00–09:30 bars from history at Load (stored for good) | Re-added (owner, 0.16.6) |
| 14 | Recording practice trades | New (0.16.6): a Recording switch in the ledger bar; off, practice trades do not reach the platform's record | Added (owner, 0.16.6) |
| 12 | Select Bar / Reset rewinding the session | Works (0.16.7): the replay starts again, paused, at the chosen bar, and the practice account is rewound with it: trades after that bar are undone, working orders canceled; the record keeps every line and notes the rewind | Re-added (owner, 0.16.7) |

## Notes for each

1. **Intra ticks.** v01 replayed only 1-minute bars, so to make a candle move during its minute it invented `n` prices per bar along a path from open through high and low to close, and filled orders against those made-up prices. The platform replays every recorded trade and quote of the day, so the candle forms from what really traded and the simulator fills against the real quotes: there is nothing to invent and the control has no effect. Recommend **leave out**.
2. **Fill delay.** Left out (owner). If ever re-added, it would be measured from live click-to-fill times in the record (tradeStat), not a random delay.
3. **Tol.** Same question as Trader's item 6; decide once for both.
4–5. **Stop / target, Arm.** Same as Trader's items 4–5; on the platform these become order-engine rules the simulator and the broker both carry.
6. **Clear ledger.** Practice history is kept. A "new practice session" view that starts the ledger at a chosen time is the likely replacement.
7–8. **DualVol and footprint.** The master already computes Trader's buy/sell split from the recorded day (`/v1/market/dualvol`); wiring it to the tutor's panes is the likely re-add.
10–11. Recorded quotes and the simulator's rules are deliberate (no price is made up); listed so the change is visible.
12. **Rewind.** The simulator and the order engine keep the account as it was before each order's first fill since the Load; Select Bar and Reset go back to the latest one before the chosen bar. Clear forgets these points, so a rewind never brings cleared trades back. Reveal All moves forward and undoes nothing.
