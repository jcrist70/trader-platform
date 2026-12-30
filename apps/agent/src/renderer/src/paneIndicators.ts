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
import type { ChartBar } from "@ta/shared";
import { bollingerForDisplay, macdForDisplay, type IndicatorPoint } from "./indicators";
import { isEnabled, type IndicatorConfig } from "./indicatorConfig";

export type PaneIndicatorHandles = {
  macdPane: IPaneApi<Time> | null;
  macdLine: ISeriesApi<"Line", Time> | null;
  macdSignal: ISeriesApi<"Line", Time> | null;
  macdHist: ISeriesApi<"Histogram", Time> | null;
  bbMid: ISeriesApi<"Line"> | null;
  bbUpper: ISeriesApi<"Line"> | null;
  bbLower: ISeriesApi<"Line"> | null;
};

export function createPaneHandles(): PaneIndicatorHandles {
  return {
    macdPane: null,
    macdLine: null,
    macdSignal: null,
    macdHist: null,
    bbMid: null,
    bbUpper: null,
    bbLower: null,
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
 * Sync MACD pane + BB overlays from config.
 * Structural / toggle → setData. Steady-state live → update last point only.
 */
export function syncPaneIndicators(
  chart: IChartApi,
  h: PaneIndicatorHandles,
  config: IndicatorConfig,
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar: ChartBar | null,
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
}

export function disposePaneIndicators(chart: IChartApi, h: PaneIndicatorHandles): void {
  removeMacd(chart, h);
  removeBb(chart, h);
}
