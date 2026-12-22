import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  CrosshairMode,
  LineStyle,
  PriceLineSource,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Time,
  type CandlestickData,
  type HistogramData,
  type LineData,
  type MouseEventParams,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ChartBar, DualVolBar, ProtectiveLevels, Quote, TapePrint } from '../../shared/types';
import {
  applySignedPrint,
  applyTapePrint,
  buyVolForDisplay,
  overlayLiveDualVol,
  sellVolForDisplay,
  sideVolSymmetricAutoscale,
} from '../../shared/dualVolume';
import { leeReadySide, tickRuleSide } from '../../shared/tradeSign';
import { useTraderStore } from '../store';
import {
  applyQuoteToLastBarInPlace,
  currentUnixMinuteStartSec,
  barOhlcEqual,
  dedupeSortBars,
  mergePolledBars,
  pointerYInHost,
  SYMBOL_SWITCH_VISIBLE_BARS,
  symbolSwitchLogicalRange,
  tailBarsToUpdate,
  utcSecondsToEtChartTime,
} from './chartBars';
import {
  SC6_BB,
  computeBollinger,
  computeEma,
  computeSessionVwap,
  evaluateSc6BbFade,
  lastEmaValue,
  overlayLineData,
  priceRangeCenteredOn,
} from './chartOverlays';
import {
  fillLinesFromLedger,
  fillLinesSignature,
} from './entryLines';
import { clearFillLines, syncFillLines, type HeldFillLine } from './fillLineSync';
import {
  MACD_COLOR,
  TV_MACD,
  computeMacd,
  isFormingLastBar,
} from './chartMacd';
import {
  HMM_ENVELOPE_LO,
  HMM_ENVELOPE_UP,
  HMM_RIBBON_FAST,
  HMM_RIBBON_SLOW,
  HMM_TRAIL_BEAR,
  HMM_TRAIL_BULL,
  hmmEnhancedBasisColor,
  hmmEnhancedForDisplay,
  type IndicatorPoint,
} from './hmmEnhanced';
import {
  hmmRegimeForDisplay,
  HMM_REGIME_DOWN,
  HMM_REGIME_UP,
} from './hmmRegimeFilter';
import {
  GRAVE_FLY,
  GRAVE_FLY_MARKER,
  HANGING_STAR,
  REVERSAL_MARKER,
  evaluateGraveFly,
  evaluateHangingStar,
} from './candleReversal';
import { IG16_MARKER, evaluateIg16 } from './candlePatternsIg';
import { GROWW38_MARKER, evaluateGroww38 } from './candlePatternsGroww';
import type { CatalogSignal } from './candlePatternGeom';
import {
  DEFAULT_INDICATOR_AXIS_TAGS,
  DEFAULT_INDICATOR_VISIBILITY,
  INDICATOR_LABELS,
  indicatorAxisTagsKey,
  indicatorStorageKey,
  loadIndicatorAxisTags,
  loadIndicatorVisibility,
  saveIndicatorAxisTags,
  saveIndicatorVisibility,
  subPanePlan,
  subPanesMismatch,
  toggleIndicator,
  toggleIndicatorAxisTag,
  type IndicatorAxisTags,
  type IndicatorId,
  type IndicatorVisibility,
  type SubPaneId,
} from './indicatorVisibility';
import { FvgChartOverlay } from './fvgChartOverlay';
import { fvgTrendForDisplay, fvgZonesForDisplay, trendLineColor } from './mtfFvg';
import { IndicatorDrawer } from './IndicatorDrawer';
import { SessionAssistHud } from './SessionAssistHud';
import {
  evaluateSessionAssist,
  isRthMinute,
  type AssistLrMinute,
  type SessionAssistView,
} from './sessionAssist';
import { clearAssistLines, syncAssistLines, type HeldAssistLine } from './sessionAssistLines';
import { isHorizLineHotkey, isVertLineHotkey } from './chartDrawHotkeys';
import { ChartDrawEditModal } from './ChartDrawEditModal';
import { ChartDrawToolbar } from './ChartDrawToolbar';
import { ChartDrawingLayer } from './chartDrawingLayer';
import {
  DEFAULT_DRAWING_STYLE,
  type DrawingHitPart,
  type DrawTool,
  type DrawingRecord,
} from './chartDrawings';
import {
  formatExitPrice,
  isAltKeyEvent,
  isChartStampCapture,
  nextAltArmedUntilMs,
  resolveStampCoordinateY,
} from './exitPriceDraft';

const SL_COLOR = '#ef4444';
const TP_COLOR = '#22c55e';
const PENDING_EXIT_COLOR = '#c4b5fd';
const SIDE_VOL_SCALE_ID = 'right';
/** Same-symbol live updates must not refit the window. */
const DEFAULT_BAR_SPACING = 8;
/** Coalescing runs at quote rate — log a sample, not every frame. */
const OVERLAY_COALESCE_LOG_EVERY = 250;

/**
 * Ceiling on the share of wall time incremental overlay recomputes may consume.
 *
 * `paintOverlays` recomputes EVERY indicator over the WHOLE bar array on every
 * call — three EMAs, Bollinger, session VWAP, MACD, both HMM stacks, MTF FVG
 * and five pattern catalogs. In `'update'` mode all of that is discarded except
 * the final point of each series (see setOrUpdateLine), so cost is O(bars) and
 * the bar count grows all session: ~190 at 09:40, ~720 by the close.
 *
 * Rather than pick a fixed interval, the gap before the next incremental paint
 * is derived from what the last one actually cost: a paint costing C ms is
 * followed by at least C * (1/duty - 1) ms of idle, which bounds this
 * component at `duty` of the main thread no matter how expensive a paint gets.
 * A cheap chart is therefore never throttled at all (at the measured 0.8 ms per
 * paint the implied gap is ~2.4 ms, well under one frame), while a pathological
 * one backs off on its own instead of starving pan, zoom and React.
 *
 * This only ever changes *when* the same functions run, never what they
 * compute. No lookback, warmup or smoothing constant is touched. The candle
 * itself still calls `series.update()` on every quote, so price motion keeps
 * full fidelity. `setData` (new bar, reseed, symbol switch, visibility toggle)
 * is NEVER throttled.
 */
const OVERLAY_PAINT_DUTY_CYCLE = 0.25;
/** Hard ceiling on the derived gap, so a single pathological paint cannot stall the lines. */
const OVERLAY_UPDATE_MAX_INTERVAL_MS = 250;

/** How often the per-frame paint profile is summarised to the console. */
const PAINT_PROFILE_LOG_MS = 5_000;

function dualVolToAssistLr(rows: DualVolBar[]): AssistLrMinute[] {
  return rows.map((b) => ({
    time: b.time,
    buyVol: b.buyVol,
    sellVol: b.sellVol,
    delta: b.delta,
    classified: b.tradeCount,
    unclassified: 0,
  }));
}

function catalogOverlayMarker(
  s: CatalogSignal,
  colors: { long: string; short: string; neutral: string },
): {
  time: UTCTimestamp;
  position: 'belowBar' | 'aboveBar' | 'inBar';
  shape: 'arrowUp' | 'arrowDown' | 'circle';
  color: string;
  text: string;
} {
  const bias = s.bias;
  return {
    time: utcSecondsToEtChartTime(s.time) as UTCTimestamp,
    position: bias === 'long' ? 'belowBar' : bias === 'short' ? 'aboveBar' : 'inBar',
    shape: bias === 'long' ? 'arrowUp' : bias === 'short' ? 'arrowDown' : 'circle',
    color: bias === 'long' ? colors.long : bias === 'short' ? colors.short : colors.neutral,
    text: s.label,
  };
}

function applySymbolSwitchTimeView(
  chart: IChartApi,
  barCount: number,
  symbol: string,
): void {
  const range = symbolSwitchLogicalRange(barCount);
  if (!range) return;
  chart.timeScale().applyOptions({
    rightOffset: 0,
    shiftVisibleRangeOnNewBar: false,
  });
  chart.timeScale().setVisibleLogicalRange(range);
  const lastIndex = barCount - 1;
  console.log('[tr-chart] symbol switch time view', {
    symbol,
    barCount,
    visibleBars: range.to - range.from,
    lastIndex,
    from: range.from,
    to: range.to,
    center: (range.from + range.to) / 2,
    currentCentered: (range.from + range.to) / 2 === lastIndex,
  });
}

function applyEma9CenteredPriceScale(
  series: ISeriesApi<'Candlestick'>,
  barsForPaint: ChartBar[],
  symbol: string,
): void {
  const center = lastEmaValue(barsForPaint, 9);
  if (center == null) {
    console.log('[tr-chart] price scale skip — no EMA9', { symbol });
    return;
  }
  const range = priceRangeCenteredOn(center, barsForPaint, SYMBOL_SWITCH_VISIBLE_BARS);
  if (!range) {
    console.log('[tr-chart] price scale skip — no range', { symbol, center });
    return;
  }
  const scale = series.priceScale();
  scale.setAutoScale(false);
  scale.setVisibleRange(range);
  console.log('[tr-chart] price scale centered on EMA9', {
    symbol,
    ema9: center,
    from: range.from,
    to: range.to,
    mid: (range.from + range.to) / 2,
    lookback: SYMBOL_SWITCH_VISIBLE_BARS,
  });
}

function toCandle(b: ChartBar): CandlestickData<UTCTimestamp> {
  return {
    time: utcSecondsToEtChartTime(b.time) as UTCTimestamp,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
  };
}

function toHist(
  points: ReturnType<typeof buyVolForDisplay>,
): HistogramData<UTCTimestamp>[] {
  return points.map((p) => ({
    time: utcSecondsToEtChartTime(p.time) as UTCTimestamp,
    value: p.value,
    color: p.color,
  }));
}

function paintDiverging(
  buy: ISeriesApi<'Histogram'> | null,
  sell: ISeriesApi<'Histogram'> | null,
  barsForPaint: ChartBar[],
  fps: DualVolBar[],
): void {
  if (!buy || !sell) return;
  if (barsForPaint.length === 0) {
    buy.setData([]);
    sell.setData([]);
    return;
  }
  buy.setData(toHist(buyVolForDisplay(barsForPaint, fps)));
  sell.setData(toHist(sellVolForDisplay(barsForPaint, fps)));
}

/**
 * `setData` replaces a whole series and makes Lightweight Charts re-merge the
 * time scale shared by every pane, so calling it per NBBO quote across ~20
 * series saturates the main thread. `update` is the live path: on a forming bar
 * only the last point moved. `setData` is only for structural changes — reseed,
 * symbol switch, a new bar time, or an indicator visibility toggle.
 */
export type PaintMode = 'setData' | 'update';

/** LWC shows axis labels from `title` + `lastValueVisible`; clear both when tag off. */
function axisTagSeriesOpts(
  show: boolean,
  title: string,
): { lastValueVisible: boolean; title: string } {
  return { lastValueVisible: show, title: show ? title : '' };
}

function setOrUpdateLine(
  series: ISeriesApi<'Line'> | null | undefined,
  points: LineData<UTCTimestamp>[],
  mode: PaintMode,
): void {
  if (!series) return;
  if (points.length === 0) {
    // Clearing an already-empty series still invalidates the shared time scale.
    if (series.dataByIndex(0) != null) series.setData([]);
    return;
  }
  if (mode === 'setData') {
    series.setData(points);
    return;
  }
  series.update(points[points.length - 1]!);
}

function setOrUpdateHist(
  series: ISeriesApi<'Histogram'> | null | undefined,
  points: HistogramData<UTCTimestamp>[],
  mode: PaintMode,
): void {
  if (!series) return;
  if (points.length === 0) {
    if (series.dataByIndex(0) != null) series.setData([]);
    return;
  }
  if (mode === 'setData') {
    series.setData(points);
    return;
  }
  series.update(points[points.length - 1]!);
}

function toLine(points: ReturnType<typeof overlayLineData>): LineData<UTCTimestamp>[] {
  return points.map((p) => ({
    time: p.time as UTCTimestamp,
    value: p.value,
  }));
}

function toLineFromPoints(points: IndicatorPoint[]): LineData<UTCTimestamp>[] {
  return points.map((p) => ({
    time: utcSecondsToEtChartTime(p.time) as UTCTimestamp,
    value: p.value,
  }));
}

const DUAL_VOL_HIST_OPTS = {
  base: 0,
  priceFormat: { type: 'volume' as const },
  priceScaleId: SIDE_VOL_SCALE_ID,
  priceLineVisible: false,
  lastValueVisible: false,
  autoscaleInfoProvider: sideVolSymmetricAutoscale,
};

type OwnedSeries = Parameters<IChartApi['removeSeries']>[0];

function seriesTitle(series: OwnedSeries): string {
  const opts = series.options() as { title?: string };
  return opts.title ?? '';
}

function paneSnapshot(chart: IChartApi): Array<{
  index: number;
  paneIndex: number;
  height: number;
  stretch: number;
  seriesCount: number;
  titles: string[];
}> {
  return chart.panes().map((pane, index) => ({
    index,
    paneIndex: pane.paneIndex(),
    height: pane.getHeight(),
    stretch: pane.getStretchFactor(),
    seriesCount: pane.getSeries().length,
    titles: pane.getSeries().map(seriesTitle),
  }));
}

function dropChartSeries(
  chart: IChartApi,
  series: OwnedSeries | null,
  label: string,
): boolean {
  if (!series) return false;
  let title = label;
  try {
    title = seriesTitle(series) || label;
  } catch {
    title = label;
  }
  try {
    chart.removeSeries(series);
    console.log('[tr-chart] removeSeries', {
      label,
      title,
      panesRemaining: chart.panes().length,
    });
    return true;
  } catch (err) {
    console.warn('[tr-chart] removeSeries failed', {
      label,
      title,
      message: err instanceof Error ? err.message : String(err),
      panesRemaining: chart.panes().length,
    });
    return false;
  }
}

function addDivergingVol(
  chart: IChartApi,
  pane: number,
  buyTitle: string,
  sellTitle: string,
): { buy: ISeriesApi<'Histogram'>; sell: ISeriesApi<'Histogram'> } {
  const buy = chart.addSeries(
    HistogramSeries,
    { ...DUAL_VOL_HIST_OPTS, color: '#26a69a', title: buyTitle },
    pane,
  );
  const sell = chart.addSeries(
    HistogramSeries,
    { ...DUAL_VOL_HIST_OPTS, color: '#ef5350', title: sellTitle },
    pane,
  );
  buy.createPriceLine({
    price: 0,
    color: 'rgba(148, 163, 184, 0.55)',
    lineWidth: 1,
    lineStyle: LineStyle.Solid,
    axisLabelVisible: false,
    title: '',
  });
  return { buy, sell };
}

function addMacdSeries(
  chart: IChartApi,
  pane: number,
): {
  hist: ISeriesApi<'Histogram'>;
  line: ISeriesApi<'Line'>;
  signal: ISeriesApi<'Line'>;
} {
  const hist = chart.addSeries(
    HistogramSeries,
    {
      base: 0,
      color: MACD_COLOR.growAbove,
      priceLineVisible: false,
      lastValueVisible: false,
      title: 'Hist',
    },
    pane,
  );
  const line = chart.addSeries(
    LineSeries,
    {
      color: MACD_COLOR.line,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      title: 'MACD',
    },
    pane,
  );
  const signal = chart.addSeries(
    LineSeries,
    {
      color: MACD_COLOR.signal,
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      title: 'Signal',
    },
    pane,
  );
  hist.createPriceLine({
    price: 0,
    color: MACD_COLOR.zero,
    lineWidth: 1,
    lineStyle: LineStyle.Solid,
    axisLabelVisible: false,
    title: 'Zero',
  });
  return { hist, line, signal };
}

function addHmmRegimeSeries(
  chart: IChartApi,
  pane: number,
): {
  up: ISeriesApi<'Line'>;
  range: ISeriesApi<'Line'>;
} {
  const up = chart.addSeries(
    LineSeries,
    {
      color: HMM_REGIME_UP,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      title: 'HMM P(up)',
    },
    pane,
  );
  const range = chart.addSeries(
    LineSeries,
    {
      color: HMM_REGIME_DOWN,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      title: 'HMM P(up)+P(rg)',
    },
    pane,
  );
  for (const price of [25, 50, 75]) {
    up.createPriceLine({
      price,
      color: 'rgba(148, 163, 184, 0.35)',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: false,
      title: '',
    });
  }
  return { up, range };
}

function CandleChartImpl(props: { barClock?: ReactNode }) {
  const symbol = useTraderStore((s) => s.symbol);
  const quote = useTraderStore((s) => s.quote);
  const ledger = useTraderStore((s) => s.ledger);
  const accountProfile = useTraderStore((s) => s.accountProfile);
  const chartExitStamp = useTraderStore((s) => s.chartExitStamp);
  const setChartExitStamp = useTraderStore((s) => s.setChartExitStamp);
  const exitLineMode = useTraderStore((s) => s.exitLineMode);
  const setExitLineMode = useTraderStore((s) => s.setExitLineMode);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const slLineRef = useRef<IPriceLine | null>(null);
  const tpLineRef = useRef<IPriceLine | null>(null);
  const pendingLineRef = useRef<IPriceLine | null>(null);
  const levelsRef = useRef<ProtectiveLevels | null>(null);
  const altHeldRef = useRef(false);
  const setChartExitStampRef = useRef(setChartExitStamp);
  const setExitLineModeRef = useRef(setExitLineMode);
  const exitLineModeRef = useRef(exitLineMode);
  const lastPointerYRef = useRef<number | null>(null);
  const lastStampAtRef = useRef(0);
  const altArmedUntilRef = useRef(0);
  const displayBarsRef = useRef<ChartBar[]>([]);
  /**
   * RECOVER-100126: the 2dp string last pushed into `lastPaintedClose`.
   *
   * `lastPaintedClose` is rendered only as `.toFixed(2)` (chart title and the
   * exit-line hint), but it was being set on EVERY quote — 50-90 setState calls
   * per second, each reconciling this whole component. Gating on the displayed
   * precision is lossless for what the user sees and removes the re-render.
   */
  const lastShownCloseRef = useRef<string | null>(null);
  const overlayFrameRef = useRef<number | null>(null);
  /** performance.now() of the last incremental overlay recompute. */
  const overlayLastPaintMsRef = useRef(0);
  /** Cost of the last overlay recompute, in ms — drives the adaptive back-off. */
  const overlayLastCostMsRef = useRef(0);
  /**
   * Real cost of the paint path, broken down by section.
   *
   * There was no renderer-side measurement before this: the main process logs
   * `loopLagMaxMs` (4-6ms, healthy) which proves the jank is NOT in main, but
   * nothing said where it actually was. This answers that with numbers instead
   * of inference. Renderer console — open DevTools to read it.
   */
  const paintProfRef = useRef({
    frames: 0,
    totalMs: 0,
    maxMs: 0,
    lastLogMs: 0,
    throttledFrames: 0,
    sections: Object.create(null) as Record<string, number>,
  });
  const overlayCoalesceRef = useRef({
    skipped: 0,
    totalSkipped: 0,
    loggedAtTotal: 0,
    needsSetData: false,
  });
  const seededSymbolRef = useRef<string | null>(null);
  /** Only the fetch that matches this symbol may paint. Prevents stale bars on switch. */
  const barsSymbolRef = useRef<string | null>(null);
  const overlayRef = useRef<{
    ema9: ISeriesApi<'Line'> | null;
    ema20: ISeriesApi<'Line'> | null;
    ema100: ISeriesApi<'Line'> | null;
    vwap: ISeriesApi<'Line'> | null;
    bbMid: ISeriesApi<'Line'> | null;
    bbUpper: ISeriesApi<'Line'> | null;
    bbLower: ISeriesApi<'Line'> | null;
    hmmUpper: ISeriesApi<'Line'> | null;
    hmmLower: ISeriesApi<'Line'> | null;
    hmmFast: ISeriesApi<'Line'> | null;
    hmmSlow: ISeriesApi<'Line'> | null;
    hmmBasis: ISeriesApi<'Line'> | null;
    hmmTrailBull: ISeriesApi<'Line'> | null;
    hmmTrailBear: ISeriesApi<'Line'> | null;
    fvgTrend: ISeriesApi<'Line'> | null;
  }>({
    ema9: null,
    ema20: null,
    ema100: null,
    vwap: null,
    bbMid: null,
    bbUpper: null,
    bbLower: null,
    hmmUpper: null,
    hmmLower: null,
    hmmFast: null,
    hmmSlow: null,
    hmmBasis: null,
    hmmTrailBull: null,
    hmmTrailBear: null,
    fvgTrend: null,
  });
  const fvgOverlayRef = useRef(new FvgChartOverlay());
  const fvgClearedRef = useRef(false);
  const fvgLogKeyRef = useRef('');
  const buyVolRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const sellVolRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const lrBuyVolRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const lrSellVolRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const aggBuyVolRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const aggSellVolRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const dualVolRef = useRef<DualVolBar[]>([]);
  const lrVolRef = useRef<DualVolBar[]>([]);
  const aggVolRef = useRef<DualVolBar[]>([]);
  const liveFpRef = useRef<DualVolBar | null>(null);
  const liveLrRef = useRef<DualVolBar | null>(null);
  const liveAggRef = useRef<DualVolBar | null>(null);
  const fillLineMapRef = useRef<Map<string, HeldFillLine>>(new Map());
  const assistLineMapRef = useRef<Map<string, HeldAssistLine>>(new Map());
  const assistViewRef = useRef<SessionAssistView | null>(null);
  const macdHistRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const macdLineRef = useRef<ISeriesApi<'Line'> | null>(null);
  const macdSignalRef = useRef<ISeriesApi<'Line'> | null>(null);
  const hmmRegimeUpRef = useRef<ISeriesApi<'Line'> | null>(null);
  const hmmRegimeRangeRef = useRef<ISeriesApi<'Line'> | null>(null);
  const lastTapePxRef = useRef<number | null>(null);
  const lastTapeSideRef = useRef<'buy' | 'sell'>('buy');
  const tapeLogRef = useRef(0);
  const lastCrosshairRef = useRef<{ price: number | null; time: UTCTimestamp | null }>({
    price: null,
    time: null,
  });
  const drawingLayerRef = useRef(new ChartDrawingLayer());
  const drawToolRef = useRef<DrawTool>('pointer');
  const drawDragRef = useRef<{
    id: string;
    kind: DrawingRecord['kind'];
    mode: DrawingHitPart;
    startX: number;
    startY: number;
    origPrice?: number;
    origTime?: number;
    origPrice2?: number;
    origTime2?: number;
  } | null>(null);
  const trendPlacingRef = useRef<{
    t1: UTCTimestamp;
    p1: number;
    startX: number;
    startY: number;
  } | null>(null);
  const [drawTool, setDrawTool] = useState<DrawTool>('pointer');
  const [selectedDrawing, setSelectedDrawing] = useState<DrawingRecord | null>(null);
  const [trendPendingUi, setTrendPendingUi] = useState(false);
  drawToolRef.current = drawTool;
  const visRef = useRef<IndicatorVisibility>(DEFAULT_INDICATOR_VISIBILITY);
  const axisTagsRef = useRef<IndicatorAxisTags>(DEFAULT_INDICATOR_AXIS_TAGS);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const fadeLogKeyRef = useRef('');
  const hangStarLogKeyRef = useRef('');
  const graveFlyLogKeyRef = useRef('');
  const ig16LogKeyRef = useRef('');
  const groww38LogKeyRef = useRef('');
  const hmmRegimeLogKeyRef = useRef('');
  const macdLogKeyRef = useRef('');
  const dualVolLogKeyRef = useRef('');
  /** Marker set replace is O(n) inside LWC — skip it when nothing changed. */
  const markerSigRef = useRef('');
  const hmmBasisColorRef = useRef('');
  /** A hidden study must not re-clear its series on every live tick. */
  const clearedRef = useRef({ hmmEnhanced: false, hmmRegime: false, macd: false });
  const symbolRef = useRef(symbol);
  setChartExitStampRef.current = setChartExitStamp;
  setExitLineModeRef.current = setExitLineMode;
  if (exitLineModeRef.current && !exitLineMode) {
    altHeldRef.current = false;
    altArmedUntilRef.current = 0;
    console.log('[tr-chart] EXIT line mode off', {
      source: 'store-falling-edge',
      hint: 'Esc or Arm exit — pan/zoom unblocked; Exit $ line kept',
    });
  }
  exitLineModeRef.current = exitLineMode;
  symbolRef.current = symbol;

  const pendingChartStamp =
    Number(chartExitStamp) > 0 && Number.isFinite(Number(chartExitStamp))
      ? Number(chartExitStamp)
      : null;

  const [bars, setBars] = useState<ChartBar[]>([]);
  const [levels, setLevels] = useState<ProtectiveLevels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [lastPaintedClose, setLastPaintedClose] = useState<number | null>(null);
  const [dualVol, setDualVol] = useState<DualVolBar[]>([]);
  const [lrVol, setLrVol] = useState<DualVolBar[]>([]);
  const [aggVol, setAggVol] = useState<DualVolBar[]>([]);
  const [dualPackMeta, setDualPackMeta] = useState<{
    lrClassified: number;
    lrUnclassified: number;
    aggressorSided: number;
    aggressorUnsigned: number;
    quotes: number;
    quotesTruncated: boolean;
  } | null>(null);
  dualVolRef.current = dualVol;
  lrVolRef.current = lrVol;
  aggVolRef.current = aggVol;
  const [vis, setVis] = useState<IndicatorVisibility>(() =>
    loadIndicatorVisibility(1),
  );
  visRef.current = vis;
  const [axisTags, setAxisTags] = useState<IndicatorAxisTags>(() =>
    loadIndicatorAxisTags(1),
  );
  axisTagsRef.current = axisTags;
  const [drawerOpen, setDrawerOpen] = useState(false);

  const fillSpecs = useMemo(
    () => fillLinesFromLedger(ledger, symbol),
    [ledger, symbol],
  );
  const fillSig = fillLinesSignature(fillSpecs);

  const sessionAssist = useMemo((): SessionAssistView | null => {
    if (!vis.sessionAssist) return null;
    const forming = isFormingLastBar(bars, Date.now());
    const closed = forming && bars.length > 0 ? bars.slice(0, -1) : bars;
    if (closed.length === 0) return null;
    const revealedRth = closed.filter((b) => isRthMinute(b.time));
    const tickFootprints = new Map(
      dualVol.map((b) => [b.time, { buyVol: b.buyVol, sellVol: b.sellVol, delta: b.delta }]),
    );
    return evaluateSessionAssist({
      sessionBars: closed,
      revealedRth,
      lrMinutes: dualVolToAssistLr(lrVol),
      lrMeta: dualPackMeta
        ? {
            quotes: dualPackMeta.quotes,
            truncated: dualPackMeta.quotesTruncated,
            classified: dualPackMeta.lrClassified,
            unclassified: dualPackMeta.lrUnclassified,
          }
        : { quotes: 0, truncated: false, classified: 0, unclassified: 0 },
      tickFootprints,
      symbol,
    });
  }, [vis.sessionAssist, axisTags.sessionAssist, bars, lrVol, dualVol, dualPackMeta, symbol]);
  assistViewRef.current = sessionAssist;

  useEffect(() => {
    const view = vis.sessionAssist ? sessionAssist : null;
    const axisLabels = vis.sessionAssist && axisTags.sessionAssist;
    syncAssistLines(seriesRef.current, assistLineMapRef.current, view, {
      axisLabels,
    });
    if (!sessionAssist) {
      console.log('[tr-chart] session-assist snapshot', {
        symbol,
        ready: false,
        reason: vis.sessionAssist ? 'no closed bars yet' : 'indicator off',
        bars: bars.length,
      });
      return;
    }
    console.log('[tr-chart] session-assist snapshot', {
      signature: sessionAssist.signature,
      ready: sessionAssist.ready,
      reason: sessionAssist.reason,
      dir: sessionAssist.dir,
      rthOpen: sessionAssist.rthOpen,
      ovnVwap: sessionAssist.ovnVwap,
      ema100: sessionAssist.ema100,
      etMinutes: sessionAssist.etMinutes,
      openRetired: sessionAssist.openRetired,
      liveMagnet: sessionAssist.liveMagnet,
      levels: sessionAssist.levels.map((lv) => ({
        id: lv.id,
        price: lv.price,
        failCount: lv.failCount,
        nextFailPct: lv.odds.nextFailPct,
        deltaPp: lv.odds.deltaPp,
        neverRetestPct: lv.odds.neverRetestPct,
        retired: lv.retired,
      })),
      lastFailedReclaim: sessionAssist.lastFailedReclaim,
      liveMagnetTitle: sessionAssist.liveMagnet?.title ?? null,
      pullbackFails: sessionAssist.pullbackFails,
      otf: sessionAssist.otf,
      remaining: sessionAssist.remaining,
      dualVol: sessionAssist.dualVol,
      invalidation: sessionAssist.invalidation,
      invalidationState: sessionAssist.invalidationState,
      invalidationWhy: sessionAssist.invalidationWhy,
      priorLabel: sessionAssist.priorLabel,
    });
  }, [sessionAssist, symbol, vis.sessionAssist, bars.length]);

  levelsRef.current = levels;

  useEffect(() => {
    return window.api.onProtectiveLevels((next) => {
      setLevels(next);
    });
  }, []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.altKey || isAltKeyEvent(e)) {
        altHeldRef.current = true;
        altArmedUntilRef.current = nextAltArmedUntilMs(
          Date.now(),
          'down',
          altArmedUntilRef.current,
        );
        setAltHeld(true);
        console.log('[tr-chart] stamp modifier armed', {
          key: e.key,
          code: e.code,
          altKey: e.altKey,
          until: altArmedUntilRef.current,
        });
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const target = e.target;
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLElement && target.isContentEditable)
        ) {
          /* allow typing in form fields */
        } else {
          const id = drawingLayerRef.current.getSelected()?.id;
          if (id) {
            e.preventDefault();
            drawingLayerRef.current.remove(id);
            setSelectedDrawing(drawingLayerRef.current.getSelected());
          }
        }
      }
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        if (trendPlacingRef.current) {
          trendPlacingRef.current = null;
          drawingLayerRef.current.clearTrendPreview();
          setTrendPendingUi(false);
        }
        const wasExitLineMode = exitLineModeRef.current;
        const wasAltHeld = altHeldRef.current;
        const armedRemainingMs = altArmedUntilRef.current - Date.now();
        const wasOn = wasExitLineMode || wasAltHeld || armedRemainingMs > 0;
        altHeldRef.current = false;
        altArmedUntilRef.current = 0;
        exitLineModeRef.current = false;
        setAltHeld(false);
        setShiftHeld(false);
        setExitLineModeRef.current(false);
        if (wasOn) {
          e.preventDefault();
          console.log('[tr-chart] EXIT line mode off', {
            source: 'escape',
            key: e.key,
            code: e.code,
            wasExitLineMode,
            wasAltHeld,
            armedRemainingMs,
          });
        }
        return;
      }
      if (e.shiftKey || e.key === 'Shift') setShiftHeld(true);
      if (
        isHorizLineHotkey({
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          code: e.code,
          altHeld: altHeldRef.current,
        })
      ) {
        e.preventDefault();
        placeHorizLine('hotkey');
        return;
      }
      if (
        isVertLineHotkey({
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          code: e.code,
          altHeld: altHeldRef.current,
        })
      ) {
        e.preventDefault();
        placeVertLine('hotkey');
      }
    };
    const up = (e: KeyboardEvent) => {
      if (isAltKeyEvent(e)) {
        // Do not drop the latch until after the macOS Option+click pointerdown.
        altArmedUntilRef.current = nextAltArmedUntilMs(
          Date.now(),
          'up',
          altArmedUntilRef.current,
        );
        window.setTimeout(() => {
          if (Date.now() >= altArmedUntilRef.current) {
            altHeldRef.current = false;
            setAltHeld(false);
          }
        }, 1_050);
      }
      if (e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        setShiftHeld(false);
      }
    };
    const clear = () => {
      altHeldRef.current = false;
      setAltHeld(false);
      setShiftHeld(false);
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', clear);
    };
  }, []);

  useEffect(() => {
    chartRef.current?.applyOptions({
      crosshair: {
        mode: CrosshairMode.Normal,
        horzLine: {
          visible: true,
          labelVisible: true,
          color: exitLineMode ? '#c4b5fd' : '#758696',
          labelBackgroundColor: exitLineMode ? '#6d28d9' : '#2a3140',
        },
      },
    });
  }, [altHeld, shiftHeld, exitLineMode]);

  useEffect(() => {
    if (exitLineMode) return;
    setAltHeld(false);
    setShiftHeld(false);
  }, [exitLineMode]);

  useEffect(() => {
    let cancelled = false;
    let loadGen = 0;
    const forSymbol = symbol.toUpperCase();
    setBars([]);
    setLastPaintedClose(null);
    lastShownCloseRef.current = null;
    setError(null);
    setLoading(true);
    displayBarsRef.current = [];
    seededSymbolRef.current = null;
    barsSymbolRef.current = null;
    drawingLayerRef.current.clear();
    setSelectedDrawing(null);
    setTrendPendingUi(false);
    console.log('[tr-chart] symbol switch — clearing series for reload', { forSymbol });

    const load = async () => {
      const gen = ++loadGen;
      try {
        const next = dedupeSortBars(await window.api.chartBars(forSymbol));
        if (cancelled || gen !== loadGen || symbolRef.current.toUpperCase() !== forSymbol) {
          console.log('[tr-chart] bars discarded — stale or symbol moved', {
            loaded: forSymbol,
            active: symbolRef.current,
            gen,
            loadGen,
            cancelled,
            count: next.length,
          });
          return;
        }
        console.log('[tr-chart] bars loaded', {
          symbol: forSymbol,
          gen,
          count: next.length,
          firstTime: next[0]?.time ?? null,
          lastTime: next[next.length - 1]?.time ?? null,
          lastClose: next[next.length - 1]?.close ?? null,
          lastHigh: next[next.length - 1]?.high ?? null,
          lastLow: next[next.length - 1]?.low ?? null,
          firstVolume: next[0]?.volume ?? null,
          lastVolume: next[next.length - 1]?.volume ?? null,
          volumeSum: next.reduce((s, b) => s + (b.volume ?? 0), 0),
        });
        setBars(next);
        barsSymbolRef.current = forSymbol;
        setError(null);
      } catch (err) {
        if (!cancelled && gen === loadGen && symbolRef.current.toUpperCase() === forSymbol) {
          // setBars([]);
          // A failed 15s poll must not wipe the live series — that is the
          // "candles clear and restart / wicks destroyed" path.
          const message = err instanceof Error ? err.message : String(err);
          setError(message);
          console.error('[tr-chart] bars poll failed — keeping painted series', {
            symbol: forSymbol,
            gen,
            liveCount: displayBarsRef.current.length,
            liveLast: displayBarsRef.current[displayBarsRef.current.length - 1] ?? null,
            message,
          });
        }
      } finally {
        if (!cancelled && gen === loadGen && symbolRef.current.toUpperCase() === forSymbol) {
          setLoading(false);
        }
      }
    };
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [symbol]);

  useEffect(() => {
    let cancelled = false;
    let loadGen = 0;
    const forSymbol = symbol.toUpperCase();
    setDualVol([]);
    setLrVol([]);
    setAggVol([]);
    setDualPackMeta(null);
    liveFpRef.current = null;
    liveLrRef.current = null;
    liveAggRef.current = null;
    lastTapePxRef.current = null;
    lastTapeSideRef.current = 'buy';
    tapeLogRef.current = 0;
    console.log('[tr-chart] dual vol reload', { forSymbol });

    const load = async () => {
      const gen = ++loadGen;
      try {
        const pack = await window.api.chartDualVolPack(forSymbol);
        if (cancelled || gen !== loadGen || symbolRef.current.toUpperCase() !== forSymbol) {
          console.log('[tr-chart] dual vol discarded', {
            loaded: forSymbol,
            active: symbolRef.current,
            gen,
            loadGen,
            cancelled,
            tick: pack.tick.length,
            leeReady: pack.leeReady.length,
            aggressor: pack.aggressor.length,
          });
          return;
        }
        const last = pack.tick[pack.tick.length - 1] ?? null;
        console.log('[tr-chart] dual vol pack loaded', {
          symbol: forSymbol,
          gen,
          trades: pack.trades,
          quotes: pack.quotes,
          quotesTruncated: pack.quotesTruncated,
          tickBars: pack.tick.length,
          lrBars: pack.leeReady.length,
          lrClassified: pack.lrClassified,
          lrUnclassified: pack.lrUnclassified,
          aggressorBars: pack.aggressor.length,
          aggressorSided: pack.aggressorSided,
          aggressorUnsigned: pack.aggressorUnsigned,
          lastBuy: last?.buyVol ?? null,
          lastSell: last?.sellVol ?? null,
        });
        const seed = (
          live: DualVolBar | null,
          rest: DualVolBar[],
          tag: string,
        ): DualVolBar | null => {
          const lastRest = rest[rest.length - 1] ?? null;
          if (
            live &&
            lastRest &&
            lastRest.time === live.time &&
            lastRest.tradeCount > live.tradeCount
          ) {
            console.log(`[tr-chart] live ${tag} seeded from REST (REST ahead)`, {
              time: lastRest.time,
              restTrades: lastRest.tradeCount,
              liveTrades: live.tradeCount,
            });
            return lastRest;
          }
          return live;
        };
        liveFpRef.current = seed(liveFpRef.current, pack.tick, 'tick');
        liveLrRef.current = seed(liveLrRef.current, pack.leeReady, 'lee-ready');
        liveAggRef.current = seed(liveAggRef.current, pack.aggressor, 'aggressor');
        setDualVol(pack.tick);
        setLrVol(pack.leeReady);
        setAggVol(pack.aggressor);
        setDualPackMeta({
          lrClassified: pack.lrClassified,
          lrUnclassified: pack.lrUnclassified,
          aggressorSided: pack.aggressorSided,
          aggressorUnsigned: pack.aggressorUnsigned,
          quotes: pack.quotes,
          quotesTruncated: pack.quotesTruncated,
        });
      } catch (err) {
        if (!cancelled && gen === loadGen && symbolRef.current.toUpperCase() !== forSymbol) {
          return;
        }
        if (!cancelled && gen === loadGen && symbolRef.current.toUpperCase() === forSymbol) {
          const message = err instanceof Error ? err.message : String(err);
          console.error('[tr-chart] dual vol poll failed — keeping painted hist', {
            symbol: forSymbol,
            gen,
            liveCount: dualVolRef.current.length,
            message,
          });
        }
      }
    };
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [symbol]);

  useEffect(() => {
    const unsub = window.api.onTapePrint((print: TapePrint) => {
      if (print.symbol !== symbolRef.current) return;
      const forming = displayBarsRef.current[displayBarsRef.current.length - 1] ?? null;
      const printMinute = Math.floor(print.tMs / 60_000) * 60;
      if (liveFpRef.current && printMinute < liveFpRef.current.time) {
        return;
      }

      const roll = (
        liveRef: { current: DualVolBar | null },
        restRef: { current: DualVolBar[] },
        setRest: (next: DualVolBar[]) => void,
      ) => {
        if (liveRef.current && liveRef.current.time !== printMinute) {
          const committed = overlayLiveDualVol(restRef.current, liveRef.current);
          restRef.current = committed;
          setRest(committed);
        }
        if (!liveRef.current || liveRef.current.time !== printMinute) {
          liveRef.current =
            restRef.current.find((b) => b.time === printMinute) ?? null;
        }
      };
      roll(liveFpRef, dualVolRef, setDualVol);
      roll(liveLrRef, lrVolRef, setLrVol);
      roll(liveAggRef, aggVolRef, setAggVol);

      if (lastTapePxRef.current == null && forming) {
        lastTapePxRef.current = forming.close;
      }

      const priorPx = lastTapePxRef.current;
      const priorTick = lastTapeSideRef.current;
      const q = useTraderStore.getState().quote;
      const lrSide =
        q && q.symbol === print.symbol
          ? leeReadySide(
              print.p,
              { tMs: q.ts, bid: q.bid, ask: q.ask },
              priorPx == null ? null : tickRuleSide(print.p, priorPx, priorTick),
            )
          : null;
      if (lrSide) {
        const lrLive = applySignedPrint(
          liveLrRef.current,
          { tMs: print.tMs, p: print.p, s: print.s },
          lrSide,
          forming,
          'lee-ready',
        );
        if (lrLive) {
          liveLrRef.current = lrLive;
          paintLiveLane(lrBuyVolRef.current, lrSellVolRef.current, lrLive, 'dualVolLeeReady');
        }
      } else if (tapeLogRef.current <= 5 || tapeLogRef.current % 25 === 0) {
        console.log('[tr-chart] live Lee–Ready skipped — no usable quote/mid tick', {
          p: print.p,
          hasQuote: Boolean(q && q.symbol === print.symbol),
          bid: q?.bid ?? null,
          ask: q?.ask ?? null,
          quoteTs: q?.ts ?? null,
          printT: print.tMs,
        });
      }

      if (print.aggressor === 'buy' || print.aggressor === 'sell') {
        const aggLive = applySignedPrint(
          liveAggRef.current,
          { tMs: print.tMs, p: print.p, s: print.s, aggressor: print.aggressor },
          print.aggressor,
          forming,
          'aggressor',
        );
        if (aggLive) {
          liveAggRef.current = aggLive;
          paintLiveLane(aggBuyVolRef.current, aggSellVolRef.current, aggLive, 'dualVolAggressor');
        }
      }

      const next = applyTapePrint(
        liveFpRef.current,
        lastTapePxRef.current,
        lastTapeSideRef.current,
        { tMs: print.tMs, p: print.p, s: print.s },
        forming,
      );
      if (!next) return;
      liveFpRef.current = next.live;
      lastTapePxRef.current = next.lastPx;
      lastTapeSideRef.current = next.lastSide;
      tapeLogRef.current += 1;
      if (tapeLogRef.current <= 5 || tapeLogRef.current % 25 === 0) {
        console.log('[tr-chart] live dual vol print', {
          n: tapeLogRef.current,
          time: next.live.time,
          buy: next.live.buyVol,
          sell: next.live.sellVol,
          trades: next.live.tradeCount,
          p: print.p,
          s: print.s,
          lrSide,
          aggressor: print.aggressor ?? null,
          formingTime: forming?.time ?? null,
        });
      }
      paintLiveLane(buyVolRef.current, sellVolRef.current, next.live, 'dualVol');

      const mark =
        q && q.symbol === print.symbol && q.bid > 0 && q.ask >= q.bid
          ? (q.bid + q.ask) / 2
          : print.p;
      pushLiveCandleFromQuote(
        { symbol: print.symbol, bid: mark, ask: mark, ts: print.tMs },
        Date.now(),
      );
    });
    return unsub;
  }, []);

  function clearProtectiveLines(): void {
    const series = seriesRef.current;
    if (series && slLineRef.current) series.removePriceLine(slLineRef.current);
    if (series && tpLineRef.current) series.removePriceLine(tpLineRef.current);
    slLineRef.current = null;
    tpLineRef.current = null;
  }

  function clearPendingLines(): void {
    const series = seriesRef.current;
    if (series && pendingLineRef.current) series.removePriceLine(pendingLineRef.current);
    pendingLineRef.current = null;
  }

  function clearPendingLine(): void {
    clearPendingLines();
  }

  function applyPendingLine(
    price: number | null,
    next: ProtectiveLevels | null,
  ): void {
    clearPendingLines();
    const series = seriesRef.current;
    if (!series) return;
    if (price == null || !Number.isFinite(price) || !(price > 0)) return;
    const armed =
      (next?.stopPrice != null && Math.abs(next.stopPrice - price) < 1e-9) ||
      (next?.takeProfitLimit != null && Math.abs(next.takeProfitLimit - price) < 1e-9);
    if (armed) return;
    pendingLineRef.current = series.createPriceLine({
      price,
      color: PENDING_EXIT_COLOR,
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      axisLabelVisible: true,
      title: 'EXIT?',
    });
  }

  function applyProtectiveLines(next: ProtectiveLevels | null): void {
    const series = seriesRef.current;
    if (!series) return;
    clearProtectiveLines();
    if (!next || next.symbol !== symbolRef.current) return;
    if (next.stopPrice != null && Number.isFinite(next.stopPrice)) {
      slLineRef.current = series.createPriceLine({
        price: next.stopPrice,
        color: SL_COLOR,
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'SL',
      });
    }
    if (next.takeProfitLimit != null && Number.isFinite(next.takeProfitLimit)) {
      tpLineRef.current = series.createPriceLine({
        price: next.takeProfitLimit,
        color: TP_COLOR,
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'TP',
      });
    }
  }

  function pushLiveCandleFromQuote(liveQuote: Quote, nowMs = Date.now()): void {
    const series = seriesRef.current;
    if (!series || liveQuote.symbol !== symbolRef.current) return;
    if (displayBarsRef.current.length === 0) return;
    const prev = displayBarsRef.current;
    const prevCount = prev.length;
    const prevLast = prev[prev.length - 1];
    // NONDESTRUCTIVE 2026-10-08 (RECOVER-100126) — previous line, kept for reference:
    //   const next = applyQuoteToLastBar(prev, liveQuote, nowMs);
    // The pure form allocated two N-length arrays per inbound quote, and N grows
    // all session. prevCount and prevLast are both captured above, which is what
    // the in-place form requires to stay observationally identical here.
    const next = applyQuoteToLastBarInPlace(prev, liveQuote, nowMs);
    const last = next[next.length - 1];
    if (
      !last ||
      !prevLast ||
      (last.time === prevLast.time && last.close === prevLast.close)
    ) {
      return;
    }

    displayBarsRef.current = next;
    // NONDESTRUCTIVE 2026-10-01 (RECOVER-100126) — previous line, kept for reference:
    //   setLastPaintedClose(last.close);
    // Unconditional here meant one React re-render of this component per inbound
    // quote. Only a change at displayed precision can alter the output.
    const shownClose = last.close.toFixed(2);
    if (shownClose !== lastShownCloseRef.current) {
      lastShownCloseRef.current = shownClose;
      setLastPaintedClose(last.close);
    }

    if (next.length > prevCount + 1) {
      console.log('[tr-chart] live candle caught up skipped minutes', {
        symbol: symbolRef.current,
        fromTime: prevLast.time,
        toTime: last.time,
        inserted: next.length - prevCount,
        wallMinute: currentUnixMinuteStartSec(nowMs),
        quoteAgeMs: Number.isFinite(liveQuote.ts) ? nowMs - liveQuote.ts : null,
      });
    }

    try {
      if (next.length > prevCount) {
        for (let i = prevCount; i < next.length; i++) {
          series.update(toCandle(next[i]!));
        }
      } else {
        series.update(toCandle(last));
      }
    } catch (err) {
      console.warn('[tr-chart] live last-bar update skipped', {
        symbol: symbolRef.current,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const coalesce = overlayCoalesceRef.current;
    if (last.time !== prevLast.time) coalesce.needsSetData = true;
    if (overlayFrameRef.current != null) {
      coalesce.skipped += 1;
      return;
    }
    const runOverlayFrame = (): void => {
      overlayFrameRef.current = null;
      const mode: PaintMode = coalesce.needsSetData ? 'setData' : 'update';
      // Incremental recomputes are rate-limited; structural ones never are.
      // Re-arm on the next frame instead of dropping the work, so the final
      // quote in a burst is still painted once the budget window opens.
      if (mode === 'update') {
        const sinceLastMs = performance.now() - overlayLastPaintMsRef.current;
        const requiredGapMs = Math.min(
          OVERLAY_UPDATE_MAX_INTERVAL_MS,
          overlayLastCostMsRef.current * (1 / OVERLAY_PAINT_DUTY_CYCLE - 1),
        );
        if (sinceLastMs < requiredGapMs) {
          paintProfRef.current.throttledFrames += 1;
          overlayFrameRef.current = requestAnimationFrame(runOverlayFrame);
          return;
        }
      }
      const skipped = coalesce.skipped;
      coalesce.skipped = 0;
      coalesce.totalSkipped += skipped;
      coalesce.needsSetData = false;
      const painted = displayBarsRef.current;
      try {
        paintOverlays(painted, mode);
        if (liveFpRef.current) {
          paintLiveLane(buyVolRef.current, sellVolRef.current, liveFpRef.current, 'dualVol');
        }
        if (liveLrRef.current) {
          paintLiveLane(lrBuyVolRef.current, lrSellVolRef.current, liveLrRef.current, 'dualVolLeeReady');
        }
        if (liveAggRef.current) {
          paintLiveLane(
            aggBuyVolRef.current,
            aggSellVolRef.current,
            liveAggRef.current,
            'dualVolAggressor',
          );
        }
      } catch (err) {
        console.warn('[tr-chart] live overlay repaint skipped', {
          symbol: symbolRef.current,
          mode,
          bars: painted.length,
          coalescedQuotes: skipped,
          error: err instanceof Error ? err.message : String(err),
        });
        coalesce.needsSetData = true;
        return;
      }
      if (
        skipped > 0 &&
        coalesce.totalSkipped - coalesce.loggedAtTotal >= OVERLAY_COALESCE_LOG_EVERY
      ) {
        coalesce.loggedAtTotal = coalesce.totalSkipped;
        console.log('[tr-chart] overlay repaint coalesced to frame', {
          symbol: symbolRef.current,
          mode,
          bars: painted.length,
          quotesCoalescedThisFrame: skipped,
          quotesCoalescedTotal: coalesce.totalSkipped,
          lastBarTime: painted[painted.length - 1]?.time ?? null,
          lastClose: painted[painted.length - 1]?.close ?? null,
        });
      }
    };
    overlayFrameRef.current = requestAnimationFrame(runOverlayFrame);
  }

  function paintFvg(barsForPaint: ChartBar[], mode: PaintMode): void {
    const o = overlayRef.current;
    const overlay = fvgOverlayRef.current;
    if (!visRef.current.mtfFvg) {
      if (!fvgClearedRef.current) {
        overlay.clear();
        if (o.fvgTrend && o.fvgTrend.dataByIndex(0) != null) o.fvgTrend.setData([]);
        fvgClearedRef.current = true;
        fvgLogKeyRef.current = '';
        console.log('[tr-chart] MTF FVG cleared', { reason: 'indicator off' });
      }
      return;
    }
    fvgClearedRef.current = false;
    const zones = fvgZonesForDisplay(barsForPaint, barsForPaint, null).map((z) => ({
      ...z,
      startTime: utcSecondsToEtChartTime(z.startTime),
      endTime: utcSecondsToEtChartTime(z.endTime),
    }));
    overlay.setZones(zones);
    const trend = fvgTrendForDisplay(barsForPaint, barsForPaint, null).map((p) => ({
      time: utcSecondsToEtChartTime(p.time) as UTCTimestamp,
      value: p.value,
    }));
    if (o.fvgTrend) {
      setOrUpdateLine(o.fvgTrend, trend, mode);
      if (trend.length) o.fvgTrend.applyOptions({ color: trendLineColor(trend.map((p) => ({ time: p.time, value: p.value }))) });
    }
    const key = `${zones.length}:${zones[0]?.id ?? ''}:${trend.length}`;
    if (key !== fvgLogKeyRef.current) {
      fvgLogKeyRef.current = key;
      console.log('[tr-chart] MTF FVG painted', {
        zones: zones.length,
        trendPoints: trend.length,
        mode,
        newest: zones[0] ? { id: zones[0].id, kind: zones[0].kind, top: zones[0].top, bottom: zones[0].bottom } : null,
      });
    }
  }

  function paintOverlays(barsForPaint: ChartBar[], mode: PaintMode): void {
    // A synchronous reseed supersedes any queued incremental frame, so drop it
    // rather than repainting the same bars twice (and never with a stale mode).
    if (mode === 'setData' && overlayFrameRef.current != null) {
      cancelAnimationFrame(overlayFrameRef.current);
      overlayFrameRef.current = null;
      overlayCoalesceRef.current.skipped = 0;
      overlayCoalesceRef.current.needsSetData = false;
    }
    const o = overlayRef.current;
    const markers = markersApiRef.current;
    if (!o.ema9 || !o.ema20 || !o.ema100 || !o.bbMid || !o.bbUpper || !o.bbLower) return;
    const chart = chartRef.current;
    if (chart && !o.vwap) {
      o.vwap = chart.addSeries(LineSeries, {
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        color: '#2196f3',
        lineWidth: 3,
        lineStyle: LineStyle.Solid,
        title: 'VWAP',
        visible: visRef.current.vwap,
      });
      console.log('[tr-chart] vwap overlay series attached (late init after HMR)');
      applyIndicatorAxisTags(axisTagsRef.current, visRef.current);
    }
    // Past the series guards, so this call is going to do real work. Opening
    // the budget window here (rather than when the frame fired) means a paint
    // that bailed out early does not spend the next one's budget, and a
    // structural setData is not immediately followed by a redundant update.
    overlayLastPaintMsRef.current = performance.now();
    if (barsForPaint.length === 0) {
      o.ema9.setData([]);
      o.ema20.setData([]);
      o.ema100.setData([]);
      o.vwap?.setData([]);
      o.bbMid.setData([]);
      o.bbUpper.setData([]);
      o.bbLower.setData([]);
      paintHmmEnhanced([], 'setData');
      markers?.setMarkers([]);
      fadeLogKeyRef.current = '';
      hangStarLogKeyRef.current = '';
      graveFlyLogKeyRef.current = '';
      ig16LogKeyRef.current = '';
      groww38LogKeyRef.current = '';
      markerSigRef.current = '';
      paintDualVol([]);
      paintMacd([], 'setData');
      paintHmmRegime([], 'setData');
      paintSessionAssist();
      paintFvg([], 'setData');
      applyIndicatorAxisTags(axisTagsRef.current, visRef.current);
      return;
    }
    // Section timers. ~12 performance.now() calls per paint is noise next to
    // the work being measured, and this is the only way to say which indicator
    // actually costs rather than guessing from the source.
    const prof = paintProfRef.current;
    const tStart = performance.now();
    let tMark = tStart;
    const mark = (name: string): void => {
      const now = performance.now();
      prof.sections[name] = (prof.sections[name] ?? 0) + (now - tMark);
      tMark = now;
    };

    const bb = computeBollinger(
      barsForPaint,
      SC6_BB.length,
      SC6_BB.stdevMult,
    );
    mark('bollinger');
    setOrUpdateLine(o.ema9, toLine(overlayLineData(computeEma(barsForPaint, 9))), mode);
    setOrUpdateLine(o.ema20, toLine(overlayLineData(computeEma(barsForPaint, 20))), mode);
    setOrUpdateLine(o.ema100, toLine(overlayLineData(computeEma(barsForPaint, 100))), mode);
    mark('ema9_20_100');
    const vwapPts = computeSessionVwap(barsForPaint);
    setOrUpdateLine(o.vwap, toLine(overlayLineData(vwapPts)), mode);
    if (vwapPts.length === 0 && barsForPaint.length > 0) {
      const rthCount = barsForPaint.filter((b) => isRthMinute(b.time)).length;
      console.log('[tr-chart] vwap empty — RTH bars only; waiting for 09:30 ET or volume', {
        symbol: symbolRef.current,
        totalBars: barsForPaint.length,
        rthBars: rthCount,
        volumeSum: barsForPaint.reduce((s, b) => s + (b.volume ?? 0), 0),
      });
    }
    setOrUpdateLine(o.bbMid, toLine(overlayLineData(bb.mid)), mode);
    setOrUpdateLine(o.bbUpper, toLine(overlayLineData(bb.upper)), mode);
    setOrUpdateLine(o.bbLower, toLine(overlayLineData(bb.lower)), mode);
    mark('vwap_bbPaint');
    paintFvg(barsForPaint, mode);
    mark('mtfFvg');

    paintHmmEnhanced(barsForPaint, mode);
    mark('hmmEnhanced');

    const signals = visRef.current.sc6Fade ? evaluateSc6BbFade(barsForPaint) : [];
    const forming = isFormingLastBar(barsForPaint, Date.now());
    const reversal = visRef.current.hangStar
      ? evaluateHangingStar(barsForPaint, forming)
      : [];
    const graveFly = visRef.current.graveFly
      ? evaluateGraveFly(barsForPaint, forming)
      : [];
    const ig16 = visRef.current.ig16 ? evaluateIg16(barsForPaint, forming) : [];
    const groww38 = visRef.current.groww38
      ? evaluateGroww38(barsForPaint, forming)
      : [];
    mark('patternCatalogs');
    const fadeMarkers = signals.map((s) => ({
      time: utcSecondsToEtChartTime(s.time) as UTCTimestamp,
      position: (s.kind === 'long' ? 'belowBar' : 'aboveBar') as
        | 'belowBar'
        | 'aboveBar',
      shape: (s.kind === 'long' ? 'arrowUp' : 'arrowDown') as
        | 'arrowUp'
        | 'arrowDown',
      color: '#facc15',
      text: s.label,
    }));
    const hangMarkers = reversal.map((s) => ({
      time: utcSecondsToEtChartTime(s.time) as UTCTimestamp,
      position: (s.bias === 'long' ? 'belowBar' : 'aboveBar') as
        | 'belowBar'
        | 'aboveBar',
      shape: (s.bias === 'long' ? 'arrowUp' : 'arrowDown') as
        | 'arrowUp'
        | 'arrowDown',
      color: s.bias === 'long' ? REVERSAL_MARKER.long : REVERSAL_MARKER.short,
      text: s.label,
    }));
    const graveMarkers = graveFly.map((s) => ({
      time: utcSecondsToEtChartTime(s.time) as UTCTimestamp,
      position: (s.bias === 'long' ? 'belowBar' : 'aboveBar') as
        | 'belowBar'
        | 'aboveBar',
      shape: (s.bias === 'long' ? 'arrowUp' : 'arrowDown') as
        | 'arrowUp'
        | 'arrowDown',
      color: s.bias === 'long' ? GRAVE_FLY_MARKER.long : GRAVE_FLY_MARKER.short,
      text: s.label,
    }));
    const igMarkers = ig16.map((s) => catalogOverlayMarker(s, IG16_MARKER));
    const growwMarkers = groww38.map((s) => catalogOverlayMarker(s, GROWW38_MARKER));
    const merged = [...fadeMarkers, ...hangMarkers, ...graveMarkers, ...igMarkers, ...growwMarkers].sort(
      (a, b) => (a.time as number) - (b.time as number),
    );
    // Replacing the marker set costs a full recalculation inside LWC and is a
    // known jank source on large series, so only push a set that actually moved.
    const markerSig = merged
      .map((m) => `${m.time as number}|${m.shape}|${m.position}|${m.color}|${m.text}`)
      .join(';');
    if (markerSig !== markerSigRef.current) {
      markerSigRef.current = markerSig;
      markers?.setMarkers(merged);
    }
    mark('markers');
    const last = signals[signals.length - 1] ?? null;
    const fadeKey = `${signals.length}:${last?.time ?? 0}`;
    if (fadeKey !== fadeLogKeyRef.current) {
      fadeLogKeyRef.current = fadeKey;
      console.log('[tr-chart] SC6 BB fade', {
        settings: { ...SC6_BB },
        count: signals.length,
        last,
      });
    }
    const lastRev = reversal[reversal.length - 1] ?? null;
    const hangKey = `${reversal.length}:${lastRev?.time ?? 0}:${lastRev?.kind ?? ''}:${forming ? 1 : 0}`;
    if (hangKey !== hangStarLogKeyRef.current) {
      hangStarLogKeyRef.current = hangKey;
      console.log('[tr-chart] hanging/star', {
        settings: { ...HANGING_STAR },
        forming,
        count: reversal.length,
        hangingMan: reversal.filter((s) => s.kind === 'hangingMan').length,
        shootingStar: reversal.filter((s) => s.kind === 'shootingStar').length,
        hammer: reversal.filter((s) => s.kind === 'hammer').length,
        invertedHammer: reversal.filter((s) => s.kind === 'invertedHammer').length,
        last: lastRev,
      });
    }
    const lastGf = graveFly[graveFly.length - 1] ?? null;
    const gfKey = `${graveFly.length}:${lastGf?.time ?? 0}:${lastGf?.kind ?? ''}:${forming ? 1 : 0}`;
    if (gfKey !== graveFlyLogKeyRef.current) {
      graveFlyLogKeyRef.current = gfKey;
      console.log('[tr-chart] gravestone/firefly', {
        settings: { ...GRAVE_FLY },
        forming,
        count: graveFly.length,
        gravestone: graveFly.filter((s) => s.kind === 'gravestone').length,
        firefly: graveFly.filter((s) => s.kind === 'firefly').length,
        gravestoneLow: graveFly.filter((s) => s.kind === 'gravestoneLow').length,
        fireflyHigh: graveFly.filter((s) => s.kind === 'fireflyHigh').length,
        last: lastGf,
      });
    }
    const lastIg = ig16[ig16.length - 1] ?? null;
    const igKey = `${ig16.length}:${lastIg?.time ?? 0}:${lastIg?.id ?? ''}:${forming ? 1 : 0}`;
    if (igKey !== ig16LogKeyRef.current) {
      ig16LogKeyRef.current = igKey;
      const byId: Record<string, number> = {};
      for (const s of ig16) byId[s.id] = (byId[s.id] ?? 0) + 1;
      console.log('[tr-chart] IG16 patterns', {
        forming,
        count: ig16.length,
        byId,
        last: lastIg,
      });
    }
    const lastGw = groww38[groww38.length - 1] ?? null;
    const gwKey = `${groww38.length}:${lastGw?.time ?? 0}:${lastGw?.id ?? ''}:${forming ? 1 : 0}`;
    if (gwKey !== groww38LogKeyRef.current) {
      groww38LogKeyRef.current = gwKey;
      const byId: Record<string, number> = {};
      for (const s of groww38) byId[s.id] = (byId[s.id] ?? 0) + 1;
      console.log('[tr-chart] Groww38 patterns', {
        forming,
        count: groww38.length,
        byId,
        last: lastGw,
      });
    }
    mark('catalogLogs');
    paintMacd(barsForPaint, mode);
    mark('macd');
    paintHmmRegime(barsForPaint, mode);
    mark('hmmRegime');
    paintSessionAssist();
    mark('sessionAssist');

    const frameMs = performance.now() - tStart;
    overlayLastCostMsRef.current = frameMs;
    prof.frames += 1;
    prof.totalMs += frameMs;
    if (frameMs > prof.maxMs) prof.maxMs = frameMs;
    if (prof.lastLogMs === 0) prof.lastLogMs = tStart;
    if (tStart - prof.lastLogMs >= PAINT_PROFILE_LOG_MS) {
      const windowMs = tStart - prof.lastLogMs;
      const top = Object.entries(prof.sections)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}=${(v / prof.frames).toFixed(2)}ms`);
      console.log('[tr-chart][perf] overlay paint budget', {
        symbol: symbolRef.current,
        bars: barsForPaint.length,
        paints: prof.frames,
        throttledFrames: prof.throttledFrames,
        avgMs: Number((prof.totalMs / prof.frames).toFixed(2)),
        maxMs: Number(prof.maxMs.toFixed(2)),
        // Share of wall time this component spent inside paintOverlays. Above
        // ~30% the UI has no headroom left for pan/zoom or React.
        mainThreadPct: Number(((prof.totalMs / windowMs) * 100).toFixed(1)),
        perPaint: top,
      });
      prof.frames = 0;
      prof.totalMs = 0;
      prof.maxMs = 0;
      prof.throttledFrames = 0;
      prof.sections = Object.create(null) as Record<string, number>;
      prof.lastLogMs = tStart;
    }
    // Measure the gap from completion, not from entry, so the back-off counts
    // idle time between paints rather than the period of their starts. That is
    // what makes OVERLAY_PAINT_DUTY_CYCLE an actual bound on main-thread share.
    overlayLastPaintMsRef.current = performance.now();
    applyIndicatorAxisTags(axisTagsRef.current, visRef.current);
  }

  function paintHmmEnhanced(barsForPaint: ChartBar[], mode: PaintMode): void {
    const o = overlayRef.current;
    if (
      !o.hmmUpper ||
      !o.hmmLower ||
      !o.hmmFast ||
      !o.hmmSlow ||
      !o.hmmBasis ||
      !o.hmmTrailBull ||
      !o.hmmTrailBear
    ) {
      return;
    }
    if (barsForPaint.length === 0 || !visRef.current.hmmEnhanced) {
      if (clearedRef.current.hmmEnhanced) return;
      clearedRef.current.hmmEnhanced = true;
      o.hmmUpper.setData([]);
      o.hmmLower.setData([]);
      o.hmmFast.setData([]);
      o.hmmSlow.setData([]);
      o.hmmBasis.setData([]);
      o.hmmTrailBull.setData([]);
      o.hmmTrailBear.setData([]);
      hmmBasisColorRef.current = '';
      return;
    }
    clearedRef.current.hmmEnhanced = false;
    const forming = isFormingLastBar(barsForPaint, Date.now());
    const lastBar = barsForPaint[barsForPaint.length - 1]!;
    const liveBar =
      forming && lastBar ? ({ ...lastBar, partial: true } as ChartBar) : null;
    const hmm = hmmEnhancedForDisplay(barsForPaint, barsForPaint, liveBar);
    setOrUpdateLine(o.hmmUpper, toLineFromPoints(hmm.upper), mode);
    setOrUpdateLine(o.hmmLower, toLineFromPoints(hmm.lower), mode);
    setOrUpdateLine(o.hmmFast, toLineFromPoints(hmm.fast), mode);
    setOrUpdateLine(o.hmmSlow, toLineFromPoints(hmm.slow), mode);
    setOrUpdateLine(o.hmmBasis, toLineFromPoints(hmm.basis), mode);
    setOrUpdateLine(o.hmmTrailBull, toLineFromPoints(hmm.trailBull), mode);
    setOrUpdateLine(o.hmmTrailBear, toLineFromPoints(hmm.trailBear), mode);
    if (hmm.last) {
      const basisColor = hmmEnhancedBasisColor(hmm.last.domState);
      if (basisColor !== hmmBasisColorRef.current) {
        hmmBasisColorRef.current = basisColor;
        o.hmmBasis.applyOptions({ color: basisColor });
      }
    }
  }

  function paintHmmRegime(barsForPaint: ChartBar[], mode: PaintMode): void {
    const up = hmmRegimeUpRef.current;
    const range = hmmRegimeRangeRef.current;
    if (!up || !range) return;
    if (barsForPaint.length === 0 || !visRef.current.hmmRegime) {
      if (clearedRef.current.hmmRegime) return;
      clearedRef.current.hmmRegime = true;
      up.setData([]);
      range.setData([]);
      hmmRegimeLogKeyRef.current = '';
      return;
    }
    clearedRef.current.hmmRegime = false;
    const forming = isFormingLastBar(barsForPaint, Date.now());
    const lastBar = barsForPaint[barsForPaint.length - 1]!;
    const liveBar =
      forming && lastBar ? ({ ...lastBar, partial: true } as ChartBar) : null;
    const rg = hmmRegimeForDisplay(barsForPaint, barsForPaint, liveBar);
    setOrUpdateLine(up, toLineFromPoints(rg.up), mode);
    setOrUpdateLine(range, toLineFromPoints(rg.rangeEdge), mode);
    const last = rg.last;
    const regimeKey = `${rg.up.length}:${last?.time ?? 0}:${last?.official ?? ''}`;
    if (regimeKey !== hmmRegimeLogKeyRef.current) {
      hmmRegimeLogKeyRef.current = regimeKey;
      console.log('[tr-chart] HMM Regime painted', {
        mode,
        points: rg.up.length,
        lastTime: last?.time ?? null,
        official: last?.official ?? null,
        pUp: last ? Math.round(last.pUp * 100) : null,
      });
    }
  }

  function paintSessionAssist(): void {
    const view = visRef.current.sessionAssist ? assistViewRef.current : null;
    const axisLabels =
      visRef.current.sessionAssist && axisTagsRef.current.sessionAssist;
    syncAssistLines(seriesRef.current, assistLineMapRef.current, view, {
      axisLabels,
    });
  }

  function paintDualVol(barsForPaint: ChartBar[]): void {
    const tick = overlayLiveDualVol(dualVolRef.current, liveFpRef.current);
    const lr = overlayLiveDualVol(lrVolRef.current, liveLrRef.current);
    const agg = overlayLiveDualVol(aggVolRef.current, liveAggRef.current);
    paintDiverging(buyVolRef.current, sellVolRef.current, barsForPaint, tick);
    paintDiverging(lrBuyVolRef.current, lrSellVolRef.current, barsForPaint, lr);
    paintDiverging(aggBuyVolRef.current, aggSellVolRef.current, barsForPaint, agg);
    const lastFp = tick[tick.length - 1] ?? null;
    const dualKey = `${barsForPaint.length}:${tick.length}:${lastFp?.time ?? 0}:${lastFp?.buyVol ?? 0}:${lastFp?.sellVol ?? 0}`;
    if (dualKey !== dualVolLogKeyRef.current) {
      dualVolLogKeyRef.current = dualKey;
      console.log('[tr-chart] dual vol painted', {
        bars: barsForPaint.length,
        tick: tick.length,
        leeReady: lr.length,
        aggressor: agg.length,
        attached: presentSubPanes(),
        lastBuy: lastFp?.buyVol ?? null,
        lastSell: lastFp?.sellVol ?? null,
        liveTime: liveFpRef.current?.time ?? null,
        liveTrades: liveFpRef.current?.tradeCount ?? null,
        lrLiveTrades: liveLrRef.current?.tradeCount ?? null,
        aggLiveTrades: liveAggRef.current?.tradeCount ?? null,
      });
    }
  }

  function paintMacd(barsForPaint: ChartBar[], mode: PaintMode): void {
    const hist = macdHistRef.current;
    const line = macdLineRef.current;
    const sig = macdSignalRef.current;
    if (!hist || !line || !sig) return;
    if (barsForPaint.length === 0 || !visRef.current.macd) {
      if (clearedRef.current.macd) return;
      clearedRef.current.macd = true;
      hist.setData([]);
      line.setData([]);
      sig.setData([]);
      macdLogKeyRef.current = '';
      return;
    }
    clearedRef.current.macd = false;
    const forming = isFormingLastBar(barsForPaint, Date.now());
    const pts = computeMacd(barsForPaint, TV_MACD, forming);
    setOrUpdateHist(
      hist,
      pts.map((p) => ({
        time: utcSecondsToEtChartTime(p.time) as UTCTimestamp,
        value: p.hist,
        color: p.histColor,
      })),
      mode,
    );
    setOrUpdateLine(
      line,
      pts.map((p) => ({
        time: utcSecondsToEtChartTime(p.time) as UTCTimestamp,
        value: p.macd,
        color: MACD_COLOR.line,
      })),
      mode,
    );
    setOrUpdateLine(
      sig,
      pts.map((p) => ({
        time: utcSecondsToEtChartTime(p.time) as UTCTimestamp,
        value: p.signal,
        color: MACD_COLOR.signal,
      })),
      mode,
    );
    const last = pts[pts.length - 1] ?? null;
    const macdKey = `${pts.length}:${last?.time ?? 0}:${last?.hist ?? ''}:${last?.histColor ?? ''}`;
    if (macdKey !== macdLogKeyRef.current) {
      macdLogKeyRef.current = macdKey;
      console.log('[tr-chart] MACD painted', {
        mode,
        settings: { ...TV_MACD },
        formingDropped: forming && TV_MACD.waitForTimeframeCloses,
        points: pts.length,
        lastTime: last?.time ?? null,
        lastMacd: last?.macd ?? null,
        lastSignal: last?.signal ?? null,
        lastHist: last?.hist ?? null,
        lastHistColor: last?.histColor ?? null,
      });
    }
  }

  function presentSubPanes(): Record<SubPaneId, boolean> {
    return {
      dualVol: buyVolRef.current != null && sellVolRef.current != null,
      dualVolLeeReady: lrBuyVolRef.current != null && lrSellVolRef.current != null,
      dualVolAggressor: aggBuyVolRef.current != null && aggSellVolRef.current != null,
      hmmRegime:
        hmmRegimeUpRef.current != null && hmmRegimeRangeRef.current != null,
      macd:
        macdHistRef.current != null &&
        macdLineRef.current != null &&
        macdSignalRef.current != null,
    };
  }

  function dropOwnedSubPaneSeries(chart: IChartApi): string[] {
    const removed: string[] = [];
    const owned: Array<[string, { current: OwnedSeries | null }]> = [
      ['dualVol.buy', buyVolRef],
      ['dualVol.sell', sellVolRef],
      ['dualVolLeeReady.buy', lrBuyVolRef],
      ['dualVolLeeReady.sell', lrSellVolRef],
      ['dualVolAggressor.buy', aggBuyVolRef],
      ['dualVolAggressor.sell', aggSellVolRef],
      ['hmmRegime.up', hmmRegimeUpRef],
      ['hmmRegime.range', hmmRegimeRangeRef],
      ['macd.hist', macdHistRef],
      ['macd.line', macdLineRef],
      ['macd.signal', macdSignalRef],
    ];
    for (const [label, ref] of owned) {
      if (dropChartSeries(chart, ref.current, label)) removed.push(label);
      ref.current = null;
    }
    // LWC drops a pane when its last series is gone. Sweep empty leftovers
    // from the bottom so pane 0 (candles + overlays) is never removed.
    let guard = 0;
    while (chart.panes().length > 1 && guard < 8) {
      const index = chart.panes().length - 1;
      const leftover = chart.panes()[index]?.getSeries() ?? [];
      if (leftover.length > 0) {
        console.warn('[tr-chart] sub-pane still has series after drop; skip removePane', {
          index,
          titles: leftover.map(seriesTitle),
          panes: paneSnapshot(chart),
        });
        break;
      }
      try {
        chart.removePane(index);
        console.log('[tr-chart] removePane', {
          index,
          remaining: chart.panes().length,
          panes: paneSnapshot(chart),
        });
      } catch (err) {
        console.warn('[tr-chart] removePane failed', {
          index,
          message: err instanceof Error ? err.message : String(err),
          panes: paneSnapshot(chart),
        });
        break;
      }
      guard += 1;
    }
    return removed;
  }

  function rebuildSubPanes(chart: IChartApi, next: IndicatorVisibility): void {
    const before = paneSnapshot(chart);
    const removed = dropOwnedSubPaneSeries(chart);
    const afterDrop = paneSnapshot(chart);
    const plan = subPanePlan(next);
    for (const slot of plan) {
      if (slot.id === 'dualVol') {
        const pair = addDivergingVol(chart, slot.paneIndex, 'Buy', 'Sell');
        buyVolRef.current = pair.buy;
        sellVolRef.current = pair.sell;
      } else if (slot.id === 'dualVolLeeReady') {
        const pair = addDivergingVol(chart, slot.paneIndex, 'LR Buy', 'LR Sell');
        lrBuyVolRef.current = pair.buy;
        lrSellVolRef.current = pair.sell;
      } else if (slot.id === 'dualVolAggressor') {
        const pair = addDivergingVol(chart, slot.paneIndex, 'Agg Buy', 'Agg Sell');
        aggBuyVolRef.current = pair.buy;
        aggSellVolRef.current = pair.sell;
      } else if (slot.id === 'hmmRegime') {
        const rg = addHmmRegimeSeries(chart, slot.paneIndex);
        hmmRegimeUpRef.current = rg.up;
        hmmRegimeRangeRef.current = rg.range;
      } else {
        const macd = addMacdSeries(chart, slot.paneIndex);
        macdHistRef.current = macd.hist;
        macdLineRef.current = macd.line;
        macdSignalRef.current = macd.signal;
      }
    }
    const panes = chart.panes();
    panes[0]?.setStretchFactor(1);
    for (const slot of plan) {
      panes[slot.paneIndex]?.setStretchFactor(slot.stretch);
    }
    console.log('[tr-chart] sub-panes rebuild', {
      vis: {
        dualVol: next.dualVol,
        dualVolLeeReady: next.dualVolLeeReady,
        dualVolAggressor: next.dualVolAggressor,
        hmmRegime: next.hmmRegime,
        macd: next.macd,
      },
      plan,
      removed,
      panesBefore: before,
      panesAfterDrop: afterDrop,
      panesAfterCreate: paneSnapshot(chart),
    });
  }

  function applyIndicatorAxisTags(
    tags: IndicatorAxisTags,
    visState: IndicatorVisibility,
  ): void {
    const on = (id: IndicatorId): boolean => visState[id] && tags[id];
    const o = overlayRef.current;
    o.ema9?.applyOptions(axisTagSeriesOpts(on('ema9'), 'EMA9'));
    o.ema20?.applyOptions(axisTagSeriesOpts(on('ema20'), 'EMA20'));
    o.ema100?.applyOptions(axisTagSeriesOpts(on('ema100'), 'EMA100'));
    o.vwap?.applyOptions(axisTagSeriesOpts(on('vwap'), 'VWAP'));
    o.bbMid?.applyOptions(axisTagSeriesOpts(on('bb'), `BB mid ${SC6_BB.length}`));
    o.bbUpper?.applyOptions(axisTagSeriesOpts(on('bb'), `BB up ${SC6_BB.length}`));
    o.bbLower?.applyOptions(axisTagSeriesOpts(on('bb'), `BB lo ${SC6_BB.length}`));
    o.hmmUpper?.applyOptions(axisTagSeriesOpts(on('hmmEnhanced'), 'HMM Env Up'));
    o.hmmLower?.applyOptions(axisTagSeriesOpts(on('hmmEnhanced'), 'HMM Env Lo'));
    o.hmmFast?.applyOptions(axisTagSeriesOpts(on('hmmEnhanced'), 'HMM Fast'));
    o.hmmSlow?.applyOptions(axisTagSeriesOpts(on('hmmEnhanced'), 'HMM Slow'));
    o.hmmBasis?.applyOptions(axisTagSeriesOpts(on('hmmEnhanced'), 'HMM Basis'));
    o.hmmTrailBull?.applyOptions(axisTagSeriesOpts(on('hmmEnhanced'), 'HMM Trail Bull'));
    o.hmmTrailBear?.applyOptions(axisTagSeriesOpts(on('hmmEnhanced'), 'HMM Trail Bear'));
    o.fvgTrend?.applyOptions(axisTagSeriesOpts(on('mtfFvg'), 'FVG Trend'));
    const dv = axisTagSeriesOpts(on('dualVol'), 'Buy');
    buyVolRef.current?.applyOptions(dv);
    sellVolRef.current?.applyOptions(axisTagSeriesOpts(on('dualVol'), 'Sell'));
    lrBuyVolRef.current?.applyOptions(axisTagSeriesOpts(on('dualVolLeeReady'), 'LR Buy'));
    lrSellVolRef.current?.applyOptions(axisTagSeriesOpts(on('dualVolLeeReady'), 'LR Sell'));
    aggBuyVolRef.current?.applyOptions(
      axisTagSeriesOpts(on('dualVolAggressor'), 'Agg Buy'),
    );
    aggSellVolRef.current?.applyOptions(
      axisTagSeriesOpts(on('dualVolAggressor'), 'Agg Sell'),
    );
    macdLineRef.current?.applyOptions(axisTagSeriesOpts(on('macd'), 'MACD'));
    macdSignalRef.current?.applyOptions(axisTagSeriesOpts(on('macd'), 'Signal'));
    macdHistRef.current?.applyOptions({ lastValueVisible: false, title: '' });
    hmmRegimeUpRef.current?.applyOptions(axisTagSeriesOpts(on('hmmRegime'), 'HMM P(up)'));
    hmmRegimeRangeRef.current?.applyOptions(
      axisTagSeriesOpts(on('hmmRegime'), 'HMM P(up)+P(rg)'),
    );
    paintSessionAssist();
  }

  function applyIndicatorVisibility(next: IndicatorVisibility): void {
    const o = overlayRef.current;
    o.ema9?.applyOptions({ visible: next.ema9 });
    o.ema20?.applyOptions({ visible: next.ema20 });
    o.ema100?.applyOptions({ visible: next.ema100 });
    o.vwap?.applyOptions({ visible: next.vwap });
    o.bbMid?.applyOptions({ visible: next.bb });
    o.bbUpper?.applyOptions({ visible: next.bb });
    o.bbLower?.applyOptions({ visible: next.bb });
    o.hmmUpper?.applyOptions({ visible: next.hmmEnhanced });
    o.hmmLower?.applyOptions({ visible: next.hmmEnhanced });
    o.hmmFast?.applyOptions({ visible: next.hmmEnhanced });
    o.hmmSlow?.applyOptions({ visible: next.hmmEnhanced });
    o.hmmBasis?.applyOptions({ visible: next.hmmEnhanced });
    o.hmmTrailBull?.applyOptions({ visible: next.hmmEnhanced });
    o.hmmTrailBear?.applyOptions({ visible: next.hmmEnhanced });
    o.fvgTrend?.applyOptions({ visible: next.mtfFvg });
    const chart = chartRef.current;
    const present = presentSubPanes();
    if (chart && subPanesMismatch(next, present)) {
      rebuildSubPanes(chart, next);
    }
    // Toggling a study reseeds it — its series may be empty or stale.
    paintOverlays(displayBarsRef.current, 'setData');
    paintDualVol(displayBarsRef.current);
    paintSessionAssist();
    applyIndicatorAxisTags(axisTagsRef.current, next);
    console.log('[tr-chart] indicator visibility', {
      ...next,
      presentBefore: present,
      presentAfter: presentSubPanes(),
      subPanePlan: subPanePlan(next),
      panes: chart ? paneSnapshot(chart) : [],
    });
  }

  function onToggleIndicator(id: IndicatorId): void {
    setVis((prev) => {
      const next = toggleIndicator(prev, id);
      saveIndicatorVisibility(next, accountProfile);
      console.log('[tr-chart] indicator toggle', {
        id,
        on: next[id],
        accountProfile,
      });
      return next;
    });
  }

  /**
   * Apply a whole visibility set in ONE state update.
   *
   * Preset load, import, all-off and restore all land here rather than looping
   * over `onToggleIndicator`. Each visibility change drives a structural
   * `setData` repaint across every series, so applying nineteen changes as
   * nineteen updates would be nineteen full repaints in a row. One update is
   * one repaint, which is what a visibility change is supposed to cost.
   */
  function onApplyIndicatorVis(next: IndicatorVisibility): void {
    setVis((prev) => {
      const changed = INDICATOR_LABELS.filter((row) => prev[row.id] !== next[row.id]);
      if (changed.length === 0) return prev;
      saveIndicatorVisibility(next, accountProfile);
      console.log('[tr-chart] indicator set applied', {
        accountProfile,
        changed: changed.map((row) => row.id),
        changedCount: changed.length,
      });
      return next;
    });
  }

  function onToggleIndicatorAxisTag(id: IndicatorId): void {
    setAxisTags((prev) => {
      const next = toggleIndicatorAxisTag(prev, id);
      saveIndicatorAxisTags(next, accountProfile);
      axisTagsRef.current = next;
      applyIndicatorAxisTags(next, visRef.current);
      console.log('[tr-chart] indicator axis tag toggle', {
        id,
        on: next[id],
        accountProfile,
      });
      return next;
    });
  }

  function syncSelectedDrawing(): void {
    setSelectedDrawing(drawingLayerRef.current.getSelected());
  }

  function refreshDrawingTimeScaleLinear(): void {
    const chart = chartRef.current;
    const bars = displayBarsRef.current;
    if (!chart || bars.length < 2) return;
    const tA = utcSecondsToEtChartTime(bars[bars.length - 2].time) as UTCTimestamp;
    const tB = utcSecondsToEtChartTime(bars[bars.length - 1].time) as UTCTimestamp;
    const xA = chart.timeScale().timeToCoordinate(tA);
    const xB = chart.timeScale().timeToCoordinate(tB);
    if (xA != null && xB != null && typeof tA === 'number' && typeof tB === 'number') {
      drawingLayerRef.current.setTimeScaleLinear(tA, xA, tB, xB);
    }
  }

  function readChartPointer(e: { clientX: number; clientY: number }): {
    x: number;
    y: number;
    price: number | null;
    time: UTCTimestamp | null;
  } | null {
    const el = hostRef.current;
    const series = seriesRef.current;
    if (!el || !series) return null;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    refreshDrawingTimeScaleLinear();
    const priceRaw = series.coordinateToPrice(y);
    const price =
      priceRaw != null && Number.isFinite(priceRaw) && priceRaw > 0 ? priceRaw : null;
    const time = drawingLayerRef.current.coordinateToTime(x);
    return { x, y, price, time };
  }

  function finishDrawingPlacement(selectId?: string): void {
    trendPlacingRef.current = null;
    drawingLayerRef.current.clearTrendPreview();
    setTrendPendingUi(false);
    if (selectId) drawingLayerRef.current.select(selectId);
    setDrawTool('pointer');
    syncSelectedDrawing();
  }

  function readClickPriceTime(param: MouseEventParams): {
    price: number | null;
    time: UTCTimestamp | null;
  } {
    const series = seriesRef.current;
    const last = displayBarsRef.current[displayBarsRef.current.length - 1];
    let price = lastCrosshairRef.current.price;
    if (param.point && series) {
      const px = series.coordinateToPrice(param.point.y);
      if (px != null && Number.isFinite(px)) price = px;
    }
    let time = lastCrosshairRef.current.time;
    if (param.time != null) time = param.time as UTCTimestamp;
    else if (param.point?.x != null) {
      refreshDrawingTimeScaleLinear();
      const t = drawingLayerRef.current.coordinateToTime(param.point.x);
      if (t != null) time = t;
    } else if (last) time = utcSecondsToEtChartTime(last.time) as UTCTimestamp;
    return {
      price: price != null && price > 0 ? price : null,
      time,
    };
  }

  function handleDrawingChartClick(param: MouseEventParams): boolean {
    const tool = drawToolRef.current;
    const layer = drawingLayerRef.current;
    const { price, time } = readClickPriceTime(param);
    const x = param.point?.x;
    const y = param.point?.y;

    if (tool === 'pointer' && x != null && y != null) {
      const host = hostRef.current;
      const paneW = host?.clientWidth ?? chartRef.current?.timeScale().width() ?? 0;
      const paneH = host?.clientHeight ?? 0;
      const hit = layer.hitTestInteraction(x, y, paneW, paneH);
      layer.select(hit?.id ?? null);
      syncSelectedDrawing();
      return true;
    }

    if (tool === 'hline') {
      if (price == null) return true;
      const rec = layer.addHLine(price, DEFAULT_DRAWING_STYLE);
      finishDrawingPlacement(rec.id);
      return true;
    }

    if (tool === 'vline') {
      if (time == null) return true;
      const rec = layer.addVLine(time, DEFAULT_DRAWING_STYLE);
      finishDrawingPlacement(rec.id);
      return true;
    }

    if (tool === 'trend') {
      return true;
    }

    return false;
  }

  function placeHorizLine(source: string): void {
    const fromCrosshair = lastCrosshairRef.current.price;
    const last = displayBarsRef.current[displayBarsRef.current.length - 1];
    const p =
      fromCrosshair != null && Number.isFinite(fromCrosshair) && fromCrosshair > 0
        ? fromCrosshair
        : last?.close ?? null;
    if (p == null || !(p > 0)) {
      console.log('[tr-chart] H-line skipped — no price', { source, fromCrosshair });
      return;
    }
    const rec = drawingLayerRef.current.addHLine(p, DEFAULT_DRAWING_STYLE);
    finishDrawingPlacement(rec.id);
    console.log('[tr-chart] H-line added', { source, price: p, symbol: symbolRef.current });
  }

  function placeVertLine(source: string): void {
    const last = displayBarsRef.current[displayBarsRef.current.length - 1];
    const time =
      lastCrosshairRef.current.time ??
      (last ? (utcSecondsToEtChartTime(last.time) as UTCTimestamp) : null);
    if (time == null) {
      console.log('[tr-chart] V-line skipped — no time', { source });
      return;
    }
    const rec = drawingLayerRef.current.addVLine(time, DEFAULT_DRAWING_STYLE);
    finishDrawingPlacement(rec.id);
    console.log('[tr-chart] V-line added', { source, time, symbol: symbolRef.current });
  }

  function onDrawStyleChange(id: string, patch: Partial<typeof DEFAULT_DRAWING_STYLE>): void {
    drawingLayerRef.current.updateStyle(id, patch);
    syncSelectedDrawing();
  }

  function onDeleteSelectedDrawing(): void {
    const id = selectedDrawing?.id;
    if (!id) return;
    drawingLayerRef.current.remove(id);
    syncSelectedDrawing();
  }

  function onDismissDrawEdit(): void {
    drawingLayerRef.current.select(null);
    syncSelectedDrawing();
  }

  function paintLiveLane(
    buy: ISeriesApi<'Histogram'> | null,
    sell: ISeriesApi<'Histogram'> | null,
    fp: DualVolBar,
    visKey: 'dualVol' | 'dualVolLeeReady' | 'dualVolAggressor',
  ): void {
    if (!buy || !sell) return;
    if (!visRef.current[visKey]) return;
    const last = displayBarsRef.current[displayBarsRef.current.length - 1];
    if (!last || last.time < fp.time) {
      if (tapeLogRef.current <= 5 || tapeLogRef.current % 25 === 0) {
        console.log('[tr-chart] live dual vol held — forming candle not painted yet', {
          visKey,
          fpTime: fp.time,
          lastBarTime: last?.time ?? null,
          buy: fp.buyVol,
          sell: fp.sellVol,
          trades: fp.tradeCount,
        });
      }
      return;
    }
    if (last.time > fp.time) return;
    const time = utcSecondsToEtChartTime(fp.time) as UTCTimestamp;
    if (fp.buyVol > 0) {
      buy.update({ time, value: fp.buyVol, color: '#26a69a' });
    }
    if (fp.sellVol > 0) {
      sell.update({ time, value: -fp.sellVol, color: '#ef5350' });
    }
  }

  function stampExitAtY(y: number | null, source: string): void {
    const series = seriesRef.current;
    if (series == null || y == null || !Number.isFinite(y)) {
      console.log('[tr-chart] stamp exit skipped — no Y', { source, y });
      return;
    }
    const now = Date.now();
    if (now - lastStampAtRef.current < 250) {
      console.log('[tr-chart] stamp exit ignored — debounce', { source, y });
      return;
    }
    const raw = series.coordinateToPrice(y);
    if (raw == null || !Number.isFinite(raw) || !(raw > 0)) {
      console.log('[tr-chart] stamp exit skipped — no price at click', { source, y, raw });
      return;
    }
    const price = formatExitPrice(raw);
    if (!price) return;
    lastStampAtRef.current = now;
    setExitLineModeRef.current(true);
    exitLineModeRef.current = true;
    console.log('[tr-chart] stamp exit price', {
      source,
      raw,
      price,
      y,
      symbol: symbolRef.current,
      exitLineMode: true,
    });
    console.log('[tr-chart] EXIT line mode on', {
      source,
      price,
      y,
      hint: 'Pick Arm exit (1) or (2) — no field focus needed',
    });
    setChartExitStampRef.current(price);
  }

  function tryStampFromPointer(e: PointerEvent | MouseEvent, source: string): boolean {
    const stamp = isChartStampCapture({
      exitLineMode: exitLineModeRef.current,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      altHeld: altHeldRef.current,
      altArmedUntilMs: altArmedUntilRef.current,
      nowMs: Date.now(),
    });
    const el = hostRef.current;
    const y = el ? pointerYInHost(el.getBoundingClientRect().top, e.clientY) : lastPointerYRef.current;
    if (typeof y === 'number' && Number.isFinite(y)) lastPointerYRef.current = y;
    console.log('[tr-chart] pointer', {
      source,
      type: e.type,
      stamp,
      exitLineMode: exitLineModeRef.current,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      button: 'button' in e ? e.button : null,
      altHeld: altHeldRef.current,
      armedForMs: altArmedUntilRef.current - Date.now(),
      y,
    });
    if (!stamp) return false;
    e.preventDefault();
    e.stopPropagation();
    stampExitAtY(y, source);
    return true;
  }

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const chart = createChart(el, {
      width: Math.max(el.clientWidth, 80),
      height: Math.max(el.clientHeight, 180),
      layout: {
        background: { color: '#171a21' },
        textColor: '#8b95a8',
        panes: {
          enableResize: true,
          separatorColor: '#2a3140',
          separatorHoverColor: 'rgba(148, 163, 184, 0.28)',
        },
      },
      grid: {
        vertLines: { color: '#2a3140' },
        horzLines: { color: '#2a3140' },
      },
      timeScale: {
        borderColor: '#2a3140',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 0,
        barSpacing: DEFAULT_BAR_SPACING,
        minBarSpacing: 2,
        shiftVisibleRangeOnNewBar: false,
      },
      rightPriceScale: { borderColor: '#2a3140', autoScale: true },
      crosshair: {
        mode: CrosshairMode.Normal,
        horzLine: {
          visible: true,
          labelVisible: true,
          color: '#758696',
          labelBackgroundColor: '#2a3140',
        },
      },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
      // TradingView-style last price: dotted line + axis label, color = last bar.
      priceLineVisible: true,
      lastValueVisible: true,
      priceLineSource: PriceLineSource.LastBar,
      priceLineWidth: 1,
      priceLineStyle: LineStyle.Dotted,
      priceLineColor: '',
    });
    chart.panes()[0]?.setStretchFactor(1);
    const lineOpts = {
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    } as const;
    overlayRef.current = {
      ema9: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#ffeb3b',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        title: 'EMA9',
      }),
      ema20: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#87ceeb',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        title: 'EMA20',
      }),
      ema100: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#8b0000',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        title: 'EMA100',
      }),
      vwap: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#2196f3',
        lineWidth: 3,
        lineStyle: LineStyle.Solid,
        title: 'VWAP',
      }),
      bbMid: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#a78bfa',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        title: `BB mid ${SC6_BB.length}`,
      }),
      bbUpper: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#a78bfa',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        lastValueVisible: false,
        title: `BB up ${SC6_BB.length}`,
      }),
      bbLower: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#a78bfa',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        lastValueVisible: false,
        title: `BB lo ${SC6_BB.length}`,
      }),
      hmmUpper: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: HMM_ENVELOPE_UP,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        visible: false,
        title: 'HMM Env Up',
      }),
      hmmLower: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: HMM_ENVELOPE_LO,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        visible: false,
        title: 'HMM Env Lo',
      }),
      hmmFast: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: HMM_RIBBON_FAST,
        lineWidth: 1,
        visible: false,
        title: 'HMM Fast',
      }),
      hmmSlow: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: HMM_RIBBON_SLOW,
        lineWidth: 1,
        visible: false,
        title: 'HMM Slow',
      }),
      hmmBasis: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#00ff00',
        lineWidth: 2,
        visible: false,
        lastValueVisible: false,
        title: 'HMM Basis',
      }),
      hmmTrailBull: chart.addSeries(LineSeries, {
        color: HMM_TRAIL_BULL,
        lineWidth: 1,
        lineVisible: false,
        pointMarkersVisible: true,
        pointMarkersRadius: 4,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        visible: false,
        title: 'HMM Trail Bull',
      }),
      hmmTrailBear: chart.addSeries(LineSeries, {
        color: HMM_TRAIL_BEAR,
        lineWidth: 1,
        lineVisible: false,
        pointMarkersVisible: true,
        pointMarkersRadius: 4,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        visible: false,
        title: 'HMM Trail Bear',
      }),
      fvgTrend: chart.addSeries(LineSeries, {
        ...lineOpts,
        color: '#00ff00',
        lineWidth: 2,
        visible: false,
        lastValueVisible: false,
        title: 'FVG Trend',
      }),
    };
    fvgOverlayRef.current.attach(el, chart, series);
    markersApiRef.current = createSeriesMarkers(series, []);
    chartRef.current = chart;
    seriesRef.current = series;
    seededSymbolRef.current = null;
    applyProtectiveLines(levelsRef.current);
    applyPendingLine(pendingChartStamp, levelsRef.current);
    applyIndicatorVisibility(visRef.current);
    applyIndicatorAxisTags(axisTagsRef.current, visRef.current);
    drawingLayerRef.current.attach(series, chart);
    refreshDrawingTimeScaleLinear();
    const onVisibleRange = () => refreshDrawingTimeScaleLinear();
    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRange);
    syncFillLines(
      series,
      fillLineMapRef.current,
      fillLinesFromLedger(useTraderStore.getState().ledger, symbolRef.current),
    );

    const onCrosshairMove = (param: MouseEventParams) => {
      const y = param.point?.y;
      if (typeof y === 'number' && Number.isFinite(y)) lastPointerYRef.current = y;
      if (param.time != null) {
        lastCrosshairRef.current.time = param.time as UTCTimestamp;
      } else if (param.point?.x != null) {
        refreshDrawingTimeScaleLinear();
        const t = drawingLayerRef.current.coordinateToTime(param.point.x);
        if (t != null) lastCrosshairRef.current.time = t;
      }
      if (param.paneIndex === 0 && param.point && seriesRef.current) {
        const px = seriesRef.current.coordinateToPrice(param.point.y);
        if (px != null && Number.isFinite(px)) lastCrosshairRef.current.price = px;
      }
    };
    const onChartClick = (param: MouseEventParams) => {
      const src = param.sourceEvent;
      const stampArmed = isChartStampCapture({
        exitLineMode: exitLineModeRef.current,
        altKey: Boolean(src?.altKey),
        shiftKey: Boolean(src?.shiftKey),
        altHeld: altHeldRef.current,
        altArmedUntilMs: altArmedUntilRef.current,
        nowMs: Date.now(),
      });
      if (!stampArmed && handleDrawingChartClick(param)) return;

      const y = resolveStampCoordinateY(param) ?? lastPointerYRef.current;
      console.log('[tr-chart] click', {
        stamp: stampArmed,
        exitLineMode: exitLineModeRef.current,
        altKey: src?.altKey ?? null,
        shiftKey: src?.shiftKey ?? null,
        altHeld: altHeldRef.current,
        armedForMs: altArmedUntilRef.current - Date.now(),
        pointY: param.point?.y ?? null,
        y,
      });
      if (!stampArmed) return;
      stampExitAtY(y, 'subscribeClick');
    };
    chart.subscribeCrosshairMove(onCrosshairMove);
    chart.subscribeClick(onChartClick);

    const onDrawPointerDown = (e: PointerEvent) => {
      if (drawToolRef.current !== 'pointer') return;
      if (
        exitLineModeRef.current ||
        altHeldRef.current ||
        altArmedUntilRef.current > Date.now()
      ) {
        return;
      }
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const paneW = rect.width;
      const paneH = rect.height;
      const interaction = drawingLayerRef.current.hitTestInteraction(x, y, paneW, paneH);
      if (!interaction) return;
      const rec = drawingLayerRef.current.list().find((r) => r.id === interaction.id);
      if (!rec) return;
      if (drawingLayerRef.current.getSelected()?.id !== interaction.id) {
        drawingLayerRef.current.select(interaction.id);
        syncSelectedDrawing();
      }
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      drawDragRef.current = {
        id: interaction.id,
        kind: rec.kind,
        mode: interaction.part,
        startX: x,
        startY: y,
        origPrice: rec.price,
        origTime: rec.time,
        origPrice2: rec.price2,
        origTime2: rec.time2,
      };
    };

    const onDrawPointerMove = (e: PointerEvent) => {
      const drag = drawDragRef.current;
      const series = seriesRef.current;
      const chart = chartRef.current;
      if (!drag || !series || !chart) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const layer = drawingLayerRef.current;
      const mode = drag.mode;
      if (drag.kind === 'hline' && drag.origPrice != null) {
        const p = series.coordinateToPrice(y);
        if (p != null && Number.isFinite(p)) layer.setHLinePrice(drag.id, p);
      } else if (drag.kind === 'vline' && drag.origTime != null) {
        refreshDrawingTimeScaleLinear();
        const t = layer.coordinateToTime(x);
        if (t != null) layer.setVLineTime(drag.id, t);
      } else if (
        drag.kind === 'trend' &&
        drag.origTime != null &&
        drag.origPrice != null &&
        drag.origTime2 != null &&
        drag.origPrice2 != null
      ) {
        refreshDrawingTimeScaleLinear();
        const tAt = layer.coordinateToTime(x);
        const pAt = series.coordinateToPrice(y);
        if (tAt == null || pAt == null) return;
        const ot1 = drag.origTime as UTCTimestamp;
        const ot2 = drag.origTime2 as UTCTimestamp;
        if (mode === 'ep1') {
          layer.setTrendEndpoints(drag.id, tAt, pAt, ot2, drag.origPrice2);
        } else if (mode === 'ep2') {
          layer.setTrendEndpoints(drag.id, ot1, drag.origPrice, tAt, pAt);
        } else {
          const dx = x - drag.startX;
          const dy = y - drag.startY;
          const t1 = layer.coordinateToTime(drag.startX);
          const t2 = layer.coordinateToTime(drag.startX + dx);
          const p1 = series.coordinateToPrice(drag.startY);
          const p2 = series.coordinateToPrice(drag.startY + dy);
          if (t1 == null || t2 == null || p1 == null || p2 == null) return;
          const dt =
            typeof t1 === 'number' && typeof t2 === 'number' ? t2 - t1 : 0;
          const dp = p2 - p1;
          layer.setTrendEndpoints(
            drag.id,
            (typeof ot1 === 'number' ? ot1 + dt : ot1) as UTCTimestamp,
            drag.origPrice + dp,
            (typeof ot2 === 'number' ? ot2 + dt : ot2) as UTCTimestamp,
            drag.origPrice2 + dp,
          );
        }
      }
    };

    const onDrawPointerUp = (e: PointerEvent) => {
      if (!drawDragRef.current) return;
      drawDragRef.current = null;
      syncSelectedDrawing();
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
    };

    const stampArmedForDraw = (): boolean =>
      exitLineModeRef.current ||
      altHeldRef.current ||
      altArmedUntilRef.current > Date.now();

    const onTrendPlacePointerDown = (e: PointerEvent) => {
      if (drawToolRef.current !== 'trend') return;
      if (stampArmedForDraw()) return;
      const pt = readChartPointer(e);
      if (!pt || pt.time == null || pt.price == null) return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      trendPlacingRef.current = {
        t1: pt.time,
        p1: pt.price,
        startX: pt.x,
        startY: pt.y,
      };
      setTrendPendingUi(true);
      drawingLayerRef.current.setTrendPreview(pt.time, pt.price, pt.time, pt.price);
    };

    const onTrendPlacePointerMove = (e: PointerEvent) => {
      if (!trendPlacingRef.current) return;
      const pt = readChartPointer(e);
      if (!pt || pt.time == null || pt.price == null) return;
      const a = trendPlacingRef.current;
      drawingLayerRef.current.setTrendPreview(a.t1, a.p1, pt.time, pt.price);
    };

    const onTrendPlacePointerUp = (e: PointerEvent) => {
      if (!trendPlacingRef.current) return;
      const a = trendPlacingRef.current;
      const pt = readChartPointer(e);
      trendPlacingRef.current = null;
      drawingLayerRef.current.clearTrendPreview();
      setTrendPendingUi(false);
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      if (!pt || pt.time == null || pt.price == null) return;
      if (Math.hypot(pt.x - a.startX, pt.y - a.startY) < 6) return;
      const rec = drawingLayerRef.current.addTrend(
        a.t1,
        a.p1,
        pt.time,
        pt.price,
        DEFAULT_DRAWING_STYLE,
      );
      finishDrawingPlacement(rec.id);
    };

    const onPointerDown = (e: PointerEvent) => {
      tryStampFromPointer(e, 'pointerdown');
    };
    const onContextMenu = (e: MouseEvent) => {
      if (tryStampFromPointer(e, 'contextmenu')) return;
    };
    el.addEventListener('pointerdown', onPointerDown, true);
    el.addEventListener('pointerdown', onDrawPointerDown);
    el.addEventListener('pointerdown', onTrendPlacePointerDown);
    el.addEventListener('pointermove', onDrawPointerMove);
    el.addEventListener('pointermove', onTrendPlacePointerMove);
    el.addEventListener('pointerup', onDrawPointerUp);
    el.addEventListener('pointerup', onTrendPlacePointerUp);
    el.addEventListener('pointercancel', onDrawPointerUp);
    el.addEventListener('pointercancel', onTrendPlacePointerUp);
    el.addEventListener('contextmenu', onContextMenu, true);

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
      el.removeEventListener('pointerdown', onPointerDown, true);
      el.removeEventListener('pointerdown', onDrawPointerDown);
      el.removeEventListener('pointerdown', onTrendPlacePointerDown);
      el.removeEventListener('pointermove', onDrawPointerMove);
      el.removeEventListener('pointermove', onTrendPlacePointerMove);
      el.removeEventListener('pointerup', onDrawPointerUp);
      el.removeEventListener('pointerup', onTrendPlacePointerUp);
      el.removeEventListener('pointercancel', onDrawPointerUp);
      el.removeEventListener('pointercancel', onTrendPlacePointerUp);
      el.removeEventListener('contextmenu', onContextMenu, true);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRange);
      drawingLayerRef.current.dispose();
      chart.unsubscribeClick(onChartClick);
      chart.unsubscribeCrosshairMove(onCrosshairMove);
      slLineRef.current = null;
      tpLineRef.current = null;
      pendingLineRef.current = null;
      clearFillLines(seriesRef.current, fillLineMapRef.current);
      clearAssistLines(seriesRef.current, assistLineMapRef.current);
      fvgOverlayRef.current.dispose();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markersApiRef.current = null;
      buyVolRef.current = null;
      sellVolRef.current = null;
      lrBuyVolRef.current = null;
      lrSellVolRef.current = null;
      aggBuyVolRef.current = null;
      aggSellVolRef.current = null;
      macdHistRef.current = null;
      macdLineRef.current = null;
      macdSignalRef.current = null;
      hmmRegimeUpRef.current = null;
      hmmRegimeRangeRef.current = null;
      seededSymbolRef.current = null;
      overlayRef.current = {
        ema9: null,
        ema20: null,
        ema100: null,
        vwap: null,
        bbMid: null,
        bbUpper: null,
        bbLower: null,
        hmmUpper: null,
        hmmLower: null,
        hmmFast: null,
        hmmSlow: null,
        hmmBasis: null,
        hmmTrailBull: null,
        hmmTrailBear: null,
        fvgTrend: null,
      };
    };
    // pendingExitPrice is applied in the bars effect; create chart once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;
    if (barsSymbolRef.current !== symbol) {
      series.setData([]);
      paintOverlays([], 'setData');
      paintDualVol([]);
      clearAssistLines(series, assistLineMapRef.current);
      displayBarsRef.current = [];
      seededSymbolRef.current = null;
      console.log('[tr-chart] holding paint — bars not for active symbol', {
        active: symbol,
        barsFor: barsSymbolRef.current,
      });
      return;
    }
    const polled = dedupeSortBars(bars);
    const prev = displayBarsRef.current;
    const painted = mergePolledBars(prev, polled);
    const sameSymbol = seededSymbolRef.current === symbol;
    const liveLast = prev[prev.length - 1] ?? null;
    const pollLast = polled[polled.length - 1] ?? null;
    const mergedLast = painted[painted.length - 1] ?? null;
    if (
      sameSymbol &&
      prev.length === painted.length &&
      prev.every((b, i) => {
        const n = painted[i];
        return n != null && barOhlcEqual(b, n);
      })
    ) {
      console.log('[tr-chart] poll merge noop — live envelope already painted', {
        symbol,
        count: painted.length,
        lastTime: mergedLast?.time ?? null,
        lastHigh: mergedLast?.high ?? null,
        lastLow: mergedLast?.low ?? null,
        lastClose: mergedLast?.close ?? null,
      });
      return;
    }
    const tail =
      sameSymbol && prev.length > 0
        ? tailBarsToUpdate(prev, painted)
        : 'reseed';
    displayBarsRef.current = painted;
    if (mergedLast) {
      // Keep the gate ref in step with the authoritative bar load, or the next
      // quote would be judged against a value this path already superseded.
      lastShownCloseRef.current = mergedLast.close.toFixed(2);
      setLastPaintedClose(mergedLast.close);
    }

    try {
      if (tail === 'reseed') {
        series.setData(painted.map(toCandle));
        paintOverlays(painted, 'setData');
        paintDualVol(painted);
        if (painted.length && !sameSymbol) {
          applySymbolSwitchTimeView(chart, painted.length, symbol);
          applyEma9CenteredPriceScale(series, painted, symbol);
        }
        seededSymbolRef.current = painted.length ? symbol : null;
        console.log('[tr-chart] reseed time view', {
          symbol,
          count: painted.length,
          reason: sameSymbol ? 'no-overlap-or-empty' : 'symbol-or-first',
          prevFirst: prev[0]?.time ?? null,
          nextFirst: painted[0]?.time ?? null,
          appliedSymbolSwitchView: !sameSymbol,
        });
      } else {
        for (const bar of tail) {
          series.update(toCandle(bar));
        }
        // The 15s poll can carry new minutes, so indicators reseed here rather
        // than guessing which points moved. Cadence is low enough to afford it.
        paintOverlays(painted, 'setData');
        paintDualVol(painted);
        console.log('[tr-chart] incremental bars (view preserved)', {
          symbol,
          updated: tail.length,
          lastTime: tail[tail.length - 1]?.time ?? null,
          liveLast,
          pollLast,
          mergedLast,
          wick: {
            pollWouldShrinkHigh:
              liveLast != null &&
              pollLast != null &&
              liveLast.time === pollLast.time &&
              pollLast.high < liveLast.high,
            pollWouldShrinkLow:
              liveLast != null &&
              pollLast != null &&
              liveLast.time === pollLast.time &&
              pollLast.low > liveLast.low,
            mergedHigh: mergedLast?.high ?? null,
            mergedLow: mergedLast?.low ?? null,
          },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[tr-chart] setData/update failed', {
        symbol,
        count: painted.length,
        message,
      });
      setError(`Chart setData failed: ${message}`);
      return;
    }
  }, [bars, symbol]);

  useLayoutEffect(() => {
    paintDualVol(displayBarsRef.current);
  }, [dualVol, lrVol, aggVol]);

  useLayoutEffect(() => {
    syncFillLines(seriesRef.current, fillLineMapRef.current, fillSpecs);
    console.log('[tr-chart] fill lines for chart', {
      symbol: symbol.trim().toUpperCase(),
      count: fillSpecs.length,
      sig: fillSig,
      legs: fillSpecs.map((l) => ({
        rowId: l.id,
        side: l.side,
        price: l.price,
        qty: l.qty,
      })),
    });
  }, [fillSig, fillSpecs, symbol]);

  useLayoutEffect(() => {
    applyIndicatorVisibility(vis);
  }, [vis]);

  useLayoutEffect(() => {
    applyIndicatorAxisTags(axisTags, vis);
  }, [axisTags, vis]);

  useEffect(() => {
    const loaded = loadIndicatorVisibility(accountProfile);
    setVis(loaded);
    visRef.current = loaded;
    const loadedTags = loadIndicatorAxisTags(accountProfile);
    setAxisTags(loadedTags);
    axisTagsRef.current = loadedTags;
    console.log('[tr-chart] indicator visibility loaded for profile', {
      accountProfile,
      key: indicatorStorageKey(accountProfile),
      axisTagsKey: indicatorAxisTagsKey(accountProfile),
    });
  }, [accountProfile]);

  useLayoutEffect(() => {
    applyProtectiveLines(levels);
    applyPendingLine(pendingChartStamp, levels);
  }, [levels, pendingChartStamp, symbol]);

  useEffect(() => {
    return () => {
      if (overlayFrameRef.current != null) {
        cancelAnimationFrame(overlayFrameRef.current);
        overlayFrameRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!quote || quote.symbol !== symbol) return;
    if (displayBarsRef.current.length === 0) return;
    pushLiveCandleFromQuote(quote);
  }, [quote, symbol]);

  const visible =
    levels && levels.symbol === symbol
      ? levels
      : null;
  return (
    <section className="panel panel--chart">
      <div className="chart-head">
        <div className="chart-head__hudRow">
          {props.barClock}
          <button
            type="button"
            className={`indicatorDrawer__toggle${drawerOpen ? ' indicatorDrawer__toggle--open' : ''}`}
            aria-pressed={drawerOpen}
            title="Show or hide chart indicators"
            onClick={() => setDrawerOpen((open) => !open)}
          >
            Indicators
          </button>
        </div>
      </div>
      <div className="chart-body">
        <div className="chart-body__canvas">
          <div
            ref={hostRef}
            className={`trader-candle-chart${
              exitLineMode ? ' trader-candle-chart--stampExit' : ''
            }`}
            data-testid="trader-candle-chart"
            data-symbol={symbol}
            data-sl={visible?.stopPrice ?? ''}
            data-tp={visible?.takeProfitLimit ?? ''}
            data-fill-lines={fillSig}
            data-exit-line-mode={exitLineMode ? '1' : '0'}
            title="⌥⇧H horizontal line, ⌥⇧V vertical line. Drawing tools on the right rail."
          />
          <IndicatorDrawer
            open={drawerOpen}
            vis={vis}
            axisTags={axisTags}
            profileId={accountProfile}
            onToggle={onToggleIndicator}
            onToggleAxisTag={onToggleIndicatorAxisTag}
            onApplyVis={onApplyIndicatorVis}
            onClose={() => setDrawerOpen(false)}
          />
          <SessionAssistHud assist={sessionAssist} visible={vis.sessionAssist} />
          <ChartDrawEditModal
            selected={selectedDrawing}
            onStyleChange={onDrawStyleChange}
            onDelete={onDeleteSelectedDrawing}
            onDismiss={onDismissDrawEdit}
          />
        </div>
        <ChartDrawToolbar
          tool={drawTool}
          onToolChange={(t) => {
            trendPlacingRef.current = null;
            drawingLayerRef.current.clearTrendPreview();
            setTrendPendingUi(false);
            setDrawTool(t);
          }}
          trendPending={trendPendingUi}
        />
      </div>
    </section>
  );
}

/**
 * Chart state comes from the store and refs, never from App. Memoizing keeps a
 * parent re-render (bar-clock alert color, ledger resize) from reconciling this
 * tree, which is large enough to cost frames during live updates.
 */
export const CandleChart = memo(CandleChartImpl);
