/**
 * One day's candles with what tradeStat lays over them (0.17.0): fills as markers, indicator lines, and
 * shaded spans (a trade's hold, trendstat's walks and bounces). Times are New York time.
 */
import { useEffect, useRef } from 'react';
import { CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, LineSeries, LineStyle, type IChartApi, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';
import { chartTime, type Bar } from './api';

export interface Marker {
  at: string;
  position: 'aboveBar' | 'belowBar' | 'inBar';
  color: string;
  shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
  text?: string;
}
export interface Line {
  name: string;
  color: string;
  dashed?: boolean;
  points: { t: string; v: number | null | undefined }[];
}
export interface Span {
  from: string;
  to: string;
  color: string;
}

export function Chart(props: { bars: Bar[]; markers?: Marker[]; lines?: Line[]; spans?: Span[]; focus?: { from: string; to: string }; height?: number; volume?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const chart = createChart(el, {
      width: Math.max(el.clientWidth, 200),
      height: props.height ?? 380,
      layout: { background: { color: '#0f1419' }, textColor: '#c5d0dc', fontSize: 11 },
      grid: { vertLines: { color: '#1c2530' }, horzLines: { color: '#1c2530' } },
      timeScale: { borderColor: '#2a3542', timeVisible: true, secondsVisible: false },
      rightPriceScale: { borderColor: '#2a3542', autoScale: true },
      crosshair: { mode: 0 },
    });
    chartRef.current = chart;
    const bars = [...new Map(props.bars.map((b) => [chartTime(b.t), b])).entries()].sort((a, b) => a[0] - b[0]);

    // Spans first, on their own hidden scale, so they sit behind the candles.
    if (props.spans?.length) {
      const band = chart.addSeries(HistogramSeries, { priceScaleId: 'spans', priceLineVisible: false, lastValueVisible: false, base: 0 });
      chart.priceScale('spans').applyOptions({ visible: false, scaleMargins: { top: 0, bottom: 0 } });
      const data = bars.map(([t]) => {
        const s = props.spans!.find((x) => t >= chartTime(x.from) && t <= chartTime(x.to));
        return s ? { time: t as UTCTimestamp, value: 1, color: s.color } : { time: t as UTCTimestamp, value: 0, color: 'rgba(0,0,0,0)' };
      });
      band.setData(data);
    }
    if (props.volume !== false) {
      const vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'volume' } });
      chart.priceScale('vol').applyOptions({ visible: false, scaleMargins: { top: 0.82, bottom: 0 } });
      vol.setData(bars.map(([t, b]) => ({ time: t as UTCTimestamp, value: b.v, color: b.c >= b.o ? 'rgba(61,214,140,0.35)' : 'rgba(240,113,120,0.35)' })));
    }
    const candles = chart.addSeries(CandlestickSeries, { upColor: '#3dd68c', downColor: '#f07178', borderVisible: false, wickUpColor: '#3dd68c', wickDownColor: '#f07178', priceLineVisible: false });
    candles.setData(bars.map(([t, b]) => ({ time: t as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c })));
    for (const l of props.lines ?? []) {
      const s = chart.addSeries(LineSeries, { color: l.color, lineWidth: 1, lineStyle: l.dashed ? LineStyle.Dashed : LineStyle.Solid, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: '' });
      s.setData(
        [...new Map(l.points.filter((p) => p.v != null && Number.isFinite(p.v)).map((p) => [chartTime(p.t), p.v as number])).entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([t, v]) => ({ time: t as UTCTimestamp, value: v })),
      );
    }
    if (props.markers?.length) {
      const minute = (iso: string) => (Math.floor(chartTime(iso) / 60) * 60) as UTCTimestamp;
      const ms: SeriesMarker<Time>[] = props.markers.map((m) => ({ time: minute(m.at), position: m.position, color: m.color, shape: m.shape, ...(m.text ? { text: m.text } : {}) })).sort((a, b) => Number(a.time) - Number(b.time));
      createSeriesMarkers(candles, ms);
    }
    if (props.focus) {
      const from = chartTime(props.focus.from) - 30 * 60;
      const to = chartTime(props.focus.to) + 30 * 60;
      chart.timeScale().setVisibleRange({ from: from as UTCTimestamp, to: to as UTCTimestamp });
    } else chart.timeScale().fitContent();
    const ro = new ResizeObserver(() => chart.applyOptions({ width: Math.max(el.clientWidth, 200) }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [props.bars, props.markers, props.lines, props.spans, props.focus, props.height, props.volume]);

  return <div ref={host} className="chart" />;
}
