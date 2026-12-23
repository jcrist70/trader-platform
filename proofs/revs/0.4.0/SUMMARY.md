# Rev 0.4.0 — PASS

- **Recorded:** 2026-12-21T16:54:54.886Z
- **Node:** v24.14.1 on darwin 25.6.0 arm64
- **Commit:** `4f6d7520525b7e940827e1724481ee1d6ebaaafe` (uncommitted changes present)
- **Credential store:** macOS Keychain

## Steps

| Step | Result | Time | Note |
|---|---|---|---|
| version | pass | 0.0 s | new rev 0.4.0 |
| architecture | pass | 0.0 s | 18 existing, 8 planned |
| typecheck | pass | 0.5 s |  |
| tests | pass | 1.9 s | 54 passed, 0 failed |
| specs | pass | 0.1 s | 29 documents |
| smoke | pass | 2.5 s | 29 checks |

## Observed in the smoke run

- ✅ pnpm secrets imports keys into macOS Keychain
- ✅ prod master is healthy and reports version 0.4.0
- ✅ prod master keeps its credentials in macOS Keychain
- ✅ prod master wrote no credential file
- ✅ prod master sees both of its services running
- ✅ prod status page names both services
- ✅ prod order-engine is healthy and reports version 0.4.0
- ✅ prod order-engine keeps its credentials in macOS Keychain
- ✅ prod order-engine wrote no credential file
- ✅ prod order engine accepts the live profile
- ✅ dev master is healthy and reports version 0.4.0
- ✅ dev master keeps its credentials in macOS Keychain
- ✅ dev master wrote no credential file
- ✅ dev master sees both of its services running
- ✅ dev status page names both services
- ✅ dev order-engine is healthy and reports version 0.4.0
- ✅ dev order-engine keeps its credentials in macOS Keychain
- ✅ dev order-engine wrote no credential file
- ✅ dev order engine refuses the live profile
- ✅ dev order engine sees the imported keys for paper-1 and none for live-1
- ✅ four services on four ports
- ✅ a DEV token cannot open PROD
- ✅ no token, no /v1
- ✅ heartbeats arrive in sequence before the restart
- ✅ the subscriber is told about the new boot
- ✅ heartbeats continue in sequence from the new boot without the caller doing anything
- ✅ PROD kept running while DEV restarted
- ✅ no artifact contains a token or a key
- ✅ the smoke run left nothing in macOS Keychain

## What this rev delivers

### Delivers

- **Market hub in the master:** one Alpaca stream for every client, using the `data.alpaca` key. Trades, quotes (coalesced to one per symbol per 100 ms, the latest always delivered), 1-minute bars, and corrections go out on the master's `market` channel in the platform's own format (contracts 0.3.0: MarketTrade, MarketQuote, MarketBar, MarketStatus).
- **Plain-word status:** *live*, *no market-data key* (with the import command), *refused by Alpaca* when another program holds the key's one stream connection (Trader v01, tradeTutor, or another master), and an error naming the fix when the plan lacks the SIP feed. The hub retries by itself and connects as soon as a key is imported.
- **Watch list** saved in `<instance>/config/market.json`; a restart resubscribes without any client doing anything. Feed SIP by default; `TP_DATA_FEED=iex` switches.
- **REST:** `GET /v1/market`, `POST /v1/market/watch`, `GET /v1/market/bars?symbol=` (today from 04:00 ET), `GET /v1/market/snapshot?symbol=`.
- **The desk** at `/desk`: watch list with change from the previous close, last price, bid and ask with sizes and spread, day open/high/low, 1-minute candles with volume seeded from today's bars and updated by every trade, and time and sales coloured by where each print hit the quote. Times are New York time. Session label and ET clock in the header.
- **`pnpm desk`** opens the desk signed in. The token travels only in the URL fragment (never sent to a server) and stays in that browser tab.
- A simulated Alpaca server (`tests/mock-alpaca.ts`) with the real wire format, used by the market tests.

### Observe it

- `pnpm dev`, then `pnpm desk`. Add RGTI: the header pill turns *Alpaca live*, the chart fills with today's bars, and time and sales scrolls.
- Start Trader v01 with the same key while the desk is open: the pill turns *refused by Alpaca* with the reason; close Trader v01 and the desk goes live again within 30 s.
- Stop and start the master: the desk reconnects and the stream continues.

### Not yet

- Paper order entry, orders, fills, and positions (0.5.0).
- The DEV hub reading the PROD hub. Until then, run one master per Alpaca data key at a time.

## Files

| File | What it shows |
|---|---|
| `CHANGELOG-section.md` | The rev's own description |
| `architecture.json`, `REGISTRY.md` | Registry check result and the generated registry |
| `typecheck.txt` | Compiler output (empty when clean) |
| `tests.tap` | Every test and its result |
| `specs/` | OpenAPI, AsyncAPI, and JSON Schema as served by this rev |
| `smoke/` | Health, instance, services, and status pages from PROD and DEV; order-engine profile decisions; the auth check; the heartbeat stream across a restart; `checks.json` |
| `env.json` | Node, platform, commit |
