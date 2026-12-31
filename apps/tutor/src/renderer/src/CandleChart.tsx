import {
  createChart,
  createSeriesMarkers,
  type AutoscaleInfo,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type CandlestickData,
  type LineData,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
  CandlestickSeries,
  LineSeries,
  LineStyle,
  PriceLineSource,
} from "lightweight-charts";
import { formatChartCrosshairEt, formatChartTickMarkEt } from "../../../../agent/src/renderer/src/chartTimeEt";
import { useLayoutEffect, useRef, useEffect, useState } from "react";
import type { ChartBar, FootprintBar, ProtectiveLevels, Side } from "@tt/shared";
import {
  ENTRY_LINE_COLOR,
  entryLineTitle,
  entryLinesSignature,
  type EntryLineSpec,
} from "./entryLines";
import { batchOverlayForDisplay, IndicatorRuntime, type OverlayId } from "./indicatorRuntime";
import { isEnabled, type IndicatorConfig } from "./indicatorConfig";
import { rthOpenSecForUnixSec } from "./indicators";
import type { SessionAssistView } from "./sessionAssist";
import {
  createPaneHandles,
  disposePaneIndicators,
  syncPaneIndicators,
  type PaneIndicatorHandles,
} from "./paneIndicators";
import { FvgChartOverlay } from "./fvgChartOverlay";
import { fvgZonesForDisplay } from "./mtfFvg";
import { patternLogSummary, patternMarkersForDisplay } from "./candlePatternPaint";

export type CandleChartProps = {
  sessionBars: ChartBar[];
  resetBars: ChartBar[] | null;
  resetSeq: number;
  liveBar: ChartBar | null;
  indicatorConfig: IndicatorConfig;
  footprints: Map<number, FootprintBar>;
  liveFootprint: FootprintBar | null;
  /** Armed historic SL/TP from BracketFillEngine — not UI delta fields. */
  protectiveLevels?: ProtectiveLevels | null;
  /**
   * One thin entry line per open ledger leg (real `entryAvg` fills only).
   * LONG = light blue, SHORT = orange.
   */
  entryLines?: EntryLineSpec[];
  /** ATVC Select Bar — click a candle to jump the playhead */
  selectBarMode?: boolean;
  onSelectBarAtTime?: (timeSec: number) => void;
  /** ⌥/Alt+click stamps this price into Exit $ — does not arm. */
  onStampExitPrice?: (price: number) => void;
  /** Draft exit from the Exit $ field (before Arm). Hidden if it matches an armed SL/TP. */
  pendingExitPrice?: number | null;
  onChartError?: (message: string) => void;
  onChartPaint?: (info: { mode: "seed" | "update" | "clear"; time?: number }) => void;
  /** Session-assist price lines (open / failed-reclaim / OTF trail). Null when HUD off. */
  sessionAssist?: SessionAssistView | null;
};

const DEFAULT_RIGHT_OFFSET = 72;
const DEFAULT_LOGICAL_TO = 96;
const DEFAULT_BAR_SPACING = 8;
const PENDING_EXIT_COLOR = "#c4b5fd";

function formatStampPrice(n: number): number {
  return n >= 1 ? Number(n.toFixed(2)) : Number(n.toFixed(4));
}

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

/** Body color = close vs open only (never regime tint). */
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

function readClickTime(chart: IChartApi, param: MouseEventParams): number | null {
  if (typeof param.time === "number") return param.time;
  if (!param.point) return null;
  const t = chart.timeScale().coordinateToTime(param.point.x);
  return typeof t === "number" ? t : null;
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
 * Candles + selectable overlays (EMA/VWAP/BB) + MACD / Volume panes.
 * Candle body color is always OHLC (close vs open).
 */
export function CandleChart({
  sessionBars,
  resetBars,
  resetSeq,
  liveBar,
  indicatorConfig,
  footprints,
  liveFootprint,
  protectiveLevels = null,
  entryLines = [],
  selectBarMode = false,
  onSelectBarAtTime,
  onStampExitPrice,
  pendingExitPrice = null,
  onChartError,
  onChartPaint,
  sessionAssist = null,
}: CandleChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const overlayRef = useRef<Map<OverlayId, ISeriesApi<"Line">>>(new Map());
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const patternLogKeyRef = useRef("");
  const paneRef = useRef<PaneIndicatorHandles>(createPaneHandles());
  const fvgOverlayRef = useRef(new FvgChartOverlay());
  const runtimeRef = useRef(new IndicatorRuntime());
  const seededRef = useRef(false);
  const lastLiveTimeRef = useRef<number | null>(null);
  const displayBarsRef = useRef<ChartBar[]>([]);
  const sessionRef = useRef(sessionBars);
  const configRef = useRef(indicatorConfig);
  const fpRef = useRef(footprints);
  const liveFpRef = useRef(liveFootprint);
  const selectBarModeRef = useRef(selectBarMode);
  const onSelectBarAtTimeRef = useRef(onSelectBarAtTime);
  const onStampExitPriceRef = useRef(onStampExitPrice);
  const altHeldRef = useRef(false);
  const errRef = useRef(onChartError);
  const paintRef = useRef(onChartPaint);
  const slLineRef = useRef<IPriceLine | null>(null);
  const tpLineRef = useRef<IPriceLine | null>(null);
  const pendingLineRef = useRef<IPriceLine | null>(null);
  const assistLineMapRef = useRef<
    Map<string, { line: IPriceLine; key: string }>
  >(new Map());
  const assistRef = useRef<SessionAssistView | null>(sessionAssist);
  /** rowId → live price line + the values it was drawn from (diff source) */
  const entryLineMapRef = useRef<
    Map<string, { line: IPriceLine; price: number; side: Side; qty: number }>
  >(new Map());
  const entryLinesRef = useRef<EntryLineSpec[]>(entryLines);
  const levelsRef = useRef<ProtectiveLevels | null>(protectiveLevels ?? null);
  const pendingRef = useRef<number | null>(pendingExitPrice);
  const [altHeld, setAltHeld] = useState(false);
  errRef.current = onChartError;
  paintRef.current = onChartPaint;
  sessionRef.current = sessionBars;
  configRef.current = indicatorConfig;
  fpRef.current = footprints;
  liveFpRef.current = liveFootprint;
  selectBarModeRef.current = selectBarMode;
  onSelectBarAtTimeRef.current = onSelectBarAtTime;
  onStampExitPriceRef.current = onStampExitPrice;
  levelsRef.current = protectiveLevels ?? null;
  pendingRef.current = pendingExitPrice;
  entryLinesRef.current = entryLines;
  assistRef.current = sessionAssist;
  const entrySig = entryLinesSignature(entryLines);

  function clearProtectiveLines(): void {
    const series = seriesRef.current;
    if (series && slLineRef.current) {
      series.removePriceLine(slLineRef.current);
    }
    if (series && tpLineRef.current) {
      series.removePriceLine(tpLineRef.current);
    }
    slLineRef.current = null;
    tpLineRef.current = null;
  }

  /**
   * Thin entry line per open leg. Diffs by row id so an unchanged leg is never
   * recreated (no flicker), and a closed/changed leg is removed.
   */
  function syncEntryLines(specs: EntryLineSpec[]): void {
    const series = seriesRef.current;
    if (!series) return;
    const held = entryLineMapRef.current;
    const wanted = new Map<string, EntryLineSpec>();
    for (const s of specs) {
      if (!Number.isFinite(s.price) || !(s.price > 0)) {
        console.warn("[tt-chart] entry line skipped — no positive fill price", {
          rowId: s.id,
          side: s.side,
          price: s.price,
          qty: s.qty,
        });
        continue;
      }
      wanted.set(s.id, s);
    }

    for (const [id, h] of [...held]) {
      const w = wanted.get(id);
      const changed =
        w == null ||
        w.side !== h.side ||
        w.qty !== h.qty ||
        Math.abs(w.price - h.price) > 1e-9;
      if (!changed) continue;
      series.removePriceLine(h.line);
      held.delete(id);
      console.log("[tt-chart] entry line removed", {
        rowId: id,
        side: h.side,
        price: h.price,
        qty: h.qty,
        reason: w == null ? "leg_closed_or_symbol_changed" : "leg_values_changed",
        remaining: held.size,
      });
    }

    for (const [id, w] of wanted) {
      if (held.has(id)) continue;
      const color = ENTRY_LINE_COLOR[w.side];
      const title = entryLineTitle(w.side, w.qty);
      const line = series.createPriceLine({
        price: w.price,
        color,
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title,
      });
      held.set(id, { line, price: w.price, side: w.side, qty: w.qty });
      console.log("[tt-chart] entry line added", {
        rowId: id,
        side: w.side,
        price: w.price,
        qty: w.qty,
        color,
        title,
        lineWidth: 1,
        lineStyle: "solid",
        total: held.size,
      });
    }
  }

  function clearPendingLine(): void {
    const series = seriesRef.current;
    if (series && pendingLineRef.current) {
      series.removePriceLine(pendingLineRef.current);
    }
    pendingLineRef.current = null;
  }

  function applyPendingLine(price: number | null, levels: ProtectiveLevels | null): void {
    const series = seriesRef.current;
    if (!series) return;
    clearPendingLine();
    if (price == null || !Number.isFinite(price) || !(price > 0)) return;
    const armed =
      (levels?.stopPrice != null && Math.abs(levels.stopPrice - price) < 1e-9) ||
      (levels?.takeProfitLimit != null && Math.abs(levels.takeProfitLimit - price) < 1e-9);
    if (armed) return;
    pendingLineRef.current = series.createPriceLine({
      price,
      color: PENDING_EXIT_COLOR,
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: true,
      title: "EXIT?",
    });
  }

  function applyProtectiveLines(levels: ProtectiveLevels | null): void {
    const series = seriesRef.current;
    if (!series) return;
    clearProtectiveLines();
    if (!levels) return;
    if (levels.stopPrice != null && Number.isFinite(levels.stopPrice)) {
      slLineRef.current = series.createPriceLine({
        price: levels.stopPrice,
        color: "#f07178",
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "SL",
      });
    }
    if (levels.takeProfitLimit != null && Number.isFinite(levels.takeProfitLimit)) {
      tpLineRef.current = series.createPriceLine({
        price: levels.takeProfitLimit,
        color: "#3dd68c",
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "TP",
      });
    }
  }

  function clearAssistLines(): void {
    const series = seriesRef.current;
    const held = assistLineMapRef.current;
    if (series) {
      for (const h of held.values()) series.removePriceLine(h.line);
    }
    held.clear();
  }

  function applyAssistLines(view: SessionAssistView | null): void {
    const series = seriesRef.current;
    if (!series) {
      assistLineMapRef.current.clear();
      return;
    }
    if (!view?.ready) {
      clearAssistLines();
      return;
    }
    type Spec = { price: number; color: string; style: LineStyle; title: string; width: 1 | 2 };
    const wanted = new Map<string, Spec>();
    const addWanted = (id: string, spec: Spec) => {
      if (!(spec.price > 0) || !Number.isFinite(spec.price)) return;
      wanted.set(id, spec);
    };
    const pl = view.priceLines;
    if (pl.rthOpen) {
      addWanted("open", {
        price: pl.rthOpen.price,
        color: pl.rthOpen.retired ? "#64748b" : "#c5d0dc",
        style: pl.rthOpen.retired ? LineStyle.Dashed : LineStyle.Solid,
        title: pl.rthOpen.retired ? "open (retired)" : "09:30 open",
        width: 1,
      });
    }
    if (pl.pullbackFails.length) {
      for (const f of pl.pullbackFails) {
        addWanted(`pb-${f.n}`, {
          price: f.price,
          color: f.realized === "taken" ? "#c45c5c" : "#e6b450",
          style: LineStyle.Solid,
          title: f.label,
          width: 2,
        });
      }
    } else if (pl.liveMagnet) {
      addWanted("magnet", {
        price: pl.liveMagnet.price,
        color: "#e6b450",
        style: LineStyle.Solid,
        title: pl.liveMagnet.title,
        width: 2,
      });
    }
    if (pl.otfTrail) {
      addWanted("otf", {
        price: pl.otfTrail.price,
        color: "#f07178",
        style: LineStyle.Dashed,
        title: pl.otfTrail.title,
        width: 2,
      });
    }
    if (pl.ovnVwap) {
      addWanted("ovnVwap", {
        price: pl.ovnVwap.price,
        color: "#a78bfa",
        style: LineStyle.Dotted,
        title: "ovn VWAP",
        width: 1,
      });
    }
    if (pl.ema100) {
      addWanted("ema100", {
        price: pl.ema100.price,
        color: "#fb923c",
        style: LineStyle.Dotted,
        title: "EMA100",
        width: 1,
      });
    }

    const held = assistLineMapRef.current;
    const specKey = (s: Spec) =>
      `${s.price.toFixed(6)}|${s.color}|${s.style}|${s.title}|${s.width}`;
    for (const [id, h] of [...held]) {
      const w = wanted.get(id);
      if (w && specKey(w) === h.key) continue;
      series.removePriceLine(h.line);
      held.delete(id);
    }
    let added = 0;
    for (const [id, w] of wanted) {
      if (held.has(id)) continue;
      const line = series.createPriceLine({
        price: w.price,
        color: w.color,
        lineWidth: w.width,
        lineStyle: w.style,
        axisLabelVisible: true,
        title: w.title,
      });
      held.set(id, { line, key: specKey(w) });
      added += 1;
    }
    if (added > 0 || held.size !== wanted.size) {
      console.log("[tt-chart] session-assist lines", {
        signature: view.signature,
        ids: [...held.keys()],
        open: pl.rthOpen,
        magnet: pl.liveMagnet,
        pullbackFails: pl.pullbackFails.map((f) => ({
          n: f.n,
          price: f.price,
          live: f.live,
          label: f.label,
          leftoverP50: f.leftoverP50,
          realized: f.realized,
          takenHm: f.takenHm,
        })),
        otfTrail: pl.otfTrail,
        invalidationState: view.invalidationState,
      });
    }
  }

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

  function syncFvgOverlay(live: ChartBar | null): void {
    const cfg = configRef.current;
    if (!isEnabled(cfg, "mtfFvg")) {
      fvgOverlayRef.current.clear();
      return;
    }
    const zones = fvgZonesForDisplay(
      sessionRef.current,
      displayBarsRef.current,
      live,
    );
    fvgOverlayRef.current.setZones(zones);
    requestAnimationFrame(() => fvgOverlayRef.current.redraw());
  }

  function syncPatternMarkers(mode: "setData" | "update", live: ChartBar | null): void {
    const markers = markersApiRef.current;
    if (!markers) return;
    // Forming 1m cannot confirm — skip per-tick work (PERF-2). Recompute on
    // structural setData and when the live bar closes.
    if (mode === "update" && live?.partial === true) return;
    const bars = displayBarsRef.current;
    if (!bars.length) {
      markers.setMarkers([]);
      patternLogKeyRef.current = "";
      return;
    }
    const next = patternMarkersForDisplay(bars, configRef.current, live);
    markers.setMarkers(next);
    const last = next[next.length - 1] ?? null;
    const key = `${next.length}:${String(last?.time ?? 0)}:${last?.text ?? ""}`;
    if (key !== patternLogKeyRef.current) {
      patternLogKeyRef.current = key;
      console.log("[tt-chart] candlestick patterns", {
        ...patternLogSummary(bars, configRef.current, live),
        last,
      });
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
      fpRef.current,
      liveFpRef.current,
      mode,
    );
    syncFvgOverlay(live);
    syncPatternMarkers(mode, live);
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
      // Platform 0.39.0: the axis said UTC (09:30 as 14:30); New York's time, as in Trade Agent.
      localization: { locale: "en-US", timeFormatter: formatChartCrosshairEt },
      timeScale: {
        tickMarkFormatter: formatChartTickMarkEt,
        borderColor: "#2a3542",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: DEFAULT_RIGHT_OFFSET,
        barSpacing: DEFAULT_BAR_SPACING,
        minBarSpacing: 2,
        shiftVisibleRangeOnNewBar: false,
      },
      rightPriceScale: { borderColor: "#2a3542", autoScale: true },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#3dd68c",
      downColor: "#f07178",
      borderVisible: false,
      wickUpColor: "#3dd68c",
      wickDownColor: "#f07178",
      // TRADER parity: dotted last-price line + axis tag; color = last bar
      // (up mint #3dd68c / down #f07178 — same mechanism as TRADER last-bar color).
      priceLineVisible: true,
      lastValueVisible: true,
      priceLineSource: PriceLineSource.LastBar,
      priceLineWidth: 1,
      priceLineStyle: LineStyle.Dotted,
      priceLineColor: "",
    });
    console.log("[tt-chart] last-price line enabled", {
      priceLineVisible: true,
      lastValueVisible: true,
      priceLineSource: "LastBar",
      priceLineWidth: 1,
      priceLineStyle: "Dotted",
      priceLineColor: "(last bar)",
      upColor: "#3dd68c",
      downColor: "#f07178",
    });
    chartRef.current = chart;
    seriesRef.current = series;
    markersApiRef.current = createSeriesMarkers(series, []);
    patternLogKeyRef.current = "";
    seededRef.current = false;
    paneRef.current = createPaneHandles();

    const overlays = new Map<OverlayId, ISeriesApi<"Line">>();
    for (const def of OVERLAYS) {
      const line = chart.addSeries(LineSeries, {
        color: def.color,
        lineStyle: def.lineStyle,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        visible: isEnabled(configRef.current, def.id),
      });
      overlays.set(def.id, line);
    }
    overlayRef.current = overlays;
    fvgOverlayRef.current.attach(el, chart, series);
    applyProtectiveLines(levelsRef.current);
    applyPendingLine(pendingRef.current, levelsRef.current);
    applyAssistLines(assistRef.current);
    // chart was just (re)created — repaint entry lines for still-open legs
    entryLineMapRef.current = new Map();
    syncEntryLines(entryLinesRef.current);

    if (sessionRef.current.length) seedWarmupOnly(sessionRef.current);

    const onChartClick = (param: MouseEventParams) => {
      const alt = altHeldRef.current || Boolean(param.sourceEvent?.altKey);
      if (alt) {
        const series = seriesRef.current;
        const y = param.point?.y;
        if (series == null || y == null) return;
        const raw = series.coordinateToPrice(y);
        if (raw == null || !Number.isFinite(raw) || !(raw > 0)) {
          console.log("[tt-chart] stamp exit skipped — no price at click", { y, raw });
          return;
        }
        const price = formatStampPrice(raw);
        console.log("[tt-chart] stamp exit price", {
          raw,
          price,
          y,
          time: param.time ?? null,
          selectBarMode: selectBarModeRef.current,
        });
        onStampExitPriceRef.current?.(price);
        return;
      }
      if (!selectBarModeRef.current) return;
      const time = readClickTime(chart, param);
      if (time == null) return;
      onSelectBarAtTimeRef.current?.(time);
    };
    chart.subscribeClick(onChartClick);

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
      chart.unsubscribeClick(onChartClick);
      disposePaneIndicators(chart, paneRef.current);
      fvgOverlayRef.current.dispose();
      slLineRef.current = null;
      tpLineRef.current = null;
      pendingLineRef.current = null;
      assistLineMapRef.current = new Map();
      // chart.remove() disposes the series and its price lines
      entryLineMapRef.current = new Map();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markersApiRef.current = null;
      overlayRef.current = new Map();
      seededRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    seedWarmupOnly(sessionBars);
    if (!seededRef.current) clearOverlays();
  }, [sessionBars]);

  // Toggle visibility / rebuild MACD+BB+FVG when config changes
  useLayoutEffect(() => {
    for (const def of OVERLAYS) {
      overlayRef.current.get(def.id)?.applyOptions({
        visible: isEnabled(indicatorConfig, def.id),
      });
    }
    if (!isEnabled(indicatorConfig, "mtfFvg")) {
      fvgOverlayRef.current.clear();
    }
    if (displayBarsRef.current.length) {
      syncExtras("setData", liveBar);
      const series = seriesRef.current;
      if (series) {
        series.setData(displayBarsRef.current.map(toCandle));
      }
    } else {
      const chart = chartRef.current;
      if (chart) {
        syncPaneIndicators(
          chart,
          paneRef.current,
          indicatorConfig,
          sessionBars,
          [],
          null,
          fpRef.current,
          liveFpRef.current,
          "setData",
        );
      }
    }
  }, [indicatorConfig, sessionBars, liveBar, footprints, liveFootprint]);

  useLayoutEffect(() => {
    applyProtectiveLines(protectiveLevels ?? null);
  }, [protectiveLevels]);

  useLayoutEffect(() => {
    applyPendingLine(pendingExitPrice, protectiveLevels ?? null);
  }, [protectiveLevels, pendingExitPrice]);

  useLayoutEffect(() => {
    applyAssistLines(sessionAssist ?? null);
  }, [sessionAssist]);

  // Signature dep (not the array identity) so ledger polls don't rebuild lines
  useLayoutEffect(() => {
    syncEntryLines(entryLinesRef.current);
  }, [entrySig]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      altHeldRef.current = e.altKey;
      setAltHeld(e.altKey);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "Alt" || !e.altKey) {
        altHeldRef.current = false;
        setAltHeld(false);
      }
    };
    const clear = () => {
      altHeldRef.current = false;
      setAltHeld(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
    };
  }, []);

  useLayoutEffect(() => {
    if (resetBars == null) return;
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    try {
      series.priceScale().applyOptions({ autoScale: true });
      series.setData(resetBars.map((b) => toCandle(b)));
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
      className={`tt-candle-chart${selectBarMode ? " tt-candle-chart--selectBar" : ""}${
        altHeld ? " tt-candle-chart--stampExit" : ""
      }`}
      data-testid="tt-candle-chart"
      data-select-bar={selectBarMode ? "1" : "0"}
      data-sl={protectiveLevels?.stopPrice ?? ""}
      data-tp={protectiveLevels?.takeProfitLimit ?? ""}
      data-pending-exit={pendingExitPrice ?? ""}
      data-entry-lines={entrySig}
      title="⌥/Alt+click stamps Exit $ — adjust the number, then Arm exit"
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        /* canvas children are px-sized by the ResizeObserver — clip so they
           can never become the min-content width of the layout column */
        minWidth: 0,
        overflow: "hidden",
        flex: 1,
        position: "relative",
      }}
    />
  );
}
