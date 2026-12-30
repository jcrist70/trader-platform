/**
 * One day's candles in the same TradingView chart the other pages use (0.34.0): drag to scroll, wheel or pinch to zoom,
 * drag an axis to stretch it, double-click an axis to reset it. What is drawn on it is a layer over it, placed again
 * every time the chart paints itself.
 */
import { CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries, type IChartApi, type ISeriesApi, LineSeries, LineStyle, type Logical, type UTCTimestamp } from "lightweight-charts";
import type { ChartBar } from "@ta/shared";
import { formatChartCrosshairEt, formatChartTickMarkEt } from "../../renderer/src/chartTimeEt";

export interface PlotLine {
  name: string;
  color: string;
  dash: boolean;
  v: number[];
}
export interface Plot {
  /** Where a candle and a price are, in pixels of the plot. */
  x(i: number): number;
  y(p: number): number;
  /** The candle and the price at a place; the candle is kept to the day's own. */
  i(px: number): number;
  p(py: number): number;
  size(): { w: number; h: number };
  /** The candles on show, first and one past the last. */
  range(): [number, number];
  show(a: number, b: number): void;
  data(bars: ChartBar[], lines: PlotLine[]): void;
  /** While something is being drawn, a drag draws; the wheel and the axes go on scrolling and zooming. */
  drawing(on: boolean): void;
  wheel(e: WheelEvent): void;
  remove(): void;
}
const UP = "#3dd68c";
const DOWN = "#f07178";

export function makePlot(el: HTMLElement, o: { onPaint: () => void; onHover: (i: number | null) => void }): Plot {
  const chart: IChartApi = createChart(el, {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: "#0f1419" }, textColor: "#c5d0dc" },
    grid: { vertLines: { color: "#1c2530" }, horzLines: { color: "#1c2530" } },
    crosshair: { mode: CrosshairMode.Normal },
    localization: { locale: "en-US", timeFormatter: formatChartCrosshairEt },
    timeScale: { borderColor: "#2a3542", timeVisible: true, secondsVisible: false, minBarSpacing: 0.5, lockVisibleTimeRangeOnResize: true, tickMarkFormatter: formatChartTickMarkEt },
    rightPriceScale: { borderColor: "#2a3542", autoScale: true, scaleMargins: { top: 0.12, bottom: 0.2 } },
  });
  const ts = chart.timeScale();
  const candles = chart.addSeries(CandlestickSeries, { upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN, priceLineVisible: false, lastValueVisible: false });
  const volume = chart.addSeries(HistogramSeries, { priceScaleId: "", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
  volume.priceScale().applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });
  let drawn: ISeriesApi<"Line">[] = [];
  let bars: ChartBar[] = [];
  // The chart calls this whenever it paints, for whatever reason: scrolled, zoomed, an axis stretched, resized.
  candles.attachPrimitive({ updateAllViews: o.onPaint });
  chart.subscribeCrosshairMove((m) => o.onHover(m.logical === undefined || m.logical < 0 || m.logical >= bars.length ? null : Math.round(m.logical)));
  const keep = (i: number) => Math.max(0, Math.min(bars.length - 1, i));
  return {
    x: (i) => ts.logicalToCoordinate(i as Logical) ?? -1e4,
    y: (p) => candles.priceToCoordinate(p) ?? -1e4,
    i: (px) => keep(Math.round(ts.coordinateToLogical(px) ?? 0)),
    p: (py) => candles.coordinateToPrice(py) ?? 0,
    size: () => ({ w: ts.width(), h: Math.max(0, el.clientHeight - ts.height()) }),
    range() {
      const r = ts.getVisibleLogicalRange();
      return r ? [keep(Math.round(r.from)), keep(Math.round(r.to)) + 1] : [0, bars.length];
    },
    show: (a, b) => ts.setVisibleLogicalRange({ from: a, to: b - 1 }),
    data(next, lines) {
      bars = next;
      const t = (b: ChartBar) => b.time as UTCTimestamp;
      candles.setData(bars.map((b) => ({ time: t(b), open: b.open, high: b.high, low: b.low, close: b.close })));
      volume.setData(bars.map((b) => ({ time: t(b), value: b.volume, color: b.close >= b.open ? `${UP}40` : `${DOWN}40` })));
      for (const s of drawn) chart.removeSeries(s);
      drawn = lines.map((l) => {
        const s = chart.addSeries(LineSeries, {
          color: l.color,
          lineWidth: 1,
          lineStyle: l.dash ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          // The day's average can be far away; it does not flatten the candles.
          ...(l.name === "vwap" ? { autoscaleInfoProvider: () => null } : {}),
        });
        s.setData(bars.map((b, i) => (Number.isFinite(l.v[i]) ? { time: t(b), value: l.v[i]! } : { time: t(b) })));
        return s;
      });
    },
    drawing: (on) => chart.applyOptions({ handleScroll: { pressedMouseMove: !on, horzTouchDrag: !on, vertTouchDrag: !on } }),
    wheel: (e) => void el.querySelector(".tv-lightweight-charts")?.dispatchEvent(new WheelEvent("wheel", e)),
    remove: () => chart.remove(),
  };
}
