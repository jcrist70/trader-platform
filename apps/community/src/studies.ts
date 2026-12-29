/**
 * The base set of studies for practice (0.18.3), with Live Trader's maths and colours
 * (apps/trader/src/renderer/ui/CandleChart.tsx, chartOverlays.ts, chartMacd.ts):
 * EMA 9 / 20 / 100, VWAP (session RTH), Bollinger Bands (16, 2σ), MACD (12, 26, 9 EMA) and
 * Dual Volume Lee–Ready (quote vs mid).
 */
export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buy: number;
  sell: number;
}
export interface Pt {
  time: number;
  value: number;
}

export type StudyId = 'ema9' | 'ema20' | 'ema100' | 'vwap' | 'bb' | 'dualVolLeeReady' | 'macd';
export const STUDIES: { id: StudyId; label: string; color: string; pane: boolean }[] = [
  { id: 'ema9', label: 'EMA 9', color: '#ffeb3b', pane: false },
  { id: 'ema20', label: 'EMA 20', color: '#87ceeb', pane: false },
  { id: 'ema100', label: 'EMA 100', color: '#8b0000', pane: false },
  { id: 'vwap', label: 'VWAP (session RTH)', color: '#2196f3', pane: false },
  { id: 'bb', label: 'Bollinger Bands', color: '#a78bfa', pane: false },
  { id: 'dualVolLeeReady', label: 'Dual Volume Lee–Ready (quote vs mid)', color: '#26a69a', pane: true },
  { id: 'macd', label: 'MACD (12, 26, 9 EMA)', color: '#2962FF', pane: true },
];
/** Live Trader's candle, MACD and volume colours. */
export const COLORS = {
  up: '#22c55e',
  down: '#ef4444',
  macdLine: '#2962FF',
  macdSignal: '#ff6d00',
  macdZero: '#787b8680',
  growAbove: '#26a69a',
  fallAbove: '#b2dfdb',
  growBelow: '#ffcdd2',
  fallBelow: '#ff5252',
  buyVol: '#26a69a',
  sellVol: '#ef5350',
  zero: 'rgba(148, 163, 184, 0.55)',
};

/** TradingView-style EMA seeded from bar 0's close (Live Trader's computeEma). */
export function ema(bars: Bar[], length: number): Pt[] {
  const k = 2 / (length + 1);
  const out: Pt[] = [];
  let e = 0;
  bars.forEach((b, i) => {
    e = i === 0 ? b.close : b.close * k + e * (1 - k);
    out.push({ time: b.time, value: e });
  });
  return out;
}

/** Seconds since midnight of a chart time (the chart's times are ET wall clock). */
const tod = (t: number) => ((t % 86400) + 86400) % 86400;

/** Session VWAP: typical price × volume from 09:30 ET, RTH bars only, no invented volume. */
export function vwap(bars: Bar[]): Pt[] {
  const out: Pt[] = [];
  let pv = 0;
  let vol = 0;
  for (const b of bars) {
    if (tod(b.time) < 9.5 * 3600 || tod(b.time) >= 16 * 3600) continue;
    if (b.volume > 0) {
      pv += ((b.high + b.low + b.close) / 3) * b.volume;
      vol += b.volume;
    }
    if (vol > 0) out.push({ time: b.time, value: pv / vol });
  }
  return out;
}

/** Bollinger: SMA(16) ± 2 population σ (Live Trader's SC6_BB). */
export function bollinger(bars: Bar[], length = 16, mult = 2): { mid: Pt[]; upper: Pt[]; lower: Pt[] } {
  const mid: Pt[] = [];
  const upper: Pt[] = [];
  const lower: Pt[] = [];
  for (let i = length - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = 0; j < length; j++) sum += bars[i - j]!.close;
    const mean = sum / length;
    let v = 0;
    for (let j = 0; j < length; j++) v += (bars[i - j]!.close - mean) ** 2;
    const sd = Math.sqrt(v / length);
    const t = bars[i]!.time;
    mid.push({ time: t, value: mean });
    upper.push({ time: t, value: mean + mult * sd });
    lower.push({ time: t, value: mean - mult * sd });
  }
  return { mid, upper, lower };
}

/** Pine ta.ema: SMA seed over the first `length` values, then the usual EMA. */
function pineEma(src: (number | null)[], length: number): (number | null)[] {
  const k = 2 / (length + 1);
  let seed = 0;
  let n = 0;
  let prev: number | null = null;
  return src.map((v) => {
    if (v === null) return null;
    if (prev === null) {
      seed += v;
      n++;
      if (n === length) prev = seed / length;
      return prev;
    }
    prev = v * k + prev * (1 - k);
    return prev;
  });
}

/** MACD 12 / 26 / 9 (EMA), histogram coloured as in Live Trader. */
export function macd(bars: Bar[]): { line: Pt[]; signal: Pt[]; hist: (Pt & { color: string })[] } {
  const close = bars.map((b) => b.close);
  const fast = pineEma(close, 12);
  const slow = pineEma(close, 26);
  const m = fast.map((f, i) => (f !== null && slow[i] !== null ? f - slow[i]! : null));
  const sig = pineEma(m, 9);
  const line: Pt[] = [];
  const signal: Pt[] = [];
  const hist: (Pt & { color: string })[] = [];
  let prev: number | null = null;
  bars.forEach((b, i) => {
    if (m[i] !== null) line.push({ time: b.time, value: m[i]! });
    if (m[i] !== null && sig[i] !== null) {
      const h = m[i]! - sig[i]!;
      signal.push({ time: b.time, value: sig[i]! });
      const rising = prev !== null && h > prev;
      hist.push({ time: b.time, value: h, color: h >= 0 ? (rising ? COLORS.growAbove : COLORS.fallAbove) : rising ? COLORS.growBelow : COLORS.fallBelow });
      prev = h;
    }
  });
  return { line, signal, hist };
}

/** Buy volume up from zero, sell volume down, per minute. */
export function dualVolume(bars: Bar[]): { buy: Pt[]; sell: Pt[] } {
  return { buy: bars.map((b) => ({ time: b.time, value: b.buy })), sell: bars.map((b) => ({ time: b.time, value: -b.sell })) };
}
