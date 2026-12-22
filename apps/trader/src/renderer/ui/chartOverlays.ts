import type { ChartBar } from '../../shared/types';
import { utcSecondsToEtChartTime } from './chartBars';
import { isRthMinute, rthOpenSecForUnixSec } from './rthClock';

export type OverlayPoint = { time: number; value: number };

export type BollingerSeries = {
  mid: OverlayPoint[];
  upper: OverlayPoint[];
  lower: OverlayPoint[];
};

/** ATVC SC6 BB Fade — screenshot inputs (BB 16 / 2, EMA21 range filter). */
export const SC6_BB = {
  length: 16,
  stdevMult: 2,
  emaLength: 21,
  slopeLookback: 8,
  maxAbsEmaSlopePct: 0.35,
  cooldownBars: 10,
} as const;

export type Sc6FadeSignal = {
  time: number;
  kind: 'long' | 'short';
  label: 'BB↓' | 'BB↑';
  price: number;
  mid: number;
  slopePct: number;
};

/** TradingView-style EMA: seed from bar 0 close (same as tradeTutor). */
export function computeEma(bars: ChartBar[], length: number): OverlayPoint[] {
  if (length < 1 || !bars.length) return [];
  const k = 2 / (length + 1);
  const out: OverlayPoint[] = [];
  let ema = bars[0]!.close;
  for (let i = 0; i < bars.length; i++) {
    const close = bars[i]!.close;
    ema = i === 0 ? close : close * k + ema * (1 - k);
    out.push({ time: bars[i]!.time, value: ema });
  }
  return out;
}

function typicalPrice(b: ChartBar): number {
  return (b.high + b.low + b.close) / 3;
}

/**
 * Session VWAP — cumulative typical×volume / volume from 09:30 ET, reset each RTH day.
 * RTH bars only; skips pre/post when volume is missing (no invented volume).
 */
export function computeSessionVwap(bars: ChartBar[]): OverlayPoint[] {
  const out: OverlayPoint[] = [];
  let pv = 0;
  let vol = 0;
  let sessionOpenSec: number | null = null;

  for (const b of bars) {
    if (!isRthMinute(b.time)) continue;
    const openSec = rthOpenSecForUnixSec(b.time);
    if (sessionOpenSec !== openSec) {
      sessionOpenSec = openSec;
      pv = 0;
      vol = 0;
    }
    const barVol = b.volume ?? 0;
    if (barVol > 0) {
      pv += typicalPrice(b) * barVol;
      vol += barVol;
    }
    if (vol > 0) {
      out.push({ time: b.time, value: pv / vol });
    }
  }
  return out;
}

/** Bollinger: SMA(length) ± mult * population stdev (tradeTutor / ATVC / Pine ta.bb). */
export function computeBollinger(
  bars: ChartBar[],
  length: number = SC6_BB.length,
  mult: number = SC6_BB.stdevMult,
): BollingerSeries {
  const empty: BollingerSeries = { mid: [], upper: [], lower: [] };
  if (length < 2 || bars.length < length) return empty;
  const mid: OverlayPoint[] = [];
  const upper: OverlayPoint[] = [];
  const lower: OverlayPoint[] = [];
  for (let i = length - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = 0; j < length; j++) sum += bars[i - j]!.close;
    const mean = sum / length;
    let varSum = 0;
    for (let j = 0; j < length; j++) {
      const d = bars[i - j]!.close - mean;
      varSum += d * d;
    }
    const stdev = Math.sqrt(varSum / length);
    const t = bars[i]!.time;
    mid.push({ time: t, value: mean });
    upper.push({ time: t, value: mean + mult * stdev });
    lower.push({ time: t, value: mean - mult * stdev });
  }
  return { mid, upper, lower };
}

export function overlayLineData(
  points: OverlayPoint[],
): Array<{ time: number; value: number }> {
  return points.map((p) => ({
    time: utcSecondsToEtChartTime(p.time),
    value: p.value,
  }));
}

export type PriceRange = { from: number; to: number };

export function lastEmaValue(bars: ChartBar[], length: number): number | null {
  const pts = computeEma(bars, length);
  const v = pts[pts.length - 1]?.value;
  if (v == null || !Number.isFinite(v) || !(v > 0)) return null;
  return v;
}

/**
 * Visible price window whose midpoint is `center` (EMA9 on symbol switch).
 * Span covers recent highs/lows and last close so the print stays on screen.
 */
export function priceRangeCenteredOn(
  center: number,
  bars: ChartBar[],
  lookback: number,
  pad = 0.12,
): PriceRange | null {
  if (!Number.isFinite(center) || !(center > 0) || !bars.length) return null;
  const n = Math.max(1, Math.floor(lookback));
  const slice = bars.slice(-n);
  let hi = -Infinity;
  let lo = Infinity;
  for (const b of slice) {
    if (Number.isFinite(b.high) && b.high > hi) hi = b.high;
    if (Number.isFinite(b.low) && b.low < lo) lo = b.low;
  }
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  const lastClose = bars[bars.length - 1]!.close;
  const dataSpan = Math.max(0, hi - lo);
  const closeSpan = Number.isFinite(lastClose)
    ? 2 * Math.abs(lastClose - center)
    : 0;
  const minSpan = center * 0.004;
  const half = (Math.max(dataSpan, closeSpan, minSpan) / 2) * (1 + pad);
  let from = center - half;
  let to = center + half;
  if (from < 0) {
    from = 0;
    to = center * 2;
  }
  if (!(to > from)) return null;
  return { from, to };
}

function seriesByTime(points: OverlayPoint[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const p of points) map.set(p.time, p.value);
  return map;
}

/** Pine: abs(ema - ema[lookback]) / abs(ema) * 100. */
export function emaSlopeAbsPct(
  ema: OverlayPoint[],
  index: number,
  lookback: number,
): number | null {
  if (index < lookback || index >= ema.length) return null;
  const cur = ema[index]!.value;
  const prev = ema[index - lookback]!.value;
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || cur === 0) return null;
  return (Math.abs(cur - prev) / Math.abs(cur)) * 100;
}

/**
 * SC6 fade: range-day (|EMA21 slope| ≤ 0.35% over 8 bars), touch outer BB,
 * close back inside with fade candle. Long wins if both fire. Cooldown 10 bars.
 */
export function evaluateSc6BbFade(bars: ChartBar[]): Sc6FadeSignal[] {
  if (bars.length < 2) return [];
  const bb = computeBollinger(bars, SC6_BB.length, SC6_BB.stdevMult);
  const midMap = seriesByTime(bb.mid);
  const upMap = seriesByTime(bb.upper);
  const loMap = seriesByTime(bb.lower);
  const ema = computeEma(bars, SC6_BB.emaLength);
  const out: Sc6FadeSignal[] = [];
  let lastSig = Number.NEGATIVE_INFINITY;

  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i]!;
    const prev = bars[i - 1]!;
    const mid = midMap.get(bar.time);
    const upper = upMap.get(bar.time);
    const lower = loMap.get(bar.time);
    if (mid == null || upper == null || lower == null) continue;

    const slope = emaSlopeAbsPct(ema, i, SC6_BB.slopeLookback);
    if (slope == null || slope > SC6_BB.maxAbsEmaSlopePct) continue;

    const coolOk =
      lastSig === Number.NEGATIVE_INFINITY ||
      i - lastSig >= SC6_BB.cooldownBars;
    if (!coolOk) continue;

    const prevUpper = upMap.get(prev.time);
    const prevLower = loMap.get(prev.time);
    const bullish = bar.close > bar.open;
    const bearish = bar.close < bar.open;
    const touchedUpper =
      bar.high >= upper || (prevUpper != null && prev.high >= prevUpper);
    const touchedLower =
      bar.low <= lower || (prevLower != null && prev.low <= prevLower);

    const longRaw = touchedLower && bar.close > lower && bullish;
    const shortRaw = touchedUpper && bar.close < upper && bearish;
    if (longRaw) {
      out.push({
        time: bar.time,
        kind: 'long',
        label: 'BB↓',
        price: bar.close,
        mid,
        slopePct: slope,
      });
      lastSig = i;
      continue;
    }
    if (shortRaw) {
      out.push({
        time: bar.time,
        kind: 'short',
        label: 'BB↑',
        price: bar.close,
        mid,
        slopePct: slope,
      });
      lastSig = i;
    }
  }
  return out;
}
