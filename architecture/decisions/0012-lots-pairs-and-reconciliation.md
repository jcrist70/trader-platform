# ADR-0012: Lots and pairs; continuous reconciliation with the broker

- **Status:** Accepted (owner direction, 2026-12-21)
- **Date:** 2026-12-21 (amended for 0.7.1 the same day)
- **Elements:** comp.lots, comp.trading, comp.desk, comp.journal

## Context

The owner, verbatim:

> buy/sell, sell/buy operations are in pairs and need to be represented that way (are in v01) and I can buy (n) times and choose which to sell at which price point not forced to sell in order -- so i can buy several times against the trend and recoup losses and keep other positions if i wish

> can not have multiple buy and sell at one time just multiple buys or sells / flatten all, flattens all as one would expect / flatten/cover/sell an individual position affects no other / Partial Exits -- all partial fills in either direction are an option the user will or will not elect to enable

> there are periods of the day (i.e. 1st 10min of the day) where trading can be so violent that partials get filled, not fully reported, and the ledger gets out of sync as Alpaca delays reporting even on their own UI. Alpaca (what ever broker) must be kept in sync with our tools and the user must always be kept informed immediately as information is available or a discrepancy is suspected and all discrepancies must auto-reconcile (current v01 requires user to manually sync with alpaca)

Trader v01 keeps one ledger row per entry and its exit (`LedgerRow`), exits by row, and chooses `day` or `fok` from `allowPartialFill`. Its `syncLedgerWithAlpaca` is manual and rebuilds closed rows first in, first out, which loses the pairing.

## Decision

**Lots.** Every entry order opens its own lot; partial fills of that order build the same lot at a weighted average entry. A lot is closed only by an exit naming it (`intent: exit, lotId`), by Flatten of its symbol, or by Flatten all. An exit always closes the whole lot, so exiting one lot never touches another. One exit may work on a lot at a time.

**Every execution is kept (0.7.1).** The owner: "i really liked seeing the partial fills and when i speak of partial fills, i mean with potential for changing price and/or for not filling the comlet amount". A lot keeps each entry execution (shares, price, time); a pair keeps its entry and exit executions, and its exit price is the average of its exit pieces. An exit that fills in pieces is one pair per lot, not one per piece. Shares an order ended without are recorded as unfilled on the lot (entry) or the pair (exit; those shares stay open in the lot). A piece recovered from an order's totals because the stream missed it is marked as such.

**Pairs.** A closed lot (or the closed part of it) and its exit form a pair with its own P/L. Day P/L is the sum of today's pairs plus the open lots at the broker's price. The first-in-first-out P/L of 0.6.2 is retired.

**One direction per symbol.** While lots are open on one side (or an entry on one side is working), the engine refuses entries on the other side. Reducing is done by exits, never by an opposite entry.

**Partial fills are the user's choice** per order, defaulting from `config/trading.json` (`defaultAllowPartialFill`, default true). Not allowed means fill or kill (`fok`), as in v01; fill or kill cannot be used in extended hours.

**Reconciliation is continuous and automatic.** The engine compares its lots with the broker's orders and positions: every 2 s in the first 15 minutes of the session, while any order is working, while anything disagrees, or while exit shares wait for a late report; every 5 s otherwise; and at once after a fill or a stream reconnect. Rules:

1. A fill the update stream missed is recovered from the account's fill history (0.7.3), one record per execution with its own price and time; each execution is recognised by where it ends in the order (the order's filled total right after it), so the stream and the history never apply the same piece twice, whatever order they arrive in. Only when the history does not have it yet is the gap filled from the order's own totals, priced at `(avg × filled − already applied) ÷ missing` and marked as such. The first start of a day imports today's orders the same way.
2. Fills by another program on the account are external: an addition opens a lot, a reduction closes lots oldest first.
3. Exit or flatten shares that find no lot (the broker sold shares whose purchase it has not reported yet) wait as unmatched exits for the rest of the day, and a late report pairs with them instead of opening a lot. The platform's own new entries never pair with them.
4. Corrections come only from the broker's own order reports. Shares the broker holds that no order explains (for example, carried from a previous day) are not taken into lots: the discrepancy names them, and Flatten closes them. (0.7.0 adopted them after a quiet minute; the owner did not ask for that, and 0.7.1 removed it.)
5. While the broker and lots disagree, the state is *discrepancy*, shown as a banner with the difference and the time it began; it clears by itself. Every recovery, external fill, adoption and recovery to agreement is announced as it happens and journaled.
6. A price is never fabricated: every price comes from a broker report or the broker's own average.

On first start of a day the engine imports today's filled orders as pairs, so the day's P/L survives a restart.

**The quick-dev desk is kept permanently** (owner: "i LIKE the test window, lets keep it around for 'quick-dev' spikes even after implementing the Trader parity version") alongside the R2 parity desk.

## Consequences

- Lots persist in `<instance>/state/lots.json`; the journal gains `lot_opened`, `lot_filled`, `pair_closed`, `unmatched_exit`, and `reconcile_state`.
- `/v1/lots`, `/v1/lots/flatten`, `/v1/lots/flatten-all`, `/v1/lots/reconcile`; the 0.6.1 position-close routes remain as aliases.
- Brackets (a stop and target per lot, as in v01) attach to lots in a later rev.
