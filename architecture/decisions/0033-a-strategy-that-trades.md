# ADR-0033: A strategy that trades an account

- **Status:** Accepted, not built (owner, 2026-12-31: "can enable ordering with explicit permission and give the user the ability to set stop loss level for safety -- also user must be able to 'pause' and 'unpause' as well as stop"). The owner has answered both open questions, below. Until it is built, nothing changes: the order engine refuses an order from Trade Agent on any account but `sim` (403).
- **Date:** 2026-12-31
- **Elements:** svc.order-engine, svc.master, app.trader, comp.strategies, comp.record

## Context

Since 0.25.0 no strategy could reach a broker account, by a rule in the order engine. The owner now wants a person to be able to let one of their own strategies order in Live Trader, by their explicit permission, with a stop loss they set, and with pause, unpause and stop.

What is there: the order engine is the only holder of broker keys, accounts are paper or live, and a member's cell takes live orders only if the owner's policy says so. What is not there: the engine sends market and limit orders only. **There is no stop order at the broker yet**, and a stop that only this platform watches is gone when the platform is.

## Proposal

**Permission is a thing with limits, not a switch.** To *arm* a strategy a person confirms, on one screen in Live Trader: the strategy **and its version**, one symbol, one account, the shares an entry and at most, **the stop loss** (required: a price distance or dollars a trade), the most to lose in the day, and until when (that day's 15:55 at the latest). The order engine keeps it and checks every order against it; an order that names no permission, or steps outside it, is refused there and not in the page. On a live account it also asks for the person's 2-step code. It ends by itself at the end of the day, when a limit is reached, or when the strategy is saved as another version. Nobody else can arm it, the coach included.

**The stop stands at the broker.** As soon as an entry is filled, a stop order for the filled shares is sent, at the person's level or the script's, whichever is nearer. If the broker does not take it, the position is closed at once and the strategy pauses. A stop order limits a loss; it does not promise a price, and it does nothing outside the regular session.

**It runs in the person's cell, not in the page.** A closed laptop must not leave a position with nobody deciding. The same interpreter decides on the same finished candles as in a test.

**Pause, unpause, stop:**

| | New entries | A position that is open |
|---|---|---|
| **Pause** | none | the script takes its hands off: its own way out does not work either. The stop stays at the broker, and the person flattens or gets out by hand |
| **Unpause** | from the next signal; one that came meanwhile is not made up for | the script looks after it again, from the next finished candle; if the person has closed it, there is none |
| **Stop** | none; the permission is over | asked at the click: *close it now*, or *leave it to me* with its stop standing |

**It pauses by itself,** and says why, when: candles are late or missing, the broker is not connected, an order is refused, the broker's position is not the one it knows, or the services were restarted.

**Everything is in the record:** the permission as it was given, each decision, order and fill with strategy and version, each pause and who made it.

## In what order

1. **Stop loss and take profit as broker orders,** for the person's own orders in Live Trader and on the simulator. It is on the owner's list already (P4), and nothing here is safe without it.
2. **Show** a strategy's stages in Live Trader (ADR-0032), with no orders.
3. **Arm on a paper account,** all of the above. What it did stands beside what the test says it would have done on the same day.
4. **Arm on a live account,** the owner's own first. For members only after the legal review that selling waits for (ADR-0029): running automated strategies for others may be regulated.

## What does not change

Trade Agent and the Tutor stay on the simulator: arming is only in Live Trader. The community reaches no order engine. The coach gives no calls, and cannot arm, pause or change a limit.

## Answered by the owner (2026-12-31)

1. Pause: the script's own way out does **not** go on working; the person can flatten or get out by hand. So a paused position has only its stop at the broker, and the screen says so for as long as it is paused.
2. Paper first, then live when he says so: **always**. Arming on a live account is offered only for a strategy version that has been armed on paper.
