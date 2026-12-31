/**
 * The drawing and the script are one thing (0.37.0, ADR-0031). `drawBook` puts a playbook on a day's chart: every line that
 * has a place there gets a mark, where the script itself finds it; what a person drew for a line that is still there stays
 * as they drew it. `scriptAfter` is the way back: a mark that was changed, added or taken away changes its line, and no
 * other.
 */
import type { StrategyMark } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { type Cond, condition, condText, type Level, LINE, lineKind, type Match, parsePlaybook, type Playbook, renumber, type Setup, turned } from "./lang.js";
import { Market, NOTHING, Remembered } from "./market.js";
import { checkSketch, indexAt } from "./read.js";
import { length, sessionOpen, Tracker, warmupOfBook } from "./run.js";
import { tradesOn } from "./trade.js";

type Of = NonNullable<StrategyMark["of"]>;
interface Item {
  of: Of;
  line: string;
  match?: Match;
  cond: Cond;
  kind: "stage" | "in" | "out" | "expect";
}
const canon = (line: string): string => {
  try {
    return condText(condition(line.replace(/^(exactly|closely|loosely|very loosely) /, "")));
  } catch {
    return line;
  }
};
const key = (o: Of) => `${o.setup}|${o.side ?? ""}|${o.part}|${o.n}`;
const kindOf = (k: StrategyMark) => (k.kind === "in" || k.kind === "out" || k.kind === "expect" ? k.kind : "stage");
/** Always the same for the same line, so that drawing it again changes nothing. */
const idFor = (o: Of) => {
  let h = 7;
  for (const c of key(o)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `a${h.toString(36)}`.slice(0, 10);
};
/**
 * Sold because of the very thing that opens the other side: with "turn round" that is one moment and one order, so it is
 * one mark. The setups that are left at the way in of `s`, and by which of their ways out.
 */
const turnsAt = (book: Playbook, s: Setup): { setup: Setup; n: number }[] => {
  if (!book.flip || !s.side || s.stages.length !== 1) return [];
  const line = condText(s.stages[0]!.cond);
  return book.setups.filter((o) => o.side && o.side !== s.side).flatMap((o) => o.exits.flatMap((e, i) => (condText(e.cond) === line ? [{ setup: o, n: i + 1 }] : [])));
};
const itemsOf = (book: Playbook): Item[] => {
  const together = new Set(book.setups.flatMap((s) => turnsAt(book, s).map((x) => `${x.setup.name}|${x.setup.side}|${x.n}`)));
  return book.setups.flatMap((s) => {
    const of = (part: Of["part"], n: number): Of => ({ setup: s.name, ...(s.side ? { side: s.side } : {}), part, n });
    const outs = s.exits.map((e) => condText(e.cond));
    return [
      ...s.stages.map((x, i): Item => ({ of: of("stage", i + 1), line: condText(x.cond), ...(x.how ? { match: x.how } : {}), cond: x.cond, kind: s.side && i === s.stages.length - 1 ? "in" : "stage" })),
      ...s.exits.map((e, i): Item => ({ of: of("exit", i + 1), line: outs[i]!, cond: e.cond, kind: "out" })).filter((_x, i) => !together.has(`${s.name}|${s.side}|${i + 1}`)),
      // Said twice, drawn once.
      ...(s.expect && !outs.includes(condText(s.expect.cond)) ? [{ of: of("expect", 1), line: condText(s.expect.cond), cond: s.expect.cond, kind: "expect" as const }] : []),
    ];
  });
};

interface Place {
  from: number;
  at: number;
}
/** Every time a setup was complete on the day, whatever was held: where each of its stages was. */
function completions(book: Playbook, s: Setup, m: Market): Place[][] {
  const t = new Tracker(s);
  const mem = new Remembered(book.memory);
  const out: Place[][] = [];
  for (let j = m.start; j < m.bars.length; j++) {
    mem.step(m, j, 0, null);
    t.step(m, j, { held: 0, last: null, past: () => false, mem }, true);
    if (t.done) out.push(s.stages.map((x, i) => t.steps.find((k) => k.stage === i + 1)).map((k, i) => ({ from: Math.max(0, k!.at - length(s.stages[i]!.cond) + 1), at: k!.at })));
  }
  return out;
}

/** Got in on candle `at`: the first way out that comes after it. */
function outAfter(s: Setup, m: Market, at: number): { n: number; at: number } {
  if (s.side) for (let j = at + 1; j < m.bars.length; j++) for (const [i, e] of s.exits.entries()) if (m.holds(e.cond, j, { ...NOTHING, after: at, from: at, held: s.side === "long" ? 1 : -1, since: at + 1 })) return { n: i + 1, at: j };
  return { n: 0, at: 0 };
}

export interface Drawn {
  marks: StrategyMark[];
  /** Whether anything of the script happens on this day. */
  found: boolean;
  /** Lines with no place on this day, or in the trade that is drawn. */
  missing: { setup: string; line: string; kind: Item["kind"] }[];
  /** Ways in that also end what is held the other way: "sell, and short". */
  turns: string[];
  /** One setup leads into the next on this day, or none is meant to. */
  flows: boolean;
}
export function drawBook(text: string, bars: ChartBar[], old: readonly StrategyMark[]): Drawn | undefined {
  const { book, problems } = parsePlaybook(text);
  if (problems.length || !bars.length) return undefined;
  const m = new Market(book.bands).see(bars, sessionOpen(bars));
  m.start = Math.max(m.open, warmupOfBook(book) - 1);
  const items = itemsOf(book);
  // Near what a person drew for this script. Marks of an earlier idea, whose lines are gone, say nothing about where to look.
  const lines = new Set(items.map((i) => i.line));
  const hand = old.filter((k) => !k.auto && k.line && lines.has(canon(k.line)));
  const near = hand.length ? [...hand.map((k) => indexAt(bars, k.t1))].sort((a, b) => a - b)[hand.length >> 1]! : undefined;
  const places = new Map<string, Place>();
  const put = (s: Setup, part: Of["part"], n: number, p: Place) => places.set(key({ setup: s.name, ...(s.side ? { side: s.side } : {}), part, n }), p);

  // The trades of the day, one after the other: the stretch in which most of the setups take their turn.
  const trades = tradesOn(text, 100, bars).filter((t) => t.by);
  const named = (t: (typeof trades)[number]) => `${t.by!.setup}|${t.by!.side}`;
  const kinds = new Set(trades.map(named)).size;
  // One that leads into the next, "sell, and short", is told from its beginning: the buy, then the short it turns into,
  // then the cover. In 0.37.0 the short and its cover could stand before the buy of the next time, hours later.
  const into = new Set(book.setups.flatMap((s) => turnsAt(book, s).map((x) => `${x.setup.name}|${x.setup.side}>${s.name}|${s.side}`)));
  const first = book.setups[0] && `${book.setups[0].name}|${book.setups[0].side}`;
  let best = 0;
  let top = -Infinity;
  let flows = false;
  trades.forEach((t, k) => {
    const run = trades.slice(k, k + kinds);
    const many = new Set(run.map(named)).size;
    const leads = run.some((x, i) => i > 0 && run[i - 1]!.out === x.in && into.has(`${named(run[i - 1]!)}>${named(x)}`));
    const score = many * 10_000 + (leads ? 4000 : 0) + (named(t) === first ? 2000 : 0) - (near === undefined ? k * 10 : Math.abs(t.in - near));
    if (score > top) [top, best, flows] = [score, k, leads];
  });
  const done = new Set<string>();
  for (const t of trades.slice(best, best + kinds)) {
    const s = book.setups.find((x) => x.name === t.by!.setup && x.side === t.by!.side);
    if (!s || done.has(named(t))) continue;
    done.add(named(t));
    for (const k of t.by!.steps) put(s, "stage", k.stage, { from: k.from, at: k.at });
    const out = s.exits.findIndex((e) => condText(e.cond) === t.exitWhy);
    if (out >= 0) put(s, "exit", out + 1, { from: t.out - 1, at: t.out - 1 });
  }
  for (const s of book.setups) {
    if (done.has(`${s.name}|${s.side}`)) continue;
    // Not traded that day: where it was complete all the same.
    const all = completions(book, s, m);
    const one = near === undefined ? all[0] : [...all].sort((a, b) => Math.abs(a[0]!.at - near) - Math.abs(b[0]!.at - near))[0];
    one?.forEach((p, i) => put(s, "stage", i + 1, p));
    const out = one && outAfter(s, m, one.at(-1)!.at);
    if (out?.n) put(s, "exit", out.n, { from: out.at, at: out.at });
  }

  const price = (c: Cond, j: number): number => {
    const a = c[0]![0]!.atom;
    const inner = a.w === "lasting" ? a.a : a;
    const l: Level | undefined = "at" in inner ? inner.at : inner.w === "compare" && LINE.has(inner.b.k) && inner.b.k !== "num" ? inner.b : inner.w === "apart" && LINE.has(inner.b.k) ? inner.b : undefined;
    const v = l && !l.since && !l.k.startsWith("pat") && !l.k.startsWith("pull") ? m.value(l, j) : NaN;
    return Number((Number.isFinite(v) ? v : bars[j]!.close).toFixed(4));
  };
  const shape = (i: Item, p: Place): Pick<StrategyMark, "kind" | "t1" | "p1" | "t2" | "p2"> => {
    const n = p.at - p.from + 1;
    const w = bars.slice(p.from, p.at + 1);
    const t = (j: number) => bars[j]!.time;
    const a = i.cond[0]![0]!.atom;
    if (i.kind === "stage" && n >= 3 && (a.w === "plateau" || a.w === "stay")) return { kind: "area", t1: t(p.from), p1: Math.max(...w.map((b) => b.high)), t2: t(p.at), p2: Math.min(...w.map((b) => b.low)) };
    const kind = i.kind === "stage" ? (n >= 3 ? "move" : "point") : i.kind;
    return n >= 3 && (i.kind === "stage" || i.kind === "in") ? { kind, t1: t(p.from), p1: price(i.cond, p.from), t2: t(p.at), p2: price(i.cond, p.at) } : { kind, t1: t(p.at), p1: price(i.cond, p.at), t2: t(p.at), p2: price(i.cond, p.at) };
  };

  const left = [...old];
  const take = (f: (k: StrategyMark) => boolean) => {
    const n = left.findIndex(f);
    return n < 0 ? undefined : left.splice(n, 1)[0];
  };
  const bound = new Map<Item, StrategyMark>();
  // Its own mark first, then one that says the same and stands for nothing else; then the one whose words were changed.
  for (const i of items) {
    const k = take((x) => !!x.of && key(x.of) === key(i.of) && canon(x.line ?? "") === i.line);
    if (k) bound.set(i, k);
  }
  for (const i of items) {
    if (bound.has(i)) continue;
    const k = take((x) => !x.auto && !!x.line && kindOf(x) === i.kind && canon(x.line) === i.line && (i.kind !== "in" || x.side === i.of.side));
    if (k) bound.set(i, k);
  }
  // Where part of a setup was drawn by hand, the rest of it goes with that drawing: the time it happened that is nearest
  // to it and in the same order. If there is none, the rest has no place here.
  for (const s of book.setups) {
    const is = (i: Item) => i.of.setup === s.name && i.of.side === s.side;
    const own = [...bound].filter(([i, k]) => is(i) && i.of.part === "stage" && !k.auto).map(([i, k]) => ({ n: i.of.n, at: indexAt(bars, Math.max(k.t1, k.t2)) }));
    if (!own.length) continue;
    const drawnAt = (n: number) => own.find((o) => o.n === n)?.at;
    const all = [
      ...trades.filter((t) => t.by!.setup === s.name && t.by!.side === s.side).map((t) => ({ steps: s.stages.map((_x, i) => t.by!.steps.find((k) => k.stage === i + 1)), out: { n: s.exits.findIndex((e) => condText(e.cond) === t.exitWhy) + 1, at: t.out - 1 } })),
      ...completions(book, s, m).map((steps) => ({ steps, out: { n: 0, at: 0 } })),
    ]
      .map((c) => ({ ...c, off: own.reduce((n, o) => n + Math.abs((c.steps[o.n - 1]?.at ?? 1e6) - o.at), 0), order: s.stages.map((_x, i) => drawnAt(i + 1) ?? c.steps[i]?.at ?? NaN) }))
      .filter((c) => c.order.every((x, i) => !i || x > c.order[i - 1]!))
      .sort((a, b) => a.off - b.off)[0];
    for (const i of items) if (is(i)) places.delete(key(i.of));
    if (!all) continue;
    all.steps.forEach((p, i) => p && put(s, "stage", i + 1, p));
    const out = all.out.n && all.out.at > all.order.at(-1)! ? all.out : outAfter(s, m, all.order.at(-1)!);
    if (out.n) put(s, "exit", out.n, { from: out.at, at: out.at });
  }
  // A walk may count candles from before the touch it follows; drawn, it begins at that touch, so that the numbers go in order.
  for (const s of book.setups)
    s.stages.forEach((_x, i) => {
      const of = (n: number) => key({ setup: s.name, ...(s.side ? { side: s.side } : {}), part: "stage", n });
      const [p, before] = [places.get(of(i + 1)), places.get(of(i))];
      const k = [...bound].find(([x]) => key(x.of) === of(i))?.[1];
      const from = k && !k.auto ? indexAt(bars, Math.max(k.t1, k.t2)) : before?.at;
      if (p && from !== undefined && p.from < from && from <= p.at) p.from = from;
    });
  const marks: StrategyMark[] = [];
  const missing: Drawn["missing"] = [];
  for (const i of items) {
    const was = bound.get(i);
    const look = was ?? take((x) => !!x.of && key(x.of) === key(i.of) && kindOf(x) === i.kind);
    const p = places.get(key(i.of));
    const side = i.kind === "stage" ? undefined : (i.of.side ?? "long");
    const worn = look ? { ...(look.note ? { note: look.note } : {}), ...(look.labels ? { labels: look.labels } : {}), ...(look.color ? { color: look.color } : {}), ...(look.width ? { width: look.width } : {}), ...(look.style ? { style: look.style } : {}) } : {};
    const rest = { ...(side ? { side } : {}), line: i.line, ...worn, ...(i.match ? { match: i.match } : {}), of: i.of };
    if (was && !was.auto) marks.push({ id: was.id, kind: was.kind, t1: was.t1, p1: was.p1, t2: was.t2, p2: was.p2, ...rest });
    else if (p) marks.push({ id: look?.id ?? idFor(i.of), ...shape(i, p), ...rest, auto: true });
    else missing.push({ setup: i.of.setup, line: i.line, kind: i.kind });
  }
  // Only places, and moves drawn as "the same again" while the script still repeats: they say nothing else.
  for (const k of left) if (!k.auto && (!k.line || (/^repeat /.test(k.line) && book.setups.some((s) => s.repeat)))) marks.push(k);
  const turning = new Set(book.setups.filter((s) => turnsAt(book, s).length).map((s) => `${s.name}|${s.side}`));
  return { marks: marks.slice(0, 40), found: places.size > 0, missing, turns: marks.filter((k) => k.kind === "in" && k.of && turning.has(`${k.of.setup}|${k.of.side}`)).map((k) => k.id), flows: flows || !into.size };
}

/** For each mark that stands for a stage: whether the script finds that stage there. */
export function checkMarks(text: string, bars: ChartBar[], marks: readonly StrategyMark[]): { ok: boolean; stages: { id: string; ok: boolean }[] } {
  const { book, problems } = parsePlaybook(text);
  const mine = marks.filter((k) => k.of?.part === "stage" && k.line);
  if (problems.length || !bars.length) return { ok: false, stages: mine.map((k) => ({ id: k.id, ok: false })) };
  const m = new Market(book.bands).see(bars, sessionOpen(bars));
  m.start = Math.max(m.open, warmupOfBook(book) - 1);
  const seen = new Map<Setup, Place[][]>();
  const trades = tradesOn(text, 100, bars);
  const stages = mine.map((k) => {
    const s = book.setups.find((x) => x.name === k.of!.setup && x.side === k.of!.side);
    if (!s) return { id: k.id, s, ok: false };
    if (!seen.has(s)) seen.set(s, [...completions(book, s, m), ...trades.filter((t) => t.by?.setup === s.name && t.by.side === s.side).map((t) => s.stages.map((_x, i) => t.by!.steps.find((q) => q.stage === i + 1) ?? { from: -99, at: -99 }))]);
    const [a, b] = [indexAt(bars, Math.min(k.t1, k.t2)) - 3, indexAt(bars, Math.max(k.t1, k.t2)) + 3];
    return { id: k.id, s, ok: seen.get(s)!.some((c) => c[k.of!.n - 1] && c[k.of!.n - 1]!.at >= a && c[k.of!.n - 1]!.at <= b) };
  });
  // Drawn a little beside where the script counts it, or reached there without the rest coming after it: that is found too.
  let whole = true;
  for (const s of new Set(stages.filter((x) => !x.ok && x.s).map((x) => x.s!))) {
    const near = checkSketch(text, bars, mine.filter((k) => k.of!.setup === s.name && k.of!.side === s.side), s);
    whole &&= near.ok;
    for (const x of stages) x.ok ||= x.s === s && near.stages.some((q) => q.id === x.id && q.ok);
  }
  return { ok: whole && stages.length > 0 && stages.every((x) => x.ok), stages: stages.map(({ id, ok }) => ({ id, ok })) };
}

// ------------------------------------------------------------------ the way back

interface Ref {
  setup: string;
  side?: "long" | "short";
  part: Of["part"];
  n: number;
  line: number;
}
/** Which line of the text each part of each setup is; `end`: the last line that belongs to a setup. */
function refs(lines: string[]): { refs: Ref[]; setups: { name: string; side?: "long" | "short"; line: number; end: number }[] } {
  const out: Ref[] = [];
  const setups: { name: string; side?: "long" | "short"; line: number; end: number }[] = [];
  let count = { stage: 0, exit: 0, expect: 0 };
  lines.forEach((raw, i) => {
    let k: ReturnType<typeof lineKind>;
    try {
      k = lineKind(raw);
    } catch {
      return;
    }
    if (k[0] === "setup") {
      const m = /^(.*?),? ?(long|short)?$/.exec(k[1])!;
      setups.push({ name: m[1]!.trim() || m[2] || "setup", ...(m[2] ? { side: m[2] as "long" } : {}), line: i, end: i });
      count = { stage: 0, exit: 0, expect: 0 };
      return;
    }
    const s = setups.at(-1);
    if (!s || k[0] === "blank") return;
    s.end = i;
    if (k[0] === "stage" || k[0] === "exit" || k[0] === "expect") out.push({ setup: s.name, ...(s.side ? { side: s.side } : {}), part: k[0], n: ++count[k[0]], line: i });
  });
  return { refs: out, setups };
}
/** The same line with another condition: its number, its time limit and its remark stay. */
const said = (raw: string, line: string, match?: string): string => {
  const m = /^(\s*(?:\d+[.)]?|then|exit if|expect)\s+)(?:(?:exactly|closely|loosely|very loosely)\s+)?(.*?)((?:,?\s+within \d+ candles?)?)(\s*(?:#.*)?)$/i.exec(raw)!;
  return `${m[1]}${match ? `${match} ` : ""}${line}${m[3]}${m[4]}`;
};

/** Lines that name a stage by its number go on naming the same one: `d` stages more (or less) from stage `p` on. */
function shift(lines: string[], s: { name: string; line: number; end: number }, p: number, d: 1 | -1): void {
  const to = (n: string) => String(Number(n) >= p + (d < 0 ? 1 : 0) ? Number(n) + d : Number(n));
  for (let i = s.line + 1; i <= s.end && i < lines.length; i++)
    lines[i] = lines[i]!
      .replace(/^(\s*repeat )(\d+) to (\d+)/i, (_m, a: string, x: string, y: string) => `${a}${to(x)} to ${to(y)}`)
      .replace(/( before stage )(\d+)/i, (_m, a: string, x: string) => `${a}${to(x)}`)
      .replace(/^(\s*back to )(\d+)/i, (_m, a: string, x: string) => `${a}${to(x)}`)
      .replace(/( since (?:stage )?)(\d+)/i, (_m, a: string, x: string) => `${a}${to(x)}`);
  for (let i = 0; i < lines.length; i++) lines[i] = lines[i]!.replace(new RegExp(`(setup ${s.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is (?:not )?past )(\\d+)`, "gi"), (_m, a: string, x: string) => `${a}${to(x)}`);
}

/** The script after marks were changed, added or taken away: only their own lines are different. */
export function scriptAfter(text: string, was: readonly StrategyMark[], now: readonly StrategyMark[]): string {
  let lines = text.split("\n");
  const before = new Map(was.map((k) => [k.id, k]));
  const stays = new Set(now.map((k) => k.id));
  const words = (k: StrategyMark, header?: "long" | "short") => {
    // Written once for both sides: what is drawn for the other one is turned about.
    const l = k.line!;
    return k.of?.side && header && k.of.side !== header ? turned(l) : l;
  };
  const find = (of: Of) => {
    const r = refs(lines);
    return r.refs.find((x) => x.setup === of.setup && x.part === of.part && x.n === of.n);
  };
  const drop: Of[] = [];
  const added: StrategyMark[] = [];
  for (const k of now) {
    const b = before.get(k.id);
    const of = k.of ?? b?.of;
    if (!of || !b) {
      if (k.line && !/^repeat /.test(k.line)) added.push(k);
      continue;
    }
    if (canon(b.line ?? "") === canon(k.line ?? "") && b.match === k.match) continue;
    if (!k.line) drop.push(of);
    else {
      const r = find(of);
      // Sold and shorted at one moment: the same words stand in both places, and go on doing so.
      const { book } = parsePlaybook(lines.join("\n"));
      const mine = k.kind === "in" && k.line ? book.setups.find((x) => x.name === of.setup && x.side === of.side) : undefined;
      for (const t of mine ? turnsAt(book, mine) : []) {
        const e = find({ setup: t.setup.name, ...(t.setup.side ? { side: t.setup.side } : {}), part: "exit", n: t.n });
        if (e) lines[e.line] = said(lines[e.line]!, words({ ...k, of: { ...of, side: t.setup.side! } }, e.side));
      }
      if (r) lines[r.line] = said(lines[r.line]!, words({ ...k, of }, r.side), of.part === "stage" ? k.match : undefined);
      else added.push(k);
    }
  }
  for (const k of was) if (!stays.has(k.id) && k.of && k.line) {
    // Another way in on the same side takes its place: one line is changed, none is lost.
    const next = k.kind === "in" ? added.findIndex((x) => x.kind === "in" && x.side === k.side) : -1;
    const r = next >= 0 ? find(k.of) : undefined;
    if (r) {
      const n = added.splice(next, 1)[0]!;
      lines[r.line] = said(lines[r.line]!, words({ ...n, of: k.of }, r.side), n.match);
    } else drop.push(k.of);
  }
  const gone = new Set<number>();
  const { refs: all, setups } = refs(lines);
  for (const of of [...drop].sort((a, b) => b.n - a.n)) {
    const r = all.find((x) => x.setup === of.setup && x.part === of.part && x.n === of.n);
    if (!r) continue;
    gone.add(r.line);
    if (of.part === "stage") shift(lines, setups.find((x) => x.name === of.setup)!, of.n, -1);
  }
  // A setup without stages is none.
  for (const s of setups) {
    const own = all.filter((x) => x.setup === s.name && x.part === "stage");
    if (own.length && own.every((x) => gone.has(x.line))) for (let i = s.line; i <= s.end; i++) gone.add(i);
  }
  const kept = new Map<string, number>();
  lines = lines.filter((_l, i) => !gone.has(i));
  if (setups.length && !refs(lines).setups.length && !added.length) return "";

  const time = (k: StrategyMark) => Math.min(k.t1, k.t2);
  const end = (k: StrategyMark) => Math.max(k.t1, k.t2);
  const ins = now.filter((k) => k.kind === "in" && k.of && k.line).sort((a, b) => end(a) - end(b));
  for (const k of [...added].sort((a, b) => time(a) - time(b))) {
    const r = refs(lines);
    const text1 = `${k.match && k.kind !== "out" && k.kind !== "expect" ? `${k.match} ` : ""}${k.line}`;
    if (k.kind === "in") {
      const mine = r.setups.filter((s) => s.side === k.side);
      const last = mine.length === 1 ? r.refs.filter((x) => x.setup === mine[0]!.name && x.part === "stage").at(-1) : undefined;
      if (last) {
        lines[last.line] = said(lines[last.line]!, k.line!, k.match);
        continue;
      }
      // Only looked for until now: with a way in it is traded. Else a setup of its own, which turns the other one round.
      const loose = r.setups.find((s) => !s.side);
      if (loose) {
        const n = r.refs.filter((x) => x.setup === loose.name && x.part === "stage");
        lines[loose.line] = `${lines[loose.line]!.replace(/\s*(#.*)?$/, "")}, ${k.side}`;
        lines.splice(n.at(-1)!.line + 1, 0, `  ${n.length + 1} ${text1}, within 10 candles`);
        if (!r.refs.some((x) => x.setup === loose.name && x.part === "exit")) lines.splice(n.at(-1)!.line + 2, 0, `  stop pullback ${k.side === "short" ? "high + 0.02" : "low - 0.02"}`);
        continue;
      }
      const base = k.side === "short" ? "sell short" : "buy";
      let name = base;
      for (let n = 2; r.setups.some((s) => s.name === name); n++) name = `${base} ${n}`;
      if (r.setups.some((s) => s.side && s.side !== k.side) && !lines.some((l) => /^\s*turn round/i.test(l))) lines.splice(Math.max(0, r.setups[0]!.line - (lines[r.setups[0]!.line - 1]?.trim() ? 0 : 1)), 0, "turn round");
      while (lines.length && !lines.at(-1)!.trim()) lines.pop();
      lines.push("", `setup ${name}, ${k.side}`, `  1 ${text1}`, ...(lines.some((l) => /^\s*(flat at|turn round)/i.test(l)) ? [] : ["  stop 1 atr"]), "");
      continue;
    }
    if (!r.setups.length) {
      while (lines.length && !lines.at(-1)!.trim()) lines.pop();
      lines.push("", "setup as drawn", `  1 ${text1}`, "");
      continue;
    }
    if (k.kind === "out" || k.kind === "expect") {
      const to = [...ins].reverse().find((x) => end(x) <= time(k)) ?? ins[0];
      const s = r.setups.find((x) => x.name === to?.of!.setup) ?? r.setups.filter((x) => x.side).at(-1) ?? r.setups.at(-1)!;
      const line = to?.of?.side && s.side && to.of.side !== s.side ? turned(k.line!) : k.line!;
      const had = k.kind === "expect" ? r.refs.find((x) => x.setup === s.name && x.part === "expect") : undefined;
      if (had) lines[had.line] = said(lines[had.line]!, line);
      else lines.splice(s.end + 1, 0, k.kind === "out" ? `  exit if ${line}` : `  expect ${line} within 30 candles`);
      continue;
    }
    // A stage: before the way in that comes next once it is over, in the order of time.
    const next = ins.find((x) => end(x) >= end(k));
    const s = r.setups.find((x) => x.name === next?.of!.setup) ?? r.setups.at(-1)!;
    const stages = r.refs.filter((x) => x.setup === s.name && x.part === "stage");
    const placed = now.filter((x) => x.of?.setup === s.name && x.of.part === "stage" && x.id !== k.id);
    const earlier = placed.filter((x) => time(x) < time(k) && !(x.kind === "in")).map((x) => x.of!.n);
    const n = Math.min(earlier.length ? Math.max(...earlier) : 0, s.side ? stages.length - 1 : stages.length) + (kept.get(s.name) ?? 0);
    kept.set(s.name, (kept.get(s.name) ?? 0) + 1);
    const line = next?.of?.side && s.side && next.of.side !== s.side ? turned(k.line!) : k.line!;
    const at = stages[Math.min(n, stages.length - 1)];
    shift(lines, s, n + 1, 1);
    lines.splice(n >= stages.length ? stages.at(-1)!.line + 1 : at!.line, 0, `  0 ${k.match ? `${k.match} ` : ""}${line}`);
  }
  return renumber(lines.join("\n"));
}
