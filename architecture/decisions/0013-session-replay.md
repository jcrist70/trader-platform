# ADR-0013: Session replay in DEV

- **Status:** Accepted (plan-of-action-r01 §5, A0: "DEV playback of a recorded session"; owner: "DO 2 and 3")
- **Date:** 2026-12-21
- **Elements:** comp.replay, comp.market-hub, comp.recorder, comp.desk

## Decision

**The master replays a recorded day through its own `market` channel**, so every client (the quick-dev desk now, the apps later) sees a replay exactly as it sees the live market: the same trade, quote, and bar events, plus a `replay` status event with the replayed session's clock.

- **Order:** events play in the order they arrived (the recorder's receive time `rx`), which is the order a live client saw them.
- **Clock and speed:** the replay clock starts at the chosen ET time (or the first recorded event) and runs at 1×, 2×, 5×, 10×, or 30× real time, with pause and resume. Starting later applies the earlier events silently, so the latest trade, quote, and bars are as they were at that moment.
- **The chart seed** is the recorded bars up to the replay clock, preceded by the provider's bars for the part of the day before recording began (when a key is present), never past the clock. Day figures come from the same bars; the previous close only for today's date.
- **DEV and TEST only.** PROD trades the live market and refuses to replay (HTTP 403).
- **Recording is unaffected.** The live stream keeps being recorded while a replay plays; replayed events never pass through the recorder, so nothing is stored twice (ADR-0011).
- **No orders during a replay.** The order engine trades the real broker account; an order placed against replayed prices would go to the live market at today's prices. The desk turns its order actions off while a replay plays. Simulated fills against a replay are tradeTutor's simulator (sim-runtime), a later rev.

## Consequences

- `/v1/replay`, `/v1/replay/start`, `/v1/replay/control`; `ReplayStatus` joins the `market` channel (contracts 0.6.0).
- The replay loads the day into memory. IEX days are small; SIP days with every quote are large, so R0 moves replay onto the compacted store (ADR-0011) before SIP tapes are played.
- tradeTutor's session clock (1×, 2×, 5×, 10×, 30×, the same speeds as tradeTutor-v01; 1× for new users) builds on this clock.

## Amendment (0.24.6): the replay goes beside the live market, not in its place

A replay used to replace the live market on the master: the channel, the latest quote, the bars, the snapshot and the volume all became the replayed day's until it was stopped. A replay the Tutor left loaded therefore put Live Trader on a past day, even after the Tutor was closed. Now:

- **The live market is always published.** A replay's trades, quotes and bars go out beside it, each marked `replay: true`.
- **Every screen takes one or the other.** Live Trader takes only unmarked events; the Tutor only marked events of the day it loaded; the desk, the replay while one is loaded.
- **The routes answer for the live market** (`/v1/market`, `/v1/market/bars`, `/v1/market/snapshot`, `/v1/market/dualvol`) unless the caller asks for the replay with `?replay=1`.
- **Live Trader's entries are no longer refused** while a replay is loaded: its prices are the market's.
