# To-dos, list 1
What is left before R3 (R2 Widen, plus one R1 item), as of 0.24.8 (2026-12-29).

# Top Priority

- [ ] **Trade Stats to the tradeStat-v01 spec:** plain-English questions run as studies, confidence intervals, correction for testing many things at once, and shuffled-null tests. Your decisions set against market state. Not started.
- [ ] **From R1:** your trades aren't yet passed to trendstat, so Trend Stats can't study them.

## Priority

- [ ] **TLS between the services on the same machine.** The public side already has TLS, on AWS and at the gateway.
- [ ] **One chart shared by all the apps.** Today each app draws its own, and the chart comparison found five that draw different candles.

### Hold/Review

- [ ] **The order engine with Trader v01's engine logic.** Not done.
- [ ] **Rules enforced from the record, webhooks, and the Data Library.** Not done.
- [ ] **Trader and Tutor parity:** both apps run on the platform, but the one-by-one review against Trader v01 and tradeTutor v01 hasn't been done. The Tutor's "Paper (next)" mode isn't built.