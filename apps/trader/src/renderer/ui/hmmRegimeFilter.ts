import type { ChartBar } from "../../shared/types";

export type IndicatorPoint = { time: number; value: number };

export type HmmRegimeOptions = {
  obsLen?: number;
  statLen?: number;
  muK?: number;
  stick?: number;
  confirmBars?: number;
  domThresh?: number;
  dispLen?: number;
};

/** One bar of HMM Regime Filter output — Pine TT-HMM-Regime-Filter-Market-State parity. */
export type HmmRegimeBar = {
  time: number;
  pUp: number;
  pRange: number;
  pDown: number;
  /** Display-smoothed cumulative ribbon edges 0–100 (c1, c2). */
  ribbonUp: number;
  ribbonRange: number;
  /** 0 up, 1 range, 2 down, -1 uncertain */
  official: number;
  tIn: number;
};

export const HMM_REGIME_UP = "#2fe6c2";
export const HMM_REGIME_RANGE = "#968cb9";
export const HMM_REGIME_DOWN = "#ec4899";

const DEFAULTS: Required<HmmRegimeOptions> = {
  obsLen: 4,
  statLen: 150,
  muK: 1.0,
  stick: 0.97,
  confirmBars: 3,
  domThresh: 0.5,
  dispLen: 3,
};

function gpdf(x: number, m: number, s: number): number {
  if (s <= 0) return 0;
  return Math.exp(-0.5 * Math.pow((x - m) / s, 2)) / s;
}

function emaSeries(values: number[], len: number): number[] {
  if (!values.length) return [];
  const k = 2 / (len + 1);
  const out = [values[0]!];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i]! * k + out[i - 1]! * (1 - k));
  }
  return out;
}

function rollingStdev(values: number[], end: number, win: number): number {
  const start = Math.max(0, end - win + 1);
  const n = end - start + 1;
  if (n < 2) return 0;
  let sum = 0;
  for (let i = start; i <= end; i++) sum += values[i]!;
  const mean = sum / n;
  let v = 0;
  for (let i = start; i <= end; i++) v += (values[i]! - mean) ** 2;
  return Math.sqrt(v / n);
}

function atr14At(bars: ChartBar[], i: number): number {
  if (i < 1) {
    const b = bars[i];
    return b ? b.high - b.low : 0;
  }
  const start = Math.max(1, i - 13);
  let sum = 0;
  let n = 0;
  for (let j = start; j <= i; j++) {
    const tr = Math.max(
      bars[j]!.high - bars[j]!.low,
      Math.abs(bars[j]!.high - bars[j - 1]!.close),
      Math.abs(bars[j]!.low - bars[j - 1]!.close),
    );
    sum += tr;
    n++;
  }
  return n > 0 ? sum / n : 0;
}

/** Full series — causal forward filter + confirmation (Pine parity). */
export function computeHmmRegimeSeries(
  bars: ChartBar[],
  opts?: HmmRegimeOptions,
): HmmRegimeBar[] {
  const o = { ...DEFAULTS, ...opts };
  if (bars.length < 2) return [];

  const al = [1 / 3, 1 / 3, 1 / 3];
  const retRaw: number[] = [];
  const obsRaw: number[] = [];
  const pUpRaw: number[] = [];
  const pRgRaw: number[] = [];
  const pDnRaw: number[] = [];

  for (let i = 0; i < bars.length; i++) {
    const atr = atr14At(bars, i);
    const ret = i > 0 && atr > 0 ? (bars[i]!.close - bars[i - 1]!.close) / atr : 0;
    retRaw.push(ret);
    const obsSeries = emaSeries(retRaw, o.obsLen);
    const obs = obsSeries[i] ?? 0;
    obsRaw.push(obs);
    const sigma = rollingStdev(obsRaw, i, o.statLen);
    const ready = Number.isFinite(obs) && Number.isFinite(sigma) && sigma > 0;

    if (ready) {
      const [a0, a1, a2] = al;
      const off = 1 - o.stick;
      const pr0 = a0 * o.stick + a1 * (off * 0.5) + a2 * (off * 0.25);
      const pr1 = a0 * (off * 0.75) + a1 * o.stick + a2 * (off * 0.75);
      const pr2 = a0 * (off * 0.25) + a1 * (off * 0.5) + a2 * o.stick;
      const mU = o.muK * sigma;
      const e0 = gpdf(obs, mU, sigma);
      const e1 = gpdf(obs, 0, sigma * 0.8);
      const e2 = gpdf(obs, -mU, sigma);
      const u0 = pr0 * e0;
      const u1 = pr1 * e1;
      const u2 = pr2 * e2;
      const tot = u0 + u1 + u2;
      if (tot > 0) {
        al[0] = u0 / tot;
        al[1] = u1 / tot;
        al[2] = u2 / tot;
      }
    }

    const p0 = al[0]!;
    const p1 = al[1]!;
    const p2 = al[2]!;
    pUpRaw.push(p0);
    pRgRaw.push(p1);
    pDnRaw.push(p2);
  }

  const sp0 = emaSeries(pUpRaw, o.dispLen);
  const sp1 = emaSeries(pRgRaw, o.dispLen);
  const sp2 = emaSeries(pDnRaw, o.dispLen);

  const out: HmmRegimeBar[] = [];
  let lastOfficial = -1;
  let lastTIn = 0;
  let candPrev2 = -1;
  let streak2 = 0;

  for (let i = 0; i < bars.length; i++) {
    const p0 = pUpRaw[i]!;
    const p1 = pRgRaw[i]!;
    const p2 = pDnRaw[i]!;
    const raw = p0 >= p1 && p0 >= p2 ? 0 : p1 >= p2 ? 1 : 2;
    const pmax = [p0, p1, p2][raw]!;
    const cand = pmax >= o.domThresh ? raw : -1;
    streak2 = cand === candPrev2 && cand !== -1 ? streak2 + 1 : cand === -1 ? 0 : 1;
    candPrev2 = cand;
    let changed = false;
    if (cand !== -1 && cand !== lastOfficial && streak2 >= o.confirmBars) {
      lastOfficial = cand;
      changed = true;
    }
    lastTIn = changed ? 0 : lastTIn + 1;

    const sden = sp0[i]! + sp1[i]! + sp2[i]!;
    const q0 = sden > 0 ? sp0[i]! / sden : p0;
    const q1 = sden > 0 ? sp1[i]! / sden : p1;

    out.push({
      time: bars[i]!.time,
      pUp: p0,
      pRange: p1,
      pDown: p2,
      ribbonUp: q0 * 100,
      ribbonRange: (q0 + q1) * 100,
      official: lastOfficial,
      tIn: lastTIn,
    });
  }

  return out;
}

export function regimeColor(official: number): string {
  if (official === 0) return HMM_REGIME_UP;
  if (official === 2) return HMM_REGIME_DOWN;
  if (official === 1) return HMM_REGIME_RANGE;
  return "#64748b";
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

export type HmmRegimeDisplay = {
  up: IndicatorPoint[];
  rangeEdge: IndicatorPoint[];
  /** Per-bar official regime color for price-pane tint (optional). */
  barColors: Map<number, string>;
  last: HmmRegimeBar | null;
};

export function hmmRegimeForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
  opts?: HmmRegimeOptions,
): HmmRegimeDisplay {
  const warmup = barsForDisplay(sessionBars, displayBars, liveBar);
  if (!warmup.length) {
    return { up: [], rangeEdge: [], barColors: new Map(), last: null };
  }
  const full = computeHmmRegimeSeries(warmup, opts);
  const times = new Set(displayBars.map((b) => b.time));
  const filtered = full.filter((r) => times.has(r.time));

  const up: IndicatorPoint[] = [];
  const rangeEdge: IndicatorPoint[] = [];
  const barColors = new Map<number, string>();
  for (const r of filtered) {
    up.push({ time: r.time, value: r.ribbonUp });
    rangeEdge.push({ time: r.time, value: r.ribbonRange });
    if (r.official >= 0) barColors.set(r.time, regimeColor(r.official));
  }

  return {
    up,
    rangeEdge,
    barColors,
    last: filtered[filtered.length - 1] ?? null,
  };
}
