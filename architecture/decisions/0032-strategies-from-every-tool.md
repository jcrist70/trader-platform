# ADR-0032: Strategies from every tool

- **Status:** Proposed (owner, 2026-12-31: "start thinking about how to connect Tutor, Trader, Stats and Agent so that strategies can be developed from any of the tools/charts/coaches"). Nothing here is built, except that a strategy's chat follows it (0.38.0).
- **Date:** 2026-12-31
- **Elements:** comp.strategies, comp.coach, app.agent

## Context

An idea begins where a person sees it: in a trade in the Tutor, a morning in Live Trader, a row in Trade Stats, a chat. Only Trade Agent can turn it into a strategy today. What is shared already:

- **The strategies,** in the person's own cell (`/v1/strategies`), within reach of every tool's page. The Tutor's coach can save a draft there.
- **The language and the reading of marks** (`read.ts`): what was true of these candles, in words. It does not care who made the mark.
- **The record:** every fill names its screen, and the strategy and version when an agent sent it.
- **The stored days,** the live ones too once they are over.
- **The coach,** one across the community, the Tutor and Trade Agent; not in Live Trader or Stats.

What is missing is one thing to hold on to between them, and a door to it in each.

## Proposal

**The strategy is the thread.** It holds its versions, its tests, its chats (0.38.0), and its **examples**. Every tool gets the same three doors to it:

1. **Capture:** from what is in front of you into a strategy, new or one you have.
2. **Show:** a strategy on the chart in front of you, where it does what it does.
3. **Ask:** the coach, about this strategy, with this screen.

**Examples are the new part.** A strategy has one drawing today. It would have many: a symbol, a day, marks, where it came from (drawn, a Tutor trade, a Live Trader trade, a row in Stats), and *yes, this is it* or *no, this is not*. No market data is kept, as now. A fill is a mark already: your entry and exit candles become *in* and *out*, and the reader offers what was true there. With several, the editor and the coach say which the script finds, which it misses, and what the yeses share that the noes do not. That is how a strategy becomes what is meant instead of one day's exact shape. What they share is picked and counted on different days, as in Find, and shown with how few there are.

| Tool | Capture | Show | Ask |
|---|---|---|---|
| **Tutor** | *Make a strategy of this* on a ledger trade, or on candles picked on the chart | The script's stages during the replay, up to the replay's clock and never past it | Has it; it would know the strategy that is open |
| **Live Trader** | The same on your own closed trades, once the day is stored | Display only, never an order (open question 1) | New |
| **Trade Stats** | From one trade, or from a selection ("my winners before 10:00") as examples | Your trades beside the script's on the same days: taken, missed, not in the plan | New |
| **Trend Stats** | A finding's words as a line to try, with whether it held up | How often the script's own lines happen, against any moment | New |
| **Trade Agent** | As now | As now | As now |

**One editor.** The editor becomes a page that the other tools frame, as they do the coach: one set of code, the same in each.

## What does not change

- Trade Agent and the Tutor are never live. A strategy sends no order to a broker account from any tool.
- The community reaches no market data, no cell and no order engine: the page looks and carries, as in ADR-0030.
- The coach gives no calls and claims no edge. Nothing shows a replay what comes after its clock.

## In what order

1. **The Tutor:** capture from a ledger trade or picked candles, the editor framed, the coach on the open strategy. Most of the use for the least new code.
2. **Examples:** many a strategy, yes and no, checked against every version.
3. **Stats:** capture from trades, and yours beside the script's.
4. **Live Trader:** capture after the close, then show, if wanted.

## Open questions, for the owner

1. May a strategy's stages be shown live in Live Trader, as display only? It would be his own script speaking, not the coach, and it would still be seen at the moment of deciding.
2. Start with the Tutor?
