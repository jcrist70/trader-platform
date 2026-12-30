/**
 * Named things a chart does (0.35.0): candle shapes, volume, structure, state. The shapes measure as the Tutor's do
 * (candlePatternGeom.ts), the rest as day traders use the words, each with its numbers written down here. All of them
 * use this candle and earlier ones only.
 *
 * `g` is how much is given away (0: exactly as written). Less is asked of everything, by the same share.
 */
import type { ChartBar } from "@ta/shared";
import type { Market } from "./market.js";

export interface Event {
  id: string;
  /** What it is called, and what it is called the other way round. */
  up: string;
  down?: string;
  what: string;
  group: "Candles" | "Volume" | "Structure" | "State";
  is: (m: Market, j: number, up: boolean, g: number) => boolean;
}
const body = (b: ChartBar) => Math.abs(b.close - b.open);
const size = (b: ChartBar) => b.high - b.low;
const lower = (b: ChartBar) => Math.min(b.open, b.close) - b.low;
const upper = (b: ChartBar) => b.high - Math.max(b.open, b.close);
const green = (b: ChartBar) => b.close > b.open;
const red = (b: ChartBar) => b.close < b.open;
/** Asked for at least so much, and at most so much. */
const least = (v: number, g: number) => v * Math.max(0.1, 1 - 0.7 * g);
const most = (v: number, g: number) => v * (1 + 0.7 * g);
const usual = (m: Market, j: number) => m.atr(j - 1);

export const SWING = 3;
export const EVENTS: Event[] = [
  { id: "hammer", group: "Candles", up: "hammer", down: "shooting star", what: "a small body and a wick at least twice as long, at one end", is: (m, j, up, g) => {
    const b = m.bars[j]!;
    const [long, short] = up ? [lower(b), upper(b)] : [upper(b), lower(b)];
    return size(b) > 0 && body(b) > 0 && long >= least(2, g) * body(b) && long >= least(0.6, g) * size(b) && short <= most(0.25, g) * size(b);
  } },
  { id: "engulf", group: "Candles", up: "bullish engulfing", down: "bearish engulfing", what: "the body covers the one before it, the other way", is: (m, j, up, g) => {
    const [a, b] = [m.bars[j - 1], m.bars[j]!];
    if (!a || !(up ? red(a) && green(b) : green(a) && red(b))) return false;
    const slack = 0.3 * g * body(a);
    return body(b) > least(1, g) * body(a) && Math.max(b.open, b.close) >= Math.max(a.open, a.close) - slack && Math.min(b.open, b.close) <= Math.min(a.open, a.close) + slack;
  } },
  { id: "star", group: "Candles", up: "morning star", down: "evening star", what: "three candles: a big one, a small one, and a big one back past the first one's middle", is: (m, j, up, g) => {
    const [a, b, c] = [m.bars[j - 2], m.bars[j - 1], m.bars[j]!];
    if (!a || !b || !(up ? red(a) && green(c) : green(a) && red(c))) return false;
    const mid = (a.open + a.close) / 2;
    const by = 0.3 * g * body(a);
    return body(a) >= least(0.55, g) * size(a) && body(b) <= most(0.4, g) * body(a) && (up ? c.close > mid - by : c.close < mid + by);
  } },
  { id: "big", group: "Candles", up: "big green candle", down: "big red candle", what: "at least 1.5 ATRs tall and mostly body", is: (m, j, up, g) => {
    const b = m.bars[j]!;
    return (up ? green(b) : red(b)) && size(b) >= least(1.5, g) * usual(m, j) && body(b) >= least(0.55, g) * size(b);
  } },
  { id: "wick", group: "Candles", up: "long wick below", down: "long wick above", what: "at least half the candle, and as tall as usual: turned away there", is: (m, j, up, g) => {
    const b = m.bars[j]!;
    return size(b) >= least(0.8, g) * usual(m, j) && (up ? lower(b) : upper(b)) >= least(0.5, g) * size(b);
  } },
  { id: "doji", group: "Candles", up: "doji", what: "opens and closes at almost the same price", is: (m, j, _u, g) => size(m.bars[j]!) > 0 && body(m.bars[j]!) <= most(0.1, g) * size(m.bars[j]!) },
  { id: "inside", group: "Candles", up: "inside candle", what: "stays within the one before it", is: (m, j, _u, g) => {
    const [a, b] = [m.bars[j - 1], m.bars[j]!];
    const by = a ? 0.15 * g * size(a) : 0;
    return !!a && size(b) < size(a) && b.high <= a.high + by && b.low >= a.low - by;
  } },
  { id: "outside", group: "Candles", up: "outside candle", what: "goes past the one before it on both ends", is: (m, j, _u, g) => {
    const [a, b] = [m.bars[j - 1], m.bars[j]!];
    const by = a ? 0.15 * g * size(a) : 0;
    return !!a && size(b) > size(a) && b.high >= a.high - by && b.low <= a.low + by;
  } },

  { id: "spike", group: "Volume", up: "volume spike", what: "at least twice what it was lately", is: (m, j, _u, g) => m.bars[j]!.volume >= least(2, g) * m.normal("volume", j) },
  { id: "climax", group: "Volume", up: "volume climax", what: "three times the usual volume on a candle 1.5 ATRs tall: often the end of a push", is: (m, j, _u, g) => m.bars[j]!.volume >= least(3, g) * m.normal("volume", j) && size(m.bars[j]!) >= least(1.5, g) * usual(m, j) },
  { id: "dryup", group: "Volume", up: "volume dries up", what: "three candles at 60% of the usual or less: nobody is pushing", is: (m, j, _u, g) => {
    const w = m.bars.slice(Math.max(m.open, j - 2), j + 1);
    return w.length === 3 && w.reduce((s, b) => s + b.volume, 0) / 3 <= most(0.6, g) * m.normal("volume", j - 2);
  } },
  { id: "absorb", group: "Volume", up: "absorption", what: "1.8 times the usual volume on a small candle: someone takes everything that comes", is: (m, j, _u, g) => m.bars[j]!.volume >= least(1.8, g) * m.normal("volume", j) && size(m.bars[j]!) <= most(0.8, g) * usual(m, j) },

  { id: "hl", group: "Structure", up: "higher low", down: "lower high", what: "the latest swing against the one before it; a swing is known three candles later", is: (m, j, up, g) => {
    const [a, b] = m.swings(j, !up).slice(-2);
    return a !== undefined && b !== undefined && (up ? m.bars[b]!.low > m.bars[a]!.low - 0.3 * g * m.atr(j) : m.bars[b]!.high < m.bars[a]!.high + 0.3 * g * m.atr(j));
  } },
  { id: "hh", group: "Structure", up: "higher high", down: "lower low", what: "the latest swing goes past the one before it", is: (m, j, up, g) => {
    const [a, b] = m.swings(j, up).slice(-2);
    return a !== undefined && b !== undefined && (up ? m.bars[b]!.high > m.bars[a]!.high - 0.3 * g * m.atr(j) : m.bars[b]!.low < m.bars[a]!.low + 0.3 * g * m.atr(j));
  } },
  { id: "double", group: "Structure", up: "double bottom", down: "double top", what: "two swings within 0.3 ATR of each other, an ATR or more between them", is: (m, j, up, g) => {
    const [a, b] = m.swings(j, !up).slice(-2);
    if (a === undefined || b === undefined) return false;
    const between = m.bars.slice(a, b + 1);
    const [pa, pb] = up ? [m.bars[a]!.low, m.bars[b]!.low] : [m.bars[a]!.high, m.bars[b]!.high];
    const away = up ? Math.max(...between.map((x) => x.high)) - Math.max(pa, pb) : Math.min(pa, pb) - Math.min(...between.map((x) => x.low));
    return Math.abs(pa - pb) <= most(0.3, g) * m.atr(j) && away >= least(1, g) * m.atr(j);
  } },
  { id: "fvg", group: "Structure", up: "fair value gap up", down: "fair value gap down", what: "three candles that leave prices untraded between the first and the third", is: (m, j, up, g) => {
    const [a, b] = [m.bars[j - 2], m.bars[j]!];
    const by = 0.15 * g * m.atr(j);
    return !!a && (up ? b.low > a.high - by : b.high < a.low + by);
  } },
  { id: "diverge", group: "Structure", up: "bullish divergence", down: "bearish divergence", what: "price makes a new swing extreme and RSI 14 does not", is: (m, j, up, g) => {
    const [a, b] = m.swings(j, !up).slice(-2);
    if (a === undefined || b === undefined) return false;
    const rsi = (k: number) => m.value({ k: "rsi", n: 14 }, k);
    const by = 0.2 * g * m.atr(j);
    return up ? m.bars[b]!.low < m.bars[a]!.low + by && rsi(b) > rsi(a) + least(3, g) : m.bars[b]!.high > m.bars[a]!.high - by && rsi(b) < rsi(a) - least(3, g);
  } },

  { id: "trend", group: "State", up: "uptrend", down: "downtrend", what: "close and ema 9 on that side of ema 20, and ema 20 going that way for 5 candles", is: (m, j, up, g) => {
    const e = (n: number, k = j) => m.value({ k: "ema", n }, k);
    const by = 0.3 * g * m.atr(j);
    const d = up ? 1 : -1;
    return d * (m.bars[j]!.close - e(20)) > -by && d * (e(9) - e(20)) > -by && d * (e(20) - e(20, j - 5)) > -by / 3;
  } },
  { id: "chop", group: "State", up: "choppy", what: "over 20 candles, hardly any way made for all the back and forth (a fifth of it or less)", is: (m, j, _u, g) => {
    if (j < 20) return false;
    let way = 0;
    for (let k = j - 19; k <= j; k++) way += Math.abs(m.bars[k]!.close - m.bars[k - 1]!.close);
    return way > 0 && Math.abs(m.bars[j]!.close - m.bars[j - 20]!.close) / way <= most(0.2, g);
  } },
  { id: "squeeze", group: "State", up: "squeeze", what: "the bands are at 70% of their usual width or less", is: (m, j, _u, g) => m.value({ k: "width" }, j) <= most(0.7, g) * m.normal("width", j) },
  { id: "expand", group: "State", up: "expansion", what: "the bands are at 1.4 times their usual width or more", is: (m, j, _u, g) => m.value({ k: "width" }, j) >= least(1.4, g) * m.normal("width", j) },
];
const BY_ID = new Map(EVENTS.map((e) => [e.id, e]));
export const eventOf = (id: string): Event => BY_ID.get(id)!;
export const eventText = (id: string, up: boolean): string => (up ? eventOf(id).up : (eventOf(id).down ?? eventOf(id).up));
/** The event a line names, if it names one. */
export function eventNamed(s: string): { id: string; up: boolean } | undefined {
  for (const e of EVENTS) {
    if (s === e.up) return { id: e.id, up: true };
    if (s === e.down) return { id: e.id, up: false };
  }
  return undefined;
}

/**
 * What a person can say about a mark that nothing measures (0.35.0): kept with it, told to the coach, and never part of
 * the rules. Any other label can be typed.
 */
export const LABELS: { group: string; items: string[] }[] = [
  { group: "What it is", items: ["breakout", "failed breakout", "pullback", "reversal", "continuation", "consolidation", "retest", "trap", "stop run", "flush", "squeeze", "exhaustion", "capitulation"] },
  { group: "Who is there", items: ["buyers step in", "sellers step in", "absorption", "distribution", "accumulation", "no follow-through", "thin book", "wide spread"] },
  { group: "Why there", items: ["support", "resistance", "supply", "demand", "round number", "prior day level", "opening range", "gap fill", "news", "market moved", "halt"] },
  { group: "How it felt", items: ["clean", "messy", "late", "early", "would skip", "A+ setup"] },
];
