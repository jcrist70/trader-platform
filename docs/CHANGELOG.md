# Changelog

Every rev has a section here before `pnpm rev` will record it (ADR-0006). Each section says what the rev delivers and how to see it working.

## [0.42.0] — 2026-12-31 — filled at the recorded bid and ask

### Changed

- **Tests fill at the bid and ask that were recorded** when the next candle opened: buys at the ask, sales at the bid. Until now every fill was charged 1¢ a share each way, called a cost. It stood for the spread, and it was twice RGTI's real one (1¢ there and back, 98% of the time). There is no fee in it, and none is counted. Trades on the Sketch and beside the examples are filled the same way.
- Where a day has no quotes stored, a spread is assumed, 1¢ unless you say otherwise, and the result says for how many fills.
- **A script written from trades gets in only in the hours they were made in,** to the half hour (`entries 09:30 to 10:00`). What was done in the first half hour said nothing of noon, where the same words came up far more often and led to a third of the move. The line is yours to widen.

### Added

- **Your own trades, each a candle later at the recorded bid and ask,** beside the examples: what a script that knew when could have made. It tells whether the idea is lost by waiting for the candle, or the script does not know yet when.
- **Without the spread,** in the test: the same trades from midpoint to midpoint.

### Fixed

- **Find listed times outside the entries line,** and measured them against the whole day. Both keep to those hours now.
- **A trade held over a hole in the recording was counted,** at the first price after it: on 2026-12-29 "held for 2 candles" lasted from 09:42 to 10:06 and was the best trade. Such trades are left out, and the result says how many.

### How to see it

- Tutor → *Strategy ▾ → From these N trades*. The first test of a symbol reads its quotes once and takes longer. `pnpm test`: `strategies`, `strategy-rules`, `strategy-learn`.

## [0.41.0] — 2026-12-31 — examples, counted right

### Added

- **The Tutor's Strategy menu** (beside Select Bar) has what the ledger bar has: *From these N trades*, and *Add these N trades to* one of yours. The ledger's buttons stay.
- **A margin at the right of the Sketch** to scroll by, since the wheel zooms over the chart, and scroll bars that stay visible. In Sketch the examples scroll with the rest, so the chart is no longer squeezed under them. *Show* brings the chart into sight.
- **What the script makes where you were in,** beside each example it finds and in total against yours; how many of your trades were in and out within one candle, which a script that decides once a candle cannot make; and how much of the result on all stored days is costs.

### Fixed

- **One entry was counted for two examples** when they were up to four candles apart: "finds 4 of 5" was 3 of 5. One way in is one example now, and a condition that stays true for candles on end is one way in.
- **"0 other times on that day"** counted only up to where the replay stood. It says so.
- **A fill after second 30 of a minute was put on the next candle,** in 0.39.0 and 0.40.0, so what was read there included the candle you were in. It is on its own candle now.
- The words on example bands close together no longer run into each other.

### How to see it

- Tutor → a few trades → *Strategy ▾ → From these N trades*. `pnpm test`: `strategy-learn`, `strategy-capture`.

## [0.40.0] — 2026-12-31 — examples

### Added

- **→ Strategy from these trades,** in the Tutor's ledger bar: one strategy out of the whole session. Tick trades to use only those. *or add to…* puts them into a strategy you have.
- **Examples** in the strategy editor: times that are it (*Yes*) and times that are not (*No*). Winners come in as yes and the others as no; change any of them. Each says whether the script gets in there, and how often it would get in elsewhere on those days.
- **What the yeses share,** counted against any candle around them and against your noes. ★ marks what goes beyond what luck gives with so many things looked at. *Only if* adds one to the script.
- **Write the script from these:** the way in that tells the yeses from the rest, a stop every one of them would have lived with, and a way out that fits when you got out. Undo brings the old script back. It is tested at once, and how it did on all your stored days stands beside the examples.
- **Is this it? Yes / No** beside the script's own trades under the chart, and beside every time Find found.
- `exit if held for 20 candles`: a way out by time.
- The coach is told the examples, what the script does with them and what they share.

### Changed

- ADR-0033 (a strategy that trades an account) accepted, not built: always paper first; *Pause* takes the script's hands off entirely, and only the stop at the broker stays.

### How to see it

- Tutor → a few trades → *→ Strategy from these trades*. `pnpm test`: `strategy-learn`.

## [0.39.0] — 2026-12-31 — strategies from the Tutor

### Added

- **→ Strategy on every trade in the Tutor's ledger.** Your entry and exit become the marks, what led there and what was true there becomes the script, and Trade Agent's editor opens over the Tutor with it: Rules, Sketch, Playbook, Form, Find, Test and the coach, all as in Trade Agent. The replay pauses.
- **Strategy, beside Select Bar:** make one from two candles you click (in, and out), draw a new one on this day, or open one of yours.
- **The coach knows the trade it came from,** and starts from it: what was there, more like it on your stored days, whether the exit was part of the idea.
- A draft from the Tutor's coach opens in the editor, with its chat.
- The day you are replaying is shown in the editor only up to where your replay stands. *Show all of it* shows the rest.
- ADR-0032 accepted. ADR-0033, proposed: letting a strategy order in Live Trader, by your permission, with your stop loss, pause, unpause and stop.

### Fixed

- **The Tutor's chart said UTC:** the open stood at 14:30. It says New York time now, as Trade Agent's does.

### How to see it

- Tutor → make a trade → *→ Strategy* in the ledger. `pnpm test`: `strategy-capture`.

## [0.38.0] — 2026-12-31 — a strategy keeps its chat

### Added

- **Opening a strategy brings back its chat with the coach,** on any device, and you go on from there. *New chat* starts another about the same strategy, and the earlier ones are in the list beside it.
- A chat begun before the first save goes with the strategy once it is saved. *Save as new* takes it along too, and the first one keeps it.
- Chats from before this version are found by the strategy's name in them.
- *Show another day that has it* is also offered when, on the day shown, no buy turns into its short.
- ADR-0032, proposed: developing strategies from the Tutor, Live Trader and Stats too.

### Fixed

- **The drawing could begin in the middle** (0.37.0): the short as 1 and its cover as 2, with the buy as 3, hours later. Marks of an earlier idea on the same day pulled it there. It now begins with the buy that turns into the short.

### How to see it

- Open a saved strategy with *Edit*. `pnpm test`: `coach`, `strategy-same`.

## [0.37.0] — 2026-12-30 — one strategy, four views

### Changed

- **Rules, Sketch, Playbook and Form always show the same strategy** (ADR-0031). A change in any mode, or by the coach, is in all of them at once. Before, rules and playbook were two strategies kept side by side, so the coach could write rules while the Sketch still showed an older idea.
- The drawing follows the script: every line that happens on the day gets its mark where the script does it, on any day chosen. Without a drawing, the latest stored day that has all of it is opened. Such marks are nothing to save or undo.
- The script follows the drawing line by line: a mark changes its own line, and the rest stays as written.
- Marks you drew for lines that are gone are listed under the chart, to be put back. An earlier playbook or set of rules kept with a strategy is offered with *Use it instead*.
- ↶ in the drawing brings back the whole strategy, script and marks.
- The coach is told the one script and the drawing, whichever mode is open, and writes playbooks in the editor.

### Added

- *Buy here* and *Short here* can be dragged over the candles that make them so, such as a walk. A day can have one of each: buy, turn short, cover. Sold and shorted at one moment is one mark.
- *Start empty* in the Sketch, for another idea; *Show another day that has it* when the script does not happen on the day shown.
- Words: `for 4 candles in a row`, `holding nothing`, `remember "x" when … until …`, `within 0.05 of upper band`, `1 ago`, `bb 10 1.5 upper`, `macd 5 20 7 line`, `atr 14`, `high of last 20 candles`, `average volume 20`, `warm up 22 candles`, stops and targets in percent. The Form has lists for the first three.
- JC BB 2 and 3 with a tolerance can be taken over without it, and then changed in every mode.

### How to see it

- Open a strategy, tell the coach "buy the upper band, sell after a walk of 4 and short there, cover at the middle", and go through the four buttons. Change the 4 in any of them. `pnpm test`: `strategy-same`.

## [0.36.1] — 2026-12-30 — marks before the open

### Fixed

- **Trade Agent went blank** when the word list was opened on a circle, an arrow or a click before 09:30, and with some arrows there as soon as they were drawn (0.35.0). The list asked how much of the move since the open had been given back, when there was no open yet. Marks before the open now count from the pre-market candles before them.
- **One part failing no longer takes the page with it.** The drawing, the strategy editor and Trade Agent as a whole each say so in their place, keep your work, and offer to try again and to download a report for the developer.
- An arrow before the open could be read as "below VWAP", which only begins at the open.
- A mark before 09:30 now says that scripts only look from the open.

### How to see it

- Sketch → *All day* → circle candles before 09:30 → open its list. `pnpm test`: `playbook` (a mark anywhere on a day).

## [0.36.0] — 2026-12-30 — the coach looks, draws, and says when it cannot

### Added

- **The coach looks for itself** in the strategy editor: your stored days, a day's candles, what the script does on a day with stops and aims, Find, Test (also on some of the days only), and the four ways of matching; also for a script of its own that it only tries. It asks, your page looks, and it goes on by itself; a line shows what it looked at, to open. *Stop* ends it; after 12 rounds it asks to go on.
- **It edits your drawing:** arrows, ovals, entries and exits, moved, added, removed, re-worded, labelled, on this day or another. The script follows. ↶ in Sketch, or *Undo* beside the script, takes it back. What does not fit the day or the language is not drawn: it is told why and puts it right.
- **It says what it would change first** about a drawing and its script, by what it found, with how many versions it tried.
- **When it hits a wall** it says what is missing, what works today and what would have to be built, with *Download for the developer*. The same file is there for every failure (the provider's answer, or rules that did not check out three times, as they came), and at any time with *Report*. It holds the chat, the failures and what was on the screen; never a key.

### Changed

- The coach's strip in the editor is taller, and can be dragged taller still.
- What was looked up for one question is not sent whole again with the next ones, and does not count as a question.

### How to see it

- Trade Agent → *Copy and edit* → *Sketch*, draw, then ask *Review this: what would you change first?*
- `pnpm test`: `playbook` (the coach draws; the coach looks) and `strategies` (asking to see, going on, walls, failures and the report without keys).

## [0.35.0] — 2026-12-30 — meant, not measured: looser patterns, areas, and the trade on the chart

### Added

- **How exactly a pattern is looked for:** *exactly, closely, loosely, very loosely*, for a whole playbook (`match loosely`) or a single stage (`2 loosely touch middle`). Near enough counts as there, some candles may miss, moves may be smaller and stages later. Ways out, stops, targets, times and fills stay exact, and near enough does not cancel a pattern. New drawings start with *closely*; what was saved before stays exact. **Compare** looks four times and shows what each step brings in, beside what happens anyway.
- **◯ Area** in Sketch: an oval around candles that belong together. It is read by what is in it (a plateau, a level that holds, a slow stretch), moved by its edge or number, stretched by its sides. Any mark can also be *only a place*, and no part of the script.
- **The trade on the chart**, as one draws: the fill, the stop in red, what it means to get to in green, and where it got out; under it the times and prices, and the risk against the reward. *trades* turns them off.
- **Stops from the pullback:** `stop pullback low - 0.02`, now what a drawing starts with; or from any stage, `stop pattern low since 2 - 0.02`.
- **Words:** `drift down for 10 candles` (a slow pullback), `pull back 50%`, `hold at middle for 5 candles`, `retest`, `reclaim`, `lose`, `failed break above`, `3 green candles in a row`; the opening range, opening price, swing high and low and round number as levels; and by name: hammer, engulfing, stars, long wicks, inside and outside candles, volume spike, climax, drying up, absorption, higher low and the other swings, double top and bottom, fair value gap, divergence, trend, chop, squeeze, expansion. The shapes measure as the Tutor's do. Each mark offers all of them, with a ✓ at those that are true there.
- **Labels** on a mark (*trap, buyers step in, news…*, or one's own): kept with it and told to the coach, never part of the rules.
- **A name and a description out of the drawing,** in place of the ones of the strategy it started from. What was typed by hand is left alone.

### Changed

- "✓ The script finds what you drew" now says what it means: the stages are there that day, not that it is worth trading.
- Contracts 0.18.0: marks have areas, labels and a `match`.

### How to see it

- Trade Agent → *Copy and edit* → *Sketch*. `pnpm test`: `playbook` (looser never loses what exactly finds; the new words; stops from the pullback; an oval).

## [0.34.0] — 2026-12-30 — Sketch: a TradingView chart, and marks that can be changed

### Added

- **The chart in Sketch is the TradingView chart of the other pages.** Drag to scroll, wheel or pinch to zoom, two fingers sideways to scroll, drag an axis to stretch it, double-click an axis to reset it. The wheel and the axes work while drawing too. *Session* and *All day* fit the day; its lower corner makes the chart taller.
- **Marks can be changed.** Click one: drag it to move it, drag an end to stretch or turn it, and set its color, size, line and a note in the bar that opens. ⌫ deletes it, the arrow keys nudge it by a candle or a cent (ten with ⇧), ⌘Z and ⇧⌘Z undo and redo. A mark that was moved is read again where it now is; the words chosen for it stay if they are still true there.
- *✥ Move* is the tool one starts with and returns to after a mark, as in Live Trader; *keep drawing* stays with the pen.
- The coach is told the notes.

### Changed

- A day opens on the whole session, 09:30 to 16:00, instead of its first two hours.
- Contracts 0.17.0: a mark may have a `color`, a `width` and a `style`. Drawings saved before are as they were.

### How to see it

- Trade Agent → *Copy and edit* → *Sketch*. `pnpm test`: `playbook` (what is drawn can be moved, stretched and restyled).

## [0.33.1] — 2026-12-30 — choosing a day to draw on

### Fixed

- **Sketch: a day chosen from the list showed only its first candle.** It now opens on the first two hours of the session, or on the part where something is drawn. A day without stored candles says so, and choosing several days quickly shows the last one chosen.
- An empty playbook is no longer shown as an error before anything is drawn.
- **Two services writing the file key store at once** could lose one's token, and a new member's order engine then answered 503. Only where keys are kept in that file, which is what the tests use; the Mac's Keychain and AWS keep each key by itself.

### How to see it

- Trade Agent → *Copy and edit* → *Sketch* → choose another day. `pnpm test`: `playbook` (a day opens on a part one can draw on).

## [0.33.0] — 2026-12-30 — draw it: strategies as a picture, a playbook, a form, beside the rules

### Added

- **Modes in the strategy editor:** Rules, Sketch, Playbook, Form. Switching loses nothing: each strategy keeps the work of the others, and says which one runs. The rules are as they were.
- **Sketch.** A stored day's chart to draw on: drag an arrow over a move, click a candle for a touch or a bounce, mark where to get in and out and what to expect. Each numbered mark is read from the candles under it (*touch upper band*, *walk upper band for 5 candles*, *bounce at ema 9*, *repeat 2 to 3*, *plateau for 6 candles*), with the other readings that were true there to choose from. The script it makes is run on that day at once, and each mark says whether it was found.
- **Playbook.** The strategy as text, one line for one thing: stages in order, near bounces, repeats until the next stage, plateaus, time limits, what starts it over, stops at the pattern's high or low, targets in risk, both sides with *mirrored*. Mistakes are said at their line; its words are listed under it.
- **Form.** The same playbook, line by line, with lists to choose from.
- **Find.** Every time it happened on your stored days: how far it got at each stage, how often what you expect followed, against how often it follows from any candle there, and what was different when it worked, with what luck alone would show. Each time can be looked at on the chart, its stages numbered.
- **The coach** sees the drawing, how each mark was read, and what Find found, and writes playbooks.
- While a playbook runs, the Agent Log says which stage each setup is at and what it waits for.

### Fixed

- **The coach could be gone until the page was loaded again:** one failed request was taken as "not running". It now keeps trying while the panel is open, in Trade Agent and the Tutor.
- **A page left open over an update** went on without what was new. Trade Agent now says that a newer version is running, with a button to reload.

### How to see it

- Tools → Trade Agent → *Copy and edit* → *Sketch*. Draw, then *Find*, then *Test*.
- `pnpm test`: `playbook` (the same trades as the built-in; the language; stages; the drawing that finds itself; nothing claimed of random days) and `strategies` (stored with its drawing; errors by line; the coach's playbooks).

## [0.32.0] — 2026-12-30 — the walk back along the same band

### Added

- **BB Fade + Walk 10×1.5σ,** a new built-in, written as rules. It fades the outer bands and gets out when a candle touches the middle one. Then it waits for the opposite band, with one exception: turned away at the middle, back at the band it came from, and walking along it for three candles, it gets in there again. Each stage comes on a later candle than the one before; a close through the middle, or the opposite band, cancels it. *Copy and edit* opens all of it.
- **How long a step has been on,** as a condition: *has been on for … candles*. The count starts again when the step goes off. The coach can draft it.

### How to see it

- Tools → Trade Agent → strategy *BB Fade + Walk 10×1.5σ (L/S)*; the walk's length is in *Go long* and *Go short*.
- `pnpm test`: `strategy-rules` (every entry on 60 made-up days checked again from the candles alone; how long a step has been on).

## [0.31.0] — 2026-12-30 — describe it, and tune it, in the strategy editor

### Added

- **The coach is in the strategy editor.** Describe what you want, or what to change, in the box at the top; the rules below change at once.
  - *In plain words* marks what is new and what is gone. The test runs again by itself, with *Before* and *Now* side by side. *Undo the coach's change* takes back one change after another, rules and result; an earlier answer's rules can be put back too.
  - The coach sees the rules as they stand in the editor, your own changes included, and their test: the numbers, day by day, by side, by half hour and by way out, and the worst and best trades. So *what do the losing trades have in common?* has an answer.
  - If you change a rule by hand while it is writing, it does not write over it: you choose.
  - Each time the editor opens, a new chat, kept with the others. A draft opened from the Coach tab goes on in the chat it came from. Nothing is saved until you press Save. The *Coach* button hides the strip.
- A strategy of yours opens with its version's latest test, if it has one.

### Fixed

- **A change drafted by the coach to a strategy you had saved** opened as if nothing had changed (since 0.28.0): *Save* stayed off, and *Test* ran the saved version, not the draft.
- A test no longer reads as out of date just because the strategy was saved.
- The community's pages no longer load the contracts' checking library (since 0.30.0).

### How to see it

- Tools → Trade Agent → *Copy and edit*, *New* or *Edit*: write in the box at the top.
- `pnpm test`: `strategy-rules` (what the coach is told in the editor) and `strategies` (its instructions, and drafts checked).

## [0.30.0] — 2026-12-30 — strategies that remember

### Added

- **The last trade and the position, as conditions.** In the editor's left list, under *Remembered*: *the last trade* was / was not a long or a short; *my position* is / is not a long, a short or nothing. So "out at the middle band and not in again until the other band" is an exit at the middle and *the last trade was not a long* beside the long entry (and the same for shorts).
- **Steps to remember.** A step has a name, a rule that turns it on, one that turns it off, and, if wanted, a number of candles after which it is forgotten. Entries, exits and other steps ask whether it is on, or was on before this candle, for set-ups in two moves or more. Every step is off at the open and after a *Reset*. If the strategy is switched on later in the day, it catches up with the candles that went by. The Agent Log keeps every step's state with each candle.
- **JC BB 3 can be copied as rules,** its mid-walk included, as four steps: the same trades as the built-in, candle for candle. JC BB 2 and 3 with a tolerance still keep the built-in.
- **The coach** can draft and explain all of this.

### Fixed

- **JC BB 3's walk carried over.** Since v01 the built-in kept its walk from one run to the next, so a walk begun on one day could go on into another day, a *Reset* or the next day of a test. It now starts every run without one. Results with *mid-walk* on, from before this, may change.
- After *Reset*, trades a day and the wait after a loss count from the start again. Before, the earlier run's trades still counted.
- What is wrong with a condition is said for the condition that was meant.

### How to see it

- Tools → Trade Agent → *Copy and edit*: *+ and* on an entry, then *the last trade* in its left list; or *+ step* under *Steps to remember*.
- `pnpm test`: `strategy-rules` (JC BB 3 and its copy agree with the walk on; the last trade; steps on, off, lasting, before this candle, and off at every start) and `strategies` (a draft with steps).

## [0.29.0] — 2026-12-30 — strategies start warm, from the pre-market candles

### Changed

- **Every strategy in Trade Agent decides from the first candle of the session** (the 09:30 one, so the first entry is at 09:31), built-in ones and your own. It starts from the day's pre-market candles, the same ones the chart's indicators start from, so its bands and averages are the ones on the chart. Before, a 23-candle warm-up meant nothing before about 09:53.
  - *Warmup* on the desk counts the pre-market candles. A day without any still warms up after the open.
  - VWAP and average volume count from the open: the pre-market's thin volume says nothing about the session's.
- **Test starts warm too,** and says on how many days there were no pre-market candles. Results from before this are marked: test again, because the numbers change.

### Fixed

- The strategy editor's ✕ stays on its condition's line in a narrower window.

### How to see it

- Tools → Trade Agent: load a day and play. The Agent Log's first line, 09:30, is a decision, not a warm-up.
- `pnpm test`: `strategy-rules` (built-ins and their copies still agree when warm; VWAP from the open; a cold day is counted) and `agent-app` (the first finished candle is decided on).

## [0.28.0] — 2026-12-30 — your own strategies: built, tested, drafted with the coach, shared

### Added

- **Your own strategies in Trade Agent** (ADR-0029), as rules, not code. *Copy and edit* starts from any built-in, *New* from an empty one. Yours are listed first, under *My strategies*.
  - **The editor:** indicators (EMA, SMA, Bollinger Bands, RSI, MACD, VWAP, ATR, the high and low of the last N candles, average volume); when to go long and short and when to get out, as conditions joined by *and* and *or*; stop, target, entry times, flat at a time, trades a day, the wait after a loss. The rules are read back in plain words as you change them.
  - **Copies decide exactly as the built-ins do.** JC BB 3 (and JC BB 2 with a tolerance) keep the built-in and change its settings.
  - **Every save is a new version,** in your own space, and versions never change. The record names the strategy and version on every order the agent sends and its fills.
- **Test** on your stored days: profit and loss a day, trades, the average trade, the deepest fall, the 95% range of the average day, the worst, middle and best trade, every trade, and the days after the version was saved on their own. Orders are filled at the next recorded candle's open, less 1¢ a share each way (change it as you like).
- **The coach drafts them.** Describe an idea in Trade Agent's Coach tab: the rules come as a card, *Open in the editor*, and you change and save them. It can change one of yours, and it sees the last test. The platform checks each draft before you see it.
- **Strategies** in the community's menu: what people shared, as rules in plain words, with results the platform measures itself on the same stored days for everyone, good or bad; *Copy to mine*, new versions, *Measure again*, *Stop sharing*.
- Contracts 0.13.0: `StrategySpec`, `StoredStrategy`, `StrategyResult`; `GET/POST /v1/strategies`, `/v1/strategies/test`, `/v1/strategies/archive`.

### Fixed

- **Trade Agent could pile up entries and then be unable to get out** (since 0.25.0). Its entry is a limit at the touch; when the price moved away it kept working, and the strategy, still flat, sent another on the next candle. Several could then fill together, and the risk check refused the exit because it was larger than one order. Now an entry may pay up to *Tol* past the touch (the field did nothing in Trade Agent before; it fills at the touch it finds, never worse than that), and has until the next finished candle: then it is canceled and the strategy decides afresh, from the position the order engine holds. And getting out is never refused for its size, the age of the quote or the pace of orders.
- **A key or sharing change just as a member's services came up** could hang for 45 seconds and fail ("did not start in time"): the restart waited on the first start, whose services it had stopped. It now lets that start finish.

### Not yet

- Code as a strategy, rules with steps to remember, and selling: planned in ADR-0029.

### How to see it

- Tools → Trade Agent → choose BB Fade 10×1.5σ → *Copy and edit* → *Test* → *Save* → *Share*.
- In the Coach tab: "Help me build a strategy".
- `pnpm test`: `strategy-rules` (each built-in and its copy, candle for candle on 12 days; stop, target, times, limits; no look-ahead; only recorded prices) and `strategies` (versions, the record's names, sharing with measured numbers, the coach's drafts checked).

## [0.27.0] — 2026-12-30 — Coach: as many chats as you want; how much it reads, per person

### Added

- **Chats.** *+ New chat* in the community's Coach and in the Coach tabs of the Tutor and Trade Agent. Each chat has its own history and context. All of them are in every place: start one in Trade Agent and go on with it in the Tutor or the community. Rename, delete, and find (from eight chats on). A chat is named by its first question until you name it. A tool's tab opens the latest chat asked from a tool.
- **How much of a person's other chats the coach reads, set by the owner** (Admin → *The coach, per person*, with the owner's own row first): no limit, none (each chat on its own), 15k, 50k, 200k tokens, or any number. **No limit is the default;** 0.26.0 had a fixed limit of about 15,000 tokens. The chat itself always goes whole.
- **Each person's own switch:** My account → *My other chats*.
- **What each person used this month** in Admin: questions, tokens read (and how much of that from the provider's cache) and written, as the provider counts them.
- **Prompt caching with Anthropic:** what stays the same between questions (the rules, trendstat's findings, the other chats) is marked for Anthropic to keep, so asking again within five minutes reads it at a fraction of the price.

### Changed

- Every question now carries who asked it, so that people can be invited into a chat later. A chat with others in it will never be given its members' private chats (ADR-0026).
- A chat longer than the model can read says so in plain words. When it is the other chats that make it too long, the coach reads fewer of them and answers.
- Admin's per-person rows line up.

### How to see it

- Tools → Trade Agent → *Coach*: *+ New*, ask, then *☰ Chats*. The same chats are under Coach in the community.
- Admin → *The coach, per person*.
- `pnpm test`: `coach` (separate histories, one list everywhere, the limits, the switch, too long, use counted, never anyone else's).

## [0.26.0] — 2026-12-30 — one Coach across the Tutor and Trade Agent

### Added

- **The Coach in Trade Agent:** the *Coach* tab under *Ind*, as in the Tutor. When you send, it sees what is on the screen: the symbol, day and replay time; the strategy with its rules and settings; the ledger; the Agent Log (every trade and every refusal, and the latest 30 candles without a trade); and the candles so far. It keeps the agent's trades apart from yours, and never says that a strategy works.
- **One conversation across the tools.** The Tutor's and Trade Agent's Coach tabs open the same conversation, *Tutor and Trade Agent*; your Tutor conversation goes on in it. Each question keeps the screen it was asked on (tool, day, replay time, strategy). With both open, a question asked in one shows in the other.
- **The coach knows your other conversations,** wherever you talk with it: yours only, the most recent first, up to about 60,000 characters with each question. My account → *My own record*, switched off, leaves them out.

### Fixed

- **The Tutor told the coach the end of the current minute.** The candle being formed was sent as recorded, with its final high, low and close. It is now sent as it stands on the screen, marked *still forming*.
- **The coach saw the oldest 20 trades, labelled "newest last", without their times.** It now gets every trade, oldest first, with entry and exit times of the replayed day, so it can check the 15-minute rule.
- **The coach saw only the last 60 candles;** it now gets every candle since the open.
- **Smaller windows:** in the Coach tabs the question box stays in view; in Trade Agent the chart no longer covers the Ledger and Agent Log tabs, and opening Coach or Ind keeps the same candles in view.

### How to see it

- Tools → Trade Agent: load a day, play, open *Coach* and ask "Why did the agent take its last trade?". Open the Tutor's Coach: the same conversation.
- `pnpm test`: `coach-screen` (nothing past the replay's clock, every trade in order with its times, trades and refusals in the log) and `coach` (one conversation for both tools, the other conversations go along, nobody else's do).

## [0.25.1] — 2026-12-30 — Trade Agent opens

### Fixed

- **Trade Agent's tile opened another Community tab.** The gateway sends a short list of paths to a person's own cell: the tools' pages and the API. Everything else goes to the community. `/agent` was not on the list, so it got the Community page. It is now on the list.
- In DEV, `/signin` knows `agent`, and `pnpm agent` opens Trade Agent as `pnpm tutor` opens the Tutor.

### Changed

- **The project's documents live in `docs/`** (moved by the owner): `docs/CHANGELOG.md`, `docs/REVS.md`, `docs/ROADMAP.md`, `docs/WINDOWS.md`, and the to-do lists in `docs/ToDos/`. `pnpm rev` reads the change log from there; the README, ADR-0006 and the registry point there.

### How to see it

- Tools → Trade Agent opens Trade Agent, with its own tab icon.
- `pnpm test`: through the gateway, a member's `/tutor`, `/stat` and `/agent` are each their own page.

## [0.25.0] — 2026-12-29 — Trade Agent, first slice (R3)

### Added

- **Trade Agent** at `/agent`, from its tile in the community (no longer greyed). It is tradeAgent v01's own screens and agent, copied into the platform at 9212f86; tradeAgent v01 itself is unchanged.
  - **The session is the Tutor's:** Load a recorded day, then Play, Pause, Reset and Speed (1×–30×). Candles form from the replayed trades.
  - **The agent decides on each finished candle,** never the forming one. It uses v01's StrategyRuntime and its catalog of 22 strategies (EMA cross and stack, price-over-EMA, BB fade, boundary and mid-exit, JC BB 1–3, RSI-2 and RSI mean-revert, MACD histogram, breakout), with each strategy's help.
  - **The RiskEngine checks each intent.** What passes goes as Long, Short or Flatten to your simulator account, which fills against the replay. A refused order is logged as refused.
  - **Agent Log:** the verdict, the indicators and the reason for every candle. LONG and SHORT markers are drawn on the chart.
  - **The ledger** is the sim account's trades, with the replayed day's times.
  - Manual Long, Short and Flatten stay available for overrides. The agent can be turned off, and its strategy, quantity, maximum position and warm-up can be changed.
- **Replay only.** Its orders are named `agent` in the record, and the order engine refuses an `agent` order on any account but `sim`, whatever the page sends.
- `apps/agent/REVIEW.md` lists v01's parts and what replaced them. The open items are: warming the strategy up on the pre-market candles, the risk limits, and the Tutor and Trade Agent sharing one replay. Batch tests, a paper account and Pine parity come later in R3.
- `ToDos_List1.md`: what is left before R3.

### How to see it

- Tools → Trade Agent. Load a day and choose a strategy (Scalp EMA 3/7 with Warmup 3 trades within minutes), then Play at 30×. Watch the Agent Log and the ledger.
- `pnpm test`: the strategy trades a replayed day on `sim`, on finished candles only and in order; every order line in the record is the agent's; an `agent` order on another account is refused (403).

## [0.24.8] — 2026-12-29 — Trade Stats, Trend Stats, Trade Agent; the desk is the owner's

### Changed

- **One naming on every screen.**
  - **Trade Stats** (was tradeStat) is the app for your stored days and your trades.
  - **Trend Stats** (was "trendstat studies") is the platform's statistics research: Trade Stats' Studies and Findings pages, run by trendstat through the stats service.
  - The new names are used in the tiles, tab titles, page headers, Settings, Family, the coach's findings heading and a milestone. Code names, paths and the trendstat repository keep their names.
- **The desk is the owner's.** Members no longer see its tile. The gateway refuses `/desk` to a member and sends a member who opens it to Tools. The owner keeps it, including when supporting a member.

### Added

- **Trade Agent's tile,** greyed with a dashed border and "Coming soon" until it is built (R3). It has its own icon (sky blue, a robot's head) and is never a link.

### How to see it

- Home and Tools: Live Trader, Tutor, Trade Stats, Trend Stats, Trade Agent (greyed), and Desk for the owner only.
- `pnpm test`: a member's tools have no desk and Trade Agent greyed; a member opening `/desk` is refused.

## [0.24.7] — 2026-12-29 — the tool tiles

### Changed

- **Your tools (Home and Tools).** Each tile shows the tool's tab icon, its name, and what it is for: "Trade your account", "Practise a past day", "Your days and trades", "Studies and findings", "Accounts and services". On the Tools page the line is the full description.
  - On Home the five tiles sit in one row on a computer and two columns on a phone.
  - The open-in-new-tab arrow sits in the corner and turns gold on hover, with the border; the keyboard focus ring shows.
- **trendstat studies has its own icon** (pink, a lens over a line). tradeStat's tab shows it while on Studies, and the bars icon on its other pages.

### How to see it

- Home and Tools in the Community.

## [0.24.6] — 2026-12-29 — Live Trader stays live whatever the Tutor replays

### Fixed

- **Live Trader showed a past day.** When the Tutor (or the desk) loaded a recorded day, the master put that day in place of the live market for every screen: the channel, the latest quote, the bars, the snapshot and the volume. It stayed so until the replay was stopped, and closing the Tutor does not stop it. So Live Trader showed 22 Dec on the 29th, with prices running into the replayed session and a flat line to its end.
  - **The live market is always published.** The replay's events go out beside it, marked as the replay (0.24.1).
  - **Live Trader takes live events only,** and its bars, quote and volume are always today's.
  - **The Tutor gets the replay's figures by asking for them** (`?replay=1`); the desk does the same while it replays.
  - **Live Trader's entries are no longer refused** while a replay is loaded somewhere on the instance: its prices are the market's.
- ADR-0013 records the change.

### How to see it

- Load a day in the Tutor, then open Live Trader: its chart, quote and tape are today's, and they stay so after the Tutor is closed.
- `pnpm test`: while the Tutor plays a day, none of its trades or quotes reaches Live Trader, and Live Trader's order is not refused.

## [0.24.5] — 2026-12-29 — every tab has its own icon

### Added

- **Tab icons.** Each screen's browser tab shows its own icon, a white mark on a colored square:
  - **Community:** blue, two people.
  - **Live Trader:** red, two candles.
  - **Tutor:** amber, play.
  - **tradeStat:** violet, rising bars.
  - **Desk:** green, four panes.
  - **The platform's own pages** (status, sign-in, "Starting…", the certificate page): teal, a rising line.

  Each icon is SVG built into its page, so it needs no extra request and works through the gateway the same as on the Mac.

### How to see it

- Open the Community, Tutor and tradeStat in tabs: each tab shows its icon.
- `pnpm test`: every page names its icon, and no two screens share one.

## [0.24.4] — 2026-12-29 — AWS trusts the GitHub ship from this repository

### Fixed

- **The GitHub ship job could not sign in to AWS** ("Not authorized to perform sts:AssumeRoleWithWebIdentity"). Since 2026-07-15 GitHub names a new repository's jobs with its fixed ids as well as its name: `repo:jcrist70@10572785/trader-platform@1505856874:environment:prod`, not `repo:jcrist70/trader-platform:environment:prod`. This repository was created on 2026-12-21, so its jobs carry the new name. The deploy role now trusts both forms, each exactly; the ids are the variable `github_repo_ids`.

### How to see it

- `terraform -chdir=infra/aws apply` changes only the deploy role's trust; then re-run the failed ship job.

## [0.24.3] — 2026-12-29 — a feed switch no longer locks itself out for 30 s

### Fixed

- **Switching feed (SIP ↔ IEX) could be refused for 30 s.** Alpaca allows one market-data connection per key. On a switch (your choice in My account, the fall back to IEX, or the return to SIP) the hub opened the new connection before the old one had closed, so Alpaca could still count the old one and refuse the new one (406). The hub then reported "another program is using it" and waited 30 s. The GitHub test run caught it.
  - **The new connection waits** until the old one has closed (at most 3 s).
  - **A 406 right after the handover** (Alpaca letting go a moment late) is retried after 1 s, up to 5 times, without reporting a refusal. A 406 at any other time is still another program holding the key: 30 s, as before.

### How to see it

- `pnpm test`: the test Alpaca now lets go of a closed connection 150 ms late, as the real one can; the SIP → IEX → SIP switches go live at once.

## [0.24.2] — 2026-12-29 — the GitHub ship passes typecheck

### Fixed

- **`pnpm typecheck` failed on a clean install (the GitHub ship).** The app builds take esbuild's types, and a test opens a WebSocket with `ws`, but the root package declared neither: they came along with `tsx` and the services, so they resolved only where something had put them at the top of `node_modules`. The root now declares `esbuild` and `ws` (dev), at the versions the lockfile already has; nothing new is downloaded.

### How to see it

- On the Mac, `pnpm install` once, then `pnpm typecheck`.
- Merge to main: the GitHub test job passes typecheck.

## [0.24.1] — 2026-12-29 — the Tutor shows the recorded session only

### Fixed

- **The live market reached the Tutor's chart.** The master's market channel carries the replay while one is loaded and the live market otherwise. When the master restarted (CORE1's nightly stop and morning start, or a restart after a crash), its replay was gone, the open Tutor still thought its session was loaded, and it drew the live trades. That gave candles from other days, a clock showing the time of day, a "Cannot update oldest data" error, and indicators (Bollinger, MACD, EMAs) drawn as straight lines between the session's bars and the live ones.
  - **Replay events are marked.** The master marks every trade, quote and bar a replay plays (`replay: true`); the live market never carries the mark. The Tutor takes only marked events, and only of the loaded day.
  - **A restart stops the session.** When the master has started again, the Tutor stops its session and says to press Load.
- **Reveal All on a tape that ends inside its last minute** started past the tape's end and failed. It now stops at the tape's last event.

The Tutor has no live mode: "Paper (next)" is not built, and live trading is Trader's.

### How to see it

- `pnpm test`: the tutor test sends live trades during a replay and after a restart of the master; none reaches the chart, and the restart stops the session.
- Bollinger on a clean replay: Load a day, turn on BB 20, Reveal All. The bands follow the price.

## [0.24.0] — 2026-12-29 — tradeStat's catalog lists at once; the tapes are counted when written

### Changed

- **The catalog lists, it does not count.** Days, symbols, feeds and sizes come from the folders, so the Data page opens at once, whatever the store holds. Before, the first open read every tape (1.3 GB on AWS).
- **Counted when the data is written.** Each tape gets a small summary: records, first and last, the regular-session minutes it has data in, and how many records came from history. It is kept at `<store>/index/<the tape's path>.json`.
  - **The recorder** brings its tapes' summaries up to date every half minute, reading only the lines added since.
  - **A history fill** counts the rows it adds as they join the fill file.
  - **Compaction** writes the Parquet's summary from the rows it already has.
  - **Today's row** stays current: the catalog also reads a few MB of new lines itself when a summary is a little behind.
- **Counted only what you open.** A day with no summary yet (recorded before 0.24.0) shows `…` until you open it; it is then counted once and kept. "Count N days (size, once)" counts the shown ones on request.
- **Parquet tapes counted from their footer.** A Parquet compacted before 0.24.0 has its rows counted from the footer (the last few KB), with no column read. Its coverage comes from the recording's own gaps. The old way read the whole time column.
- **Kept beside the store, by relative path.** The summaries travel with the store: the Mac to AWS, S3 and back. The old per-instance `state/catalog.json`, keyed by full paths (so the move to AWS made it count everything again), is removed.
- **Safe for the tapes.** A tape only grows, so a summary is brought up to date from where it ended; the file's first bytes show it is still the same file, and a half-written last line waits. Tapes are read in 4 MB pieces, letting the master's other work run between them.

### How to see it

- `pnpm test` → `catalog`: listed with nothing counted and no tape read; one row counted on request and kept; growth read from where the summary ended; a half-written line waits; another file under the same name counted afresh; moved to another folder and still counted; compaction's summary from its rows; an old Parquet counted from its footer.

## [0.23.1] — 2026-12-29 — tradeStat's catalog on the small machine; a crashed service comes back

### Fixed

- **tradeStat's catalog on AWS ("Catalog: socket hang up").** Indexing the store read each recorded tape whole, as one string with its lines split out. A day's quotes can be hundreds of MB, more than CORE1's memory allows. Tapes are now read in 4 MB pieces, with the same counts.
- **A service that ended on its own stayed down** under `pnpm start` and on the hosted platform (no file watching to restart it). It is now started again: after 1 second, longer if it keeps ending (up to a minute). The others keep running throughout.

### Added

- **Tests:** each test file may take up to 5 minutes (it was 30 seconds); the gateway's had grown past 30 with each person's accounts. Tests keep their own, tighter limits.
- **`pnpm core1 journal [lines]`:** the platform's own output on CORE1 (crashes, out of memory), the kernel's out-of-memory kills, and memory now.

## [0.23.0] — 2026-12-29 — 2-step sign-in; the owner's Admin page

### Added

- **2-step sign-in.** A code from an authenticator app (Google or Microsoft Authenticator, 1Password, Authy…) as well as the passcode.
  - **Required for everyone on the hosted platform** (`TP_MFA=required`, set by `pnpm ship` on CORE1). On the Mac it is each person's choice (My account → 2-step sign-in).
  - **Setting up:** a QR code (drawn by the platform; no outside library), the key as text, and a link that opens the app on a phone. The first code proves it. Ten recovery codes are shown once; each works once.
  - **Signing in:** the passcode starts it and the code finishes it. Until then nothing opens: no API call, no tool, no live connection.
  - **Asked again** at the next page load after 12 hours, or after the market opens (09:30 New York, weekdays), so each trading day starts with a fresh code. Only a page load asks, the community's or a tool's (the gateway sends a tool's page by the code and back). The screens' own requests, orders included, are never stopped for it.
  - **Kept safe:** a code is refused if used twice. Five wrong codes wait a minute. The secret is in the credential store (`mfa.<member id>`, SSM on AWS), never in the community's state; recovery codes are kept only as hashes.
  - **Lost phone:** use a recovery code. The owner can reset a member's 2-step (they set it up again at their next sign-in). The owner's own reset code (`pnpm core1 community reset`) also clears the owner's. A member's new-passcode link leaves their 2-step in place, so a link alone cannot take an account.
- **Admin (the owner's page).**
  - **Members:** 2-step on or off and recovery codes left, sign-ins, last seen. New passcode (link), reset 2-step, sign out everywhere, paper or live, remove.
  - **Everyone's sign-ins:** who, when, last seen, last code, waiting for a code; end any one.
  - **Their services and data sharing**, and **the coach per person** (both moved here from Family).
  - **The site's certificate:** issuer, expiry, days left, asked of WEB1's nginx by name.
  - **Audit:** what you and the members changed, from the community's and the gateway's own logs. That covers joins and removals, invitations, passcodes, 2-step, sign-ins ended, coach keys, Alpaca accounts, sharing, paper/live, services, support visits. Keys and passcodes are never in them.
- **Paper or live, per person** (`PUT /c/cells/<id>/policy`): the order engine already refuses live accounts unless allowed. Live keys are not taken yet (paper first).
- **Family** is now invitations and who is in; managing people moved to Admin.

### How to see it

- `pnpm test`:
  - `mfa`: RFC 6238 vectors; the QR code read back by OpenCV where installed; market opens (EST, EDT, weekends); setup, a code used once, a sign-in waiting for its code, recovery codes once, Admin's members, sign-ins and reset; the audit trail; required for everyone; the refresh after the time is up, with requests going on meanwhile.
  - `aws`: through the proxy, a tool's page goes by the code when the time is up, an API call does not, and after the code it opens straight away.

## [0.22.5] — 2026-12-28 — Keys read from SSM are kept 5 minutes

### Changed

- **The `aws` credential store keeps what it read for 5 minutes**, not 5 seconds. Each read decrypts every key under the path with KMS, which charges per request beyond its free tier, and each read also costs a child process. At 5 seconds an active day ran to millions of decrypts a month (an estimated $10); at 5 minutes it stays well inside the free tier and leaves CPU for the platform.
  - **A name not found is asked for again** (at most every 30 seconds), so a key added anywhere (a service's own token, the gateway, `pnpm secrets`) counts at once.
  - **A replaced or removed key** reaches other services within 5 minutes.
  - **A person adding or removing a paper key** restarts their services when they run, so it counts at once (before, only a change of their market-data key did).
- **`pnpm core1 restart`:** restarts the platform's services on CORE1, for a key replaced with `pnpm secrets`.

### How to see it

- `pnpm test` → `aws`: a changed key is the kept one until the time is up; a new key shows at once; misses are asked again at most every 30 seconds.

## [0.22.4] — 2026-12-28 — CORE1 on and off from the Mac; the everyday commands in one place

### Added

- **`pnpm core1 status | start | stop`:** CORE1 on or off now (it also runs 06:00–18:00 ET by itself). Stopping pushes the day's data to S3 first.
- **`pnpm ship` after 18:00 ET** says it turned CORE1 on, and how to turn it off.
- **`infra/aws/README.md` → Everyday commands:** on, off, ship, logs, passcodes, keys, Terraform's outputs, a shell, and nginx on WEB1. The main README points there.

## [0.22.3] — 2026-12-28 — Tutor keeps up on a slower computer

### Fixed

- **Tutor fell behind the replay on a slower computer.** At 5× a busy day sends hundreds of trades and quotes a second, and the screen redrew for each one. The redraws queued up, so Pause, the clock and the candles lagged behind the replay. The master's log showed each Pause arriving and taking effect at once; the screen was still drawing what came before.
  - **Drawing:** the screen now draws at most once a frame. Every trade still counts for the candles, the footprint and the tick rule; only the drawing is coalesced. Finished candles and the replay's state go out at once.
  - **Pause and Play** change the screen at once. Status sent before a Pause, still on its way, does not undo it.

## [0.22.2] — 2026-12-28 — Tutor's Pause says why; CORE1's logs from the Mac

### Fixed

- **Tutor's Pause failed silently** (as Trader v01's did). It now shows why, like Play: for example, when the person's services restarted and the replay is gone, it says to press Load again.

### Added

- **`replay_control` in the master's log:** each Play, Pause and speed change, with the replay's state at that moment.
- **`pnpm core1 logs [name] [service] [lines]`:** the last lines of the services' logs on CORE1, yours and each person's, by name (for example `pnpm core1 logs JC-TestMac-1 master 80`). Through SSM; nothing is opened.

## [0.22.1] — 2026-12-28 — The coach's key, per person; SIP or IEX, per person

### Added

- **The coach's key, per person.** Whose key answers someone, in order:
  1. **Their own key:** added by themselves in My account, or given to them by the owner.
  2. **The owner's key:** if the owner lets them use it.
  3. **Otherwise none**, and the coach says how to get one.

  **Family → The coach, per person:** for each person and provider (Anthropic, OpenAI), the owner can:
  - let them use the owner's key;
  - give them a key, and take it back;
  - see whether they added their own. A person's own key is theirs; the owner cannot remove it.

  How keys are kept:
  - Keys go in only over https or on the platform's Mac.
  - Each is stored under the person's name (`ai.<provider>-<member id>`) and never shown again, only its last four characters.
  - A removed member's keys go with them.
  - The owner's key no longer answers members automatically: the owner chooses, per person.
- **Market data, per person** (My account → Market data):
  - **SIP when my plan has it:** with the automatic fall back to IEX when the key's plan has no SIP, and a check every 30 minutes.
  - **IEX always:** for a free Alpaca plan.

  The page shows what is in use now and why. Earlier days stay SIP for everyone, since Alpaca's free plan has them. A fixed `TP_DATA_FEED` still wins.

### How to see it

- `pnpm test`:
  - `coach`: the owner's key only when allowed; her own key first; the owner cannot remove it; a key the owner gives and takes back; no key, no answer.
  - `market`: choosing IEX (not a fall back, kept in market.json), then SIP again.

## [0.22.0] — 2026-12-28 — My account: your own paper accounts, passcode, devices

### Added

- **My account** (it was Settings) for everyone. **Your Alpaca paper accounts** is a list, as many as you have:
  - **Adding:** name it, paste the key and secret. The key is checked once against Alpaca's paper API, so a live key is refused (paper first).
  - **Storage:** the key goes into your own space (SSM on AWS, the Keychain on the Mac), which the gateway can write and never read. The list keeps only the name, the key's last four characters and the account's last four digits.
  - **Removing:** one account at a time.
  - **Live Trader** lists each account as its own profile (`paper`, `paper-2`, …).
  - **Market data:** a member's comes through their first account (or the owner's share); the owner's market-data key is never touched.
- **The owner's paper accounts on the page too, over https** (the hosted platform). Over plain http the page says to use https or `pnpm secrets` on the Mac. The accounts set up on the Mac show in the list as "set up on the Mac".
- **Passcode:** change it, knowing the current one (five wrong tries lock it for a minute). Your other devices are signed out; this one stays.
- **Devices:** where you are signed in, and "sign out the other devices".

### How to see it

- `pnpm test`:
  - `gateway`: a second account, named; the data key stays on the first; the same key twice is refused; no secret in the list; the order engine accepts `paper-2`; removing one.
  - `aws`: the owner adds an account over https, not in clear; it lands in the owner's own store; the owner's data key is untouched.
  - `community`: sessions without tokens; a wrong current passcode is refused; a new one ends the other sign-ins; the old one stops working; signing out the others.

## [0.21.1] — 2026-12-28 — Practice on the hosted platform; a new passcode for a member

### Added

- **Tutor on AWS.** Replay and the simulator account run in PROD where `TP_PRACTICE=1`: on the hosted platform, which runs as PROD alone. `pnpm ship` sets it on CORE1. Your Mac's PROD, where live trading happens, keeps practice off. While a replay plays, the Trader screen refuses entries, as in DEV.
- **New passcode for a member.** Family → Members → New passcode gives a one-time link, valid for a day. They choose a new passcode; their name stays, and their other sign-ins end. The owner's own reset stays `pnpm core1 community reset --mode prod --print`.
- **One public address** (`TP_PUBLIC_URL`, set by `pnpm ship`). Invitations and reset links use `https://trader.coindrivendev.com`, not home Wi-Fi addresses. The Family page then says "from anywhere" and leaves out the Wi-Fi help.

### How to see it

- `pnpm test` → `community`: the reset link (owner only, once, name kept, other sign-ins ended, no new member); `replay`: practice in PROD only with `TP_PRACTICE=1`; `lan-addresses`: the public address.

## [0.21.0] — 2026-12-28 — The platform on AWS: trader.coindrivendev.com (ADR-0028)

### Added

- **`infra/aws/`: Terraform for the first AWS deployment, at the least cost.**
  - **CORE1**: t4g.small (one variable to resize), private subnet, no public address. It runs 06:00–18:00 ET every day (EventBridge Scheduler). While it is off, nginx shows "the platform is asleep".
  - **Outbound through WEB1** (no NAT Gateway), and S3 through a free VPC endpoint.
  - **CORE1's subnet**: WEB1's subnet fills the VPC's whole `192.168.0.0/16`, so Terraform adds a second block to the VPC (`100.64.40.0/24` for prod, `100.64.41.0/24` for dev; free). WEB1's forwarding is a small systemd unit that leaves its own rules and ufw alone.
  - **Data**: S3 is the lasting copy, with 14 days of versions. It is pulled at boot, pushed every 15 minutes and at shutdown; the instance's own 20 GB disk is the working copy.
  - **Keys**: SSM SecureStrings with AWS's own key, free. Only CORE1's role can read them.
  - **Deploys**: a GitHub OIDC role for PROD, so no AWS keys are stored in GitHub. The state is in S3 with S3's own locking.
  - **Also**: CORE1's first-boot script and systemd units, the nginx file for WEB1 (as a Terraform output), WEB1's forwarding script, and a step-by-step README.
- **The `aws` credential store** (`TP_SECRET_STORE=aws`): each item a SecureString under `/trader-platform/<mode>/…`, member cells under `…/u/<id>`. It uses AWS Signature v4 in plain Node (no AWS SDK), with credentials from the environment, your AWS profile, or the instance role (IMDSv2). Values go only through stdin and stdout, never on a command line.
- **`pnpm ship [--env prod]`**: puts the committed code on CORE1 (S3, then SSM Run Command; it starts CORE1 if it is asleep). CORE1 installs it, checks it answers, and goes back to the previous release if it does not. CORE1's own scripts (`update.sh`, `data.sh`) come with each release.
- **`.github/workflows/ship-prod.yml`**: on merge to `main`, typecheck and tests, then ship.
- **The gateway behind nginx** (`TP_GATEWAY_PROXY_FROM`): only the named proxy's `X-Forwarded-Proto` and `X-Real-IP` are believed. Session cookies are then Secure, and the visitor's real address goes to the community. Nothing else may reach the gateway.
- **AI keys over https**: the owner can add the coach's keys from any device over https (the gateway says so; a browser cannot), not only on the Mac. On AWS there is no "this Mac".
- `TP_NO_WATCH=1`: DEV without file watching, for a server.
- **Tutor in PROD**: on AWS the platform runs as PROD only; the tutor uses the simulator account, so its tile is on there too.
- **`pnpm core1 <command>`**: runs one of the platform's commands on CORE1 through SSM (for example `pnpm core1 community reset --mode prod --print`).

### How to see it

- `infra/aws/README.md`, steps 1–8.
- `pnpm test` → `aws`: the store against a stand-in for SSM that checks every request's signature, with a member's cell kept on its own path and paging past 10; the gateway behind a proxy: Secure cookies over https, the real address passed on, a browser's own claim of https ignored.

### Not yet

- 2-step codes, My account and Admin (ADR-0028 §4, §5). Until then, keep WEB1's port 443 limited to your own network.

## [0.20.4] — 2026-12-26 — News for the coach; Intra ticks removed

### Added

- **Market news for the coach** (Settings → *Market news and events*; off until each person turns it on). When they ask, their own browser fetches the headlines from **their own cell** (Alpaca News, Benzinga; through their own key or your shared data) for the symbol and day they are practising, from that day's start to **where their clock stands** (the whole session once it is revealed to them; nothing while a secret competition hides its day; nothing for a made-up day), and sends them with the question. The coach is told it is what was being reported then, never a prediction. In the Tutor, the window is the replayed symbol up to the replay's time.
- `GET /v1/market/news?symbol&start&end` on each master: headlines in that window, never one after its end, whatever Alpaca returns. Shared data passes news too.

### Removed

- **The Tutor's Intra ticks** (owner, 2026-12-26: "Remove it"): the setting and its ledger column. The replay plays the recorded trades and quotes themselves; nothing is modelled inside a bar. Recorded in apps/tutor/REVIEW.md.

### Fixed

- The Tutor's Coach tab asked the Tutor page for its screen only on 127.0.0.1; behind the gateway (any address, https) it now asks the page of its own address.

### How to see it

- Settings → turn on *Market news and events*; in a recorded-day session, ask the coach "anything in the news?".
- `pnpm test` → `gateway (0.20.2)` (headlines through the owner's data, none past the end), `coach` (news only when allowed).

## [0.20.3] — 2026-12-26 — Practice from your own days; the coach writes as it thinks; trendstat for the coach

### Added

- **Practice from your own data** (ADR-0027 §3c). Practice → Recorded day → **+ From my own data**: a family member picks a day and a window from their own store (what their Tutor fetched or their Live Trader recorded), sees its candles, and adds it. Their own cell computes the steps; their own browser brings them to the community, which checks them (shape, order, size, real prices only) and keeps them once, labelled "…· Sarah's data". Everyone can play it. Members can remove the days they added; the owner, any day.
- **The coach's answer appears as it is written**, to the asker's own screens only, in the community, beside a session and in the Tutor's Coach tab. The finished answer replaces it.
- **trendstat's findings for the coach**: with *trendstat's findings* on in Settings (it is by default), the coach reads the platform's statistics research (FINDINGS and CLAIMS, as written), including what held up and what did not, and never turns it into a call or a prediction.

### How to see it

- On a member's device: Practice → Recorded day → **+ From my own data**.
- Ask the coach anything: the answer builds up word by word.
- `pnpm test` → `practice from a member's own data`, `coach` (the answer as it is written reaches only the asker; the findings go along unless switched off).

## [0.20.2] — 2026-12-26 — Market data for family members: your shared data, or their own key

### Fixed

- **"no market-data key: pnpm secrets import" in a family member's Tutor.** A member's cell had no market data unless they had their own key, and the message told them to run a terminal command. Members now see what they can do: add their own Alpaca key in Settings, or ask you to share your data.

### Added

- **Share your market data, per person** (Family → Everyone's own services → *Share my market data*; ADR-0027 §3a).
  - Their Tutor, charts, tradeStat and Live Trader's live prices then come through **your** subscription, in SIP. **Your key never leaves your services**: their master uses your master as its data provider, in Alpaca's own format, with a share token of their own (only its hash is kept on your side).
  - Live prices: Alpaca allows one stream per key, so your one stream also carries the symbols they watch. Those symbols are handed to them and are **not** recorded in your store or shown on your screens.
  - *Stop sharing data* ends it at once: your master refuses their token, and their streams close within seconds.
  - Which data a member gets: their own key if its plan has SIP; otherwise yours, if you share; otherwise their own IEX. Family shows each person's source; their Settings and Tools say it too.
  - Alpaca sells your plan to you as an individual; sharing it may not be covered by your terms. It is off until you turn it on, per person, and every request through it is logged.
- **Earlier days are SIP for everyone.** Alpaca refuses a plan without SIP only the last 15 minutes, so the Tutor fetches a past day in full SIP, and a past day's chart bars are SIP, whatever the live feed is.

### How to see it

- Family → a member → **Share my market data**; on their device, the Tutor loads a day it does not have (fetched through your key into **their** store).
- `pnpm test` → `gateway (0.20.2)`: no data and no share: a message with no terminal commands; shared: bars, a history fill and a live trade reach her cell through the owner's master, the owner's key is never in her cell, her symbols are not on the owner's watch list; stopped: refused.

## [0.20.1] — 2026-12-26 — Encrypted on the home network (TLS)

### Added

- **TLS on the gateway, on the same address and port.** A TLS handshake gets https; a plain request gets only a page that sets the device up once, then moves to https by itself, keeping the path (an invitation link keeps its code). Changes sent in clear are redirected, never passed on.
- **The home certificate authority.** Made once per instance (ECDSA P-256, Node's own crypto); its key stays in the OS credential store (`tls.ca`). It is **name-constrained**: it can vouch only for `.local` names, `localhost` and private addresses (10/8, 172.16/12, 192.168/16, 127/8), so a device that trusts it trusts nothing on the internet because of it.
- **The gateway's certificate** names the Mac's Bonjour name (`<name>.local`), `localhost`, 127.0.0.1 and the Mac's home addresses; valid 397 days. It is made again by itself, without a restart, when the router gives the Mac a new address or when it nears its end.
- **The setup page**, per device (iPhone and iPad, Android, Mac, Windows): Download the home certificate, the steps to trust it, its fingerprint to compare, and "Continue securely". It checks every 2 seconds and moves on as soon as the device trusts the platform.
- **Session cookies are Secure** over TLS: a passcode or a session never crosses the Wi-Fi in clear again.
- `pnpm tls` (the CA's fingerprint, the gateway's names and expiry), `pnpm tls trust` (this Mac, once; asks for your password), `pnpm tls export` (the CA certificate to a file, to AirDrop).
- A domain of your own: `TP_TLS_CERT` and `TP_TLS_KEY` (files) make the gateway use that certificate from a public CA instead; then no device installs anything.

### Changed

- TLS is on by default in DEV and PROD (`TP_GATEWAY_TLS=off` turns it off; TEST: off unless `=on`). Invitation links stay `http://…`, which lands on the setup page.
- The address helpers (the Mac's Bonjour name, its home addresses) moved to `@tp/instance`, shared by the gateway and the community.

### How to see it

- On this Mac: `pnpm tls trust` once, then `pnpm dev`: the community opens on `https://`.
- On a family device: open the usual address. The setup page shows the steps for that device; after them it moves to `https://` by itself, and stays there.
- `pnpm test` → `gateway TLS`: plain HTTP gets only the setup page and the CA; a change in clear is redirected; a device without the CA does not trust the gateway; with it, the community answers over https and the session cookie is Secure. The CA's name constraints were also checked with OpenSSL: a certificate for an internet name or address signed by it fails.

## [0.20.0] — 2026-12-26 — Every family member their own tools (ADR-0027)

### Added

- **A cell per person.** Each family member gets their own master, order engine and stats service: their own folders (`…/dev/users/<id>`), their own keychain namespace (`trader-platform.dev.u.<id>`), their own data (`~/trader-platform-data/users/<id>`: store, record, stats), on ports the system picks. Nothing inside the services changed; a cell is an instance with a user in its address (`TP_USER`). Health and logs name the user.
- **The gateway: the one way in over Wi-Fi.** A new service on the address the family already uses (DEV 47545, PROD 47445).
  - It asks the community who a session belongs to and sends that person to their own cell only. The cell comes from the session, never from the request.
  - It puts the cell's token on each request and drops whatever the browser sent. Browsers never hold a service token. Changes and streams need a page of this same address.
  - A member's cell starts the first time they open a tool ("Starting your own services…", a few seconds) and stops after 30 minutes unused (`TP_CELL_IDLE_MIN`). Members' cells stop with the platform.
  - The community moved behind it, to loopback (DEV 47546). Sign-ins, invitations and links keep working; nobody signs up again.
- **Tools for everyone.** Live Trader, Tutor, tradeStat, trendstat studies and the desk, in the menu and on Home for every member, each on their own cell. The pages run behind the gateway with no token (`pnpm trader`, `pnpm desk` and the others still work on the Mac). The Tutor's Coach tab finds the community on the same address.
- **Your Alpaca account** (Settings), for members: paste your own paper key on your own device. Alpaca's paper API checks it, so a live key is refused ("paper first"). It is stored in your own cell, where the gateway can write it but never read it back, as `broker.paper` (trading) and `data.alpaca` (your market data). Your services restart with it. Remove takes it out.
- **Paper first, twice.** Each member's cell has `config/policy.json` `{ "live": false }`, and the order engine refuses a live account while it is false, in every mode. The owner's own instance keeps today's rules.
- **Family → Everyone's own services** (owner): each person's cell, running or stopped, key stored or not, paper or live; Restart, Stop, and **Help (open their tools)**.
- **Support view** (owner): the member's tools, with a banner on every page. Looking only; **Allow changes…** asks you to confirm and opens changes for 5 minutes. Every visit and change is recorded in the member's cell, and the member sees them under Settings.
- `pnpm user`: each person's cell, running or not, and its folder.

### Changed

- The community's listener is on loopback; the gateway fronts it. Invitation links and `pnpm dev`'s printout use the gateway's port. The coach's "add AI keys only on this Mac" rule uses the device's real address, which the gateway passes on.
- `pnpm dev` and `pnpm start` also run the gateway, and open the community through it.

### How to see it

- `pnpm dev`, then on a family member's device sign in and open **Tools → Live Trader**: "Starting your own services…", then their own Live Trader (the simulator account until they add a key). Settings → **Your Alpaca account** takes their paper key.
- On your Mac: Family → **Everyone's own services**; **Help** opens their tools with the support banner. `pnpm user` lists the cells.
- `pnpm test` → `gateway`: each person reaches only their own cell; another cell's token in a request changes nothing; changes and streams need this address; a live key is refused, a paper key lands in the member's cell only and never comes back; support is looking only until confirmed, and the member sees every step; the owner stops a cell.

### Not yet (ADR-0027)

- The market-data order of §3a (SIP history for everyone, your SIP relayed to the people you allow) and practice from a member's own days (§3c) come next; members use their own key's feed (IEX on Alpaca's free plan) for now.
- Live trading for a member needs TLS on the gateway, your switch, and PROD.

## [0.19.5] — 2026-12-26 — Invitation links by the Mac's name

### Fixed

- **Links died when the router gave the Mac a new number** (192.168.1.245 became 192.168.1.253 while the community ran). Links now lead with the Mac's Bonjour name, `http://<Local hostname>.local:47545` (System Settings → General → Sharing → Local hostname), which stays the same. The number comes second, for devices that do not find `.local` names (some Android and Windows ones); it is read fresh each time it is shown.
- 0.19.4 built the name from the computer name, which on this Mac has a router suffix, so no name link was made; it now comes from `scutil --get LocalHostName`.

### Also needed on the Mac (not code)

- The Mac's firewall must let `node` accept incoming connections, or other devices are refused even though the Mac reaches itself.
- Chrome on a Mac asks for Local Network access; after allowing it, quit Chrome (⌘Q) and reopen.

## [0.19.4] — 2026-12-26 — Invitation links that reach the family's devices

### Fixed

- **"The link cannot be reached."** Invitation links were made from every network address the Mac has, in no order. A Mac also has addresses no phone can reach: the bridge a virtual machine makes (192.168.64.1 for the Claude app's workspace, Docker, UTM), VPN tunnels, AirDrop's and self-assigned 169.254 ones. The first link could be one of those.
  - Those are now left out. The Wi-Fi or Ethernet address on a home range comes first, then the Mac's Bonjour name (`name.local`), which iPhones, iPads and Macs find without the number.
  - `TP_COMMUNITY_ADDRESS` puts an address of your choice first.
- **Pending invitations keep their link**: *Copy link* beside each one in *Waiting to be used*.
- **Family → "The link does not open on their device?"**: same Wi-Fi (not a guest network), the Mac's firewall (allow `node`), the other addresses, the Mac awake.

### How to see it

- Family → Create invitation: the first link is the Wi-Fi address. `pnpm dev` prints the same list.
- `pnpm test` → `family addresses`.

## [0.19.3] — 2026-12-26 — The coach without limits of its own; Settings in the menu

### Changed

- **No limits of the platform's own on the coach.** This is proving the design, not a public service.
  - Answer length: the model's own maximum. The coach asks Claude for 128,000 tokens; if a model takes fewer, the API names its maximum, and the coach asks again with exactly that and remembers it for that model.
  - Thinking: the model's own default effort. The owner may choose low, medium, high, extra high or max in Settings (OpenAI reasoning models get the nearest level).
  - The whole conversation and the person's whole practice record go with each question; no cap on question or screen length; no questions-per-hour cap; the coach's list shows every session.
  - Claude's answers are streamed from Anthropic, as it advises for long answers, and may take up to 15 minutes.
- **Settings is in the left menu** for everyone. The owner can also open the AI set-up from the coach itself: the ⚙ line under its title (provider · model · effort) opens it in place, in the community, beside a session and in the Tutor's Coach tab; *Add a key and choose the AI* when it is not ready. There: **Remove** deletes a key, **Save key** adds or replaces one, the provider and model selectors and **Use this** switch models.

### How to see it

- Left menu → *Settings* → *The coach's AI (owner)*. Or in any coach, click the ⚙ line under its title.
- `pnpm test` → `coach`: the first request asks for 128,000 tokens and is streamed; a model whose maximum is 64,000 is asked again with 64,000; the effort is sent only when the owner chose one; the whole conversation is sent.

## [0.19.2] — 2026-12-26 — Fix: the coach's empty answers from Claude

### Fixed

- **"The AI provider sent an empty answer."** Claude 5.x models (Sonnet 5.5 and the others) think before they answer by default, and that thinking counts toward the answer's length limit. The coach allowed only 1,500 tokens, so Claude could use them all on thinking and send no text.
  - The coach now allows 16,000 tokens and asks for medium effort, which suits a conversation. A model that does not take the effort setting is asked again without it.
- If Claude still sends no text, the coach says why in plain words: it ran out of room while thinking, it declined, or how it stopped. Each reply's stop reason and token use are logged, never its content.

## [0.19.1] — 2026-12-26 — The coach beside the session; keys and models in Settings

### Changed

- **The coach opens beside the session, not on another page.**
  - A session has a *💬 Coach* button, and *Ask the coach about it* opens the same panel. It holds that session's conversation, at the side of the screen (full screen on a phone), and the session stays in view and usable.
  - Talk while you play. The coach sees your trades and the candles up to where your clock stands, nothing beyond. While you play, the suggested questions change: "How am I doing so far?", "What do you see on my chart right now?"…

### Added

- **Settings → The coach's AI** (owner):
  - **Model** is a list that matches the provider. It shows Anthropic's own models (read with your key; Claude Sonnet 5.5, Opus 5.5, Haiku 5.5 and Fable 5.2 until then), OpenAI's chat models, or the models installed in your Ollama.
  - **Add the key right there**: paste it, *Save key*, and it is checked against the provider at once, with *Remove* to delete it. It goes straight into the Mac's credential store and is never shown or sent back.
  - Keys can only be added from the platform's own Mac, so a key never crosses the Wi-Fi. On another device the page says so.

## [0.19.0] — 2026-12-26 — The coach: a chat about every session, in the community and in the Tutor

### Added

- **Coach** (community, ADR-0026, `comp.coach`): a real chat.
  - On the left are your conversations: one for each practice session you took part in, current or past, plus general questions (*+ New question*). On the right is the conversation, with the box to write in always in view. Enter sends and Shift+Enter adds a line.
  - Suggested first questions help you start ("How did I do in this session?", "Did I wait long enough after losses?"…).
  - Answers keep their paragraphs, bullet lists and bold text.
  - *Ask the coach about it* on a session opens that session's conversation. *Open the session* goes back to it.
- **What it reads**, following each person's switches in Settings:
  - your trades, fills and results;
  - the candles you have seen in that session, up to your clock and never past it (the whole day once you have finished);
  - your recent sessions;
  - once a day is revealed to you, the others' trades on it.
  - Conversations are private to each person.
- **It never gives buy or sell calls, never predicts prices, and gives no personal financial advice.** It coaches process: timing, rules, size and habits.
- **The Tutor's Coach tab**, right below *Ind* on the chart's left edge. It opens the community's coach inside the Tutor, in a *Tutor* conversation. When you send, it also sees what is on the Tutor's screen: the symbol, the day, the replay's time, your ledger and the candles up to the replay's time.
- **Connect it once**: `pnpm secrets set ai.anthropic` on the platform's Mac asks for your Anthropic API key, hidden. It is stored in the credential store and readable only by the community service.
  - Claude (`claude-sonnet-5-5`) is the default. As owner, you can choose OpenAI (`pnpm secrets set ai.openai`) or a local Ollama, and the model, in **Settings → The coach's AI**.
  - Problems are said in plain words: no key yet, a key not accepted, too many requests, Ollama not running. At most 30 questions an hour per person.

## [0.18.9] — 2026-12-26 — One way in: start-up opens the community signed in

### Changed

- **`pnpm dev` opens your browser once everything answers**, signed in, on the community. The first time, that is the page where you choose your owner name and passcode, with the setup code already filled in. The community's *Tools* open Live Trader, Tutor, tradeStat, trendstat studies and the desk without any "sign in once" page. This keeps working after a code change or a restart. `--no-open` (or `TP_NO_OPEN=1`) skips the browser.
- **`pnpm start`** does the same in PROD (all services, no watching). **`pnpm open`** opens the platform signed in any time. `pnpm community` and `pnpm desk` still work and go the same way.
- `pnpm dev` prints the home Wi-Fi link for your family. They sign in there with their name and passcode, and stay signed in for 30 days.
- Under the hood (ADR-0026): the master keeps only the hash of the browser's sign-in cookie, in its state. So the cookie survives restarts.
  - The master may now read the order engine's and the stats service's own tokens. These are read only and can never be changed, and broker keys are excluded. This lets it open the tools for that signed-in browser.
  - The community still holds no token.

## [0.18.8] — 2026-12-26 — Practice: clearer entries and exits, random days, use a past session again

### Changed

- **Entry and exit tags you can read.**
  - Larger, brighter markers sit beside the candle, not on it: a long's entries below and its exit above, a short's the other way round.
  - Labels say LONG, SHORT, ADD with the price, and OUT with the trade's dollars.
  - A small dot marks the exact price, and the dashed line from entry to exit is thicker.
  - Tags on the same candle are joined into one label so they never overlap.
  - The chart's text is a little larger and lighter.

### Added

- **Random day** (*Day → Random recorded*, owner). The platform picks a window from your stored days with real trading in it. Fix any of symbol, date and start (ET), or leave them on *Any*, and choose a length (15–120 min).
  - Examples: a random day at 09:30–10:30; a random time on Dec 9; a random day and time for RGTI.
  - The day stays secret from everyone, you included, until each person finishes.
  - Family members can pick at random among the days you have added.
- **Past sessions → Use again.** Sessions that have ended, or that you have finished, are listed with how their day was picked. *Use again* fills the form with their settings and the very same day (or the same random pick, to draw a new day the same way). Change anything, then start.

## [0.18.7] — 2026-12-25 — Practice: limits only when a session sets them

### Changed

- **No limit on trades or on entries per position**, unless whoever opens the session sets one. *Start a session* has two new choices: *Trades* (No limit, 3, 5, 10) and *Entries per position* (No limit, 1 for no adding, 3, 5). Both default to *No limit*.
- A session's limits show in the list, in its header and in its rules. With a trade limit set, the status line shows how many trades are left.

## [0.18.6] — 2026-12-25 — Practice: no limit on the number of trades

### Fixed

- **Long and Short no longer switch off after 5 trades.** There is no limit on the number of trades. The position line shows how many you have made so far. Adding to a position stays at up to 5 entries (5,000 shares).

## [0.18.5] — 2026-12-25 — The community as your hub: Tools; entry lines; share a session once

### Added

- **Tools in the community** (owner only, on the platform's Mac): a *Tools* menu and a *Your tools* row at the top of Home. They link to Live Trader, Tutor, tradeStat, trendstat studies and the desk, each opening in a new tab, signed in. Your family never sees them.
  - The community never holds a token. The links go to the master's new `/open` page, which signs your browser in with the master's own cookie.
  - `pnpm desk` (or `pnpm trader`, `pnpm tutor`, `pnpm stat`) signs the browser in once. After that the links work until the platform restarts. If a link says *Sign in once on this Mac*, run `pnpm desk`.
  - tradeStat now opens on the page a link asks for (trendstat studies open on *Studies*).
- **Entry lines** for your open position on the practice chart: a thin dotted line for each entry, and a solid line at the average entry labelled with side, size and open dollars.

### Changed

- **Share your session once**, not trade by trade. When you finish, *Share your session* takes your notes and posts one Feed post with every trade: side, size and entries, in and out with times and prices, result, dollars, and the rules. A line in #practice points to it. A session can be shared once.
- *Your trades so far* shows while you play, without buttons. Once you finish, the Compare table carries them.

## [0.18.4] — 2026-12-25 — Practice: entries and exits, and comparing everyone's trades

### Added

- **Entries and exits on the chart.** While you play, each entry shows as an arrow at its price: L for long, S for short, + for an add. Each exit shows as a circle marked "out". A dashed line joins each trade's first entry to its exit.
- **Compare**, once you have finished (or the session has ended):
  - The whole day is shown.
  - The chart carries everyone's entries and exits, each person in their own colour and labelled with their initials. You choose whose to show.
  - A table per person lists each trade: side, size (and how many entries), in and out with time and price, time held, result, dollars, and whether the rules were kept. Each person's score and totals sit above their table.
  - Before you finish, other people's entries and exits stay hidden, like their results.
- Every fill is now kept: entries, adds and exits, each with its moment and price. Trades from before this rev show their average entry and their exit.

## [0.18.3] — 2026-12-25 — Practice: 1,000 shares, add to a position, Live Trader's studies

### Changed

- **1,000 shares an entry.**
- **Add to a position.** Press *Long* again while long, or *Short* again while short, to add another 1,000 at the touch, up to 5 entries. The button says *Add long* or *Add short*. The position shows its shares, entries and average entry. *Flatten* closes it all. Going the other way still needs *Flatten* first.
- A trade runs from the first entry to flat. Its result counts per 1,000-share lot, so adding doubles both the gain and the loss. Results also show in dollars: on the position, the board, trade cards and posted results.

### Added

- **Studies on the practice chart**, with Live Trader's maths and colours, each switchable (remembered per device):
  - EMA 9 (yellow), EMA 20 (dashed light blue) and EMA 100 (dark red);
  - VWAP (session RTH, blue);
  - Bollinger Bands (16, 2σ, violet);
  - Dual Volume Lee–Ready (quote vs mid): buys up in green, sells down in red;
  - MACD (12, 26, 9 EMA): blue line, orange signal, four-colour histogram.
  - The candles use Live Trader's green and red.
- Recorded days carry buy and sell volume from Lee–Ready on the recorded trades and quotes. Days added before this rev are copied again from the store, with the same window, when the community starts.

## [0.18.2] — 2026-12-25 — Practice on your own time, at your own speed, on recorded days

### Changed

- **On your own time is now the default.** Start a session and each person plays it when they have time. Everyone sets their own speed (1×, 2×, 5×, 10×, 30×, 60×) and can pause, and can trade while paused. Your clock only moves forward. *End my run* stops early; anything open closes at the current quote. A session can stay open for 1, 3 or 7 days, or without limit.
- **Everyone at once** is still an option. Whoever opened the session (or the owner) starts and pauses it, and can now change the speed for everyone while it runs.
- **Results show once you finish.** Until then the board shows only who has started, who is playing and how far along, and who has finished, so nobody spoils the day.

### Added

- **Recorded days.** Under Practice, the owner uses *+ Add a recorded day*: pick a stored date, a symbol and a window in New York time (for example 09:30–10:30). A preview shows the whole day with the window in colour. The window is copied once into the community and then shows up in *Day* for everyone.
  - Prices are exactly as recorded. A moment with no trade has no price, and before the first quote there is nothing to trade at.
  - The community service reads the data folder read-only for this. Only the owner can browse it; it needs no keys and still never calls the master (ADR-0026).
- **Secret competitions.** A competition on a recorded day keeps the symbol and date hidden until each person finishes. This is on by default.
- Trades from a secret day can be shared once you have finished it.

### See it

`pnpm dev` and `pnpm community`. Under Practice, add a recorded day and start a competition on it. Play it at 30× on one device and at 5× on another, at different times.

## [0.18.1] — 2026-12-24 — Practice together: made-up days on one clock, the 15-minute rule, a live leaderboard

### Added

- **Practice** (ADR-0026, `comp.practice`): anyone signed in opens a session from the Practice page (practice or competition; 30, 60 or 120 minutes; 5×, 10× or 30×). Everyone gets a note in #practice and joins from their own device.
  - Each day is fabricated by the platform from a seed it keeps, labelled so on every screen; nobody can see ahead.
  - One clock for everyone. Whoever opened it (or the owner) starts, pauses and resumes it.
  - Three big buttons: **Long** (buy 100 at the ask), **Short** (sell 100 at the bid), **Flatten**. One position at a time, at most 5 trades; anything open at the end closes at the last quote.
  - **The 15-minute rule** after a losing trade: the screen asks you to wait, and "Trade anyway" is allowed but counted.
  - **Live leaderboard** with the published score: 60% result, 40% trades kept within the rules.
  - **Your trades** each have *Share in chat* and *Write it up* (a feed post with the trade card). Cards are built by the server from your own trade.
  - When it finishes: *Post my result*, *Ask the coach about it*, *Start another*.
  - A competition takes people only before it starts.
- Practice milestones now count (sessions finished, rules kept, positive sessions, competitions and so on), and the Start here step "Join a practice session" ticks itself.

### Fixed

- Trade cards in chat and the feed no longer stretch (a style name clashed with the menu's).
- Initials use two letters of a one-word name; the chat's room chips.

### See it

`pnpm dev` and `pnpm community`, then Practice → *Start and invite everyone*. Open it on a second device, join, and press *Start the clock*.

## [0.18.0] — 2026-12-24 — Community on your home Wi-Fi: family sign-in, Home with a next step, chat, feed, milestones

### Added

- **The community service** (ADR-0026): the fourth service, started by `pnpm dev`. Its loopback API works like the others; it is also the platform's only listener on your home network (DEV port 47545), serving the community app to signed-in members. It holds no trading or market-data keys and never reaches the order engine or the master.
- **`pnpm community`**: the first time, a setup code and the setup page where you choose your name and passcode as owner; after that it opens the community and prints the addresses your family uses on the Wi-Fi. `pnpm community invite <name>` creates an invitation; `pnpm community reset` sets a new owner passcode.
- **Family sign-in.** The owner invites each person (in the app under Family, or from the command line). They open the link on their own phone, tablet or laptop, pick a name and a passcode, and they are in. Invitations work once and expire in 7 days. Five wrong passcodes lock a name for a minute. The owner can remove a member.
- **Home with direction.** One "Your next step" card and the whole "Start here" path: invite your family (owner), say hello, pick a milestone, join a practice session, ask the coach, share a lesson. Every menu item says what it is for; on a phone the menu is a bottom bar.
- **Chat**: rooms (#family, #practice, #wins, #post-mortems) with live messages, unread counts and cheers. The message box always stays in view; Enter sends.
- **Feed**: posts with cheers and replies; the owner can remove any post.
- **Milestones with suggestions**: 12 suggestions in four groups (getting started, discipline, practice, together), "write your own" (pick what to count and how many), progress measured by the platform from what members actually do. Reaching one is told only to you; Share posts it to the feed and #wins.
- **Settings**: what the coach may read (your own record, what people shared, trendstat's findings, news), each a switch.
- Practice and Coach pages say what is coming: shared practice sessions (0.18.1) and the AI coach (0.18.2).

### Changed

- `ServiceName` adds `community`; credential scopes give it `token.community` and `ai.*` only; `SECRET_NAME` accepts `ai.<provider>`.
- The design canvas's prototype is superseded by these screens.

### See it

Run `pnpm install` once, for the new package. Then `pnpm dev` and `pnpm community`. Create an invitation under Family and open the link on another device on your Wi-Fi.

## [0.17.1] — 2026-12-23 — Proposed: hosted and dual deploy, Alpaca by OAuth, a store per user, the portal and the community

### Added

- **ADR-0025 (proposed):** the platform hosted on AWS by default, with an optional order engine on the user's own machine that dials out (no ports, keys stay home), and today's fully local mode for development. Alpaca connected by OAuth in Hosted mode, so the platform never holds users' keys. Each user has their own store, filled through their own Alpaca connection, and their own record. The portal sits at the top in every mode; the community (chat, shared trade cards, milestones and celebrations, moderation) runs hosted only. Practice competitions run on matched real days or on fabricated days nobody could practise.
- Planned elements: `app.portal`, `cap.hosted`, `cap.alpaca-oauth`, `comp.engine-link`, `svc.community`, `comp.competitions`; ROADMAP stage **H1** (placement for the owner).

## [0.17.0] — 2026-12-23 — tradeStat v0: the store, your trades on their candles, trendstat with a UI

### Added

- **tradeStat** (`pnpm stat`, ADR-0024): the platform's own screens at `/stat`, four pages.
  - **Data:** every stored feed, day and symbol from the new catalog: trades, quotes and bars, how many came from history, how much of the 09:30–16:00 session is held, gaps, first and last times, size, golden tapes. Click a row for the day's candles.
  - **Trades:** the record's closed trades by day, from every screen, with tiles (P/L, median click to fill, mean slippage, median hold, best and worst while held) and per trade: click to send, broker acknowledgement, click to fill, the quote at the click (recorded for live trades, replayed for practice trades), slippage against it and against the limit, hold time, P/L per lot and per share. Click a trade for its candles with the entry, the exit and the hold shaded. Orders that did not fill are listed too. Rewound practice trades are shown, marked, and not counted.
  - **Studies:** trendstat through the stats service. Choose the data (a golden tape, or every stored day of a feed) and build trendstat's bars from it; see a day as trendstat sees it: its EMA9/20/50, Bollinger bands and VWAP, with its walks and bounces shaded and listed; build, train and train the shuffled null, with the verdicts in trendstat's own words beside the synthetic proof; every trendstat module (49 runnable) with its description and options as a form; every run with its full output and the reports it wrote.
  - **Findings:** trendstat's documents (findings, claims, preregistration, review) and every report its runs wrote.
- **First study on RGTI**, on the frozen Dec 22 tape (`sip-2026-12-22-55fb3522a8cf`): trendstat finds 12 walks (3 up, 9 down) and 10 bounces in the 390 bars. One day: trendstat's own validate calls it "thin for the sample size you need", and walk-forward has no folds; the screens say so.
- **Store catalog** (`GET /v1/catalog`): built in and incremental, behind an interface DuckDB can take over (owner: "Built-in index now, DuckDB later").
- **Trade measures** (`GET /v1/stat/trades?day=`), **record days** (`GET /v1/stat/days`).
- **Stats service:** `GET /v1/stats/modules`, `/v1/stats/docs`, `/v1/stats/reports`, `/v1/stats/report?path=`, `/v1/stats/output?id=`; any run's `RESULT` line becomes its result, `qflow.train` runs carry their verdict, every run lists its reports (failed runs too); `tpstats.marks` runs as a study.
- **Practice fills carry the replay's clock** in the record (`sessionTime`), so a practice trade is placed on the replayed day's candles.

### Changed

- Contracts 0.12.0: `RecordApp` adds `trader`; `Screen`; `StatsJob.reports`; a study module may be `tpstats.marks`.
- The ROADMAP's stage column: R0 done, R1 under way with its revs.

### See it

`pnpm stat` (with `pnpm dev` running). Studies → Build trendstat bars on the Dec 22 golden tape → Run under "A day as trendstat sees it".

## [0.16.7] — 2026-12-23 — Tutor: Select Bar rewinds the practice account; record lines name their screen

### Added

- **Select Bar and Reset rewind the practice account** (owner: "select bar is important"). Going back to a bar undoes every practice trade made after it since the Load: the ledger, the positions and the cash are as they were at that bar, and orders still working are canceled. The record keeps every line (it is permanent) and adds a `rewound to …` note naming the undone orders, so studies can leave them out. Clear forgets the rewind points, so a rewind never brings cleared trades back. New: `POST /v1/lots/rewind` on the order engine (simulator account only).
- **Each record line names its screen:** `desk`, `trader` (Live Trader) or `tutor`. The screens send an `x-tp-screen` header; each order keeps its screen, so its fills, lots and pairs are labelled the same even when they arrive later. Anything without the header is `desk`.

### Changed

- **Tutor:** Fill delay removed; Exit $ / Arm exit and Stop loss / Take profit hidden (shelved, as for Live Trader); the DV (Lee–Ready DualVol) row is gone from session assist. Decisions in `apps/tutor/REVIEW.md` and `apps/trader/REVIEW.md`.

### See it

`pnpm tutor`, Load a day, Play, trade, then Select Bar on a bar before the trade: the row disappears and the notice says how many trades were undone. `GET /v1/record?day=<today>&app=tutor` lists the tutor's lines.

## [0.16.6] — 2026-12-23 — Tutor: indicators right, ΔVol, recording switch, Clear

### Fixes

- **EMA9 (yellow), EMA20 (dashed light blue), EMA50, BB20 and MACD now follow their own lengths.** When a minute finished, the platform sent the finished candle and the next minute's first tick at the same instant; the tutor's screen kept only the second, so its indicators never committed a finished bar and every EMA restarted from the price (a day with pre-market bars hid it). The next minute's ticks now wait a moment.
- **Buy Vol, Sell Vol and Δ Vol panes draw:** each candle carries its tick-rule buy/sell split from the replayed trades (as tradeTutor did); bars revealed by Select Bar or Reveal All get theirs from the master.
- **Warm-up:** a day with no pre-market bars (a day fetched from history, or recorded from a late start) gets its 04:00–09:30 ET 1-minute bars from history at Load, stored for good, so the indicators start warmed up. tradeTutor's indicator code also no longer restarts when there is no warm-up at all.

### Delivers

- **Recording switch** in the tutor's ledger bar (owner: "i dont always want to record my experimentations"): "● Recording" / "○ Not recording". Off, the simulator account's orders and fills do not reach the platform's record; the switch itself is recorded. It is kept across restarts. Broker accounts are always recorded.
- **Clear ledger works** (asks first): it clears the simulator account's closed trades; open positions stay, and so does anything already recorded. Broker accounts' ledgers cannot be cleared.
- Order engine: `GET/POST /v1/record-mode`, `POST /v1/lots/clear` (simulator account only). History fills take `warmup` (the pre-market bars).

## [0.16.5] — 2026-12-23 — Live Trader's Export Fills: this account only

### Fixes

- Live Trader's **Export Fills** read every account's executions in today's record, so practice fills on the simulator account (and the other paper account's) could appear in it. It now reads only the account the screen is trading.

## [0.16.4] — 2026-12-23 — Tutor: fetch and load a day that is not stored

### Delivers

- **Load on a day the store does not hold opens a popup** (owner: "the user needs a popup giving a choice to fetch and load"): it says the day is not recorded, lists the days that are, and offers **Fetch and load** or **Cancel**. Fetch and load asks Alpaca's history for the symbol's trades, quotes and 1-minute bars of the regular session (09:30–16:00 ET) on the master's feed, shows progress, stores the day permanently in the data folder as a history fill (the same files `pnpm tapes fill` writes, so it is never fetched again and every reader uses it), then loads it. A weekend or holiday, a missing market-data key, or a failed fetch is said plainly in the popup.
- A fetched day has no pre-market bars, so its indicators start unseeded at the open (apps/tutor/REVIEW.md item 13).

## [0.16.3] — 2026-12-23 — Tutor: Load says which days can be loaded

### Delivers

- **Tutor Load on a day with no recording** now says so and lists the recorded days for the symbol, newest first, with their feed (for example "Recorded days for RGTI: 2026-12-22 (SIP), 2026-12-21 (IEX), 2026-08-11 (SIP), …"). It used to show only "Load failed".
- `pnpm tapes freeze` on today's date names the flag that allows it (`--allow-today`).

## [0.16.2] — 2026-12-22 — Live Trader refuses entries while a session replays

### Delivers

- **Safety:** while the master replays a recorded day (the tutor's Load, or the desk), its market channel carries the replay, so Live Trader's prices are the replay's. Live Trader now refuses Long and Short then, with a notice saying why; nothing is sent. Sell, Cover and Flatten stay available (they close real positions at market). Stop the replay to trade.

## [0.16.1] — 2026-12-22 — Tutor: tradeTutor's screens on the replay and the simulator

### Delivers

- **`pnpm tutor`** (DEV) opens **Tutor <version>**: tradeTutor v01's own screens, copied unchanged from `~/Downloads/CURSOR-2026-B/tradeTutor-v01` (53d3fca) into `apps/tutor` with `@tt/shared` and `@tt/csip` (every file's SHA-256 in `apps/tutor/SOURCE.json`), served by the master at `/tutor`. The original is only read.
- **Rewired, no Electron:** Load starts the master's replay of the recorded day, paused at 09:30 ET, and seeds the indicators with the day's bars; Play, Pause and Speed (1×, 2×, 5×, 10×, 30×) drive the replay; Reset, Select Bar and Reveal All start it again, paused, at the chosen bar. Candles form from the replayed trades; quotes are the recorded NBBO.
- **Orders on the simulator account:** FIRE Long / Short send a limit at the replayed touch at the click (the ask, the bid) to the order engine's `sim` account, which fills against the replay (0.16.0); Flatten closes the symbol at market; the order panel shows submitted, filled, canceled. The ledger is the sim account's lots and pairs, with the session time of each fill; row tags (urgency, against, lockout) are written to the platform's record.
- **Not honoured yet** (listed in `apps/tutor/REVIEW.md`, to be decided one at a time): intra ticks, fill delay, Tol, stop loss / take profit, Arm exit, Clear ledger, Lee–Ready DualVol and footprint panes.
- Master: `GET /v1/replay/bars` (a recorded day's 1-minute bars, or bars built from its recorded trades), `paused` on `POST /v1/replay/start`, and `/favicon.ico` (no more 404 in the browser console).

### Observe it

- `pnpm tutor`: choose a recorded day, Load, Play at 30×, FIRE Long, Flatten; the ledger shows the closed pair.

## [0.16.0] — 2026-12-22 — The simulator: fills against the replay

### Delivers

- **The tutor's simulator (R1):** a stand-in broker in the master that fills orders against the session being replayed, on the replay's clock at 1×, 2×, 5×, 10×, 30× (ADR-0023). It speaks Alpaca's API to the order engine, so practice goes through the same order engine, rules, risk gate, lots, P/L, reconcile and record as live trading.
- **Built-in `sim` account** in DEV and TEST (never PROD), after your accounts; requests name it with `?profile=sim`. No keys: the order engine presents the platform's record token. The desk keeps your first real account; Live Trader does not list `sim`.
- **Fill rules, stated in the source:** market at the replayed touch; a limit that can trade on arrival at the touch; a resting day limit at its limit when the replay reaches it; fill-or-kill canceled; no replayed quote, no fill; whole fills only. Orders and fills carry `session_time`, the replay clock.
- A replay started part-way through a day gives the simulator the book as it stood at that time.
- `GET /v1/sim` on the master: the simulator at a glance (open, session time, quotes, cash, positions, working orders). Contracts 0.11.0: `BrokerProfile.broker` is `alpaca` or `sim`; profile status carries `broker`.

### Observe it

- `pnpm desk`, start a replay; then `/v1/orders?profile=sim` on the order engine fills at the replayed prices, and `/v1/lots?profile=sim` holds the lot.

## [0.15.4] — 2026-12-22 — Live Trader, two accounts with a switch

### Delivers

- **Named "Live Trader <version>"** in the header and the page title (owner).
- **Two accounts in one Trader window** (owner: "one Trader window with a switch between them … readd the switch down in this panel"). The order engine now holds one account per usable broker profile, each with its own broker connection, lots, P/L, reconcile and record (ADR-0022). Requests name their account with `?profile=<id>`; without it, the first account answers, so the desk is unchanged. Every orders-channel event carries `profileId` (contracts 0.10.0), and the execution journal says which account each line is about.
- **The switch is in the Account card:** one button per account; the controls, ledger, totals and order panel follow the selected account; account 2 has v01's purple header. Locked while an order is in flight.
- **Setting up the second account:** `pnpm secrets import <v01 .env> --broker paper-2 --account 2`, then `pnpm profiles add paper-2 --account paper`; the running order engine picks it up within 10 seconds.
- Fixed: Trader's account list read the order engine's status wrongly and always fell back to one account named "none".

### Observe it

- With paper-2 added: the Account card shows paper-1 and paper-2; choosing paper-2 turns the header purple and shows paper-2's balances and lots; an order goes to paper-2.

## [0.15.3] — 2026-12-22 — Qty 1000, a slim ledger, and exports

### Delivers

- **Qty defaults to 1000** on Trader's screen.
- **Ledger compressed:** one slim toolbar line with the open and closed counts, the day's closed P/L, and two small buttons; tight rows; the ledger can be dragged down to 64 px. Add Row, Sync Alpaca, Import, Clear and per-row Edit / × are removed (REVIEW.md item 11); Sell and Cover stay on each open row.
- **Export:** the ledger (open lots and today's closed pairs) as JSON, in Trader v01's export format (`apps/trader/src/shared/ledgerExport.ts`, copied unchanged from v01).
- **Export Fills:** today's executions as CSV in v01's columns (`fillJournalCsv.ts`, copied unchanged), built from the platform's record: one line per fill, partial pieces included; the click price and click-vs-fill edge in cents on entries (the price on the button); the P/L of the pairs an exit closed on its last fill. Only orders the platform sent are listed.
- **`pnpm secrets import <.env> --broker paper-2 --account 2`** reads a second account's keys (`ALPACA_KEY_2`, `ALPACA_SECRET_2`, as in Trader v01's .env) into the credential store. Never prints them.

### Observe it

- `pnpm trader`: Qty shows 1000; the ledger is one line plus rows; Export and Export Fills download files.

## [0.15.2] — 2026-12-22 — Trader's controls cut to what works

### Delivers

- **Removed from Trader's controls** (owner, after trading on 0.15.1: "working much better than the original trader"): the IMM buttons, Smart entry (A/B) with 1¢ advantage, Stop / Take profit, and Arm exit with ⌥/Shift-click exit stamping on the chart. The panel is now Qty, Tol, Partial fill, Long and Short.
- **`apps/trader/REVIEW.md`:** every v01 feature not on the platform, 11 in all (the four above, plus Tol, the tolerance watch, quote-age pricing, the exit clamp to what the broker holds, the double-exit block, and the ledger's edit and export buttons). Each entry has what v01 did and where in its code, what the platform does now, and what is to be decided. Each is decided one at a time (re-add with a better design, leave out, or later).
- ADR-0021 records the decision; `apps/trader/SOURCE.json` lists the copied files changed on the platform.

### Observe it

- `pnpm trader`: the controls show Qty, Tol, Partial fill, Long and Short only; ⌥/Shift-click on the chart no longer enters EXIT-line mode.

## [0.15.1] — 2026-12-22 — Trader's buttons trade, through the platform's order path

### Delivers

- **Long, Short, Sell, Cover, Flatten and cancel work from Trader's screens**, through the order engine's own order path (the desk's), its risk gate and its lots. Owner: get it working with the simpler platform version first, then scrutinize each of Trader v01's rules before adopting it (ADR-0021).
  - Long / Short: a limit order at the price on the button (the ask for Long, the bid for Short, at the click). Partial fill Allow: a day order; Full only: fill-or-kill.
  - Sell / Cover / Flatten: the order engine closes the lot, whole, at market.
  - The order's progress shows in Trader's own order panel: live, filled (with the fill price), canceled, expired or rejected by the broker; a partial fill is latched until dismissed.
- **Not applied yet** (each to be reviewed before adoption): Tol, smart entry, advantage pricing, touch re-pricing, the exit clamp to what the broker holds, the double-exit block. Stop loss / take profit are refused with nothing sent.
- **Named TRADER PLATFORM** in the header and the page title, so it is never mistaken for Trader v01. Changes to copied files are listed in `apps/trader/SOURCE.json`.

### Observe it

- `pnpm trader`, at market hours: Long sends a limit at the button's price; the order panel shows it live, then filled; the ledger shows the open lot; Sell closes it into a pair.

## [0.15.0] — 2026-12-22 — Trader's screens on the platform

### Delivers

- **`pnpm trader`** opens Trader v01's own screens at the master's `/trader` (ADR-0021): its controls, chart (session assist, bar clock, indicators, drawings), ledger panel and status dock, copied unchanged into `apps/trader` from `~/Downloads/CURSOR-2026/TRADER-v01` (commit 8dd3987; every file's SHA-256 in `apps/trader/SOURCE.json`). The original is only read.
- **Rewired, no Electron:** Trader's `window.api` runs on the platform. Quotes and tape come from the master's market stream, bars from the master, and the buy/sell volume split (tick rule, Lee–Ready, aggressor) is computed in the master from the day's recorded trades and quotes with Trader's own code (`GET /v1/market/dualvol`), so nothing is fetched twice. The account (with yesterday's equity for the day's change), the market clock (`GET /v1/clock`), lots, pairs and P/L come from the order engine; the ledger panel shows open lots and today's closed pairs.
- **Orders are not open from these screens yet:** the buttons answer that plainly and send nothing, until Trader's order rules are in the order engine (next revs). Ledger editing, import and Sync Alpaca say they have no platform counterpart yet; indicator sets export and import as files.
- Built with esbuild on first request, again when a source changes. New libraries: react, react-dom, zustand, lightweight-charts (the versions Trader uses). Contracts 0.9.1: `MarketClock`, `Account.lastEquity`.

### Observe it

- `pnpm trader`: Trader's screen opens on RGTI with live quotes from the master and the account from the order engine.

## [0.14.0] — 2026-12-22 — the record (R1)

### Delivers

- **The record** (ADR-0020): the master keeps every decision, order state and fill, per New York day, in `~/trader-platform-data/record/<mode>/<day>/events.jsonl`. `POST /v1/record` appends (an event id already held is ignored, a payload field named like a credential is refused); `GET /v1/record?day=` reads a day back, filtered by app, kind, symbol or account; the `record` stream carries events as they arrive. Contracts 0.9.0: `RecordEvent`, `RecordAppend`, `RecordAppendResult`, `RecordStreamEvent`.
- **A token that opens nothing else**: apps append with `token.record` (OS credential store, made by the master); it is refused on every other route.
- **The desk writes it**: the order engine sends each line of its journal (requests, sends, acknowledgements, refusals, broker updates, lots and pairs) as the desk's, through a local spool, in the background. If the master is down, the lines wait in the spool and arrive when it is back; no order waits.
- `RecordWriter` (`@tp/client/record`) is the writer the tutor and the agent will use.
- Trader v01 is not modified.

### Observe it

- Place an order from the desk, then open `~/trader-platform-data/record/dev/<today>/events.jsonl`, or `GET /v1/record?day=<today>`.

## [0.13.1] — 2026-12-22 — trendstat reads compacted days

### Delivers

- **Fixed: trendstat's tape reader saw no trades or quotes in a compacted day.** A Parquet file holds one kind, so it has no `type` column; the TypeScript reader put the type back, the Python reader did not, and every row was skipped. Found by 0.13.0's read-back test on the first machine with pyarrow (the owner's Mac).

### Observe it

- `pnpm rev`: the test "trendstat's reader reads a compacted day the same" passes on a machine with pyarrow.

## [0.13.0] — 2026-12-22 — finished days compacted to Parquet

### Delivers

- **`pnpm tapes compact`** (ADR-0019) turns each finished day (never today) into `trades.parquet`, `quotes.parquet` and `bars.parquet` per symbol, ZSTD-compressed: every field of every live and filled record, times to the nanosecond. The JSON lines are renamed first, the Parquet is read back and compared with them row for row, and only then are they deleted. `compacted.json` keeps row counts, hashes and the latest arrival time. A line the store could not keep exactly stops compaction before anything moves.
- RGTI 2026-08-03 (147,190 trades, 390 bars): **23.8 MB of JSON lines → 0.5 MB of Parquet**, in about 2 seconds.
- **Every reader reads compacted days:** one reader (`readTape`) behind the replay, gap planning, the tape list (`compacted` after the size), golden tapes and the drift tools; trendstat's reader reads Parquet with pyarrow. Data that arrives later for a compacted day goes beside it and is folded in by the next compaction.
- New dependencies: hyparquet and hyparquet-writer (pure JavaScript).

### Observe it

- `pnpm tapes compact`, then `pnpm tapes` (sizes drop, `compacted`), and `pnpm drift charts --day 2026-08-03` reads the compacted day.

## [0.12.0] — 2026-12-22 — your data in ~/trader-platform-data

### Delivers

- **Recordings and what is built from them now live in `~/trader-platform-data`** (Windows `%USERPROFILE%\trader-platform-data`; ADR-0018): `store/` for every recording, fill, import and golden tape, `stats/<mode>/` for trendstat's built bars, reports and runs. `TP_DATA` puts the folder elsewhere. Configuration, logs and run records stay in the instance folders.
- **`pnpm data`** shows the folder, the store and the stats outputs with their sizes, and anything still in the old place. **`pnpm data move`** moves data from before 0.12.0 out of the application-data folder; it refuses while a master or stats service is running.
- Until the move, data from before keeps being used where it is, so restarting on this rev never splits a day between two folders.

### Observe it

- Stop `pnpm dev`, run `pnpm data move`, start `pnpm dev`; then `pnpm data` and `pnpm tapes` show the recordings in `~/trader-platform-data/store`.

## [0.11.3] — 2026-12-22 — chart drift; same-looking trades kept

### Delivers

- **`pnpm drift charts`** (ADR-0017): one recorded day's 1-minute candles from each tool, compared minute by minute with the day tape's own bars: every print unfiltered, mdx-embed's bar rules, Trader v01's chart (its quote-mid live candle merged with polled bars, from its own `chartBars.ts`), and the bars the tutor's and agent's replay load (their own `fetchAlpacaSessionBars`, served the tape). `proofs/drift/charts.md` gives, per builder, the minutes it draws, the session minutes it misses, minutes outside the session, and the minutes whose open, high, low or close differ.
- Findings so far: **the tutor's and agent's replay assume New York is always UTC−4**, so from November to March they load 08:30–14:59 instead of 09:30–15:59 (an hour of pre-market in, the last hour out). mdx-embed's bar rules use numeric condition codes, which Alpaca's letter codes do not match, so odd-lot (`I`) and average-price (`W`) prints set its highs and lows; its bars equal unfiltered prints except for codes `4` and `7`. On RGTI 2026-08-03 unfiltered prints differ from the bundle's bars in 112 of 390 minutes, by up to $0.94.
- **Fixed: the platform's readers dropped distinct trades that share time, price, size and exchange** (19,501 of RGTI's 147,190 trades on 2026-08-03): the replay, trendstat's tape reader and the drift loaders now drop a fill record only as many times as the live tape holds it, and keep every record within one file. Trades keep the feed's trade id (`id`; contracts 0.8.1), live, from history and from MDX bundles.
- **Fixed: a fill on a key without SIP could fail during market hours** when it ran before the master had learned the plan (the stream's refusal teaches it): Alpaca refused the last 15 minutes and the job failed. The fill now takes that refusal as the plan, fetches the gap again up to 15 minutes ago, and notes the rest for later. Earlier revs ran this test before the open, where it is skipped.
- `pnpm rev`'s drift step also runs the chart matrix on a seeded made-up December day.

### Observe it

- `pnpm drift charts --day 2026-12-22` after today's close (Trader's chart needs the day's quotes, which live days have); `pnpm drift charts --day 2026-08-03` after the August days are imported.

## [0.11.2] — 2026-12-22 — speed drift in the tutor's and agent's replay

### Delivers

- **`pnpm drift speeds`** (ADR-0017): a recorded session (golden tape, a day in the store, or `--synthetic`) replayed through tradeTutor v01's and tradeAgent v01's own practice stack, unchanged, at 1×, 2×, 5×, 10×, 30× and 100×, with fill delay 0 and 2 s and the same clicks at the same session times. A virtual clock stands in for the timers and `Date`, so a whole session at 1× takes seconds and everything that depends on this machine's time behaves as it does in real time. `proofs/drift/speeds.md` says, per app and fill delay, whether the chart, the fills and the record are the same at every speed, the first difference at each speed, and the speed each setting really runs at.
- Result on RGTI 2026-08-03 (whole session, 38 clicks): with no fill delay, both apps show the same chart and make the same fills at every speed. With a 2 s fill delay, fills land at different session times at every speed; at 100× the first long is cancelled by the tolerance instead of filled. The tutor's records differ at every speed (its ledger stamps this machine's clock); the agent's do not. 100× really runs at about 76×, 30× at about 28×.
- `pnpm rev`'s drift step also runs the speed matrix on a seeded made-up session.

### Observe it

- `pnpm drift speeds --day 2026-08-03`, then open `proofs/drift/speeds.md`.

## [0.11.1] — 2026-12-22 — engine drift between the v01 apps

### Delivers

- **`pnpm drift engines`** (ADR-0017): twelve order scenarios run through Trader v01's order engine and the tutor's and agent's fill engines, each unchanged, on one scripted broker; `proofs/drift/engines.md` shows, per scenario, what each engine sent, cancelled and recorded, and where the broker ended. Result on today's v01 code: they agree on 6 and differ on 6. Where they differ, the tutor and agent agree with each other and not with Trader:
  - a tolerance below one cent, or exactly one cent at prices where cents do not add exactly in binary: the tutor and agent cancel on a one-cent move, Trader does not;
  - a price that moved between the click and the submit: Trader keeps the tolerance on the click and refuses an order already past it; the tutor and agent take the price at submit as the new reference;
  - an exit when the broker holds less than the ledger, and two exit clicks at once: Trader sends what the broker holds and refuses the second click; the tutor and agent sell the ledger quantity, and the broker ends short.
  - Fill times: the agent records the replayed session time; the tutor's ledger records this machine's clock.
- The engines are copied unchanged into `drift/v01/` with each file's SHA-256 and the repo commit, checked before every run, so the matrix runs in `pnpm rev` anywhere. The rev's drift step now runs it.

### Observe it

- `pnpm drift engines`, then open `proofs/drift/engines.md`.

## [0.11.0] — 2026-12-22 — code drift between the v01 apps

### Delivers

- **`pnpm drift sources`** (ADR-0017): every module Trader v01, tradeTutor v01 and tradeAgent v01 have in common, including the order engine and bracket engine under their different names, compared line by line with a reference copy. Each row says identical, same code (only formatting or each app's own package names differ) or drifted, with the share of lines in common and the lines changed. Written to `proofs/drift/sources.md` and `.json` with each repo's commit. The repos are only read.
- `pnpm rev` has a drift step: it runs the matrix where the v01 repos are beside this one and says it skipped it where they are not.

### Observe it

- `pnpm drift sources`, then open `proofs/drift/sources.md`.

## [0.10.1] — 2026-12-22 — a fill cut short leaves nothing behind

### Delivers

- **Restarting the master during a fill is harmless.** A gap's rows are written to `*.fill.jsonl.part` and join the fill file only once the whole gap is fetched, just before its span is recorded. A fill interrupted by a restart (`pnpm dev` restarting on new code) leaves only the part files; the next `pnpm tapes fill` removes them and fetches the gap again, so no event is stored twice (ADR-0015).

### Observe it

- Start `pnpm tapes fill sip 2026-08-03`, restart `pnpm dev` while it runs, run the fill again: `pnpm tapes` shows the same quote count as an uninterrupted fill.

## [0.10.0] — 2026-12-22 — MDX bundles imported; fills fetch only what is missing

### Delivers

- **`pnpm tapes import-mdx`** imports trading-tools' MDX bundles into the store (ADR-0016): each bundle is checked against its manifest's SHA-256s, its SIP trades and 1-minute bars are converted exactly (ticks to prices, all nine digits of the nanoseconds) and written beside the day's tape, marked `mdx:<bundle id>`. A changed bundle is refused; importing twice does nothing; the bundle folder is only read.
- **Fills now fetch only the kinds that are missing.** Every span in `fills.jsonl` says which kinds it holds; an MDX day holds trades and bars, so `pnpm tapes fill sip <day>` fetches the quotes alone, and `pnpm tapes gaps` says `missing quotes`. trendstat's reader counts a span as covered only with trades and quotes.
- Replay, golden tapes, `pnpm tapes` and the stats build read imported days unchanged.

### Observe it

- `pnpm tapes import-mdx` lists the seven RGTI bundles from August as imported; `pnpm tapes` shows them under SIP with `(+N filled)`; `pnpm tapes gaps sip 2026-08-03` shows the session missing quotes only.

## [0.9.4] — 2026-12-22 — gaps filled from history, on both feeds

### Delivers

- **Recordings get their gaps filled from Alpaca history** (ADR-0015): the parts of 09:30–16:00 ET the live stream missed (restarts, a late start) are fetched by the master, which holds the data key, on the day's own feed, and written beside the live tape as `*.fill.jsonl`, marked as history. The live recording is never rewritten.
- **Automatically after the close** (16:20 ET) for the day's feed and symbols, once a day. On request: `pnpm tapes gaps sip <day>` shows what is missing, `pnpm tapes fill sip <day>` fills it.
- **Whole past days**: `pnpm tapes fill sip <day> --symbols RGTI` fetches a day that was never recorded.
- **Works on both plans.** Without SIP on the key: SIP history once it is 15 minutes old, under 200 calls a minute; the part of a gap that is too recent waits, and the fill says so. With SIP: no such limits.
- **Every reader takes the fills:** the replay plays them in exchange-time order (they never arrived live, so they have no arrival time); trendstat's reader counts them as covered and lists them under `filled`; golden tapes include them; `pnpm tapes` shows `(+N filled)`. An event at a seam that both sources hold counts once.
- Contracts 0.8.0: `HistoryJob`, and `history` events on the market channel.

### Observe it

- `pnpm tapes gaps sip 2026-12-21` lists yesterday's missing morning and restart gaps; `pnpm tapes fill sip 2026-12-21`, then `pnpm stats build sip` builds a whole day of bars from it.

## [0.9.3] — 2026-12-22 — SIP checked at start after a fallback

### Delivers

- **A plan upgraded to SIP takes effect at the next start.** After a fallback to IEX, the master now checks SIP before it connects, and starts on SIP when the key allows it, instead of starting on IEX and switching half an hour later (which split the day's recording between two feeds). Keys without SIP still fall back to IEX exactly as before, with the banner; the half-hourly check continues while on IEX. Customers on either plan get the same behaviour.

### Observe it

- Restart before the open: the header shows `feed SIP` with no IEX banner, and `pnpm tapes` later shows today's tape under SIP.

## [0.9.2] — 2026-12-22 — golden tapes; restart gaps no longer spoil a day

### Delivers

- **Golden tapes** (ADR-0014). `pnpm tapes freeze iex <day>` freezes a recorded day under its content hash: a read-only copy with a manifest of every file's SHA-256, id `iex-<day>-<hash>`. The same data always gets the same id. `pnpm tapes` lists them; `pnpm tapes verify <id>` re-hashes. Today's date is refused until the session is over.
- **Every reader checks the hashes first** and refuses a tape that changed: the desk's Replay picker lists golden tapes with ★ and the master replays them; `pnpm stats build --golden <id>` builds trendstat's bars from one into a folder of its own, with the golden id and hash in every bar file's `source.json`; `pnpm stats run … --golden <id>` runs trendstat on them.
- **A few seconds of restart gaps no longer spoil a day.** A day counts as whole when 09:30–16:00 ET is recorded with at most 120 s missing in total; every gap is listed, and `pnpm stats bars` shows the seconds missing. Yesterday's 20 short gaps came from restarts of `pnpm dev`.
- `pnpm stats` checks Python again each time, shows which Python it tried, and the not-ready message gives the `python/.venv` steps.

### Observe it

- After today's close: `pnpm tapes freeze iex 2026-12-22 --note "first whole session"`, then `pnpm stats build --golden <id>`, then ▶ Replay → ★ the golden tape.

## [0.9.1] — 2026-12-22 — trendstat reads the platform's recordings

### Delivers

- **trendstat's bars from your own recordings.** A `tapes` job in the stats service reads the trades and quotes the master recorded and runs them through trendstat's own functions, unchanged: trade cleaning, quote cleaning, quote-rule aggressor classification, and one-minute order-flow bars. The bars land exactly where trendstat's downloader would put them, so every trendstat module reads them as if trendstat had pulled them. trendstat's downloader never runs inside the platform: data is fetched once, by the master.
- **Coverage is honest.** Beside each day's bars, `source.json` records the feed, when the recording was live, whether it covered 09:30–16:00 ET, and trendstat's data-quality numbers (quotes kept, crossed and wide quotes, share of volume classified by the tick rule). Days not covered from the open to the close are skipped unless `partial` is set, because trendstat's session features would be wrong on them.
- **IEX and SIP never mix:** one data folder per feed; module runs name their feed (default SIP if built, else IEX).
- **`pnpm stats`** drives the running service from a terminal: `pnpm stats` (status), `pnpm stats build iex`, `pnpm stats bars`, `pnpm stats run qflow.<module> --feed iex …`, `pnpm stats smoke`, `pnpm stats jobs`. Runs print their output as it streams.
- `GET /v1/stats/bars` lists the bars built per feed, symbol, and day. The store location moved into `@tp/instance`, shared by the recorder and the stats service.
- Contracts 0.7.0 gains `tapes` jobs, `feed`/`days`/`symbols`/`partial`/`force` on runs, a job `result`, and `StatsBars`.

### Observe it

- With `pnpm dev` running: `pnpm stats build iex`, then `pnpm stats bars`. Yesterday's recording started at midday, so it is skipped as partial; `pnpm stats build iex --partial` includes it, marked PARTIAL. For a whole-session day, keep `pnpm dev` running from before 09:30 ET with RGTI on the watch list.

## [0.9.0] — 2026-12-22 — R0 begins: the stats service carries trendstat

### Delivers

- **The stats service** (`services/stats`), the platform's third service beside the master and the order engine: the same modes, ports (PROD 47430, DEV 47530), run records, token, REST, WSS, and clean stop. `pnpm dev` starts it; the master's status page lists it.
- **trendstat's whole harness is in the platform**, `python/stats`: all 66 `qflow` modules, `smoke.py`, and trendstat's documents, carried from trendstat commit `f4425f0`. One change, recorded in `python/stats/SOURCE.md`: the reports folder can be set from outside.
- **Runs as jobs**, one at a time, with the Python the service finds (`TP_PYTHON`, `python/.venv`, `~/.venv`, `python3`/`python`, `py -3` on Windows). `GET /v1/stats` says which Python and which packages; `POST /v1/stats/jobs` runs trendstat's synthetic proof (`kind: smoke`) or any trendstat module (`kind: module`); progress streams on the `stats` channel.
- **First proof:** trendstat's synthetic smoke run through the service. It found the planted signal (+9.4 bps excess, 5 of 5 folds, AUC 0.73, *survives walk-forward*) and rejected the shuffled null (−0.3 bps, AUC 0.49, *NOT AN EDGE*), judged by trendstat's own verdicts.
- **No keys in the stats service.** Its credential scope is its own token; jobs run with a clean environment; `qflow.pull` and `qflow.diagnose` are refused because inside the platform the data comes from the store.
- **A0 is complete.** TLS on loopback moves to R2 with the apps, which can pin a local certificate; a browser cannot without changing the system trust store (ADR-0004).
- Contracts 0.7.0 (`stats` service name, `StatsStatus`, `StatsJob`, `StatsRunRequest`, `StatsEvent`, `PythonRuntime`, `SmokeVerdict`).

### Observe it

- `pnpm dev`, then `curl -s -H "Authorization: Bearer <stats token>" http://127.0.0.1:47530/v1/stats` (or the status page at <http://127.0.0.1:47510/>) shows the stats service and the Python it found.

## [0.8.0] — 2026-12-21 — replay a recorded session in DEV

### Delivers

- **▶ Replay in the desk header (DEV and TEST).** Pick a recorded day, the ET time to start from, and a speed (1×, 2×, 5×, 10×, 30×). The chart, quote header, watch list, and time & sales play that day back in the order the events arrived. A blue bar shows the replay date and clock, with Pause/Resume, speed, and Stop; the header clock and session pill follow the replay clock.
- **Starting mid-day works:** everything before the start time is applied first, so the chart opens with the day's bars up to that moment and the header with the latest quote and trade.
- **Orders are off while a replay plays**, because the order engine trades your real account at today's prices. Stop returns the desk to the live market.
- **The master:** `GET /v1/replay` (the recorded days it can play), `POST /v1/replay/start`, `POST /v1/replay/control`; a `replay` event on the market channel (contracts 0.6.0). PROD refuses replay. The live stream keeps recording during a replay, and replayed events are never recorded again (ADR-0013).
- **Decisions recorded:** separate apps under `apps/` (ADR-0007, accepted) and trendstat's full capability as a stats service in the monorepo (ADR-0008, accepted; ADR-0003 amended).

### Observe it

- After today's session: ▶ Replay → today's date → From 09:30 → 10× → Start replay. Time & sales runs at ten times speed from the recording's first events; Pause freezes the clock; Stop brings back the live desk.

## [0.7.3] — 2026-12-21 — real fill pieces from Alpaca's fill history

### Delivers

- **Every recovered or imported piece is the real execution.** The order engine reads the account's fill history (`GET /v2/account/activities/FILL`) whenever something is missing: on the first start of a day, and when the update stream missed a fill. Each piece keeps its own shares, price, and time, so this morning's cover shows the pieces it actually filled in, not one line at the average. The history is only read when something is missing.
- **Each execution is recognised by where it ends in its order**, so a piece that comes from both the stream and the history, in either order, is counted once.
- Only when the history does not have a piece yet is the gap filled from the order's total, marked \* on the desk, and the notice says so.

## [0.7.2] — 2026-12-21 — restart double count fixed; desk fits narrower windows

### Fixes

- **A restart counted a finished order a second time.** The day cleanup forgot any finished order that no open lot named, such as a cover that closed an imported short. The next check with Alpaca then took that order for new and opened a phantom lot. 0.7.1 showed this as a long 100 @ 12.83 that did not exist. Finished orders are now kept for their whole day, and orders are also matched by Alpaca's order id. A test reproduces the restart and fails without the fix.
- **The desk broke on windows narrower than about 1440 px:** the bottom tables pushed the chart over the order ticket. Columns now shrink instead, and the side columns narrow on smaller windows.
- **Open orders moved to the right column**, under the order ticket. Lots and Trades today share the bottom. Lots drops its Last column (the quote bar shows it; hover a lot's P/L to see it), and Trades shows symbol and side in one cell.

## [0.7.1] — 2026-12-21 — every fill piece shown; reconciliation trimmed

### Delivers

- **Every execution is shown as Alpaca reported it.** Under each lot an *in* line lists its pieces (shares @ price, time); under each closed trade an *in* and an *out* line. A flatten or exit that fills in two transactions shows both, and the trade's exit price is their average. An exit that fills in pieces is one trade, not one per piece. An order that ends short shows *unfilled N*; for an exit, those shares stay open in the lot. A piece recovered from the order's totals because the update stream missed it is marked with *.
- **Reconciliation trimmed to the core:** detect, tell you at once, and correct only from Alpaca's own order reports. Removed: taking unexplained shares into a lot after a quiet minute, and undoing it later. Shares held from before today now show in the banner (*no order today*), and Flatten on that symbol closes them.
- Exit shares waiting for a late report no longer count as a disagreement, never pair with your own new entries, and expire at the end of the day.
- Contracts 0.5.1: `FillPiece`; `Lot.fills` and `Lot.unfilled`; `TradePair.entryFills`, `exitFills`, `unfilled`, `closedBy`.

### Observe it

- Buy or flatten during a fast market: the lot or trade lists each piece with its own price and time.

## [0.7.0] — 2026-12-21 — lots, pairs, and continuous reconciliation

### Delivers

- **Lots.** Each buy (or short sale) opens its own lot with its own entry price. Buy several times, then exit any lot you choose, at market or at a limit typed on its row; the other lots are untouched. A working exit shows on its lot with × to cancel it.
- **Pairs.** An exit and the lot it closed form a pair: *Trades today* lists them with entry → exit and P/L. Day P/L is today's pairs plus open lots at live prices.
- **One direction per symbol.** While long lots are open the ticket only buys more (*Sell: exit a lot below*), and the reverse for shorts.
- **Flatten** closes every lot of the selected symbol after cancelling its working orders; **Flatten all** closes everything.
- **Partial fills are your choice:** *allow partial fill* on the ticket; unticked, an entry fills completely or not at all (fill or kill). The default comes from `<instance>/config/trading.json` (`defaultAllowPartialFill`, default true).
- **Continuous reconciliation with Alpaca** (ADR-0012). The order engine checks lots against Alpaca's orders and positions every 2 s during the first 15 minutes, while orders work, or while anything disagrees, every 5 s otherwise, and at once after each fill or stream reconnect. Missed fills are recovered from the order's totals; fills by another program on the account (v01, Alpaca's site) are taken in and announced; exit shares sold before their purchase is reported wait for that report and pair with it; (the adoption of unexplained shares described here was removed in 0.7.1). A red banner shows any disagreement and clears itself; every event appears as a notice on the desk and in the journal. No manual sync.
- **First start of the day** imports today's filled orders as pairs, so the day's P/L survives a restart.
- **Order engine:** `GET /v1/lots`, `POST /v1/lots/flatten`, `POST /v1/lots/flatten-all`, `POST /v1/lots/reconcile`; orders take `intent` (entry or exit), `lotId`, and `allowPartialFill`; lots persist in `<instance>/state/lots.json`. The 0.6.1 position-close routes remain as aliases. Contracts 0.5.0 (`Lot`, `TradePair`, `ReconcileState`, `LotsView`, and `lots` and `notice` events).
- The first-in-first-out day P/L of 0.6.2 is retired.
- The quick-dev desk stays permanently alongside the coming Trader parity desk.

### Observe it

- Buy 100, then 10, then 1: three lots. Sell the middle one: one pair, two lots left.
- Type a limit on a lot's row and press Enter: *exit LMT … working* on that lot only.
- Trade the same symbol from v01 or Alpaca's site: a notice names the fill, the lot table follows, and the indicator returns to ✓ in sync.
- After restarting, today's earlier trades are still in *Trades today* and in Day P/L.

## [0.6.3] — 2026-12-21 — P/L counts shares closed

### Delivers

- The day P/L breakdown says how many shares the realized P/L is on (shares closed), with shares traded in brackets: *RGTI: realized +$2.00 on 100 shares closed (200 traded)*. `DayPnl.perSymbol` has `closed` and `traded` in place of `shares` (contracts 0.4.3).

## [0.6.2] — 2026-12-21 — day P/L

### Delivers

- **Day P/L in the Positions header,** whether or not anything is open: realized P/L from today's fills plus open P/L at live prices. Hover it for realized and open per symbol and shares traded.
- **The order engine computes realized P/L** (`GET /v1/pnl`, and a `pnl` event on the `orders` channel after each fill): today's fills matched first in, first out per symbol, long and short. A position carried from a previous day enters at its previous close; without one, those shares are left out and the result says so. Contracts 0.4.2 (`DayPnl`, `Position.lastdayPrice`).

### Observe it

- After today's RGTI short at 12.85 and cover at 12.83: *Day +$2.00*.

## [0.6.1] — 2026-12-21 — flatten and cover

### Delivers

- **Cover or Flatten on every position row:** closes that position at market for its whole quantity (buy to cover a short, sell a long).
- **Flatten all** in the Positions header: cancels every open order, then closes every position at market, after one confirmation.
- **The order ticket** shows *Cover 100 RGTI MKT (buy)* or *Flatten 10 RGTI MKT (sell)* whenever the selected symbol has a position.
- **Order engine:** `POST /v1/positions/close` and `POST /v1/positions/close-all`, through Alpaca's own close-position calls, so the closing order is always exactly the opposite quantity. Closing reduces risk, so the risk gate does not limit it; every flatten is journaled with its click time. A live account asks before each flatten.
- **The published OpenAPI documents** now list the market, recorder, and trading routes added since 0.4.0, and a test keeps them complete.

### Observe it

- Sell 100 RGTI: the position row shows *Cover*; click it and the position closes, with the buy in *Fills today*.

## [0.6.0] — 2026-12-21 — the session recorder

### Delivers

- **Session recorder in the master** (ADR-0011): every trade, every raw quote (not the coalesced stream), and every bar the hub receives for the watch list goes on tape, with the exchange time to the nanosecond and the time it arrived.
- **One market-data store per machine,** shared by all instances: `~/Library/Application Support/trader-platform/store` (Windows `%LOCALAPPDATA%\trader-platform\store`). Tapes are append-only JSON lines under `tapes/<feed>/<date>/<SYMBOL>/`, with `segments.jsonl` recording when recording was live and why it stopped.
- **One writer at a time:** a lock in the store; another master shows *REC standby* and takes over when the recorder stops.
- **REC pill on the desk:** a blinking dot and the event count while recording; hover for per-symbol counts, size, feed, and the store path.
- `pnpm tapes` lists what is recorded; `GET /v1/recorder` and `GET /v1/tapes`; `TP_RECORD=0` turns recording off.

### Observe it

- Restart `pnpm dev`, reload the desk: *REC* blinks and counts up with every print.
- `pnpm tapes`: today's RGTI with its trades, quotes, and bars.

### Not yet

- DEV playing back a recorded session; Parquet compaction; the Data Library.

## [0.5.2] — 2026-12-21 — one-line IEX banner

### Delivers

- The IEX banner fits on one line: *IEX only: this key has no SIP subscription, so volume reads low and some prints are missing.* The full explanation, when and why the fallback started, and how it switches back are in its tooltip (hover the banner or its *i*).

### Observe it

- Reload the desk: the banner is one line; hover it for the details.

## [0.5.1] — 2026-12-21 — automatic IEX fallback without SIP

### Delivers

- **A key without SIP falls back to IEX automatically.** When Alpaca refuses SIP (the stream's 409, or REST refusing recent SIP data), the hub switches the stream, snapshots, and bars to IEX together, so everything on screen comes from one feed. The fallback is saved in `market.json`, so a restart goes straight to IEX.
- **Back to SIP by itself:** every 30 minutes the hub asks Alpaca's REST API whether SIP works for the key (this does not use the key's one stream connection) and switches back when it does.
- **A persistent banner on the desk** while IEX is in use, saying what IEX means for prices and volume; the feed pill reads *feed IEX (no SIP)*, with when and why in its tooltip. The chart and quote reload when the feed changes.
- `MarketStatus.fallback` (contracts 0.4.1). The stream URL override is now `TP_ALPACA_STREAM_BASE` (the feed is appended).

### Observe it

- With your current key: `pnpm desk` shows the banner, *Alpaca live*, *feed IEX (no SIP)*, and a live quote, trades, and chart.

## [0.5.0] — 2026-12-21 — paper trading from the desk

### Delivers

- **Trading in the order engine** (ADR-0001): the first accepted broker profile with keys trades through Alpaca (paper and live differ only by URL). The order engine follows the account's `trade_updates` stream and publishes orders, fills, positions, account, and broker state on its `orders` channel (contracts 0.4.0).
- **Rules and risk gate** before anything reaches the broker: a limit order needs a limit price and a market order takes none; extended hours only for day limit orders; at most 1,000 shares and $50,000 per order unless `<instance>/config/risk.json` says otherwise; a market order is refused when no current price is available to check its value. DEV still refuses live profiles.
- **Execution journal:** `<instance>/journal/<New York date>.jsonl`, append-only, written only by the order engine: the request with the client's click time, refusals with reasons, sent, accepted with acknowledgement latency, every broker update and fill, cancels, and broker errors.
- **REST:** `GET /v1/broker`, `GET /v1/positions`, `GET /v1/orders?status=open|all`, `POST /v1/orders`, `POST /v1/orders/cancel`.
- **The desk trades:** order ticket (quantity presets; market or limit; limit at bid, mid, or ask, or click the bid or ask in the header; extended hours), buy and sell buttons that say exactly what they send, positions with live P/L, open orders with cancel, today's fills, buy and sell markers on the chart, and lines for the position's average price and resting limit orders. A live account asks before every order.
- **Browser access:** the page calls the order engine directly. The order engine accepts browser requests only from its own instance's master page, for REST and its WebSocket; `pnpm desk` passes its address and token in the URL fragment.
- A simulated Alpaca trading API (`tests/mock-trading.ts`) with binary-framed trade updates.

### Observe it

- `pnpm dev`, `pnpm desk`, select RGTI, click *Buy 1 RGTI MKT*: within a second the fill shows in *Fills today*, a green marker on the chart, and the position with live P/L.
- Click *Limit*, then *Bid*, then *Buy*: the order rests in *Open orders* with a line on the chart; × cancels it.
- Type 5000 shares: the gate refuses with the limit and where to change it; nothing reaches Alpaca.
- Open today's file in `~/Library/Application Support/trader-platform/dev/journal/` (Windows: `%LOCALAPPDATA%\trader-platform\dev\journal\`): each order's click, send, acknowledgement, and fill.

### Not yet

- Trader's own order manager and its rules behind a broker port (R2); bracket and stop orders.
- The master's trade record ingesting the journal (R1).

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

## [0.3.1] — 2026-12-21 — profiles and a complete credentials list

### Delivers

- **`pnpm secrets list` shows every item you stored**, including a broker key no profile names yet, and says why a token is missing (a service makes its token when it first starts). The tool keeps an index of item names (never values) next to the instance config, because the OS stores cannot list their items portably.
- **`pnpm profiles list | add | remove`** manages `<instance>/config/profiles.json`. `add paper-1 --account paper` creates a profile that names `broker.paper-1`. The list shows, per profile, whether this mode accepts it and whether its keys are present. No restart is needed: the order engine reads profiles on every status request.
- After an import, `pnpm secrets` prints the `pnpm profiles add` command to run next.

### Observe it

- `pnpm secrets list`: `broker.paper-1` appears with *no profile names it yet*.
- `pnpm profiles add paper-1 --account paper`: `paper-1  paper  accepted  keys present  broker.paper-1`.
- `pnpm dev`, then `pnpm secrets list`: both tokens present.

## [0.3.0] — 2026-12-21 — A0: credentials in the OS credential store

### Delivers

- **The OS credential store** (ADR-0010): the Keychain on macOS and Credential Manager on Windows hold every PROD and DEV credential. TEST keeps a file in its temporary folder. If the store cannot be loaded, a service refuses to start and says what to do.
- **Per-service scopes, enforced in code:** trading keys (`broker.<profile id>`) are readable only by the order engine; market-data keys (`data.<provider>`) only by the master; each service reads only its own API token.
- **Per-instance namespaces:** `trader-platform.prod` and `trader-platform.dev` for the standard instances; any other folder gets its own namespace, so tests and the rev smoke run never touch the real items.
- **`pnpm secrets`:** `list`, `import <.env> --broker <id> --data alpaca`, `set`, `delete`. Reads the v01 `ALPACA_KEY` / `ALPACA_SECRET`, names the other secrets it found but did not import, and never prints a value.
- **Broker profiles name their keys** with `credentialRef: "broker.<id>"` (replaces `keychainRef`); the order engine's status reports `keys: present | missing` per profile.
- **Where credentials live is visible:** `/v1/instance` reports the store and namespace, and the status page shows them.
- **Migration:** a file store left by 0.1.0 or 0.2.0 moves into the OS store on first start, and the file is removed.
- Contracts 0.2.0 (`credentials` on InstanceInfo, `credentialRef` on BrokerProfile, `keys` on ProfileStatus).

### Observe it

- `pnpm rev`: the summary names the credential store. On macOS and Windows the smoke run imports dummy keys into the real store, sees them as present on the order engine, checks no artifact contains them, and removes everything it wrote.
- `pnpm secrets import ../TRADER-v01/.env --broker paper-1 --data alpaca`, then `pnpm secrets list`: both items present. In Keychain Access (macOS) or Credential Manager (Windows), search for `trader-platform.dev`.
- `pnpm dev`, then the status page: *Credentials macOS Keychain · namespace trader-platform.dev*.

### Not yet

- OS-enforced separation between services (decided with PROD packaging, D6).
- TLS on loopback; the DEV market hub.

## [0.2.0] — 2026-12-21 — A0: the same platform on macOS and Windows

### Delivers

- **One code base for macOS and Windows** (ADR-0009). The services, modes, APIs, and rev process are identical; OS differences live only in `packages/instance` and, later, the PROD launcher.
- **Instance folders per OS:** `~/Library/Application Support/trader-platform/<mode>` on macOS, `%LOCALAPPDATA%\trader-platform\<mode>` on Windows.
- **Clean stop without POSIX signals.** Launchers stop a service by closing its stdin, which works on Windows; Ctrl-C and Ctrl-Break also stop cleanly. A clean stop removes the service's lock and run record.
- **Scripts that run in any shell.** `tools/run.mjs` starts one service in a mode; package scripts have no `VAR=value` syntax and no unquoted globs.
- **Windows-safe file handling.** Shared files are replaced with retries while Windows holds them open; a lock being written is not mistaken for a stale one; the proof folder is removed with retries.
- **Plain port errors** that name the port, the reason (in use, or reserved by Hyper-V, WSL, or Docker), and the setting to change; the lock is released when a port fails.
- **Preflight in `pnpm rev`:** a clear message for Node older than 22.4 or a missing `pnpm install`.
- **A portability test** that fails the rev if a POSIX-only pattern comes back; LF line endings pinned in `.gitattributes`.
- **`WINDOWS.md`:** the first-run checklist and what to do for each likely problem.

### Observe it

- `pnpm rev` on macOS passes; `proofs/manifest.json` records the run with its platform.
- On Windows, follow `WINDOWS.md`; `pnpm rev` passes and adds a `win32` run to the manifest.
- `pnpm dev`, then Ctrl-C: both services log `stopping` and `stopped`, and `run/` in the DEV instance folder is empty afterwards.
- Start `pnpm dev:master` twice: the second says the master is already running. Set `TP_PORT_MASTER` to a port in use: the message names the port and the setting.

### Not yet

- The OS credential store (0.3.0).
- TLS on loopback; the DEV market hub.

## [0.1.0] — 2026-12-21 — A0, first slice: two services, three modes, four surfaces

### Delivers

- **Two services as separate processes.** The order engine and the master each run on their own port, with their own token, lock, log, and run record (ADR-0001). The master reads the order engine's health and never controls it.
- **PROD, DEV, and TEST instances.** Each mode has its own root, port block, and credential namespace; PROD and DEV run side by side on one machine (ADR-0002).
- **The live-account guard.** The order engine refuses live broker profiles in DEV and TEST, whatever the configuration says. Broker profiles hold a reference to a Keychain item and reject any other field, so a key cannot be placed in configuration.
- **Restart at any time.** A second copy of a service refuses to start; a crashed service's lock is taken over on restart; every boot has a new boot id.
- **REST.** `/health` (open) and `/v1/instance` on both services; `/v1/services` on the master; `/v1/status` (broker profiles and the guard's decisions) on the order engine; `/openapi.json` on both.
- **WSS.** A `health` channel on both services with sequence numbers. Reconnecting with `from` and `boot` resumes exactly where the client left off, or sends a reset on a gap or a new boot.
- **Web URL.** The master's status page at `/` shows both services in its instance and refreshes itself.
- **Callbacks.** `@tp/client` delivers events, resets, and connection state to handlers and reconnects and resumes on its own.
- **Contracts and specs.** zod schemas in `packages/contracts`; OpenAPI 3.1, AsyncAPI 3.0, and JSON Schema generated into `specs/`.
- **Architecture as data.** ADRs 0001–0008 and an element registry with a checker that generates `architecture/REGISTRY.md`.
- **Rev tooling.** `pnpm rev` runs every check, a PROD and DEV smoke run, and writes `proofs/revs/0.1.0/`.

### Observe it

- `pnpm dev`, then open <http://127.0.0.1:47510/>: the DEV status page lists the master and the order engine. Stop and start either one and watch the page.
- `curl http://127.0.0.1:47520/health` shows the order engine's mode, version, and boot id; restart it and the boot id changes.
- `proofs/revs/0.1.0/smoke/dev.master.stream.jsonl` shows the heartbeat stream, the reset, and the stream continuing from the new boot.
- `proofs/revs/0.1.0/smoke/dev.order-engine.status.json` shows the live profile refused in DEV; the PROD file shows it accepted.

### Not yet (next revs in A0)

- Keys in the macOS Keychain (the file store sits behind the same interface).
- TLS on loopback.
- The DEV market hub reading the PROD hub or a recorded session.
