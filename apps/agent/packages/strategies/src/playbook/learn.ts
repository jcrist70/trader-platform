/**
 * Examples into a strategy (0.40.0, ADR-0034): times a person says *yes, this is it* or *no, this is not*, on the days
 * they were on. What was true at the yeses is counted against the noes and against every other candle of those days: a
 * thing that was so at all four entries means little if it was so all day. The script is put together from what tells
 * them apart, run on the same days, and what it finds, misses and adds is said beside it.
 *
 * With so many things looked at, the best looks good by luck. How good, is worked out from entries put at random on the
 * same days, as Find does (find.ts), and shown. A few examples of one morning show what to look for, not that it works.
 */
import type { ChartBar } from "@ta/shared";
import { FACTS } from "./find.js";
import { type Cond, condition, type Match, MATCHES, parsePlaybook, type Playbook, type Setup } from "./lang.js";
import { makes } from "../daytest.js";
import { type Around, inHours, Market, NOTHING, Remembered, startsAt } from "./market.js";
import { allReadings, indexAt, readMark } from "./read.js";
import { sessionOpen, Tracker, warmupOfBook } from "./run.js";
import { type DrawnTrade, tradesOn } from "./trade.js";

export interface Example {
  id: string;
  symbol: string;
  day: string;
  side: "long" | "short";
  /** Unix seconds of the fills, or of the candles that were picked. */
  in: number;
  out?: number | undefined;
  is: "yes" | "no";
}
export type Days = ReadonlyMap<string, ChartBar[]>;
export const dayKey = (e: { symbol: string; day: string }) => `${e.symbol} ${e.day}`;

/** A fill this many candles from the script's is the same time. */
const NEAR = 2;
interface Day {
  bars: ChartBar[];
  m: Market;
  open: number;
}
const markets = new WeakMap<ChartBar[], Map<string, Day>>();
function dayOf(bars: ChartBar[], bands = { period: 20, mult: 2 }): Day {
  const had = markets.get(bars) ?? new Map<string, Day>();
  markets.set(bars, had);
  const k = `${bands.period} ${bands.mult}`;
  let d = had.get(k);
  if (!d) {
    const open = sessionOpen(bars);
    d = { bars, open, m: new Market(bands).see(bars, open) };
    had.set(k, d);
  }
  return d;
}

/** The candles on which a setup says to get in, on one day: every time, whatever was held. */
export function timesOf(book: Playbook, bars: ChartBar[]): { side: "long" | "short"; setup: Setup; j: number }[] {
  const { m, open } = dayOf(bars, book.bands);
  m.start = Math.max(open, warmupOfBook(book) - 1);
  const mem = new Remembered(book.memory);
  const all = book.setups.filter((s) => s.side).map((s) => new Tracker(s));
  const out: { side: "long" | "short"; setup: Setup; j: number }[] = [];
  const past = (side?: string) => (name: string, n: number) => all.some((t) => t.s.name === name && t.s.side === side && t.pos >= n);
  for (let j = m.start; j < bars.length; j++) {
    mem.step(m, j, 0, null);
    for (const t of all) t.step(m, j, { held: 0, last: null, past: past(t.s.side), mem }, true);
    for (const t of all) {
      if (!t.done) continue;
      if (!inHours(book, bars[j]!)) continue;
      if (t.s.only.every((o) => m.holds(o.cond, j, { after: t.at, from: t.from, starts: t.starts, give: book.give, held: 0, last: null, past: past(t.s.side), mem }))) out.push({ side: t.s.side!, setup: t.s, j });
      else t.done = false;
    }
  }
  return out;
}

export interface Checked {
  /** For each example whose day is there: whether the script gets in within two candles of it, and what it makes there. */
  each: { id: string; found: boolean; trade?: Pick<DrawnTrade, "entry" | "exit" | "pl"> & { in: number; out: number } }[];
  /** How often it would get in elsewhere on those days, times close together counted once. */
  others: number;
  days: number;
  /** The person's own trades that were yes, in and out when they were, each a candle later at the recorded bid and ask: what a script that knew when could have made. */
  later?: { pl: number; n: number };
}
/**
 * Which way in belongs to which example: one entry is one example, so that a script which gets in once is not said to find
 * two trades that were two candles apart (0.41.0). As many as can be, and then the nearest. Fills in one candle are one.
 */
function paired(at: number[], fills: number[]): Map<number, number> {
  const want = [...new Set(at)].sort((a, b) => a - b);
  const have = [...new Set(fills)].sort((a, b) => a - b);
  // best[i][k]: from the i-th wanted and the k-th there on.
  const best = Array.from({ length: want.length + 1 }, () => new Float64Array(have.length + 1));
  const both = (i: number, k: number) => { const d = Math.abs(want[i]! - have[k]!); return d <= NEAR ? 100 - d + best[i + 1]![k + 1]! : -1; };
  for (let i = want.length - 1; i >= 0; i--) for (let k = have.length - 1; k >= 0; k--) best[i]![k] = Math.max(best[i + 1]![k]!, best[i]![k + 1]!, both(i, k));
  const out = new Map<number, number>();
  for (let i = 0, k = 0; i < want.length && k < have.length; ) {
    if (both(i, k) === best[i]![k]) out.set(want[i++]!, have[k++]!);
    else if (best[i]![k + 1] === best[i]![k]) k++;
    else i++;
  }
  return out;
}

/** What a script does with the examples; with a size, what it makes there too. */
export function checkExamples(text: string, days: Days, examples: readonly Example[], o?: { qty: number; cost?: number }): Checked | undefined {
  const { book, problems } = parsePlaybook(text);
  if (problems.length) return undefined;
  const each: Checked["each"] = [];
  let others = 0;
  const later = { pl: 0, n: 0 };
  const keys = [...new Set(examples.map(dayKey))].filter((k) => days.get(k)?.length);
  for (const k of keys) {
    const bars = days.get(k)!;
    const own = examples.filter((e) => dayKey(e) === k);
    // What stays so for candles on end is one way in, on the first of them.
    const all = timesOf(book, bars);
    const times = all.filter((t) => !all.some((x) => x.setup === t.setup && x.j === t.j - 1));
    const at = own.map((e) => ({ e, i: indexAt(bars, e.in) }));
    for (const { e, i } of at) {
      const [a, b] = [bars[i + 1], e.out === undefined ? undefined : (bars[indexAt(bars, e.out) + 1] ?? undefined)];
      if (!o || e.is !== "yes" || !a || !b || a.ask === undefined || b.ask === undefined) continue;
      later.pl += makes(e.side, a, b, 0) * o.qty;
      later.n++;
    }
    const pairs = { long: new Map<number, number>(), short: new Map<number, number>() };
    for (const side of ["long", "short"] as const) pairs[side] = paired(at.filter((x) => x.e.side === side).map((x) => x.i), times.filter((t) => t.side === side).map((t) => t.j + 1));
    const trades = o ? tradesOn(text, o.qty, bars, o.cost) : [];
    for (const { e, i } of at) {
      const fill = pairs[e.side].get(i);
      const t = fill === undefined ? undefined : trades.find((x) => x.side === e.side && x.in === fill);
      each.push({ id: e.id, found: fill !== undefined, ...(t ? { trade: { in: bars[t.in]!.time, out: bars[Math.min(t.out, bars.length - 1)]!.time, entry: t.entry, exit: t.exit, pl: t.pl } } : {}) });
    }
    let last = -99;
    for (const t of times) {
      if (at.some(({ e, i }) => t.side === e.side && Math.abs(t.j + 1 - i) <= NEAR)) continue;
      if (t.j - last > 3) others++;
      last = t.j;
    }
  }
  return { each, others, days: keys.length, ...(later.n ? { later: { pl: Math.round(later.pl * 100) / 100, n: later.n } } : {}) };
}

export interface Share {
  side: "long" | "short";
  /** The line that would ask for it. */
  line: string;
  /** Of the yeses and of the noes, how many had it; and how often any candle of those days did, 0 to 1. */
  yes: number;
  no: number;
  any: number;
  /** How far it tells them apart, and whether that is more than luck reaches. */
  tells: number;
  beyondLuck: boolean;
}
export interface Learned {
  text: string;
  checked: Checked;
  /** What the yeses share, the most telling first. */
  shares: Share[];
  /** How many things were looked at. */
  looked: number;
  /** Sides that had too few to learn from. */
  why?: string;
}

const log2 = Math.log2;
/** How much better a thing fits the yeses than any candle, in bits; less for what the noes have too. */
function tells(yes: number, ofYes: number, no: number, ofNo: number, any: number): number {
  const b = Math.min(0.98, Math.max(0.004, any));
  const q = Math.min(0.99, (yes + 0.25) / (ofYes + 0.5));
  if (q <= b) return 0;
  const k = q * log2(q / b) + (1 - q) * log2((1 - q) / (1 - b));
  return Math.max(0, ofYes * k - 1.5 * no * (ofNo ? 1 : 0));
}

interface Told {
  line: string;
  /** Candle by candle, for each day. */
  at: Map<string, Uint8Array>;
  any: number;
  /** A number that was fitted to the yeses: it always holds there, so it has to tell more. */
  fitted?: boolean;
  /** A way of saying what one of them was, not a word from the list: luck was not worked out for it. */
  own?: boolean;
}

/** Everything that can be asked of a candle, on those days, from the lists. */
function vocabulary(): string[] {
  const bars: ChartBar[] = Array.from({ length: 40 }, (_, i) => ({ symbol: "X", time: 1_700_000_000 + i * 60, open: 10, high: 10.1, low: 9.9, close: 10 + (i % 3) / 100, volume: 100 }) as ChartBar);
  const m = new Market({ period: 20, mult: 2 }).see(bars, 0);
  const lines = allReadings(m, { kind: "in", side: "long", t1: bars[30]!.time, p1: 10, t2: bars[30]!.time, p2: 10 }).flatMap((g) => g.items.map((x) => x.line));
  const both = (f: (s: string) => string) => ["above", "below"].map(f);
  return [
    ...new Set([
      ...lines,
      "touch upper band",
      "touch lower band",
      ...["middle", "vwap", "ema 9", "ema 20", "ema 100", "opening price", "yesterday's close"].flatMap((l) => both((s) => `close ${s} ${l}`)),
      ...["middle", "vwap", "ema 9", "ema 20"].flatMap((l) => both((s) => `close crosses ${s} ${l}`)),
      ...both((s) => `ema 9 ${s} ema 20`),
      ...both((s) => `ema 20 ${s} ema 100`),
      ...["ema 9", "ema 20", "vwap", "middle"].flatMap((l) => [`${l} rising`, `${l} falling`]),
      ...["vwap", "ema 9", "middle"].flatMap((l) => both((s) => `hold ${s} ${l} for 5 candles`)),
      "macd 12 26 9 histogram above 0",
      "macd 12 26 9 histogram below 0",
      "macd 12 26 9 line crosses above macd 12 26 9 signal",
      "macd 12 26 9 line crosses below macd 12 26 9 signal",
      "green candle",
      "red candle",
    ]),
  ].filter((l) => {
    try {
      condition(l);
      return true;
    } catch {
      return false;
    }
  });
}
let WORDS: string[] | undefined;

const around = (j: number): Around => ({ ...NOTHING, after: j - 1, from: Math.max(0, j - 30) });
/** Where a line is true on a day, asked once. */
const kept = new WeakMap<ChartBar[], Map<string, Uint8Array>>();
function where(bars: ChartBar[], line: string, cond?: Cond): Uint8Array {
  const had = kept.get(bars) ?? new Map<string, Uint8Array>();
  kept.set(bars, had);
  let v = had.get(line);
  if (!v) {
    const { m, open } = dayOf(bars);
    const c = cond ?? condition(line);
    v = new Uint8Array(bars.length);
    for (let j = Math.max(1, open); j < bars.length; j++) v[j] = m.holds(c, j, around(j)) ? 1 : 0;
    had.set(line, v);
  }
  return v;
}

/** The candles a decision could have been made on, for a fill on candle i. */
const decided = (i: number, open: number, n: number) => [i - 1, i, i - 2].filter((j) => j >= open && j < n);

export function learn(days: Days, examples: readonly Example[], o: { match?: Match; seed?: number } = {}): Learned | undefined {
  WORDS ??= vocabulary();
  const there = examples.filter((e) => {
    const bars = days.get(dayKey(e));
    return !!bars?.length && indexAt(bars, e.in) >= dayOf(bars).open;
  });
  const keys = [...new Set(there.map(dayKey))];
  const parts: string[] = [];
  const shares: Share[] = [];
  const why: string[] = [];
  let looked = 0;
  for (const side of ["long", "short"] as const) {
    const yes = there.filter((e) => e.side === side && e.is === "yes");
    const no = there.filter((e) => e.side === side && e.is === "no");
    if (!yes.length) {
      if (no.length) why.push(`${no.length} ${side} "no" and not one yes: nothing to look for on that side`);
      continue;
    }
    const spots = (list: Example[]) => list.map((e) => { const bars = days.get(dayKey(e))!; return { e, k: dayKey(e), bars, i: indexAt(bars, e.in), js: decided(indexAt(bars, e.in), dayOf(bars).open, bars.length) }; });
    const [Y, N] = [spots(yes), spots(no)];
    // Two fills at one time are one time: they do not count twice for what was there.
    // Against the candles they were there for: from a little before their first example of a day to a little after the
    // last. Against the whole day, "before 10:00" would explain a morning's trades best, and say nothing.
    const span = keys.map((k) => {
      const bars = days.get(k)!;
      const { open } = dayOf(bars);
      const at = there.filter((e) => dayKey(e) === k).flatMap((e) => [indexAt(bars, e.in), ...(e.out === undefined ? [] : [indexAt(bars, e.out)])]);
      return { k, bars, open: Math.max(open, Math.min(...at) - 20), end: Math.min(bars.length, Math.max(...at) + 21) };
    });
    const total = span.reduce((n, d) => n + d.end - d.open, 0);
    const told = (line: string, at: Map<string, Uint8Array>, more: Partial<Told> = {}): Told => {
      // As often as an example is given the benefit of its three candles, so is any other candle.
      let n = 0;
      for (const d of span) {
        const v = at.get(d.k)!;
        for (let j = d.open; j < d.end; j++) if (v[j] || v[j - 1] || v[j - 2]) n++;
      }
      return { line, at, any: n / Math.max(1, total), ...more };
    };
    const of = (line: string, more: Partial<Told> = {}): Told => told(line, new Map(span.map((d) => [d.k, where(d.bars, line)])), more);
    const hits = (t: Told, list: typeof Y) => list.filter((y) => y.js.some((j) => t.at.get(y.k)![j])).length;
    const score = (t: Told) => tells(hits(t, Y), Y.length, hits(t, N), N.length, t.any) - (t.fitted ? 2 : 0);

    const words = WORDS.map((l) => of(l));
    const own = [...new Set(Y.flatMap((y) => y.js.slice(0, 2).flatMap((j) => readMark(dayOf(y.bars).m, { kind: "in", side, t1: y.bars[j]!.time, p1: y.bars[j]!.close, t2: y.bars[j]!.time, p2: y.bars[j]!.close }).map((r) => r.line))))].filter((l) => !WORDS!.includes(l) && !/^repeat /.test(l)).map((l) => of(l, { own: true }));
    // Numbers: from the least to the most of the yeses, whichever side of that leaves out more of the day.
    const values = FACTS.filter((f) => !/pattern|time of day/i.test(f.label)).map((f) => ({ f, at: new Map(span.map((d) => { const { m } = dayOf(d.bars); return [d.k, Float64Array.from(d.bars, (_b, j) => (j < d.open ? NaN : f.get(m, j, j)))] as const; })) }));
    const fit = (list: { k: string; j: number }[]): Told[] =>
      list.length < 2
        ? []
        : values.flatMap(({ f, at }) => {
            const v = list.map((y) => at.get(y.k)![y.j]!).filter(Number.isFinite);
            if (v.length < list.length) return [];
            const p = 10 ** f.d;
            return ([true, false] as const).map((above) => {
              const edge = above ? Math.floor(Math.min(...v) * p) / p : Math.ceil(Math.max(...v) * p) / p;
              return told(f.line(above, edge), new Map([...at].map(([k, a]) => [k, Uint8Array.from(a, (x) => (above ? x >= edge : x <= edge) ? 1 : 0)])), { fitted: true });
            });
          });
    const facts = fit(Y.filter((y) => y.js.length).map((y) => ({ k: y.k, j: y.js[0]! })));
    const all = [...words, ...own, ...facts];
    looked += all.length;

    // Luck: as many entries at random on the same days, and the best that is found for those.
    let seed = o.seed ?? 11;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const lucky: number[] = [];
    for (let r = 0; r < 40; r++) {
      const at = Y.map(() => {
        const d = span[Math.floor(random() * span.length)]!;
        return { k: d.k, j: d.open + 2 + Math.floor(random() * Math.max(1, d.end - d.open - 2)) };
      });
      const hit = (t: Told) => at.filter((y) => [y.j, y.j - 1, y.j - 2].some((j) => t.at.get(y.k)![j])).length;
      lucky.push(Math.max(...[...words, ...fit(at)].map((t) => tells(hit(t), at.length, 0, 0, t.any) - (t.fitted ? 2 : 0))));
    }
    const luck = lucky.sort((a, b) => a - b)[Math.floor(lucky.length * 0.95)] ?? 0;
    const ranked = all.map((t) => ({ t, s: score(t) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
    // Shared: by at least half of them, and by more than one if there are more.
    const least = Math.max(Math.min(2, Y.length), Math.ceil(Y.length / 2));
    shares.push(...ranked.filter(({ t }) => hits(t, Y) >= least).slice(0, 14).map(({ t, s }) => ({ side, line: t.line, yes: hits(t, Y), no: hits(t, N), any: Math.round(t.any * 100) / 100, tells: Math.round(s * 10) / 10, beyondLuck: !t.own && s > luck })));

    // One thing to get in on, and what else must be so. A thing that is so for long is no moment to get in.
    const both = (a: Map<string, Uint8Array>, b: Map<string, Uint8Array>) => new Map([...a].map(([k, v]) => { const w = b.get(k)!; return [k, v.map((x, j) => x & w[j]!)] as const; }));
    const worth = (at: Map<string, Uint8Array>, parts: number, fitted: number) => {
      // One entry is one example here too.
      const found = (list: typeof Y) => {
        const used = new Map<string, string>();
        return [...list].sort((a, b) => a.i - b.i).filter((y) => [...y.js].sort((a, b) => a - b).some((j) => at.get(y.k)![j] && !at.get(y.k)![j - 1] && (used.get(`${y.k} ${j}`) ?? `${y.i}`) === `${y.i}` && used.set(`${y.k} ${j}`, `${y.i}`))).length;
      };
      let others = 0;
      for (const d of span) {
        const v = at.get(d.k)!;
        let last = -99;
        for (let j = d.open; j < d.end; j++) {
          if (!v[j] || v[j - 1]) continue;
          if (![...Y, ...N].some((y) => y.k === d.k && y.js.includes(j)) && j - last > 3) others++;
          last = j;
        }
      }
      return 3 * found(Y) - 2.5 * found(N) - 1.1 * log2(1 + others / span.length) - 0.5 * parts - 0.4 * fitted;
    };
    const starts = ranked.filter(({ t }) => !t.fitted && t.any < 0.5).slice(0, 14);
    const joins = ranked.filter(({ t }) => hits(t, Y) >= Math.ceil(Y.length * 0.6)).slice(0, 40);
    let best: { start: Told; with: Told[]; w: number } | undefined;
    for (const { t: start } of starts) {
      let now = { at: start.at, with: [] as Told[], w: worth(start.at, 0, 0) };
      for (let n = 0; n < 2; n++) {
        let next: typeof now | undefined;
        for (const { t } of joins) {
          if (t === start || now.with.includes(t)) continue;
          const at = both(now.at, t.at);
          const w = worth(at, n + 1, [...now.with, t].filter((x) => x.fitted).length);
          if (w > now.w + 0.3 && (!next || w > next.w)) next = { at, with: [...now.with, t], w };
        }
        if (!next) break;
        now = next;
      }
      if (!best || now.w > best.w) best = { start, with: now.with, w: now.w };
    }
    if (!best) {
      why.push(`the ${side} examples have nothing in common that other candles do not have too`);
      continue;
    }

    // The way out: what first came where they got out, for as many as can be; else after as long as they held.
    const outs = Y.flatMap((y) => (y.e.out === undefined ? [] : [{ ...y, o: Math.max(y.i, indexAt(y.bars, y.e.out)) }]));
    let exit = "";
    if (outs.length) {
      const lines = [...new Set(outs.flatMap((y) => [y.o - 1, y.o].filter((j) => j >= y.i).flatMap((j) => { const k = { kind: "out" as const, side, t1: y.bars[j]!.time, p1: y.bars[j]!.close, t2: y.bars[j]!.time, p2: y.bars[j]!.close }; const m = dayOf(y.bars).m; return [...readMark(m, k).map((r) => r.line), ...allReadings(m, k).flatMap((g) => g.items.filter((x) => x.here).map((x) => x.line))]; })))].filter((l) => !/^repeat /.test(l));
      const holds = outs.map((y) => Math.max(1, y.o - y.i)).sort((a, b) => a - b);
      const mid = holds[holds.length >> 1]!;
      const rate = (line: string) => {
        const c = condition(line);
        let n = 0;
        // So already when they got in, it would have them out again at once.
        if (outs.filter((y) => dayOf(y.bars).m.holds(c, Math.max(1, y.i - 1), around(Math.max(1, y.i - 1)))).length * 3 > outs.length) return 0;
        for (const y of outs) {
          const { m } = dayOf(y.bars);
          const x: Around = { ...NOTHING, after: y.i - 1, from: y.i - 1, held: side === "long" ? 1 : -1, since: y.i };
          let first = -1;
          for (let j = y.i; j <= y.o + 3 && j < y.bars.length && first < 0; j++) if (m.holds(c, j, x)) first = j;
          if (first >= 0 && Math.abs(first + 1 - y.o) <= 3) n++;
        }
        return n;
      };
      const by = lines.map((line) => ({ line, n: rate(line) })).sort((a, b) => b.n - a.n)[0];
      const timed = `held for ${mid} candles`;
      exit = by && by.n > rate(timed) && by.n >= outs.length * 0.6 ? by.line : timed;
    }
    // A stop that would have let every one of the yeses stay until they got out.
    const worst = Math.max(0.5, ...outs.map((y) => {
      const { m } = dayOf(y.bars);
      const entry = y.bars[y.i]!.open;
      const w = y.bars.slice(y.i, y.o + 1);
      return (side === "long" ? entry - Math.min(...w.map((b) => b.low)) : Math.max(...w.map((b) => b.high)) - entry) / m.atr(Math.max(1, y.i - 1));
    }));
    const stop = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n >= worst * 1.1) ?? 12;
    const long = outs.map((y) => y.o - y.i).sort((a, b) => a - b).at(-1);
    parts.push(
      [
        `setup ${side === "long" ? "buy" : "sell short"}, ${side}`,
        `  1 ${best.start.line}`,
        ...best.with.map((t) => `  only if ${t.line}`),
        `  stop ${stop} atr`,
        ...(exit ? [`  exit if ${exit}`] : []),
        ...(exit && !/^held/.test(exit) ? [`  expect ${exit} within ${Math.max(10, Math.min(120, Math.round((long ?? 20) * 1.5)))} candles`] : []),
      ].join("\n"),
    );
  }
  if (!parts.length) return undefined;
  // As exactly as it was counted; looser only when that finds more of the yeses and not much else.
  // In the hours they were made in, to the half hour: what a person did from the open to ten says nothing of noon, when
  // the same words come up far more often and lead to far less. Theirs to widen.
  const mins = there.filter((e) => e.is === "yes").map((e) => { const [h, m] = startsAt(e.in).split(":").map(Number) as [number, number]; return h * 60 + m; });
  const hm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  const hours = `entries ${hm(Math.max(570, Math.floor(Math.min(...mins) / 30) * 30))} to ${hm(Math.min(950, (Math.floor(Math.max(...mins) / 30) + 1) * 30))}`;
  const written = (match: Match) => `bands 20 2\nmatch ${match}\n${hours}\nflat at 15:55\n\n${parts.join("\n\n")}\n`;
  const value = (c: Checked) => c.each.reduce((n, x) => n + (x.found ? (there.find((e) => e.id === x.id)!.is === "yes" ? 3 : -2.5) : 0), 0) - 1.1 * log2(1 + c.others / Math.max(1, c.days));
  const ways = (o.match ? [o.match] : MATCHES.slice(0, 3)).map((match) => { const text = written(match); return { text, c: checkExamples(text, days, there)! }; });
  const pick = ways.reduce((a, b) => (value(b.c) > value(a.c) + 0.5 ? b : a));
  return { text: pick.text, checked: pick.c, shares: shares.sort((a, b) => b.tells - a.tells), looked, ...(why.length ? { why: why.join("; ") } : {}) };
}
