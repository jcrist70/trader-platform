/**
 * A trade into a strategy (0.39.0, ADR-0032): the candles a person got in and out on are marks already. What was true
 * there is read as it is for a drawing, and of all that was true, what that day seldom had is said first: "above vwap"
 * was so for hours, "bounce at ema 9 from above" on that candle. The script is run on the same day, and one that gets
 * in where the person did is taken. It says what was there, not that it works.
 */
import type { ChartBar } from "@ta/shared";
import type { StrategyMark } from "@tp/contracts";
import { condition, type Match } from "./lang.js";
import { Market, NOTHING } from "./market.js";
import { allReadings, indexAt, readMark, type Reading, writeSketch } from "./read.js";
import { sessionOpen } from "./run.js";
import { tradesOn } from "./trade.js";

export interface Taken {
  side: "long" | "short";
  /** Unix seconds of the fills, anywhere in their candles. */
  in: number;
  out?: number;
}
export interface Captured {
  marks: StrategyMark[];
  text: string;
  /** The script gets in within a candle of where the person did. */
  finds: boolean;
  /** How many trades the script makes on that day, theirs included. */
  trades: number;
}

type Told = Reading & { rare: number };
/** Said of a way in the other way: it can be meant, by who trades against the move, but it is not said first. */
const AGAINST = {
  long: /^(lose|failed break above|retest .* from below|bounce at .* from below|shooting star|evening star|red candle|close below)/,
  short: /^(reclaim|failed break below|retest .* from above|bounce at .* from above|hammer|morning star|green candle|close above)/,
};

export function captureTrade(bars: ChartBar[], t: Taken, match: Match = "closely"): Captured | undefined {
  if (!bars.length) return undefined;
  const m = new Market({ period: 20, mult: 2 }).see(bars, sessionOpen(bars));
  const from = m.open;
  if (from >= bars.length) return undefined;
  const filled = indexAt(bars, t.in);
  if (filled < from) return undefined;

  /** On how many of the day's candles a line is true, as a share: at least one. */
  const seen = new Map<string, number>();
  const often = (line: string): number => {
    let n = seen.get(line);
    if (n === undefined) {
      const c = condition(line);
      n = 0;
      for (let j = Math.max(1, from); j < bars.length; j++) if (m.holds(c, j, { ...NOTHING, after: j - 1, from: Math.max(0, j - 30) })) n++;
      seen.set(line, (n = Math.max(1, n) / Math.max(1, bars.length - from)));
    }
    return n;
  };
  // What fits the place, and what sets it apart: true on one candle in a hundred counts for more than on one in two.
  const told = (rs: Reading[]): Told[] =>
    rs
      .filter((r) => !/^repeat /.test(r.line))
      .map((r) => ({ ...r, rare: Math.min(1, -Math.log10(often(r.line)) / 2) }))
      .sort((a, b) => b.fit + 1.2 * b.rare - (a.fit + 1.2 * a.rare));
  const mark = (k: Omit<StrategyMark, "id" | "p1" | "p2" | "t1" | "t2">, a: number, b = a): StrategyMark => ({ id: "", ...k, t1: bars[a]!.time, p1: bars[a]!.close, t2: bars[b]!.time, p2: bars[b]!.close });

  // A script decides on a finished candle and is filled on the next. A person may have acted on that one, or while the
  // one they were filled in was still forming.
  const ways: { at: number; line: string; lead?: StrategyMark; score: number }[] = [];
  for (const at of [...new Set([Math.max(from, filled - 1), filled])]) {
    const k = mark({ kind: "in", side: t.side }, at);
    const own = readMark(m, k).map((r) => (AGAINST[t.side].test(r.line) ? { ...r, fit: r.fit - 0.45 } : r));
    const more = allReadings(m, k)
      .flatMap((g) => g.items.filter((x) => x.here).map((x): Reading => ({ line: x.line, fit: AGAINST[t.side].test(x.line) ? 0 : 0.45, why: "" })))
      .filter((x) => !own.some((o) => o.line === x.line));
    const here = told([...own, ...more]).filter((r) => m.holds(condition(r.line), at, { ...NOTHING, after: at - 1, from: Math.max(0, at - 30) }));
    // What led there: the move into it, from as far back as reads best.
    const leads = [15, 10, 7, 5].flatMap((n) => {
      const a = at - n;
      if (a < 1) return [];
      const k2 = mark({ kind: "move" }, a, at - 1);
      // What was so for a quarter of the day led to nothing in particular.
      return told(readMark(m, k2))
        .filter((r) => r.rare >= 0.3 && !(Number(/^plateau .* by ([\d.]+) atr/.exec(r.line)?.[1] ?? 0) > 1.5))
        .slice(0, 2)
        .map((r) => {
          // As long as what it says: four green candles are four, not the fifteen that were looked through.
          const long = Number(/^(\d+) (?:green|red) candles/.exec(r.line)?.[1] ?? /(?:for|in) (\d+) candles/.exec(r.line)?.[1] ?? n);
          const b = [at - 1, at - 2].find((j) => m.holds(condition(r.line), j, { ...NOTHING, after: a - 1, from: a })) ?? at - 1;
          const s = Math.max(a, b - Math.max(3, long) + 1);
          return { ...r, mark: { ...k2, t1: bars[s]!.time, p1: bars[s]!.close, t2: bars[b]!.time, p2: bars[b]!.close, line: r.line } };
        });
    });
    const late = at === filled ? 0.25 : 0;
    for (const r of here.slice(0, 5)) {
      const score = r.fit + 1.2 * r.rare - late;
      ways.push({ at, line: r.line, score });
      for (const l of leads.sort((x, y) => y.fit + y.rare - (x.fit + x.rare)).slice(0, 4)) if (l.line !== r.line) ways.push({ at, line: r.line, lead: l.mark, score: score + 0.35 * l.fit + 0.6 * l.rare });
    }
  }
  if (!ways.length) return undefined;
  ways.sort((a, b) => b.score - a.score);

  const out = t.out === undefined ? undefined : Math.max(filled, indexAt(bars, t.out));
  /** The way out that first comes where they got out; if none does, the one that reads best there. */
  const outAt = (decided: number): StrategyMark | undefined => {
    if (out === undefined) return undefined;
    const spots = [...new Set([out - 1, out])].filter((j) => j > decided);
    const x = { ...NOTHING, after: decided, from: decided, held: t.side === "long" ? 1 : -1 } as const;
    const all = spots.flatMap((j) => {
      const k = mark({ kind: "out", side: t.side }, j);
      const own = readMark(m, k);
      const more = allReadings(m, k).flatMap((g) => g.items.filter((q) => q.here && !own.some((o) => o.line === q.line)).map((q): Reading => ({ line: q.line, fit: 0.35, why: "" })));
      return [...own, ...more].map((r) => {
        const c = condition(r.line);
        let first = -1;
        for (let i = decided + 1; i <= j + 1 && i < bars.length && first < 0; i++) if (m.holds(c, i, x)) first = i;
        return { k: { ...k, line: r.line }, score: r.fit - Math.min(1, Math.abs((first < 0 ? j + 20 : first) - j) / 5) };
      });
    });
    return all.sort((a, b) => b.score - a.score)[0]?.k;
  };

  const put = (w: (typeof ways)[number], fit = false): Captured => {
    const end = outAt(w.at);
    const marks = [...(w.lead ? [w.lead] : []), { ...mark({ kind: "in", side: t.side }, w.at), line: w.line }, ...(end ? [end] : [])].map((k, i) => ({ ...k, id: `t${i + 1}` }));
    const own = (made: ReturnType<typeof tradesOn>) => made.find((x) => x.side === t.side && Math.abs(x.in - filled) <= 1);
    let text = writeSketch(marks, { match });
    let made = tradesOn(text, 1, bars);
    // They sat through what came before they got out: a stop that would not have let them is not theirs. The nearest
    // that would is written instead.
    const stopped = () => out !== undefined && /^stop/.test(own(made)?.exitWhy ?? "") && own(made)!.out < out - 1;
    for (const stop of [`pattern ${t.side === "short" ? "high + 0.02" : "low - 0.02"}`, "1 atr", "1.5 atr", "2 atr", "3 atr", "4 atr", "6 atr"]) {
      if (!fit || !stopped()) break;
      text = text.replace(/^ {2}stop .*$/m, `  stop ${stop}`);
      made = tradesOn(text, 1, bars);
    }
    return { marks, text, finds: !!own(made), trades: made.length };
  };
  let best: { c: Captured; score: number; w: (typeof ways)[number] } | undefined;
  for (const w of ways.slice(0, 40)) {
    // Even found, and nowhere else, it would not read better than what there is.
    if (best && w.score + 3 <= best.score) break;
    const c = put(w);
    // One that also gets in all day long does not tell this trade from the others.
    const score = w.score + (c.finds ? 3 : 0) - 0.5 * Math.log2(Math.max(1, c.trades));
    if (!best || score > best.score) best = { c, score, w };
  }
  return best && put(best.w, true);
}
