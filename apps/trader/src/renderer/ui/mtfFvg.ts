import type { ChartBar } from "../../shared/types";

export type IndicatorPoint = { time: number; value: number };

/**
 * Active fair value gap — Zeiierman MTF FVG (CC BY-NC-SA 4.0).
 * https://creativecommons.org/licenses/by-nc-sa/4.0/
 * Chart timeframe when `tfSec` is omitted (Pine `input.timeframe('')`).
 */
export type FvgZone = {
  id: string;
  kind: "bull" | "bear";
  startTime: number;
  endTime: number;
  top: number;
  bottom: number;
  mid: number;
  /** Pine VolumePower buy % — width of the up-color sub-box. */
  buyPct: number;
  /** Pine VolumePower sell % — width of the down-color sub-box. */
  sellPct: number;
};

export type MtfFvgOptions = {
  bodySens?: number;
  mitigatedOnMid?: boolean;
  extendBars?: number;
  /** Butterworth passband ripple (dB) — Pine default 10 */
  rp?: number;
  /** Butterworth cutoff 0–0.5 — Pine default 0.1 */
  fc?: number;
  /**
   * Higher-timeframe bucket in seconds. 0 or ≤ chart bar size = chart timeframe
   * (Pine empty timeframe input).
   */
  tfSec?: number;
};

const DEFAULTS: Required<MtfFvgOptions> = {
  bodySens: 1.0,
  mitigatedOnMid: true,
  extendBars: 10,
  rp: 10,
  fc: 0.1,
  tfSec: 0,
};

function barSec(bars: ChartBar[]): number {
  if (bars.length >= 2) return Math.max(1, bars[1]!.time - bars[0]!.time);
  return 60;
}

function bodySize(b: ChartBar): number {
  return Math.abs(b.close - b.open);
}

function ohlc4(b: ChartBar): number {
  return (b.open + b.high + b.low + b.close) / 4;
}

/** Pine TLine unshift semantics (bull if / bear if / else). */
function pushTLine(
  tLine: number[],
  ohlc4Val: number,
  bullNew: boolean,
  bearNew: boolean,
): void {
  if (bullNew) {
    const prev = tLine[0] ?? 0;
    tLine.unshift((ohlc4Val + prev) / 2);
  }
  if (bearNew) {
    const prev = tLine[0] ?? 0;
    tLine.unshift((ohlc4Val + prev) / 2);
  } else {
    tLine.unshift(tLine[0] ?? 0);
  }
}

/** Pine VolumePower — buy effort (c−l) or sell effort (h−c), as a percent of volume. */
export function volumePower(
  volume: number,
  close: number,
  low: number,
  high: number,
  buy: boolean,
): number {
  if (!(volume > 0) || !(high > low)) return 0;
  const span = buy ? close - low : high - close;
  const raw = volume * (span / (high - low));
  return Math.round((Math.round(raw) / volume) * 100);
}

/**
 * Pine getMTF on the chart (or aggregated) bar: current OHLC vs high[2]/low[2].
 * Body size is abs(close−open); the script names that value `wick`.
 */
function fvgSignalsAt(
  bars: ChartBar[],
  i: number,
  cumBody: number,
  bodySens: number,
  prevBull: boolean,
  prevBear: boolean,
): { bullNew: boolean; bearNew: boolean; bullFvg: boolean; bearFvg: boolean } {
  const cur = bars[i]!;
  const back = bars[i - 2]!;
  const c1 = cur.close;
  const h = cur.high;
  const l = cur.low;
  const h2 = back.high;
  const l2 = back.low;
  const wick = bodySize(cur);
  const avgFvg = cumBody / (i + 1);
  const bullFvg = l > h2 && c1 > h2;
  const bearFvg = h < l2 && c1 < l2;
  const pass = wick >= avgFvg * bodySens;
  return {
    bullFvg,
    bearFvg,
    bullNew: bullFvg && !prevBull && pass,
    bearNew: bearFvg && !prevBear && pass,
  };
}

function aggregateBars(bars: ChartBar[], tfSec: number): ChartBar[] {
  const chartSec = barSec(bars);
  if (!(tfSec > chartSec)) return bars;
  const order: number[] = [];
  const buckets = new Map<number, ChartBar>();
  for (const b of bars) {
    const key = Math.floor(b.time / tfSec) * tfSec;
    const cur = buckets.get(key);
    if (!cur) {
      buckets.set(key, { ...b, time: key });
      order.push(key);
      continue;
    }
    cur.high = Math.max(cur.high, b.high);
    cur.low = Math.min(cur.low, b.low);
    cur.close = b.close;
    cur.volume = (cur.volume ?? 0) + (b.volume ?? 0);
  }
  return order.map((k) => buckets.get(k)!);
}

function butterworthCoeffs(rp: number, fc: number): {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
} {
  const epsilon = Math.sqrt(10 ** (rp / 10) - 1);
  const d = Math.sqrt(1 + epsilon * epsilon);
  const c = 1 / Math.tan(Math.PI * fc);
  const norm = 1 / (1 + d * c + c * c);
  return {
    b0: norm,
    b1: 2 * norm,
    b2: norm,
    a1: 2 * norm * (1 - c * c),
    a2: norm * (1 - d * c + c * c),
  };
}

function isMitigated(
  zone: FvgZone,
  b: ChartBar,
  mitigatedOnMid: boolean,
): boolean {
  if (zone.kind === "bull") {
    return mitigatedOnMid ? b.low <= zone.mid : b.low <= zone.bottom;
  }
  return mitigatedOnMid ? b.high >= zone.mid : b.high >= zone.top;
}

/**
 * Walk session bars and return unmitigated FVG zones (newest first).
 * Pine reference: TT-MTF-FVG-Zeiierman-Zone-Exports.pine
 */
export function computeActiveFvgZones(
  bars: ChartBar[],
  opts: MtfFvgOptions = {},
): FvgZone[] {
  const { bodySens, mitigatedOnMid, extendBars, tfSec } = { ...DEFAULTS, ...opts };
  const source = aggregateBars(bars, tfSec);
  if (source.length < 3) return [];

  const sec = barSec(bars);
  const zones: FvgZone[] = [];
  let prevBull = false;
  let prevBear = false;
  let cumBody = 0;
  let zoneSeq = 0;

  for (let i = 0; i < source.length; i++) {
    const cur = source[i]!;
    cumBody += bodySize(cur);
    if (i < 2) continue;

    const back = source[i - 2]!;
    const c1 = cur.close;
    const h = cur.high;
    const l = cur.low;
    const h2 = back.high;
    const l2 = back.low;
    const wick = bodySize(cur);
    const avgFvg = cumBody / (i + 1);
    const bullFvg = l > h2 && c1 > h2;
    const bearFvg = h < l2 && c1 < l2;
    const pass = wick >= avgFvg * bodySens;
    const buyPct = volumePower(cur.volume ?? 0, c1, l, h, true);
    const sellPct = volumePower(cur.volume ?? 0, c1, l, h, false);
    const endTime = cur.time + extendBars * sec;

    if (bullFvg && !prevBull && pass) {
      zones.unshift({
        id: `bull-${zoneSeq++}`,
        kind: "bull",
        startTime: back.time,
        endTime,
        top: l,
        bottom: h2,
        mid: (l + h2) / 2,
        buyPct,
        sellPct,
      });
    }

    if (bearFvg && !prevBear && pass) {
      zones.unshift({
        id: `bear-${zoneSeq++}`,
        kind: "bear",
        startTime: back.time,
        endTime,
        top: h,
        bottom: l2,
        mid: (l2 + h) / 2,
        buyPct,
        sellPct,
      });
    }

    const mitBar = tfSec > sec ? null : cur;
    if (mitBar) {
      for (let z = zones.length - 1; z >= 0; z--) {
        if (isMitigated(zones[z]!, mitBar, mitigatedOnMid)) zones.splice(z, 1);
      }
    }

    prevBull = bullFvg;
    prevBear = bearFvg;
  }

  if (tfSec > sec) {
    for (const b of bars) {
      for (let z = zones.length - 1; z >= 0; z--) {
        if (b.time < zones[z]!.startTime) continue;
        if (isMitigated(zones[z]!, b, mitigatedOnMid)) zones.splice(z, 1);
      }
    }
  }

  return zones;
}

/** Extend active zone boxes to the current playhead (right edge visible). */
export function extendZonesToPlayhead(zones: FvgZone[], lastBarTime: number): FvgZone[] {
  if (!lastBarTime) return zones;
  return zones.map((z) => ({
    ...z,
    endTime: Math.max(z.endTime, lastBarTime),
  }));
}

/**
 * FVG Trend Filter — Butterworth-smoothed line (Pine showTrend / FVG Trend Filter).
 */
export function computeFvgTrendSeries(
  bars: ChartBar[],
  opts: MtfFvgOptions = {},
): IndicatorPoint[] {
  const { bodySens, rp, fc } = { ...DEFAULTS, ...opts };
  const source = aggregateBars(bars, opts.tfSec ?? 0);
  if (source.length < 3) return [];

  const { b0, b1, b2, a1, a2 } = butterworthCoeffs(rp, fc);
  const tLine: number[] = [0];
  let prevBull = false;
  let prevBear = false;
  let cumBody = 0;

  const raw: Array<{ time: number; src: number }> = [];

  for (let i = 0; i < source.length; i++) {
    cumBody += bodySize(source[i]!);
    if (i < 2) continue;

    const sig = fvgSignalsAt(source, i, cumBody, bodySens, prevBull, prevBear);
    pushTLine(tLine, ohlc4(source[i]!), sig.bullNew, sig.bearNew);

    const trendHead = tLine[0] ?? 0;
    const h = source[i]!.high;
    const l = source[i]!.low;
    raw.push({ time: source[i]!.time, src: (h + l + trendHead) / 3 });

    prevBull = sig.bullFvg;
    prevBear = sig.bearFvg;
  }

  const out: IndicatorPoint[] = [];
  let t1 = 0;
  let t2 = 0;

  for (let j = 0; j < raw.length; j++) {
    const src = raw[j]!.src;
    const src1 = j >= 1 ? raw[j - 1]!.src : src;
    const src2 = j >= 2 ? raw[j - 2]!.src : src;
    const filtered =
      j < 2 ? src : b0 * src + b1 * src1 + b2 * src2 - a1 * t1 - a2 * t2;
    t2 = t1;
    t1 = filtered;
    out.push({ time: raw[j]!.time, value: filtered });
  }

  return out;
}

export function trendLineColor(points: IndicatorPoint[]): string {
  if (points.length < 2) return "#94a3b8";
  const a = points[points.length - 2]!.value;
  const b = points[points.length - 1]!.value;
  if (b > a) return "#00ff00";
  if (b < a) return "#ff0000";
  return "#94a3b8";
}

function barsForFvg(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
): ChartBar[] {
  if (!displayBars.length) return [];
  const cutoff = displayBars[displayBars.length - 1]!.time;
  let base = sessionBars.filter((b) => b.time <= cutoff);
  if (liveBar) {
    const idx = base.findIndex((b) => b.time === liveBar.time);
    if (idx >= 0) base = [...base.slice(0, idx), liveBar];
    else if (liveBar.time <= cutoff) base = [...base, liveBar];
  }
  return base;
}

export function fvgTrendForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
  opts?: MtfFvgOptions,
): IndicatorPoint[] {
  const warmup = barsForFvg(sessionBars, displayBars, liveBar);
  if (!warmup.length) return [];
  const full = computeFvgTrendSeries(warmup, opts);
  const times = new Set(displayBars.map((b) => b.time));
  return full.filter((p) => times.has(p.time));
}

/** Nearest active zone below/above reference price (export plot parity). */
export function nearestFvgZones(
  zones: FvgZone[],
  referencePrice: number,
): { bull: FvgZone | null; bear: FvgZone | null } {
  let bull: FvgZone | null = null;
  let bullDist = Number.POSITIVE_INFINITY;
  let bear: FvgZone | null = null;
  let bearDist = Number.POSITIVE_INFINITY;

  for (const z of zones) {
    if (z.kind === "bull" && referencePrice >= z.bottom) {
      const d = Math.max(referencePrice - z.top, 0);
      if (d < bullDist) {
        bullDist = d;
        bull = z;
      }
    }
    if (z.kind === "bear" && referencePrice <= z.top) {
      const d = Math.max(z.bottom - referencePrice, 0);
      if (d < bearDist) {
        bearDist = d;
        bear = z;
      }
    }
  }

  return { bull, bear };
}

export function fvgZonesForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
  opts?: MtfFvgOptions,
): FvgZone[] {
  const base = barsForFvg(sessionBars, displayBars, liveBar);
  if (!base.length) return [];
  const zones = computeActiveFvgZones(base, opts);
  const lastT = displayBars[displayBars.length - 1]?.time ?? base[base.length - 1]!.time;
  return extendZonesToPlayhead(zones, lastT);
}
