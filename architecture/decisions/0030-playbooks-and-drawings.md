# ADR-0030: Playbooks, and drawing a strategy

- **Status:** Accepted as a direction, being tried beside what there is (owner, 2026-12-30: "the optimum solution will involve a visual representation of the strategy, ability to chat about it that way and test it that way, make discoveries, refine retest, iterate"; "i want buttons to switch modes … without loosing/deleting anything")
- **Date:** 2026-12-30
- **Elements:** comp.strategies, comp.coach

## Context

A day trader recognizes a picture: it hits the band, walks it, comes back to the middle and bounces, again and again, until it goes flat; then it may go back through the middle to the other band. Written as rules (ADR-0029), the owner's first set-up of that kind took six remembered steps and 44 conditions, and its order was got wrong four times. What is missing is an order of events that the language itself keeps, words closer to the picture, and a way to say it by drawing.

## Decision

- **A drawing is the input, a script is the strategy.** Numbered marks on a stored day's real candles are read into lines of a text, the playbook. The text is what is tested, saved, versioned, shared and traded. The drawing is kept with it as its example (symbol, day, times and prices of the marks; no market data).
- **The playbook** (`apps/agent/packages/strategies/src/playbook/`): setups made of stages in order. A stage comes on a later candle than the one before it, always. Stages may repeat until the next one comes, be late (`within`), start over or go back. Words measure finished candles only: touch, near, bounce, turn, walk, hold, plateau, rise and fall, new high; and comparisons, also against what is normal. One line, one thing; an error is said at its line; what a mode has no control for stays in the text.
- **Reading a mark** measures the candles under it and offers every way of saying it that was true there, the closest first. The person chooses. The script is then run on the same day and says, mark by mark, whether it finds the drawing.
- **Find** lists every time a setup was complete on the stored days, what followed, and what was different when it did what was expected. It guards against fooling oneself: the same expectation from any candle on that side of the middle band stands beside it; what goes with success is picked on the earlier 60% of the days and counted again on the later ones; and the score that the best of so many reaches by luck is worked out by shuffling, and shown.
- **Modes, side by side.** Rules, Sketch, Playbook and Form are buttons on one strategy. Sketch, Playbook and Form are three views of one text. The mode in front is what runs; the other family's work is kept in the strategy (`kept`), unchecked and unshared. Nothing is replaced or removed until the owner says which parts make up the final one.
- **The coach** knows the words, the drawing and what Find found; it writes playbooks as text, checked before they are shown.

## Proven

BB Fade + Walk as an 18-line playbook makes the same trades as the built-in, candle for candle. The picture the owner gave, drawn on made-up candles of that shape, becomes a script that finds itself and the same shape on other days. On random days Find claims nothing.

## Later

- **Code** as a fifth mode, in a sandbox, for words of one's own.
- **Order flow and liquidity** as words: the store has every trade and the best bid and ask with sizes; which side a trade was on is an estimate, and there is no depth beyond the best quotes. **Volume by time of day** needs several stored days.
- A drawing read from a screenshot; other symbols beside the one traded; acting inside a candle.
