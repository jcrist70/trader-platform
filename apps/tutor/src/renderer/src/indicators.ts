import type { ChartBar } from "@tt/shared";

export type IndicatorPoint = { time: number; value: number };

export type MacdSeries = {
  macd: IndicatorPoint[];
  signal: IndicatorPoint[];
  histogram: Array<{ time: number; value: number; color?: string }>;
};

export type BollingerSeries = {
  mid: IndicatorPoint[];
  upper: IndicatorPoint[];
  lower: IndicatorPoint[];
};

const MACD_HIST_UP = "#26a69a";
const MACD_HIST_DN = "#ef5350";

/**
 * RTH open (09:30 America/New_York) as unix seconds for the ET calendar day of `unixSec`.
 * ATVC parity — VWAP must not accumulate warmup / premarket.
 */
export function rthOpenSecForUnixSec(unixSec: number): number {
  const ms = unixSec * 1000;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const y = Number(parts.year);
  const mo = Number(parts.month);
  const d = Number(parts.day);
  const want = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")} 09:30`;
  const wallFmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const base = Date.UTC(y, mo - 1, d, 9, 30);
  for (let deltaMin = -900; deltaMin <= 900; deltaMin++) {
    const cand = new Date(base + deltaMin * 60_000);
    const p = Object.fromEntries(wallFmt.formatToParts(cand).map((x) => [x.type, x.value]));
    const hour = p.hour === "24" ? "00" : p.hour;
    const got = `${p.year}-${p.month}-${p.day} ${hour}:${p.minute}`;
    if (got === want) return Math.floor(cand.getTime() / 1000);
  }
  return Math.floor(base / 1000);
}

/** TradingView-style EMA: seeded from bar 0 close (ATVC computeEma). */
export function computeEma(bars: ChartBar[], length: number): IndicatorPoint[] {
  if (length < 1 || !bars.length) return [];
  const k = 2 / (length + 1);
  const out: IndicatorPoint[] = [];
  let ema = bars[0]!.close;
  for (let i = 0; i < bars.length; i++) {
    const close = bars[i]!.close;
    ema = i === 0 ? close : close * k + ema * (1 - k);
    out.push({ time: bars[i]!.time, value: ema });
  }
  return out;
}

/**
 * Session VWAP: resets at each RTH open.
 * Warmup / pre-open bars skipped (ATVC computeVwap).
 */
export function computeVwap(bars: ChartBar[]): IndicatorPoint[] {
  let cumPv = 0;
  let cumV = 0;
  let sessionOpenSec: number | null = null;
  const out: IndicatorPoint[] = [];
  for (const b of bars) {
    const openSec = rthOpenSecForUnixSec(b.time);
    if (sessionOpenSec == null || openSec !== sessionOpenSec) {
      sessionOpenSec = openSec;
      cumPv = 0;
      cumV = 0;
    }
    if (b.time < openSec) continue;
    const tp = (b.high + b.low + b.close) / 3;
    const vol = b.volume ?? 0;
    cumPv += tp * vol;
    cumV += vol;
    out.push({ time: b.time, value: cumV > 0 ? cumPv / cumV : tp });
  }
  return out;
}

/** SMA-seeded EMA series used by MACD (ATVC emaFromValues). */
function emaFromValues(values: number[], period: number): number[] {
  if (values.length < period) return [];
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i]!;
  let ema = sum / period;
  out.push(ema);
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = values[i]! * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

/** Standard MACD (12, 26, 9) on close — ATVC parity. */
export function computeMacd(bars: ChartBar[]): MacdSeries {
  const empty: MacdSeries = { macd: [], signal: [], histogram: [] };
  if (bars.length < 26) return empty;

  const closes = bars.map((b) => b.close);
  const ema12 = emaFromValues(closes, 12);
  const ema26 = emaFromValues(closes, 26);
  const start12 = 12 - 1;
  const start26 = 26 - 1;

  const macdRaw: number[] = [];
  const macdTimes: number[] = [];
  for (let barIdx = start26; barIdx < bars.length; barIdx++) {
    macdRaw.push(ema12[barIdx - start12]! - ema26[barIdx - start26]!);
    macdTimes.push(bars[barIdx]!.time);
  }

  const signalRaw = emaFromValues(macdRaw, 9);
  const signalStart = macdRaw.length - signalRaw.length;

  const macd: IndicatorPoint[] = [];
  const signal: IndicatorPoint[] = [];
  const histogram: MacdSeries["histogram"] = [];

  for (let i = 0; i < signalRaw.length; i++) {
    const macdIdx = signalStart + i;
    const m = macdRaw[macdIdx]!;
    const s = signalRaw[i]!;
    const t = macdTimes[macdIdx]!;
    const hist = m - s;
    macd.push({ time: t, value: m });
    signal.push({ time: t, value: s });
    histogram.push({
      time: t,
      value: hist,
      color: hist >= 0 ? MACD_HIST_UP : MACD_HIST_DN,
    });
  }

  return { macd, signal, histogram };
}

/** Bollinger Bands: SMA(length) ± mult * population stdev — ATVC parity. */
export function computeBollinger(bars: ChartBar[], length = 20, mult = 2): BollingerSeries {
  const empty: BollingerSeries = { mid: [], upper: [], lower: [] };
  if (length < 2 || !bars.length || bars.length < length) return empty;

  const mid: IndicatorPoint[] = [];
  const upper: IndicatorPoint[] = [];
  const lower: IndicatorPoint[] = [];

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

function sessionBarsForIndicators(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
): ChartBar[] {
  if (!sessionBars.length || !displayBars.length) return [];
  const cutoff = displayBars[displayBars.length - 1]!.time;
  let base = sessionBars.filter((b) => b.time <= cutoff);
  if (liveBar) {
    const idx = base.findIndex((b) => b.time === liveBar.time);
    if (idx >= 0) base = [...base.slice(0, idx), liveBar];
    else base = [...base, liveBar];
  }
  return base;
}

function filterToDisplayTimes<T extends { time: number }>(
  series: T[],
  displayBars: ChartBar[],
): T[] {
  if (!displayBars.length) return [];
  const times = new Set(displayBars.map((b) => b.time));
  return series.filter((p) => times.has(p.time));
}

/** EMA/VWAP on warmup+session, filtered to visible display times (ATVC). */
export function indicatorSeriesForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  kind: "ema9" | "ema20" | "ema50" | "vwap",
  liveBar?: ChartBar | null,
): IndicatorPoint[] {
  const warmup = sessionBarsForIndicators(sessionBars, displayBars, liveBar);
  if (!warmup.length || !displayBars.length) return [];

  const full =
    kind === "vwap"
      ? computeVwap(warmup)
      : computeEma(warmup, kind === "ema9" ? 9 : kind === "ema20" ? 20 : 50);

  const byTime = new Map(full.map((p) => [p.time, p]));
  const out: IndicatorPoint[] = [];
  for (const bar of displayBars) {
    const pt = byTime.get(bar.time);
    if (pt) out.push(pt);
  }
  return out;
}

export function macdForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
): MacdSeries {
  const warmup = sessionBarsForIndicators(sessionBars, displayBars, liveBar);
  if (!warmup.length) return { macd: [], signal: [], histogram: [] };
  const full = computeMacd(warmup);
  return {
    macd: filterToDisplayTimes(full.macd, displayBars),
    signal: filterToDisplayTimes(full.signal, displayBars),
    histogram: filterToDisplayTimes(full.histogram, displayBars),
  };
}

export function bollingerForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
  length = 20,
  mult = 2,
): BollingerSeries {
  const warmup = sessionBarsForIndicators(sessionBars, displayBars, liveBar);
  if (!warmup.length) return { mid: [], upper: [], lower: [] };
  const full = computeBollinger(warmup, length, mult);
  return {
    mid: filterToDisplayTimes(full.mid, displayBars),
    upper: filterToDisplayTimes(full.upper, displayBars),
    lower: filterToDisplayTimes(full.lower, displayBars),
  };
}

const VOL_UP = "#26a69a";
const VOL_DN = "#ef5350";

export type VolumeHistPoint = { time: number; value: number; color: string };

/**
 * Buy/Sell volume from SIP tick-rule footprint map (real prints).
 * Bars with no footprint are omitted — no close-location invent.
 * Sell values are negated for diverging display (green up / red down, common zero).
 */
export function buyVolForDisplay(
  displayBars: ChartBar[],
  footprints: Map<number, { buyVol: number; sellVol: number }>,
  liveBar?: ChartBar | null,
  liveFp?: { time: number; buyVol: number; sellVol: number } | null,
): VolumeHistPoint[] {
  return sideVolForDisplay(displayBars, footprints, liveBar, liveFp, "buy");
}

export function sellVolForDisplay(
  displayBars: ChartBar[],
  footprints: Map<number, { buyVol: number; sellVol: number }>,
  liveBar?: ChartBar | null,
  liveFp?: { time: number; buyVol: number; sellVol: number } | null,
): VolumeHistPoint[] {
  return sideVolForDisplay(displayBars, footprints, liveBar, liveFp, "sell");
}

/**
 * Δ = buyVol − sellVol from SIP tick-rule footprint (same as FootprintBar.delta).
 * Bars with no footprint are omitted — no invent.
 */
export function deltaVolForDisplay(
  displayBars: ChartBar[],
  footprints: Map<number, { buyVol: number; sellVol: number; delta?: number }>,
  liveBar?: ChartBar | null,
  liveFp?: { time: number; buyVol: number; sellVol: number; delta?: number } | null,
): VolumeHistPoint[] {
  const out: VolumeHistPoint[] = [];
  for (const b of displayBars) {
    let fp = footprints.get(b.time);
    if (liveBar && liveFp && liveBar.time === b.time && liveFp.time === b.time) {
      fp = liveFp;
    }
    if (!fp) continue;
    const value =
      typeof fp.delta === "number" && Number.isFinite(fp.delta)
        ? fp.delta
        : fp.buyVol - fp.sellVol;
    out.push({
      time: b.time,
      value,
      color: value >= 0 ? VOL_UP : VOL_DN,
    });
  }
  return out;
}

function sideVolForDisplay(
  displayBars: ChartBar[],
  footprints: Map<number, { buyVol: number; sellVol: number }>,
  liveBar: ChartBar | null | undefined,
  liveFp: { time: number; buyVol: number; sellVol: number } | null | undefined,
  side: "buy" | "sell",
): VolumeHistPoint[] {
  const color = side === "buy" ? VOL_UP : VOL_DN;
  const out: VolumeHistPoint[] = [];
  for (const b of displayBars) {
    let fp = footprints.get(b.time);
    if (liveBar && liveFp && liveBar.time === b.time && liveFp.time === b.time) {
      fp = liveFp;
    }
    if (!fp) continue;
    const raw = side === "buy" ? fp.buyVol : fp.sellVol;
    if (!(raw > 0)) continue;
    // Diverging hist: buy +up, sell −down from common zero (presentation only).
    const value = side === "buy" ? raw : -raw;
    out.push({ time: b.time, value, color });
  }
  return out;
}
