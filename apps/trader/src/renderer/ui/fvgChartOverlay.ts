import type { IChartApi, ISeriesApi, UTCTimestamp } from "lightweight-charts";
import type { FvgZone } from "./mtfFvg";

/** Pine Col gray @ 85 transparency, UpCol #00ffbb @ 50, DnCol #ff1100 @ 50. */
const BOX_FILL = "rgba(128, 128, 128, 0.15)";
const BOX_BORDER = "rgba(128, 128, 128, 0.35)";
const UP_FILL = "rgba(0, 255, 187, 0.5)";
const DN_FILL = "rgba(255, 17, 0, 0.5)";
const MID_STROKE = "rgba(255, 255, 255, 0.7)";

/**
 * Canvas overlay for FVG rectangles on the main candle pane.
 * Uses chart time/price scales so pan/zoom stay aligned.
 */
export class FvgChartOverlay {
  private canvas: HTMLCanvasElement | null = null;
  private host: HTMLElement | null = null;
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private zones: FvgZone[] = [];
  private ro: ResizeObserver | null = null;
  private unsubVisible: (() => void) | null = null;

  attach(
    host: HTMLElement,
    chart: IChartApi,
    series: ISeriesApi<"Candlestick">,
  ): void {
    this.dispose();
    this.host = host;
    this.chart = chart;
    this.series = series;

    const canvas = document.createElement("canvas");
    canvas.className = "tr-fvg-overlay";
    canvas.style.cssText =
      "position:absolute;inset:0;pointer-events:none;z-index:20;width:100%;height:100%;";
    host.appendChild(canvas);
    this.canvas = canvas;

    this.ro = new ResizeObserver(() => this.redraw());
    this.ro.observe(host);

    const ts = chart.timeScale();
    const handler = () => this.redraw();
    ts.subscribeVisibleTimeRangeChange(handler);
    this.unsubVisible = () => ts.unsubscribeVisibleTimeRangeChange(handler);

    this.redraw();
  }

  setZones(zones: FvgZone[]): void {
    this.zones = zones;
    this.redraw();
  }

  clear(): void {
    this.zones = [];
    this.redraw();
  }

  dispose(): void {
    this.ro?.disconnect();
    this.ro = null;
    this.unsubVisible?.();
    this.unsubVisible = null;
    this.canvas?.remove();
    this.canvas = null;
    this.host = null;
    this.chart = null;
    this.series = null;
    this.zones = [];
  }

  redraw(): void {
    const canvas = this.canvas;
    const chart = this.chart;
    const series = this.series;
    const host = this.host;
    if (!canvas || !chart || !series || !host) return;

    // Keep canvas above LWC internal canvases after chart repaints.
    if (canvas.parentElement === host) {
      host.appendChild(canvas);
    }

    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(host.clientWidth, 1);
    const h = Math.max(host.clientHeight, 1);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!this.zones.length) return;

    const ts = chart.timeScale();

    for (const z of this.zones) {
      const x0 = ts.timeToCoordinate(z.startTime as UTCTimestamp);
      const x1 = ts.timeToCoordinate(z.endTime as UTCTimestamp);
      const yTop = series.priceToCoordinate(z.top);
      const yBot = series.priceToCoordinate(z.bottom);
      const yMid = series.priceToCoordinate(z.mid);

      if (x0 == null || x1 == null || yTop == null || yBot == null) continue;

      const left = Math.min(x0, x1);
      const width = Math.abs(x1 - x0);
      const top = Math.min(yTop, yBot);
      const height = Math.abs(yBot - yTop);
      if (width < 1 || height < 1) continue;

      ctx.fillStyle = BOX_FILL;
      ctx.fillRect(left, top, width, height);
      ctx.strokeStyle = BOX_BORDER;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, top + 0.5, width - 1, height - 1);

      if (yMid != null) {
        const midY = yMid;
        const upperTop = Math.min(yTop, midY);
        const upperH = Math.abs(midY - yTop);
        const lowerTop = Math.min(midY, yBot);
        const lowerH = Math.abs(yBot - midY);
        const buyW = width * Math.max(0, Math.min(100, z.buyPct)) / 100;
        const sellW = width * Math.max(0, Math.min(100, z.sellPct)) / 100;
        if (z.kind === "bull") {
          if (buyW > 0 && upperH > 0) {
            ctx.fillStyle = UP_FILL;
            ctx.fillRect(left, upperTop, buyW, upperH);
          }
          if (sellW > 0 && lowerH > 0) {
            ctx.fillStyle = DN_FILL;
            ctx.fillRect(left, lowerTop, sellW, lowerH);
          }
        } else {
          if (buyW > 0 && lowerH > 0) {
            ctx.fillStyle = UP_FILL;
            ctx.fillRect(left, lowerTop, buyW, lowerH);
          }
          if (sellW > 0 && upperH > 0) {
            ctx.fillStyle = DN_FILL;
            ctx.fillRect(left, upperTop, sellW, upperH);
          }
        }
      }

      if (yMid != null) {
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = MID_STROKE;
        ctx.moveTo(left, yMid);
        ctx.lineTo(left + width, yMid);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }
}
