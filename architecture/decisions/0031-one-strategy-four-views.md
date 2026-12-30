# ADR-0031: One strategy, four views

- **Status:** Accepted (owner, 2026-12-30: "all playbook, etc must reflect the same strategy at all times and the sketch should be auto updated to match")
- **Date:** 2026-12-30
- **Elements:** comp.strategies, comp.coach

## Context

Since 0.33.0 (ADR-0030) the editor kept two strategies in one: rules, and a playbook with its drawing. The mode in front was what ran. When the coach wrote rules, the Sketch, Playbook and Form still showed an older idea, and a person could test one thing while looking at another. That a script stopped following its drawing once it was changed by hand was the same fault on a smaller scale.

## Decision

- **There is one strategy.** Rules, Sketch, Playbook and Form are views of it. What is changed in one of them, or by the coach, is changed in all. Switching changes nothing.
- **Every set of rules is a playbook too** (`same.ts`), exactly: the same trades on the same candles. The language got the words that were missing for that: something remembered by name, *holding*, *in a row*, *within so much of*, *N ago*, bands and MACD of other lengths, a warm-up.
- **Not every playbook is rules.** Stages that follow one another, looseness and stops at a pattern have no place among rules. The Rules tab then says which part it is, and points to the other three. A built-in with a tolerance is only its own code; it is offered without the tolerance.
- **The drawing follows the script** (`draw.ts`). Every line that happens on the day has its mark where the script itself does it: the trades of that day, else where the setup was complete, else the first way out that comes. Such marks are the platform's (`auto`), look the same, and are no change to save or undo. A mark a person drew stays where they drew it while its line is still in the script. Without a drawing, the latest stored day on which all of it happens is opened.
- **The script follows the drawing, a line at a time.** A mark that is changed, added or taken away changes its own line and no other; remarks, stops and times stay. Only while a script is nothing but its drawing is it written from the drawing as a whole.
- **One moment is one mark.** With *turn round*, what is sold because of the very thing that opens the short is "sell and short", and both lines change with it.
- **Nothing is lost.** Undo brings back the whole strategy. Marks whose lines are gone are listed under the chart to be put back. What was kept in strategies saved before 0.37.0 is offered ("Use it instead"), and what it replaces is kept in its place.
- **The coach** is always told the one script and the drawing. In the editor it writes playbooks; the marks move by themselves.

## Consequences

- The way a strategy is kept (`rules`, `playbook` or `builtin`) is where it was last changed, not a mode. Versions that were saved are not touched.
- Changing a playbook on the Rules tab writes it anew as rules: remarks (`#`) are lost there, and Undo brings them back.
- This takes the place of "Modes, side by side" in ADR-0030. Code, when it comes, is a fifth view only where it can be said as a playbook; else it is a strategy of its own, like a built-in with a tolerance.

## Proven

`tests/strategy-same.test.ts`: every built-in, and 150 sets of rules put together at random, trade the same as rules, as a playbook, and as rules again; any example or built-in script on any day is drawn, drawn again unchanged, and read back as it was; the owner's chain (buy the hit, turn short after a walk of four, cover at the middle) in all four views, changed in each of them. 400 random drawings on his RGTI candles are found, or not, exactly as before.
