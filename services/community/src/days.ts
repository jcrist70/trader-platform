/**
 * Practice days (0.18.2, ADR-0026): what a practice session plays, as 5-second steps.
 *
 * - A made-up day is generated from a seed the server keeps. It is labelled made-up everywhere and never mixed
 *   with recorded data.
 * - A recorded day is copied once, by the owner, from a window of a day in the platform's store (read only: no
 *   keys, no network, no call to the master). Each step holds the last recorded trade in it (or none) and the
 *   last recorded quote at its end. Nothing is filled in: a step with no trade has no price, and before the
 *   first quote there is nothing to trade at. In the family, everyone plays this one copy ("shared"); when the
 *   platform is hosted (ADR-0025), each person's own store fetches the window and the copies are checked to
 *   match ("own copy").
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFile, storeRoot } from '@tp/instance';
import { dayBars } from '../../master/src/market/daybars.ts';
import { etToEpoch, replayDays } from '../../master/src/market/replay.ts';
import { readTape } from '../../master/src/market/tape.ts';

export const STEP_S = 5;

export interface Step {
  /** Seconds from the start of the session to the end of this step. */
  s: number;
  /** Last trade price in the step, or null when nothing traded. */
  p: number | null;
  /** Shares traded in the step. */
  v: number;
  bid: number | null;
  ask: number | null;
  /**
   * Buy and sell volume in the step (0.18.3). Recorded: Lee–Ready, each trade against the midpoint of the quote
   * in force when it printed (above: buy, below: sell, at the mid: the tick rule). Made-up: made up with the day.
   */
  bv?: number;
  sv?: number;
}

export interface DayMeta {
  id: string;
  symbol: string;
  feed: string;
  day: string;
  from: string;
  to: string;
  label: string;
  dataset: 'shared';
  addedBy: string;
  addedAt: string;
  trades: number;
  quotes: number;
  steps: number;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const msOf = (iso: string) => Date.parse(iso.replace(/(\.\d{3})\d+/, '$1'));

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A made-up session: deterministic from the seed, so it never needs storing. */
export function madeUpDay(seed: number, minutes: number): Step[] {
  const rnd = mulberry32(seed);
  const gauss = () => {
    let u = 0;
    let v = 0;
    while (!u) u = rnd();
    while (!v) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const per = 60 / STEP_S;
  let x = 8 + rnd() * 22;
  let sigma = 0.0012;
  let drift = 0;
  let regimeLeft = 0;
  const steps: Step[] = [];
  for (let i = 0; i < minutes; i++) {
    if (regimeLeft <= 0) {
      // A new regime every 10–40 minutes: calm or busy, flat or trending. The open is busier.
      sigma = (i < 15 ? 0.0022 : 0.0008) + rnd() * 0.0022;
      drift = rnd() < 0.45 ? 0 : (rnd() < 0.5 ? -1 : 1) * (0.0002 + rnd() * 0.0006);
      regimeLeft = 10 + Math.floor(rnd() * 30);
    }
    regimeLeft--;
    const wide = rnd() < 0.4;
    for (let k = 0; k < per; k++) {
      x = Math.max(1, x * (1 + drift / per + (sigma / Math.sqrt(per)) * gauss()));
      if (rnd() < 0.002) x = x * (1 + (rnd() < 0.5 ? -1 : 1) * (0.006 + rnd() * 0.01));
      const p = r2(x);
      const traded = rnd() < 0.85;
      const bid = r2(p - (wide ? 0.01 : rnd() < 0.5 ? 0 : 0.01));
      const ask = r2(bid + (wide && p >= 15 ? 0.02 : 0.01));
      const v = traded ? Math.round(300 + 30000 * sigma * 100 * rnd() * (i < 15 ? 2 : 1)) : 0;
      const up = steps.length && steps.at(-1)!.p !== null && traded ? Math.sign(p - steps.at(-1)!.p!) : 0;
      const bv = Math.round(v * Math.min(0.9, Math.max(0.1, 0.5 + up * 0.2 + (rnd() - 0.5) * 0.3)));
      steps.push({ s: (i * per + k + 1) * STEP_S, p: traded ? p : null, v, bid, ask, bv, sv: v - bv });
    }
  }
  return steps;
}

/** One-minute candles from steps (the screens do the same; this is for tests and the preview). */
export function candles(steps: Step[]): { t: number; o: number; h: number; l: number; c: number; v: number }[] {
  const out: { t: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  for (const st of steps) {
    if (st.p === null) continue;
    const t = Math.floor((st.s - 1) / 60);
    const b = out.at(-1);
    if (b && b.t === t) Object.assign(b, { h: Math.max(b.h, st.p), l: Math.min(b.l, st.p), c: st.p, v: b.v + st.v });
    else out.push({ t, o: st.p, h: st.p, l: st.p, c: st.p, v: st.v });
  }
  return out;
}

// ------------------------------------------------------------------ recorded days

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SYMBOL = /^[A-Z][A-Z0-9.]{0,9}$/;
const FEED = /^(iex|sip)$/;

/** The stored days the owner can choose from (newest first). */
export function storedDays(store = storeRoot()) {
  return replayDays(store).slice(0, 120);
}

/** A stored day's 1-minute bars, for the owner's preview. */
export async function storedBars(feed: string, day: string, symbol: string, store = storeRoot()) {
  if (!FEED.test(feed) || !DAY.test(day) || !SYMBOL.test(symbol)) throw new Error('feed, day or symbol is not valid');
  return dayBars(store, day, symbol, feed);
}

/** Copies a window of a stored day into steps. Throws when there is nothing to play. */
export async function recordedSteps(feed: string, day: string, symbol: string, from: string, to: string, store = storeRoot()): Promise<{ steps: Step[]; trades: number; quotes: number }> {
  if (!FEED.test(feed) || !DAY.test(day) || !SYMBOL.test(symbol)) throw new Error('feed, day or symbol is not valid');
  if (!HHMM.test(from) || !HHMM.test(to)) throw new Error('times are HH:MM (ET)');
  const t0 = etToEpoch(day, from);
  const t1 = etToEpoch(day, to);
  const minutes = (t1 - t0) / 60_000;
  if (minutes < 5 || minutes > 390) throw new Error('a window is 5 minutes to 6½ hours');
  const dir = join(store, 'tapes', feed, day, symbol);
  if (!existsSync(dir)) throw new Error(`nothing stored for ${symbol} on ${day} (${feed})`);
  const trades = ((await readTape(dir, 'trades')) as { ts: string; price: number; size: number }[]).map((t) => ({ ms: msOf(t.ts), price: t.price, size: t.size })).filter((t) => t.ms >= t0 && t.ms < t1).sort((a, b) => a.ms - b.ms);
  const quotes = ((await readTape(dir, 'quotes')) as { ts: string; bid: number; ask: number }[]).map((q) => ({ ms: msOf(q.ts), bid: q.bid, ask: q.ask })).filter((q) => q.ms < t1 && q.bid > 0 && q.ask > 0).sort((a, b) => a.ms - b.ms);
  if (!trades.length) throw new Error(`no trades stored for ${symbol} between ${from} and ${to} ET on ${day}`);
  const n = Math.round((minutes * 60) / STEP_S);
  const steps: Step[] = [];
  let ti = 0;
  let qi = 0;
  let bid: number | null = null;
  let ask: number | null = null;
  let inWindow = 0;
  let lastPx: number | null = null;
  let lastSide: 1 | -1 | 0 = 0;
  for (let k = 0; k < n; k++) {
    const end = t0 + (k + 1) * STEP_S * 1000;
    let p: number | null = null;
    let v = 0;
    let bv = 0;
    let sv = 0;
    // Quotes and trades in time order (a quote at the same moment as a trade counts as before it).
    for (;;) {
      const qNext = qi < quotes.length && quotes[qi]!.ms < end ? quotes[qi]! : undefined;
      const tNext = ti < trades.length && trades[ti]!.ms < end ? trades[ti]! : undefined;
      if (!qNext && !tNext) break;
      if (qNext && (!tNext || qNext.ms <= tNext.ms)) {
        if (qNext.ms >= t0) inWindow++;
        bid = qNext.bid;
        ask = qNext.ask;
        qi++;
        continue;
      }
      const t = tNext!;
      ti++;
      const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
      let side: 1 | -1 | 0 = mid === null ? 0 : t.price > mid + 1e-9 ? 1 : t.price < mid - 1e-9 ? -1 : 0;
      if (side === 0) side = lastPx === null || t.price === lastPx ? lastSide : t.price > lastPx ? 1 : -1;
      if (side === 1) bv += t.size;
      else if (side === -1) sv += t.size;
      if (side !== 0) lastSide = side;
      lastPx = t.price;
      p = t.price;
      v += t.size;
    }
    steps.push({ s: (k + 1) * STEP_S, p, v, bid, ask, bv, sv });
  }
  return { steps, trades: trades.length, quotes: inWindow };
}

export function dayLabel(m: Pick<DayMeta, 'symbol' | 'day' | 'from' | 'to' | 'feed'>): string {
  const d = new Date(`${m.day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `${m.symbol} · ${d} · ${m.from}–${m.to} ET · recorded (${m.feed.toUpperCase()})`;
}

/** Recorded days are kept beside the community's state, one file each. */
export class DayFiles {
  private cache = new Map<string, Step[]>();
  constructor(private readonly dir: string) {}
  save(id: string, steps: Step[]): void {
    mkdirSync(this.dir, { recursive: true });
    const f = join(this.dir, `${id}.json`);
    writeFileSync(`${f}.tmp`, JSON.stringify(steps));
    replaceFile(`${f}.tmp`, f);
    this.cache.set(id, steps);
  }
  load(id: string): Step[] {
    let s = this.cache.get(id);
    if (!s) this.cache.set(id, (s = JSON.parse(readFileSync(join(this.dir, `${id}.json`), 'utf8')) as Step[]));
    return s;
  }
}
