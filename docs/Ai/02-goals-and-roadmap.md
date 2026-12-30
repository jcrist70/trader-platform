# Goals and roadmap

## What trader-platform is

Rev 2 of the owner's trading tools. It is one monorepo (pnpm workspace, TypeScript, Node 22+) that brings his separate v01 projects together on shared services:

| App (screen) | Path | From | Use |
|---|---|---|---|
| **Live Trader** | `/trader` | TRADER-v01 (copied into `apps/trader`) | Live trading at the open, on a paper or live account. Always the live market. |
| **Tutor** | `/tutor` | tradeTutor-v01 (`apps/tutor`) | Practice on recorded sessions. The master replays a stored day at 1×–30×, and orders fill on the simulator account `sim`. Never live. Available to everyone, AWS included. |
| **Trade Stats** (was tradeStat) | `/stat#page=data` | tradeStat-v01 spec (`apps/stat`) | Stored days, coverage and your trades on their candles, with timing measures (click to fill, slippage, hold time, P/L). |
| **Trend Stats** (was "trendstat studies") | `/stat#page=studies` | trendstat (Python, as the stats service) | The statistics research. Studies and findings, each tested against shuffled nulls. Shown inside Trade Stats on its Studies and Findings pages. |
| **Trade Agent** | `/agent` | tradeAgent-v01 (`apps/agent`) | A strategy trades a replayed day on `sim`, with its reasons for every candle. Replay only, for now (R3 first slice). |
| **Desk** | `/desk` | the platform's own | The owner's quick-dev page (ADR-0012). Owner only. |
| **Community** | `/` (home) | the platform's own | Sign-in with 2-step, Home, Tools, Family/Admin, My account, coach (AI), posts and milestones. Each member has their own cell. |

The idea behind it is to prove the implementation and the design, not to release to the masses. Hosting on AWS for family and friends is part of that.

## Source repositories (read-only originals)

- **Trader v01:** `~/Downloads/CURSOR-2026/TRADER-v01`, plus a copy in `PORTFOLIO/TRADER-v01`.
- **tradeTutor v01:** `~/Downloads/CURSOR-2026-B/tradeTutor-v01`, plus `PORTFOLIO/tradeTutor-v01`. Copied at 53d3fca.
- **tradeAgent v01:** `PORTFOLIO/tradeAgent-v01`. Copied at 9212f86. It has 22 strategies, StrategyRuntime and RiskEngine; Pine parity and batch tests are planned in its own spec (`markdown/01-FUNCTIONAL-SPEC.md`).
- **trendstat:** `PORTFOLIO/trendstat`. Carried in at f4425f0 under `python/stats`.
- **tradeStat v01:** `CURSOR-2026-B/tradeStat-v01`. A specification only.
- **Others reviewed:** atlas-qflow (its walk finder is used by Trend Stats), mdx-data (imported bundles), audioTrader, trading-tools, fleet-demo and demo-reel (the portfolio presentation).

Each copied app has two records:
- `SOURCE.json`: the origin commit, the sha256 of every file, and `changedOnPlatform` notes.
- `REVIEW.md`: the v01 features the platform doesn't honour yet, each with a decision (re-add, leave out, or later).

## Stages (detail in `docs/ROADMAP.md`; its status column was last updated at 0.17.1)

| Stage | State at 0.25.1 |
|---|---|
| A0 Architecture | Done (0.8.0) |
| R0 Harness | Done (0.13.0): stats service, golden tapes, drift matrices, MDX import, Parquet compaction |
| R1 Loop v0 (RGTI) | Mostly done: the record, Trader and Tutor on the platform, the simulator, tradeStat v0. Left: trades passed to trendstat. |
| R2 Widen | Mostly **not done**; see `docs/ToDos/ToDos_List1.md` |
| H1 Hosted and community | Done ahead of R1/R2 (0.18–0.24): community, cells, gateway, TLS, AWS, 2-step, admin. Left: Alpaca OAuth, and an order engine on a member's own machine that dials out. |
| R3 Agent | **First slice done (0.25.0)**. Left: `docs/ToDos/agent_todo_1.md` |
| R4 Level 2 | Last |

### Left before R3 (`docs/ToDos/ToDos_List1.md`)

1. **Trade Stats to the tradeStat-v01 spec:** plain-English questions as studies, confidence intervals, multiple-comparison correction, shuffled-null tests, and your decisions against market state.
2. **Trader and Tutor parity reviews** against v01, item by item. The Tutor's "Paper (next)" mode isn't built.
3. **The order engine with Trader v01's engine logic.**
4. **One chart shared by all the apps.** Today the drift comparison finds five charts that draw different candles.
5. **Rules enforced from the record, webhooks, and the Data Library.**
6. **TLS between the services on the same machine.** The public side already has TLS.
7. **(From R1)** Trades passed to trendstat, so Trend Stats can study them.

### Trade Agent next (`docs/ToDos/agent_todo_1.md`)

1. **Warm-up from the pre-market candles.** Today the strategy learns only from candles revealed after Load, so a 23-candle warm-up means no trade before about 09:53.
2. **The Tutor and Trade Agent share one replay and one sim account.** Loading a day in one moves the other.
3. **Batch tests** across stored days with honest-edge metrics (out-of-sample, walk-forward, Deflated Sharpe), then a broker paper account through the order engine, then Pine parity.

### Also noted, not scheduled

- A UI design pass: practice styling, indicator pills, volume and MACD pane sizes, consistent screen sizes.
- The remaining Trader v01 review items.
- Live trading per person.
- k3s.
- A cost check after the first week on AWS, and a CPU credit cap.
- Opening WEB1:443 beyond the LAN (the owner's call).
