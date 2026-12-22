import type { IChartApi, Time, UTCTimestamp } from 'lightweight-charts';

export type ChartTimeScaleLinear = {
  anchorTime: number;
  anchorX: number;
  secPerPx: number;
};

export function buildTimeScaleLinear(
  t1: number,
  x1: number,
  t2: number,
  x2: number,
): ChartTimeScaleLinear | null {
  const dx = x2 - x1;
  if (!Number.isFinite(t1 + t2 + x1 + x2) || Math.abs(dx) < 0.5) return null;
  return {
    anchorTime: t1,
    anchorX: x1,
    secPerPx: (t2 - t1) / dx,
  };
}

export function drawingTimeToCoordinate(
  chart: IChartApi,
  time: UTCTimestamp | number,
  linear: ChartTimeScaleLinear | null,
): number | null {
  const direct = chart.timeScale().timeToCoordinate(time as Time);
  if (direct != null) return direct;
  if (linear == null || typeof time !== 'number') return null;
  return linear.anchorX + (time - linear.anchorTime) / linear.secPerPx;
}

export function drawingCoordinateToTime(
  chart: IChartApi,
  x: number,
  linear: ChartTimeScaleLinear | null,
): UTCTimestamp | null {
  const raw = chart.timeScale().coordinateToTime(x);
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw as UTCTimestamp;
  if (linear == null) return null;
  return (linear.anchorTime + (x - linear.anchorX) * linear.secPerPx) as UTCTimestamp;
}
