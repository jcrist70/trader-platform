import type { ChartBar } from '../../shared/types';

/**
 * Hanging man / shooting star (and their low-pivot twins hammer / inverted
 * hammer). Marker sits on the pattern bar only after the NEXT bar confirms.
 *
 * Pivot high → next close must be below the pattern low (bearish).
 * Pivot low  → next close must be above the pattern high (bullish).
 * Geometry alone is never enough.
 */
export const HANGING_STAR = {
  /** Prior bars that must not exceed this bar's extreme. */
  pivotLookback: 3,
  /** Dominant wick ≥ this × body (doji body uses wick/range instead). */
  wickToBody: 2,
  /** Dominant wick ≥ this fraction of the full range. */
  wickToRange: 0.6,
  /** Opposite wick ≤ this fraction of the range. */
  oppositeWickMax: 0.25,
  /** Visible body — below this, the bar is a doji (gravestone / firefly). */
  bodyMinOfRange: 0.1,
} as const;

/**
 * Gravestone / firefly (dragonfly) doji. Same pivot + next-bar confirm as
 * hanging man / shooting star, but the body must be a doji.
 */
export const GRAVE_FLY = {
  pivotLookback: 3,
  /** |close-open| / range ≤ this — open≈close. */
  bodyMaxOfRange: 0.1,
  /** Dominant wick ≥ this fraction of the range. */
  wickToRange: 0.7,
  /** Opposite wick ≤ this fraction of the range (little/no opposite shadow). */
  oppositeWickMax: 0.12,
} as const;

/** On-price markers. Distinct from SC6 yellow `#facc15`. */
export const REVERSAL_MARKER = {
  short: '#ef5350',
  long: '#26a69a',
} as const;

/** Gravestone / firefly — fuchsia / cyan so they don't collide with HM/SS. */
export const GRAVE_FLY_MARKER = {
  short: '#e879f9',
  long: '#22d3ee',
} as const;

export type ReversalKind =
  | 'hangingMan'
  | 'shootingStar'
  | 'hammer'
  | 'invertedHammer';

export type GraveFlyKind =
  | 'gravestone'
  | 'firefly'
  | 'gravestoneLow'
  | 'fireflyHigh';

export type ReversalSignal = {
  time: number;
  kind: ReversalKind;
  bias: 'long' | 'short';
  label: 'HM' | 'SS' | 'H' | 'IH';
  patternHigh: number;
  patternLow: number;
  confirmClose: number;
  confirmTime: number;
};

export type GraveFlySignal = {
  time: number;
  kind: GraveFlyKind;
  bias: 'long' | 'short';
  label: 'GS' | 'FF' | 'GSl' | 'FFh';
  patternHigh: number;
  patternLow: number;
  confirmClose: number;
  confirmTime: number;
};

export type WickShape = 'hammerFamily' | 'starFamily' | null;
export type DojiShape = 'firefly' | 'gravestone' | null;

export function barWicks(bar: ChartBar): {
  range: number;
  body: number;
  upper: number;
  lower: number;
} {
  const range = bar.high - bar.low;
  const body = Math.abs(bar.close - bar.open);
  const upper = bar.high - Math.max(bar.open, bar.close);
  const lower = Math.min(bar.open, bar.close) - bar.low;
  return { range, body, upper, lower };
}

export function wickShape(bar: ChartBar): WickShape {
  const { range, body, upper, lower } = barWicks(bar);
  if (!(range > 0) || !Number.isFinite(range)) return null;
  if (body / range <= HANGING_STAR.bodyMinOfRange) return null;
  const minDominant = Math.max(body * HANGING_STAR.wickToBody, range * HANGING_STAR.wickToRange);
  const maxOpposite = range * HANGING_STAR.oppositeWickMax;
  const hammerFamily = lower >= minDominant && upper <= maxOpposite;
  const starFamily = upper >= minDominant && lower <= maxOpposite;
  if (hammerFamily === starFamily) return null;
  return hammerFamily ? 'hammerFamily' : 'starFamily';
}

/** Gravestone = doji shooting-star; firefly = doji hanging-man / dragonfly. */
export function dojiWickShape(bar: ChartBar): DojiShape {
  const { range, body, upper, lower } = barWicks(bar);
  if (!(range > 0) || !Number.isFinite(range)) return null;
  if (body / range > GRAVE_FLY.bodyMaxOfRange) return null;
  const minDominant = range * GRAVE_FLY.wickToRange;
  const maxOpposite = range * GRAVE_FLY.oppositeWickMax;
  const firefly = lower >= minDominant && upper <= maxOpposite;
  const gravestone = upper >= minDominant && lower <= maxOpposite;
  if (firefly === gravestone) return null;
  return firefly ? 'firefly' : 'gravestone';
}

function maxPriorHigh(bars: ChartBar[], index: number, lookback: number): number {
  let m = -Infinity;
  for (let j = 1; j <= lookback; j++) {
    const b = bars[index - j];
    if (b && Number.isFinite(b.high)) m = Math.max(m, b.high);
  }
  return m;
}

function minPriorLow(bars: ChartBar[], index: number, lookback: number): number {
  let m = Infinity;
  for (let j = 1; j <= lookback; j++) {
    const b = bars[index - j];
    if (b && Number.isFinite(b.low)) m = Math.min(m, b.low);
  }
  return m;
}

/**
 * Left-side swing only — the right bar is the confirmation close, not a
 * fractal wait. Pattern bar must hold the extreme of the lookback.
 */
export function pivotSide(
  bars: ChartBar[],
  index: number,
  lookback: number = HANGING_STAR.pivotLookback,
): 'high' | 'low' | null {
  const bar = bars[index];
  if (!bar || index < lookback) return null;
  const priorHigh = maxPriorHigh(bars, index, lookback);
  const priorLow = minPriorLow(bars, index, lookback);
  if (!Number.isFinite(priorHigh) || !Number.isFinite(priorLow)) return null;
  const isHigh = bar.high >= priorHigh;
  const isLow = bar.low <= priorLow;
  if (isHigh === isLow) return null;
  return isHigh ? 'high' : 'low';
}

function kindFor(shape: WickShape, pivot: 'high' | 'low'): ReversalKind | null {
  if (shape === 'hammerFamily' && pivot === 'high') return 'hangingMan';
  if (shape === 'hammerFamily' && pivot === 'low') return 'hammer';
  if (shape === 'starFamily' && pivot === 'high') return 'shootingStar';
  if (shape === 'starFamily' && pivot === 'low') return 'invertedHammer';
  return null;
}

function labelFor(kind: ReversalKind): ReversalSignal['label'] {
  if (kind === 'hangingMan') return 'HM';
  if (kind === 'shootingStar') return 'SS';
  if (kind === 'hammer') return 'H';
  return 'IH';
}

function graveFlyKindFor(
  shape: DojiShape,
  pivot: 'high' | 'low',
): GraveFlyKind | null {
  if (shape === 'gravestone' && pivot === 'high') return 'gravestone';
  if (shape === 'gravestone' && pivot === 'low') return 'gravestoneLow';
  if (shape === 'firefly' && pivot === 'low') return 'firefly';
  if (shape === 'firefly' && pivot === 'high') return 'fireflyHigh';
  return null;
}

function graveFlyLabelFor(kind: GraveFlyKind): GraveFlySignal['label'] {
  if (kind === 'gravestone') return 'GS';
  if (kind === 'firefly') return 'FF';
  if (kind === 'gravestoneLow') return 'GSl';
  return 'FFh';
}

type PatternHit<K, L> = {
  time: number;
  kind: K;
  bias: 'long' | 'short';
  label: L;
  patternHigh: number;
  patternLow: number;
  confirmClose: number;
  confirmTime: number;
};

function evaluateNextBarConfirm<K, L>(
  bars: ChartBar[],
  formingLast: boolean,
  lookback: number,
  classify: (bar: ChartBar) => string | null,
  toKind: (shape: string, pivot: 'high' | 'low') => K | null,
  toLabel: (kind: K) => L,
): PatternHit<K, L>[] {
  const lastIdx =
    formingLast && bars.length > 0 ? bars.length - 2 : bars.length - 1;
  if (lastIdx < lookback + 1) return [];
  const out: PatternHit<K, L>[] = [];
  for (let i = lookback; i <= lastIdx - 1; i++) {
    const pattern = bars[i]!;
    const confirm = bars[i + 1]!;
    const shape = classify(pattern);
    if (!shape) continue;
    const pivot = pivotSide(bars, i, lookback);
    if (!pivot) continue;
    const confirmed =
      pivot === 'high'
        ? confirm.close < pattern.low
        : confirm.close > pattern.high;
    if (!confirmed) continue;
    const kind = toKind(shape, pivot);
    if (!kind) continue;
    out.push({
      time: pattern.time,
      kind,
      bias: pivot === 'high' ? 'short' : 'long',
      label: toLabel(kind),
      patternHigh: pattern.high,
      patternLow: pattern.low,
      confirmClose: confirm.close,
      confirmTime: confirm.time,
    });
  }
  return out;
}

/**
 * Confirmed hanging-man / shooting-star (and low-pivot twins).
 * `formingLast` drops the in-progress bar so a live 1m cannot confirm itself.
 */
export function evaluateHangingStar(
  bars: ChartBar[],
  formingLast = false,
): ReversalSignal[] {
  return evaluateNextBarConfirm(
    bars,
    formingLast,
    HANGING_STAR.pivotLookback,
    wickShape,
    (shape, pivot) => kindFor(shape as WickShape, pivot),
    labelFor,
  );
}

/**
 * Confirmed gravestone / firefly (dragonfly) dojis.
 * Marker on the doji bar only after the next closed bar takes out the extreme.
 */
export function evaluateGraveFly(
  bars: ChartBar[],
  formingLast = false,
): GraveFlySignal[] {
  return evaluateNextBarConfirm(
    bars,
    formingLast,
    GRAVE_FLY.pivotLookback,
    dojiWickShape,
    (shape, pivot) => graveFlyKindFor(shape as DojiShape, pivot),
    graveFlyLabelFor,
  );
}
