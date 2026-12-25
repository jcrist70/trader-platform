# Roadmap

The stages of trader-platform, what each delivers, and where each stands. Updated with every rev. The original plan is demo-reel's `docs/plan-of-action-r01.md` §5; this file supersedes its sequence table where they differ.

The three apps, each its own app under `apps/` on the shared packages and services (ADR-0007):

| App | Use | Speeds and accounts |
|---|---|---|
| **Trader** | Live trading at the open | Live market only; paper or live account |
| **tradeTutor** | Practice on recorded sessions with simulated fills | Replay at **1×, 2×, 5×, 10×, 30×** (1× for new users), session clock; no broker orders |
| **tradeAgent** | Develop and test strategies | Interactive development, then batch, then a broker paper account |
| **tradeStat** | Explore everything the platform records: the candles, trades, and quotes, and your own decisions and performance (click, send, fill, lots, pairs, P/L, timing), with trendstat's studies through the stats service | Recorded data only; shows what happened and what the statistics say, with sample sizes and confidence intervals; never predicts results or rates the trader |

The quick-dev desk at the master's `/desk` stays permanently for quick spikes (ADR-0012). trendstat runs as the stats service (ADR-0008) that tradeStat, and any other app, calls. Each app is an `app.*` element in [architecture/REGISTRY.md](architecture/REGISTRY.md).

## Stages

| Stage | Delivers | Status (rev 0.17.1) |
|---|---|---|
| **A0 Architecture** | ADRs; master and order engine; PROD, DEV, TEST side by side; contracts with OpenAPI and AsyncAPI; keys in the OS credential store (macOS and Windows); element registry; DEV on a recorded session | **Done** (0.8.0). TLS on loopback moved to R2 with the apps, which can pin a local CA (ADR-0004). |
| **R0 Harness** | The stats service with trendstat's whole harness (ADR-0008); trendstat reading the platform's tapes; golden tapes (recorded sessions every tool is tested against); drift matrices for engines, speeds, and charts; MDX bundles and trendstat's data imported into the store | **Under way.** 0.9.0: stats service, trendstat `f4425f0` carried in, its synthetic proof passing through the service. 0.9.1: trendstat's bars built from the platform's recordings (`pnpm stats build`). 0.9.2: golden tapes (`pnpm tapes freeze`), replayed and built from, verified by every reader (ADR-0014). 0.9.3: SIP checked at start. 0.9.4: gaps filled from history on both feeds, automatically after the close (ADR-0015). 0.10.0: MDX bundles imported (`pnpm tapes import-mdx`, ADR-0016); fills fetch only the kinds missing. 0.10.1: a fill cut short leaves nothing behind. 0.11.0: code drift matrix (`pnpm drift sources`, ADR-0017). 0.11.1: engine drift matrix (`pnpm drift engines`). 0.11.2: speed drift (`pnpm drift speeds`). 0.11.3: chart drift (`pnpm drift charts`); same-looking trades no longer dropped by the readers. 0.12.0: data in `~/trader-platform-data` (ADR-0018). 0.13.0: finished days compacted to Parquet (`pnpm tapes compact`, ADR-0019). **Done** (0.13.0). |
| **R1 Loop v0 (RGTI)** | Data and record subsystems: the platform’s own order engine and desk write every decision, order state and fill to the record (ADR-0020); Trader v01 is never modified (its exported fill journal can be read, read-only, for comparison); rules package; **tradeTutor's simulator: fill engine on replayed quotes and the session clock at 1×–30×**; stats service with its first study; **tradeStat v0** (`apps/stat`): browse the store (days, symbols, coverage), open each trade on its candles, decision and timing measures from the record (click to fill, slippage against the quote, hold time, P/L per lot), and the first trendstat study on RGTI | **Under way.** 0.14.0 the record (ADR-0020). 0.15.0 Trader's screens on the platform at `/trader` (`pnpm trader`, ADR-0021); 0.15.1 their orders through the order engine's own path; 0.15.4 two accounts (ADR-0022). 0.16.0 the simulator: fills against the replay on its clock at 1×–30×, as the order engine's built-in `sim` account (ADR-0023); 0.16.1 the tutor's screens on it (`pnpm tutor`); 0.16.6 recording switch and Clear; 0.16.7 Select Bar rewinds the practice account, record lines name their screen. 0.17.0 **tradeStat v0** (`pnpm stat`, ADR-0024): the store's catalog (built in; DuckDB to follow), trades on their candles with timing and decision measures, trendstat's studies with a UI, the first on RGTI's Dec 22 golden tape. Next: Trader v01's and tradeTutor v01's features reviewed one by one; trendstat's ledgers from the record. |
| **R2 Widen** | TLS on loopback with a pinned local CA; **tradeStat** to the tradeStat-v01 specification (plain-English questions planned as StudySpecs, confidence intervals, multiple-comparison correction, surrogate nulls), with trendstat's whole harness explorable and your decisions set against market state; **Trader parity** (`apps/trader`, against TRADER-v01; its screens are on the platform from 0.15.0, ADR-0021); **tradeTutor parity** (`apps/tutor`, against tradeTutor-v01's `01-FUNCTIONAL-SPEC.md` and `01b-REQUIREMENTS-TRACEABILITY.md`: load a session, replay 1×–30×, fire long or short mid-bar, flatten, ledger with quote source, trade rail); order engine with Trader's engine; webhooks; one shared chart; rules enforced from the record; Data Library | Parts arrived early: order engine, paper trading, lots and pairs, reconciliation (0.5–0.7). |
| **H1 Hosted and community** (proposed) | The platform hosted on AWS for many users, each with their own store; Alpaca by OAuth; an optional order engine on the user's own machine that dials out; the portal with sign-in and user management; the community (chat, shared trade cards, milestones and celebrations) and practice competitions on matched real days or fabricated days (ADR-0025, proposed) | Proposed; placement (after R1 or after R2) is the owner's call. Groundwork inside R1: no hard-coded loopback in the screens, a user id through the record and stores, the portal as the master's `/`. |
| **R3 Agent** | **tradeAgent parity** (`apps/agent`): interactive development, batch tests, paper account through the order engine | Needs R2. |
| **R4 Level 2** | Recipes, snapshots, fences, model access | Last. |

## Decisions

| | Decision | Status |
|---|---|---|
| D3 | App shape | **Separate apps under `apps/`** (ADR-0007) |
| D4 | Statistics home | **trendstat's full capability as a stats service in this monorepo** (ADR-0008) |
| D5 | Pitch date | Open |
| D6 | OS-level key separation | At PROD packaging, the same on macOS and Windows |
| | TEST on a fake broker or on paper | Open |
