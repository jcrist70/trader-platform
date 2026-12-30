# Trade Agent to-dos, list 1

Open after Trade Agent's first slice (0.25.0, 2026-12-29). Details in `apps/agent/REVIEW.md`.

# Top Priority

- [x] **Coach in Trade Agent,** one conversation with the Tutor's (0.26.0).
- [x] **Your own strategies as rules:** editor, versions, test on stored days, drafts with the coach, sharing (0.28.0, ADR-0029).
- [x] **Rules that remember:** the last trade, the position and named steps; JC BB 3's mid-walk copies as rules (0.30.0).
- [x] **Coach in the strategy editor:** describe what you want and tune it; changes marked, tested again, undone (0.31.0).
- [x] **BB Fade + Walk:** out at the middle; in again at the same band after a turn there and a walk of N candles (0.32.0).
- [x] **Modes, side by side:** Rules, Sketch (draw the moves on a real day), Playbook (stages as text), Form; Find every time it happened and what went with it (0.33.0, ADR-0030).
- [ ] **Strategies, next:** code as a strategy (sandboxed, yours first), then selling (after a legal review). ADR-0029.
- [x] **Warm-up:** strategies start from the day's pre-market candles and decide from the 09:30 candle on (0.29.0).
- [ ] **Still to come in R3:** batch tests across your stored days with the honest-edge metrics, a paper account, and Pine parity.

## Priority


### Hold/Review

- [ ] **Shared replay:** the Tutor and Trade Agent use your one replay and simulator account, so loading a day in one moves the other.
