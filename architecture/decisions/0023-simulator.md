# ADR-0023: The simulator is a broker the order engine trades

- **Status:** Accepted (owner, 2026-12-22: "do this: Next in R1 is the tutor's simulator: fills against replayed quotes, with the session clock at 1×–30×")
- **Date:** 2026-12-22
- **Elements:** comp.sim, comp.replay, comp.trading, app.tutor

## Context

tradeTutor v01 filled practice orders in its own process (`HistoricOrderAdapter`), against quotes modelled from trade prints, with its own fill engine and ledger. The platform records real quotes and replays them in the master at 1×–30× (ADR-0013), and its order engine is the only place orders are made (ADR-0001), with one set of rules (ADR-0021).

## Decision

- **The simulator stands in for the broker, not for the order engine.** It lives in the master, next to the replay it fills against, and speaks the part of Alpaca's trading API the order engine already uses: REST under `/sim/v2/…` and the `trade_updates` stream at `/sim/stream`, on the master's port. Practice orders therefore go through the same order engine, rules, risk gate, lots, P/L, reconcile and record as live ones; only the fills are simulated.
- **A built-in account, `sim`,** after the configured ones, in DEV and TEST only (PROD refuses it). It needs no keys: the order engine presents the platform's record token, which only the master and the order engine can read. The first account (the desk's) never takes it; requests name it with `?profile=sim` (ADR-0022). Live Trader does not list it; the tutor trades it.
- **Fill rules,** stated in `services/master/src/sim/sim.ts` so they can be reviewed one by one like Trader's:
  1. Fills happen only while a replay is loaded (playing or paused), against its quotes. Starting part-way through a day sets the book as it stood then.
  2. Market: whole, at the replayed touch on arrival (buy at the ask, sell at the bid).
  3. A limit that can trade on arrival: whole, at the touch, never worse than the limit.
  4. A limit that cannot: fill-or-kill and IOC are canceled at once; a day order rests until a replayed quote reaches it, then fills whole at its limit.
  5. No replayed quote for the symbol: rejected. No price is made up.
  6. Whole fills; quote sizes and queue position are not modelled (tradeTutor v01 also filled whole).
  7. The broker's timestamps are this machine's clock, so the order engine's trading day holds; every order and fill also carries `session_time`, the replay clock when it happened.
- **The session clock is the replay's** (1×, 2×, 5×, 10×, 30×, pause). The sim account's market clock is open while a replay is loaded.
- **Recording is the owner's choice for practice (0.16.6).** A broker account is always recorded. The `sim` account has a switch (`/v1/record-mode`, the tutor's Recording button): off, its orders and fills do not reach the platform's record (the order engine's own journal still logs them, marked unrecorded); the switch itself is recorded, so the record shows where a gap began and ended. Its ledger can be cleared (`/v1/lots/clear`: closed pairs only; open lots and the record stay). Neither is possible on a broker account.
- **Rewind (0.16.7, owner: "select bar is important").** The tutor's Select Bar and Reset rewind the practice account with the replay: the simulator and the order engine each keep the account as it was before each order's first fill since the Load, and go back to the one before the earliest fill after the chosen replay time (`POST /v1/lots/rewind`, sim only); working orders placed after it are canceled. The record keeps every line and adds a `rewound to …` note naming the undone orders. Clear forgets the rewind points.
- **State** (cash from $100,000, positions, today's orders and fills) is kept in `state/sim.json`, so a master restart does not lose positions the order engine's lots hold.

## Consequences

- One order path for live and practice; what is measured in practice is the platform's own behaviour.
- Fill realism is limited to rules 2–6; partial fills by quote size and queue position are later decisions, made on recorded data.
