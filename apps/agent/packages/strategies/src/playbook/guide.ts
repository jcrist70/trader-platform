/** The playbook's words, once (0.33.0): the editor shows them, and the coach is told them. */
export const WORDS: { group: string; lines: [string, string][] }[] = [
  { group: "Moves, for stages", lines: [
    ["touch upper band", "the candle reaches it; also middle, lower band, ema 9, sma 20, vwap, high of day, low of day, premarket high, a price"],
    ["near middle by 0.3 atr", "comes that close"],
    ["bounce at middle from above by 0.3 atr", "comes that close to it, stays on its side and turns back; near bounces count"],
    ["turn at middle from below", "reaches it and closes back, on one candle or over two"],
    ["walk upper band for 5 candles", "touches it candle after candle; one miss is allowed"],
    ["hold above ema 9 for 5 candles", "every close on that side"],
    ["plateau for 6 candles by 1 atr", "closes stay within that range"],
    ["rise 2 atr in 10 candles", "or fall"],
    ["new high of 20 candles", "or new low of"],
  ] },
  { group: "Comparing", lines: [
    ["close above ema 9", "above, below, at or above, at or below, crosses above, crosses below; with + 0.05 or - 0.5 atr after a level"],
    ["rsi 14 below 40", "also macd, and close change 10 above 1 atr"],
    ["ema 20 rising for 5 candles", "or falling; any line or number"],
    ["volume above 2 x normal", "also band width and atr; normal is what it was lately"],
    ["red candle", "or green candle"],
    ["time after 10:30", "or before"],
    ["last trade was not long", "today's last trade"],
    ["pattern longer than 15 candles", "shorter, taller than 3 atr, lower than 3 atr: from its first stage to now"],
  ] },
  { group: "A setup's other lines", lines: [
    ["repeat 2 to 3, at least 2 times", "those stages again and again, until the next one comes; up to 5 times; 2 to 4 times"],
    ["start over if close below middle, before stage 4", "forgets it all; without 'before', at any stage"],
    ["back to 1 if holding long", "keeps the stages up to there"],
    ["only if rsi 14 above 60", "checked when the last stage comes"],
    ["stop pattern high + 0.02", "or stop 0.10, stop 1 atr"],
    ["target 2 x risk", "or target 0.30, target 2 atr"],
    ["exit if touch lower band", "as many as you like; any is enough"],
    ["expect touch lower band within 30 candles", "what should follow: Find counts how often it did"],
    ["mirrored", "the same the other way round, for the other side"],
  ] },
  { group: "Above the first setup, for all of them", lines: [
    ["bands 20 2", "the Bollinger Bands: length and width"],
    ["entries 09:45 to 15:30", "New York time"],
    ["flat at 15:55", ""],
    ["at most 5 trades a day", ""],
    ["wait 15 minutes after a loss", ""],
    ["turn round", "a setup for the other side turns the position round"],
  ] },
];

export const PLAYBOOK_GUIDE = `- Playbooks: a second way to write a strategy, and the better one for anything with an order to it: "hits the band, walks it, bounces at the middle, again and again, until it goes flat". When their screen says a playbook is in the editor, or they describe moves that follow one another, write a playbook instead of rules, in this block (name and qty above the ---; "for:" as above):
\`\`\`playbook
name: Walk, plateau, fade
description: Short when a walk up the band goes flat
qty: 100
---
bands 20 2
flat at 15:55

setup walk then fade, short
  1 touch upper band
  2 hold above ema 9 for 3 candles
  3 bounce at middle from above by 0.5 atr
  repeat 2 to 3, at least 2 times
  4 plateau for 6 candles by 1 atr
  5 close below ema 9, within 10 candles
  start over if close below middle, before stage 5
  stop pattern high + 0.02
  exit if touch lower band
  expect touch lower band within 30 candles
\`\`\`
- How a playbook runs: one line, one thing. A stage can only come on a later candle than the one before it; "within N candles" after a stage makes it start over when it is late. Conditions join with "and" / "or", and "not" goes before one. A setup without long or short is only looked for. Every setup that trades needs a way out. Anything after # is a remark.
- Its words, and nothing else: ${WORDS.map((g) => `${g.group}: ${g.lines.map(([l, w]) => (w ? `"${l}" (${w})` : `"${l}"`)).join("; ")}`).join(". ")}.
- A playbook can come from a drawing: numbered marks on a real day, listed on their screen with how each was read. Keep to what they drew; when a stage is not found where it was drawn, loosen that stage.
- Find looks for the setup on their stored days. Read its result with them in this order: is it found at all, and at which stage does it stop; does what they expect follow more often than from any candle on that side of the middle band (if the ranges overlap, say that it is not shown to add anything); then what went with success. What goes with it was picked on the earlier days and counted again on the later ones: suggest a line as an "only if" only when it scores above what luck alone reaches and still helps on the later days, one at a time, and say how many times it rests on. If nothing passes, say so plainly, and suggest another idea of theirs to look at rather than more filters.`;
