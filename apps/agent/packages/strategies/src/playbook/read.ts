/**
 * Reads a drawing (0.33.0): numbered marks on a day's chart become lines of a playbook. For each mark it measures the
 * candles under it and offers the ways of saying it that were true there, the closest first; the person chooses. What
 * it writes is then run on that very day, to see whether it finds what was drawn.
 */
import type { StrategyMark, StrategySketch } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { condition, type Level, parsePlaybook } from "./lang.js";
import { type Around, Market, NOTHING, startsAt } from "./market.js";
import { sessionOpen, Tracker, warmupOfBook } from "./run.js";

export interface Reading {
  line: string;
  /** 0 to 1: how closely it says what is under the mark. */
  fit: number;
  why: string;
}
const n1 = (x: number) => Number(x.toFixed(1));
const up1 = (x: number) => Math.ceil(x * 10 - 1e-9) / 10;
const NAMES: [string, Level][] = [
  ["upper band", { k: "upper" }],
  ["middle", { k: "middle" }],
  ["lower band", { k: "lower" }],
  ["ema 9", { k: "ema", n: 9 }],
  ["ema 20", { k: "ema", n: 20 }],
  ["vwap", { k: "vwap" }],
  ["high of day", { k: "dayhigh" }],
  ["low of day", { k: "daylow" }],
  ["premarket high", { k: "prehigh" }],
  ["premarket low", { k: "prelow" }],
];
export function indexAt(bars: ChartBar[], t: number): number {
  let best = 0;
  for (let i = 1; i < bars.length; i++) if (Math.abs(bars[i]!.time - t) < Math.abs(bars[best]!.time - t)) best = i;
  return best;
}
/** The part of a day to show: where it was drawn, as it was drawn; without a drawing, the session from open to close. */
export function viewOf(bars: ChartBar[], open: number, sketch: StrategySketch | undefined): [number, number] {
  if (sketch?.marks.length && sketch.to > sketch.from) {
    const [a, b] = [indexAt(bars, sketch.from), indexAt(bars, sketch.to) + 1];
    if (b - a >= 10) return [a, b];
  }
  const from = Math.max(0, open);
  const close = bars.findIndex((b, i) => i > from && startsAt(b.time) >= "16:00");
  const to = close < 0 ? bars.length : close;
  // A day that has hardly begun: what there is of it, with what came before.
  return [Math.max(0, Math.min(from, to - 60)), to];
}
const best = (all: Reading[]) => {
  const seen = new Set<string>();
  return all
    .filter((r) => r.fit > 0.15)
    .sort((a, b) => b.fit - a.fit)
    .filter((r) => !seen.has(r.line) && seen.add(r.line))
    .slice(0, 7);
};

/** `before`: the lines of the marks before it, in order. */
export function readMark(m: Market, k: Pick<StrategyMark, "kind" | "side" | "t1" | "p1" | "t2" | "p2">, before: string[] = []): Reading[] {
  const { bars } = m;
  const [a, b] = [indexAt(bars, k.t1), indexAt(bars, k.t2)].sort((x, y) => x - y) as [number, number];
  const atr = m.atr(b);
  const at = (j: number): Around => ({ ...NOTHING, after: j - 1, from: a });
  const says = (line: string, j: number, x: Around = at(j)) => m.holds(condition(line), j, x);
  const close = (j: number) => bars[j]!.close;
  const out: Reading[] = [];

  if (k.kind === "move") {
    const n = b - a + 1;
    const span = Array.from({ length: n }, (_, i) => a + i);
    const net = (close(b) - close(a)) / atr;
    const drawn = (k.p2 - k.p1) * (k.t2 >= k.t1 ? 1 : -1);
    // Drawn level, as a hand draws it: a little up or down over many candles is still level.
    const flat = Math.abs(drawn) < Math.min(2, Math.max(0.75, 0.22 * n)) * atr;
    const up = drawn > 0;
    const cl = span.map(close);
    const high = (Math.max(...cl) - Math.min(...cl)) / atr;
    if (n >= 3) out.push({ line: `plateau for ${Math.max(3, Math.round(n * 0.8))} candles by ${up1(Math.max(0.5, high))} atr`, fit: flat ? 0.96 : Math.max(0, 0.6 - high / 5), why: `closes stay within ${n1(high)} ATR for ${n} candles` });
    // The same again: the two stages before it, walked and bounced once more.
    const [p1, p2] = [before.at(-2), before.at(-1)];
    const bounce = /^(bounce|turn) at (.+?)(?: from (above|below))?(?: by .*)?$/.exec(p2 ?? "");
    if (bounce && /^(walk|hold)/.test(p1 ?? "") && !flat) {
      const times = span.slice(1).filter((j, i, all) => says(p2!, j, { ...at(j), after: j - 2 }) && (i === 0 || !says(p2!, all[i - 1]!, { ...at(all[i - 1]!), after: all[i - 1]! - 2 })));
      const kept = span.filter((j) => (bounce[3] === "below" ? close(j) < m.value(level(bounce[2]!), j) : close(j) > m.value(level(bounce[2]!), j))).length / n;
      if (times.length) out.push({ line: `repeat ${before.length - 1} to ${before.length}`, fit: 0.55 + 0.42 * kept, why: `${times.length} more bounce${times.length > 1 ? "s" : ""} at ${bounce[2]}` });
    }
    for (const [name, l] of NAMES.slice(0, 3)) {
      if (name === "middle") continue;
      const run = Math.max(0, ...span.map((j) => m.walked(l, j, a - 1)));
      const touched = span.filter((j) => m.touch(l, j)).length;
      if (run >= 2) out.push({ line: `walk ${name} for ${Math.max(2, Math.round(run * 0.7))} candles`, fit: (flat ? 0.5 : 0.62) + 0.33 * (touched / n), why: `${touched} of ${n} candles at the band, ${run} in a row` });
    }
    for (const [i, [name, l]] of [NAMES[3]!, NAMES[1]!, NAMES[4]!, NAMES[5]!].entries()) {
      const above = span.filter((j) => close(j) > m.value(l, j)).length;
      const side = above * 2 >= n ? "above" : "below";
      let run = 0;
      let longest = 0;
      for (const j of span) longest = Math.max(longest, (run = close(j) > m.value(l, j) === (side === "above") ? run + 1 : 0));
      if (longest >= 3) out.push({ line: `hold ${side} ${name} for ${Math.max(3, Math.round(longest * 0.7))} candles`, fit: ((side === "above") === up || flat ? 0.78 : 0.4) * (Math.max(above, n - above) / n) - i * 0.05 - (flat ? 0.2 : 0), why: `${Math.max(above, n - above)} of ${n} closes ${side} it` });
    }
    if (!flat) {
      for (const [name, l] of NAMES.slice(0, 6)) {
        const crossed = span.slice(1).find((j) => (up ? close(j) > m.value(l, j) && close(j - 1) <= m.value(l, j - 1) : close(j) < m.value(l, j) && close(j - 1) >= m.value(l, j - 1)));
        if (crossed) out.push({ line: `close crosses ${up ? "above" : "below"} ${name}`, fit: 0.5, why: `at candle ${crossed - a + 1} of ${n}` });
      }
      const end = up ? "upper band" : "lower band";
      if ([b - 1, b].some((j) => j >= a && says(`touch ${end}`, j))) out.push({ line: `touch ${end}`, fit: 0.72, why: "where the arrow ends" });
      const size = n1(Math.abs(net) * 0.7);
      if (size > 0) out.push({ line: `${up ? "rise" : "fall"} ${size} atr in ${n} candles`, fit: 0.45, why: `${n1(Math.abs(net))} ATR in ${n} candles` });
    }
    return best(out);
  }

  // One candle, or the ones beside it: a tip is rarely exactly on it.
  const spots = [a, a + 1, a - 1].filter((j) => j > 0 && j < bars.length);
  const point = (line: string, name: string, l: Level | undefined, weight: number, why = "") => {
    const j = spots.find((s) => says(line, s, { ...at(s), after: s - 2 }));
    if (j === undefined) return;
    const far = l ? Math.abs(m.value(l, j) - k.p1) / atr : 0.6;
    out.push({ line, fit: Math.max(0.05, weight - Math.min(0.6, far * 0.12) - (j === a ? 0 : 0.15)), why: why || `${name} was at ${m.value(l ?? { k: "close" }, j).toFixed(2)}` });
  };
  const trade = k.kind !== "point";
  const down = k.side === "short";
  for (const [name, l] of NAMES) {
    const v = m.value(l, a);
    if (!Number.isFinite(v)) continue;
    const outer = name.endsWith("band");
    point(`touch ${name}`, name, l, k.kind === "in" ? (outer ? 0.7 : 0.4) : / day$/.test(name) ? 0.82 : 0.9);
    if (k.kind === "point" && !outer) {
      for (const from of ["above", "below"] as const) {
        const near = Math.min(...spots.map((j) => Math.max(0, from === "above" ? bars[j]!.low - m.value(l, j) : m.value(l, j) - bars[j]!.high))) / atr;
        if (near <= 1 && !/day$/.test(name)) point(`bounce at ${name} from ${from} by ${up1(Math.max(0.3, near + 0.1))} atr`, name, l, 0.97, `came within ${n1(near)} ATR of it and turned`);
      }
    }
    if (outer && k.kind === "point") point(`turn at ${name} from ${name === "upper band" ? "below" : "above"}`, name, l, 0.6);
    if (name === "low of day" || name === "high of day") continue;
    for (const side of trade ? [k.kind === "in" ? (down ? "below" : "above") : down ? "above" : "below"] : ["above", "below"]) point(`close ${trade ? "" : "crosses "}${side} ${name}`, name, l, trade ? (k.kind === "in" ? 0.95 : 0.6) : 0.7);
  }
  if (k.kind === "in") point(down ? "red candle" : "green candle", "", undefined, 0.45, "the candle there");
  return best(out);
}
function level(s: string): Level {
  return NAMES.find(([n]) => n === s)?.[1] ?? { k: "middle" };
}

/** The lines the marks were read as, put together as a setup. */
export function writeSketch(marks: readonly StrategyMark[], o: { bands?: string; name?: string } = {}): string {
  const at = (t: number) => t;
  const order = [...marks].sort((a, b) => at(a.t1) - at(b.t1));
  const steps: string[] = [];
  let repeat = "";
  for (const k of order.filter((x) => (x.kind === "move" || x.kind === "point") && x.line)) {
    // Again: whatever two moves came before it, wherever they stand now.
    if (/^repeat /.test(k.line!)) {
      if (steps.length > 1) repeat = `repeat ${steps.length - 1} to ${steps.length}`;
    }
    else steps.push(k.line!);
  }
  const enter = order.find((k) => k.kind === "in" && k.line);
  const outs = order.filter((k) => k.kind === "out" && k.line);
  const expect = order.find((k) => k.kind === "expect" && k.line);
  const side = enter?.side;
  if (enter) steps.push(`${enter.line}${steps.length ? ", within 10 candles" : ""}`);
  const lines = [o.bands ?? "bands 20 2", ...(side ? ["flat at 15:55"] : []), "", `setup ${o.name ?? "as drawn"}${side ? `, ${side}` : ""}`];
  steps.forEach((s, i) => {
    lines.push(`  ${i + 1} ${s}`);
    const m = /^repeat \d+ to (\d+)/.exec(repeat);
    if (m && Number(m[1]) === i + 1 && steps.length > i + 1) lines.push(`  ${repeat}, at least 2 times`);
  });
  // What would make it another picture: the middle band, lost on the way.
  const rising = steps.some((s) => /upper|above/.test(s)) && !steps.slice(0, -1).some((s) => /lower|below/.test(s));
  const falling = steps.some((s) => /lower|below/.test(s)) && !steps.slice(0, -1).some((s) => /upper|above/.test(s));
  if (steps.length > 2 && (rising || falling)) lines.push(`  start over if close ${rising ? "below" : "above"} middle, before stage ${steps.length}`);
  if (side) lines.push(`  stop pattern ${side === "short" ? "high + 0.02" : "low - 0.02"}`);
  for (const k of outs) lines.push(`  exit if ${k.line}`);
  const then = expect ?? outs[0];
  if (then) {
    const last = order.filter((k) => k !== then && k.kind !== "out" && k.kind !== "expect").at(-1);
    const n = last ? Math.round(Math.max(10, ((then.t1 - Math.max(last.t1, last.t2)) / 60) * 1.5)) : 30;
    lines.push(`  expect ${then.line} within ${Math.min(120, n)} candles`);
  }
  return `${lines.join("\n")}\n`;
}

/** Does the playbook find what was drawn, on the day it was drawn on? For each stage's mark, whether it was reached there. */
export function checkSketch(text: string, bars: ChartBar[], marks: readonly StrategyMark[]): { ok: boolean; stages: { id: string; ok: boolean }[]; at?: number } {
  const { book, problems } = parsePlaybook(text);
  const s = book.setups[0];
  const order = [...marks].filter((k) => ["move", "point", "in"].includes(k.kind) && k.line).sort((a, b) => a.t1 - b.t1);
  if (problems.length || !s) return { ok: false, stages: order.map((k) => ({ id: k.id, ok: false })) };
  const m = new Market(book.bands).see(bars, sessionOpen(bars));
  const t = new Tracker(s);
  const hits: { stage: number; at: number; n: number }[] = [];
  let n = 0;
  let done: number | undefined;
  const end = Math.max(...order.map((k) => indexAt(bars, Math.max(k.t1, k.t2)))) + 6;
  const start = Math.min(...order.map((k) => indexAt(bars, Math.min(k.t1, k.t2)))) - 6;
  for (let j = Math.max(m.open, warmupOfBook(book) - 1); j < bars.length; j++) {
    const was = t.steps.length;
    t.step(m, j, { ...NOTHING }, true);
    if (t.steps.length < was || (t.steps.length === 1 && was !== 1)) n++;
    const x = t.steps.at(-1);
    if (x?.at === j) hits.push({ stage: x.stage, at: j, n });
    if (t.done && j >= start && j <= end && done === undefined) done = j;
  }
  let stage = 0;
  const stages = order.map((k) => {
    const rep = /^repeat (\d+)/.exec(k.line!);
    const want = rep ? Math.max(1, stage - 1) : ++stage;
    const [a, b] = [indexAt(bars, Math.min(k.t1, k.t2)) - 3, indexAt(bars, Math.max(k.t1, k.t2)) + 3];
    if (hits.some((h) => h.stage === want && h.at >= a && h.at <= b)) return { id: k.id, ok: true };
    // The whole was found, with this stage counted a little earlier than drawn: right, if it also holds where it is drawn.
    const c = s.stages[want - 1]?.cond;
    return { id: k.id, ok: done !== undefined && !!c && Array.from({ length: b - a + 1 }, (_, i) => a + i).some((j) => j > 0 && j < bars.length && m.holds(c, j, { ...NOTHING, after: a - 1 })) };
  });
  return { ok: done !== undefined, stages, ...(done !== undefined ? { at: bars[done]!.time } : {}) };
}
