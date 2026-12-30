/** Deterministic indicator helpers for reference strategies. */

export function emaSeries(closes: number[], period: number): number[] {
  if (closes.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = closes[0]!;
  out.push(prev);
  for (let i = 1; i < closes.length; i++) {
    prev = closes[i]! * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function smaAt(closes: number[], period: number, i: number): number | null {
  if (i + 1 < period) return null;
  let sum = 0;
  for (let j = i - period + 1; j <= i; j++) sum += closes[j]!;
  return sum / period;
}

/** Wilder RSI; returns series aligned to closes (early values nullish as NaN). */
export function rsiSeries(closes: number[], period: number): number[] {
  const out: number[] = new Array(closes.length).fill(Number.NaN);
  if (closes.length < period + 1) return out;

  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function round(n: number, d = 4): number {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

export function highestHigh(bars: { high: number }[], from: number, to: number): number {
  let m = -Infinity;
  for (let i = from; i <= to; i++) m = Math.max(m, bars[i]!.high);
  return m;
}

export function lowestLow(bars: { low: number }[], from: number, to: number): number {
  let m = Infinity;
  for (let i = from; i <= to; i++) m = Math.min(m, bars[i]!.low);
  return m;
}

/** Population stdev Bollinger (matches desk chart BB). NaN until period filled. */
export function bollingerAt(
  closes: number[],
  i: number,
  period: number,
  mult: number,
): { mid: number; upper: number; lower: number; stdev: number } | null {
  if (i + 1 < period || period < 2) return null;
  let sum = 0;
  for (let j = i - period + 1; j <= i; j++) sum += closes[j]!;
  const mid = sum / period;
  let varSum = 0;
  for (let j = i - period + 1; j <= i; j++) {
    const d = closes[j]! - mid;
    varSum += d * d;
  }
  const stdev = Math.sqrt(varSum / period);
  return {
    mid,
    upper: mid + mult * stdev,
    lower: mid - mult * stdev,
    stdev,
  };
}

/** MACD line / signal / histogram at each index (NaN until ready). */
export function macdSeries(
  closes: number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9,
): { macd: number[]; signal: number[]; hist: number[] } {
  const n = closes.length;
  const macd = new Array(n).fill(Number.NaN);
  const signal = new Array(n).fill(Number.NaN);
  const hist = new Array(n).fill(Number.NaN);
  if (n < slow) return { macd, signal, hist };

  const emaFast = emaSeries(closes, fast);
  const emaSlow = emaSeries(closes, slow);
  const macdRaw: number[] = [];
  const macdIdx: number[] = [];
  for (let i = slow - 1; i < n; i++) {
    const m = emaFast[i]! - emaSlow[i]!;
    macd[i] = m;
    macdRaw.push(m);
    macdIdx.push(i);
  }
  const sigEma = emaSeries(macdRaw, signalPeriod);
  const sigStart = macdRaw.length - sigEma.length;
  for (let s = 0; s < sigEma.length; s++) {
    const i = macdIdx[sigStart + s]!;
    signal[i] = sigEma[s]!;
    hist[i] = macd[i]! - signal[i]!;
  }
  return { macd, signal, hist };
}
