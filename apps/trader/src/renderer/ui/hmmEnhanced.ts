import type { ChartBar } from "../../shared/types";

export type IndicatorPoint = { time: number; value: number };

export type HmmEnhancedOptions = {
  length?: number;
  smoothing?: number;
  multiplier?: number;
  zscoreLen?: number;
  adxLen?: number;
  adxSmooth?: number;
  pStayBull?: number;
  pStayBear?: number;
  pStayChop?: number;
  useLearning?: boolean;
  learnRate?: number;
  learnFloor?: number;
  emissionTemp?: number;
  colorSmooth?: number;
};

export type HmmEnhancedBar = {
  time: number;
  basis: number;
  trail: number;
  fast: number;
  slow: number;
  upper: number;
  lower: number;
  trendDir: 1 | -1;
  domState: -1 | 0 | 1;
  pctBull: number;
  pctBear: number;
  pctChop: number;
  barColor: string;
};

const DEFAULTS: Required<HmmEnhancedOptions> = {
  length: 20,
  smoothing: 20,
  multiplier: 1.0,
  zscoreLen: 50,
  adxLen: 14,
  adxSmooth: 14,
  pStayBull: 0.8,
  pStayBear: 0.8,
  pStayChop: 0.6,
  useLearning: true,
  learnRate: 0.05,
  learnFloor: 0.3,
  emissionTemp: 2.0,
  colorSmooth: 0.4,
};

const C_BULL_START = { r: 0, g: 128, b: 128 };
const C_BULL_END = { r: 0, g: 255, b: 0 };
const C_BEAR_START = { r: 255, g: 0, b: 0 };
const C_BEAR_END = { r: 255, g: 165, b: 0 };
const C_CHOP_START = { r: 0, g: 255, b: 255 };
const C_CHOP_END = { r: 0, g: 0, b: 255 };

function hlc3(b: ChartBar): number {
  return (b.high + b.low + b.close) / 3;
}

function wma(values: number[], end: number, len: number): number {
  const start = Math.max(0, end - len + 1);
  let num = 0;
  let den = 0;
  let w = 1;
  for (let i = end; i >= start; i--) {
    num += values[i]! * w;
    den += w;
    w++;
  }
  return den > 0 ? num / den : values[end]!;
}

function sma(values: number[], end: number, len: number): number {
  const start = Math.max(0, end - len + 1);
  let sum = 0;
  let n = 0;
  for (let i = start; i <= end; i++) {
    sum += values[i]!;
    n++;
  }
  return n > 0 ? sum / n : values[end]!;
}

function stdev(values: number[], end: number, len: number): number {
  const start = Math.max(0, end - len + 1);
  const n = end - start + 1;
  if (n < 2) return 0;
  let sum = 0;
  for (let i = start; i <= end; i++) sum += values[i]!;
  const mean = sum / n;
  let v = 0;
  for (let i = start; i <= end; i++) v += (values[i]! - mean) ** 2;
  return Math.sqrt(v / n);
}

function trueRangeSma(bars: ChartBar[], end: number, smooth: number): number {
  const start = Math.max(1, end - smooth + 1);
  let sum = 0;
  let n = 0;
  for (let i = start; i <= end; i++) {
    const tr = Math.max(
      bars[i]!.high - bars[i]!.low,
      Math.abs(bars[i]!.high - bars[i - 1]!.close),
      Math.abs(bars[i]!.low - bars[i - 1]!.close),
    );
    sum += tr;
    n++;
  }
  return n > 0 ? sum / n : 0;
}

function atr14(bars: ChartBar[], end: number): number {
  if (end < 1) {
    const b = bars[end];
    return b ? b.high - b.low : 0;
  }
  const start = Math.max(1, end - 13);
  let sum = 0;
  let n = 0;
  for (let i = start; i <= end; i++) {
    const tr = Math.max(
      bars[i]!.high - bars[i]!.low,
      Math.abs(bars[i]!.high - bars[i - 1]!.close),
      Math.abs(bars[i]!.low - bars[i - 1]!.close),
    );
    sum += tr;
    n++;
  }
  return n > 0 ? sum / n : 0;
}

function rmaNext(prev: number | null, value: number, len: number, seed: number): number {
  if (prev == null) return seed;
  return (prev * (len - 1) + value) / len;
}

/** Wilder-style DMI/ADX — causal series aligned to bars index. */
function buildAdxSeries(bars: ChartBar[], len: number, smooth: number): number[] {
  const adx: number[] = [];
  let trRma: number | null = null;
  let pDmRma: number | null = null;
  let mDmRma: number | null = null;
  let dxRma: number | null = null;
  let trSeed = 0;
  let pSeed = 0;
  let mSeed = 0;
  let dxSeed = 0;
  let trCount = 0;
  let dxCount = 0;

  for (let i = 0; i < bars.length; i++) {
    if (i === 0) {
      adx.push(0);
      continue;
    }
    const tr = Math.max(
      bars[i]!.high - bars[i]!.low,
      Math.abs(bars[i]!.high - bars[i - 1]!.close),
      Math.abs(bars[i]!.low - bars[i - 1]!.close),
    );
    const up = bars[i]!.high - bars[i - 1]!.high;
    const dn = bars[i - 1]!.low - bars[i]!.low;
    const pDm = up > dn && up > 0 ? up : 0;
    const mDm = dn > up && dn > 0 ? dn : 0;

    trCount++;
    trSeed += tr;
    pSeed += pDm;
    mSeed += mDm;

    if (trCount < len) {
      adx.push(0);
      continue;
    }
    if (trCount === len) {
      trRma = trSeed / len;
      pDmRma = pSeed / len;
      mDmRma = mSeed / len;
    } else {
      trRma = rmaNext(trRma, tr, len, trSeed / len);
      pDmRma = rmaNext(pDmRma, pDm, len, pSeed / len);
      mDmRma = rmaNext(mDmRma, mDm, len, mSeed / len);
    }

    const diP = trRma! > 0 ? (100 * pDmRma!) / trRma! : 0;
    const diM = trRma! > 0 ? (100 * mDmRma!) / trRma! : 0;
    const dx = diP + diM > 0 ? (100 * Math.abs(diP - diM)) / (diP + diM) : 0;

    dxCount++;
    dxSeed += dx;
    if (dxCount < smooth) {
      adx.push(0);
      continue;
    }
    if (dxCount === smooth) {
      dxRma = dxSeed / smooth;
    } else {
      dxRma = rmaNext(dxRma, dx, smooth, dxSeed / smooth);
    }
    adx.push(dxRma ?? 0);
  }
  return adx;
}

function pdf(x: number, mu: number, sigma: number): number {
  const s = Math.max(sigma, 0.01);
  return (1 / (Math.sqrt(2 * Math.PI) * s)) * Math.exp(-Math.pow(x - mu, 2) / (2 * s * s));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function gradientRgb(
  pct: number,
  start: { r: number; g: number; b: number },
  end: { r: number; g: number; b: number },
): string {
  const t = Math.max(0, Math.min(1, (pct - 33) / (100 - 33)));
  const r = Math.round(lerp(start.r, end.r, t));
  const g = Math.round(lerp(start.g, end.g, t));
  const b = Math.round(lerp(start.b, end.b, t));
  return `rgb(${r},${g},${b})`;
}

/** Pine HMM Enhanced parity — adaptive trend + 3-state Bayesian HMM. */
export function computeHmmEnhancedSeries(
  bars: ChartBar[],
  opts?: HmmEnhancedOptions,
): HmmEnhancedBar[] {
  const o = { ...DEFAULTS, ...opts };
  if (!bars.length) return [];

  const src = bars.map(hlc3);
  const basisArr: number[] = [];
  const trailArr: number[] = [];
  const fastArr: number[] = [];
  const slowArr: number[] = [];
  const upperArr: number[] = [];
  const lowerArr: number[] = [];
  const trendDirArr: (1 | -1)[] = [];

  let level: number | null = null;
  let trend: 1 | -1 = 1;
  const volSeries: number[] = [];

  for (let i = 0; i < bars.length; i++) {
    const fast = wma(src, i, o.length);
    const slow = wma(src, i, o.length * 2);
    const basis = (fast + slow) / 2;
    basisArr.push(basis);

    volSeries.push(trueRangeSma(bars, i, o.smoothing));
    const sm = wma(volSeries, i, o.smoothing);
    const upper = basis + sm * o.multiplier;
    const lower = basis - sm * o.multiplier;
    fastArr.push(fast);
    slowArr.push(slow);
    upperArr.push(upper);
    lowerArr.push(lower);

    if (level == null) {
      trend = bars[i]!.close > basis ? 1 : -1;
      level = trend === 1 ? lower : upper;
    } else if (trend === 1) {
      if (bars[i]!.close < level) {
        trend = -1;
        level = upper;
      } else {
        level = lower;
      }
    } else if (bars[i]!.close > level) {
      trend = 1;
      level = lower;
    } else {
      level = upper;
    }

    trailArr.push(level);
    trendDirArr.push(trend);
  }

  let muBullTpos = 1.0;
  let muBullSlope = 0.7;
  let muBullAdx = 0.5;
  let muBearTpos = -1.0;
  let muBearSlope = -0.7;
  let muBearAdx = 0.5;
  let muChopTpos = 0;
  let muChopSlope = 0;
  let muChopAdx = -0.5;
  let sigBull = 1;
  let sigBear = 1;
  let sigChop = 1;

  let probBull = 1 / 3;
  let probBear = 1 / 3;
  let probChop = 1 / 3;

  let sR = 128;
  let sG = 128;
  let sB = 128;
  let colorSeeded = false;

  const transBullBear = (1 - o.pStayBull) * 0.2;
  const transBullChop = (1 - o.pStayBull) * 0.8;
  const transBearBull = (1 - o.pStayBear) * 0.2;
  const transBearChop = (1 - o.pStayBear) * 0.8;
  const transChopBull = (1 - o.pStayChop) * 0.5;
  const transChopBear = (1 - o.pStayChop) * 0.5;
  const tempInv = 1 / o.emissionTemp;

  const rawTposHist: number[] = [];
  const rawSlopeHist: number[] = [];
  const adxSeries = buildAdxSeries(bars, o.adxLen, o.adxSmooth);

  const out: HmmEnhancedBar[] = [];

  for (let i = 0; i < bars.length; i++) {
    const atr = atr14(bars, i);
    const rawTpos = atr > 0 ? (bars[i]!.close - trailArr[i]!) / atr : 0;
    rawTposHist.push(rawTpos);
    const tposMean = sma(rawTposHist, i, o.zscoreLen);
    const tposStd = stdev(rawTposHist, i, o.zscoreLen);
    const obsTpos = tposStd > 0 ? (rawTpos - tposMean) / tposStd : 0;

    const basisLag = i >= o.length ? basisArr[i - o.length]! : basisArr[i]!;
    const rawSlope = atr > 0 ? (basisArr[i]! - basisLag) / atr : 0;
    rawSlopeHist.push(rawSlope);
    const slopeMean = sma(rawSlopeHist, i, o.zscoreLen);
    const slopeStd = stdev(rawSlopeHist, i, o.zscoreLen);
    const obsSlope = slopeStd > 0 ? (rawSlope - slopeMean) / slopeStd : 0;

    const adx = adxSeries[i] ?? 0;
    const adxMean = sma(adxSeries, i, o.zscoreLen);
    const adxStd = stdev(adxSeries, i, o.zscoreLen);
    const obsAdx = adxStd > 0 ? (adx - adxMean) / adxStd : 0;

    const rawBull =
      pdf(obsTpos, muBullTpos, sigBull) *
      pdf(obsSlope, muBullSlope, sigBull) *
      pdf(obsAdx, muBullAdx, sigBull);
    const rawBear =
      pdf(obsTpos, muBearTpos, sigBear) *
      pdf(obsSlope, muBearSlope, sigBear) *
      pdf(obsAdx, muBearAdx, sigBear);
    const rawChop =
      pdf(obsTpos, muChopTpos, sigChop) *
      pdf(obsSlope, muChopSlope, sigChop) *
      pdf(obsAdx, muChopAdx, sigChop);

    const likeBull = Math.pow(Math.max(rawBull, 1e-30), tempInv);
    const likeBear = Math.pow(Math.max(rawBear, 1e-30), tempInv);
    const likeChop = Math.pow(Math.max(rawChop, 1e-30), tempInv);

    const priorBull =
      probBull * o.pStayBull + probBear * transBearBull + probChop * transChopBull;
    const priorBear =
      probBull * transBullBear + probBear * o.pStayBear + probChop * transChopBear;
    const priorChop =
      probBull * transBullChop + probBear * transBearChop + probChop * o.pStayChop;

    const postBull = priorBull * likeBull;
    const postBear = priorBear * likeBear;
    const postChop = priorChop * likeChop;
    const total = postBull + postBear + postChop;
    if (total > 0) {
      probBull = postBull / total;
      probBear = postBear / total;
      probChop = postChop / total;
    }

    const pctBull = probBull * 100;
    const pctBear = probBear * 100;
    const pctChop = probChop * 100;

    if (o.useLearning) {
      if (probBull > 0.5) {
        muBullTpos += o.learnRate * (obsTpos - muBullTpos);
        muBullSlope += o.learnRate * (obsSlope - muBullSlope);
        muBullAdx += o.learnRate * (obsAdx - muBullAdx);
        const res =
          (Math.abs(obsTpos - muBullTpos) +
            Math.abs(obsSlope - muBullSlope) +
            Math.abs(obsAdx - muBullAdx)) /
          3;
        sigBull = Math.max(o.learnFloor, sigBull + o.learnRate * (res - sigBull));
      }
      if (probBear > 0.5) {
        muBearTpos += o.learnRate * (obsTpos - muBearTpos);
        muBearSlope += o.learnRate * (obsSlope - muBearSlope);
        muBearAdx += o.learnRate * (obsAdx - muBearAdx);
        const res =
          (Math.abs(obsTpos - muBearTpos) +
            Math.abs(obsSlope - muBearSlope) +
            Math.abs(obsAdx - muBearAdx)) /
          3;
        sigBear = Math.max(o.learnFloor, sigBear + o.learnRate * (res - sigBear));
      }
      if (probChop > 0.5) {
        muChopTpos += o.learnRate * (obsTpos - muChopTpos);
        muChopSlope += o.learnRate * (obsSlope - muChopSlope);
        muChopAdx += o.learnRate * (obsAdx - muChopAdx);
        const res =
          (Math.abs(obsTpos - muChopTpos) +
            Math.abs(obsSlope - muChopSlope) +
            Math.abs(obsAdx - muChopAdx)) /
          3;
        sigChop = Math.max(o.learnFloor, sigChop + o.learnRate * (res - sigChop));
      }
    }

    const domState: -1 | 0 | 1 =
      pctBull > pctBear && pctBull > pctChop
        ? 1
        : pctBear > pctBull && pctBear > pctChop
          ? -1
          : 0;

    const target =
      domState === 1
        ? gradientRgb(pctBull, C_BULL_START, C_BULL_END)
        : domState === -1
          ? gradientRgb(pctBear, C_BEAR_START, C_BEAR_END)
          : gradientRgb(pctChop, C_CHOP_START, C_CHOP_END);

    const m = target.match(/rgb\((\d+),(\d+),(\d+)\)/);
    const tr = m ? Number(m[1]) : 128;
    const tg = m ? Number(m[2]) : 128;
    const tb = m ? Number(m[3]) : 128;
    if (!colorSeeded) {
      sR = tr;
      sG = tg;
      sB = tb;
      colorSeeded = true;
    } else {
      sR += (tr - sR) * o.colorSmooth;
      sG += (tg - sG) * o.colorSmooth;
      sB += (tb - sB) * o.colorSmooth;
    }
    const barColor = `rgb(${Math.round(sR)},${Math.round(sG)},${Math.round(sB)})`;

    out.push({
      time: bars[i]!.time,
      basis: basisArr[i]!,
      trail: trailArr[i]!,
      fast: fastArr[i]!,
      slow: slowArr[i]!,
      upper: upperArr[i]!,
      lower: lowerArr[i]!,
      trendDir: trendDirArr[i]!,
      domState,
      pctBull,
      pctBear,
      pctChop,
      barColor,
    });
  }

  return out;
}

function barsForDisplay(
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

export type HmmEnhancedDisplay = {
  basis: IndicatorPoint[];
  /** Locked bull trail dots — one series, fixed green (never recolored). */
  trailBull: IndicatorPoint[];
  /** Locked bear trail dots — one series, fixed orange (never recolored). */
  trailBear: IndicatorPoint[];
  fast: IndicatorPoint[];
  slow: IndicatorPoint[];
  upper: IndicatorPoint[];
  lower: IndicatorPoint[];
  barColors: Map<number, string>;
  last: HmmEnhancedBar | null;
};

export const HMM_RIBBON_FAST = "#ffeb3b";
export const HMM_RIBBON_SLOW = "#ff9800";
export const HMM_ENVELOPE_UP = "rgba(239, 83, 80, 0.55)";
export const HMM_ENVELOPE_LO = "rgba(156, 39, 176, 0.55)";
export const HMM_TRAIL_BULL = "#00e676";
export const HMM_TRAIL_BEAR = "#ff7043";

export function hmmEnhancedForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
  opts?: HmmEnhancedOptions,
): HmmEnhancedDisplay {
  const warmup = barsForDisplay(sessionBars, displayBars, liveBar);
  if (!warmup.length) {
    return {
      basis: [],
      trailBull: [],
      trailBear: [],
      fast: [],
      slow: [],
      upper: [],
      lower: [],
      barColors: new Map(),
      last: null,
    };
  }
  const full = computeHmmEnhancedSeries(warmup, opts);
  const times = new Set(displayBars.map((b) => b.time));
  const filtered = full.filter((r) => times.has(r.time));

  const basis: IndicatorPoint[] = [];
  const trailBull: IndicatorPoint[] = [];
  const trailBear: IndicatorPoint[] = [];
  const fast: IndicatorPoint[] = [];
  const slow: IndicatorPoint[] = [];
  const upper: IndicatorPoint[] = [];
  const lower: IndicatorPoint[] = [];
  const barColors = new Map<number, string>();
  for (const r of filtered) {
    const forming =
      liveBar != null && liveBar.time === r.time && liveBar.partial === true;
    basis.push({ time: r.time, value: r.basis });
    fast.push({ time: r.time, value: r.fast });
    slow.push({ time: r.time, value: r.slow });
    upper.push({ time: r.time, value: r.upper });
    lower.push({ time: r.time, value: r.lower });
    barColors.set(r.time, r.barColor);
    // Trail dot color locks at bar close — skip forming bar.
    if (forming) continue;
    if (r.trendDir === 1) trailBull.push({ time: r.time, value: r.trail });
    else trailBear.push({ time: r.time, value: r.trail });
  }

  return {
    basis,
    trailBull,
    trailBear,
    fast,
    slow,
    upper,
    lower,
    barColors,
    last: filtered[filtered.length - 1] ?? null,
  };
}

export function hmmEnhancedBasisColor(domState: -1 | 0 | 1): string {
  if (domState === 1) return "#00ff00";
  if (domState === -1) return "#ffa500";
  return "#0000ff";
}

export function hmmEnhancedTrailColor(trendDir: 1 | -1): string {
  return trendDir === 1 ? HMM_TRAIL_BULL : HMM_TRAIL_BEAR;
}
