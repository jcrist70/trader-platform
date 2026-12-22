## [0.9.3] — 2026-12-22 — SIP checked at start after a fallback

### Delivers

- **A plan upgraded to SIP takes effect at the next start.** After a fallback to IEX, the master now checks SIP before it connects, and starts on SIP when the key allows it, instead of starting on IEX and switching half an hour later (which split the day's recording between two feeds). Keys without SIP still fall back to IEX exactly as before, with the banner; the half-hourly check continues while on IEX. Customers on either plan get the same behaviour.

### Observe it

- Restart before the open: the header shows `feed SIP` with no IEX banner, and `pnpm tapes` later shows today's tape under SIP.
