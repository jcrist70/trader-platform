import type { ChartBar } from '../../shared/types';
import { pivotSide, wickShape } from './candleReversal';
import {
  PATTERN_GEOM,
  bodyEngulfs,
  bodyInside,
  confirmThrough,
  hit,
  isBull,
  isBear,
  isDojiBar,
  isLongBody,
  isSmallBody,
  isSpinningTopBar,
  isThreeBlackCrows,
  isThreeWhiteSoldiers,
  lastClosedIndex,
  midBody,
  near,
  rangeInside,
  type CatalogSignal,
} from './candlePatternGeom';

/** IG International: 16 candlestick patterns (article body, not the footer widget). */
export const IG16_IDS = [
  'hammer',
  'hangingMan',
  'shootingStar',
  'doji',
  'bullEngulf',
  'bearEngulf',
  'tweezerTop',
  'tweezerBottom',
  'morningStar',
  'eveningStar',
  'threeWhiteSoldiers',
  'threeBlackCrows',
  'insideBar',
  'bullHarami',
  'bearHarami',
  'spinningTop',
] as const;

export type Ig16Id = (typeof IG16_IDS)[number];

export const IG16_MARKER = {
  long: '#fdba74',
  short: '#fb7185',
  neutral: '#c4b5fd',
} as const;

const LOOK = PATTERN_GEOM.pivotLookback;

function singleWick(
  bars: ChartBar[],
  lastIdx: number,
  pack: 'ig16',
): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  for (let i = LOOK; i <= lastIdx - 1; i++) {
    const pattern = bars[i]!;
    const confirm = bars[i + 1]!;
    const pivot = pivotSide(bars, i, LOOK);
    const shape = wickShape(pattern);
    if (shape === 'hammerFamily' && pivot === 'low' && confirmThrough('low', pattern, confirm)) {
      out.push(hit({ pack, id: 'hammer', label: 'H', bias: 'long', bars: [pattern], mark: pattern }));
    }
    if (shape === 'hammerFamily' && pivot === 'high' && confirmThrough('high', pattern, confirm)) {
      out.push(hit({ pack, id: 'hangingMan', label: 'HM', bias: 'short', bars: [pattern], mark: pattern }));
    }
    if (shape === 'starFamily' && pivot === 'high' && confirmThrough('high', pattern, confirm)) {
      out.push(hit({ pack, id: 'shootingStar', label: 'SS', bias: 'short', bars: [pattern], mark: pattern }));
    }
    if (isDojiBar(pattern) && pivot && confirmThrough(pivot, pattern, confirm)) {
      out.push(
        hit({
          pack,
          id: 'doji',
          label: 'Doji',
          bias: pivot === 'high' ? 'short' : 'long',
          bars: [pattern],
          mark: pattern,
        }),
      );
    }
    if (isSpinningTopBar(pattern) && pivot && confirmThrough(pivot, pattern, confirm)) {
      out.push(
        hit({
          pack,
          id: 'spinningTop',
          label: 'Sp',
          bias: pivot === 'high' ? 'short' : 'long',
          bars: [pattern],
          mark: pattern,
        }),
      );
    }
  }
  return out;
}

function twoCandle(bars: ChartBar[], lastIdx: number): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  const pack = 'ig16' as const;
  for (let i = 1; i <= lastIdx; i++) {
    const a = bars[i - 1]!;
    const b = bars[i]!;
    const ref = Math.max(a.high - a.low, b.high - b.low);

    if (isBear(a) && isBull(b) && bodyEngulfs(b, a)) {
      out.push(hit({ pack, id: 'bullEngulf', label: 'BE↑', bias: 'long', bars: [a, b], mark: b }));
    }
    if (isBull(a) && isBear(b) && bodyEngulfs(b, a)) {
      out.push(hit({ pack, id: 'bearEngulf', label: 'BE↓', bias: 'short', bars: [a, b], mark: b }));
    }

    if (isBull(a) && isBear(b) && near(a.high, b.high, ref, PATTERN_GEOM.tweezerFrac)) {
      out.push(hit({ pack, id: 'tweezerTop', label: 'Tw↑', bias: 'short', bars: [a, b], mark: b }));
    }
    if (isBear(a) && isBull(b) && near(a.low, b.low, ref, PATTERN_GEOM.tweezerFrac)) {
      out.push(hit({ pack, id: 'tweezerBottom', label: 'Tw↓', bias: 'long', bars: [a, b], mark: b }));
    }

    if (isBear(a) && isBull(b) && isLongBody(a) && isSmallBody(b) && bodyInside(b, a)) {
      out.push(hit({ pack, id: 'bullHarami', label: 'Ha↑', bias: 'long', bars: [a, b], mark: b }));
    }
    if (isBull(a) && isBear(b) && isLongBody(a) && isSmallBody(b) && bodyInside(b, a)) {
      out.push(hit({ pack, id: 'bearHarami', label: 'Ha↓', bias: 'short', bars: [a, b], mark: b }));
    }
  }
  return out;
}

function threeCandle(bars: ChartBar[], lastIdx: number): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  const pack = 'ig16' as const;
  for (let i = 2; i <= lastIdx; i++) {
    const a = bars[i - 2]!;
    const b = bars[i - 1]!;
    const c = bars[i]!;

    if (
      isBear(a) &&
      isLongBody(a) &&
      isSmallBody(b) &&
      isBull(c) &&
      isLongBody(c) &&
      c.close > midBody(a)
    ) {
      out.push(hit({ pack, id: 'morningStar', label: 'MS', bias: 'long', bars: [a, b, c], mark: c }));
    }
    if (
      isBull(a) &&
      isLongBody(a) &&
      isSmallBody(b) &&
      isBear(c) &&
      isLongBody(c) &&
      c.close < midBody(a)
    ) {
      out.push(hit({ pack, id: 'eveningStar', label: 'ES', bias: 'short', bars: [a, b, c], mark: c }));
    }

    if (isBull(a) && isBull(b) && isBull(c) && isThreeWhiteSoldiers(a, b, c)) {
      out.push(
        hit({ pack, id: 'threeWhiteSoldiers', label: '3WS', bias: 'long', bars: [a, b, c], mark: c }),
      );
    }
    if (isBear(a) && isBear(b) && isBear(c) && isThreeBlackCrows(a, b, c)) {
      out.push(
        hit({ pack, id: 'threeBlackCrows', label: '3BC', bias: 'short', bars: [a, b, c], mark: c }),
      );
    }
  }
  return out;
}

function insideBarBreakout(bars: ChartBar[], lastIdx: number): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  const pack = 'ig16' as const;
  for (let i = 2; i <= lastIdx; i++) {
    const mother = bars[i - 2]!;
    const inside = bars[i - 1]!;
    const brk = bars[i]!;
    if (!rangeInside(inside, mother)) continue;
    if (brk.close > mother.high) {
      out.push(hit({ pack, id: 'insideBar', label: 'IB', bias: 'long', bars: [mother, inside], mark: inside }));
    } else if (brk.close < mother.low) {
      out.push(hit({ pack, id: 'insideBar', label: 'IB', bias: 'short', bars: [mother, inside], mark: inside }));
    }
  }
  return out;
}

export function evaluateIg16(bars: ChartBar[], formingLast = false): CatalogSignal[] {
  const lastIdx = lastClosedIndex(bars, formingLast);
  if (lastIdx < 1) return [];
  const merged = [
    ...singleWick(bars, lastIdx, 'ig16'),
    ...twoCandle(bars, lastIdx),
    ...threeCandle(bars, lastIdx),
    ...insideBarBreakout(bars, lastIdx),
  ];
  merged.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  return merged;
}
