import type { ChartBar } from '../../shared/types';
import { dojiWickShape, pivotSide, wickShape } from './candleReversal';
import {
  PATTERN_GEOM,
  bodyEngulfs,
  bodyInside,
  confirmThrough,
  gapsDown,
  gapsUp,
  hit,
  isBull,
  isBear,
  isDojiBar,
  isLongBody,
  isSmallBody,
  isThreeBlackCrows,
  isThreeWhiteSoldiers,
  lastClosedIndex,
  midBody,
  near,
  rangeInside,
  type CatalogSignal,
} from './candlePatternGeom';

/** Groww: 38 candlestick patterns (21 bullish + 17 bearish). */
export const GROWW38_IDS = [
  'bullEngulf',
  'hammer',
  'morningStar',
  'piercingLine',
  'bullHarami',
  'threeWhiteSoldiers',
  'invertedHammer',
  'dragonflyDoji',
  'bullAbandonedBaby',
  'threeInsideUp',
  'threeOutsideUp',
  'bullKicker',
  'tweezerBottom',
  'risingThreeMethods',
  'concealingBabySwallow',
  'matHold',
  'bullSeparatingLines',
  'bullBeltHold',
  'bullThreeLineStrike',
  'ladderBottom',
  'meetingLines',
  'bearEngulf',
  'bearBeltHold',
  'threeBlackCrows',
  'bearThreeLineStrike',
  'hangingMan',
  'upsideGapTwoCrows',
  'eveningStar',
  'shootingStar',
  'bearHarami',
  'bearDojiStar',
  'bearAbandonedBaby',
  'tweezerTop',
  'bearKicker',
  'threeInsideDown',
  'threeOutsideDown',
  'bearMatHold',
  'darkCloudCover',
] as const;

export type Groww38Id = (typeof GROWW38_IDS)[number];

export const GROWW38_MARKER = {
  long: '#6ee7b7',
  short: '#fda4af',
  neutral: '#fde047',
} as const;

const LOOK = PATTERN_GEOM.pivotLookback;
const PACK = 'groww38' as const;

function singles(bars: ChartBar[], lastIdx: number): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  for (let i = LOOK; i <= lastIdx - 1; i++) {
    const p = bars[i]!;
    const n = bars[i + 1]!;
    const pivot = pivotSide(bars, i, LOOK);
    const shape = wickShape(p);
    const doji = dojiWickShape(p);
    if (shape === 'hammerFamily' && pivot === 'low' && confirmThrough('low', p, n)) {
      out.push(hit({ pack: PACK, id: 'hammer', label: 'gH', bias: 'long', bars: [p], mark: p }));
    }
    if (shape === 'hammerFamily' && pivot === 'high' && confirmThrough('high', p, n)) {
      out.push(hit({ pack: PACK, id: 'hangingMan', label: 'gHM', bias: 'short', bars: [p], mark: p }));
    }
    if (shape === 'starFamily' && pivot === 'high' && confirmThrough('high', p, n)) {
      out.push(hit({ pack: PACK, id: 'shootingStar', label: 'gSS', bias: 'short', bars: [p], mark: p }));
    }
    if (shape === 'starFamily' && pivot === 'low' && confirmThrough('low', p, n)) {
      out.push(hit({ pack: PACK, id: 'invertedHammer', label: 'gIH', bias: 'long', bars: [p], mark: p }));
    }
    if (doji === 'firefly' && pivot === 'low' && confirmThrough('low', p, n)) {
      out.push(hit({ pack: PACK, id: 'dragonflyDoji', label: 'gFF', bias: 'long', bars: [p], mark: p }));
    }
    if (isBullBelt(p) && pivot === 'low' && confirmThrough('low', p, n)) {
      out.push(hit({ pack: PACK, id: 'bullBeltHold', label: 'gBH↑', bias: 'long', bars: [p], mark: p }));
    }
    if (isBearBelt(p) && pivot === 'high' && confirmThrough('high', p, n)) {
      out.push(hit({ pack: PACK, id: 'bearBeltHold', label: 'gBH↓', bias: 'short', bars: [p], mark: p }));
    }
  }
  return out;
}

function isBullBelt(b: ChartBar): boolean {
  if (!isBull(b) || !isLongBody(b)) return false;
  const lower = Math.min(b.open, b.close) - b.low;
  const r = b.high - b.low;
  return r > 0 && lower <= r * PATTERN_GEOM.beltWickMax && b.close >= b.low + r * 0.66;
}

function isBearBelt(b: ChartBar): boolean {
  if (!isBear(b) || !isLongBody(b)) return false;
  const upper = b.high - Math.max(b.open, b.close);
  const r = b.high - b.low;
  return r > 0 && upper <= r * PATTERN_GEOM.beltWickMax && b.close <= b.high - r * 0.66;
}

function twoCandle(bars: ChartBar[], lastIdx: number): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  for (let i = 1; i <= lastIdx; i++) {
    const a = bars[i - 1]!;
    const b = bars[i]!;
    const ref = Math.max(a.high - a.low, b.high - b.low);

    if (isBear(a) && isBull(b) && bodyEngulfs(b, a)) {
      out.push(hit({ pack: PACK, id: 'bullEngulf', label: 'gBE↑', bias: 'long', bars: [a, b], mark: b }));
    }
    if (isBull(a) && isBear(b) && bodyEngulfs(b, a)) {
      out.push(hit({ pack: PACK, id: 'bearEngulf', label: 'gBE↓', bias: 'short', bars: [a, b], mark: b }));
    }
    if (isBear(a) && isBull(b) && isLongBody(a) && isSmallBody(b) && bodyInside(b, a)) {
      out.push(hit({ pack: PACK, id: 'bullHarami', label: 'gHa↑', bias: 'long', bars: [a, b], mark: b }));
    }
    if (isBull(a) && isBear(b) && isLongBody(a) && isSmallBody(b) && bodyInside(b, a)) {
      out.push(hit({ pack: PACK, id: 'bearHarami', label: 'gHa↓', bias: 'short', bars: [a, b], mark: b }));
    }
    if (isBear(a) && isBull(b) && near(a.low, b.low, ref, PATTERN_GEOM.tweezerFrac)) {
      out.push(hit({ pack: PACK, id: 'tweezerBottom', label: 'gTw↓', bias: 'long', bars: [a, b], mark: b }));
    }
    if (isBull(a) && isBear(b) && near(a.high, b.high, ref, PATTERN_GEOM.tweezerFrac)) {
      out.push(hit({ pack: PACK, id: 'tweezerTop', label: 'gTw↑', bias: 'short', bars: [a, b], mark: b }));
    }
    if (
      isBear(a) &&
      isLongBody(a) &&
      isBull(b) &&
      b.open < a.close &&
      b.close > midBody(a) &&
      b.close < a.open
    ) {
      out.push(hit({ pack: PACK, id: 'piercingLine', label: 'gPL', bias: 'long', bars: [a, b], mark: b }));
    }
    if (
      isBull(a) &&
      isLongBody(a) &&
      isBear(b) &&
      b.open > a.close &&
      b.close < midBody(a) &&
      b.close > a.open
    ) {
      out.push(hit({ pack: PACK, id: 'darkCloudCover', label: 'gDC', bias: 'short', bars: [a, b], mark: b }));
    }
    if (isBear(a) && isBull(b) && isLongBody(a) && isLongBody(b) && b.open >= a.open) {
      out.push(hit({ pack: PACK, id: 'bullKicker', label: 'gKk↑', bias: 'long', bars: [a, b], mark: b }));
    }
    if (isBull(a) && isBear(b) && isLongBody(a) && isLongBody(b) && b.open <= a.open) {
      out.push(hit({ pack: PACK, id: 'bearKicker', label: 'gKk↓', bias: 'short', bars: [a, b], mark: b }));
    }
    if (isBear(a) && isBull(b) && near(a.open, b.open, ref)) {
      out.push(
        hit({ pack: PACK, id: 'bullSeparatingLines', label: 'gSL', bias: 'long', bars: [a, b], mark: b }),
      );
    }
    if (
      isBear(a) &&
      isLongBody(a) &&
      isBull(b) &&
      isLongBody(b) &&
      b.open < a.close &&
      near(b.close, a.close, ref)
    ) {
      out.push(hit({ pack: PACK, id: 'meetingLines', label: 'gML', bias: 'long', bars: [a, b], mark: b }));
    }
  }
  return out;
}

function threeCandle(bars: ChartBar[], lastIdx: number): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  for (let i = 2; i <= lastIdx; i++) {
    const a = bars[i - 2]!;
    const b = bars[i - 1]!;
    const c = bars[i]!;

    if (isBear(a) && isLongBody(a) && isSmallBody(b) && isBull(c) && isLongBody(c) && c.close > midBody(a)) {
      out.push(hit({ pack: PACK, id: 'morningStar', label: 'gMS', bias: 'long', bars: [a, b, c], mark: c }));
    }
    if (isBull(a) && isLongBody(a) && isSmallBody(b) && isBear(c) && isLongBody(c) && c.close < midBody(a)) {
      out.push(hit({ pack: PACK, id: 'eveningStar', label: 'gES', bias: 'short', bars: [a, b, c], mark: c }));
    }
    if (isThreeWhiteSoldiers(a, b, c)) {
      out.push(hit({ pack: PACK, id: 'threeWhiteSoldiers', label: 'g3WS', bias: 'long', bars: [a, b, c], mark: c }));
    }
    if (isThreeBlackCrows(a, b, c)) {
      out.push(hit({ pack: PACK, id: 'threeBlackCrows', label: 'g3BC', bias: 'short', bars: [a, b, c], mark: c }));
    }
    if (
      isBear(a) &&
      isLongBody(a) &&
      isDojiBar(b) &&
      gapsDown(a, b) &&
      isBull(c) &&
      isLongBody(c) &&
      gapsUp(b, c)
    ) {
      out.push(hit({ pack: PACK, id: 'bullAbandonedBaby', label: 'gAB↑', bias: 'long', bars: [a, b, c], mark: c }));
    }
    if (
      isBull(a) &&
      isLongBody(a) &&
      isDojiBar(b) &&
      gapsUp(a, b) &&
      isBear(c) &&
      isLongBody(c) &&
      gapsDown(b, c)
    ) {
      out.push(hit({ pack: PACK, id: 'bearAbandonedBaby', label: 'gAB↓', bias: 'short', bars: [a, b, c], mark: c }));
    }
    if (
      isBear(a) &&
      isLongBody(a) &&
      isBull(b) &&
      bodyInside(b, a) &&
      b.close > midBody(a) &&
      isBull(c) &&
      c.close > a.open
    ) {
      out.push(hit({ pack: PACK, id: 'threeInsideUp', label: 'g3IU', bias: 'long', bars: [a, b, c], mark: c }));
    }
    if (
      isBull(a) &&
      isLongBody(a) &&
      isBear(b) &&
      bodyInside(b, a) &&
      isBear(c) &&
      c.close < a.open
    ) {
      out.push(hit({ pack: PACK, id: 'threeInsideDown', label: 'g3ID', bias: 'short', bars: [a, b, c], mark: c }));
    }
    if (isBear(a) && isBull(b) && bodyEngulfs(b, a) && isBull(c) && c.close > b.close) {
      out.push(hit({ pack: PACK, id: 'threeOutsideUp', label: 'g3OU', bias: 'long', bars: [a, b, c], mark: c }));
    }
    if (isBull(a) && isBear(b) && bodyEngulfs(b, a) && isBear(c) && c.close < b.close) {
      out.push(hit({ pack: PACK, id: 'threeOutsideDown', label: 'g3OD', bias: 'short', bars: [a, b, c], mark: c }));
    }
    if (
      isBull(a) &&
      isLongBody(a) &&
      isBear(b) &&
      gapsUp(a, b) &&
      isBear(c) &&
      c.close < b.close
    ) {
      out.push(hit({ pack: PACK, id: 'upsideGapTwoCrows', label: 'gUG2', bias: 'short', bars: [a, b, c], mark: c }));
    }
    if (isBull(a) && isLongBody(a) && isDojiBar(b) && isBear(c) && c.close < midBody(a)) {
      out.push(hit({ pack: PACK, id: 'bearDojiStar', label: 'gDS', bias: 'short', bars: [a, b, c], mark: c }));
    }
  }
  return out;
}

function fourFive(bars: ChartBar[], lastIdx: number): CatalogSignal[] {
  const out: CatalogSignal[] = [];
  for (let i = 3; i <= lastIdx; i++) {
    const a = bars[i - 3]!;
    const b = bars[i - 2]!;
    const c = bars[i - 1]!;
    const d = bars[i]!;
    if (isThreeWhiteSoldiers(a, b, c) && isBear(d) && d.open > c.close && d.close < a.open) {
      out.push(
        hit({ pack: PACK, id: 'bullThreeLineStrike', label: 'g3LS↑', bias: 'long', bars: [a, b, c, d], mark: d }),
      );
    }
    if (isThreeBlackCrows(a, b, c) && isBull(d) && d.open < c.close && d.close > a.open) {
      out.push(
        hit({ pack: PACK, id: 'bearThreeLineStrike', label: 'g3LS↓', bias: 'short', bars: [a, b, c, d], mark: d }),
      );
    }
    if (
      isBear(a) &&
      isLongBody(a) &&
      isBear(b) &&
      isLongBody(b) &&
      gapsDown(b, c) &&
      isSmallBody(c) &&
      isBear(d) &&
      isLongBody(d) &&
      bodyEngulfs(d, c)
    ) {
      out.push(
        hit({ pack: PACK, id: 'concealingBabySwallow', label: 'gCBS', bias: 'long', bars: [a, b, c, d], mark: d }),
      );
    }
  }
  for (let i = 4; i <= lastIdx; i++) {
    const a = bars[i - 4]!;
    const b = bars[i - 3]!;
    const c = bars[i - 2]!;
    const d = bars[i - 1]!;
    const e = bars[i]!;
    const mid = [b, c, d];
    const rising =
      isBull(a) &&
      isLongBody(a) &&
      mid.every((x) => isBear(x) && rangeInside(x, a)) &&
      isBull(e) &&
      isLongBody(e) &&
      e.close > a.high;
    if (rising) {
      out.push(
        hit({ pack: PACK, id: 'risingThreeMethods', label: 'gR3', bias: 'long', bars: [a, b, c, d, e], mark: e }),
      );
    }
    const matHold =
      !rising &&
      isBull(a) &&
      isLongBody(a) &&
      isBull(b) &&
      mid.slice(1).every((x) => rangeInside(x, a) || (x.low >= a.low && x.high <= a.high)) &&
      isBull(e) &&
      isLongBody(e) &&
      e.close > a.high;
    if (matHold) {
      out.push(hit({ pack: PACK, id: 'matHold', label: 'gM↑', bias: 'long', bars: [a, b, c, d, e], mark: e }));
    }
    const bearMat =
      isBear(a) &&
      isLongBody(a) &&
      mid.every((x) => isBull(x) && rangeInside(x, a)) &&
      isBear(e) &&
      isLongBody(e) &&
      e.close < a.low;
    if (bearMat) {
      out.push(hit({ pack: PACK, id: 'bearMatHold', label: 'gM↓', bias: 'short', bars: [a, b, c, d, e], mark: e }));
    }
    if (
      isBear(a) &&
      isLongBody(a) &&
      isBear(b) &&
      isLongBody(b) &&
      isBear(c) &&
      isLongBody(c) &&
      isSmallBody(d) &&
      isBull(e) &&
      isLongBody(e)
    ) {
      out.push(hit({ pack: PACK, id: 'ladderBottom', label: 'gLad', bias: 'long', bars: [a, b, c, d, e], mark: e }));
    }
  }
  return out;
}

export function evaluateGroww38(bars: ChartBar[], formingLast = false): CatalogSignal[] {
  const lastIdx = lastClosedIndex(bars, formingLast);
  if (lastIdx < 1) return [];
  const merged = [
    ...singles(bars, lastIdx),
    ...twoCandle(bars, lastIdx),
    ...threeCandle(bars, lastIdx),
    ...fourFive(bars, lastIdx),
  ];
  merged.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  return merged;
}
