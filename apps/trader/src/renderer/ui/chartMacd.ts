import type { ChartBar } from '../../shared/types';

/** TradingView MACD Inputs tab (screenshot) + Pine v6 defaults. */
export const TV_MACD = {
  source: 'close' as const,
  fast: 12,
  slow: 26,
  signal: 9,
  oscMa: 'EMA' as const,
  signalMa: 'EMA' as const,
  timeframe: 'chart' as const,
  waitForTimeframeCloses: true,
};

export const MACD_COLOR = {
  line: '#2962FF',
  signal: '#ff6d00',
  zero: '#787b8680',
  growAbove: '#26a69a',
  fallAbove: '#b2dfdb',
  growBelow: '#ffcdd2',
  fallBelow: '#ff5252',
} as const;

export type MaType = 'EMA' | 'SMA';

export type MacdPoint = {
  time: number;
  macd: number;
  signal: number;
  hist: number;
  histColor: string;
};

export type MacdSettings = {
  fast: number;
  slow: number;
  signal: number;
  oscMa: MaType;
  signalMa: MaType;
  waitForTimeframeCloses: boolean;
};

/**
 * Pine `ta.sma`: na until `length` values, then mean of the last `length`.
 */
export function pineSma(src: Array<number | null>, length: number): Array<number | null> {
  const n = src.length;
  const out: Array<number | null> = Array.from({ length: n }, () => null);
  if (length < 1) return out;
  for (let i = 0; i < n; i++) {
    if (i + 1 < length) continue;
    let sum = 0;
    let ok = true;
    for (let j = 0; j < length; j++) {
      const v = src[i - j];
      if (v == null || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (ok) out[i] = sum / length;
  }
  return out;
}

/**
 * Pine `ta.ema`: SMA seed over the first `length` non-na values, then
 * alpha = 2/(length+1). Leading na stays na.
 */
export function pineEma(src: Array<number | null>, length: number): Array<number | null> {
  const n = src.length;
  const out: Array<number | null> = Array.from({ length: n }, () => null);
  if (length < 1) return out;
  const k = 2 / (length + 1);
  let seedSum = 0;
  let seedCount = 0;
  let prev: number | null = null;
  for (let i = 0; i < n; i++) {
    const v = src[i];
    if (v == null || !Number.isFinite(v)) {
      out[i] = null;
      continue;
    }
    if (prev == null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === length) {
        prev = seedSum / length;
        out[i] = prev;
      }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

export function pineMa(
  src: Array<number | null>,
  length: number,
  maType: MaType,
): Array<number | null> {
  return maType === 'SMA' ? pineSma(src, length) : pineEma(src, length);
}

/** User Pine: hist>=0 ? hist>hist[1] ? growAbove : fallAbove : hist>hist[1] ? growBelow : fallBelow */
export function macdHistColor(hist: number, prevHist: number | null): string {
  const rising = prevHist != null && hist > prevHist;
  if (hist >= 0) return rising ? MACD_COLOR.growAbove : MACD_COLOR.fallAbove;
  return rising ? MACD_COLOR.growBelow : MACD_COLOR.fallBelow;
}

/**
 * TV MACD on chart close. `waitForTimeframeCloses` drops the forming last bar
 * (Pine `timeframe_gaps = true` / Inputs checkbox).
 */
export function computeMacd(
  bars: ChartBar[],
  settings: MacdSettings = TV_MACD,
  formingLast = false,
): MacdPoint[] {
  const srcBars =
    settings.waitForTimeframeCloses && formingLast && bars.length > 0
      ? bars.slice(0, -1)
      : bars;
  if (srcBars.length === 0) return [];
  const closes: Array<number | null> = srcBars.map((b) =>
    Number.isFinite(b.close) ? b.close : null,
  );
  const fast = pineMa(closes, settings.fast, settings.oscMa);
  const slow = pineMa(closes, settings.slow, settings.oscMa);
  const macdLine: Array<number | null> = fast.map((f, i) => {
    const s = slow[i];
    if (f == null || s == null) return null;
    return f - s;
  });
  const signalLine = pineMa(macdLine, settings.signal, settings.signalMa);
  const out: MacdPoint[] = [];
  let prevHist: number | null = null;
  for (let i = 0; i < srcBars.length; i++) {
    const macd = macdLine[i];
    const signal = signalLine[i];
    if (macd == null || signal == null || !Number.isFinite(macd) || !Number.isFinite(signal)) {
      continue;
    }
    const hist = macd - signal;
    out.push({
      time: srcBars[i]!.time,
      macd,
      signal,
      hist,
      histColor: macdHistColor(hist, prevHist),
    });
    prevHist = hist;
  }
  return out;
}

export function isFormingLastBar(bars: ChartBar[], nowMs: number): boolean {
  if (!bars.length) return false;
  const last = bars[bars.length - 1]!;
  const minute = Math.floor(nowMs / 60_000) * 60;
  return last.time === minute;
}
