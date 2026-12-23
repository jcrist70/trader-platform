# Trader v01 features under review

Trader's screens on the platform start from the plain path that works: Long and Short send a limit at the price on the button, Sell, Cover and Flatten close the lot at market, through the order engine's own order path (0.15.1). Owner, 2026-12-22: "what we have is working much better than the original trader! Remove the IMM buttons, and the extra features … catalog these so we can work through them one at a time to decide to re-add or not, but with better ui/ux."

Each item below is decided on its own: **re-add** (redesigned, as an order-engine rule where it touches orders, with a test and a drift scenario), **leave out**, or **later**. Nothing is re-added without a decision recorded here. The v01 code is read from `~/Downloads/CURSOR-2026/TRADER-v01` at the commit in `SOURCE.json`; it is never changed.

| # | Feature | State on the platform | Decision |
|---|---|---|---|
| 1 | IMM (immediate) buttons | Removed (0.15.2) | open |
| 2 | Smart entry (A/B) with sample window | Removed (0.15.2) | open |
| 3 | 1¢ advantage (entries and exits) | Removed (0.15.2) | open |
| 4 | Stop loss / take profit on entry (bracket) | Removed (0.15.2) | Shelved (owner, 0.16.7, with the tutor's) |
| 5 | Arm exit (1) and (2), and stamping an exit on the chart | Removed (0.15.2) | Shelved (owner, 0.16.7, with the tutor's) |
| 6 | Tol: refuse an entry when the price has moved past it | Field shown, not applied | Shelved (owner, 0.16.7, with the tutor's) |
| 7 | Tolerance watch: cancel a resting entry when the touch moves past Tol | Not applied | open |
| 8 | Pricing off the latest streamed quote, with quote-age limits | Not applied (the button's price is used) | open |
| 9 | Exit clamped to what the broker holds | Not applied | open |
| 10 | Double-exit block | Partly: the order engine refuses a second exit on a lot with a working exit | open |
| 11 | Ledger buttons: Add Row, Sync Alpaca, Export, Export Fills, Import, Clear | Export and Export Fills work (0.15.3); the others and per-row Edit / × removed (0.15.3) | Export, Export Fills: kept (owner, 0.15.3). The rest: open |

## 1. IMM (immediate) buttons

- **v01:** a narrow IMM button beside Long and beside Short. It sends at the exact bid or ask at the click, with that quote's exchange timestamp, skipping the sample window and the re-price. Tol is not checked before sending, only by the tolerance watch afterwards. (`src/renderer/ui/Controls.tsx`, `src/main/engine/entryPricing.ts` `resolveImmediateEntryLimit`)
- **Why it existed:** the regular Long and Short could be slowed or refused by smart entry and by the re-price; IMM was the way around them.
- **Now:** Long and Short already send at the price on the button, which is what IMM did. With smart entry gone, IMM and Long are the same order.
- **To decide:** leave out, unless smart entry (2) comes back as the default, in which case one button and a modifier key could replace the second pair of buttons.

## 2. Smart entry (A/B) with sample window

- **v01:** after the click, it watches quotes for a sample window (ms) and takes the most favorable touch seen. If the touch has moved against you, it sends at the touch only while within click ± Tol, otherwise it refuses. (`entryPricing.ts` `resolveEntryLimit`)
- **Cost:** the order leaves later by the length of the window.
- **To decide:** is there evidence it improved fills? The platform's record (R1) and the drift scenarios can compare sample-window entries with immediate ones on recorded sessions before it is re-added.
- **UX if re-added:** a single setting with its effect stated in plain words ("wait up to 200 ms for a better price"), not an A/B tray.

## 3. 1¢ advantage (entries and exits)

- **v01:** rests the order one tick better than the touch (a long at ask − 1¢, a sell at bid + 1¢). If it is unfilled after the timeout (default 250 ms), it cancels and resends at the touch. Day orders only. (`advantagePricing.ts`, `orderEngine.ts` `handleAdvantageFallback`, `resubmitEntryAtTouch`, `resubmitExitAtTouch`)
- **Risk:** a cancel and resend is two broker round trips at the moment the price is moving, and the cancel can race a fill.
- **To decide:** measure, from the record, how often the improved price filled and what it saved against the fills it missed.

## 4. Stop loss / take profit on entry (bracket)

- **v01:** a separate order path that sends Alpaca's bracket/OTO order. Stop and target are given as an absolute price or as a delta from the entry limit. Day orders only, so Full only is not allowed with it. (`bracketOrderEngine.ts`, `bracketTargets.ts`, `bracketOrderTracker.ts`)
- **Interaction with the platform:** broker-held stop and target orders become exits of the order engine's lots, so the lots must link them, and reconciliation must expect them.
- **UX if re-added:** draw the stop and target as lines on the chart before sending, and drag them to adjust.

## 5. Arm exit (1) and (2), and stamping an exit on the chart

- **v01:** two exit-price fields. Each is filled by typing or by ⌥/Shift-clicking the chart, which turns on an "EXIT line" mode that blocks pan and zoom until Esc or Arm. Arm attaches one resting exit for the whole position on that symbol. A price below the bid (long) makes it a stop, otherwise it is a target. (`Controls.tsx`, `exitPriceDraft.ts`, `CandleChart.tsx` `stampExitAtY`, `bracketOrderEngine.ts` `attachToOpen`)
- **On the platform:** stamping is off, so ⌥/Shift-clicks are plain chart clicks. The exit-line code is still in the chart, but unused.
- **UX if re-added:** a stop or target line dragged directly on the chart from the position's entry line, with no modes and no second slot.

## 6. Tol: refuse an entry when the price has moved past it

- **v01:** the worst acceptable price is ask + Tol for a long and bid − Tol for a short. Tol is never finer than one tick. A favorable move is always taken. If the touch at send time is past the bound, the order is refused before it reaches the broker. (`tolerance.ts`, `entryPricing.ts`)
- **Now:** the field is shown, but the limit is the button's price, so a long never pays more than that price anyway. Tol would only matter if entries were sent above the click price to make them more likely to fill.
- **To decide:** keep Tol as "how far past the button price I'll pay", or remove the field.

## 7. Tolerance watch

- **v01:** while an entry rests, every quote is checked. If the touch moves past the bound, the order is cancelled. (`orderTracker.ts` `checkTolForActiveOrders`)
- **Now:** a resting entry stays until it fills or you cancel it (Full only is fill-or-kill, so it never rests).
- **To decide:** cancel on adverse move, or after a time, or neither.

## 8. Pricing off the latest streamed quote, with quote-age limits

- **v01:** the limit is the freshest streamed touch, used only if it is younger than an age limit (relaxed in the opening minutes), otherwise a REST quote is fetched. Each order logs which regime priced it. (`quoteSource.ts`)
- **Now:** the price is the one on the button at the click, from the master's stream.
- **To decide:** whether to refuse when the quote on screen is stale, and how stale is too stale, using the recorded quote gaps.

## 9. Exit clamped to what the broker holds

- **v01:** before an exit, it reads the broker's position and never sends more than is held, so an exit cannot cross through flat into the opposite side. This came after a second cover opened a long of 1000 (RECOVER-100126). (`orderEngine.ts` `availableToClose`)
- **Now:** the order engine exits a lot whole, from its lots, which are reconciled with the broker. It does not re-read the broker's position just before sending.
- **To decide:** add the pre-send position check to the order engine's exit path. This is likely a re-add; it is a safety rule.

## 10. Double-exit block

- **v01:** a second exit for a row with an exit in flight is refused, reserved before any wait so a fast double click cannot get two through (`orderEngine.ts` `placeExit`, `exitInFlightRowIds`).
- **Now:** the order engine refuses a second exit on a lot that has a working exit. The exit is registered on the lot before the order goes to the broker, with nothing waited on between the check and the registration, so a double click cannot get two through either. Flatten while an exit is working reports that lot as failed and continues with the rest.
- **To decide:** confirm this is enough, or also block in the screen while an exit is in flight.

## 11. Ledger buttons

- **v01:** Add Row, Sync Alpaca, Export, Export Fills, Import and Clear edit or export Trader's own ledger file.
- **Now:** the ledger is the order engine's lots and pairs, kept from the broker's fills, and each button says so. The record (R1) holds every decision and fill.
- **Decided (owner, 0.15.3: "ledger needs to compress further … add export"):** Export (the ledger in v01's JSON format) and Export Fills (today's executions from the record, in v01's CSV columns, with click price and edge on entries and P/L on closing exits) are kept and work. Add Row, Sync Alpaca, Import, Clear and per-row Edit / × are removed; editing would let the ledger disagree with the broker.
- **Still open:** whether any of the removed buttons comes back in another form (for example, a manual note on a pair in the record).
