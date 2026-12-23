import type { ChartBar } from "@ta/shared";

export type BarTrade = { tMs: number; p: number; s: number };

export type VisualTick = { offsetMs: number; price: number; size: number };

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** Trades outside [bar.low, bar.high] are excluded from SIP aggregates (odd-lot, etc.). */
export function filterTradesForSipBar(bar: ChartBar, trades: BarTrade[]): BarTrade[] {
  return trades.filter((t) => t.p >= bar.low - 1e-9 && t.p <= bar.high + 1e-9);
}

/**
 * Compress a bar's real trade prints into <= maxTicks visual frames.
 * No interpolation / no synthesis — only downsamples real prints.
 * Always retains first, last, and every new running high/low extreme.
 */
export function tradesToVisualTicks(
  barTimeSec: number,
  intervalMs: number,
  trades: BarTrade[],
  maxTicks: number,
): VisualTick[] {
  if (!trades.length || maxTicks < 1) return [];

  const barStartMs = barTimeSec * 1000;
  const barEndMs = barStartMs + intervalMs;
  const inBar = [...trades]
    .filter((t) => t.tMs >= barStartMs && t.tMs < barEndMs)
    .sort((a, b) => a.tMs - b.tMs);
  if (!inBar.length) return [];

  if (inBar.length <= maxTicks) {
    return inBar.map((t) => ({
      offsetMs: Math.max(0, Math.min(intervalMs - 1, t.tMs - barStartMs)),
      price: round4(t.p),
      size: t.s,
    }));
  }

  const mustInclude = new Set<number>();
  mustInclude.add(0);
  mustInclude.add(inBar.length - 1);

  let runHigh = inBar[0]!.p;
  let runLow = inBar[0]!.p;
  for (let i = 0; i < inBar.length; i++) {
    const p = inBar[i]!.p;
    if (p > runHigh + 1e-9) {
      runHigh = p;
      mustInclude.add(i);
    }
    if (p < runLow - 1e-9) {
      runLow = p;
      mustInclude.add(i);
    }
  }

  const candidates: number[] = [];
  for (let i = 0; i < inBar.length; i++) {
    if (!mustInclude.has(i)) candidates.push(i);
  }

  let budget = Math.max(0, maxTicks - mustInclude.size);
  if (budget > 0 && candidates.length) {
    if (candidates.length <= budget) {
      for (const i of candidates) mustInclude.add(i);
    } else {
      for (let k = 0; k < budget; k++) {
        const idx = Math.floor(((k + 0.5) * candidates.length) / budget);
        mustInclude.add(candidates[Math.min(idx, candidates.length - 1)]!);
      }
    }
  }

  const indices = [...mustInclude].sort((a, b) => a - b);
  return indices.map((i) => ({
    offsetMs: Math.max(0, Math.min(intervalMs - 1, inBar[i]!.tMs - barStartMs)),
    price: round4(inBar[i]!.p),
    size: inBar[i]!.s,
  }));
}

export function formingBarFromTrade(
  target: ChartBar,
  price: number,
  runningHigh: number,
  runningLow: number,
  volumeSoFar: number,
): ChartBar {
  return {
    symbol: target.symbol,
    time: target.time,
    open: target.open,
    high: round4(runningHigh),
    low: round4(runningLow),
    close: round4(price),
    volume: volumeSoFar,
    partial: true,
  };
}
