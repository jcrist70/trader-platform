import type { ChartBar } from '../../shared/types';
import { barWicks } from './candleReversal';

/** Shared OHLC helpers for catalog detectors. No invented prices. */
export const PATTERN_GEOM = {
  pivotLookback: 3,
  dojiBodyMax: 0.1,
  longBodyMin: 0.55,
  smallBodyMax: 0.4,
  spinningBodyMax: 0.35,
  spinningWickMin: 0.22,
  tweezerFrac: 0.12,
  nearFrac: 0.08,
  beltWickMax: 0.1,
  soldierWickMax: 0.35,
} as const;

export type PatternBias = 'long' | 'short' | 'neutral';

export type CatalogSignal = {
  time: number;
  pack: 'ig16' | 'groww38';
  id: string;
  label: string;
  bias: PatternBias;
  bars: number;
  patternHigh: number;
  patternLow: number;
};

export function isBull(b: ChartBar): boolean {
  return b.close > b.open;
}

export function isBear(b: ChartBar): boolean {
  return b.close < b.open;
}

export function bodyTop(b: ChartBar): number {
  return Math.max(b.open, b.close);
}

export function bodyBot(b: ChartBar): number {
  return Math.min(b.open, b.close);
}

export function bodySize(b: ChartBar): number {
  return Math.abs(b.close - b.open);
}

export function barRange(b: ChartBar): number {
  return b.high - b.low;
}

export function bodyFrac(b: ChartBar): number {
  const r = barRange(b);
  if (!(r > 0)) return 0;
  return bodySize(b) / r;
}

export function lastClosedIndex(bars: ChartBar[], formingLast: boolean): number {
  if (bars.length === 0) return -1;
  return formingLast ? bars.length - 2 : bars.length - 1;
}

export function near(
  a: number,
  b: number,
  refRange: number,
  frac: number = PATTERN_GEOM.nearFrac,
): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const tol = Math.max(Math.abs(refRange) * frac, 1e-10);
  return Math.abs(a - b) <= tol;
}

export function isLongBody(b: ChartBar): boolean {
  return bodyFrac(b) >= PATTERN_GEOM.longBodyMin && barRange(b) > 0;
}

export function isSmallBody(b: ChartBar): boolean {
  const f = bodyFrac(b);
  return f > 0 && f <= PATTERN_GEOM.smallBodyMax && barRange(b) > 0;
}

export function isDojiBar(b: ChartBar): boolean {
  return barRange(b) > 0 && bodyFrac(b) <= PATTERN_GEOM.dojiBodyMax;
}

export function isSpinningTopBar(b: ChartBar): boolean {
  const { range, body, upper, lower } = barWicks(b);
  if (!(range > 0)) return false;
  if (body / range > PATTERN_GEOM.spinningBodyMax) return false;
  if (body / range <= PATTERN_GEOM.dojiBodyMax) return false;
  if (upper < range * PATTERN_GEOM.spinningWickMin) return false;
  if (lower < range * PATTERN_GEOM.spinningWickMin) return false;
  const longer = Math.max(upper, lower);
  const shorter = Math.min(upper, lower);
  return longer > 0 && shorter / longer >= 0.5;
}

export function bodyEngulfs(outer: ChartBar, inner: ChartBar): boolean {
  return (
    bodyTop(outer) >= bodyTop(inner) &&
    bodyBot(outer) <= bodyBot(inner) &&
    bodySize(outer) > bodySize(inner)
  );
}

export function bodyInside(inner: ChartBar, outer: ChartBar): boolean {
  return (
    bodyTop(inner) <= bodyTop(outer) &&
    bodyBot(inner) >= bodyBot(outer) &&
    bodySize(inner) < bodySize(outer)
  );
}

export function rangeInside(inner: ChartBar, outer: ChartBar): boolean {
  return (
    inner.high <= outer.high &&
    inner.low >= outer.low &&
    (inner.high < outer.high || inner.low > outer.low)
  );
}

export function gapsUp(prev: ChartBar, cur: ChartBar): boolean {
  return cur.open > prev.high;
}

export function gapsDown(prev: ChartBar, cur: ChartBar): boolean {
  return cur.open < prev.low;
}

export function midBody(b: ChartBar): number {
  return (b.open + b.close) / 2;
}

export function patternHighOf(bars: ChartBar[]): number {
  return Math.max(...bars.map((b) => b.high));
}

export function patternLowOf(bars: ChartBar[]): number {
  return Math.min(...bars.map((b) => b.low));
}

export function confirmThrough(
  pivot: 'high' | 'low',
  pattern: ChartBar,
  confirm: ChartBar,
): boolean {
  return pivot === 'high'
    ? confirm.close < pattern.low
    : confirm.close > pattern.high;
}

export function hit(args: {
  pack: CatalogSignal['pack'];
  id: string;
  label: string;
  bias: PatternBias;
  bars: ChartBar[];
  mark: ChartBar;
}): CatalogSignal {
  return {
    time: args.mark.time,
    pack: args.pack,
    id: args.id,
    label: args.label,
    bias: args.bias,
    bars: args.bars.length,
    patternHigh: patternHighOf(args.bars),
    patternLow: patternLowOf(args.bars),
  };
}

function bodySizeSafe(b: ChartBar): number {
  return Math.max(Math.abs(b.close - b.open), 1e-10);
}

export function isThreeWhiteSoldiers(a: ChartBar, b: ChartBar, c: ChartBar): boolean {
  if (!isBull(a) || !isBull(b) || !isBull(c)) return false;
  if (!(b.close > a.close && c.close > b.close)) return false;
  if (!(b.open < a.close && b.open > a.open)) return false;
  if (!(c.open < b.close && c.open > b.open)) return false;
  const wickOk = (x: ChartBar) =>
    x.high - Math.max(x.open, x.close) <= bodySizeSafe(x) * PATTERN_GEOM.soldierWickMax;
  return isLongBody(a) && isLongBody(b) && isLongBody(c) && wickOk(a) && wickOk(b) && wickOk(c);
}

export function isThreeBlackCrows(a: ChartBar, b: ChartBar, c: ChartBar): boolean {
  if (!isBear(a) || !isBear(b) || !isBear(c)) return false;
  if (!(b.close < a.close && c.close < b.close)) return false;
  if (!(b.open > a.close && b.open < a.open)) return false;
  if (!(c.open > b.close && c.open < b.open)) return false;
  const wickOk = (x: ChartBar) =>
    Math.min(x.open, x.close) - x.low <= bodySizeSafe(x) * PATTERN_GEOM.soldierWickMax;
  return isLongBody(a) && isLongBody(b) && isLongBody(c) && wickOk(a) && wickOk(b) && wickOk(c);
}
