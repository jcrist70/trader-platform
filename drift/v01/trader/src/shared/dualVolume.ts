import type { ChartBar } from './types';
import {
  leeReadySide,
  quoteAtOrBefore,
  tickRuleSide,
  type NbboQuote,
  type TradeSide,
} from './tradeSign';

export const DUAL_VOL_BUY = '#26a69a';
export const DUAL_VOL_SELL = '#ef5350';

export type DualVolSideMethod = 'tick-rule' | 'lee-ready' | 'aggressor';

export interface BarTrade {
  tMs: number;
  p: number;
  s: number;
  /** Feed-provided taker/aggressor only. SIP stocks omit this. */
  aggressor?: TradeSide;
}

/** Per-bar signed volume. Bars with no classified prints are omitted — never invented. */
export interface DualVolBar {
  time: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  absorbLong: boolean;
  absorbShort: boolean;
  tradeCount: number;
  sideMethod: DualVolSideMethod;
}

export type DualVolHistPoint = { time: number; value: number; color: string };

export interface DualVolPack {
  tick: DualVolBar[];
  leeReady: DualVolBar[];
  aggressor: DualVolBar[];
  trades: number;
  quotes: number;
  lrClassified: number;
  lrUnclassified: number;
  aggressorSided: number;
  aggressorUnsigned: number;
  quotesTruncated: boolean;
}

export function filterTradesForSipBar(bar: ChartBar, trades: BarTrade[]): BarTrade[] {
  return trades.filter((t) => t.p >= bar.low - 1e-9 && t.p <= bar.high + 1e-9);
}

export function groupTradesByMinute(trades: BarTrade[]): Map<number, BarTrade[]> {
  const map = new Map<number, BarTrade[]>();
  for (const tr of trades) {
    if (!Number.isFinite(tr.tMs) || tr.tMs <= 0) continue;
    const barTimeSec = Math.floor(tr.tMs / 60_000) * 60;
    const bucket = map.get(barTimeSec) ?? [];
    bucket.push(tr);
    map.set(barTimeSec, bucket);
  }
  return map;
}

/**
 * Elegant Footprint–style bar stats from real SIP prints.
 * Side via tick rule (up vs prior print → buy, down → sell, flat → prior side).
 * Alpaca SIP has no aggressor — never invent exchange side.
 */
export function footprintFromTrades(
  bar: ChartBar,
  trades: BarTrade[],
  priorLastPrice: number | null = null,
): DualVolBar | null {
  if (!trades.length) return null;

  const sorted = [...trades].sort((a, b) => a.tMs - b.tMs || a.p - b.p);
  let buyVol = 0;
  let sellVol = 0;
  let prev = priorLastPrice;
  let lastSide: 'buy' | 'sell' = 'buy';

  for (const t of sorted) {
    const size = t.s > 0 ? t.s : 0;
    if (!(size > 0) || !(t.p > 0)) continue;
    if (prev == null) {
      if (bar.close > bar.open) lastSide = 'buy';
      else if (bar.close < bar.open) lastSide = 'sell';
      else lastSide = 'buy';
    } else if (t.p > prev) {
      lastSide = 'buy';
    } else if (t.p < prev) {
      lastSide = 'sell';
    }
    if (lastSide === 'buy') buyVol += size;
    else sellVol += size;
    prev = t.p;
  }

  const totVol = buyVol + sellVol;
  if (!(totVol > 0)) return null;

  const delta = buyVol - sellVol;
  return {
    time: bar.time,
    buyVol,
    sellVol,
    delta,
    absorbLong: bar.close > bar.open && delta < 0,
    absorbShort: bar.close < bar.open && delta > 0,
    tradeCount: sorted.length,
    sideMethod: 'tick-rule',
  };
}

export function dualVolFromTrades(bars: ChartBar[], trades: BarTrade[]): DualVolBar[] {
  const grouped = groupTradesByMinute(trades);
  const barByTime = new Map(bars.map((b) => [b.time, b]));
  const times = new Set<number>([...barByTime.keys(), ...grouped.keys()]);
  const out: DualVolBar[] = [];
  let priorPx: number | null = null;
  for (const t of [...times].sort((a, b) => a - b)) {
    const bar = barByTime.get(t);
    const bucket = [...(grouped.get(t) ?? [])].sort((a, b) => a.tMs - b.tMs || a.p - b.p);
    const range = bar ? bar.high - bar.low : 0;
    // Stub 1m REST bars (high≈low) would drop live prints outside that tick.
    const filtered =
      bar && range > 1e-9 ? filterTradesForSipBar(bar, bucket) : bucket;
    const classifyBar =
      bar ??
      (filtered.length
        ? {
            time: t,
            open: filtered[0]!.p,
            high: Math.max(...filtered.map((x) => x.p)),
            low: Math.min(...filtered.map((x) => x.p)),
            close: filtered[filtered.length - 1]!.p,
          }
        : null);
    if (!classifyBar) {
      if (bar) priorPx = bar.close;
      continue;
    }
    const fp = footprintFromTrades(classifyBar, filtered, priorPx);
    if (fp) out.push(fp);
    if (filtered.length) {
      priorPx = filtered[filtered.length - 1]!.p;
    } else if (bar) {
      priorPx = bar.close;
    }
  }
  return out;
}

export function minuteStartSec(tMs: number): number {
  return Math.floor(tMs / 60_000) * 60;
}

/**
 * Accumulate one SIP print onto the forming DualVol bar. Tick-rule only —
 * does not invent size. New minute starts a new bar but keeps lastPx/side.
 */
export function applyTapePrint(
  live: DualVolBar | null,
  lastPx: number | null,
  lastSide: 'buy' | 'sell',
  print: BarTrade,
  forming: ChartBar | null,
): { live: DualVolBar; lastPx: number; lastSide: 'buy' | 'sell' } | null {
  if (!(print.s > 0) || !(print.p > 0) || !Number.isFinite(print.tMs)) return null;
  const time = minuteStartSec(print.tMs);
  let buyVol = 0;
  let sellVol = 0;
  let tradeCount = 0;
  let side = lastSide;
  let prev = lastPx;
  if (live && live.time === time) {
    buyVol = live.buyVol;
    sellVol = live.sellVol;
    tradeCount = live.tradeCount;
  }
  if (prev == null) {
    if (forming && forming.time === time) {
      if (forming.close > forming.open) side = 'buy';
      else if (forming.close < forming.open) side = 'sell';
      else side = 'buy';
    } else {
      side = 'buy';
    }
  } else if (print.p > prev) {
    side = 'buy';
  } else if (print.p < prev) {
    side = 'sell';
  }
  if (side === 'buy') buyVol += print.s;
  else sellVol += print.s;
  tradeCount += 1;
  const delta = buyVol - sellVol;
  const bar = forming && forming.time === time ? forming : null;
  return {
    live: {
      time,
      buyVol,
      sellVol,
      delta,
      absorbLong: Boolean(bar && bar.close > bar.open && delta < 0),
      absorbShort: Boolean(bar && bar.close < bar.open && delta > 0),
      tradeCount,
      sideMethod: 'tick-rule',
    },
    lastPx: print.p,
    lastSide: side,
  };
}

/**
 * Accumulate a print whose side is already classified (Lee–Ready or aggressor).
 * Does not invent a side — caller must skip unsigned prints.
 */
export function applySignedPrint(
  live: DualVolBar | null,
  print: BarTrade,
  side: TradeSide,
  forming: ChartBar | null,
  method: DualVolSideMethod,
): DualVolBar | null {
  if (!(print.s > 0) || !(print.p > 0) || !Number.isFinite(print.tMs)) return null;
  const time = minuteStartSec(print.tMs);
  let buyVol = 0;
  let sellVol = 0;
  let tradeCount = 0;
  if (live && live.time === time) {
    buyVol = live.buyVol;
    sellVol = live.sellVol;
    tradeCount = live.tradeCount;
  }
  if (side === 'buy') buyVol += print.s;
  else sellVol += print.s;
  tradeCount += 1;
  const delta = buyVol - sellVol;
  const bar = forming && forming.time === time ? forming : null;
  return {
    time,
    buyVol,
    sellVol,
    delta,
    absorbLong: Boolean(bar && bar.close > bar.open && delta < 0),
    absorbShort: Boolean(bar && bar.close < bar.open && delta > 0),
    tradeCount,
    sideMethod: method,
  };
}

function dualVolFromSigned(
  bars: ChartBar[],
  signed: Array<{ tMs: number; s: number; side: TradeSide }>,
  method: DualVolSideMethod,
): DualVolBar[] {
  const barByTime = new Map(bars.map((b) => [b.time, b]));
  const byMinute = new Map<number, { buyVol: number; sellVol: number; tradeCount: number }>();
  for (const t of signed) {
    if (!(t.s > 0) || !Number.isFinite(t.tMs)) continue;
    const time = minuteStartSec(t.tMs);
    const bucket = byMinute.get(time) ?? { buyVol: 0, sellVol: 0, tradeCount: 0 };
    if (t.side === 'buy') bucket.buyVol += t.s;
    else bucket.sellVol += t.s;
    bucket.tradeCount += 1;
    byMinute.set(time, bucket);
  }
  const times = [...byMinute.keys()].sort((a, b) => a - b);
  const out: DualVolBar[] = [];
  for (const time of times) {
    const bucket = byMinute.get(time)!;
    const tot = bucket.buyVol + bucket.sellVol;
    if (!(tot > 0)) continue;
    const bar = barByTime.get(time);
    const delta = bucket.buyVol - bucket.sellVol;
    out.push({
      time,
      buyVol: bucket.buyVol,
      sellVol: bucket.sellVol,
      delta,
      absorbLong: Boolean(bar && bar.close > bar.open && delta < 0),
      absorbShort: Boolean(bar && bar.close < bar.open && delta > 0),
      tradeCount: bucket.tradeCount,
      sideMethod: method,
    });
  }
  return out;
}

export function dualVolFromLeeReady(
  bars: ChartBar[],
  trades: BarTrade[],
  quotes: NbboQuote[],
): { bars: DualVolBar[]; classified: number; unclassified: number } {
  const sortedQ = [...quotes].sort((a, b) => a.tMs - b.tMs);
  const sortedT = [...trades].sort((a, b) => a.tMs - b.tMs || a.p - b.p);
  const cursor = { i: 0 };
  let lastPx: number | null = null;
  let lastTick: TradeSide = 'buy';
  const signed: Array<{ tMs: number; s: number; side: TradeSide }> = [];
  let unclassified = 0;
  for (const t of sortedT) {
    if (!(t.s > 0) || !(t.p > 0) || !Number.isFinite(t.tMs)) {
      unclassified += 1;
      continue;
    }
    const q = quoteAtOrBefore(sortedQ, t.tMs, cursor);
    const tick = lastPx == null ? null : tickRuleSide(t.p, lastPx, lastTick);
    const side = leeReadySide(t.p, q, tick);
    if (side == null) unclassified += 1;
    else signed.push({ tMs: t.tMs, s: t.s, side });
    if (lastPx != null) lastTick = tickRuleSide(t.p, lastPx, lastTick);
    lastPx = t.p;
  }
  return {
    bars: dualVolFromSigned(bars, signed, 'lee-ready'),
    classified: signed.length,
    unclassified,
  };
}

export function dualVolFromAggressor(
  bars: ChartBar[],
  trades: BarTrade[],
): { bars: DualVolBar[]; sided: number; unsigned: number } {
  const signed: Array<{ tMs: number; s: number; side: TradeSide }> = [];
  let unsigned = 0;
  for (const t of trades) {
    if (!(t.s > 0) || !(t.p > 0) || !Number.isFinite(t.tMs)) {
      unsigned += 1;
      continue;
    }
    if (t.aggressor !== 'buy' && t.aggressor !== 'sell') {
      unsigned += 1;
      continue;
    }
    signed.push({ tMs: t.tMs, s: t.s, side: t.aggressor });
  }
  return {
    bars: dualVolFromSigned(bars, signed, 'aggressor'),
    sided: signed.length,
    unsigned,
  };
}

export function overlayLiveDualVol(
  rest: DualVolBar[],
  live: DualVolBar | null,
): DualVolBar[] {
  if (!live) return rest;
  const existing = rest.find((b) => b.time === live.time);
  const chosen =
    existing && existing.tradeCount > live.tradeCount ? existing : live;
  const out = rest.filter((b) => b.time !== chosen.time);
  out.push(chosen);
  return out.sort((a, b) => a.time - b.time);
}

function sideVolForDisplay(
  displayBars: ChartBar[],
  footprints: DualVolBar[],
  side: 'buy' | 'sell',
): DualVolHistPoint[] {
  const byTime = new Map(footprints.map((fp) => [fp.time, fp]));
  const color = side === 'buy' ? DUAL_VOL_BUY : DUAL_VOL_SELL;
  const out: DualVolHistPoint[] = [];
  for (const b of displayBars) {
    const fp = byTime.get(b.time);
    if (!fp) continue;
    const raw = side === 'buy' ? fp.buyVol : fp.sellVol;
    if (!(raw > 0)) continue;
    out.push({
      time: b.time,
      value: side === 'buy' ? raw : -raw,
      color,
    });
  }
  return out;
}

export function buyVolForDisplay(
  displayBars: ChartBar[],
  footprints: DualVolBar[],
): DualVolHistPoint[] {
  return sideVolForDisplay(displayBars, footprints, 'buy');
}

export function sellVolForDisplay(
  displayBars: ChartBar[],
  footprints: DualVolBar[],
): DualVolHistPoint[] {
  return sideVolForDisplay(displayBars, footprints, 'sell');
}

/** Keep zero centered so buy↑ / sell↓ share a common midline. */
export function sideVolSymmetricAutoscale(
  original: () => { priceRange: { minValue: number; maxValue: number } | null } | null,
): { priceRange: { minValue: number; maxValue: number } } | null {
  const res = original();
  if (!res?.priceRange) {
    return { priceRange: { minValue: -1, maxValue: 1 } };
  }
  const absMax = Math.max(
    Math.abs(res.priceRange.minValue),
    Math.abs(res.priceRange.maxValue),
    1e-9,
  );
  return {
    priceRange: {
      minValue: -absMax,
      maxValue: absMax,
    },
  };
}
