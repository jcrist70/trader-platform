## [0.7.2] — 2026-12-21 — restart double count fixed; desk fits narrower windows

### Fixes

- **A restart counted a finished order a second time.** The day cleanup forgot any finished order that no open lot named, such as a cover that closed an imported short. The next check with Alpaca then took that order for new and opened a phantom lot. 0.7.1 showed this as a long 100 @ 12.83 that did not exist. Finished orders are now kept for their whole day, and orders are also matched by Alpaca's order id. A test reproduces the restart and fails without the fix.
- **The desk broke on windows narrower than about 1440 px:** the bottom tables pushed the chart over the order ticket. Columns now shrink instead, and the side columns narrow on smaller windows.
- **Open orders moved to the right column**, under the order ticket. Lots and Trades today share the bottom. Lots drops its Last column (the quote bar shows it; hover a lot's P/L to see it), and Trades shows symbol and side in one cell.
