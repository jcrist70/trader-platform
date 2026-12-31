import { EVENTS } from "./events.js";

/** The playbook's words, once (0.33.0): the editor shows them, and the coach is told them. */
export const WORDS: { group: string; lines: [string, string][] }[] = [
  { group: "Moves, for stages", lines: [
    ["touch upper band", "the candle reaches it; also middle, lower band, ema 9, sma 20, vwap, high of day, low of day, premarket high, opening 15 high, opening price, swing high, swing low, round number, a price"],
    ["near middle by 0.3 atr", "comes that close"],
    ["bounce at middle from above by 0.3 atr", "comes that close to it, stays on its side and turns back; near bounces count"],
    ["turn at middle from below", "reaches it and closes back, on one candle or over two"],
    ["walk upper band for 5 candles", "touches it candle after candle; one miss is allowed"],
    ["hold above ema 9 for 5 candles", "every close on that side"],
    ["hold at middle for 5 candles by 0.5 atr", "stays around it, on either side"],
    ["drift down for 10 candles", "slowly, without a jump: a slow pullback; or drift up"],
    ["pull back 50%", "gives back that much of the rise so far; also pull back 30% to 60%; after a fall, bounce back 50%"],
    ["retest vwap from above", "went through it, got an ATR away, and is back at it"],
    ["reclaim vwap", "closes back above it after three closes below; or lose vwap"],
    ["failed break above high of day", "goes past it and closes back within three candles: a trap, a stop run; or below low of day"],
    ["3 green candles in a row", "or red"],
    ["touch upper band for 4 candles in a row", "every one of them, without a miss (walk allows one); any comparison too: close above vwap for 3 candles in a row"],
    ["plateau for 6 candles by 1 atr", "closes stay within that range"],
    ["rise 2 atr in 10 candles", "or fall"],
    ["new high of 20 candles", "or new low of"],
  ] },
  ...[...new Set(EVENTS.map((e) => e.group))].map((g) => ({ group: `${g}, by name`, lines: EVENTS.filter((e) => e.group === g).map((e): [string, string] => [e.up, `${e.what}${e.down ? `; the other way, ${e.down}` : ""}`]) })),
  { group: "Comparing", lines: [
    ["close above ema 9", "above, below, at or above, at or below, crosses above, crosses below; with + 0.05 or - 0.5 atr after a level"],
    ["rsi 14 below 40", "also macd, and close change 10 above 1 atr"],
    ["ema 20 rising for 5 candles", "or falling; any line or number"],
    ["volume above 2 x normal", "also band width and atr; normal is what it was lately"],
    ["red candle", "or green candle"],
    ["time after 10:30", "or before"],
    ["last trade was not long", "today's last trade"],
    ["holding nothing", "or holding long, holding short; with not before it"],
    ["held for 20 candles", "a way out by time: exit if held for 20 candles, whatever the price did"],
    ["close within 0.05 of upper band", "in dollars"],
    ["close 1 ago below middle 1 ago", "how it was that many candles before"],
    ["close above bb 10 1.5 upper", "bands of another length and width, beside the ones in the first line; also macd 5 20 7 line, signal or histogram; atr 14; high of last 20 candles, low of last 20 candles; average volume 20"],
    ['"dipped" is on', 'something remembered, by its name: is off; was on, before this candle; on for 4 candles'],
    ["pattern longer than 15 candles", "shorter, taller than 3 atr, lower than 3 atr: from its first stage to now"],
  ] },
  { group: "A setup's other lines", lines: [
    ["repeat 2 to 3, at least 2 times", "those stages again and again, until the next one comes; up to 5 times; 2 to 4 times"],
    ["start over if close below middle, before stage 4", "forgets it all; without 'before', at any stage"],
    ["back to 1 if holding long", "keeps the stages up to there"],
    ["only if rsi 14 above 60", "checked when the last stage comes"],
    ["stop pullback low - 0.02", "the lowest since the pattern's high; for a short, stop pullback high + 0.02"],
    ["stop pattern high + 0.02", "of the whole pattern; stop pattern low since 2 - 0.02 counts from stage 2 on; or stop 0.10, stop 1 atr"],
    ["2 loosely touch middle", "one stage looked for more or less exactly than the rest"],
    ["target 2 x risk", "or target 0.30, target 2 atr"],
    ["exit if touch lower band", "as many as you like; any is enough"],
    ["expect touch lower band within 30 candles", "what should follow: Find counts how often it did"],
    ["mirrored", "the same the other way round, for the other side"],
  ] },
  { group: "Above the first setup, for all of them", lines: [
    ["bands 20 2", "the Bollinger Bands: length and width"],
    ["match loosely", "how exactly the pattern is looked for: exactly, closely, loosely, very loosely, or match within 0.3 atr. Near enough counts as there, some candles may miss, a stage may come later. Ways out, stops, targets, times and fills stay exact"],
    ['remember "dipped" when touch lower band, until close above middle', "a name that goes on and off, for conditions to ask about; until is optional, and so is for 10 candles after it"],
    ["warm up 22 candles", "do not decide before that many candles are there; seldom needed"],
    ["entries 09:45 to 15:30", "New York time"],
    ["flat at 15:55", ""],
    ["at most 5 trades a day", ""],
    ["wait 15 minutes after a loss", ""],
    ["turn round", "a setup for the other side turns the position round: sold and shorted at one moment, or covered and bought"],
  ] },
];

export const PLAYBOOK_GUIDE = `- Playbooks: the same strategies as text, and the better way to write one: what rules can say a playbook can, and it can say an order too, such as "hits the band, walks it, bounces at the middle, again and again, until it goes flat". In the strategy editor always write a playbook, never rules, in this block (name and qty above the ---; "for:" as above):
\`\`\`playbook
name: Walk, plateau, fade
description: Short when a walk up the band goes flat
qty: 100
---
bands 20 2
match closely
flat at 15:55

setup walk then fade, short
  1 touch upper band
  2 hold above ema 9 for 3 candles
  3 bounce at middle from above by 0.5 atr
  repeat 2 to 3, at least 2 times
  4 plateau for 6 candles by 1 atr
  5 close below ema 9, within 10 candles
  start over if close below middle, before stage 5
  stop pullback high + 0.02
  exit if touch lower band
  expect touch lower band within 30 candles
\`\`\`
- How a playbook runs: one line, one thing. A stage can only come on a later candle than the one before it; "within N candles" after a stage makes it start over when it is late. Conditions join with "and" / "or", and "not" goes before one. A setup without long or short is only looked for. Every setup that trades needs a way out. Anything after # is a remark.
- Its words, and nothing else: ${WORDS.map((g) => `${g.group}: ${g.lines.map(([l, w]) => (w ? `"${l}" (${w})` : `"${l}"`)).join("; ")}`).join(". ")}.
- Buying, then turning short, then covering is two setups and "turn round", not one with stages. For "buy when it hits the upper band, sell after a walk of four and short there, cover at the middle":
\`\`\`playbook
name: Hit, walk of four, turn short
description: Buy the hit, turn short after four candles along the band, cover at the middle
qty: 100
---
bands 20 2
turn round
flat at 15:55

setup buy, long
  1 touch upper band and holding nothing
  exit if touch upper band for 4 candles in a row

setup sell short, short
  1 touch upper band for 4 candles in a row
  exit if low at or below middle
\`\`\`
- A playbook can come from a drawing: numbered marks on a real day, listed on their screen with how each was read. Keep to what they drew; when a stage is not found where it was drawn, loosen that stage. Day traders do not mean exact numbers: prefer "match closely" or "match loosely" to stretching the numbers of every line, and never loosen what gets them out.
- Find looks for the setup on their stored days. Read its result with them in this order: is it found at all, and at which stage does it stop; does what they expect follow more often than from any candle on that side of the middle band (if the ranges overlap, say that it is not shown to add anything); then what went with success. What goes with it was picked on the earlier days and counted again on the later ones: suggest a line as an "only if" only when it scores above what luck alone reaches and still helps on the later days, one at a time, and say how many times it rests on. If nothing passes, say so plainly, and suggest another idea of theirs to look at rather than more filters.`;
