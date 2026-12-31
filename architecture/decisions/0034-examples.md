# ADR-0034: Examples

- **Status:** Accepted (owner, 2026-12-31: "build examples next"; "i dont see how to generate a strategy from my success during this session"; "'exact' is the enemy of the daytrader")
- **Date:** 2026-12-31
- **Elements:** comp.strategies, comp.coach

## Context

A drawing, or one trade, says what one moment looked like. A person means a kind of moment. After a good session they have several, and the question is what those had in common that the rest of the morning did not.

## Decision

- **A strategy has examples** (`StrategyExample`): a symbol, a day, a side, when it was filled and got out of, the person's own prices, where it came from, and *yes* or *no*. No market data. They are saved with the version, never run, and not shared with the community.
- **They come from anywhere:** a whole Tutor session or the ticked trades, a single trade, the script's own trades under the chart, and every time Find found. Trades that made money come in as yes and the others as no, because something has to be assumed; the screen says that it is only that, and either can be changed with a click.
- **A fill is not exact.** A time is found when the script gets in within two candles of it. One way in is one example, and what stays true for candles on end is one way in (0.41.0). What the script makes there stands beside it: near in time is not the same trade.
- **What the yeses share** (`learn.ts`) is every word of the language, and every number that Find looks at, counted at the yeses, at the noes, and at any candle around them. Around them, not on the whole day: against a whole day, "before 10:00" would explain any morning best. What is listed was so at half of the yeses at least.
- **Luck is worked out,** as in Find: as many entries at random on the same stretches, forty times over, and the best that is found for those. Only what goes beyond 95% of them is starred. Four trades of one morning usually star nothing, and the screen says so.
- **The script written from them** is one way in, at most two *only if* lines, a stop in ATRs that every yes would have lived with, and the way out that first came near where most of them got out, or else the time they were held. A line is added only when it finds more yeses, leaves out a no, or leaves out other candles. Longs and shorts are learned apart.
- **It keeps to the hours they were made in** (0.42.0), to the half hour, as a line of the script anyone can widen. On 15 stored RGTI days two candles move 7.8¢ on average from 9:30 to 10:00 and 2.3¢ after noon.
- **It is not picked by how it did on the other days.** Tried on 2026-12-31: of the lines that fit seven examples, the tenth that did best on half of the other days did worse than the rest on the other half (longs), and what did well on one half said nothing about the other (correlation from −0.3 to +0.3). Choosing that way would show a better number and mean nothing.
- **It says what it does with them:** found and missed, noes left alone or not, and how often it gets in elsewhere on those days.
- **The coach** is told all of it, and does not change the examples.

## Proven

`tests/strategy-learn.test.ts`. Entries at random star something no more often than luck should let them. On 16 stored RGTI days, eight entries made by *failed break above high of day*, by *touch vwap* and by *touch lower band* give those words back, and a way out after the same number of candles.

## Limits

- One stage and conditions: a pattern in several stages is still drawn, written, or asked of the coach.
- It fits these examples. Whether it holds is for Find and Test, on days that are not among them.
