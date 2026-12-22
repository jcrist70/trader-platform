import type { ChartBar, FootprintBar } from "@ta/shared";
import type { BarTrade } from "./tradeTicks.js";

/**
 * Elegant Footprint–style bar stats from real SIP prints.
 * Side via tick rule (up vs prior print → buy, down → sell, flat → prior side).
 * Alpaca SIP has no aggressor — never invent exchange side.
 */
export function footprintFromTrades(
  bar: ChartBar,
  trades: BarTrade[],
  priorLastPrice: number | null = null,
): FootprintBar | null {
  if (!trades.length) return null;

  const sorted = [...trades].sort((a, b) => a.tMs - b.tMs || a.p - b.p);
  let buyVol = 0;
  let sellVol = 0;
  let prev = priorLastPrice;
  let lastSide: "buy" | "sell" = "buy";

  for (const t of sorted) {
    const size = t.s > 0 ? t.s : 0;
    if (!(size > 0) || !(t.p > 0)) continue;
    if (prev == null) {
      // First print in bar with no prior: assign by candle direction, else buy
      if (bar.close > bar.open) lastSide = "buy";
      else if (bar.close < bar.open) lastSide = "sell";
      else lastSide = "buy";
    } else if (t.p > prev) {
      lastSide = "buy";
    } else if (t.p < prev) {
      lastSide = "sell";
    }
    // equal → keep lastSide (tick rule)
    if (lastSide === "buy") buyVol += size;
    else sellVol += size;
    prev = t.p;
  }

  const totVol = buyVol + sellVol;
  if (!(totVol > 0)) return null;

  const delta = buyVol - sellVol;
  const deltaPct = (100 * Math.abs(delta)) / totVol;
  const absorbLong = bar.close > bar.open && delta < 0;
  const absorbShort = bar.close < bar.open && delta > 0;

  return {
    time: bar.time,
    buyVol,
    sellVol,
    delta,
    totVol,
    deltaPct,
    absorbLong,
    absorbShort,
    sideMethod: "tick-rule",
    tradeCount: sorted.length,
  };
}

export function footprintsForBars(
  bars: ChartBar[],
  barTrades: Map<number, BarTrade[]>,
): FootprintBar[] {
  const out: FootprintBar[] = [];
  let priorPx: number | null = null;
  for (const bar of bars) {
    const trades = barTrades.get(bar.time) ?? [];
    const fp = footprintFromTrades(bar, trades, priorPx);
    if (fp) out.push(fp);
    if (trades.length) {
      const last = [...trades].sort((a, b) => a.tMs - b.tMs).at(-1);
      if (last) priorPx = last.p;
    } else {
      priorPx = bar.close;
    }
  }
  return out;
}
