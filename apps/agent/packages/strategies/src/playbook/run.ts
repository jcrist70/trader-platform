/**
 * Runs a playbook (0.33.0): each setup goes through its stages, at most one move a candle. That order is the language's
 * business, not the author's: a stage can only come on a later candle than the one before it.
 */
import type { ChartBar, OrderIntent, Strategy, StrategyBarFeedback, StrategyBarResult, StrategyContext } from "@ta/shared";
import { round } from "../indicators.js";
import { condText, type Cond, levelText, LINE, type Out, type Playbook, type Setup } from "./lang.js";
import { type Around, doneAt, Market, Remembered, startsAt } from "./market.js";

/** How many candles the word itself takes, for where a pattern begins. */
export const length = (c: Cond) => Math.max(1, ...c.flat().map((t) => ("n" in t.atom && ["walk", "hold", "stay", "drift", "row", "lasting", "plateau", "move"].includes(t.atom.w) ? (t.atom as { n: number }).n : 1)));
const speaks = (c: Cond, w: string) => c.flat().some((t) => t.atom.w === w);

export interface Step {
  /** Which stage, from 1. */
  stage: number;
  at: number;
}
/** One setup's way through its stages. */
export class Tracker {
  /** Stages done, 0 before the first; `at`: the candle of the latest. */
  pos = 0;
  at = -1;
  /** What a time limit counts from: the latest stage, or the first one's latest repeat. */
  clock = -1;
  from = 0;
  passes = 0;
  steps: Step[] = [];
  /** The last stage came on this candle. */
  done = false;
  /** The candle each stage began on, by its number: the first time in this pattern. */
  starts: (number | undefined)[] = [];
  /** How often each stage was reached; the last entry counts completions. */
  readonly reached: number[];
  private readonly keeps: boolean;

  constructor(readonly s: Setup) {
    this.reached = s.stages.map(() => 0);
    this.keeps = s.back.some((b) => speaks(b.cond, "holding"));
  }
  reset(): void {
    this.pos = 0;
    this.at = -1;
    this.passes = 0;
    this.steps = [];
    this.starts = [];
    this.done = false;
  }
  /** The stages that may come next, the one that ends a repeat first. */
  next(): number[] {
    const r = this.s.repeat;
    const p = this.pos;
    if (!r || p < r.from || p > r.to) return p < this.s.stages.length ? [p + 1] : [];
    const until = this.passes >= r.min && r.to < this.s.stages.length ? [r.to + 1] : [];
    if (p < r.to) return [...until, p + 1];
    return [...until, ...(r.max === undefined || this.passes < r.max ? [r.from] : [])];
  }
  /** `find`: it starts over once it is complete, so that the next one is another one. */
  step(m: Market, j: number, x: Omit<Around, "after" | "from">, find = false): void {
    if (this.done && find) this.reset();
    this.done = false;
    const around: Around = { ...x, after: this.at, from: this.from, starts: this.starts };
    const s = this.s;
    // What ends a pattern has to be plainer the looser it is looked for: near enough does not cancel it.
    const strict = s.stages[0]?.give ? { ...around, give: -s.stages[0].give } : around;
    const mine = s.side === "long" ? x.held > 0 : s.side === "short" ? x.held < 0 : false;
    if (this.pos && s.over.some((c) => (c.before === undefined || this.pos + 1 < c.before) && m.holds(c.cond, j, strict))) return this.reset();
    const back = s.back.find((b) => this.pos > b.to && m.holds(b.cond, j, around));
    if (back) {
      this.pos = back.to;
      this.at = this.clock = j;
      this.steps = this.steps.filter((t) => t.stage <= back.to);
      this.starts = this.starts.slice(0, back.to + 1);
      this.passes = 0;
      return;
    }
    // In a trade of its own: the next one is a new pattern, from the start.
    if (this.pos && mine && !this.keeps) return this.reset();
    for (const n of this.next()) {
      const stage = s.stages[n - 1]!;
      if (!m.holds(stage.cond, j, stage.give ? { ...around, give: stage.give } : around)) continue;
      const began = Math.max(0, this.at + 1, j - length(stage.cond) + 1);
      if (n === s.stages.length) {
        // It stays ready: a later candle may do as well, until it starts over or a trade is made.
        this.done = true;
        if (this.steps.at(-1)?.stage !== n) {
          this.reached[n - 1]!++;
          if (n === 1) this.from = Math.max(0, j - length(stage.cond) + 1);
          this.starts[n] ??= began;
          this.steps.push({ stage: n, at: j });
        } else this.steps.at(-1)!.at = j;
        return;
      }
      if (n === 1) {
        this.from = Math.max(0, j - length(stage.cond) + 1);
        this.steps = [];
        this.starts = [];
      }
      this.starts[n] ??= n === 1 ? this.from : began;
      if (this.steps.at(-1)?.stage === s.stages.length) this.steps.pop();
      this.pos = n;
      this.at = this.clock = j;
      // Counted once a pattern, however often it repeats.
      if (!this.steps.some((k) => k.stage === n)) this.reached[n - 1]!++;
      this.steps.push({ stage: n, at: j });
      if (n === s.repeat?.to) this.passes++;
      return;
    }
    if (!this.pos) return;
    const late = this.next().map((n) => s.stages[n - 1]!).map((k) => (k.within === undefined ? undefined : Math.round(k.within * (1 + 1.5 * k.give)))).filter((w) => w !== undefined);
    // The first stage again, with nothing after it yet: the clock starts from the latest.
    if (this.pos === 1 && m.holds(s.stages[0]!.cond, j, { ...around, after: -1, give: s.stages[0]!.give })) {
      // Only the clock: what is counted (a walk, a plateau) still counts from the first one.
      this.clock = j;
      return;
    }
    if (late.length && late.length === this.next().length && j - this.clock >= Math.max(...late)) this.reset();
  }
  /** Where it stands, in words. */
  says(): string {
    const n = this.s.stages.length;
    const next = this.next().map((k) => `${k} ${condText(this.s.stages[k - 1]!.cond)}`);
    return `${this.s.name}${this.s.side ? ` (${this.s.side})` : ""}: ${this.done ? `complete, ${n} of ${n}` : `${this.pos} of ${n} done${this.passes ? `, repeated ${this.passes}×` : ""}, waits for ${next.join(", or ")}`}`;
  }
}

/** Candles the slowest line needs before it means something. */
export function warmupOfBook(b: Playbook): number {
  if (b.warmup) return b.warmup;
  let n = b.bands.period;
  const see = (c: Cond) =>
    JSON.stringify(c, (_k, v: unknown) => {
      if (v && typeof v === "object" && "k" in v && "n" in v && ["ema", "sma", "rsi"].includes(String(v.k))) n = Math.max(n, Number(v.n) + (v.k === "rsi" ? 1 : 0));
      if (v && typeof v === "object" && "k" in v && v.k === "macd") n = Math.max(n, 35);
      const l = v as { k?: string; n?: number; slow?: number; m?: number; ago?: number } | null;
      if (l && typeof l === "object" && l.k && l.n) n = Math.max(n, (["xupper", "xmiddle", "xlower", "rhigh", "rlow", "volavg"].includes(l.k) ? l.n : l.k === "watr" ? l.n + 1 : /^macd(line|signal|hist)$/.test(l.k) ? l.slow! + l.m! : 0) + (l.ago ?? 0));
      return v;
    });
  for (const s of b.setups) for (const c of [...s.stages.map((x) => x.cond), ...s.over.map((x) => x.cond), ...s.back.map((x) => x.cond), ...s.only.map((x) => x.cond), ...s.exits.map((x) => x.cond), ...(s.expect ? [s.expect.cond] : [])]) see(c);
  for (const e of b.exits) see(e.cond);
  for (const w of b.memory) for (const c of [w.on, ...(w.off ? [w.off] : [])]) see(c);
  return n + 2;
}

/** Where the regular session begins in a day's candles. */
export function sessionOpen(bars: ChartBar[]): number {
  const i = bars.findIndex((b) => startsAt(b.time) >= "09:30");
  return i < 0 ? 0 : i;
}

interface Opened {
  s: Setup;
  /** The pattern's stop, fixed when the trade was decided. */
  stop?: number;
}
/** What a trade goes by: where it is wrong, and where it means to get. */
export interface Plan {
  stop?: number;
  aim?: number;
  /** The line it means to get to, when it is one: "touch upper band". */
  aimAt?: string;
}
/** The setup that made a trade, and the candles its stages came on. */
export interface Entered {
  setup: string;
  side: "long" | "short";
  steps: { stage: number; from: number; at: number }[];
}
export type PlaybookStrategy = Strategy & { entered: () => Entered | undefined; plan: (side: "long" | "short", entry: number, i: number) => Plan };
export function createPlaybookStrategy(opts: { id: string; version: string; qty: number; book: Playbook }): PlaybookStrategy {
  const { book } = opts;
  const need = warmupOfBook(book);
  let m = new Market(book.bands);
  let trackers = book.setups.map((s) => new Tracker(s));
  let mem = new Remembered(book.memory);
  let seen = { first: 0, last: 0, open: 0 };
  /** Each side's latest complete setup: what its position goes by. */
  let opened: { long?: Opened; short?: Opened } = {};
  const outOf = (side: "long" | "short"): Out => {
    const by = opened[side];
    return { exits: [...(by?.s.exits ?? book.setups.filter((s) => s.side === side).flatMap((s) => s.exits)), ...book.exits], ...(by?.s.stop ?? book.stop ? { stop: by?.s.stop ?? book.stop! } : {}), ...(by?.s.target ?? book.target ? { target: by?.s.target ?? book.target! } : {}) };
  };
  const placeOf = (side: "long" | "short", entry: number, i: number): { stopAt?: number; goal?: number } => {
    const own = outOf(side);
    const away = (d: { v: number; unit: string }) => (d.unit === "pct" ? (entry * d.v) / 100 : m.size(d as { v: number; unit: "usd" | "atr" }, i));
    const long = side === "long";
    const stopAt = !entry || !own.stop ? undefined : "pattern" in own.stop ? opened[side]?.stop : long ? entry - away(own.stop) : entry + away(own.stop);
    const risk = stopAt !== undefined ? Math.abs(entry - stopAt) : NaN;
    const far = own.target ? (own.target.unit === "risk" ? own.target.v * risk : own.target.unit === "pct" ? (entry * own.target.v) / 100 : m.size(own.target as { v: number; unit: "usd" | "atr" }, i)) : NaN;
    const goal = entry && Number.isFinite(far) ? (long ? entry + far : entry - far) : undefined;
    return { ...(stopAt !== undefined ? { stopAt } : {}), ...(goal !== undefined ? { goal } : {}) };
  };
  let entered: Entered | undefined;
  /** The position there is, and the candle it was first held on: what "held for 20 candles" counts from. */
  let had = { sign: 0, since: 0 };
  return {
    id: opts.id,
    version: opts.version,
    entered: () => entered,
    // As things stand at candle i, the one it was decided on.
    plan(side, entry, i) {
      const { stopAt, goal } = placeOf(side, entry, i);
      const d = side === "long" ? 1 : -1;
      const lines = outOf(side)
        .exits.flatMap((e) => e.cond.flat().map((t) => t.atom))
        .flatMap((a) => (a.w === "touch" || a.w === "near" ? [{ at: a.at, w: a.w }] : a.w === "compare" && ["high", "low", "close"].includes(a.a.k) && LINE.has(a.b.k) ? [{ at: a.b, w: "touch" }] : []))
        .map((x) => ({ px: m.value(x.at, i), text: `${x.w} ${levelText(x.at)}` }))
        .filter((x) => d * (x.px - entry) > 0)
        .sort((a, b) => d * (a.px - b.px));
      const [near] = goal !== undefined && (!lines[0] || d * (goal - lines[0].px) <= 0) ? [{ px: goal, text: "target" }] : lines;
      return { ...(stopAt !== undefined ? { stop: stopAt } : {}), ...(near ? { aim: near.px, aimAt: near.text } : {}) };
    },
    mandate: { instruments: [], maxPositionShares: opts.qty, maxOrderQty: opts.qty, maxDailyLossUsd: 0 },
    onBar(ctx: StrategyContext): StrategyBarResult {
      const bars = ctx.bars;
      const i = bars.length - 1;
      const bar = bars[i]!;
      const pos = ctx.positionQty;
      const qty = Number(ctx.params.qty ?? opts.qty);
      if (seen.first !== bars[0]!.time || seen.last >= bar.time) {
        m = new Market(book.bands);
        trackers = book.setups.map((s) => new Tracker(s));
        mem = new Remembered(book.memory);
        opened = {};
        had = { sign: 0, since: 0 };
        seen = { first: bars[0]!.time, last: 0, open: sessionOpen(bars) };
      }
      const open = seen.open || (seen.open = sessionOpen(bars));
      if (Math.sign(pos) !== had.sign) had = { sign: Math.sign(pos), since: i };
      m.see(bars, open);
      m.start = Math.max(open, need - 1);
      const ind: Record<string, number | string | boolean | null> = { close: round(bar.close), open: round(bar.open), high: round(bar.high), low: round(bar.low), volume: bar.volume, positionQty: pos, orderQty: qty, strategyId: opts.id };
      const say = (verdict: StrategyBarFeedback["verdict"], summary: string, detailLines: string[], intents: OrderIntent[] = []): StrategyBarResult => ({ intents, feedback: { verdict, summary, detailLines, indicators: ind } });
      const b = m.band(i);
      if (Number.isFinite(b.upper)) Object.assign(ind, { emaFast: round(b.upper), emaSlow: round(b.lower), separation: round(b.upper - b.lower), "bb.mid": round(b.middle) });
      if (bars.length < need) return say("warmup", `Warmup — ${bars.length} of ${need} candles`, [`Decides from candle ${need} on.`]);

      const past = (side?: string) => (name: string, n: number) => trackers.some((t) => t.s.name === name && t.s.side === side && t.pos >= n);
      const shutBy = (j: number, held: number) => (s: Setup, t: Tracker): boolean => !s.only.every((o) => m.holds(o.cond, j, { after: t.at, from: t.from, starts: t.starts, give: book.give, held, last: j === i ? (ctx.lastSide ?? null) : null, past: past(s.side), mem }));
      let ready: Tracker[] = [];
      for (let j = Math.max(open, need - 1); j <= i; j++) {
        if (bars[j]!.time <= seen.last) continue;
        const held = j === i ? pos : 0;
        const x = { held, last: j === i ? (ctx.lastSide ?? null) : null };
        mem.step(m, j, x.held, x.last);
        for (const t of trackers) t.step(m, j, { ...x, past: past(t.s.side), mem });
        const barred = shutBy(j, held);
        ready = trackers.filter((t) => t.done && t.s.side && !barred(t.s, t));
        if (!held || j < i)
          for (const t of ready) {
            const p = t.s.stop && "pattern" in t.s.stop ? t.s.stop : book.stop && "pattern" in book.stop ? book.stop : undefined;
            opened[t.s.side!] = { s: t.s, ...(p ? { stop: m.value({ k: `${p.since === "pullback" ? "pull" : "pat"}${p.pattern}` }, j, typeof p.since === "number" ? (t.starts[p.since] ?? t.from) : t.from) + m.size(p.add, j) } : {}) };
          }
      }
      seen.last = bar.time;
      for (const t of trackers) ind[`stage.${t.s.name}${t.s.side ? `.${t.s.side}` : ""}`] = t.done ? t.s.stages.length : t.pos;
      const looked = trackers.map((t) => `${t.done && t.s.side && !ready.includes(t) ? "✗ only-if not met · " : t.done ? "✓ " : ""}${t.says()}`);

      const clock = doneAt(bar.time);
      const symbol = bar.symbol;
      const why = (t: Tracker) => `${t.s.name}: ${t.steps.map((k) => `${k.stage} at ${startsAt(bars[k.at]!.time)}`).join(", ")}`;
      const by = (t: Tracker) => (entered = { setup: t.s.name, side: t.s.side!, steps: t.steps.map((k) => ({ stage: k.stage, from: Math.max(0, k.at - length(t.s.stages[k.stage - 1]!.cond) + 1), at: k.at })) });
      const enter = (side: "long" | "short", reason: string): OrderIntent => ({ symbol, side, action: "enter", qty, type: "market", reason });
      const flatten = (reason: string): OrderIntent => ({ symbol, side: pos > 0 ? "long" : "short", action: "flatten", qty: Math.abs(pos), type: "market", reason });
      const longNow = ready.find((t) => t.s.side === "long");
      const shortNow = ready.find((t) => t.s.side === "short");
      const late = book.flatAt !== undefined && clock >= book.flatAt;
      const lossWait = book.waitAfterLossMin && ctx.lastLossMs ? book.waitAfterLossMin - (bar.time * 1000 + 60_000 - ctx.lastLossMs) / 60_000 : 0;
      const shut = late ? `flat from ${book.flatAt}` : book.from && clock < book.from ? `entries from ${book.from}` : book.to && clock > book.to ? `entries until ${book.to}` : book.maxTrades && (ctx.entries ?? 0) >= book.maxTrades ? `${book.maxTrades} trades made: no more today` : lossWait > 0 ? `waiting ${Math.ceil(lossWait)} more minutes after a loss` : "";

      if (pos !== 0) {
        const long = pos > 0;
        const side = long ? "long" : "short";
        const entry = ctx.avgEntry ?? 0;
        const own = outOf(side);
        const { stopAt, goal } = placeOf(side, entry, i);
        let out = "";
        if (stopAt !== undefined && (long ? bar.low <= stopAt : bar.high >= stopAt)) out = `stop: the candle reached ${round(stopAt, 2)}, entry ${round(entry)}`;
        if (!out && goal !== undefined && (long ? bar.high >= goal : bar.low <= goal)) out = `target: the candle reached ${round(goal, 2)}, entry ${round(entry)}`;
        if (!out && late) out = `time: flat at ${book.flatAt}`;
        const other = long ? shortNow : longNow;
        if (!out && other && book.flip && !shut) {
          const to = long ? "short" : "long";
          by(other);
          return say(`enter_${to}`, `TURN ${to.toUpperCase()} ×${qty} — ${why(other)}`, looked, [flatten(`turn ${to}: ${why(other)}`), enter(to, why(other))]);
        }
        const x: Around = { after: -1, from: 0, held: pos, since: had.since, last: ctx.lastSide ?? null, past: past(side), mem };
        const exit = out ? undefined : own.exits.find((e) => m.holds(e.cond, i, x));
        if (exit) out = condText(exit.cond);
        if (!out && other && book.flip) out = `${long ? "short" : "long"} signal (${shut}): out only`;
        const at = [stopAt !== undefined ? `stop ${round(stopAt, 2)}` : "", goal !== undefined ? `target ${round(goal, 2)}` : ""].filter(Boolean).join(", ");
        if (out) return say(long ? "flatten_long" : "flatten_short", `${long ? "SELL" : "COVER"} ×${Math.abs(pos)} — ${out}`, looked, [flatten(out)]);
        return say("hold", `HOLD ${side.toUpperCase()} — no exit yet${at ? ` (${at})` : ""}`, looked);
      }
      if (longNow && shortNow) return say("hold", "HOLD FLAT — long and short at once: waits", looked);
      const now = longNow ?? shortNow;
      if (now && shut) return say("hold", `HOLD FLAT — ${now.s.side} signal, but ${shut}`, looked);
      if (now) by(now);
      if (now) return say(`enter_${now.s.side!}`, `${now.s.side === "long" ? "BUY" : "SHORT"} ×${qty} — ${why(now)}`, looked, [enter(now.s.side!, why(now))]);
      const best = [...trackers].sort((a, c) => c.pos / c.s.stages.length - a.pos / a.s.stages.length)[0];
      return say("hold", `HOLD FLAT — ${best?.pos ? best.says() : `no setup under way${shut ? ` (${shut})` : ""}`}`, looked);
    },
  };
}
