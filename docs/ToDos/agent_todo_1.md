# Trade Agent to-dos, list 1

Open after Trade Agent's first slice (0.25.0, 2026-12-29). Details in `apps/agent/REVIEW.md`.

# Top Priority

- [x] **Coach in Trade Agent,** one conversation with the Tutor's (0.26.0).
- [x] **Your own strategies as rules:** editor, versions, test on stored days, drafts with the coach, sharing (0.28.0, ADR-0029).
- [ ] **Strategies, next:** code as a strategy (sandboxed, yours first), rules with steps to remember (JC BB 3's mid-walk), then selling (after a legal review). ADR-0029.
- [ ] **Warm-up:** as in v01, the strategy only learns from candles revealed after Load. A strategy with a 23-candle warm-up won't trade before about 09:53. The platform already has the pre-market candles, so starting the strategy warm is an easy next step.
- [ ] **Still to come in R3:** batch tests across your stored days with the honest-edge metrics, a paper account, and Pine parity.

## Priority


### Hold/Review

- [ ] **Shared replay:** the Tutor and Trade Agent use your one replay and simulator account, so loading a day in one moves the other.
