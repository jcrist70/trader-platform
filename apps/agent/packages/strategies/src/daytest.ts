/**
 * A strategy on stored days (0.28.0): it starts from the day's pre-market candles where there are any (0.29.0) and
 * decides on each finished candle of the regular session, exactly as in Trade Agent; its order is
 * filled at the next recorded candle's open; what is still open at the end goes at the last candle's close. No price
 * is made up. The cost (dollars a share, each way) stands for the spread and is always stated with the result.
 */
import type { StrategyResult, StrategySpec, StrategyTrade } from "@tp/contracts";
import type { ChartBar, Strategy, StrategyParams } from "@ta/shared";
import { strategyFrom } from "./templates.js";

export const DEFAULT_COST = 0.01;
const ny = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const hm = (sec: number) => ny.format(new Date(sec * 1000));
const cents = (x: number) => Math.round(x * 100) / 100;

type Done = StrategyTrade & { heldMin: number };

/** One day's regular-session candles, in order; `before`: the ones from before the open, seen but not decided on. */
export function testDay(strategy: Strategy, params: StrategyParams, qty: number, cost: number, day: string, bars: ChartBar[], before: ChartBar[] = []): Done[] {
  const seen: ChartBar[] = [...before];
  const done: Done[] = [];
  let pos: { side: "long" | "short"; qty: number; entry: number; at: number; why: string } | undefined;
  let entries = 0;
  let lastLossMs: number | null = null;
  let lastSide: "long" | "short" | null = null;
  const out = (px: number, at: number, why: string) => {
    if (!pos) return;
    const pl = cents((pos.side === "long" ? px - pos.entry : pos.entry - px) * pos.qty - 2 * cost * pos.qty);
    done.push({ day, side: pos.side, qty: pos.qty, in: hm(pos.at), entry: pos.entry, out: hm(at), exit: px, pl, why: pos.why, exitWhy: why, heldMin: Math.round((at - pos.at) / 60) });
    if (pl < 0) lastLossMs = at * 1000;
    pos = undefined;
  };
  bars.forEach((bar, i) => {
    seen.push(bar);
    const r = strategy.onBar({ nowMs: (bar.time + 60) * 1000, bars: seen, positionQty: pos ? (pos.side === "long" ? pos.qty : -pos.qty) : 0, avgEntry: pos?.entry ?? null, entries, lastLossMs, lastSide, cash: 100_000, params, log: () => undefined });
    const next = bars[i + 1];
    if (!r || !next) return;
    for (const o of r.intents) {
      if (o.action === "flatten" || o.action === "exit") out(next.open, next.time, o.reason);
      else if (!pos && (o.action === "enter" || o.action === "add")) {
        pos = { side: o.side, qty, entry: next.open, at: next.time, why: o.reason };
        entries += 1;
        lastSide = o.side;
      }
    }
  });
  const last = bars.at(-1);
  if (last) out(last.close, last.time + 60, "end of the day");
  return done;
}

/** Same numbers for the same trades, every time: the resampling is seeded. */
function dayRange(days: number[]): [number, number] | null {
  if (days.length < 5) return null;
  let a = 20261230;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const means = Array.from({ length: 2000 }, () => {
    let s = 0;
    for (let i = 0; i < days.length; i++) s += days[Math.floor(rnd() * days.length)]!;
    return s / days.length;
  }).sort((x, y) => x - y);
  return [cents(means[50]!), cents(means[1949]!)];
}

export function summarize(trades: Done[], daily: { pl: number }[], qty: number): StrategyResult["all"] {
  const wins = trades.filter((t) => t.pl > 0);
  const losses = trades.filter((t) => t.pl < 0);
  const net = cents(trades.reduce((s, t) => s + t.pl, 0));
  const lost = -losses.reduce((s, t) => s + t.pl, 0);
  let peak = 0;
  let equity = 0;
  let maxDrawdown = 0;
  for (const t of trades) {
    equity += t.pl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  const n = trades.length || 1;
  return {
    days: daily.length,
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    net,
    perTrade: cents(net / n),
    perShare: Math.round((net / n / qty) * 10_000) / 10_000,
    profitFactor: lost ? cents(wins.reduce((s, t) => s + t.pl, 0) / lost) : null,
    maxDrawdown: cents(maxDrawdown),
    avgHeldMin: Math.round(trades.reduce((s, t) => s + t.heldMin, 0) / n),
    daysUp: daily.filter((d) => d.pl > 0).length,
    dayRange: dayRange(daily.map((d) => d.pl)),
  };
}

export interface TestDay {
  day: string;
  feed: string;
}
/**
 * A spec over days, one at a time (each day's candles are read, used and let go). `load` gives a day's candles from
 * the pre-market on, or undefined for a day it has nothing for. `savedOn`: the day the version was saved; later days are also counted on their own.
 */
export async function testSpec(spec: StrategySpec, o: { symbol: string; days: TestDay[]; load: (d: TestDay) => Promise<ChartBar[] | undefined>; cost?: number; savedOn?: string | null; trades?: boolean }): Promise<StrategyResult> {
  const cost = o.cost ?? DEFAULT_COST;
  const trades: Done[] = [];
  const daily: StrategyResult["daily"] = [];
  const skipped: StrategyResult["skipped"] = [];
  let cold = 0;
  for (const d of [...o.days].sort((a, b) => a.day.localeCompare(b.day))) {
    const all = (await o.load(d).catch(() => undefined)) ?? [];
    const bars = all.filter((b) => hm(b.time) >= "09:30" && hm(b.time) < "16:00");
    const before = all.filter((b) => hm(b.time) < "09:30");
    if (!bars.length) {
      skipped.push({ day: d.day, why: "no candles stored" });
      continue;
    }
    // A new one a day: nothing is carried over.
    const { strategy, params } = strategyFrom(spec, "test", "0");
    if (!before.length) cold += 1;
    const got = testDay(strategy, params, spec.qty, cost, d.day, bars, before);
    trades.push(...got);
    daily.push({ day: d.day, feed: d.feed, trades: got.length, pl: cents(got.reduce((s, t) => s + t.pl, 0)) });
    await new Promise((r) => setTimeout(r, 0));
  }
  const strip = ({ heldMin: _h, ...t }: Done): StrategyTrade => t;
  const ranked = [...trades].sort((a, b) => a.pl - b.pl);
  const examples: StrategyResult["examples"] = [];
  // Chosen by rule, never by hand: the worst, the middle one and the best.
  if (ranked.length) examples.push({ label: "Worst trade", trade: strip(ranked[0]!) });
  if (ranked.length > 2) examples.push({ label: "Middle trade", trade: strip(ranked[Math.floor(ranked.length / 2)]!) });
  if (ranked.length > 1) examples.push({ label: "Best trade", trade: strip(ranked.at(-1)!) });
  const savedOn = o.savedOn ?? null;
  const later = savedOn ? daily.filter((d) => d.day > savedOn) : [];
  return {
    symbol: o.symbol,
    at: new Date().toISOString(),
    cost,
    all: summarize(trades, daily, spec.qty),
    after: later.length ? summarize(trades.filter((t) => t.day > savedOn!), later, spec.qty) : null,
    savedOn,
    cold,
    daily,
    skipped,
    examples,
    ...(o.trades ? { trades: trades.map(strip) } : {}),
  };
}
