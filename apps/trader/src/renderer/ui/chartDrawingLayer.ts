import {
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type SeriesAttachedParameter,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import {
  cloneStyle,
  DEFAULT_DRAWING_STYLE,
  newDrawingId,
  type DrawingHit,
  type DrawingHitPart,
  type DrawingKind,
  type DrawingLineWidth,
  type DrawingRecord,
  type DrawingStyle,
} from './chartDrawings';
import {
  buildTimeScaleLinear,
  drawingCoordinateToTime,
  drawingTimeToCoordinate,
  type ChartTimeScaleLinear,
} from './chartDrawTimeScale';

type TimeToX = (time: UTCTimestamp) => number | null;

function extendTrendThroughPaneWidth(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  paneW: number,
): { x1: number; y1: number; x2: number; y2: number } {
  const dx = x2 - x1;
  if (Math.abs(dx) < 1e-6 || paneW <= 0) return { x1, y1, x2, y2 };
  const slope = (y2 - y1) / dx;
  return {
    x1: 0,
    y1: y1 + slope * (0 - x1),
    x2: paneW,
    y2: y1 + slope * (paneW - x1),
  };
}

const HIT_PX = 10;
const HANDLE_HIT_PX = 12;
const HANDLE_EDGE_PAD = 8;

type LogicalPoint = { x: number; y: number };

function distPoint(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** Dash patterns scaled for device pixel ratio so dashed/dotted read clearly on retina. */
function applyLineStrokeStyle(
  ctx: CanvasRenderingContext2D,
  lineStyle: LineStyle,
  lineWidthPx: number,
  hr: number,
): void {
  if (lineStyle === LineStyle.Dotted) {
    const gap = Math.max(Math.round((lineWidthPx + 10) * hr), Math.round(12 * hr));
    ctx.lineCap = 'round';
    ctx.setLineDash([0, gap]);
    return;
  }
  ctx.lineCap = 'butt';
  if (lineStyle === LineStyle.Dashed) {
    const dash = Math.max(Math.round(14 * hr), 8);
    const gap = Math.max(Math.round(8 * hr), 5);
    ctx.setLineDash([dash, gap]);
    return;
  }
  ctx.setLineDash([]);
}

function resetLineStrokeStyle(ctx: CanvasRenderingContext2D): void {
  ctx.lineCap = 'butt';
  ctx.setLineDash([]);
}

type EndpointPx = { px1: number; py1: number; px2: number; py2: number };

function strokeDrawingLine(
  ctx: CanvasRenderingContext2D,
  hr: number,
  lineWidth: DrawingLineWidth,
  lineStyle: LineStyle,
  color: string,
  selected: boolean,
  tracePath: () => void,
  endpoints?: EndpointPx,
): void {
  const w = Math.max(1, Math.round(lineWidth * hr));
  if (selected) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = w + Math.max(2, Math.round(4 * hr));
    applyLineStrokeStyle(ctx, lineStyle, w, hr);
    tracePath();
    ctx.stroke();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  applyLineStrokeStyle(ctx, lineStyle, w, hr);
  tracePath();
  ctx.stroke();
  resetLineStrokeStyle(ctx);

  if (selected && endpoints) {
    const handleR = Math.max(5, Math.round(6 * hr));
    const ringW = Math.max(1, Math.round(2 * hr));
    for (const [px, py] of [
      [endpoints.px1, endpoints.py1],
      [endpoints.px2, endpoints.py2],
    ] as const) {
      ctx.beginPath();
      ctx.arc(px, py, handleR, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = ringW;
      ctx.stroke();
    }
  }
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

type VLineData = {
  x: number | null;
  color: string;
  lineWidth: DrawingLineWidth;
  lineStyle: LineStyle;
  selected: boolean;
};

class VLineRenderer implements IPrimitivePaneRenderer {
  constructor(private data: VLineData) {}

  draw(target: CanvasRenderingTarget2D): void {
    const x = this.data.x;
    if (x == null || !Number.isFinite(x)) return;
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hr = scope.horizontalPixelRatio;
      const xPx = Math.round(x * hr);
      const h = scope.bitmapSize.height;
      strokeDrawingLine(
        ctx,
        hr,
        this.data.lineWidth,
        this.data.lineStyle,
        this.data.color,
        this.data.selected,
        () => {
          ctx.beginPath();
          ctx.moveTo(xPx + 0.5, 0);
          ctx.lineTo(xPx + 0.5, h);
        },
        this.data.selected ? { px1: xPx, py1: Math.round(8 * scope.verticalPixelRatio), px2: xPx, py2: h - Math.round(8 * scope.verticalPixelRatio) } : undefined,
      );
    });
  }
}

class TrendLineData {
  x1: number | null = null;
  y1: number | null = null;
  x2: number | null = null;
  y2: number | null = null;
  color = '#2962FF';
  lineWidth: DrawingLineWidth = 2;
  lineStyle: LineStyle = LineStyle.Solid;
  selected = false;
}

class TrendLineRenderer implements IPrimitivePaneRenderer {
  constructor(private data: TrendLineData) {}

  draw(target: CanvasRenderingTarget2D): void {
    const { x1, y1, x2, y2 } = this.data;
    if (
      x1 == null ||
      y1 == null ||
      x2 == null ||
      y2 == null ||
      !Number.isFinite(x1 + y1 + x2 + y2)
    ) {
      return;
    }
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hr = scope.horizontalPixelRatio;
      const vr = scope.verticalPixelRatio;
      const paneW = scope.bitmapSize.width / hr;
      const stroke = extendTrendThroughPaneWidth(x1, y1, x2, y2, paneW);
      const px1 = Math.round(stroke.x1 * hr);
      const py1 = Math.round(stroke.y1 * vr);
      const px2 = Math.round(stroke.x2 * hr);
      const py2 = Math.round(stroke.y2 * vr);
      const hx1 = Math.round(x1 * hr);
      const hy1 = Math.round(y1 * vr);
      const hx2 = Math.round(x2 * hr);
      const hy2 = Math.round(y2 * vr);
      strokeDrawingLine(
        ctx,
        hr,
        this.data.lineWidth,
        this.data.lineStyle,
        this.data.color,
        this.data.selected,
        () => {
          ctx.beginPath();
          ctx.moveTo(px1 + 0.5, py1 + 0.5);
          ctx.lineTo(px2 + 0.5, py2 + 0.5);
        },
        this.data.selected ? { px1: hx1, py1: hy1, px2: hx2, py2: hy2 } : undefined,
      );
    });
  }
}

abstract class BaseDrawPrimitive implements ISeriesPrimitive<Time> {
  chart: IChartApi | null = null;
  series: ISeriesApi<'Candlestick'> | null = null;
  protected requestUpdate: (() => void) | null = null;
  selected = false;

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series as ISeriesApi<'Candlestick'>;
    this.requestUpdate = param.requestUpdate;
    this.syncGeometry();
    this.requestUpdate?.();
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  updateAllViews(): void {
    this.syncGeometry();
  }

  protected bump(): void {
    this.requestUpdate?.();
  }

  /** Sync view data and request a pane repaint (e.g. selection or style change). */
  repaint(): void {
    this.syncGeometry();
    this.bump();
  }

  abstract syncGeometry(): void;
  abstract paneViews(): readonly IPrimitivePaneView[];
  abstract hitTestPoint(x: number, y: number): boolean;
}

class VLineDrawPrimitive extends BaseDrawPrimitive {
  time: UTCTimestamp;
  style: DrawingStyle;
  private timeToX: TimeToX = () => null;
  private readonly view: { renderer: () => VLineRenderer; update: () => void };
  private readonly data: VLineData;

  constructor(time: UTCTimestamp, style: DrawingStyle) {
    super();
    this.time = time;
    this.style = cloneStyle(style);
    this.data = {
      x: null,
      color: style.color,
      lineWidth: style.lineWidth,
      lineStyle: style.lineStyle,
      selected: false,
    };
    this.view = {
      update: () => {
        this.data.color = this.style.color;
        this.data.lineWidth = this.style.lineWidth;
        this.data.lineStyle = this.style.lineStyle;
        this.data.selected = this.selected;
        this.data.x = this.timeToX(this.time);
      },
      renderer: () => new VLineRenderer(this.data),
    };
  }

  bindTimeResolver(fn: TimeToX): void {
    this.timeToX = fn;
  }

  setTime(time: UTCTimestamp): void {
    this.time = time;
    this.syncGeometry();
    this.bump();
  }

  applyStyle(style: DrawingStyle): void {
    this.style = cloneStyle(style);
    this.syncGeometry();
    this.bump();
  }

  syncGeometry(): void {
    this.view.update();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  hitTestPoint(x: number, _y: number): boolean {
    const lx = this.data.x;
    if (lx == null) return false;
    return Math.abs(x - lx) <= HIT_PX;
  }

  endpointLogical(paneH: number): { ep1: LogicalPoint; ep2: LogicalPoint } | null {
    const x = this.data.x;
    if (x == null || !Number.isFinite(x) || paneH <= HANDLE_EDGE_PAD * 2) return null;
    return {
      ep1: { x, y: HANDLE_EDGE_PAD },
      ep2: { x, y: paneH - HANDLE_EDGE_PAD },
    };
  }
}

type HLineData = {
  y: number | null;
  color: string;
  lineWidth: DrawingLineWidth;
  lineStyle: LineStyle;
  selected: boolean;
};

class HLineRenderer implements IPrimitivePaneRenderer {
  constructor(private data: HLineData) {}

  draw(target: CanvasRenderingTarget2D): void {
    const y = this.data.y;
    if (y == null || !Number.isFinite(y)) return;
    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const hr = scope.horizontalPixelRatio;
      const vr = scope.verticalPixelRatio;
      const yPx = Math.round(y * vr);
      const w = scope.bitmapSize.width;
      const pad = Math.round(8 * hr);
      strokeDrawingLine(
        ctx,
        hr,
        this.data.lineWidth,
        this.data.lineStyle,
        this.data.color,
        this.data.selected,
        () => {
          ctx.beginPath();
          ctx.moveTo(0, yPx + 0.5);
          ctx.lineTo(w, yPx + 0.5);
        },
        this.data.selected ? { px1: pad, py1: yPx, px2: w - pad, py2: yPx } : undefined,
      );
    });
  }
}

class HLineDrawPrimitive extends BaseDrawPrimitive {
  price: number;
  style: DrawingStyle;
  private readonly data: HLineData;
  private readonly view: { renderer: () => HLineRenderer; update: () => void };

  constructor(price: number, style: DrawingStyle) {
    super();
    this.price = price;
    this.style = cloneStyle(style);
    this.data = {
      y: null,
      color: style.color,
      lineWidth: style.lineWidth,
      lineStyle: style.lineStyle,
      selected: false,
    };
    this.view = {
      update: () => {
        this.data.color = this.style.color;
        this.data.lineWidth = this.style.lineWidth;
        this.data.lineStyle = this.style.lineStyle;
        this.data.selected = this.selected;
        this.data.y = this.series?.priceToCoordinate(this.price) ?? null;
      },
      renderer: () => new HLineRenderer(this.data),
    };
  }

  setPrice(price: number): void {
    this.price = price;
    this.syncGeometry();
    this.bump();
  }

  applyStyle(style: DrawingStyle): void {
    this.style = cloneStyle(style);
    this.syncGeometry();
    this.bump();
  }

  syncGeometry(): void {
    this.view.update();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  hitTestPoint(_x: number, y: number): boolean {
    const ly = this.data.y;
    if (ly == null) return false;
    return Math.abs(y - ly) <= HIT_PX;
  }

  endpointLogical(paneW: number): { ep1: LogicalPoint; ep2: LogicalPoint } | null {
    const y = this.data.y;
    if (y == null || !Number.isFinite(y) || paneW <= HANDLE_EDGE_PAD * 2) return null;
    return {
      ep1: { x: HANDLE_EDGE_PAD, y },
      ep2: { x: paneW - HANDLE_EDGE_PAD, y },
    };
  }
}

class TrendDrawPrimitive extends BaseDrawPrimitive {
  t1: UTCTimestamp;
  p1: number;
  t2: UTCTimestamp;
  p2: number;
  style: DrawingStyle;
  private timeToX: TimeToX = () => null;
  private readonly data = new TrendLineData();
  private readonly view: { renderer: () => TrendLineRenderer; update: () => void };

  constructor(
    t1: UTCTimestamp,
    p1: number,
    t2: UTCTimestamp,
    p2: number,
    style: DrawingStyle,
  ) {
    super();
    this.t1 = t1;
    this.p1 = p1;
    this.t2 = t2;
    this.p2 = p2;
    this.style = cloneStyle(style);
    this.view = {
      update: () => {
        const chart = this.chart;
        const series = this.series;
        if (!chart || !series) {
          this.data.x1 = this.data.y1 = this.data.x2 = this.data.y2 = null;
          return;
        }
        this.data.x1 = this.timeToX(this.t1);
        this.data.y1 = series.priceToCoordinate(this.p1);
        this.data.x2 = this.timeToX(this.t2);
        this.data.y2 = series.priceToCoordinate(this.p2);
        this.data.color = this.style.color;
        this.data.lineWidth = this.style.lineWidth;
        this.data.lineStyle = this.style.lineStyle;
        this.data.selected = this.selected;
      },
      renderer: () => new TrendLineRenderer(this.data),
    };
  }

  bindTimeResolver(fn: TimeToX): void {
    this.timeToX = fn;
  }

  setEndpoints(t1: UTCTimestamp, p1: number, t2: UTCTimestamp, p2: number): void {
    this.t1 = t1;
    this.p1 = p1;
    this.t2 = t2;
    this.p2 = p2;
    this.syncGeometry();
    this.bump();
  }

  applyStyle(style: DrawingStyle): void {
    this.style = cloneStyle(style);
    this.syncGeometry();
    this.bump();
  }

  syncGeometry(): void {
    this.view.update();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  hitTestPoint(x: number, y: number): boolean {
    const { x1, y1, x2, y2 } = this.data;
    if (x1 == null || y1 == null || x2 == null || y2 == null) return false;
    return distToSegment(x, y, x1, y1, x2, y2) <= HIT_PX;
  }

  endpointLogical(): { ep1: LogicalPoint; ep2: LogicalPoint } | null {
    const { x1, y1, x2, y2 } = this.data;
    if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
    if (!Number.isFinite(x1 + y1 + x2 + y2)) return null;
    return {
      ep1: { x: x1, y: y1 },
      ep2: { x: x2, y: y2 },
    };
  }
}

type DrawPrimitive = VLineDrawPrimitive | HLineDrawPrimitive | TrendDrawPrimitive;

type RuntimeDrawing = DrawingRecord & {
  primitive?: DrawPrimitive;
};

export class ChartDrawingLayer {
  private series: ISeriesApi<'Candlestick'> | null = null;
  private chart: IChartApi | null = null;
  private drawings = new Map<string, RuntimeDrawing>();
  private selectedId: string | null = null;
  private timeLinear: ChartTimeScaleLinear | null = null;
  private trendPreviewPrim: TrendDrawPrimitive | null = null;

  attach(series: ISeriesApi<'Candlestick'>, chart: IChartApi): void {
    this.series = series;
    this.chart = chart;
  }

  dispose(): void {
    this.clearTrendPreview();
    this.clear();
    this.series = null;
    this.chart = null;
    this.timeLinear = null;
  }

  setTimeScaleLinear(t1: UTCTimestamp, x1: number, t2: UTCTimestamp, x2: number): void {
    if (typeof t1 !== 'number' || typeof t2 !== 'number') return;
    this.timeLinear = buildTimeScaleLinear(t1, x1, t2, x2);
    this.repaintAll();
  }

  timeToCoordinate(time: UTCTimestamp): number | null {
    const chart = this.chart;
    if (!chart) return null;
    return drawingTimeToCoordinate(chart, time, this.timeLinear);
  }

  coordinateToTime(x: number): UTCTimestamp | null {
    const chart = this.chart;
    if (!chart) return null;
    return drawingCoordinateToTime(chart, x, this.timeLinear);
  }

  repaintAll(): void {
    for (const d of this.drawings.values()) d.primitive?.repaint();
    this.trendPreviewPrim?.repaint();
  }

  setTrendPreview(t1: UTCTimestamp, p1: number, t2: UTCTimestamp, p2: number): void {
    const series = this.series;
    if (!series) return;
    if (!this.trendPreviewPrim) {
      const style = {
        ...cloneStyle(DEFAULT_DRAWING_STYLE),
        lineStyle: LineStyle.Dashed,
      };
      const prim = new TrendDrawPrimitive(t1, p1, t2, p2, style);
      this.bindTimeResolver(prim);
      this.trendPreviewPrim = prim;
      series.attachPrimitive(prim);
    } else {
      this.trendPreviewPrim.setEndpoints(t1, p1, t2, p2);
    }
  }

  clearTrendPreview(): void {
    const series = this.series;
    if (this.trendPreviewPrim && series) {
      series.detachPrimitive(this.trendPreviewPrim);
    }
    this.trendPreviewPrim = null;
  }

  private bindTimeResolver(prim: VLineDrawPrimitive | TrendDrawPrimitive): void {
    prim.bindTimeResolver((time) => this.timeToCoordinate(time));
  }

  clear(): void {
    const series = this.series;
    if (series) {
      for (const d of this.drawings.values()) {
        if (d.primitive) series.detachPrimitive(d.primitive);
      }
    }
    this.drawings.clear();
    this.selectedId = null;
  }

  list(): DrawingRecord[] {
    return [...this.drawings.values()].map(({ id, kind, style, price, time, time2, price2 }) => ({
      id,
      kind,
      style: cloneStyle(style),
      price,
      time,
      time2,
      price2,
    }));
  }

  getSelected(): DrawingRecord | null {
    if (!this.selectedId) return null;
    const d = this.drawings.get(this.selectedId);
    if (!d) return null;
    return {
      id: d.id,
      kind: d.kind,
      style: cloneStyle(d.style),
      price: d.price,
      time: d.time,
      time2: d.time2,
      price2: d.price2,
    };
  }

  select(id: string | null): DrawingRecord | null {
    if (this.selectedId === id) return this.getSelected();
    for (const d of this.drawings.values()) {
      const on = d.id === id;
      if (d.primitive) {
        d.primitive.selected = on;
        d.primitive.repaint();
      }
    }
    this.selectedId = id;
    return this.getSelected();
  }

  hitTest(x: number, y: number): string | null {
    return this.hitTestInteraction(x, y, 0, 0)?.id ?? null;
  }

  private endpointsForDrawing(
    d: RuntimeDrawing,
    paneW: number,
    paneH: number,
  ): { ep1: LogicalPoint; ep2: LogicalPoint } | null {
    const prim = d.primitive;
    if (!prim) return null;
    if (prim instanceof TrendDrawPrimitive) return prim.endpointLogical();
    if (prim instanceof VLineDrawPrimitive) return prim.endpointLogical(paneH);
    if (prim instanceof HLineDrawPrimitive) return prim.endpointLogical(paneW);
    return null;
  }

  private hitTestHandlePart(
    d: RuntimeDrawing,
    x: number,
    y: number,
    paneW: number,
    paneH: number,
  ): DrawingHitPart | null {
    if (!d.primitive?.selected) return null;
    const ends = this.endpointsForDrawing(d, paneW, paneH);
    if (!ends) return null;
    const d1 = distPoint(x, y, ends.ep1.x, ends.ep1.y);
    const d2 = distPoint(x, y, ends.ep2.x, ends.ep2.y);
    if (d1 <= HANDLE_HIT_PX && d1 <= d2) return 'ep1';
    if (d2 <= HANDLE_HIT_PX) return 'ep2';
    return null;
  }

  /** Handles (selected only) beat body hits; body hits prefer closest line. */
  hitTestInteraction(x: number, y: number, paneW: number, paneH: number): DrawingHit | null {
    const series = this.series;
    if (!series) return null;

    if (this.selectedId && paneW > 0 && paneH > 0) {
      const sel = this.drawings.get(this.selectedId);
      if (sel) {
        const handle = this.hitTestHandlePart(sel, x, y, paneW, paneH);
        if (handle) return { id: sel.id, part: handle };
      }
    }

    let best: { id: string; dist: number } | null = null;
    for (const d of this.drawings.values()) {
      if (!d.primitive?.hitTestPoint(x, y)) continue;
      let dist = 0;
      if (d.kind === 'hline' && d.primitive instanceof HLineDrawPrimitive) {
        const ly = series.priceToCoordinate(d.primitive.price);
        if (ly != null) dist = Math.abs(y - ly);
      }
      if (!best || dist < best.dist) best = { id: d.id, dist };
    }
    if (!best) return null;
    return { id: best.id, part: 'body' };
  }

  addHLine(price: number, style: DrawingStyle = DEFAULT_DRAWING_STYLE): DrawingRecord {
    const series = this.series;
    if (!series) throw new Error('ChartDrawingLayer not attached');
    const id = newDrawingId();
    const prim = new HLineDrawPrimitive(price, style);
    series.attachPrimitive(prim);
    const rec: RuntimeDrawing = {
      id,
      kind: 'hline',
      style: cloneStyle(style),
      price,
      primitive: prim,
    };
    this.drawings.set(id, rec);
    console.log('[tr-chart][draw] hline', { id, price });
    return this.getPublic(rec);
  }

  addVLine(time: UTCTimestamp, style: DrawingStyle = DEFAULT_DRAWING_STYLE): DrawingRecord {
    const series = this.series;
    if (!series) throw new Error('ChartDrawingLayer not attached');
    const id = newDrawingId();
    const prim = new VLineDrawPrimitive(time, style);
    this.bindTimeResolver(prim);
    series.attachPrimitive(prim);
    const rec: RuntimeDrawing = {
      id,
      kind: 'vline',
      style: cloneStyle(style),
      time: time as number,
      primitive: prim,
    };
    this.drawings.set(id, rec);
    console.log('[tr-chart][draw] vline', { id, time });
    return this.getPublic(rec);
  }

  addTrend(
    t1: UTCTimestamp,
    p1: number,
    t2: UTCTimestamp,
    p2: number,
    style: DrawingStyle = DEFAULT_DRAWING_STYLE,
  ): DrawingRecord {
    const series = this.series;
    if (!series) throw new Error('ChartDrawingLayer not attached');
    const id = newDrawingId();
    const prim = new TrendDrawPrimitive(t1, p1, t2, p2, style);
    this.bindTimeResolver(prim);
    series.attachPrimitive(prim);
    const rec: RuntimeDrawing = {
      id,
      kind: 'trend',
      style: cloneStyle(style),
      time: t1 as number,
      price: p1,
      time2: t2 as number,
      price2: p2,
      primitive: prim,
    };
    this.drawings.set(id, rec);
    console.log('[tr-chart][draw] trend', { id, t1, p1, t2, p2 });
    return this.getPublic(rec);
  }

  updateStyle(id: string, style: Partial<DrawingStyle>): DrawingRecord | null {
    const d = this.drawings.get(id);
    if (!d) return null;
    d.style = { ...d.style, ...style };
    if (d.primitive instanceof VLineDrawPrimitive) d.primitive.applyStyle(d.style);
    if (d.primitive instanceof HLineDrawPrimitive) d.primitive.applyStyle(d.style);
    if (d.primitive instanceof TrendDrawPrimitive) d.primitive.applyStyle(d.style);
    return this.getPublic(d);
  }

  setHLinePrice(id: string, price: number): void {
    const d = this.drawings.get(id);
    if (!d || d.kind !== 'hline' || !(d.primitive instanceof HLineDrawPrimitive)) return;
    d.price = price;
    d.primitive.setPrice(price);
  }

  setVLineTime(id: string, time: UTCTimestamp): void {
    const d = this.drawings.get(id);
    if (!d || d.kind !== 'vline' || !(d.primitive instanceof VLineDrawPrimitive)) return;
    d.time = time as number;
    d.primitive.setTime(time);
  }

  setTrendEndpoints(
    id: string,
    t1: UTCTimestamp,
    p1: number,
    t2: UTCTimestamp,
    p2: number,
  ): void {
    const d = this.drawings.get(id);
    if (!d || d.kind !== 'trend' || !(d.primitive instanceof TrendDrawPrimitive)) return;
    d.time = t1 as number;
    d.price = p1;
    d.time2 = t2 as number;
    d.price2 = p2;
    d.primitive.setEndpoints(t1, p1, t2, p2);
  }

  moveBy(
    id: string,
    delta: { dPrice?: number; dTimeSec?: number; dPrice2?: number; dTime2Sec?: number },
  ): void {
    const d = this.drawings.get(id);
    if (!d) return;
    if (
      d.kind === 'hline' &&
      d.price != null &&
      d.primitive instanceof HLineDrawPrimitive &&
      delta.dPrice != null
    ) {
      d.price = d.price + delta.dPrice;
      d.primitive.setPrice(d.price);
    }
    if (d.kind === 'vline' && d.time != null && d.primitive instanceof VLineDrawPrimitive) {
      const dt = delta.dTimeSec ?? 0;
      if (dt !== 0) {
        d.time = (d.time + dt) as number;
        d.primitive.setTime(d.time as UTCTimestamp);
      }
    }
    if (
      d.kind === 'trend' &&
      d.primitive instanceof TrendDrawPrimitive &&
      d.time != null &&
      d.price != null &&
      d.time2 != null &&
      d.price2 != null
    ) {
      const dt = delta.dTimeSec ?? 0;
      const dp = delta.dPrice ?? 0;
      const dt2 = delta.dTime2Sec ?? dt;
      const dp2 = delta.dPrice2 ?? dp;
      d.time = (d.time + dt) as number;
      d.price = d.price + dp;
      d.time2 = (d.time2 + dt2) as number;
      d.price2 = d.price2 + dp2;
      d.primitive.setEndpoints(
        d.time as UTCTimestamp,
        d.price,
        d.time2 as UTCTimestamp,
        d.price2,
      );
    }
  }

  remove(id: string): void {
    const d = this.drawings.get(id);
    if (!d || !this.series) return;
    if (d.primitive) this.series.detachPrimitive(d.primitive);
    this.drawings.delete(id);
    if (this.selectedId === id) this.selectedId = null;
    console.log('[tr-chart][draw] removed', { id });
  }

  private getPublic(d: RuntimeDrawing): DrawingRecord {
    return {
      id: d.id,
      kind: d.kind as DrawingKind,
      style: cloneStyle(d.style),
      price: d.price,
      time: d.time,
      time2: d.time2,
      price2: d.price2,
    };
  }
}
