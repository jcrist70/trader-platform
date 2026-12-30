import {
  createChart,
  createSeriesMarkers,
  type AutoscaleInfo,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type CandlestickData,
  type LineData,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
  CandlestickSeries,
  LineSeries,
  LineStyle,
} from "lightweight-charts";
import { useLayoutEffect, useRef } from "react";
import type { ChartBar } from "@ta/shared";
import { batchOverlayForDisplay, IndicatorRuntime, type OverlayId } from "./indicatorRuntime";
import { isEnabled, type IndicatorConfig } from "./indicatorConfig";
import { rthOpenSecForUnixSec } from "./indicators";
import {
  createPaneHandles,
  disposePaneIndicators,
  syncPaneIndicators,
  type PaneIndicatorHandles,
} from "./paneIndicators";
import { formatChartCrosshairEt, formatChartTickMarkEt } from "./chartTimeEt";
import type { DecisionChartMarker } from "./decisionMarkers";

export type CandleChartProps = {
  sessionBars: ChartBar[];
  resetBars: ChartBar[] | null;
  resetSeq: number;
  liveBar: ChartBar | null;
  indicatorConfig: IndicatorConfig;
  /** Strategy trade markers (LONG/SHORT/SELL/COVER) — ascending by time. */
  decisionMarkers?: DecisionChartMarker[];
  onChartError?: (message: string) => void;
  onChartPaint?: (info: { mode: "seed" | "update" | "clear"; time?: number }) => void;
};

function markerColor(kind: DecisionChartMarker["kind"]): string {
  if (kind === "long" || kind === "cover") return "#3dd68c";
  if (kind === "short" || kind === "sell") return "#f07178";
  return "#c5d0dc";
}

function markerShape(kind: DecisionChartMarker["kind"]): SeriesMarker<UTCTimestamp>["shape"] {
  if (kind === "long") return "arrowUp";
  if (kind === "short") return "arrowDown";
  return "circle";
}

/** Label sits above the arrow for short/sell; below for long/cover. */
function labelAboveArrow(kind: DecisionChartMarker["kind"]): boolean {
  return kind === "short" || kind === "sell";
}

/** CSS px per mm at 96 DPI — "5 to 15 mil" visual gap from candle tip. */
const PX_PER_MM = 96 / 25.4;
/** Mid of requested 5–15 mm clearance from candle high/low to arrow tip. */
const CANDLE_GAP_MM = 10;
const CANDLE_GAP_PX = CANDLE_GAP_MM * PX_PER_MM; // ~38px
const ARROW_SIZE = 1.5;
const ARROW_PX = 16;

type BarExtreme = { high: number; low: number };

/**
 * Build LWC markers: arrow cleared off the candle with label on the same marker.
 * Prefer aboveBar/belowBar (always visible) when price anchoring fails — never drop
 * a trade marker silently. Avoid size:0 text-only companions (fragile in LWC 5).
 */
function toSeriesMarkers(
  markers: DecisionChartMarker[],
  series: ISeriesApi<"Candlestick"> | null,
  barAt: (time: number) => BarExtreme | null,
): SeriesMarker<UTCTimestamp>[] {
  const out: SeriesMarker<UTCTimestamp>[] = [];

  for (const m of markers) {
    const time = m.time as UTCTimestamp;
    const color = markerColor(m.kind);
    const shape = markerShape(m.kind);
    const above = labelAboveArrow(m.kind);
    const text = m.label || (above ? (m.kind === "short" ? "SHORT" : "SELL") : m.kind === "long" ? "LONG" : "COVER");

    let placed = false;
    if (series) {
      const bar = barAt(m.time);
      const yCandle =
        bar != null
          ? series.priceToCoordinate(above ? bar.high : bar.low)
          : null;
      const yBand =
        m.price != null && Number.isFinite(m.price)
          ? series.priceToCoordinate(m.price)
          : null;

      let yBase: number | null = null;
      if (yCandle != null && yBand != null) {
        yBase = above ? Math.min(yCandle, yBand) : Math.max(yCandle, yBand);
      } else {
        yBase = yCandle ?? yBand;
      }

      if (yBase != null) {
        const yArrow = above
          ? yBase - CANDLE_GAP_PX - ARROW_PX / 2
          : yBase + CANDLE_GAP_PX + ARROW_PX / 2;
        const arrowPrice = series.coordinateToPrice(yArrow);
        if (arrowPrice != null && Number.isFinite(arrowPrice)) {
          out.push({
            time,
            position: above ? "atPriceTop" : "atPriceBottom",
            shape,
            color,
            size: ARROW_SIZE,
            price: arrowPrice,
            text,
            id: `${m.kind}-${m.time}`,
          });
          placed = true;
        }
      }

      if (!placed && m.price != null && Number.isFinite(m.price)) {
        out.push({
          time,
          position: above ? "atPriceTop" : "atPriceBottom",
          shape,
          color,
          text,
          size: ARROW_SIZE,
          price: m.price,
          id: `${m.kind}-${m.time}`,
        });
        placed = true;
      }
    }

    if (!placed) {
      // Candle-relative — library always paints these when the bar exists
      out.push({
        time,
        position: above ? "aboveBar" : "belowBar",
        shape,
        color,
        text,
        size: ARROW_SIZE,
        id: `${m.kind}-${m.time}`,
      });
    }
  }

  return out;
}

const DEFAULT_RIGHT_OFFSET = 72;
const DEFAULT_LOGICAL_TO = 96;
const DEFAULT_BAR_SPACING = 8;

const OVERLAYS: {
  id: OverlayId;
  color: string;
  lineStyle: LineStyle;
}[] = [
  { id: "ema9", color: "#ffeb3b", lineStyle: LineStyle.Solid },
  { id: "ema20", color: "#87ceeb", lineStyle: LineStyle.Dashed },
  { id: "ema50", color: "#8b0000", lineStyle: LineStyle.Solid },
  { id: "vwap", color: "#2962ff", lineStyle: LineStyle.Solid },
];

/** Body color = close vs open only (never footprint Δ). */
function toCandle(b: ChartBar): CandlestickData<UTCTimestamp> {
  return {
    time: b.time as UTCTimestamp,
    open: Number(b.open),
    high: Number(b.high),
    low: Number(b.low),
    close: Number(b.close),
  };
}

function toLine(p: { time: number; value: number }): LineData<UTCTimestamp> {
  return { time: p.time as UTCTimestamp, value: p.value };
}

function initialPriceBand(anchorOpen: number): { minValue: number; maxValue: number } {
  const pad = Math.max(anchorOpen * 0.04, 0.08);
  return { minValue: anchorOpen - pad, maxValue: anchorOpen + pad };
}

function applyDefaultTimeView(chart: IChartApi): void {
  chart.timeScale().applyOptions({
    rightOffset: DEFAULT_RIGHT_OFFSET,
    barSpacing: DEFAULT_BAR_SPACING,
    shiftVisibleRangeOnNewBar: false,
  });
  chart.timeScale().setVisibleLogicalRange({ from: 0, to: DEFAULT_LOGICAL_TO });
}

function applyDefaultPriceScale(
  chart: IChartApi,
  series: ISeriesApi<"Candlestick">,
  anchorOpen: number,
): void {
  series.applyOptions({
    autoscaleInfoProvider: () =>
      ({
        priceRange: initialPriceBand(anchorOpen),
        margins: { above: 12, below: 12 },
      }) satisfies AutoscaleInfo,
  });
  chart.priceScale("right").applyOptions({ autoScale: true });
}

/**
 * Candles + selectable overlays (EMA/VWAP/BB) + MACD pane.
 * Candle body color is always OHLC (close vs open) — footprint Δ is HUD-only.
 */
export function CandleChart({
  sessionBars,
  resetBars,
  resetSeq,
  liveBar,
  indicatorConfig,
  decisionMarkers = [],
  onChartError,
  onChartPaint,
}: CandleChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const overlayRef = useRef<Map<OverlayId, ISeriesApi<"Line">>>(new Map());
  const paneRef = useRef<PaneIndicatorHandles>(createPaneHandles());
  const runtimeRef = useRef(new IndicatorRuntime());
  const seededRef = useRef(false);
  const lastLiveTimeRef = useRef<number | null>(null);
  const displayBarsRef = useRef<ChartBar[]>([]);
  const sessionRef = useRef(sessionBars);
  const configRef = useRef(indicatorConfig);
  const errRef = useRef(onChartError);
  const paintRef = useRef(onChartPaint);
  errRef.current = onChartError;
  paintRef.current = onChartPaint;
  sessionRef.current = sessionBars;
  configRef.current = indicatorConfig;

  function clearOverlays(): void {
    for (const line of overlayRef.current.values()) {
      line.setData([]);
    }
  }

  function applyOverlaySnapshot(
    snap: ReturnType<IndicatorRuntime["provisional"]>,
    mode: "setData" | "update",
  ): void {
    const cfg = configRef.current;
    for (const { id } of OVERLAYS) {
      if (!isEnabled(cfg, id)) {
        overlayRef.current.get(id)?.setData([]);
        continue;
      }
      const pt = snap[id];
      const line = overlayRef.current.get(id);
      if (!line || !pt || !Number.isFinite(pt.value)) continue;
      if (mode === "setData") line.setData([toLine(pt)]);
      else line.update(toLine(pt));
    }
  }

  function syncExtras(mode: "setData" | "update", live: ChartBar | null): void {
    const chart = chartRef.current;
    if (!chart) return;
    syncPaneIndicators(
      chart,
      paneRef.current,
      configRef.current,
      sessionRef.current,
      displayBarsRef.current,
      live,
      mode,
    );
  }

  function seedWarmupOnly(session: ChartBar[]): void {
    if (!session.length) {
      runtimeRef.current.clear();
      return;
    }
    const openSec = rthOpenSecForUnixSec(session[session.length - 1]!.time);
    runtimeRef.current.seed(
      session.filter((b) => b.time < openSec),
      null,
    );
  }

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: Math.max(el.clientWidth, 100),
      height: Math.max(el.clientHeight, 280),
      layout: {
        background: { color: "#0f1419" },
        textColor: "#c5d0dc",
      },
      grid: {
        vertLines: { color: "#1c2530" },
        horzLines: { color: "#1c2530" },
      },
      localization: {
        locale: "en-US",
        // LWC stores UTC; labels must be America/New_York (EST/EDT).
        timeFormatter: formatChartCrosshairEt,
      },
      timeScale: {
        borderColor: "#2a3542",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: DEFAULT_RIGHT_OFFSET,
        // Opening the Coach or Ind panel narrows the chart: the same candles stay in view (platform 0.26.0).
        lockVisibleTimeRangeOnResize: true,
        barSpacing: DEFAULT_BAR_SPACING,
        minBarSpacing: 2,
        shiftVisibleRangeOnNewBar: false,
        tickMarkFormatter: formatChartTickMarkEt,
      },
      rightPriceScale: { borderColor: "#2a3542", autoScale: true },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#3dd68c",
      downColor: "#f07178",
      borderVisible: false,
      wickUpColor: "#3dd68c",
      wickDownColor: "#f07178",
      priceLineVisible: false,
    });
    chartRef.current = chart;
    seriesRef.current = series;
    markersApiRef.current = createSeriesMarkers(series, []);
    seededRef.current = false;
    paneRef.current = createPaneHandles();

    const overlays = new Map<OverlayId, ISeriesApi<"Line">>();
    for (const def of OVERLAYS) {
      const line = chart.addSeries(LineSeries, {
        color: def.color,
        lineStyle: def.lineStyle,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        crosshairMarkerVisible: false,
        visible: isEnabled(configRef.current, def.id),
      });
      overlays.set(def.id, line);
    }
    overlayRef.current = overlays;

    if (sessionRef.current.length) seedWarmupOnly(sessionRef.current);

    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (!cr || !chartRef.current) return;
      chartRef.current.applyOptions({
        width: Math.max(Math.floor(cr.width), 40),
        height: Math.max(Math.floor(cr.height), 120),
      });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      disposePaneIndicators(chart, paneRef.current);
      markersApiRef.current?.detach();
      markersApiRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      overlayRef.current = new Map();
      seededRef.current = false;
    };
  }, []);

  // Strategy trigger markers — arrow + label on one marker (aboveBar fallback if needed)
  useLayoutEffect(() => {
    const api = markersApiRef.current;
    const series = seriesRef.current;
    if (!api) return;
    try {
      const byTime = new Map(
        displayBarsRef.current.map((b) => [b.time, { high: b.high, low: b.low }] as const),
      );
      const seriesMarkers = toSeriesMarkers(decisionMarkers, series, (t) => byTime.get(t) ?? null);
      api.setMarkers(seriesMarkers);
      console.info("[ta-chart] decision_markers", {
        input: decisionMarkers.length,
        painted: seriesMarkers.length,
        labels: decisionMarkers.map((m) => m.label),
        triggers: decisionMarkers.map((m) => m.trigger),
        kinds: decisionMarkers.map((m) => m.kind),
        times: decisionMarkers.map((m) => m.time),
        prices: decisionMarkers.map((m) => m.price),
        barTimesKnown: decisionMarkers.filter((m) => byTime.has(m.time)).length,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[ta-chart] decision_markers failed", msg, {
        input: decisionMarkers.length,
        labels: decisionMarkers.map((m) => m.label),
      });
      try {
        // Last-resort: bar-relative only (no price) so trades stay visible
        api.setMarkers(
          decisionMarkers.map((m) => {
            const above = labelAboveArrow(m.kind);
            return {
              time: m.time as UTCTimestamp,
              position: above ? ("aboveBar" as const) : ("belowBar" as const),
              shape: markerShape(m.kind),
              color: markerColor(m.kind),
              text: m.label,
              size: ARROW_SIZE,
              id: `${m.kind}-${m.time}-fallback`,
            };
          }),
        );
      } catch (e2) {
        console.error("[ta-chart] decision_markers fallback failed", e2);
      }
    }
  }, [decisionMarkers, resetSeq, liveBar]);

  useLayoutEffect(() => {
    seedWarmupOnly(sessionBars);
    if (!seededRef.current) clearOverlays();
  }, [sessionBars]);

  // Toggle visibility / rebuild MACD+BB when config changes
  useLayoutEffect(() => {
    for (const def of OVERLAYS) {
      overlayRef.current.get(def.id)?.applyOptions({
        visible: isEnabled(indicatorConfig, def.id),
      });
    }
    if (displayBarsRef.current.length) {
      syncExtras("setData", liveBar);
    } else {
      const chart = chartRef.current;
      if (chart) syncPaneIndicators(chart, paneRef.current, indicatorConfig, sessionBars, [], null, "setData");
    }
  }, [indicatorConfig, sessionBars, liveBar]);

  useLayoutEffect(() => {
    if (resetBars == null) return;
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    try {
      series.priceScale().applyOptions({ autoScale: true });
      series.setData(resetBars.map(toCandle));
      seededRef.current = resetBars.length > 0;
      lastLiveTimeRef.current = null;
      displayBarsRef.current = [...resetBars];

      const session = sessionRef.current;
      if (resetBars.length === 0) {
        seedWarmupOnly(session);
        clearOverlays();
        applyDefaultTimeView(chart);
        syncExtras("setData", null);
      } else {
        const lastT = resetBars[resetBars.length - 1]!.time;
        runtimeRef.current.seed(session, lastT);
        const batch = batchOverlayForDisplay(session, resetBars, null);
        for (const { id } of OVERLAYS) {
          const line = overlayRef.current.get(id);
          if (!line) continue;
          if (!isEnabled(configRef.current, id)) {
            line.setData([]);
            continue;
          }
          line.setData(batch[id].map(toLine));
        }
        applyDefaultTimeView(chart);
        applyDefaultPriceScale(chart, series, resetBars[0]!.open);
        syncExtras("setData", null);
      }

      paintRef.current?.({ mode: resetBars.length ? "seed" : "clear" });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[tt-chart] reset failed", msg);
      errRef.current?.(msg);
    }
  }, [resetSeq, resetBars]);

  useLayoutEffect(() => {
    // Live candle + overlays + MACD/BB/FP paint
    if (!liveBar) return;
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;

    try {
      const candle = toCandle(liveBar);
      const isNewTime = lastLiveTimeRef.current !== liveBar.time;
      const rt = runtimeRef.current;

      if (!seededRef.current) {
        series.setData([candle]);
        applyDefaultTimeView(chart);
        applyDefaultPriceScale(chart, series, liveBar.open);
        seededRef.current = true;
        lastLiveTimeRef.current = liveBar.time;
        displayBarsRef.current = [liveBar];

        if (!rt.isSeeded()) seedWarmupOnly(sessionRef.current);
        const snap = liveBar.partial === false ? rt.finalize(liveBar) : rt.provisional(liveBar);
        applyOverlaySnapshot(snap, "setData");
        syncExtras("setData", liveBar);
        paintRef.current?.({ mode: "seed", time: liveBar.time });
        return;
      }

      series.update(candle);
      if (isNewTime) {
        displayBarsRef.current = [...displayBarsRef.current.filter((b) => b.time !== liveBar.time), liveBar];
      } else {
        const arr = displayBarsRef.current;
        if (arr.length) arr[arr.length - 1] = liveBar;
        else displayBarsRef.current = [liveBar];
      }

      if (liveBar.partial === false) {
        const snap = rt.finalize(liveBar);
        applyOverlaySnapshot(snap, "update");
      } else {
        const snap = rt.provisional(liveBar);
        applyOverlaySnapshot(snap, "update");
      }
      syncExtras(isNewTime ? "setData" : "update", liveBar);
      lastLiveTimeRef.current = liveBar.time;
      paintRef.current?.({ mode: "update", time: liveBar.time });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[tt-chart] live paint failed", msg, liveBar);
      errRef.current?.(msg);
    }
  }, [liveBar, indicatorConfig]);

  return (
    <div
      ref={hostRef}
      className="tt-candle-chart"
      data-testid="tt-candle-chart"
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        flex: 1,
        position: "relative",
      }}
    />
  );
}
