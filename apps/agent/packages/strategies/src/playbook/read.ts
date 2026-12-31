/**
 * Reads a drawing (0.33.0): numbered marks on a day's chart become lines of a playbook. For each mark it measures the
 * candles under it and offers the ways of saying it that were true there, the closest first; the person chooses. What
 * it writes is then run on that very day, to see whether it finds what was drawn.
 */
import type { StrategyMark, StrategySketch } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { EVENTS, eventText } from "./events.js";
import { atomText, condition, condText, type Level, levelText, MATCH, type Match, type Playbook, parsePlaybook, type Setup } from "./lang.js";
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
  ["opening 15 high", { k: "orhigh", n: 15 }],
  ["opening 15 low", { k: "orlow", n: 15 }],
  ["opening price", { k: "sopen" }],
  ["swing high", { k: "swinghigh" }],
  ["swing low", { k: "swinglow" }],
  ["round number", { k: "round" }],
];
/** The candle a time is in; where there was none, the nearest. A fill at second 40 is in its own minute, not in the next (0.41.0). */
export function indexAt(bars: ChartBar[], at: number): number {
  const t = at - (at % 60);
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
/** Where the move a mark belongs to may have begun: half an hour before it, on its own side of the open. */
const beganAt = (m: Market, a: number) => Math.max(a >= m.open ? m.open : 0, a - 30);
const best = (all: Reading[]) => {
  const seen = new Set<string>();
  return all
    .filter((r) => r.fit > 0.15)
    .sort((a, b) => b.fit - a.fit)
    .filter((r) => !seen.has(r.line) && seen.add(r.line))
    .slice(0, 14);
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

  // What has a name of its own there, after what the lines say.
  const named = (from: number, to: number, weight: number) => {
    // Over many candles some candle always has a shape: those are for a single one.
    for (const e of EVENTS.filter((x) => from === to || x.group !== "Candles"))
      for (const up of e.down ? [true, false] : [true]) {
        const j = Array.from({ length: to - from + 1 }, (_, i) => to - i).find((i) => i > 0 && e.is(m, i, up, 0));
        if (j !== undefined) out.push({ line: eventText(e.id, up), fit: weight - (e.group === "State" ? 0.15 : 0), why: e.what });
      }
  };
  // A way in that takes some candles, such as a walk of four, is read as the move it is, and by its last candle.
  if (k.kind === "in" && b - a >= 2) return best([...readMark(m, { ...k, kind: "move", p1: k.p1, p2: k.p2 }, before), ...readMark(m, { ...k, t1: bars[b]!.time, t2: bars[b]!.time, p1: k.p2 }, before).map((r) => ({ ...r, fit: r.fit * 0.7 }))]);
  if (k.kind === "area" || k.kind === "move") {
    const area = k.kind === "area";
    const n = b - a + 1;
    const span = Array.from({ length: n }, (_, i) => a + i);
    const net = (close(b) - close(a)) / atr;
    // An area says where, not which way: that is read from the candles in it.
    const drawn = area ? close(b) - close(a) : (k.p2 - k.p1) * (k.t2 >= k.t1 ? 1 : -1);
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
      if (run >= 3) {
        let [row, top] = [0, 0];
        for (const j of span) top = Math.max(top, (row = m.touch(l, j) ? row + 1 : 0));
        if (top >= 3) out.push({ line: `touch ${name} for ${top} candles in a row`, fit: (flat ? 0.45 : 0.55) + 0.33 * (touched / n), why: `${top} candles in a row touch it, with none away` });
      }
      if (run >= 2) out.push({ line: `walk ${name} for ${Math.max(2, Math.round(run * 0.7))} candles`, fit: (flat ? 0.5 : 0.62) + 0.33 * (touched / n), why: `${touched} of ${n} candles at the band, ${run} in a row` });
    }
    for (const [i, [name, l]] of [NAMES[3]!, NAMES[1]!, NAMES[4]!, NAMES[5]!].entries()) {
      // A line that is not there yet (VWAP before the open) has no sides.
      if (span.some((j) => !Number.isFinite(m.value(l, j)))) continue;
      const above = span.filter((j) => close(j) > m.value(l, j)).length;
      const side = above * 2 >= n ? "above" : "below";
      let run = 0;
      let longest = 0;
      for (const j of span) longest = Math.max(longest, (run = close(j) > m.value(l, j) === (side === "above") ? run + 1 : 0));
      if (longest >= 3) out.push({ line: `hold ${side} ${name} for ${Math.max(3, Math.round(longest * 0.7))} candles`, fit: ((side === "above") === up || flat ? 0.78 : 0.4) * (Math.max(above, n - above) / n) - i * 0.05 - (flat ? 0.2 : 0), why: `${Math.max(above, n - above)} of ${n} closes ${side} it` });
    }
    // A slow way there, and the line it came to.
    const slow = `drift ${up ? "up" : "down"} for ${Math.max(3, Math.round(n * 0.7))} candles`;
    const within = (j: number): Around => ({ ...at(j), after: a - 1 });
    const ends = [b, b - 1, b - 2].filter((j) => j > a);
    if (!flat && n >= 5 && ends.some((j) => says(slow, j, within(j)))) {
      const [near] = NAMES.slice(0, 6)
        .map(([name, l]) => ({ name, d: Math.abs(m.value(l, b) - (area ? close(b) : k.t2 >= k.t1 ? k.p2 : k.p1)) / atr }))
        .filter((x) => x.d <= 1)
        .sort((x, y) => x.d - y.d);
      const both = near && `${slow} and near ${near.name} by 0.5 atr`;
      if (both && ends.some((j) => says(both, j, within(j)))) out.push({ line: both, fit: 0.74, why: `${n1(Math.abs(net))} ATR in ${n} candles, slowly, to ${near.name}` });
      out.push({ line: slow, fit: 0.66, why: `${n1(Math.abs(net))} ATR in ${n} candles, slowly` });
    }
    // Staying around a line, on both sides of it.
    for (const [i, [name, l]] of NAMES.slice(0, 6).entries()) {
      const off = span.map((j) => Math.abs(close(j) - m.value(l, j)) / atr);
      const at = off.filter((x) => x <= 0.5).length;
      if (n >= 3 && at / n >= 0.7) out.push({ line: `hold at ${name} for ${Math.max(3, Math.round(at * 0.8))} candles by 0.5 atr`, fit: (area ? 0.98 : flat ? 0.8 : 0.4) * (at / n) - i * 0.01, why: `${at} of ${n} closes within half an ATR of it` });
    }
    const row = [up, !up].map((u) => {
      let [run, top] = [0, 0];
      for (const j of span) top = Math.max(top, (run = (u ? bars[j]!.close > bars[j]!.open : bars[j]!.close < bars[j]!.open) ? run + 1 : 0));
      return [u, top] as const;
    });
    for (const [u, top] of row) if (top >= 3) out.push({ line: `${top} ${u ? "green" : "red"} candles in a row`, fit: 0.4, why: "in it" });
    if (!flat && !area) {
      // Against the move before it: from its farthest point, over the hour before the arrow.
      const w = bars.slice(beganAt(m, a), b + 1);
      const [hi, lo] = [Math.max(...w.map((x) => x.high)), Math.min(...w.map((x) => x.low))];
      const part = (100 * (up ? Math.max(...span.map((j) => bars[j]!.high)) - lo : hi - Math.min(...span.map((j) => bars[j]!.low)))) / (hi - lo);
      const line = `${up ? "bounce" : "pull"} back ${Math.max(20, Math.min(80, Math.round((part * 0.7) / 10) * 10))}%`;
      if (Number.isFinite(part) && ends.some((j) => m.holds(condition(line), j, { ...at(j), from: beganAt(m, a) }))) out.push({ line, fit: 0.48, why: `about ${Math.round(part)}% of the move was given back` });
    }
    named(a, b, area ? 0.55 : 0.36);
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
  for (const [i, [name, l]] of NAMES.entries()) {
    const v = m.value(l, a);
    if (!Number.isFinite(v)) continue;
    // The lines on the chart first; the others when nothing on it fits as well.
    const less = i >= 10 ? 0.25 : 0;
    const outer = name.endsWith("band");
    point(`touch ${name}`, name, l, -less + (k.kind === "in" ? (outer ? 0.7 : 0.4) : / day$/.test(name) ? 0.82 : 0.9));
    if (k.kind === "point" && !outer) {
      for (const from of ["above", "below"] as const) {
        const near = Math.min(...spots.map((j) => Math.max(0, from === "above" ? bars[j]!.low - m.value(l, j) : m.value(l, j) - bars[j]!.high))) / atr;
        if (near <= 1 && !/day$/.test(name)) point(`bounce at ${name} from ${from} by ${up1(Math.max(0.3, near + 0.1))} atr`, name, l, 0.97 - less, `came within ${n1(near)} ATR of it and turned`);
      }
    }
    if (k.kind === "point") {
      for (const from of ["above", "below"] as const) {
        if (!outer) point(`retest ${name} from ${from}`, name, l, 0.8 - less, "through it, away, and back at it");
        point(`failed break ${from} ${name}`, name, l, 0.86 - less, "past it, and closed back within three candles");
      }
      if (!outer) for (const w of ["reclaim", "lose"]) point(`${w} ${name}`, name, l, 0.79 - less, "after three closes on the other side");
    }
    if (outer && k.kind === "point") point(`turn at ${name} from ${name === "upper band" ? "below" : "above"}`, name, l, 0.6);
    if (name === "low of day" || name === "high of day") continue;
    for (const side of trade ? [k.kind === "in" ? (down ? "below" : "above") : down ? "above" : "below"] : ["above", "below"]) point(`close ${trade ? "" : "crosses "}${side} ${name}`, name, l, -less + (trade ? (k.kind === "in" ? 0.95 : 0.6) : 0.7));
  }
  // A candle's own shape, its volume and where the swings are: on this very candle.
  if (k.kind !== "expect") named(a, a, k.kind === "point" ? 0.56 : 0.34);
  if (k.kind === "in") point(down ? "red candle" : "green candle", "", undefined, 0.45, "the candle there");
  return best(out);
}
function level(s: string): Level {
  return NAMES.find(([n]) => n === s)?.[1] ?? { k: "middle" };
}

/** Every word there is, for a mark to be read as, with whether it is true there: what was not offered can still be meant. */
export function allReadings(m: Market, k: Pick<StrategyMark, "kind" | "side" | "t1" | "p1" | "t2" | "p2">): { group: string; items: { line: string; here: boolean }[] }[] {
  const { bars } = m;
  const [a, b] = [indexAt(bars, k.t1), indexAt(bars, k.t2)].sort((x, y) => x - y) as [number, number];
  const span = a === b ? [a, a + 1, a - 1] : Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const here = (line: string) => span.some((j) => j > 0 && j < bars.length && m.holds(condition(line), j, { ...NOTHING, after: a - 1, from: beganAt(m, a) }));
  const lines = (g: string[]) => g.map((line) => ({ line, here: here(line) }));
  const groups = [...new Set(EVENTS.map((e) => e.group))].map((g) => ({ group: g as string, items: lines(EVENTS.filter((e) => e.group === g).flatMap((e) => (e.down ? [e.up, e.down] : [e.up]))) }));
  return [
    ...groups,
    { group: "Levels", items: lines(NAMES.filter(([n]) => !/band$/.test(n)).flatMap(([n]) => [`touch ${n}`, `retest ${n} from above`, `retest ${n} from below`, `reclaim ${n}`, `lose ${n}`, `failed break above ${n}`, `failed break below ${n}`])) },
    { group: "Moves", items: lines(["drift up for 8 candles", "drift down for 8 candles", "pull back 50%", "bounce back 50%", "rise 2 atr in 5 candles", "fall 2 atr in 5 candles", "3 green candles in a row", "3 red candles in a row", "new high of 20 candles", "new low of 20 candles"]) },
  ];
}

const isStage = (k: StrategyMark) => k.kind === "move" || k.kind === "point" || k.kind === "area";
export interface WriteOptions {
  bands?: string;
  name?: string;
  match?: Match | undefined;
  /** As it was written before 0.35.0: to know a script that only follows its drawing. */
  old?: boolean;
}
/**
 * The lines the marks were read as, put together. One way in makes one setup of all that was drawn. Several make a chain
 * (0.37.0): each takes what was drawn since the one before it, and one the other way with no way out between them turns
 * the position round.
 */
export function writeSketch(marks: readonly StrategyMark[], o: WriteOptions = {}): string {
  const order = [...marks].sort((a, b) => Math.min(a.t1, a.t2) - Math.min(b.t1, b.t2) || a.t1 - b.t1);
  const ins = o.old ? order.filter((k) => k.kind === "in" && k.line).slice(0, 1) : [...order].sort((a, b) => Math.max(a.t1, a.t2) - Math.max(b.t1, b.t2)).filter((k) => k.kind === "in" && k.line);
  const many = ins.length > 1;
  const begins = (k: StrategyMark) => Math.min(k.t1, k.t2);
  const done = (k: StrategyMark) => Math.max(k.t1, k.t2);
  const parts = !many ? [{ enter: ins[0], marks: order }] : [
    ...ins.map((enter, n) => ({ enter: enter as StrategyMark | undefined, marks: order.filter((k) => (isStage(k) ? begins(k) <= done(enter) && (!n || begins(k) > done(ins[n - 1]!)) : begins(k) >= done(enter) && (n === ins.length - 1 || begins(k) < done(ins[n + 1]!)))) })),
    { enter: undefined, marks: order.filter((k) => isStage(k) && begins(k) > done(ins.at(-1)!)) },
  ].filter((p) => p.enter || p.marks.some((k) => isStage(k) && k.line));
  const turns = many && ins.some((k, n) => n > 0 && k.side !== ins[n - 1]!.side && !order.some((x) => x.kind === "out" && x.line && begins(x) >= done(ins[n - 1]!) && begins(x) < done(k)));
  const lines = [o.bands ?? "bands 20 2", ...(o.match && !o.old ? [`match ${o.match}`] : []), ...(turns ? ["turn round"] : []), ...(ins.length ? ["flat at 15:55"] : [])];
  const taken: string[] = [];
  for (const { enter, marks: mine } of parts) {
    const steps: string[] = [];
    let repeat = "";
    for (const k of mine.filter((x) => isStage(x) && x.line)) {
      // Again: whatever two moves came before it, wherever they stand now.
      if (/^repeat /.test(k.line!)) {
        if (steps.length > 1) repeat = `repeat ${steps.length - 1} to ${steps.length}`;
      }
      else steps.push(k.match ? `${k.match} ${k.line!}` : k.line!);
    }
    const outs = mine.filter((k) => k.kind === "out" && k.line);
    const expect = mine.find((k) => k.kind === "expect" && k.line);
    const side = enter?.side;
    if (enter) steps.push(`${enter.match ? `${enter.match} ` : ""}${enter.line}${steps.length ? ", within 10 candles" : ""}`);
    const base = many ? (side === "long" ? "buy" : side === "short" ? "sell short" : "after that") : (o.name ?? "as drawn");
    let name = base;
    for (let n = 2; taken.includes(name); n++) name = `${base} ${n}`;
    taken.push(name);
    lines.push("", `setup ${name}${side ? `, ${side}` : ""}`);
    steps.forEach((x, i) => {
      lines.push(`  ${i + 1} ${x}`);
      const m = /^repeat \d+ to (\d+)/.exec(repeat);
      if (m && Number(m[1]) === i + 1 && steps.length > i + 1) lines.push(`  ${repeat}, at least 2 times`);
    });
    // What would make it another picture: the middle band, lost on the way.
    const rising = steps.some((x) => /upper|above/.test(x)) && !steps.slice(0, -1).some((x) => /lower|below|drift down|pull back|lose/.test(x));
    const falling = steps.some((x) => /lower|below/.test(x)) && !steps.slice(0, -1).some((x) => /upper|above|drift up|bounce back|reclaim/.test(x));
    if (steps.length > 2 && (rising || falling)) lines.push(`  start over if close ${rising ? "below" : "above"} middle, before stage ${steps.length}`);
    // Where the pullback turned is where the idea is wrong; with one stage there is no pullback to speak of. In a chain
    // the next way in is what ends it.
    if (side && (!many || steps.length > 1)) lines.push(`  stop ${!o.old && steps.length > 1 ? "pullback" : "pattern"} ${side === "short" ? "high + 0.02" : "low - 0.02"}`);
    for (const k of outs) lines.push(`  exit if ${k.line}`);
    const then = expect ?? outs[0];
    if (then) {
      const last = mine.filter((k) => k !== then && k.kind !== "out" && k.kind !== "expect").at(-1) ?? enter;
      const n = last ? Math.round(Math.max(10, ((then.t1 - Math.max(last.t1, last.t2)) / 60) * 1.5)) : 30;
      lines.push(`  expect ${then.line} within ${Math.min(120, n)} candles`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Does the playbook find what was drawn, on the day it was drawn on? For each stage's mark, whether it was reached there. */
export function checkSketch(text: string, bars: ChartBar[], marks: readonly StrategyMark[], of?: { name: string; side?: "long" | "short" }): { ok: boolean; stages: { id: string; ok: boolean }[]; at?: number } {
  const { book, problems } = parsePlaybook(text);
  const s = of ? book.setups.find((x) => x.name === of.name && x.side === of.side) : book.setups[0];
  const order = [...marks].filter((k) => (isStage(k) || k.kind === "in") && k.line).sort((a, b) => a.t1 - b.t1);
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
    const want = k.of?.n ?? (rep ? Math.max(1, stage - 1) : ++stage);
    const [a, b] = [indexAt(bars, Math.min(k.t1, k.t2)) - 3, indexAt(bars, Math.max(k.t1, k.t2)) + 3];
    if (hits.some((h) => h.stage === want && h.at >= a && h.at <= b)) return { id: k.id, ok: true };
    // The whole was found, with this stage counted a little earlier than drawn: right, if it also holds where it is drawn.
    const c = s.stages[want - 1]?.cond;
    return { id: k.id, ok: done !== undefined && !!c && Array.from({ length: b - a + 1 }, (_, i) => a + i).some((j) => j > 0 && j < bars.length && m.holds(c, j, { ...NOTHING, after: a - 1, from: beganAt(m, a), give: s.stages[want - 1]!.give })) };
  });
  return { ok: done !== undefined, stages, ...(done !== undefined ? { at: bars[done]!.time } : {}) };
}

/** The same script, looked for as exactly or as loosely as said; what single stages say of themselves stays. */
export function withMatch(text: string, match: Match): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^\s*match /i.test(l));
  if (at >= 0) return lines.map((l, i) => (i === at ? `match ${match}` : l)).join("\n");
  const bands = lines.findIndex((l) => /^\s*bands /i.test(l));
  return [...lines.slice(0, bands + 1), `match ${match}`, ...lines.slice(bands + 1)].join("\n");
}
export const matchOf = (book: Pick<Playbook, "give">): Match | undefined => (Object.keys(MATCH) as Match[]).find((k) => MATCH[k] === book.give);

/** What a stage is about, in two or three words. */
function short(s: Setup["stages"][number]): string {
  const a = s.cond[0]![0]!.atom;
  const at = "at" in a ? levelText(a.at).replace(/ band$/, "") : "";
  switch (a.w) {
    case "touch":
    case "near":
      return `${at} touch`;
    case "walk":
      return `${at} walk`;
    case "bounce":
    case "turn":
      return `${at} bounce`;
    case "drift":
      return a.up ? "slow rise" : "slow pullback";
    case "retrace":
      return a.up ? "pullback" : "bounce";
    case "plateau":
      return "plateau";
    case "stay":
    case "hold":
      return `${at} hold`;
    case "retest":
      return `${at} retest`;
    case "reclaim":
      return `${at} ${a.up ? "reclaim" : "loss"}`;
    case "fail":
      return `failed ${at} break`;
    case "compare":
      return a.op === "crossesAbove" || a.op === "crossesBelow" ? `${levelText(a.b).replace(/ band$/, "")} cross` : atomText(a);
    default:
      return atomText(a);
  }
}
/** A name and what it is for, out of the playbook itself (0.35.0). */
export function nameOf(book: Playbook, on?: { symbol: string; day: string }): { name: string; description: string } | undefined {
  const s = book.setups[0];
  if (!s?.stages.length) return undefined;
  const parts = [...new Set((s.side && s.stages.length > 1 ? s.stages.slice(0, -1) : s.stages).map(short))];
  let name = "";
  for (const p of parts) if (`${name}, ${p}`.length <= 50) name += name ? `, ${p}` : p;
  name = `${name.charAt(0).toUpperCase()}${name.slice(1)}${s.side ? ` (${s.side})` : ""}`;
  const said = s.stages.map((x) => condText(x.cond));
  const last = said.pop()!;
  const stop = s.stop ? ("pattern" in s.stop ? `stop at the ${s.stop.since === "pullback" ? "pullback" : "pattern"}'s ${s.stop.pattern}` : `stop ${s.stop.v}${s.stop.unit === "atr" ? " ATR" : ""} away`) : "";
  const out = [...s.exits.map((e) => condText(e.cond)), ...(stop ? [stop] : [])].join("; ");
  const description = `${s.side ? (s.side === "long" ? "Buy" : "Short") : "Look"} when ${last}${said.length ? `, after ${said.join(", then ")}` : ""}.${out ? ` Out: ${out}.` : ""}${on ? ` Drawn on ${on.symbol}, ${on.day}.` : ""}`;
  return { name: name.slice(0, 60), description };
}
