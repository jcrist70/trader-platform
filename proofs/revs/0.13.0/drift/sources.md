# Code drift: Trader v01, tradeTutor v01, tradeAgent v01

Generated 2026-12-22T17:17:25.251Z by `pnpm drift sources` (ADR-0017). The repos were only read.

| App | Commit | Uncommitted files |
|---|---|---|
| Trader v01 | 936b68d 2026-10-16 | 2 |
| tradeTutor v01 | a643a85 2026-10-12 | 0 |
| tradeAgent v01 | 9212f86 2026-08-12 | 0 |

**44 modules exist in more than one place: 23 have drifted apart, 19 differ only in formatting or import spelling, 2 are identical.**

Each copy is compared with the reference copy (Trader's where it has one, else the tutor's). A percentage is the share of lines the two copies have in common, ignoring whitespace, blank lines, quote style and `.js` on imports; the line count is lines added plus removed. `same code` means only those or the import lines differ (each app names its own packages, such as `@tt/shared` and `@ta/shared`). Within one app, a second copy (a package and the app beside it) is compared with the same reference.

| Module | Trader v01 | tradeTutor v01 | tradeAgent v01 | State |
|---|---|---|---|---|
| `CandleChart.tsx` | ref (3254) | **11%** (3564 lines)<br>**4%** (3172 lines) | **6%** (3428 lines)<br>**4%** (3206 lines) | drifted |
| `ports.ts` | ref (122) | **9%** (214 lines) | **11%** (194 lines) | drifted |
| `indicators.ts` | · | ref (345) | **86%** (78 lines)<br>**10%** (383 lines) | drifted |
| `bracket engine` | ref (712) | **19%** (1336 lines) | · | drifted |
| `order engine` | ref (953) | **22%** (1109 lines) | **21%** (1148 lines) | drifted |
| `exitPriceDraft.ts` | ref (127) | **23%** (101 lines) | · | drifted |
| `MemoryLedger.ts` | · | ref (269) | **28%** (232 lines) | drifted |
| `indicatorConfig.ts` | · | ref (220) | **39%** (165 lines) | drifted |
| `deskRuntime.ts` | · | ref (253) | **44%** (375 lines) | drifted |
| `paneIndicators.ts` | · | ref (616) | **46%** (411 lines) | drifted |
| `IndicatorPanel.tsx` | · | ref (240) | **50%** (157 lines) | drifted |
| `HistoricOrderAdapter.ts` | · | ref (484) | **57%** (275 lines) | drifted |
| `BarClockAlertPanel.tsx` | ref (380) | **60%** (225 lines) | · | drifted |
| `entryLines.ts` | ref (60) | **66%** (36 lines) | · | drifted |
| `bracketTargets.ts` | ref (159) | **70%** (94 lines) | · | drifted |
| `tradeSign.ts` | ref (98) | **76%** (39 lines) | · | drifted |
| `PlaybackController.ts` | · | ref (262) | **78%** (83 lines) | drifted |
| `barClockChime.ts` | ref (82) | **80%** (31 lines) | · | drifted |
| `sessionAssist.ts` | ref (854) | **91%** (144 lines) | · | drifted |
| `barClockAlertModel.ts` | ref (147) | **91%** (22 lines) | · | drifted |
| `SessionAssistHud.tsx` | ref (139) | **95%** (13 lines) | · | drifted |
| `BarReplayer.ts` | · | ref (391) | **95%** (31 lines) | drifted |
| `fvgChartOverlay.ts` | ref (166) | **99%** (2 lines) | · | drifted |
| `alpacaBars.ts` | · | ref (191) | same code | same code |
| `alpacaTrades.ts` | · | ref (125) | same code | same code |
| `candlePatternGeom.ts` | ref (199) | same code | · | same code |
| `candlePatternsGroww.ts` | ref (383) | same code | · | same code |
| `candlePatternsIg.ts` | ref (206) | same code | · | same code |
| `candleReversal.ts` | ref (282) | same code | · | same code |
| `footprint.ts` | · | ref (82) | same code | same code |
| `FootprintHud.tsx` | · | ref (67) | same code | same code |
| `historicQuote.ts` | · | ref (41) | same code | same code |
| `HistoricQuoteSource.ts` | · | ref (49) | same code | same code |
| `HistoricSessionClock.ts` | · | ref (9) | same code | same code |
| `hmmEnhanced.ts` | ref (575) | same code | · | same code |
| `hmmRegimeFilter.ts` | ref (250) | same code | · | same code |
| `hotStore.ts` | · | ref (39) | same code | same code |
| `indicatorRuntime.ts` | · | ref (158) | same code | same code |
| `minutePath.ts` | · | ref (55) | same code | same code |
| `mtfFvg.ts` | ref (410) | same code | · | same code |
| `structuredLog.ts` | · | ref (25) | same code | same code |
| `tradeTicks.ts` | · | ref (105) | same code | same code |
| `openPositionMath.ts` | · | ref (36) | identical | identical |
| `sessionAssistPrior.ts` | ref (221) | identical | · | identical |

## Where each copy lives

- `CandleChart.tsx`: trader `src/renderer/ui/CandleChart.tsx` (cc998dccf86a), tutor `src/renderer/src/CandleChart.tsx` (bad48a35dba0), tutor `packages/chart-desk/src/CandleChart.tsx` (7fb7cc23bed0), agent `src/renderer/src/CandleChart.tsx` (9e2f2ae6350b), agent `packages/chart-desk/src/CandleChart.tsx` (53f352dfa2a2)
- `ports.ts`: trader `src/main/engine/ports.ts` (466cdad56c6b), tutor `packages/fill-engine/src/ports.ts` (6a3ce1efcfdd), agent `packages/fill-engine/src/ports.ts` (76e10084ce13)
- `indicators.ts`: tutor `src/renderer/src/indicators.ts` (16c46095ffe8), agent `src/renderer/src/indicators.ts` (08f2ce5963ec), agent `packages/strategies/src/indicators.ts` (8282a18a6b47)
- `bracket engine`: trader `src/main/engine/bracketOrderEngine.ts` (36280f6c9b8e), tutor `packages/fill-engine/src/BracketFillEngine.ts` (c6a203ca0fc3)
- `order engine`: trader `src/main/engine/orderEngine.ts` (58f091b8732d), tutor `packages/fill-engine/src/FillEngineCore.ts` (0e9bf9faba78), agent `packages/fill-engine/src/FillEngineCore.ts` (1373804f22c3)
- `exitPriceDraft.ts`: trader `src/renderer/ui/exitPriceDraft.ts` (0ded6051036c), tutor `src/renderer/src/exitPriceDraft.ts` (6e34ef43560c)
- `MemoryLedger.ts`: tutor `packages/ledger/src/MemoryLedger.ts` (41ede170c94f), agent `packages/ledger/src/MemoryLedger.ts` (f46a72332b63)
- `indicatorConfig.ts`: tutor `src/renderer/src/indicatorConfig.ts` (138c98300bbf), agent `src/renderer/src/indicatorConfig.ts` (b96684659a45)
- `deskRuntime.ts`: tutor `src/main/deskRuntime.ts` (091d3f004719), agent `src/main/deskRuntime.ts` (51cdfebdbbee)
- `paneIndicators.ts`: tutor `src/renderer/src/paneIndicators.ts` (4c71e293603c), agent `src/renderer/src/paneIndicators.ts` (6073805e9124)
- `IndicatorPanel.tsx`: tutor `src/renderer/src/IndicatorPanel.tsx` (3ab84fc51360), agent `src/renderer/src/IndicatorPanel.tsx` (5f402bb930b6)
- `HistoricOrderAdapter.ts`: tutor `packages/adapter-historic/src/HistoricOrderAdapter.ts` (422c6f0a4d09), agent `packages/adapter-historic/src/HistoricOrderAdapter.ts` (cd923ab002a7)
- `BarClockAlertPanel.tsx`: trader `src/renderer/ui/BarClockAlertPanel.tsx` (872b040ccee2), tutor `src/renderer/src/BarClockAlertPanel.tsx` (1e40c0533ae2)
- `entryLines.ts`: trader `src/renderer/ui/entryLines.ts` (fd7c19d0f7c8), tutor `src/renderer/src/entryLines.ts` (dc820563e771)
- `bracketTargets.ts`: trader `src/main/engine/bracketTargets.ts` (3dbfd5ba0478), tutor `packages/fill-engine/src/bracketTargets.ts` (891601ea8857)
- `tradeSign.ts`: trader `src/shared/tradeSign.ts` (dd297b2ea563), tutor `packages/market-replay/src/tradeSign.ts` (86d96ffcdd97)
- `PlaybackController.ts`: tutor `packages/market-replay/src/PlaybackController.ts` (00d9712e2b49), agent `packages/market-replay/src/PlaybackController.ts` (2650c84ea06b)
- `barClockChime.ts`: trader `src/renderer/barClockChime.ts` (2e603dbda3a8), tutor `src/renderer/src/barClockChime.ts` (93be7f2d1ac1)
- `sessionAssist.ts`: trader `src/renderer/ui/sessionAssist.ts` (33e706afd777), tutor `src/renderer/src/sessionAssist.ts` (83fbde0e4d7c)
- `barClockAlertModel.ts`: trader `src/renderer/barClockAlertModel.ts` (87a9f4d9ab00), tutor `src/renderer/src/barClockAlertModel.ts` (7c1cdecc7af0)
- `SessionAssistHud.tsx`: trader `src/renderer/ui/SessionAssistHud.tsx` (954316d4eb3a), tutor `src/renderer/src/SessionAssistHud.tsx` (118cb83e567f)
- `BarReplayer.ts`: tutor `packages/market-replay/src/BarReplayer.ts` (77f7d147bc70), agent `packages/market-replay/src/BarReplayer.ts` (d529914fa472)
- `fvgChartOverlay.ts`: trader `src/renderer/ui/fvgChartOverlay.ts` (2cfbebd140f1), tutor `src/renderer/src/fvgChartOverlay.ts` (66d1530a32a4)
- `alpacaBars.ts`: tutor `packages/market-replay/src/alpacaBars.ts` (8d7c5712ca90), agent `packages/market-replay/src/alpacaBars.ts` (05ac277bbece)
- `alpacaTrades.ts`: tutor `packages/market-replay/src/alpacaTrades.ts` (4b4972f2bef3), agent `packages/market-replay/src/alpacaTrades.ts` (aced533b7352)
- `candlePatternGeom.ts`: trader `src/renderer/ui/candlePatternGeom.ts` (bf809bd8103f), tutor `src/renderer/src/candlePatternGeom.ts` (e04fb6ff77d7)
- `candlePatternsGroww.ts`: trader `src/renderer/ui/candlePatternsGroww.ts` (aa8481a051b5), tutor `src/renderer/src/candlePatternsGroww.ts` (70b9e344d2ea)
- `candlePatternsIg.ts`: trader `src/renderer/ui/candlePatternsIg.ts` (6106f1da76f1), tutor `src/renderer/src/candlePatternsIg.ts` (e6a8863ae9e8)
- `candleReversal.ts`: trader `src/renderer/ui/candleReversal.ts` (33975e9b52d0), tutor `src/renderer/src/candleReversal.ts` (6d3ed1afb5dd)
- `footprint.ts`: tutor `packages/market-replay/src/footprint.ts` (eae0f56af052), agent `packages/market-replay/src/footprint.ts` (dd338983790f)
- `FootprintHud.tsx`: tutor `src/renderer/src/FootprintHud.tsx` (bf8a617f1362), agent `src/renderer/src/FootprintHud.tsx` (c403a9d186fe)
- `historicQuote.ts`: tutor `packages/adapter-historic/src/historicQuote.ts` (1d767aa72528), agent `packages/adapter-historic/src/historicQuote.ts` (c9b6a22c0c6f)
- `HistoricQuoteSource.ts`: tutor `packages/adapter-historic/src/HistoricQuoteSource.ts` (37bd0c867993), agent `packages/adapter-historic/src/HistoricQuoteSource.ts` (8c6e9cbfb29b)
- `HistoricSessionClock.ts`: tutor `packages/adapter-historic/src/HistoricSessionClock.ts` (04a05687ff53), agent `packages/adapter-historic/src/HistoricSessionClock.ts` (9a6a93493174)
- `hmmEnhanced.ts`: trader `src/renderer/ui/hmmEnhanced.ts` (94d89f291042), tutor `src/renderer/src/hmmEnhanced.ts` (444e2ea62421)
- `hmmRegimeFilter.ts`: trader `src/renderer/ui/hmmRegimeFilter.ts` (3ab00f3d5bb7), tutor `src/renderer/src/hmmRegimeFilter.ts` (d568c3d5404c)
- `hotStore.ts`: tutor `src/renderer/src/hotStore.ts` (18a81f4d3bbb), agent `src/renderer/src/hotStore.ts` (2036917dbdbb)
- `indicatorRuntime.ts`: tutor `src/renderer/src/indicatorRuntime.ts` (a244fe6096fd), agent `src/renderer/src/indicatorRuntime.ts` (a8a2d4c7b7bd)
- `minutePath.ts`: tutor `packages/market-replay/src/minutePath.ts` (80e803154dea), agent `packages/market-replay/src/minutePath.ts` (2fc6f5b6fb38)
- `mtfFvg.ts`: trader `src/renderer/ui/mtfFvg.ts` (49d4af015a45), tutor `src/renderer/src/mtfFvg.ts` (9b4e5d8f1b88)
- `structuredLog.ts`: tutor `src/main/structuredLog.ts` (b62157286fa1), agent `src/main/structuredLog.ts` (7e63299abcb3)
- `tradeTicks.ts`: tutor `packages/market-replay/src/tradeTicks.ts` (d7e96920845f), agent `packages/market-replay/src/tradeTicks.ts` (0d7f71175419)
- `openPositionMath.ts`: tutor `src/renderer/src/openPositionMath.ts` (4108f4953188), agent `src/renderer/src/openPositionMath.ts` (4108f4953188)
- `sessionAssistPrior.ts`: trader `src/renderer/ui/sessionAssistPrior.ts` (1efb8affbdc2), tutor `src/renderer/src/sessionAssistPrior.ts` (1efb8affbdc2)
