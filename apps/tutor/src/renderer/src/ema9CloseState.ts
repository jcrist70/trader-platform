import type { ChartBar } from "@tt/shared";
import { computeEma, rthOpenSecForUnixSec } from "./indicators";

export const SLOPE_FONT_OPTIONS = ["Tiny", "Small", "Normal", "Large", "Huge"] as const;
export type SlopeFontSize = (typeof SLOPE_FONT_OPTIONS)[number];

export type SlopeTone = "up" | "down" | "flat";

export type Ema9CloseStateSettings = {
  /** Least-squares window on EMA values, candles. Pine `slopeLength`. */
  slopeLength: number;
  /** |slope| above this is green. Pine `slopeGreen`. */
  slopeGreen: number;
  /** |slope| below this is red. Pine `slopeRed`. */
  slopeRed: number;
  slopeFont: SlopeFontSize;
  /** |ema9Slope − ema20Slope| ≤ this → parallel. Pine `parallelTol`. */
  parallelTol: number;
};

export const DEFAULT_EMA9_CLOSE_STATE_SETTINGS: Ema9CloseStateSettings = {
  slopeLength: 3,
  slopeGreen: 0.003,
  slopeRed: 0.0025,
  slopeFont: "Small",
  parallelTol: 0.0005,
};

export type Ema9CloseStateView = {
  ready: boolean;
  reason: string;
  longCondition: boolean;
  shortCondition: boolean;
  ema9Slope: number | null;
  ema20Slope: number | null;
  parallel: boolean;
  slopeTone: SlopeTone;
  ema20SlopeTone: SlopeTone;
  signalClose: number | null;
  signalEma9: number | null;
  signalEma20: number | null;
  signalTime: number | null;
  usedClosedBar: boolean;
  closedBarCount: number;
  warmupCount: number;
  settings: Ema9CloseStateSettings;
  signature: string;
};

/** TradingView table text_size integers (docs: tiny=8, small=10, normal=14, large=20, huge=36). */
export const SLOPE_FONT_PX: Record<SlopeFontSize, number> = {
  Tiny: 8,
  Small: 10,
  Normal: 14,
  Large: 20,
  Huge: 36,
};

function emptyView(
  settings: Ema9CloseStateSettings,
  reason: string,
  extras: Partial<Ema9CloseStateView> = {},
): Ema9CloseStateView {
  const view: Ema9CloseStateView = {
    ready: false,
    reason,
    longCondition: false,
    shortCondition: false,
    ema9Slope: null,
    ema20Slope: null,
    parallel: false,
    slopeTone: "flat",
    ema20SlopeTone: "flat",
    signalClose: null,
    signalEma9: null,
    signalEma20: null,
    signalTime: null,
    usedClosedBar: true,
    closedBarCount: extras.closedBarCount ?? 0,
    warmupCount: extras.warmupCount ?? 0,
    settings,
    signature: "",
  };
  return { ...view, ...extras, signature: extras.signature ?? viewSignature(view) };
}

/**
 * OLS slope of `values[endIndex-length+1 … endIndex]` vs x = 0..length-1.
 * Equals Pine `ta.linreg(src, length, 0) - ta.linreg(src, length, 1)`
 * (price units per candle).
 */
export function linregSlope(values: number[], endIndex: number, length: number): number | null {
  if (length < 2 || endIndex < 0 || !values.length) return null;
  const start = endIndex - length + 1;
  if (start < 0) return null;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < length; i++) {
    const y = values[start + i];
    if (y == null || !Number.isFinite(y)) return null;
    const x = i;
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const denom = length * sumXX - sumX * sumX;
  if (denom === 0) return null;
  return (length * sumXY - sumX * sumY) / denom;
}

export function slopeTone(absSlope: number, slopeGreen: number, slopeRed: number): SlopeTone {
  if (absSlope > slopeGreen) return "up";
  if (absSlope < slopeRed) return "down";
  return "flat";
}

/** Pine `str.tostring(slope, "#.#####")`. */
export function formatEmaSlope(n: number): string {
  return n.toFixed(5);
}

export function normalizeEma9CloseStateSettings(raw: unknown): Ema9CloseStateSettings {
  const src =
    raw && typeof raw === "object" ? (raw as Partial<Ema9CloseStateSettings>) : {};
  const slopeLength = Number(src.slopeLength);
  const slopeGreen = Number(src.slopeGreen);
  const slopeRed = Number(src.slopeRed);
  const parallelTol = Number(src.parallelTol);
  const font = src.slopeFont;
  return {
    slopeLength: Number.isFinite(slopeLength) ? Math.max(2, Math.floor(slopeLength)) : 3,
    slopeGreen: Number.isFinite(slopeGreen) ? Math.max(0, slopeGreen) : 0.003,
    slopeRed: Number.isFinite(slopeRed) ? Math.max(0, slopeRed) : 0.0025,
    slopeFont: SLOPE_FONT_OPTIONS.includes(font as SlopeFontSize)
      ? (font as SlopeFontSize)
      : "Small",
    parallelTol: Number.isFinite(parallelTol) ? Math.max(0, parallelTol) : 0.0005,
  };
}

function viewSignature(v: Ema9CloseStateView): string {
  const s = v.settings;
  return [
    v.ready ? "1" : "0",
    v.reason,
    v.longCondition ? "L" : "-",
    v.shortCondition ? "S" : "-",
    v.ema9Slope ?? "na",
    v.ema20Slope ?? "na",
    v.parallel ? "P" : "-",
    v.signalTime ?? "na",
    s.slopeLength,
    s.slopeGreen,
    s.slopeRed,
    s.slopeFont,
    s.parallelTol,
  ].join("|");
}

/**
 * Closed-bar series only: warmup from session + revealed RTH.
 * Forming live bar is excluded — Pine `liveCandleOpen ? close[1] / ema[1]`.
 */
export type Ema9CloseStateLiveRef = {
  time: number;
  partial?: boolean;
};

export function closedBarsForEma9CloseState(
  sessionBars: ChartBar[],
  revealedRth: ChartBar[],
  liveBar?: Ema9CloseStateLiveRef | null,
): { bars: ChartBar[]; warmupCount: number } {
  if (!sessionBars.length && !revealedRth.length) return { bars: [], warmupCount: 0 };
  const refTime =
    liveBar?.time ?? revealedRth.at(-1)?.time ?? sessionBars.at(-1)?.time ?? 0;
  const openSec = rthOpenSecForUnixSec(refTime);
  const warmup = sessionBars.filter((b) => b.time < openSec);
  const rth = revealedRth.filter((b) => b.time >= openSec && b.partial !== true);
  return { bars: [...warmup, ...rth], warmupCount: warmup.length };
}

function hasPracticeContext(
  revealedRth: ChartBar[],
  liveBar: Ema9CloseStateLiveRef | null | undefined,
  openSec: number,
): boolean {
  if (revealedRth.some((b) => b.time >= openSec && b.partial !== true)) return true;
  return liveBar != null && liveBar.partial === true && liveBar.time >= openSec;
}

export function evaluateEma9CloseState(args: {
  sessionBars: ChartBar[];
  revealedRth: ChartBar[];
  liveBar?: Ema9CloseStateLiveRef | null;
  settings: Ema9CloseStateSettings;
}): Ema9CloseStateView {
  const settings = normalizeEma9CloseStateSettings(args.settings);
  const { bars, warmupCount } = closedBarsForEma9CloseState(
    args.sessionBars,
    args.revealedRth,
    args.liveBar,
  );
  if (!args.sessionBars.length && !args.revealedRth.length) {
    return emptyView(settings, "No session", { warmupCount, closedBarCount: 0 });
  }
  const refTime =
    args.liveBar?.time ?? args.revealedRth.at(-1)?.time ?? args.sessionBars.at(-1)?.time ?? 0;
  const openSec = rthOpenSecForUnixSec(refTime);
  if (!hasPracticeContext(args.revealedRth, args.liveBar, openSec)) {
    return emptyView(settings, "Play to reveal", {
      warmupCount,
      closedBarCount: bars.length,
    });
  }
  if (bars.length < settings.slopeLength) {
    return emptyView(settings, `Need ${settings.slopeLength} closed candles`, {
      warmupCount,
      closedBarCount: bars.length,
    });
  }

  const ema9 = computeEma(bars, 9);
  const ema20 = computeEma(bars, 20);
  const i = bars.length - 1;
  const close = bars[i]!.close;
  const e9 = ema9[i]?.value ?? null;
  const e20 = ema20[i]?.value ?? null;
  const ema9Vals = ema9.map((p) => p.value);
  const ema20Vals = ema20.map((p) => p.value);
  const ema9Slope = linregSlope(ema9Vals, i, settings.slopeLength);
  const ema20Slope = linregSlope(ema20Vals, i, settings.slopeLength);
  const longCondition = e9 != null && close > e9;
  const shortCondition = e9 != null && close < e9;
  const parallel =
    ema9Slope != null &&
    ema20Slope != null &&
    Math.abs(ema9Slope - ema20Slope) <= settings.parallelTol;
  const slopeAbs = ema9Slope != null ? Math.abs(ema9Slope) : 0;
  const ema20Abs = ema20Slope != null ? Math.abs(ema20Slope) : 0;

  const view: Ema9CloseStateView = {
    ready: true,
    reason: "ok",
    longCondition,
    shortCondition,
    ema9Slope,
    ema20Slope,
    parallel,
    slopeTone: ema9Slope == null ? "flat" : slopeTone(slopeAbs, settings.slopeGreen, settings.slopeRed),
    ema20SlopeTone:
      ema20Slope == null ? "flat" : slopeTone(ema20Abs, settings.slopeGreen, settings.slopeRed),
    signalClose: close,
    signalEma9: e9,
    signalEma20: e20,
    signalTime: bars[i]!.time,
    usedClosedBar: true,
    closedBarCount: bars.length,
    warmupCount,
    settings,
    signature: "",
  };
  view.signature = viewSignature(view);
  return view;
}
