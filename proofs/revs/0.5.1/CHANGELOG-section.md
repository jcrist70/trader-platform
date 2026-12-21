## [0.5.1] — 2026-12-21 — automatic IEX fallback without SIP

### Delivers

- **A key without SIP falls back to IEX automatically.** When Alpaca refuses SIP (the stream's 409, or REST refusing recent SIP data), the hub switches the stream, snapshots, and bars to IEX together, so everything on screen comes from one feed. The fallback is saved in `market.json`, so a restart goes straight to IEX.
- **Back to SIP by itself:** every 30 minutes the hub asks Alpaca's REST API whether SIP works for the key (this does not use the key's one stream connection) and switches back when it does.
- **A persistent banner on the desk** while IEX is in use, saying what IEX means for prices and volume; the feed pill reads *feed IEX (no SIP)*, with when and why in its tooltip. The chart and quote reload when the feed changes.
- `MarketStatus.fallback` (contracts 0.4.1). The stream URL override is now `TP_ALPACA_STREAM_BASE` (the feed is appended).

### Observe it

- With your current key: `pnpm desk` shows the banner, *Alpaca live*, *feed IEX (no SIP)*, and a live quote, trades, and chart.
