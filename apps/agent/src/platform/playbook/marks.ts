/** Changing what is drawn (0.34.0): moving a mark, or one of its ends, by candles and by price. */
import type { StrategyMark } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { condition } from "../../../packages/strategies/src/playbook/lang.js";
import { type Market, NOTHING } from "../../../packages/strategies/src/playbook/market.js";
import { indexAt, readMark } from "../../../packages/strategies/src/playbook/read.js";

export type Part = "body" | "from" | "to" | "left" | "right" | "top" | "bottom";
/** An arrow has two ends: a move, or a way in that takes some candles. */
export const isArrow = (m: StrategyMark) => m.kind === "move" || (m.kind === "in" && m.t1 !== m.t2);
const cents = (p: number) => Number(p.toFixed(4));

/** The mark with that part of it moved by so many candles and so much in price. It stays on the day; an arrow stays an arrow. */
export function moved(m: StrategyMark, part: Part, di: number, dp: number, bars: ChartBar[]): StrategyMark {
  const last = bars.length - 1;
  let [i1, i2] = [indexAt(bars, m.t1), indexAt(bars, m.t2)];
  let [p1, p2] = [m.p1, m.p2];
  if (m.kind === "area" && part !== "body") {
    // One side of the oval; it stays two candles wide, and is not turned inside out.
    if (i1 > i2) [i1, i2] = [i2, i1];
    if (p1 < p2) [p1, p2] = [p2, p1];
    if (part === "left") i1 = Math.max(0, Math.min(i2 - 2, i1 + di));
    if (part === "right") i2 = Math.min(last, Math.max(i1 + 2, i2 + di));
    if (part === "top") p1 = Math.max(p2 + 0.01, p1 + dp);
    if (part === "bottom") p2 = Math.min(p1 - 0.01, p2 + dp);
  } else if (!isArrow(m) || part === "body") {
    const d = Math.max(-Math.min(i1, i2), Math.min(last - Math.max(i1, i2), di));
    [i1, i2, p1, p2] = [i1 + d, i2 + d, p1 + dp, p2 + dp];
  } else {
    // Two candles apart at least, on whichever side of the other end it was brought to.
    const apart = (to: number, other: number, was: number) => {
      const at = Math.max(0, Math.min(last, to));
      if (Math.abs(at - other) >= 2) return at;
      const side = at === other ? Math.sign(was - other) || 1 : Math.sign(at - other);
      const want = other + 2 * side;
      return want < 0 || want > last ? other - 2 * side : want;
    };
    if (part === "from") [i1, p1] = [apart(i1 + di, i2, i1), p1 + dp];
    else [i2, p2] = [apart(i2 + di, i1, i2), p2 + dp];
  }
  return { ...m, t1: bars[i1]!.time, t2: bars[i2]!.time, p1: cents(p1), p2: cents(p2) };
}

/** Words that no reading would offer, from a script or in more than one part, are kept while they are so there. */
function stillTrue(market: Market, m: StrategyMark): boolean {
  if (!m.line || /^repeat /.test(m.line)) return false;
  const [a, b] = [indexAt(market.bars, m.t1), indexAt(market.bars, m.t2)].sort((x, y) => x - y) as [number, number];
  try {
    const c = condition(m.line);
    return Array.from({ length: b - a + 1 }, (_, i) => a + i).some((j) => j > 0 && market.holds(c, j, NOTHING));
  } catch {
    return false;
  }
}

/** Read again where it now is: the words chosen for it stay if they are still true there. */
export function reread(market: Market, m: StrategyMark, before: string[]): StrategyMark {
  // Only a place, by the person's choice: it stays one.
  if (m.line === "") return m;
  const reads = readMark(market, m, before);
  const line = reads.some((r) => r.line === m.line) || stillTrue(market, m) ? m.line : reads[0]?.line;
  // Put somewhere by hand: it stays there.
  const { line: _old, auto: _auto, ...rest } = m;
  return line ? { ...rest, line } : rest;
}
