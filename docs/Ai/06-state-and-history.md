# State and history

## Where things stand (2026-12-30)

- **Platform 0.25.1:** rev PASS (155 tests), written to the Mac.
- **Last ship the owner confirmed:** 0.24.6 (c0117c5). He has since committed "naming" (0.24.8) and "adding agent" (0.25.0), and was shipping 0.25.1 when these docs were written. Check `git log` on the Mac and the version in a screen title rather than assuming.
- **Accounts:** paper-1 and paper-2 (Alpaca paper, the owner's). The `sim` account is built in. Members add their own paper keys in My account.
- **Members:** the owner, plus a test member on a test MacBook, "JC-TestMac-1" in the README's example. 2-step is required on AWS, and everyone enrols at their next sign-in.
- **Market data:** the owner's Alpaca data key, SIP when subscribed. Members share the owner's data or use their own key, with IEX when they have no SIP subscription.

### On the owner's side

- Confirm the GitHub `prod` environment and watch the first GitHub ship. The OIDC trust has been fixed but not yet seen working.
- Test the Tutor's Pause on the test MacBook. The lag was fixed in 0.22.3 and is unconfirmed by him.
- Reload old tabs after each ship.
- Open WEB1:443 beyond the LAN when he chooses.

## Milestones by version (full detail in `docs/CHANGELOG.md`)

| Versions | What arrived |
|---|---|
| 0.1–0.8 | A0 architecture: two services, modes, contracts, credential store, order engine, paper trading, lots, pairs, reconciliation |
| 0.9–0.13 | R0 harness: stats service (trendstat), golden tapes, history fills, MDX import, drift matrices, data folder, Parquet compaction |
| 0.14–0.17 | R1: the record; Trader's screens (0.15); the simulator and the Tutor (0.16); tradeStat v0 (0.17) |
| 0.18–0.19 | Community on the home network: practice together, the coach (AI), Tools hub |
| 0.20 | Cells per member (ADR-0027), gateway, TLS, shared market data |
| 0.21 | AWS: trader.coindrivendev.com (ADR-0028); practice in PROD; TP_PUBLIC_URL |
| 0.22 | My account (multi paper accounts, passcode, devices); coach keys per person; SIP/IEX per person; Tutor pause and lag fixes; `pnpm core1`; SSM key cache 5 min |
| 0.23.0 | 2-step (TOTP, QR, recovery codes, re-asked after 12 h or after the market open); the owner's Admin page (members, sessions, audit, certificate) |
| 0.23.1 | Catalog memory fix; a crashed service is restarted (dev.mjs backoff); `pnpm core1 journal` |
| 0.24.0 | Catalog redesign: summaries written with the data under `<store>/index/`, the list opens at once, counting on request, Parquet counts from the footer |
| 0.24.1 | Replay events marked `replay:true`; the Tutor takes only those for its day; a master restart stops the session; Reveal All at the tape's end |
| 0.24.2 | Root devDependencies `esbuild` and `ws` (CI typecheck) |
| 0.24.3 | Feed switch waits for the old Alpaca connection to close; a 406 on handover is retried after 1 s |
| 0.24.4 | OIDC trust accepts GitHub's id-based subject |
| 0.24.5 | Tab icons for every page |
| 0.24.6 | **Live stays live**: a replay goes out beside the live market, never in place of it; routes are live unless `?replay=1`; ADR-0013 amended |
| 0.24.7 | Tool tiles restyled: icon, name, one line, one row |
| 0.24.8 | Names: Trade Stats and Trend Stats; Trade Agent tile (greyed); Desk owner-only |
| 0.25.0 | **Trade Agent, R3 first slice** (`apps/agent`) |
| 0.25.1 | `/agent` routed by the gateway; `pnpm agent`; docs moved to `docs/` |
| 0.26.0 | One Coach across the Tutor and Trade Agent (shared conversation; it knows the person's other ones); the coach is never told past the replay's clock |
| 0.27.0 | Coach chats: as many as wanted, the same ones in every tool; how much of the other chats is read, per person in Admin (no limit by default); prompt caching; use per month |
| 0.28.0 | A person's own strategies as rules (ADR-0029): editor, versions in the cell, test on stored days, the coach's drafts, Strategies page with measured results; the record names id@version |
| 0.29.0 | Strategies start warm from the day's pre-market candles (live and in Test); VWAP and average volume from the open |
| 0.30.0 | Rules that remember: the last trade, the position, named steps; JC BB 3's walk as rules; its walk no longer carries over between runs |
| 0.31.0 | The coach inside the strategy editor: describe and tune; changes marked, tested again, undone; drafts of saved strategies open as changes |
| 0.32.0 | BB Fade + Walk (in again at the same band after a turn at the middle and a walk along it), a built-in written as rules; "has been on for N candles" |
| 0.33.0 | Modes in the strategy editor: Rules, Sketch (draw numbered moves on a real day), Playbook (stages as text), Form; Find with base rates and a chance level; the coach comes back by itself (ADR-0030) |
| 0.33.1 | Sketch: a chosen day opens on its first two hours, not on one candle |
| 0.34.0 | Sketch on the TradingView chart (scroll, zoom, axes); marks can be moved, stretched, restyled, noted, deleted, undone |
| 0.35.0 | `match` (exactly to very loosely) for patterns, never for exits or fills; ovals, labels, the trade with risk and reward on the chart; pullback stops; named events from the Tutor's shapes and price action |
| 0.36.0 | The coach in the editor looks (days, candles, trades, Find, Test) and edits the drawing, through the person's page; walls and failures as a file to download |
| 0.36.1 | Marks before the open crashed Trade Agent; a part that fails now says so in its place and keeps the work |
| 0.37.0 | One strategy behind Rules, Sketch, Playbook and Form: rules and playbooks translate exactly, the drawing follows the script and the script the drawing, line by line (ADR-0031) |
| 0.38.0 | A strategy opens in the editor with its own chat with the coach; the drawing tells a chain from its beginning; ADR-0032 (strategies from every tool) proposed |
| 0.39.0 | Strategies from the Tutor: a ledger trade or two picked candles become a script, in Trade Agent's editor over the Tutor (ADR-0032 accepted); the Tutor's chart says New York time; ADR-0033 (a strategy that trades an account) proposed |
| 0.40.0 | Examples: a strategy out of a whole Tutor session (winners yes, others no), what the yeses share against any candle and against luck, a script written from them (ADR-0034); `held for 20 candles` as a way out; ADR-0033 accepted, not built |
| 0.41.0 | Examples counted right: one entry is one example, a fill belongs to its own minute, counts say they stop at the replay's clock; what the script makes beside each example; the Tutor's Strategy menu makes one from the trades; a margin to scroll by |
| 0.42.0 | Tests fill at the recorded bid and ask (`strategy/opens.ts`, kept in the cell's `cache/opening-quotes`), no fees; trades over a hole in the recording left out; scripts from trades keep to the hours they were made in; the person's own trades a candle later beside the examples |

## Bugs worth remembering (and their rules)

- **A made-up cent decided the result** (0.28.0 to 0.41.0): the spread was assumed at twice what was recorded and called a cost, while the quotes lay in the store. Rule: use what was recorded; assume only where nothing is, say so, and never call the spread a fee (Alpaca charges no commission).

- **"Finds 4 of 5" was 3 of 5** (0.40.0): one entry of the script was near two trades and counted for both, and a fill at second 40 was put on the next candle. Rule: a count of matches pairs one with one, and a time belongs to the candle it is in, not to the nearest.

- **The replay used to replace the live market** for every screen (before 0.24.6), and a Tutor session left loaded put Live Trader on a past day. Rule: live and replay always travel separately marked. Live Trader takes only live data; the Tutor and Agent take only their replay day.
- **A master restart killed the replay**, but an open Tutor tab drew whatever came next (before 0.24.1). Rule: watch the client's `onReset` (`new-boot`) and stop the session.
- **The Bollinger Bands and MACD looked like straight lines.** The cause was mixed data, not the maths. Check the inputs before "fixing" an indicator.
- **The catalog read every file on each request,** which ran out of heap on t4g.small. Rule: compute when the data is written, show lists without reading files, and count on request.
- **The Alpaca connection limit:** one stream per key. Wait for the close before reconnecting.
- **A test passed while the real path failed.** Trade Agent was tested at the master but opened through the gateway. Rule: test through the path people use.
- **Trade Agent piled up entries** (0.25.0–0.27.0): a resting limit entry was never canceled, and the risk check refused an exit larger than one order. Rule: one working entry at most, decide from the engine's position, and never limit getting out.
- **A blank page** (0.35.0): the drawing was only checked on marks after 09:30. Check marks on pre-market candles, at both ends of a day, and on days without pre-market.
- **Time-of-day tests** fail between 16:00 and 16:05 ET and in CI. Write the test's condition to match the real gap.

## Key decisions by the owner (beyond the ADRs)

- **"Tutor must be available to all from AWS."** Practice runs in PROD.
- **The Tutor and Trade Agent are never live.** Live trading is Live Trader's, and only when the person elects it.
- **The desk is the owner's only.**
- **Naming:** Live Trader, Tutor, Trade Stats, Trend Stats, Trade Agent, Desk.
- **AWS:** cost-minimal. A single CORE1 runs on a schedule, WEB1 forwards CORE1's traffic (no NAT Gateway), and 2-step is required. Not at order time (sign-in only).
- **Paper first, live later,** per person, with the policy in each cell.
- **The H1 hosted work went ahead of R1/R2 parity.** R3 Agent's first slice was approved before R2 because it needs only the replay, sim and record.
