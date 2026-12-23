import type { ChartBar, LrMinuteBar } from "@tt/shared";
import {
  leeReadySide,
  quoteAtOrBefore,
  tickRuleSide,
  type NbboQuote,
  type TradeSide,
} from "./tradeSign.js";
import type { BarTrade } from "./tradeTicks.js";

function minuteStartSec(tMs: number): number {
  return Math.floor(tMs / 60_000) * 60;
}

/**
 * Classify SIP prints vs last usable NBBO at-or-before trade time.
 * Unclassified prints are skipped (not assigned a side). Empty quotes → empty minutes.
 */
export function leeReadyMinutesFromTradesAndQuotes(
  bars: ChartBar[],
  trades: BarTrade[],
  quotes: NbboQuote[],
): { minutes: LrMinuteBar[]; classified: number; unclassified: number } {
  if (!quotes.length || !trades.length) {
    return { minutes: [], classified: 0, unclassified: trades.length };
  }

  const barTimes = new Set(bars.map((b) => b.time));
  const sortedQ = [...quotes].sort((a, b) => a.tMs - b.tMs);
  const sortedT = [...trades].sort((a, b) => a.tMs - b.tMs || a.p - b.p);
  const cursor = { i: 0 };
  let lastPx: number | null = null;
  let lastTick: TradeSide = "buy";
  const byMinute = new Map<
    number,
    { buyVol: number; sellVol: number; classified: number; unclassified: number }
  >();
  let classified = 0;
  let unclassified = 0;

  const bucket = (time: number) => {
    let row = byMinute.get(time);
    if (!row) {
      row = { buyVol: 0, sellVol: 0, classified: 0, unclassified: 0 };
      byMinute.set(time, row);
    }
    return row;
  };

  for (const t of sortedT) {
    const time = minuteStartSec(t.tMs);
    if (!(t.s > 0) || !(t.p > 0) || !Number.isFinite(t.tMs)) {
      unclassified += 1;
      if (barTimes.has(time) || barTimes.size === 0) bucket(time).unclassified += 1;
      continue;
    }
    const q = quoteAtOrBefore(sortedQ, t.tMs, cursor);
    const tick = lastPx == null ? null : tickRuleSide(t.p, lastPx, lastTick);
    const side = leeReadySide(t.p, q, tick);
    if (side == null) {
      unclassified += 1;
      bucket(time).unclassified += 1;
    } else {
      classified += 1;
      const row = bucket(time);
      row.classified += 1;
      if (side === "buy") row.buyVol += t.s;
      else row.sellVol += t.s;
    }
    if (lastPx != null) lastTick = tickRuleSide(t.p, lastPx, lastTick);
    lastPx = t.p;
  }

  const minutes: LrMinuteBar[] = [];
  for (const time of [...byMinute.keys()].sort((a, b) => a - b)) {
    if (barTimes.size && !barTimes.has(time)) continue;
    const row = byMinute.get(time)!;
    const tot = row.buyVol + row.sellVol;
    if (!(tot > 0) && row.classified === 0 && row.unclassified === 0) continue;
    minutes.push({
      time,
      buyVol: row.buyVol,
      sellVol: row.sellVol,
      delta: row.buyVol - row.sellVol,
      classified: row.classified,
      unclassified: row.unclassified,
      sideMethod: "lee-ready",
    });
  }

  return { minutes, classified, unclassified };
}
