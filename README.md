# trader-platform

Rev2 of the Trader platform: Trader, tradeTutor, and tradeAgent on one order engine, one master, and one set of contracts.

What each stage delivers and where it stands: [docs/ROADMAP.md](docs/ROADMAP.md).

## Shape

```
apps (later)  ──REST · WSS · web URLs · callbacks──▶  order engine   orders, fills, positions, rules, trading keys, journal
                                                  ├▶  master         gateway, config, health, market hub, recorder, replay
                                                  └▶  stats          trendstat's whole harness, run as jobs (Python)
```

- The **order engine** is the only process that touches money. The master reads it and never controls it (ADR-0001).
- The **stats service** carries trendstat (ADR-0008) for every app to use. It holds no keys; its data comes from the platform's store.
- **PROD, DEV, and TEST** are separate instances of the same code, with their own folders, ports, and credentials; DEV can never reach a live account (ADR-0002).
- Every boundary is a schema in `packages/contracts`, published as OpenAPI, AsyncAPI, and JSON Schema in `specs/` (ADR-0004).
- Any process can be restarted at any time; clients resume their streams on their own.

`architecture/REGISTRY.md` lists every element, what exists, and what is planned. `architecture/decisions/` holds the ADRs.

## First run

Requires Node 22.4 or later and pnpm 10, on macOS or Windows (ADR-0009). On Windows, follow [docs/WINDOWS.md](docs/WINDOWS.md). The stats service also needs Python 3.10 or later with numpy, pandas, and scikit-learn (`pip install -r python/stats/requirements.txt`); without it, everything else runs and the stats service says what is missing.

```sh
pnpm install
pnpm rev
pnpm dev
```

`pnpm rev` runs the typecheck, tests, specs, and a PROD + DEV smoke run, and writes `proofs/revs/<version>/`. `pnpm dev` runs the master, order engine, and stats service in DEV, restarting each on file changes. Then open <http://127.0.0.1:47510/> for the DEV status page.

| Mode | Master | Order engine | Stats | Instance folder (macOS) | Instance folder (Windows) |
|---|---|---|---|---|---|
| PROD | 47410 | 47420 | 47430 | `~/Library/Application Support/trader-platform/prod` | `%LOCALAPPDATA%\trader-platform\prod` |
| DEV | 47510 | 47520 | 47530 | `~/Library/Application Support/trader-platform/dev` | `%LOCALAPPDATA%\trader-platform\dev` |
| TEST | random | random | random | temporary | temporary |

`TP_MODE` picks the mode (default `dev`); `TP_HOME` moves the instance folders; `TP_PORT_MASTER`, `TP_PORT_ORDER_ENGINE`, and `TP_PORT_STATS` change a port. The instance folders hold configuration, logs and run records only.

**Your data is in `~/trader-platform-data`** (Windows: `C:\Users\<you>\trader-platform-data`; ADR-0018): `store/` holds every recording, fill, import and golden tape, `stats/<mode>/` what trendstat builds and its runs. `TP_DATA` puts it elsewhere. `pnpm data` shows where everything is and its size. Data recorded before 0.12.0 stays in use where it was until you stop `pnpm dev` and run `pnpm data move`.

## The desk

```sh
pnpm dev
pnpm desk
```

`pnpm desk` opens the desk in your browser, signed in. Add a symbol to the watch list to see live quotes, 1-minute candles, and time and sales from Alpaca, using the `data.alpaca` key. Alpaca allows one market-data stream per key, so close other programs that use the same key (Trader v01, tradeTutor) while the desk runs.

With a broker profile and its keys (see Credentials), the desk trades through the order engine: market and limit orders, lots with live P/L, open orders with cancel, and today's closed trades, with each lot's entry marked on the chart. Each order passes the rules and risk gate first; per-order limits default to 1,000 shares and $50,000 and can be changed in `<instance>/config/risk.json`:

```json
{ "maxQty": 1000, "maxNotional": 50000 }
```

Every order's click, send, acknowledgement, and fill is written to `<instance>/journal/<date>.jsonl`.

### Lots and pairs

Each buy (or each short sale) opens its own **lot**. Every execution is kept as Alpaca reported it: under each lot an *in* line lists its pieces (shares, price, time), and under each closed trade an *in* and an *out* line; an order that ended short shows *unfilled N*. Pieces the update stream missed, and today's trades from before the first start, are read from Alpaca's fill history, so they keep their own prices and times; only if that history is unavailable is a piece filled in from the order's total, marked \*. Buy several times and every lot keeps its own entry price; exit any one of them, at market or at a limit, and the others are untouched. An exit and the lot it closes form a **pair**, shown under *Trades today* with its P/L. One symbol holds lots in one direction at a time: while long lots are open the ticket only buys more, and selling is done lot by lot (or with Flatten). **Flatten** closes every lot of the selected symbol; **Flatten all** closes everything.

**Partial fills** are your choice. With *allow partial fill* ticked, an order can fill in pieces and the pieces build one lot; unticked, an entry fills completely or not at all (fill or kill). The tick starts from `<instance>/config/trading.json`:

```json
{ "defaultAllowPartialFill": true }
```

**Staying in step with the broker.** The order engine checks its lots against Alpaca's orders and positions continuously: every 2 seconds in the first 15 minutes of the session, while orders are working, or while anything disagrees, and every 5 seconds otherwise; it also checks after every fill and whenever the update stream reconnects. A fill the stream missed is recovered from the order's own totals; a fill made by another program on the account (Trader v01, Alpaca's site) is taken into lots and announced; while the broker and the lots disagree, a red banner says by how much, and it clears by itself when the broker's late reports arrive. Corrections come only from Alpaca's own order reports. Shares the broker holds that no order today explains (held from before) are not guessed into a lot: the banner names them, and Flatten on that symbol closes them. Prices always come from the broker's reports; none is made up. Lots are kept in `<instance>/state/lots.json`.

## Stats (trendstat)

The stats service runs trendstat's code from `python/stats` (carried from trendstat commit `f4425f0`, see `python/stats/SOURCE.md`) as jobs, one at a time, with the Python it finds: `TP_PYTHON`, then `python/.venv`, then `~/.venv`, then `python3`/`python` (`py -3` on Windows). `GET /v1/stats` says which it found and what is missing.

- `POST /v1/stats/jobs {"kind":"smoke"}` runs trendstat's own synthetic proof in a folder of its own: it must find the planted signal (*survives walk-forward*) and call the shuffled null *NOT AN EDGE*. About two minutes.
- `POST /v1/stats/jobs {"kind":"module","module":"qflow.train","args":["--shuffle"]}` runs any trendstat module on the instance's stats data. `qflow.pull` and `qflow.diagnose` are refused: inside the platform the data comes from the store, and the stats service holds no keys.
- `POST /v1/stats/jobs {"kind":"tapes","feed":"iex"}` builds trendstat's one-minute order-flow bars from the platform's own recordings (0.9.1), with trendstat's own trade classification. Days the recording does not cover from 09:30 to 16:00 ET are skipped unless `partial` is set. IEX and SIP bars are kept apart; module runs take `feed`. `GET /v1/stats/bars` lists what is built.
- Progress and output stream on the `stats` channel.

From a terminal, with `pnpm dev` running:

```sh
pnpm stats
pnpm stats build iex
pnpm stats bars
pnpm stats run qflow.build --feed iex --symbols RGTI
pnpm stats smoke
```

A day counts as whole when the recording covers 09:30–16:00 ET with at most two minutes missing in total (a restart of `pnpm dev` costs a few seconds); every gap is listed. For a whole-session day, keep `pnpm dev` running from before 09:30 ET with the symbol on the desk's watch list.

## Drift between the v01 apps

`pnpm drift sources` lists every module Trader v01, tradeTutor v01 and tradeAgent v01 have in common and how far each copy has drifted from the others (ADR-0017), in `proofs/drift/sources.md`. It reads the repos at `../PORTFOLIO/` (or `TP_V01_TRADER`, `TP_V01_TUTOR`, `TP_V01_AGENT`) and never changes them. `pnpm rev` includes it when the repos are there.

`pnpm drift engines` runs the same order scenarios through each app's own engine (vendored unchanged in `drift/v01/`) and writes where they behave differently to `proofs/drift/engines.md`. `pnpm rev` always includes it.

`pnpm drift speeds --day 2026-08-03` (or `--golden <id>`) replays that session through the tutor's and the agent's practice stack at 1×, 2×, 5×, 10×, 30× and 100× on a virtual clock (a whole session takes seconds) and writes whether the fills and the record are the same at every speed to `proofs/drift/speeds.md`. `pnpm rev` runs it on a seeded made-up session.

`pnpm drift charts --day 2026-12-22` (or `--golden <id>`) compares the day tape's own 1-minute bars with the candles each tool builds from the same day (every print, mdx-embed's rules, Trader v01's chart, the tutor's and agent's replay) in `proofs/drift/charts.md`. Trader's chart needs the day's quotes.

## Trader's screens

`pnpm trader` opens **Live Trader** (with the platform's version),  Trader v01's own screens, copied into `apps/trader` and running on the platform (ADR-0021): quotes, tape, chart and buy/sell volume from the master, account, clock, lots and P/L from the order engine. The originals are never changed. Orders go through the order engine's own order path, as the desk's do: Long and Short send a limit at the price on the button (Full only: fill-or-kill), Sell, Cover and Flatten close the lot at market. Trader v01's own order rules (tolerance, smart entry, advantage pricing, stop loss / take profit, …) are not applied yet; each is reviewed before it is adopted. IMM, Smart entry, Stop / Take profit and Arm exit are removed from the screen for now; [apps/trader/REVIEW.md](apps/trader/REVIEW.md) lists every v01 feature under review and its decision. The ledger's Export downloads the ledger (v01's JSON format); Export Fills downloads today's executions as CSV, from the platform's record.

## The tutor

`pnpm tutor` (DEV) opens **Tutor**, tradeTutor v01's own screens on the platform (ADR-0021): pick a symbol and a day, Load (a day not in the store is offered for fetching from Alpaca history; it is then stored permanently), Play at 1×–30×; FIRE Long or Short and Flatten trade the simulator account, which fills against the replay; the ledger is that account's lots and pairs. Controls the platform does not honour yet are listed in [apps/tutor/REVIEW.md](apps/tutor/REVIEW.md). Select Bar and Reset rewind the practice account with the replay: trades after the chosen bar are undone (the record keeps them, marked). While a session replays, Live Trader on the same instance shows the replay's prices and refuses entries (exits stay available); stop the replay to trade.

**Starting up (0.18.9):** `pnpm dev` (or `pnpm start` for PROD) starts everything and opens one browser tab, signed in, on the **community** (ADR-0026). The first time, that is the page where you choose your owner name and passcode. After that it is your hub: its *Tools* open Live Trader, Tutor, tradeStat, trendstat studies and the desk, signed in, even after restarts. `pnpm open` opens it again any time. Your family opens the home Wi-Fi link that `pnpm dev` prints and signs in with their name and passcode; both stay signed in for 30 days.

The community is for you and your family on your home Wi-Fi.

**Everyone their own tools (0.20.0, ADR-0027):** each family member has their own Live Trader, Tutor, tradeStat, trendstat studies and desk, on services of their own (a *cell*: their own folders under `…/dev/users/<id>`, their own keychain namespace, their own data under `~/trader-platform-data/users/<id>`). The **gateway** is the one address on the Wi-Fi: it sends each signed-in person to their own cell only, and the community sits behind it. A member's services start when they first open a tool and stop after 30 minutes unused. Each member adds their own Alpaca **paper** key in Settings → *Your Alpaca account*, on their own device; live keys are refused (paper first) and live accounts stay off until you allow them per person. On Family you see everyone's services and can **Help**: open their tools with a banner, looking only until you confirm a change; they see every visit. `pnpm user` lists the cells.

**Encrypted (0.20.1):** the gateway serves https on the same address. Each device installs the platform's home certificate once, from the page it sees the first time (the steps for iPhone, Android, Mac and Windows are on it); then it moves to https by itself. On this Mac: `pnpm tls trust`. The home certificate can only vouch for your home network (`.local` names and private addresses). With a domain of your own, `TP_TLS_CERT` and `TP_TLS_KEY` use a public certificate instead, and nothing needs installing.

**The coach (0.19.0)** is a chat with an AI about your practice: one conversation per session, current or past (*Ask the coach about it*), and general questions. It is also in the Tutor and Trade Agent, as the *Coach* tab next to *Ind*, where it sees what is on that screen; your chats are the same ones in all three. Start as many as you want (0.27.0); each has its own history. How much of the others it reads is set per person in Admin. Connect it once in **Settings → The coach's AI**, on the platform's Mac: paste your Anthropic API key (or OpenAI's), pick the model from the provider's own list, or choose a local Ollama. `pnpm secrets set ai.anthropic` does the same from a terminal. In a session, the *Coach* button opens the conversation beside it, so you can talk while you play. It reads only what each person allows in Settings, never past where they are in a session, and gives no buy or sell calls or predictions. Invite each person under Family (or `pnpm community invite Anna`); they open the link on their own device. Home always shows the next step. It has chat, a feed, milestones the platform measures (with suggestions), and, from the next revs, practice sessions together and an AI coach. It holds no trading keys and cannot reach Live Trader or the order engine.

**Your own strategies (0.28.0, ADR-0029).** In Trade Agent, *Copy and edit* a built-in, start a *New* one, or describe it to the coach. A strategy is a set of rules, tested on your stored days with *Test*, saved in versions, and traded on the replay by the simulator account. *Share* puts it in the community's **Strategies** with results the platform measures itself.

`pnpm stat` opens **tradeStat** (ADR-0024), with four pages. **Data** lists every stored feed, day and symbol: records, how much of the session it holds, gaps and golden tapes; click a row for its candles. **Trades** lists the record's closed trades by day (Live Trader, tutor and desk alike), each with click to fill, slippage against the quote at the click, hold time, P/L per lot and per share, and best and worst while held; click one to see it on its candles. **Studies** runs trendstat through the stats service: build its bars from the store or a golden tape, see a day as trendstat sees it (its indicators, walks and bounces), test its model against the shuffled null, or run any module with its options; every run keeps its output and reports. **Findings** shows trendstat's documents and reports. The stats service must be running (`pnpm dev` starts it) for Studies and Findings.

## The simulator

In DEV, the order engine has a built-in account, `sim`, that fills against the session the master is replaying (ADR-0023): market orders at the replayed touch, limits when the replay reaches them, fill-or-kill canceled, nothing without a replay. Practice orders go through the same order engine, rules, lots, P/L and record as live ones. Start a replay from the desk, then trade with `?profile=sim`; the tutor's screens use it.

## The record

Every decision, order state and fill the desk makes goes into the record (ADR-0020): the order engine sends each line of its journal to the master, which keeps it per New York day in `~/trader-platform-data/record/<mode>/`. `GET /v1/record?day=2026-12-22` reads a day back. Apps append with a token that can do nothing else, and nothing on the order path waits for the record.

## Compacting finished days

`pnpm tapes compact` turns every finished day (never today) into Parquet (`trades.parquet`, `quotes.parquet`, `bars.parquet`, ZSTD), about a fiftieth of the JSON lines' size, and deletes the JSON lines only after reading the Parquet back and comparing it row for row (ADR-0019). Data that arrives for that day later goes beside it and is folded in next time. Every reader (replay, golden tapes, trendstat, the drift tools) reads compacted and uncompacted days alike.

## Importing MDX bundles

Days already fetched by trading-tools' mdx-embed are imported, not fetched again (ADR-0016):

```
pnpm tapes import-mdx
pnpm tapes fill sip 2026-08-03
```

The first reads `MDX_DATA_DIR` (default `~/Downloads/_DATA/mdx-data`; or `--dir`), checks each bundle against its manifest's hashes and writes its trades and 1-minute bars beside the day's tape, marked with the bundle id. The bundles hold no quotes, so the fill fetches the quotes alone; then trendstat can build that day.

## Filling gaps from history

A restart of `pnpm dev`, or starting after the open, leaves gaps in the day's recording. The master fills them from Alpaca's history (ADR-0015), on the day's own feed, beside the live tape (marked as filled, never mixed into it):

```sh
pnpm tapes gaps sip 2026-12-21
pnpm tapes fill sip 2026-12-21
pnpm tapes fill sip 2026-12-19 --symbols RGTI
```

The last line fetches a day that was never recorded. After the close (16:20 ET) the master fills the day's gaps by itself. Without SIP on the key, SIP history is available once it is 15 minutes old, at up to 200 calls a minute; with SIP, without those limits.

## Golden tapes

A golden tape is a recorded day frozen under its content hash (ADR-0014), so every tool is tested against exactly the same data:

```sh
pnpm tapes freeze iex 2026-12-22 --note "first whole session"
pnpm tapes
pnpm tapes verify iex-2026-12-22-<hash>
pnpm stats build --golden iex-2026-12-22-<hash>
```

The desk's Replay picker lists golden tapes with ★. Every reader checks the hashes first and refuses a tape that changed. Today's date is refused until the session is over.

## Recording

While the desk watches symbols, the master records every trade, quote, and bar for them into one market-data store per machine (`~/trader-platform-data/store`). `pnpm tapes` lists what is recorded. The desk's *REC* pill shows it working.

## Replay (DEV)

In DEV, **▶ Replay** in the desk's header plays a recorded day back through the chart, quotes, and time & sales: pick the day, the ET time to start from, and the speed (1×, 2×, 5×, 10×, 30×). A blue bar shows the replay clock with Pause, speed, and Stop. Events play in the order they arrived; the chart starts with the day's bars up to the start time. Orders are off while a replay plays, because they would go to your real broker account at today's prices; practice fills against a replay come with tradeTutor's simulator. The live stream keeps recording underneath, and a replay is never recorded again. PROD has no replay.

## Credentials

Keys live in the OS credential store: the Keychain on macOS, Credential Manager on Windows (ADR-0010). Nothing goes in a `.env` file.

```sh
pnpm secrets import ../TRADER-v01/.env --broker paper-1 --data alpaca
pnpm secrets list
```

`--broker paper-1` stores the Alpaca pair as `broker.paper-1`, which only the order engine can read; `--data alpaca` stores it as `data.alpaca`, which only the master can read. Add `--mode prod` for PROD.

A broker profile tells the order engine which account it may trade and which item holds its keys:

```sh
pnpm profiles add paper-1 --account paper
pnpm profiles list
```

DEV accepts paper profiles and always refuses live ones; PROD accepts both.

`pnpm secrets delete token.master` rotates the master's API token on its next start.

## Using the API

```ts
import { createClient } from '@tp/client';

const master = createClient({ baseUrl: 'http://127.0.0.1:47510', token });
await master.health();
master.subscribe('health', {
  onEvent: (e) => console.log(e.seq, e.data),
  onReset: (r) => console.log('reset', r.reason),
});
```

Each service's token is the `token.<service>` item in its instance's credential store.

## On AWS

The family's platform runs on AWS at https://trader.coindrivendev.com (ADR-0028). Setting it up, and the everyday commands (on, off, ship, logs, passcodes, keys), are in [infra/aws/README.md](infra/aws/README.md).

## Scripts

| Script | Does |
|---|---|
| `pnpm dev` | All five services in DEV with watch and restart (master, order engine, stats, community, gateway); opens your browser once, signed in to the community and its Tools |
| `pnpm start` | The same in PROD, without watching |
| `pnpm open` | Open the platform in your browser, signed in (the community, or its setup the first time) |
| `pnpm user` | Everyone's own services (cells): running or not, and where their folders are |
| `pnpm tls` | The home network's encryption: status; `trust` (this Mac); `export` (the home certificate to a file) |
| `pnpm start:master`, `pnpm start:order-engine`, `pnpm start:stats` | One service in PROD |
| `pnpm dev:master`, `pnpm dev:order-engine`, `pnpm dev:stats` | One service in DEV with watch |
| `pnpm test` | The test suite |
| `pnpm typecheck` | TypeScript, no emit |
| `pnpm specs` | Regenerate `specs/` |
| `pnpm check:architecture` | Validate the registry and ADRs; regenerate `architecture/REGISTRY.md` |
| `pnpm desk` | Open the desk in your browser, signed in |
| `pnpm tapes` | List recorded sessions and golden tapes; `gaps` and `fill` a day from history; `freeze` a day, `verify` a golden tape |
| `pnpm stats` | The stats service: status, build trendstat bars from recordings, list bars, run trendstat modules, smoke proof |
| `pnpm secrets` | List, import, set, or delete credentials (never prints a value) |
| `pnpm profiles` | List, add, or remove broker profiles |
| `pnpm rev` | Record a rev (see `docs/REVS.md`) |

## Layout

```
packages/contracts     zod schemas → types, OpenAPI, AsyncAPI, JSON Schema
packages/instance      modes, folders, ports, credential store, locks, run records
packages/service-kit   the one service shell: REST, WSS with resume, auth, lock, log, shutdown
packages/client        typed client: REST, stream callbacks with resume, view URLs
services/order-engine  the money path: rules and risk gate, Alpaca, lots and pairs, reconciliation, journal
services/master        gateway, status page, market hub, recorder, replay, quick-dev desk
services/stats         the stats service: finds Python, runs trendstat jobs
python/stats           trendstat's harness (qflow), carried from trendstat, and tpstats (the platform's readers); see SOURCE.md
architecture/          ADRs, element registry, generated REGISTRY.md
specs/                 generated API documents
proofs/                one folder per rev, and the manifest
tools/                 rev, smoke, specs, architecture check, run and dev launchers
tests/                 node:test suites
```
