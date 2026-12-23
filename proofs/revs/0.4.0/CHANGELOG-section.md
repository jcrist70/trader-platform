## [0.4.0] — 2026-12-21 — the live market desk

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
