import type { ChartBar } from "@tt/shared";

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * @deprecated DISABLED in BarReplayer — synthetic smoothed path is not TV-authentic.
 * Kept for unit reference only. Live replay uses SIP trade prints via tradeTicks.ts.
 */
export function minutePricePath(bar: ChartBar, steps: number): number[] {
  const { open, high, low, close } = bar;
  if (steps < 2) return [round4(open), round4(close)];

  const waypoints = close >= open ? [open, low, high, close] : [open, high, low, close];
  const path: number[] = [round4(open)];
  const innerSteps = steps - 1;
  const segs = waypoints.length - 1;
  let budget = innerSteps;

  for (let s = 0; s < segs; s++) {
    const from = waypoints[s]!;
    const to = waypoints[s + 1]!;
    const isLast = s === segs - 1;
    const segSteps = isLast ? budget : Math.max(1, Math.floor(innerSteps / segs));
    for (let i = 1; i <= segSteps && path.length < steps; i++) {
      const t = segSteps <= 1 ? 1 : i / segSteps;
      path.push(round4(from + (to - from) * t));
    }
    budget -= segSteps;
  }
  while (path.length < steps) path.push(round4(close));
  path[steps - 1] = round4(close);
  return path.slice(0, steps);
}

export function formingBarFromPrice(
  target: ChartBar,
  price: number,
  runningHigh: number,
  runningLow: number,
): ChartBar {
  const c = round4(price);
  return {
    symbol: target.symbol,
    time: target.time,
    open: target.open,
    high: round4(runningHigh),
    low: round4(runningLow),
    close: c,
    volume: target.volume,
    partial: true,
  };
}
