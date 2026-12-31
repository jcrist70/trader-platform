/**
 * Looks for a playbook's setups on stored days (0.33.0): every time one was complete, what followed, and what was
 * different about the times it did what was expected.
 *
 * Three guards against fooling oneself, all shown with the result:
 *  - the same expectation from any other candle on the same side of the middle band: a pattern is only worth what it
 *    adds to that;
 *  - what goes with success is looked for on the earlier days only, and then checked on the later ones;
 *  - with so many things looked at, the best one looks good by luck alone. How good, is worked out by shuffling which
 *    times worked, and said.
 */
import type { PlaybookFindings } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import type { TestDay } from "../daytest.js";
import { condText, type Playbook, type Setup } from "./lang.js";
import { type Around, inHours, Market, Remembered, startsAt } from "./market.js";
import { sessionOpen, type Step, Tracker, warmupOfBook } from "./run.js";

const r2 = (x: number) => Math.round(x * 100) / 100;

/** What is measured at the moment a pattern is complete, with the line that would ask for it. */
export const FACTS: { label: string; get: (m: Market, j: number, from: number) => number; line: (above: boolean, v: number) => string; d: number }[] = [
  { label: "RSI 14", d: 0, get: (m, j) => m.value({ k: "rsi", n: 14 }, j), line: (a, v) => `rsi 14 ${a ? "above" : "below"} ${v}` },
  { label: "RSI 14, change over 5 candles", d: 0, get: (m, j) => m.value({ k: "rsi", n: 14, change: 5 }, j), line: (a, v) => `rsi 14 change 5 ${a ? "above" : "below"} ${v}` },
  { label: "Volume against normal", d: 1, get: (m, j) => m.value({ k: "volume" }, j) / m.normal("volume", j), line: (a, v) => `volume ${a ? "above" : "below"} ${v} x normal` },
  { label: "Band width against normal", d: 2, get: (m, j) => m.value({ k: "width" }, j) / m.normal("width", j), line: (a, v) => `band width ${a ? "above" : "below"} ${v} x normal` },
  { label: "Candle size (ATR) against normal", d: 2, get: (m, j) => m.atr(j) / m.normal("atr", j), line: (a, v) => `atr ${a ? "above" : "below"} ${v} x normal` },
  { label: "Distance from VWAP, in ATRs", d: 1, get: (m, j) => (m.bars[j]!.close - m.value({ k: "vwap" }, j)) / m.atr(j), line: (a, v) => `close ${a ? "above" : "below"} vwap ${v < 0 ? "-" : "+"} ${Math.abs(v)} atr` },
  { label: "Distance from the middle band, in ATRs", d: 1, get: (m, j) => (m.bars[j]!.close - m.band(j).middle) / m.atr(j), line: (a, v) => `close ${a ? "above" : "below"} middle ${v < 0 ? "-" : "+"} ${Math.abs(v)} atr` },
  { label: "EMA 9, change over 5 candles in ATRs", d: 2, get: (m, j) => m.value({ k: "ema", n: 9, change: 5 }, j) / m.atr(j), line: (a, v) => `ema 9 change 5 ${a ? "above" : "below"} ${v} atr` },
  { label: "EMA 20, change over 5 candles in ATRs", d: 2, get: (m, j) => m.value({ k: "ema", n: 20, change: 5 }, j) / m.atr(j), line: (a, v) => `ema 20 change 5 ${a ? "above" : "below"} ${v} atr` },
  { label: "EMA 100, change over 20 candles in ATRs", d: 2, get: (m, j) => m.value({ k: "ema", n: 100, change: 20 }, j) / m.atr(j), line: (a, v) => `ema 100 change 20 ${a ? "above" : "below"} ${v} atr` },
  { label: "Close, change over 10 candles in ATRs", d: 1, get: (m, j) => m.value({ k: "close", change: 10 }, j) / m.atr(j), line: (a, v) => `close change 10 ${a ? "above" : "below"} ${v} atr` },
  { label: "Time of day", d: 0, get: (m, j) => m.value({ k: "time" }, j), line: (a, v) => `time ${a ? "after" : "before"} ${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}` },
  { label: "Length of the pattern, in candles", d: 0, get: (_m, j, from) => j - from + 1, line: (a, v) => `pattern ${a ? "longer" : "shorter"} than ${v} candles` },
  { label: "Height of the pattern, in ATRs", d: 1, get: (m, j, from) => (m.value({ k: "pathigh" }, j, from) - m.value({ k: "patlow" }, j, from)) / m.atr(j), line: (a, v) => `pattern ${a ? "taller" : "lower"} than ${v} atr` },
];

interface Seen {
  day: string;
  steps: { stage: number; time: string; t: number }[];
  j: number;
  facts: number[];
  above: boolean;
  hit: boolean | null;
  after: number | null;
  best: number | null;
  worst: number | null;
}
/** Does what is expected come within so many candles after j? null: the day ended first. */
function follows(m: Market, s: Setup, j: number, from: number): { hit: boolean | null; after: number | null } {
  const e = s.expect!;
  const x: Around = { after: j, from, held: s.side === "short" ? -1 : 1, since: j + 1, last: null, past: () => false };
  for (let k = j + 1; k <= j + e.within; k++) {
    if (k >= m.bars.length) return { hit: null, after: null };
    if (m.holds(e.cond, k, x)) return { hit: true, after: k - j };
  }
  return { hit: false, after: null };
}

/** One day: every completion of every setup, and how often its expectation came true from any candle. */
export function findDay(book: Playbook, day: string, bars: ChartBar[]): { seen: Seen[][]; reached: number[][]; base: { hits: number; of: number }[][] } {
  const m = new Market(book.bands);
  const open = sessionOpen(bars);
  m.see(bars, open);
  const end = bars.findIndex((b) => startsAt(b.time) >= "16:00");
  const last = (end < 0 ? bars.length : end) - 1;
  m.start = Math.max(open, warmupOfBook(book) - 1);
  const mem = new Remembered(book.memory);
  const trackers = book.setups.map((s) => new Tracker(s));
  const seen: Seen[][] = book.setups.map(() => []);
  // [candles below the middle band, candles above it]
  const base = book.setups.map(() => [{ hits: 0, of: 0 }, { hits: 0, of: 0 }]);
  const past = (side?: string) => (name: string, n: number) => trackers.some((t) => t.s.name === name && t.s.side === side && t.pos >= n);
  for (let j = Math.max(open, warmupOfBook(book) - 1); j <= last; j++) {
    mem.step(m, j, 0, null);
    trackers.forEach((t) => t.step(m, j, { held: 0, last: null, past: past(t.s.side), mem }, true));
    // Only when it would get in (0.42.0), and against the candles of those hours: the open is not noon.
    if (!inHours(book, m.bars[j]!)) continue;
    trackers.forEach((t, n) => {
      const s = t.s;
      if (s.expect) {
        const f = follows(m, s, j, j);
        const b = base[n]![m.bars[j]!.close > m.band(j).middle ? 1 : 0]!;
        if (f.hit !== null) {
          b.of++;
          if (f.hit) b.hits++;
        }
      }
      if (!t.done) return;
      if (!s.only.every((o) => m.holds(o.cond, j, { after: t.at, from: t.from, starts: t.starts, give: book.give, held: 0, last: null, past: past(s.side), mem }))) {
        t.done = false;
        return;
      }
      const w = bars.slice(j + 1, Math.min(last, j + (s.expect?.within ?? 30)) + 1);
      const down = s.side === "short";
      const c = bars[j]!.close;
      const [hi, lo] = w.length ? [(Math.max(...w.map((b) => b.high)) - c) / m.atr(j), (Math.min(...w.map((b) => b.low)) - c) / m.atr(j)] : [null, null];
      seen[n]!.push({
        day,
        j,
        steps: t.steps.map((k: Step) => ({ stage: k.stage, time: startsAt(bars[k.at]!.time), t: bars[k.at]!.time })),
        facts: FACTS.map((f) => f.get(m, j, t.from)),
        above: m.bars[j]!.close > m.band(j).middle,
        ...(s.expect ? follows(m, s, j, t.from) : { hit: null, after: null }),
        best: hi === null ? null : r2(down ? -lo! : hi),
        worst: hi === null ? null : r2(down ? -hi : lo!),
      });
    });
  }
  return { seen, reached: trackers.map((t) => t.reached), base };
}

/** How well a number tells the two apart: 0.5 not at all, 1 fully; and which way. */
function auc(a: number[], b: number[]): number {
  const all = [...a.map((v) => ({ v, a: 1 })), ...b.map((v) => ({ v, a: 0 }))].sort((x, y) => x.v - y.v);
  let sum = 0;
  for (let i = 0; i < all.length; ) {
    let k = i;
    while (k < all.length && all[k]!.v === all[i]!.v) k++;
    const rank = (i + k + 1) / 2;
    for (let q = i; q < k; q++) if (all[q]!.a) sum += rank;
    i = k;
  }
  return (sum - (a.length * (a.length + 1)) / 2) / (a.length * b.length);
}
/** Wilson's 95% range of a share. */
function range(hits: number, of: number): [number, number] {
  if (!of) return [0, 1];
  const z = 1.96;
  const p = hits / of;
  const d = 1 + (z * z) / of;
  const c = p + (z * z) / (2 * of);
  const e = z * Math.sqrt((p * (1 - p)) / of + (z * z) / (4 * of * of));
  return [r2(Math.max(0, (c - e) / d)), r2(Math.min(1, (c + e) / d))];
}
const LEAST = 8;
function goesWith(all: Seen[], days: string[]): PlaybookFindings["setups"][number]["goesWith"] {
  const known = all.filter((x) => x.hit !== null);
  const cut = days[Math.ceil(days.length * 0.6) - 1] ?? "";
  const [early, later] = [known.filter((x) => x.day <= cut), known.filter((x) => x.day > cut)];
  const [w, l] = [early.filter((x) => x.hit), early.filter((x) => !x.hit)];
  if (w.length < LEAST || l.length < LEAST) return { looked: FACTS.length, luck: null, items: [], why: `On the earlier days it did what was expected ${w.length} time${w.length === 1 ? "" : "s"} and did not ${l.length} time${l.length === 1 ? "" : "s"}. At least ${LEAST} of each are needed before looking for what tells them apart.` };
  const use = FACTS.map((_f, n) => n).filter((n) => early.every((x) => Number.isFinite(x.facts[n])));
  const score = (won: boolean[]) => use.map((n) => auc(early.filter((_x, i) => won[i]).map((x) => x.facts[n]!), early.filter((_x, i) => !won[i]).map((x) => x.facts[n]!)));
  const real = score(early.map((x) => !!x.hit));
  // Seeded: the same days give the same answer.
  let a = 20261230;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const best: number[] = [];
  for (let k = 0; k < 300; k++) {
    const won = early.map((x) => !!x.hit);
    for (let i = won.length - 1; i > 0; i--) {
      const q = Math.floor(rnd() * (i + 1));
      [won[i], won[q]] = [won[q]!, won[i]!];
    }
    best.push(Math.max(...score(won).map((x) => Math.abs(x - 0.5) + 0.5)));
  }
  best.sort((x, y) => x - y);
  const luck = r2(best[Math.floor(best.length * 0.95)]!);
  const items = use
    .map((n, k) => {
      const f = FACTS[n]!;
      const above = real[k]! > 0.5;
      const vals = [...new Set(early.map((x) => x.facts[n]!))].sort((x, y) => x - y);
      // The cut that parts them best, with at least a quarter of the times on either side.
      let cutAt = vals[Math.floor(vals.length / 2)]!;
      let top = -1;
      const keeps = (x: Seen, v: number) => (above ? x.facts[n]! > v : x.facts[n]! < v);
      for (const raw of vals) {
        const v = Number(raw.toFixed(f.d));
        const kept = early.filter((x) => keeps(x, v));
        if (kept.length < early.length / 4 || kept.length > (early.length * 3) / 4) continue;
        const gain = kept.filter((x) => x.hit).length / w.length - kept.filter((x) => !x.hit).length / l.length;
        if (gain > top) [top, cutAt] = [gain, raw];
      }
      const v = Number(cutAt.toFixed(f.d));
      const count = (xs: Seen[]) => ({ hits: xs.filter((x) => x.hit).length, of: xs.length });
      return { label: f.label, line: f.line(above, v), score: r2(Math.abs(real[k]! - 0.5) + 0.5), early: { with: count(early.filter((x) => keeps(x, v))), without: count(early.filter((x) => !keeps(x, v))) }, later: { with: count(later.filter((x) => keeps(x, v))), without: count(later.filter((x) => !keeps(x, v))) } };
    })
    .sort((x, y) => y.score - x.score)
    .slice(0, 6);
  return { looked: use.length, luck, items };
}

export async function findSpec(book: Playbook, o: { symbol: string; days: TestDay[]; load: (d: TestDay) => Promise<ChartBar[] | undefined> }): Promise<PlaybookFindings> {
  const all: Seen[][] = book.setups.map(() => []);
  const reached = book.setups.map((s) => s.stages.map(() => 0));
  const base = book.setups.map(() => [{ hits: 0, of: 0 }, { hits: 0, of: 0 }]);
  const days: string[] = [];
  for (const d of [...o.days].sort((a, b) => a.day.localeCompare(b.day))) {
    const bars = (await o.load(d).catch(() => undefined)) ?? [];
    if (!bars.some((b) => startsAt(b.time) >= "09:30")) continue;
    days.push(d.day);
    const got = findDay(book, d.day, bars);
    got.seen.forEach((x, n) => all[n]!.push(...x));
    got.reached.forEach((x, n) => x.forEach((v, k) => (reached[n]![k]! += v)));
    got.base.forEach((x, n) => x.forEach((v, k) => ((base[n]![k]!.hits += v.hits), (base[n]![k]!.of += v.of))));
    await new Promise((r) => setTimeout(r, 0));
  }
  return {
    symbol: o.symbol,
    at: new Date().toISOString(),
    days: days.length,
    setups: book.setups.map((s, n) => {
      const seen = all[n]!;
      const known = seen.filter((x) => x.hit !== null);
      const hits = known.filter((x) => x.hit).length;
      // Which side of the middle it was mostly complete on: any candle there is what it is measured against.
      const side = seen.filter((x) => x.above).length * 2 >= seen.length ? 1 : 0;
      const b = base[n]![side]!;
      const said = s.expect ? `expect ${condText(s.expect.cond)} within ${s.expect.within} candles` : "";
      return {
        name: s.name,
        ...(s.side ? { side: s.side } : {}),
        funnel: s.stages.map((x, k) => ({ line: `${k + 1} ${condText(x.cond)}`, reached: reached[n]![k]! })),
        found: seen.length,
        times: seen.map((x) => ({ day: x.day, steps: x.steps, hit: x.hit, after: x.after, best: x.best, worst: x.worst })),
        ...(s.expect ? { expect: { line: said, hits, of: known.length, range: range(hits, known.length), base: { hits: b.hits, of: b.of, side: side ? ("above" as const) : ("below" as const) } } } : {}),
        goesWith: s.expect ? goesWith(seen, days) : { looked: 0, luck: null, items: [], why: "Say what you expect after it, and it is looked for: expect touch lower band within 30 candles." },
      };
    }),
  };
}
