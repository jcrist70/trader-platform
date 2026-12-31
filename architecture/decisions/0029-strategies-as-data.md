# ADR-0029: Strategies as data: built, tested, kept in versions, shared; code and selling planned

- **Status:** Accepted (owner, 2026-12-30: "make a user's strategy data, not code: a saved set of rules that one interpreter runs"; "make 'shareable' with performance specs and examples -- think evolving to 'sellable' in the future"; "start with rules but plan for code also")
- **Date:** 2026-12-30
- **Elements:** comp.strategies, app.agent, svc.community, comp.coach, comp.record, svc.order-engine

## Context

Trade Agent's strategies were tradeAgent v01's: TypeScript in the page. A person could choose one and change two or three settings. People should make their own, on the hosted platform too, where running a member's code would mean running it beside everyone's keys.

## Decision

- **A strategy is a document** (`StrategySpec`, contracts): indicators, conditions in groups (any group; in a group, all), the way out, stop, target, times, trades a day, the wait after a loss. One interpreter runs it (`rules.ts`), through the same `Strategy` interface, StrategyRuntime and RiskEngine as the built-in ones. Nothing in it is executed; a field that the contract does not know is refused.
- **On finished one-minute candles of the regular session.** From 0.29.0 every strategy, built-in ones too, starts warm from the day's pre-market candles (04:00 to 09:30), the same ones the chart's indicators start from; it decides on none of them. The first decision is on the 09:30 candle, so the first entry is at 09:31. VWAP and average volume count from the open. A test does the same, and says on how many days there were no pre-market candles. In order: the way out, the signal the other way, an entry when flat. With a long and a short signal at once, it waits.
- **Copies of the built-ins are rules too,** and decide the same on every candle (a test runs both on the same days). JC BB 2 and 3 with a tolerance weigh distances, which rules cannot say; those copies keep the built-in and change its settings.
- **Rules may remember** (0.30.0): which way the last trade went, what is held, and named steps, each with a rule that turns it on, one that turns it off, and an optional number of candles. At most one change a candle; steps are looked at in order, before the exits and entries. They are off at the open and at every reset, and catch up with the session's candles they were not asked about. JC BB 3's mid-walk is four of them, and trades the same. A rule may also ask how long a step has been on (0.32.0). New built-ins are written as rules from the start (BB Fade + Walk): what runs is what a copy opens.
- **Kept in the person's own cell,** `<instance>/strategies/<id>.json`. Every save is a new version and no version changes. Removing one hides it.
- **The record names the strategy and version** (`strategy: id@version`) on every order the agent sends and on its fills; an order sent by hand carries none.
- **Tested on stored days** by the cell's master (`POST /v1/strategies/test`): the same code as on the screen, each order filled when the next candle opened, a buy at the recorded ask and a sale at the recorded bid (0.42.0; before, the candle's open less 1¢ a share each way). Without stored quotes, the open less half an assumed spread, and the result says for how many fills. No fees. A trade held over a hole in the recording is left out. The day's end closing what is open. No price is made up. Shown with the number of trades and days, a 95% range of the average day (resampled days), the worst, middle and best trade (chosen by rule), and the days after the version was saved counted on their own, because its author could not have looked at those.
- **Shared as the rules themselves** (`svc.community`), with **numbers the platform measures itself** on the owner's stored days: the same days for everyone, never sent in by a browser, measured again on request as days are added. Another version can be shared; people take copies into their own cells (their browser carries them; the community still reaches no cell). Candles are not shown with a shared strategy (ADR-0025's open question on Alpaca's display terms).
- **The coach may draft one.** It writes the same document; the community checks it against the contract, sends back what is wrong, and shows it in plain words. It opens in the editor and nothing is saved until the person saves it. A draft is called untested, and the coach never says that a strategy works. In the editor (0.31.0) the same coach is a strip above the rules: it is told the rules as they stand there and their test, and the rules in its answer replace them at once, marked, tested again beside the test before, and undone with one button; not over a change made by hand meanwhile. Saving is still the person's.
- **No claims.** The screens say what would have happened on those days, and when the range includes zero, that it cannot be told from no edge.

## Planned

- **Code,** as a third kind of body beside `rules` and `builtin`. The interface is the one the interpreter uses: finished candles and position in, orders and reasons out. Conditions before it is accepted: the owner's own first; it runs in a sandbox with no network, no storage, no page and no keys (a worker in an opaque-origin frame in the browser; a separate locked-down process on the server for tests), with a limit on time and memory; it is versioned, tested and recorded exactly as rules are. Until then the contract refuses it.
- **Selling.** What it needs is already kept apart: versions that never change, numbers the seller cannot touch, results after the sharing date, and terms on each shared strategy (`copy` today). To add: terms with a price and a licence (use without copying: the rules stay on the platform and run for the buyer without being shown), payments, refunds, and what a buyer sees before buying. Selling strategies for real securities may be regulated (advice, performance claims, hypothetical results); it opens only after a legal review.
- **Longer tests:** walk-forward and the correction for having tried many (R3's honest-edge measures), then a broker paper account.

## Consequences

- Members build strategies on AWS without any of their code running there.
- A strategy can be read, compared, shown to the coach, and one day written out as Pine from the same document.
- A test and the replay can differ in fills: the test takes the quote that stood when the next candle opened, for the whole size; the simulator the quote when the order arrives.
