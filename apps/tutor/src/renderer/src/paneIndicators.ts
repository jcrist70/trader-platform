import {
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type IPaneApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { ChartBar, FootprintBar } from "@tt/shared";
import {
  bollingerForDisplay,
  buyVolForDisplay,
  deltaVolForDisplay,
  macdForDisplay,
  sellVolForDisplay,
  type IndicatorPoint,
} from "./indicators";
import { fvgTrendForDisplay, trendLineColor } from "./mtfFvg";
import {
  hmmEnhancedBasisColor,
  hmmEnhancedForDisplay,
  HMM_ENVELOPE_LO,
  HMM_ENVELOPE_UP,
  HMM_RIBBON_FAST,
  HMM_RIBBON_SLOW,
  HMM_TRAIL_BULL,
  HMM_TRAIL_BEAR,
} from "./hmmEnhanced";
import { hmmRegimeForDisplay, HMM_REGIME_DOWN, HMM_REGIME_UP } from "./hmmRegimeFilter";
import { isEnabled, type IndicatorConfig } from "./indicatorConfig";

/** Shared right-scale id for buy+sell hist so autoscaling stays locked. */
const SIDE_VOL_SCALE_ID = "right";

/** Keep zero centered so buy↑ / sell↓ share a common midline. */
function sideVolSymmetricAutoscale(
  original: () => { priceRange: { minValue: number; maxValue: number } | null } | null,
): { priceRange: { minValue: number; maxValue: number } } | null {
  const res = original();
  if (!res?.priceRange) {
    return { priceRange: { minValue: -1, maxValue: 1 } };
  }
  const absMax = Math.max(
    Math.abs(res.priceRange.minValue),
    Math.abs(res.priceRange.maxValue),
    1e-9,
  );
  return {
    priceRange: {
      minValue: -absMax,
      maxValue: absMax,
    },
  };
}

export type PaneIndicatorHandles = {
  macdPane: IPaneApi<Time> | null;
  macdLine: ISeriesApi<"Line", Time> | null;
  macdSignal: ISeriesApi<"Line", Time> | null;
  macdHist: ISeriesApi<"Histogram", Time> | null;
  /**
   * One pane for Buy Vol + Sell Vol — both series share the pane right scale
   * so heights are always comparable.
   */
  sideVolPane: IPaneApi<Time> | null;
  buyVolHist: ISeriesApi<"Histogram", Time> | null;
  sellVolHist: ISeriesApi<"Histogram", Time> | null;
  deltaPane: IPaneApi<Time> | null;
  deltaHist: ISeriesApi<"Histogram", Time> | null;
  bbMid: ISeriesApi<"Line"> | null;
  bbUpper: ISeriesApi<"Line"> | null;
  bbLower: ISeriesApi<"Line"> | null;
  fvgTrend: ISeriesApi<"Line"> | null;
  hmmBasis: ISeriesApi<"Line"> | null;
  hmmTrailBull: ISeriesApi<"Line"> | null;
  hmmTrailBear: ISeriesApi<"Line"> | null;
  hmmFast: ISeriesApi<"Line"> | null;
  hmmSlow: ISeriesApi<"Line"> | null;
  hmmUpper: ISeriesApi<"Line"> | null;
  hmmLower: ISeriesApi<"Line"> | null;
  hmmRegimePane: IPaneApi<Time> | null;
  hmmRegimeUp: ISeriesApi<"Line"> | null;
  hmmRegimeRange: ISeriesApi<"Line"> | null;
};

export function createPaneHandles(): PaneIndicatorHandles {
  return {
    macdPane: null,
    macdLine: null,
    macdSignal: null,
    macdHist: null,
    sideVolPane: null,
    buyVolHist: null,
    sellVolHist: null,
    deltaPane: null,
    deltaHist: null,
    bbMid: null,
    bbUpper: null,
    bbLower: null,
    fvgTrend: null,
    hmmBasis: null,
    hmmTrailBull: null,
    hmmTrailBear: null,
    hmmFast: null,
    hmmSlow: null,
    hmmUpper: null,
    hmmLower: null,
    hmmRegimePane: null,
    hmmRegimeUp: null,
    hmmRegimeRange: null,
  };
}

function asTime<T extends { time: number }>(points: T[]): Array<T & { time: UTCTimestamp }> {
  return points.map((p) => ({ ...p, time: p.time as UTCTimestamp }));
}

function removePane(chart: IChartApi, pane: IPaneApi<Time> | null): void {
  if (!pane) return;
  const idx = chart.panes().indexOf(pane);
  if (idx > 0) chart.removePane(idx);
}

function ensureMacd(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.macdPane && h.macdLine && h.macdSignal && h.macdHist) return;
  const pane = chart.addPane();
  pane.setStretchFactor(0.24);
  h.macdPane = pane;
  h.macdHist = pane.addSeries(HistogramSeries, {
    priceLineVisible: false,
    lastValueVisible: false,
  });
  h.macdLine = pane.addSeries(LineSeries, {
    color: "#38bdf8",
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "MACD",
  });
  h.macdSignal = pane.addSeries(LineSeries, {
    color: "#f97316",
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "Signal",
  });
}

function removeMacd(chart: IChartApi, h: PaneIndicatorHandles): void {
  removePane(chart, h.macdPane);
  h.macdPane = null;
  h.macdLine = null;
  h.macdSignal = null;
  h.macdHist = null;
}

/**
 * Create one pane with both hist series on the same price scale (locked).
 * Buy grows up from 0; sell is plotted negative (down). Symmetric autoscale
 * keeps the common zero line centered.
 */
function ensureSideVolPane(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.sideVolPane && h.buyVolHist && h.sellVolHist) return;
  const pane = chart.addPane();
  pane.setStretchFactor(0.22);
  h.sideVolPane = pane;
  h.buyVolHist = pane.addSeries(HistogramSeries, {
    color: "#26a69a",
    base: 0,
    priceFormat: { type: "volume" },
    priceScaleId: SIDE_VOL_SCALE_ID,
    priceLineVisible: false,
    lastValueVisible: true,
    title: "Buy",
    autoscaleInfoProvider: sideVolSymmetricAutoscale,
  });
  h.sellVolHist = pane.addSeries(HistogramSeries, {
    color: "#ef5350",
    base: 0,
    priceFormat: { type: "volume" },
    priceScaleId: SIDE_VOL_SCALE_ID,
    priceLineVisible: false,
    lastValueVisible: true,
    title: "Sell",
    autoscaleInfoProvider: sideVolSymmetricAutoscale,
  });
  // Visible common zero line
  h.buyVolHist.createPriceLine({
    price: 0,
    color: "rgba(148, 163, 184, 0.55)",
    lineWidth: 1,
    lineStyle: LineStyle.Solid,
    axisLabelVisible: false,
    title: "",
  });
}

function removeSideVolPane(chart: IChartApi, h: PaneIndicatorHandles): void {
  removePane(chart, h.sideVolPane);
  h.sideVolPane = null;
  h.buyVolHist = null;
  h.sellVolHist = null;
}

function ensureDelta(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.deltaPane && h.deltaHist) return;
  const pane = chart.addPane();
  pane.setStretchFactor(0.2);
  h.deltaPane = pane;
  h.deltaHist = pane.addSeries(HistogramSeries, {
    priceFormat: { type: "volume" },
    priceLineVisible: false,
    lastValueVisible: true,
    title: "Δ",
  });
}

function removeDelta(chart: IChartApi, h: PaneIndicatorHandles): void {
  removePane(chart, h.deltaPane);
  h.deltaPane = null;
  h.deltaHist = null;
}

function ensureBb(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.bbMid && h.bbUpper && h.bbLower) return;
  const color = "#a78bfa";
  h.bbMid = chart.addSeries(LineSeries, {
    color,
    lineWidth: 1,
    lineStyle: LineStyle.Solid,
    priceLineVisible: false,
    lastValueVisible: true,
    crosshairMarkerVisible: false,
    title: "BB mid",
  });
  h.bbUpper = chart.addSeries(LineSeries, {
    color,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "BB up",
  });
  h.bbLower = chart.addSeries(LineSeries, {
    color,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "BB lo",
  });
}

function removeBb(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.bbMid) chart.removeSeries(h.bbMid);
  if (h.bbUpper) chart.removeSeries(h.bbUpper);
  if (h.bbLower) chart.removeSeries(h.bbLower);
  h.bbMid = null;
  h.bbUpper = null;
  h.bbLower = null;
}

function ensureFvgTrend(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.fvgTrend) return;
  h.fvgTrend = chart.addSeries(LineSeries, {
    color: "#32cd32",
    lineWidth: 2,
    lineStyle: LineStyle.Solid,
    priceLineVisible: false,
    lastValueVisible: true,
    crosshairMarkerVisible: false,
    title: "FVG Trend",
  });
}

function removeFvgTrend(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.fvgTrend) chart.removeSeries(h.fvgTrend);
  h.fvgTrend = null;
}

function ensureHmmEnhanced(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (
    h.hmmBasis &&
    h.hmmTrailBull &&
    h.hmmTrailBear &&
    h.hmmFast &&
    h.hmmSlow &&
    h.hmmUpper &&
    h.hmmLower
  ) {
    return;
  }

  h.hmmUpper = chart.addSeries(LineSeries, {
    color: HMM_ENVELOPE_UP,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "HMM Env Up",
  });
  h.hmmLower = chart.addSeries(LineSeries, {
    color: HMM_ENVELOPE_LO,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "HMM Env Lo",
  });
  h.hmmFast = chart.addSeries(LineSeries, {
    color: HMM_RIBBON_FAST,
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "HMM Fast",
  });
  h.hmmSlow = chart.addSeries(LineSeries, {
    color: HMM_RIBBON_SLOW,
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "HMM Slow",
  });
  h.hmmBasis = chart.addSeries(LineSeries, {
    color: "#00ff00",
    lineWidth: 2,
    lineStyle: LineStyle.Solid,
    priceLineVisible: false,
    lastValueVisible: true,
    crosshairMarkerVisible: false,
    title: "HMM Basis",
  });
  h.hmmTrailBull = chart.addSeries(LineSeries, {
    color: HMM_TRAIL_BULL,
    lineWidth: 1,
    lineVisible: false,
    pointMarkersVisible: true,
    pointMarkersRadius: 4,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "HMM Trail Bull",
  });
  h.hmmTrailBear = chart.addSeries(LineSeries, {
    color: HMM_TRAIL_BEAR,
    lineWidth: 1,
    lineVisible: false,
    pointMarkersVisible: true,
    pointMarkersRadius: 4,
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    title: "HMM Trail Bear",
  });
}

function removeHmmEnhanced(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.hmmUpper) chart.removeSeries(h.hmmUpper);
  if (h.hmmLower) chart.removeSeries(h.hmmLower);
  if (h.hmmFast) chart.removeSeries(h.hmmFast);
  if (h.hmmSlow) chart.removeSeries(h.hmmSlow);
  if (h.hmmBasis) chart.removeSeries(h.hmmBasis);
  if (h.hmmTrailBull) chart.removeSeries(h.hmmTrailBull);
  if (h.hmmTrailBear) chart.removeSeries(h.hmmTrailBear);
  h.hmmUpper = null;
  h.hmmLower = null;
  h.hmmFast = null;
  h.hmmSlow = null;
  h.hmmBasis = null;
  h.hmmTrailBull = null;
  h.hmmTrailBear = null;
}

function ensureHmmRegime(chart: IChartApi, h: PaneIndicatorHandles): void {
  if (h.hmmRegimePane && h.hmmRegimeUp && h.hmmRegimeRange) return;
  const pane = chart.addPane();
  pane.setStretchFactor(0.22);
  h.hmmRegimePane = pane;
  h.hmmRegimeUp = pane.addSeries(LineSeries, {
    color: HMM_REGIME_UP,
    lineWidth: 2,
    priceLineVisible: false,
    lastValueVisible: true,
    title: "P(up)",
  });
  h.hmmRegimeRange = pane.addSeries(LineSeries, {
    color: HMM_REGIME_DOWN,
    lineWidth: 2,
    priceLineVisible: false,
    lastValueVisible: true,
    title: "P(up)+P(rg)",
  });
  for (const price of [25, 50, 75]) {
    h.hmmRegimeUp.createPriceLine({
      price,
      color: "rgba(148, 163, 184, 0.35)",
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: false,
      title: "",
    });
  }
}

function removeHmmRegime(chart: IChartApi, h: PaneIndicatorHandles): void {
  removePane(chart, h.hmmRegimePane);
  h.hmmRegimePane = null;
  h.hmmRegimeUp = null;
  h.hmmRegimeRange = null;
}

export function hmmBarColorsForDisplay(
  _config: IndicatorConfig,
  _sessionBars: ChartBar[],
  _displayBars: ChartBar[],
  _liveBar: ChartBar | null,
): Map<number, string> {
  // Regime tint disabled — candles stay native up/down (close vs open).
  return new Map();
}

function setOrUpdateLast(
  series: ISeriesApi<"Line"> | ISeriesApi<"Histogram", Time>,
  points: IndicatorPoint[] | Array<{ time: number; value: number; color?: string }>,
  mode: "setData" | "update",
): void {
  if (!points.length) {
    series.setData([]);
    return;
  }
  if (mode === "setData") {
    series.setData(asTime(points));
    return;
  }
  const last = points[points.length - 1]!;
  series.update({ ...last, time: last.time as UTCTimestamp });
}

/**
 * Sync MACD / Buy+Sell (locked scale) / Δ panes + BB overlays.
 * Side vol + Δ use SIP tick-rule footprints — never invent aggressor sides.
 */
export function syncPaneIndicators(
  chart: IChartApi,
  h: PaneIndicatorHandles,
  config: IndicatorConfig,
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar: ChartBar | null,
  footprints: Map<number, FootprintBar>,
  liveFootprint: FootprintBar | null,
  mode: "setData" | "update",
): void {
  if (isEnabled(config, "macd")) {
    ensureMacd(chart, h);
    const macd = macdForDisplay(sessionBars, displayBars, liveBar);
    if (h.macdLine && h.macdSignal && h.macdHist) {
      if (mode === "setData") {
        h.macdLine.setData(asTime(macd.macd));
        h.macdSignal.setData(asTime(macd.signal));
        h.macdHist.setData(asTime(macd.histogram));
      } else {
        setOrUpdateLast(h.macdLine, macd.macd, "update");
        setOrUpdateLast(h.macdSignal, macd.signal, "update");
        setOrUpdateLast(h.macdHist, macd.histogram, "update");
      }
    }
  } else {
    removeMacd(chart, h);
  }

  const wantBuy = isEnabled(config, "buyVol");
  const wantSell = isEnabled(config, "sellVol");
  if (wantBuy || wantSell) {
    ensureSideVolPane(chart, h);
    // Always feed both series when pane is up so the shared scale spans max(buy, sell)
    // even if only one toggle is on (empty series does not expand the axis).
    const buy = wantBuy
      ? buyVolForDisplay(displayBars, footprints, liveBar, liveFootprint)
      : [];
    const sell = wantSell
      ? sellVolForDisplay(displayBars, footprints, liveBar, liveFootprint)
      : [];
    if (h.buyVolHist) {
      if (mode === "setData" || !wantBuy) h.buyVolHist.setData(asTime(buy));
      else setOrUpdateLast(h.buyVolHist, buy, "update");
    }
    if (h.sellVolHist) {
      if (mode === "setData" || !wantSell) h.sellVolHist.setData(asTime(sell));
      else setOrUpdateLast(h.sellVolHist, sell, "update");
    }
  } else {
    removeSideVolPane(chart, h);
  }

  if (isEnabled(config, "deltaVol")) {
    ensureDelta(chart, h);
    const delta = deltaVolForDisplay(displayBars, footprints, liveBar, liveFootprint);
    if (h.deltaHist) {
      if (mode === "setData") h.deltaHist.setData(asTime(delta));
      else setOrUpdateLast(h.deltaHist, delta, "update");
    }
  } else {
    removeDelta(chart, h);
  }

  if (isEnabled(config, "bb20")) {
    ensureBb(chart, h);
    const bb = bollingerForDisplay(sessionBars, displayBars, liveBar);
    if (h.bbMid && h.bbUpper && h.bbLower) {
      if (mode === "setData") {
        h.bbMid.setData(asTime(bb.mid));
        h.bbUpper.setData(asTime(bb.upper));
        h.bbLower.setData(asTime(bb.lower));
      } else {
        setOrUpdateLast(h.bbMid, bb.mid, "update");
        setOrUpdateLast(h.bbUpper, bb.upper, "update");
        setOrUpdateLast(h.bbLower, bb.lower, "update");
      }
    }
  } else {
    removeBb(chart, h);
  }

  if (isEnabled(config, "mtfFvg")) {
    ensureFvgTrend(chart, h);
    const trend = fvgTrendForDisplay(sessionBars, displayBars, liveBar);
    if (h.fvgTrend) {
      if (mode === "setData") {
        h.fvgTrend.setData(asTime(trend));
      } else {
        setOrUpdateLast(h.fvgTrend, trend, "update");
      }
      if (trend.length) {
        h.fvgTrend.applyOptions({ color: trendLineColor(trend) });
      }
    }
  } else {
    removeFvgTrend(chart, h);
  }

  if (isEnabled(config, "hmmEnhanced")) {
    ensureHmmEnhanced(chart, h);
    const hmm = hmmEnhancedForDisplay(sessionBars, displayBars, liveBar);
    if (
      h.hmmBasis &&
      h.hmmTrailBull &&
      h.hmmTrailBear &&
      h.hmmFast &&
      h.hmmSlow &&
      h.hmmUpper &&
      h.hmmLower
    ) {
      if (mode === "setData") {
        h.hmmUpper.setData(asTime(hmm.upper));
        h.hmmLower.setData(asTime(hmm.lower));
        h.hmmFast.setData(asTime(hmm.fast));
        h.hmmSlow.setData(asTime(hmm.slow));
        h.hmmBasis.setData(asTime(hmm.basis));
        h.hmmTrailBull.setData(asTime(hmm.trailBull));
        h.hmmTrailBear.setData(asTime(hmm.trailBear));
      } else {
        setOrUpdateLast(h.hmmUpper, hmm.upper, "update");
        setOrUpdateLast(h.hmmLower, hmm.lower, "update");
        setOrUpdateLast(h.hmmFast, hmm.fast, "update");
        setOrUpdateLast(h.hmmSlow, hmm.slow, "update");
        setOrUpdateLast(h.hmmBasis, hmm.basis, "update");
        // Split trail series — full setData so a trend flip moves the dot once at close.
        h.hmmTrailBull.setData(asTime(hmm.trailBull));
        h.hmmTrailBear.setData(asTime(hmm.trailBear));
      }
      if (hmm.last) {
        h.hmmBasis.applyOptions({ color: hmmEnhancedBasisColor(hmm.last.domState) });
      }
    }
  } else {
    removeHmmEnhanced(chart, h);
  }

  if (isEnabled(config, "hmmRegime")) {
    ensureHmmRegime(chart, h);
    const rg = hmmRegimeForDisplay(sessionBars, displayBars, liveBar);
    if (h.hmmRegimeUp && h.hmmRegimeRange) {
      if (mode === "setData") {
        h.hmmRegimeUp.setData(asTime(rg.up));
        h.hmmRegimeRange.setData(asTime(rg.rangeEdge));
      } else {
        setOrUpdateLast(h.hmmRegimeUp, rg.up, "update");
        setOrUpdateLast(h.hmmRegimeRange, rg.rangeEdge, "update");
      }
    }
  } else {
    removeHmmRegime(chart, h);
  }
}

export function disposePaneIndicators(chart: IChartApi, h: PaneIndicatorHandles): void {
  removeMacd(chart, h);
  removeSideVolPane(chart, h);
  removeDelta(chart, h);
  removeBb(chart, h);
  removeFvgTrend(chart, h);
  removeHmmEnhanced(chart, h);
  removeHmmRegime(chart, h);
}
