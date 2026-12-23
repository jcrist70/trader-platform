# Engine drift: Trader v01, tradeTutor v01, tradeAgent v01

Generated 2026-12-22T17:17:25.011Z by `pnpm drift engines` (ADR-0017). Each scenario runs through each app's own engine, unchanged, on the same scripted broker: an order rests until the scenario fills it, a cancel succeeds, an exit fills at the touch.

| App | Commit | Engine files | Uncommitted when copied |
|---|---|---|---|
| Trader v01 | 936b68d | 22 | 0 |
| tradeTutor v01 | a643a85 | 24 | 0 |
| tradeAgent v01 | 9212f86 | 17 | 0 |

**12 scenarios: the three engines agree on 6 and differ on 6.**

| Scenario | Trader v01 | tradeTutor v01 | tradeAgent v01 | Same? |
|---|---|---|---|---|
| **Long entry fills; exit** (`entry-fill-exit`) | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; row closed 100 @ 15.00; broker ends flat | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; row closed 100 @ 15.00; broker ends flat | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; row closed 100 @ 15.00; broker ends flat | yes |
| **Short entry fills; cover** (`short-fill-cover`) | sell 100 lim 15.00 fok; row short 100 @ 15.00; buy 100 market; row closed 100 @ 15.01; broker ends flat | sell 100 lim 15.00 fok; row short 100 @ 15.00; buy 100 market; row closed 100 @ 15.01; broker ends flat | sell 100 lim 15.00 fok; row short 100 @ 15.00; buy 100 market; row closed 100 @ 15.01; broker ends flat | yes |
| **Click while the session is closed** (`closed`) | refused: “Market Closed”; broker ends flat | refused: “Session closed”; broker ends flat | refused: “Session closed”; broker ends flat | yes |
| **Resting long, ask moves two ticks against a one-tick tolerance** (`tol-two-ticks`) | buy 100 lim 15.01 day; cancel at step 2; broker ends flat | buy 100 lim 15.01 day; cancel at step 2; broker ends flat | buy 100 lim 15.01 day; cancel at step 2; broker ends flat | yes |
| **Tolerance of half a cent; ask moves one tick** (`tol-sub-tick`) | buy 100 lim 15.01 day; broker ends flat | buy 100 lim 15.01 day; cancel at step 1; broker ends flat | buy 100 lim 15.01 day; cancel at step 1; broker ends flat | no: Trader vs tradeTutor + tradeAgent |
| **Ask moves exactly one tick against a one-tick tolerance, at a price where cents do not add exactly in binary** (`tol-one-tick-float`) | buy 100 lim 14.29 day; broker ends flat | buy 100 lim 14.29 day; cancel at step 1; broker ends flat | buy 100 lim 14.29 day; cancel at step 1; broker ends flat | no: Trader vs tradeTutor + tradeAgent |
| **Ask moves one tick between the click and the submit; then one more** (`moved-one-tick-before-submit`) | buy 100 lim 15.02 day; cancel at step 1; broker ends flat | buy 100 lim 15.02 day; broker ends flat | buy 100 lim 15.02 day; broker ends flat | no: Trader vs tradeTutor + tradeAgent |
| **Ask moves two ticks between the click and the submit** (`moved-two-ticks-before-submit`) | refused: “Price moved past tol”; broker ends flat | buy 100 lim 15.03 day; broker ends flat | buy 100 lim 15.03 day; broker ends flat | no: Trader vs tradeTutor + tradeAgent |
| **Partial fill of 40, then the ask moves past tolerance** (`partial-then-tol`) | buy 100 lim 15.01 day; cancel at step 2; row long 40 @ 15.01; **broker ends long 40** | buy 100 lim 15.01 day; cancel at step 2; row long 40 @ 15.01; **broker ends long 40** | buy 100 lim 15.01 day; cancel at step 2; row long 40 @ 15.01; **broker ends long 40** | yes |
| **Partial fill of 40, rest cancelled by tolerance, then exit** (`partial-then-exit`) | buy 100 lim 15.01 day; cancel at step 2; row long 40 @ 15.01; sell 40 market; row closed 40 @ 15.02; broker ends flat | buy 100 lim 15.01 day; cancel at step 2; row long 40 @ 15.01; sell 40 market; row closed 40 @ 15.02; broker ends flat | buy 100 lim 15.01 day; cancel at step 2; row long 40 @ 15.01; sell 40 market; row closed 40 @ 15.02; broker ends flat | yes |
| **Exit when the broker holds 60 of the ledger row’s 100 shares** (`exit-broker-holds-less`) | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 60 market; row closed 60 @ 15.00, 40 left open; broker ends flat | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; row closed 100 @ 15.00; **broker ends short 40** | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; row closed 100 @ 15.00; **broker ends short 40** | no: Trader vs tradeTutor + tradeAgent |
| **Two exit clicks at once** (`double-exit`) | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; exit refused: “An exit for this RGTI row is already in flight”; row closed 100 @ 15.00; broker ends flat | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; sell 100 market; row closed 100 @ 15.00; row closed 100 @ 15.00; **broker ends short 100** | buy 100 lim 15.01 fok; row long 100 @ 15.01; sell 100 market; sell 100 market; row closed 100 @ 15.00; row closed 100 @ 15.00; **broker ends short 100** | no: Trader vs tradeTutor + tradeAgent |

Compared: orders sent (type, side, quantity, limit, time in force), cancels and when, ledger rows, refusals, exit refusals, and the position the broker ends with. Message wording is not compared.

## Time recorded for a fill

- Trader v01: passes no time; the ledger stamps its own clock (live: the session’s time).
- tradeTutor v01: passes no time; its ledger stamps this machine’s clock, so a replayed trade is recorded at the time it was practised, not the session time.
- tradeAgent v01: passes the replayed quote’s session time to the ledger.

## Scenarios

- `entry-fill-exit`: long 100, tol 0.02, full only (fok), click 15.00/15.01; steps: 1. fill to 100, 2. exit
- `short-fill-cover`: short 100, tol 0.02, full only (fok), click 15.00/15.01; steps: 1. fill to 100, 2. exit
- `closed`: long 100, tol 0.02, full only (fok), click 15.00/15.01, session closed; steps: none
- `tol-two-ticks`: long 100, tol 0.01, partial fills allowed (day), click 15.00/15.01; steps: 1. book 15.01/15.02, 2. book 15.02/15.03
- `tol-sub-tick`: long 100, tol 0.005, partial fills allowed (day), click 15.00/15.01; steps: 1. book 15.01/15.02
- `tol-one-tick-float`: long 100, tol 0.01, partial fills allowed (day), click 14.28/14.29; steps: 1. book 14.29/14.30
- `moved-one-tick-before-submit`: long 100, tol 0.01, partial fills allowed (day), click 15.00/15.01, book 15.01/15.02 at submit; steps: 1. book 15.02/15.03
- `moved-two-ticks-before-submit`: long 100, tol 0.01, partial fills allowed (day), click 15.00/15.01, book 15.02/15.03 at submit; steps: none
- `partial-then-tol`: long 100, tol 0.01, partial fills allowed (day), click 15.00/15.01; steps: 1. fill to 40, 2. book 15.02/15.03
- `partial-then-exit`: long 100, tol 0.01, partial fills allowed (day), click 15.00/15.01; steps: 1. fill to 40, 2. book 15.02/15.03, 3. exit
- `exit-broker-holds-less`: long 100, tol 0.02, full only (fok), click 15.00/15.01, broker holds 60; steps: 1. fill to 100, 2. exit
- `double-exit`: long 100, tol 0.02, full only (fok), click 15.00/15.01; steps: 1. fill to 100, 2. exit twice
