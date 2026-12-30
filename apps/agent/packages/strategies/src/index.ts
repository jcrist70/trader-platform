/**
 * Strategy catalog — aggressive → conservative for Historic agent desk.
 * Aggressive entries trade into tape (always-in / band fades / RSI2 / MACD hist).
 */

import type { RiskMandate, Strategy, StrategyCatalogItem, StrategyParams } from "@ta/shared";
import { createBbBoundaryStrategy } from "./bbBoundary.js";
import { createBbFadeStrategy } from "./bbFade.js";
import { createBbWalkStrategy } from "./bbWalk.js";
import { createBreakoutStrategy } from "./breakout.js";
import { createEmaCrossStrategy } from "./emaCross.js";
import { createJcBbStrategy } from "./jcBb.js";
import { createJcBb2Strategy } from "./jcBb2.js";
import { createJcBb3Strategy } from "./jcBb3.js";
import { createMacdHistStrategy } from "./macdHist.js";
import { createPriceEmaStrategy } from "./priceEma.js";
import { createRsi2Strategy } from "./rsi2.js";
import { createRsiMeanRevertStrategy } from "./rsiMeanRevert.js";

export type StrategyBundle = {
  meta: StrategyCatalogItem;
  strategy: Strategy;
};

function mandate(partial: Omit<RiskMandate, "instruments"> & { instruments?: string[] }): RiskMandate {
  return {
    instruments: partial.instruments ?? [],
    maxPositionShares: partial.maxPositionShares,
    maxOrderQty: partial.maxOrderQty,
    maxDailyLossUsd: partial.maxDailyLossUsd,
  };
}

function inferWarmup(params: StrategyParams): number {
  if (typeof params.warmupBars === "number") return Math.max(1, Number(params.warmupBars));
  if (params.slowPeriod != null) return Number(params.slowPeriod) + 2;
  if (params.period != null) return Number(params.period) + 2;
  if (params.emaPeriod != null) return Number(params.emaPeriod) + 2;
  if (params.lookback != null) return Number(params.lookback) + 2;
  if (params.rsiPeriod != null) return Number(params.rsiPeriod) + 3;
  if (params.slow != null) return Number(params.slow) + Number(params.signal ?? 9) + 2;
  return 20;
}

const STRATEGY_HELP: Record<string, string> = {
  "price-ema-3":
    "Always-in trend scalp.\nENTER LONG when close > EMA3 while flat.\nFLATTEN when close < EMA3.\nHigh turnover — for agent plumbing tests, not a quiet desk.",
  "scalp-ema-3-7":
    "Always-in EMA stack.\nLONG while EMA3 > EMA7.\nFLAT while EMA3 < EMA7.\nFaster than 5/8; more flips in chop.",
  "price-ema-5":
    "Always-in trend scalp.\nLONG while close > EMA5.\nFLAT while close < EMA5.\nSlightly slower than EMA3.",
  "jc-bb":
    "JC BB — outer-band fade on the chart BB(20, 2σ).\nENTRY: band CROSS, or (if tol>0) |close−band| ≤ BB boundary tol ($).\nSET TOL = 0 → CROSS ONLY (no proximity).\nSHORT on upper trigger · LONG on lower trigger · FLATTEN on BB mid cross.\nDoes not flip at the opposite band.",
  "jc-bb-2":
    "JC BB 2 — outer-band FLIP (not mid).\nTrigger on BB OUTER: HIGH pierces upper OR LOW pierces lower (wick).\nOR (tol>0) |HIGH−upper|≤tol / |LOW−lower|≤tol (wick proximity).\nOR close cross OR (tol>0) |close−band|≤tol.\nUPPER: SELL LONG (if long) + OPEN SHORT.\nLOWER: COVER SHORT (if short) + OPEN LONG.\nBB(20, 2σ) — matches chart overlay.",
  "jc-bb-3":
    "JC BB 3 — JC BB 2 outer flip + optional mid-walk.\nBase: same outer pierce / wick-tol / close flip as JC BB 2.\nmidWalk OFF (default): pure BB2 flip.\nmidWalk ON — LONG: mid→lower arms mid-exit; re-LONG @ lower; upper resets.\nmidWalk ON — SHORT: mid→upper arms mid-exit; re-SHORT @ upper; lower resets.\nBB(20, 2σ).",
  "bb-fade-10-1.5":
    "Classic band-to-band fade (your original rule).\nSHORT when close ≥ BB upper; exit/flip LONG when close ≤ BB lower.\nLONG when close ≤ BB lower; exit/flip SHORT when close ≥ BB upper.\nUses BB(10, 1.5σ). Does NOT exit at mid. Losses can still occur if bands collapse against an open trade.",
  "bb-fade-walk-10":
    "BB Fade, out at the middle, with the walk back.\nLONG when close ≤ BB lower · SHORT when close ≥ BB upper · OUT when a candle touches BB mid.\nThen it waits for the OPPOSITE band, except after a turn at the middle:\nturned away at mid → back at the band it came from → walking it for 3 candles → in again there.\nWalking = a wick at or past the band; one candle off it is allowed, two in a row, or one back at mid, end it. A close through mid cancels the turn.\nBB(10, 1.5σ), no stop. Copy and edit to change any of it.",
  "bb-boundary-tol-10":
    "Strict boundary fade.\nEnter/exit ONLY when |close − band| ≤ BB boundary tol ($).\nSHORT near upper → exit/flip near lower (and vice versa).\nInside the channel = HOLD. Set tol in the rail (0.02–0.2).",
  "bb-mid-exit-10":
    "Open at band (±tol), take profit at mid.\nSHORT near upper → FLATTEN when close crosses BB mid.\nLONG near lower → FLATTEN when close crosses BB mid.\nCan realize small losses if mid drifts through entry — use opposite-band fade if you want hold-to-far-band only.",
  "rsi2-extremes":
    "Connors-style RSI(2).\nLONG when RSI≤10; SHORT when RSI≥90.\nExit longs ~RSI≥50; exit shorts ~RSI≤50.\nAggressive mean-reversion both sides.",
  "scalp-ema-5-8":
    "Always-in EMA stack.\nLONG while EMA5 > EMA8; FLAT while EMA5 < EMA8.\nDefault aggressive stack after EMA3/7.",
  "breakout-5":
    "Donchian momentum.\nLONG when close breaks prior 5-bar high.\nFLATTEN when close breaks prior 5-bar low.\nLong-biased breakout (no short).",
  "macd-hist-always":
    "Always-in MACD histogram.\nLONG while hist > 0; SHORT while hist < 0.\nAligns with the MACD pane (12/26/9).",
  "bb-fade-20-2":
    "Same rules as BB Fade 10×1.5 but BB(20, 2σ) — matches the chart BB overlay.\nSHORT @ upper · LONG @ lower · flip at opposite band only (not mid).",
  "bb-boundary-tol":
    "Strict boundary fade on BB(20, 2σ).\nOnly acts within ±tol of upper/lower.\nSet BB boundary tol ($) in the strategy rail.",
  "bb-mid-exit":
    "BB(20, 2σ) open at band (±tol), exit at mid cross.\nShorter hold than opposite-band fade; mid target can be near entry.",
  "ema-cross-9-21":
    "Always-in EMA 9/21 (default agent).\nLONG while EMA9 > EMA21; FLAT while below.\nBalanced reference stack.",
  "ema-cross-12-26":
    "Always-in EMA 12/26 (MACD-length stack).\nLONG while fast > slow; FLAT while below.",
  "ema-rsi-gated":
    "Cross-only EMA 9/21 with RSI≤65 entry gate.\nFewer trades; skips chase entries when RSI is hot.",
  "ema-cross-20-50":
    "Cross-only EMA 20/50.\nSlower signals, smaller default size — conservative trend.",
  "rsi-mean-revert":
    "Long-only RSI(14) fade.\nEnter when RSI crosses up through 30; exit when RSI crosses up through 55.\nNo shorts.",
  "trend-ema-50-200":
    "Cross-only EMA 50/200.\nRare on 1m (long warmup). Tiny size — research harness only.",
};

function bundle(
  meta: Omit<StrategyCatalogItem, "defaultParams" | "mandate" | "version" | "help" | "defaultWarmupBars"> & {
    version?: string;
    help?: string;
    defaultWarmupBars?: number;
    defaultParams: StrategyParams;
    mandate: RiskMandate;
  },
  strategy: Strategy,
): StrategyBundle {
  const defaultWarmupBars = meta.defaultWarmupBars ?? inferWarmup(meta.defaultParams);
  return {
    meta: {
      id: meta.id,
      version: meta.version ?? strategy.version,
      label: meta.label,
      description: meta.description,
      help: meta.help ?? STRATEGY_HELP[meta.id] ?? meta.description,
      aggressiveness: meta.aggressiveness,
      rank: meta.rank,
      defaultWarmupBars,
      defaultParams: { ...meta.defaultParams, warmupBars: defaultWarmupBars },
      mandate: meta.mandate,
    },
    strategy,
  };
}

const priceEma3 = createPriceEmaStrategy({
  id: "price-ema-3",
  emaPeriod: 3,
  qty: 500,
  alwaysIn: true,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 4500 }),
});

const priceEma5 = createPriceEmaStrategy({
  id: "price-ema-5",
  emaPeriod: 5,
  qty: 500,
  alwaysIn: true,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 4000 }),
});

const scalpEma = createEmaCrossStrategy({
  id: "scalp-ema-5-8",
  fastPeriod: 5,
  slowPeriod: 8,
  qty: 500,
  entryMode: "stack",
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 4000 }),
});

const scalpEma37 = createEmaCrossStrategy({
  id: "scalp-ema-3-7",
  fastPeriod: 3,
  slowPeriod: 7,
  qty: 500,
  entryMode: "stack",
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 4500 }),
});

const jcBb = createJcBbStrategy({
  id: "jc-bb",
  period: 20,
  mult: 2,
  qty: 400,
  boundaryTolUsd: 0,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 3500 }),
});

/** Flip variant — leave JC BB untouched */
const jcBb2 = createJcBb2Strategy({
  id: "jc-bb-2",
  period: 20,
  mult: 2,
  qty: 400,
  boundaryTolUsd: 0,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 3500 }),
});

/** JC BB 3 = BB2 flip + LONG/SHORT mid→same-outer walk / mid-exit */
const jcBb3 = createJcBb3Strategy({
  id: "jc-bb-3",
  period: 20,
  mult: 2,
  qty: 400,
  boundaryTolUsd: 0,
  midWalk: false,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 3500 }),
});

const bbTight = createBbFadeStrategy({
  id: "bb-fade-10-1.5",
  period: 10,
  mult: 1.5,
  qty: 400,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 4000 }),
});

/** Platform 0.32.0: the fade, out at the middle, in again at the same band only after a walk along it */
const bbWalk = createBbWalkStrategy({
  id: "bb-fade-walk-10",
  period: 10,
  mult: 1.5,
  walk: 3,
  qty: 400,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 4000 }),
});

const bbClassic = createBbFadeStrategy({
  id: "bb-fade-20-2",
  period: 20,
  mult: 2,
  qty: 300,
  mandate: mandate({ maxPositionShares: 400, maxOrderQty: 400, maxDailyLossUsd: 3000 }),
});

const bbBoundaryOpp = createBbBoundaryStrategy({
  id: "bb-boundary-tol",
  period: 20,
  mult: 2,
  qty: 300,
  boundaryTolUsd: 0.05,
  exitMode: "opposite",
  mandate: mandate({ maxPositionShares: 400, maxOrderQty: 400, maxDailyLossUsd: 3000 }),
});

const bbBoundaryTight = createBbBoundaryStrategy({
  id: "bb-boundary-tol-10",
  period: 10,
  mult: 1.5,
  qty: 400,
  boundaryTolUsd: 0.05,
  exitMode: "opposite",
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 3500 }),
});

const bbMidExit = createBbBoundaryStrategy({
  id: "bb-mid-exit",
  period: 20,
  mult: 2,
  qty: 300,
  boundaryTolUsd: 0.05,
  exitMode: "mid",
  mandate: mandate({ maxPositionShares: 400, maxOrderQty: 400, maxDailyLossUsd: 3000 }),
});

const bbMidExitTight = createBbBoundaryStrategy({
  id: "bb-mid-exit-10",
  period: 10,
  mult: 1.5,
  qty: 400,
  boundaryTolUsd: 0.05,
  exitMode: "mid",
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 3500 }),
});

const rsi2 = createRsi2Strategy({
  id: "rsi2-extremes",
  rsiPeriod: 2,
  oversSold: 10,
  overBought: 90,
  longExit: 50,
  shortExit: 50,
  qty: 400,
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 3500 }),
});

const macdHist = createMacdHistStrategy({
  id: "macd-hist-always",
  fast: 12,
  slow: 26,
  signal: 9,
  qty: 350,
  mandate: mandate({ maxPositionShares: 400, maxOrderQty: 400, maxDailyLossUsd: 3000 }),
});

const breakoutFast = createBreakoutStrategy({
  id: "breakout-5",
  lookback: 5,
  qty: 350,
  mandate: mandate({ maxPositionShares: 400, maxOrderQty: 400, maxDailyLossUsd: 3500 }),
});

const ema921 = createEmaCrossStrategy({
  id: "ema-cross-9-21",
  fastPeriod: 9,
  slowPeriod: 21,
  qty: 200,
  entryMode: "stack",
  mandate: mandate({ maxPositionShares: 500, maxOrderQty: 500, maxDailyLossUsd: 2500 }),
});

const ema1226 = createEmaCrossStrategy({
  id: "ema-cross-12-26",
  fastPeriod: 12,
  slowPeriod: 26,
  qty: 150,
  entryMode: "stack",
  mandate: mandate({ maxPositionShares: 300, maxOrderQty: 300, maxDailyLossUsd: 2000 }),
});

const emaRsi = createEmaCrossStrategy({
  id: "ema-rsi-gated",
  fastPeriod: 9,
  slowPeriod: 21,
  qty: 100,
  entryMode: "cross",
  maxRsiEnter: 65,
  rsiPeriod: 14,
  mandate: mandate({ maxPositionShares: 200, maxOrderQty: 200, maxDailyLossUsd: 1500 }),
});

const ema2050 = createEmaCrossStrategy({
  id: "ema-cross-20-50",
  fastPeriod: 20,
  slowPeriod: 50,
  qty: 75,
  entryMode: "cross",
  mandate: mandate({ maxPositionShares: 150, maxOrderQty: 150, maxDailyLossUsd: 1200 }),
});

const rsiMr = createRsiMeanRevertStrategy({
  id: "rsi-mean-revert",
  rsiPeriod: 14,
  oversSold: 30,
  takeProfitRsi: 55,
  qty: 50,
  mandate: mandate({ maxPositionShares: 100, maxOrderQty: 100, maxDailyLossUsd: 800 }),
});

const ema50200 = createEmaCrossStrategy({
  id: "trend-ema-50-200",
  fastPeriod: 50,
  slowPeriod: 200,
  qty: 25,
  entryMode: "cross",
  mandate: mandate({ maxPositionShares: 50, maxOrderQty: 50, maxDailyLossUsd: 500 }),
});

/** Ordered aggressive (rank 1) → conservative. */
export const STRATEGY_CATALOG: StrategyBundle[] = [
  bundle(
    {
      id: "price-ema-3",
      label: "Price × EMA3 (always-in)",
      description: "Long while close>EMA3 · flatten while below — ultra-fast scalp",
      aggressiveness: "aggressive",
      rank: 1,
      defaultParams: { emaPeriod: 3, qty: 500, alwaysIn: true },
      mandate: priceEma3.mandate,
    },
    priceEma3,
  ),
  bundle(
    {
      id: "scalp-ema-3-7",
      label: "Scalp EMA 3/7 (always-in)",
      description: "Long while EMA3>EMA7 · short-stack flat — very high turnover",
      aggressiveness: "aggressive",
      rank: 2,
      defaultParams: { fastPeriod: 3, slowPeriod: 7, qty: 500, entryMode: "stack" },
      mandate: scalpEma37.mandate,
    },
    scalpEma37,
  ),
  bundle(
    {
      id: "price-ema-5",
      label: "Price × EMA5 (always-in)",
      description: "Long while close>EMA5 · flatten while close<EMA5",
      aggressiveness: "aggressive",
      rank: 3,
      defaultParams: { emaPeriod: 5, qty: 500, alwaysIn: true },
      mandate: priceEma5.mandate,
    },
    priceEma5,
  ),
  bundle(
    {
      id: "jc-bb",
      label: "JC BB",
      description:
        "BB(20,2) · enter on band CROSS or ±tol · tol=0 = cross-only · exit @ mid",
      aggressiveness: "aggressive",
      rank: 4,
      defaultParams: { period: 20, mult: 2, qty: 400, boundaryTolUsd: 0 },
      mandate: jcBb.mandate,
    },
    jcBb,
  ),
  bundle(
    {
      id: "jc-bb-2",
      label: "JC BB 2",
      description:
        "BB(20,2) · HIGH/LOW pierce outer BB (wick) · SELL LONG→SHORT · COVER SHORT→LONG",
      aggressiveness: "aggressive",
      rank: 5,
      defaultParams: { period: 20, mult: 2, qty: 400, boundaryTolUsd: 0 },
      mandate: jcBb2.mandate,
    },
    jcBb2,
  ),
  bundle(
    {
      id: "jc-bb-3",
      label: "JC BB 3",
      description:
        "BB(20,2) · BB2 flip · optional mid-walk (checkbox)",
      aggressiveness: "aggressive",
      rank: 6,
      defaultParams: { period: 20, mult: 2, qty: 400, boundaryTolUsd: 0, midWalk: false },
      mandate: jcBb3.mandate,
    },
    jcBb3,
  ),
  bundle(
    {
      id: "bb-fade-10-1.5",
      label: "BB Fade 10×1.5σ (L/S)",
      description: "SHORT @ BB high · LONG @ BB low · flip at opposite band — tight/aggressive",
      aggressiveness: "aggressive",
      rank: 7,
      defaultParams: { period: 10, mult: 1.5, qty: 400 },
      mandate: bbTight.mandate,
    },
    bbTight,
  ),
  bundle(
    {
      id: "bb-fade-walk-10",
      label: "BB Fade + Walk 10×1.5σ (L/S)",
      description: "Fade the outer bands, out at mid · turned away at mid and walking the same band for 3 candles → in again",
      aggressiveness: "aggressive",
      rank: 7,
      defaultParams: { period: 10, mult: 1.5, walk: 3, qty: 400 },
      mandate: bbWalk.mandate,
    },
    bbWalk,
  ),
  bundle(
    {
      id: "bb-boundary-tol-10",
      label: "BB Boundary ±tol 10×1.5 (L/S)",
      description: "Enter/exit ONLY within $tol of upper/lower · set BB boundary tol in rail",
      aggressiveness: "aggressive",
      rank: 8,
      defaultParams: { period: 10, mult: 1.5, qty: 400, boundaryTolUsd: 0.05, exitMode: "opposite" },
      mandate: bbBoundaryTight.mandate,
    },
    bbBoundaryTight,
  ),
  bundle(
    {
      id: "bb-mid-exit-10",
      label: "BB Mid-exit 10×1.5 (L/S)",
      description: "Open at band (±tol) · exit when close crosses BB mid · set tol in rail",
      aggressiveness: "aggressive",
      rank: 8,
      defaultParams: { period: 10, mult: 1.5, qty: 400, boundaryTolUsd: 0.05, exitMode: "mid" },
      mandate: bbMidExitTight.mandate,
    },
    bbMidExitTight,
  ),
  bundle(
    {
      id: "rsi2-extremes",
      label: "RSI(2) Extremes (L/S)",
      description: "Connors-style: long RSI≤10 · short RSI≥90 · exit ~50 — aggressive fade",
      aggressiveness: "aggressive",
      rank: 9,
      defaultParams: {
        rsiPeriod: 2,
        oversSold: 10,
        overBought: 90,
        longExit: 50,
        shortExit: 50,
        qty: 400,
      },
      mandate: rsi2.mandate,
    },
    rsi2,
  ),
  bundle(
    {
      id: "scalp-ema-5-8",
      label: "Scalp EMA 5/8 (always-in)",
      description: "Long while EMA5>EMA8 · flatten while EMA5<EMA8",
      aggressiveness: "aggressive",
      rank: 10,
      defaultParams: { fastPeriod: 5, slowPeriod: 8, qty: 500, entryMode: "stack" },
      mandate: scalpEma.mandate,
    },
    scalpEma,
  ),
  bundle(
    {
      id: "breakout-5",
      label: "Breakout 5-bar",
      description: "Donchian close break of 5-bar high/low · momentum",
      aggressiveness: "aggressive",
      rank: 11,
      defaultParams: { lookback: 5, qty: 350 },
      mandate: breakoutFast.mandate,
    },
    breakoutFast,
  ),
  bundle(
    {
      id: "macd-hist-always",
      label: "MACD Hist always-in (L/S)",
      description: "Long while hist>0 · short while hist<0 — matches MACD pane",
      aggressiveness: "aggressive",
      rank: 12,
      defaultParams: { fast: 12, slow: 26, signal: 9, qty: 350 },
      mandate: macdHist.mandate,
    },
    macdHist,
  ),
  bundle(
    {
      id: "bb-fade-20-2",
      label: "BB Fade 20×2σ (L/S)",
      description: "SHORT @ BB upper · LONG @ BB lower · flip opposite — classic chart BB (unchanged)",
      aggressiveness: "balanced",
      rank: 13,
      defaultParams: { period: 20, mult: 2, qty: 300 },
      mandate: bbClassic.mandate,
    },
    bbClassic,
  ),
  bundle(
    {
      id: "bb-boundary-tol",
      label: "BB Boundary ±tol 20×2 (L/S)",
      description: "Enter/exit ONLY within $tol of upper/lower · set BB boundary tol in rail",
      aggressiveness: "balanced",
      rank: 14,
      defaultParams: { period: 20, mult: 2, qty: 300, boundaryTolUsd: 0.05, exitMode: "opposite" },
      mandate: bbBoundaryOpp.mandate,
    },
    bbBoundaryOpp,
  ),
  bundle(
    {
      id: "bb-mid-exit",
      label: "BB Mid-exit 20×2 (L/S)",
      description: "Open at band (±tol) · exit on BB mid cross · set tol in rail",
      aggressiveness: "balanced",
      rank: 15,
      defaultParams: { period: 20, mult: 2, qty: 300, boundaryTolUsd: 0.05, exitMode: "mid" },
      mandate: bbMidExit.mandate,
    },
    bbMidExit,
  ),
  bundle(
    {
      id: "ema-cross-9-21",
      label: "EMA 9/21 (always-in)",
      description: "Long while EMA9>EMA21 · flatten while below — default Historic agent",
      aggressiveness: "balanced",
      rank: 16,
      defaultParams: { fastPeriod: 9, slowPeriod: 21, qty: 200, entryMode: "stack" },
      mandate: ema921.mandate,
    },
    ema921,
  ),
  bundle(
    {
      id: "ema-cross-12-26",
      label: "EMA 12/26 (always-in)",
      description: "MACD-period stack · always-in long/flat",
      aggressiveness: "balanced",
      rank: 17,
      defaultParams: { fastPeriod: 12, slowPeriod: 26, qty: 150, entryMode: "stack" },
      mandate: ema1226.mandate,
    },
    ema1226,
  ),
  bundle(
    {
      id: "ema-rsi-gated",
      label: "EMA 9/21 cross + RSI",
      description: "Cross-only entries · RSI≤65 gate · fewer trades",
      aggressiveness: "balanced",
      rank: 18,
      defaultParams: {
        fastPeriod: 9,
        slowPeriod: 21,
        qty: 100,
        entryMode: "cross",
        maxRsiEnter: 65,
        rsiPeriod: 14,
      },
      mandate: emaRsi.mandate,
    },
    emaRsi,
  ),
  bundle(
    {
      id: "ema-cross-20-50",
      label: "EMA 20/50 cross",
      description: "Slower cross-only · smaller size",
      aggressiveness: "conservative",
      rank: 19,
      defaultParams: { fastPeriod: 20, slowPeriod: 50, qty: 75, entryMode: "cross" },
      mandate: ema2050.mandate,
    },
    ema2050,
  ),
  bundle(
    {
      id: "rsi-mean-revert",
      label: "RSI Mean Revert (long)",
      description: "Buy RSI bounce through 30 · exit through 55 · long-only",
      aggressiveness: "conservative",
      rank: 20,
      defaultParams: { rsiPeriod: 14, oversSold: 30, takeProfitRsi: 55, qty: 50 },
      mandate: rsiMr.mandate,
    },
    rsiMr,
  ),
  bundle(
    {
      id: "trend-ema-50-200",
      label: "Trend EMA 50/200 cross",
      description: "Slowest cross-only · tiny size · rare on 1m",
      aggressiveness: "conservative",
      rank: 21,
      defaultParams: { fastPeriod: 50, slowPeriod: 200, qty: 25, entryMode: "cross" },
      mandate: ema50200.mandate,
    },
    ema50200,
  ),
];

const byId = new Map(STRATEGY_CATALOG.map((b) => [b.meta.id, b]));

export const DEFAULT_STRATEGY_ID = "ema-cross-9-21";

export function listStrategyCatalog(): StrategyCatalogItem[] {
  return STRATEGY_CATALOG.map((b) => ({ ...b.meta }));
}

export function getStrategyBundle(id: string): StrategyBundle | undefined {
  return byId.get(id);
}

/** @deprecated alias */
export const emaCrossStrategy: Strategy = ema921;

export { createEmaCrossStrategy } from "./emaCross.js";
export { createBreakoutStrategy } from "./breakout.js";
export { createPriceEmaStrategy } from "./priceEma.js";
export { createRsiMeanRevertStrategy } from "./rsiMeanRevert.js";
export { createBbFadeStrategy } from "./bbFade.js";
export { createBbBoundaryStrategy } from "./bbBoundary.js";
export { createJcBbStrategy } from "./jcBb.js";
export { createJcBb2Strategy } from "./jcBb2.js";
export { createJcBb3Strategy } from "./jcBb3.js";
export { createRsi2Strategy } from "./rsi2.js";
export { createMacdHistStrategy } from "./macdHist.js";
export { emaSeries, rsiSeries, smaAt, bollingerAt, macdSeries } from "./indicators.js";
