# tradeAgent v01 features under review

Trade Agent's screens and agent on the platform (0.25.0, R3 first slice) are tradeAgent v01's own, copied unchanged except where `SOURCE.json` lists. They run on the Tutor's platform wiring: the master's replay of a recorded day and the order engine's built-in `sim` account, which fills against that replay (ADR-0023). The agent is v01's StrategyRuntime, strategy catalog and RiskEngine, driven as v01's `deskRuntime.ts` drove them. Each v01 part the platform does not honour yet is listed here and decided one at a time, as for the Tutor (`apps/tutor/REVIEW.md`): **re-add**, **leave out**, or **later**.

| # | Feature | State on the platform | Decision |
|---|---|---|---|
| 1 | Replay with modelled intra-bar ticks (v01 PlaybackController) | Replaced: the master replays the recorded trades and quotes (as in the Tutor) | Leave out (as the Tutor, owner 2026-12-26) |
| 2 | v01's fill engine and historic order adapter | Replaced: the order engine's simulator fills against the replay (at the touch on arrival, at the limit when resting) | open |
| 3 | v01's in-memory ledger | Replaced: the sim account's lots and pairs, shown with the replayed day's times; orders named `agent` in the record | open |
| 4 | Fill delay max | Removed from the screen | Left out (as the Tutor, owner 0.16.7) |
| 5 | Speed 50× | Removed: the master's replay goes to 30× | open |
| 6 | Strategy warm-up from revealed candles only (Warmup input, default from the strategy) | As v01: the strategy sees the candles revealed since Load, so a 23-bar warm-up means no trade before about 09:53 | Done differently (owner, 0.29.0): seeded with the day's pre-market candles at Load, so it decides from the 09:30 candle on; Warmup counts them |
| 7 | Risk limits from the environment (max position 500, staleness 60 s, 30 orders a minute) | Fixed at v01's defaults | open |
| 8 | Mode badge "Paper (P2)" | "Paper (later)": the agent trades the simulator account only; the order engine refuses an `agent` order on any other account | Later (R3, after batch tests) |
| 13 | Tol ($) — fills | Applies to the agent's entries since 0.28.0: the limit is the touch plus or minus Tol; manual Long and Short stay at the touch, as in the Tutor | Re-added for the agent (0.28.0) |
| 12 | Strategies in code only | A person's own are rules, with a test on stored days (0.28.0, ADR-0029); code is planned | Re-added differently (owner, 2026-12-30) |
| 14 | JC BB 3's walk kept from one run and day to the next | Fixed (0.30.0): every run starts without a walk, on the desk and in a test | Bug in v01, fixed |
| 9 | Backtest mode, batch tests, honest-edge metrics (OOS, walk-forward, Deflated Sharpe) | Not on the platform yet | Later (R3) |
| 10 | Pine v6 transpile and trade-for-trade parity | Not on the platform yet | Later (R3) |
| 11 | Tutor and Trade Agent open at once | They share the person's one replay and sim account: a Load in one moves the other | open |

## Notes

1–3. Same as the Tutor's items 1, 10 and 11: the platform replays what really traded and fills against the recorded quotes; nothing is made up.
6. In v01 the replay started at the open with no history for the strategy; the platform already holds the day's 04:00–09:30 candles (the Tutor's warm-up), so the strategy could start the session warm.
11. One person, one replay: the Tutor and the agent both use the master's replay and the `sim` account of the person's cell.
