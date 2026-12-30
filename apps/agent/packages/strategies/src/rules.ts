/**
 * Runs a strategy that is data (0.28.0, ADR-0029): the rules in a StrategySpec, on finished candles only, through the
 * same Strategy interface as the built-in ones. Each candle it says which condition held and which did not.
 *
 * Indicators start from the day's pre-market candles (0.29.0); VWAP and average volume count from the open, as on the
 * chart: the pre-market's thin volume says nothing about the session's.
 *
 * Steps to remember (0.30.0) are looked at first, in their order. They start off every day, and on every reset; the
 * session's candles that went by while the strategy was not asked (switched off, chosen later, still warming up) are
 * caught up with, as if nothing was held.
 *
 * Then, on a finished candle, in this order: the way out (stop, target, time, exit rules), then the signal the other way
 * (turn round, if the strategy flips), then an entry when flat. With both a long and a short signal when flat, it waits.
 */
import { isCompare, type StrategyCondition, type StrategyIndicator, type StrategyOperand, type StrategyRules, type StrategyWhen } from "@tp/contracts";
import type { ChartBar, OrderIntent, Strategy, StrategyBarFeedback, StrategyBarResult, StrategyContext } from "@ta/shared";
import { conditionText, distanceText, indicatorText, operandText } from "./describe.js";
import { bollingerAt, emaSeries, highestHigh, lowestLow, macdSeries, round, rsiSeries, smaAt } from "./indicators.js";

type Series = Record<string, (i: number) => number>;

/** Candles an indicator needs before its value (and the one before it) means something. */
function needs(i: StrategyIndicator): number {
  switch (i.type) {
    case "macd":
      return i.slow + i.signal + 2;
    case "rsi":
    case "atr":
      return i.period + 3;
    case "vwap":
      return 2;
    default:
      return i.period + 2;
  }
}
export function warmupOf(r: StrategyRules): number {
  if (r.warmup) return r.warmup;
  const back = [...r.long, ...r.short, ...r.exitLong, ...r.exitShort, ...(r.steps ?? []).flatMap((s) => [...s.on, ...s.off])].flat().filter(isCompare).flatMap((c) => [c.a, c.b]).reduce((m, o) => Math.max(m, o.k === "num" ? 0 : (o.ago ?? 0)), 0);
  return Math.max(2, ...r.indicators.map(needs)) + back;
}

function series(ind: StrategyIndicator, bars: ChartBar[], closes: number[], open: number): Series {
  switch (ind.type) {
    case "ema": {
      const s = emaSeries(closes, ind.period);
      return { value: (i) => s[i] ?? NaN };
    }
    case "sma":
      return { value: (i) => smaAt(closes, ind.period, i) ?? NaN };
    case "bb": {
      const at = (i: number) => bollingerAt(closes, i, ind.period, ind.mult);
      return { upper: (i) => at(i)?.upper ?? NaN, mid: (i) => at(i)?.mid ?? NaN, lower: (i) => at(i)?.lower ?? NaN };
    }
    case "rsi": {
      const s = rsiSeries(closes, ind.period);
      // Two decimals, as the built-in RSI strategies compare it.
      return { value: (i) => (Number.isFinite(s[i]) ? round(s[i]!, 2) : NaN) };
    }
    case "macd": {
      const m = macdSeries(closes, ind.fast, ind.slow, ind.signal);
      return { macd: (i) => m.macd[i] ?? NaN, signal: (i) => m.signal[i] ?? NaN, hist: (i) => m.hist[i] ?? NaN };
    }
    case "vwap": {
      let pv = 0;
      let v = 0;
      const s = bars.map((b, i) => {
        if (i < open) return NaN;
        pv += ((b.high + b.low + b.close) / 3) * b.volume;
        v += b.volume;
        return v ? pv / v : NaN;
      });
      return { value: (i) => s[i] ?? NaN };
    }
    case "atr": {
      const tr = bars.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1]!.close), Math.abs(b.low - bars[i - 1]!.close)) : b.high - b.low));
      const s: number[] = [];
      tr.forEach((x, i) => s.push(i < ind.period - 1 ? NaN : i === ind.period - 1 ? tr.slice(0, ind.period).reduce((a, y) => a + y, 0) / ind.period : (s[i - 1]! * (ind.period - 1) + x) / ind.period));
      return { value: (i) => s[i] ?? NaN };
    }
    case "range":
      return { high: (i) => (i < ind.period ? NaN : highestHigh(bars, i - ind.period, i - 1)), low: (i) => (i < ind.period ? NaN : lowestLow(bars, i - ind.period, i - 1)) };
    case "volavg":
      return { value: (i) => (i - open < ind.period ? NaN : bars.slice(i - ind.period, i).reduce((a, b) => a + b.volume, 0) / ind.period) };
  }
}

const ny = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** New York time at which a one-minute candle is finished, HH:MM. */
export const finishedAt = (bar: { time: number }): string => ny.format(new Date((bar.time + 60) * 1000));

/** Where the regular session begins in a day's candles; 0 when they all belong to it. */
function openIndex(bars: ChartBar[]): number {
  const last = bars.at(-1)!;
  const [h, m] = finishedAt(last).split(":").map(Number);
  const open = last.time + 60 - (h! * 60 + m! - 570) * 60;
  const i = bars.findIndex((b) => b.time >= open);
  return i < 0 ? 0 : i;
}

export function createRulesStrategy(opts: { id: string; version: string; qty: number; rules: StrategyRules }): Strategy {
  const { rules } = opts;
  const need = warmupOf(rules);
  const byId = new Map(rules.indicators.map((i) => [i.id, i]));
  const steps = rules.steps ?? [];
  /** The steps that are on, with the candle on which that last held and the one they went on with; and which candles they have seen. */
  let on = new Map<string, { held: number; since: number }>();
  let was = new Set<string>();
  let seen = { first: 0, last: 0 };
  return {
    id: opts.id,
    version: opts.version,
    // No limit of its own: the desk's quantity and maximum position are the person's.
    mandate: { instruments: [], maxPositionShares: opts.qty, maxOrderQty: opts.qty, maxDailyLossUsd: 0 },
    onBar(ctx: StrategyContext): StrategyBarResult {
      const bars = ctx.bars;
      const i = bars.length - 1;
      const bar = bars[i]!;
      const pos = ctx.positionQty;
      const qty = Number(ctx.params.qty ?? opts.qty);
      const base: Record<string, number | string | boolean | null> = { close: round(bar.close), open: round(bar.open), high: round(bar.high), low: round(bar.low), volume: bar.volume, positionQty: pos, orderQty: qty, strategyId: opts.id };
      const say = (verdict: StrategyBarFeedback["verdict"], summary: string, detailLines: string[], intents: OrderIntent[] = [], ind = base): StrategyBarResult => ({ intents, feedback: { verdict, summary, detailLines, indicators: ind } });

      const closes = bars.map((b) => b.close);
      const open = openIndex(bars);
      const all = new Map(rules.indicators.map((x) => [x.id, series(x, bars, closes, open)]));
      const value = (o: StrategyOperand, back = 0, now = i): number => {
        if (o.k === "num") return o.value;
        const at = now - (o.ago ?? 0) - back;
        if (at < 0) return NaN;
        if (o.k === "price") return bars[at]![o.field];
        const s = all.get(o.id)!;
        return (o.out ? s[o.out]! : Object.values(s)[0]!)(at);
      };
      const holds = (c: StrategyCondition, now = i, held = pos, last = ctx.lastSide): boolean => {
        if (!isCompare(c)) {
          if (c.k === "step") return (c.before ? was : on).has(c.id) === c.is && (!c.for || now - (on.get(c.id)?.since ?? now) + 1 >= c.for);
          if (c.k === "holding") return (c.side === "long" ? held > 0 : c.side === "short" ? held < 0 : held === 0) === c.is;
          return (last === c.side) === c.is;
        }
        const [a, b] = [value(c.a, 0, now), value(c.b, 0, now)];
        if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
        switch (c.op) {
          case ">":
            return a > b;
          case ">=":
            return a >= b;
          case "<":
            return a < b;
          case "<=":
            return a <= b;
          case "within":
            return Math.abs(a - b) <= (c.tol ?? 0);
          default: {
            const [a0, b0] = [value(c.a, 1, now), value(c.b, 1, now)];
            if (!Number.isFinite(a0) || !Number.isFinite(b0)) return false;
            return c.op === "crossesAbove" ? a0 <= b0 && a > b : a0 >= b0 && a < b;
          }
        }
      };
      const met = (w: StrategyWhen) => w.find((g) => g.every((c) => holds(c)));

      if (steps.length) {
        // Another day, or the same one again from an earlier candle: nothing is remembered.
        if (seen.first !== bars[open]!.time || seen.last >= bar.time) {
          on = new Map();
          seen = { first: bars[open]!.time, last: 0 };
        }
        for (let j = Math.max(open, need - 1); j <= i; j++) {
          if (bars[j]!.time <= seen.last) continue;
          was = new Set(on.keys());
          const [held, last] = j === i ? [pos, ctx.lastSide] : [0, null];
          const hit = (w: StrategyWhen) => w.some((g) => g.every((c) => holds(c, j, held, last)));
          for (const s of steps) {
            const at = on.get(s.id);
            if (at && s.lasts && j - at.held > s.lasts) on.delete(s.id);
            if (on.has(s.id) && hit(s.off)) on.delete(s.id);
            else if (hit(s.on)) on.set(s.id, { held: j, since: on.get(s.id)?.since ?? j });
          }
        }
        seen.last = bar.time;
      }

      // The log's columns: the first indicator's values, as the built-in strategies fill them.
      const first = rules.indicators[0];
      const outs = first ? Object.entries(all.get(first.id)!).map(([k, f]) => [k, f(i)] as const) : [];
      const ind = { ...base };
      for (const x of rules.indicators) for (const [k, f] of Object.entries(all.get(x.id)!)) ind[k === "value" ? x.id : `${x.id}.${k}`] = Number.isFinite(f(i)) ? round(f(i)) : null;
      for (const s of steps) ind[`step.${s.name ?? s.id}`] = on.has(s.id);
      const second = rules.indicators[1];
      const fast = outs[0]?.[1];
      const slow = first?.type === "bb" ? outs[2]?.[1] : outs.length > 1 ? outs[1]![1] : second ? Object.values(all.get(second.id)!)[0]!(i) : undefined;
      if (fast !== undefined && Number.isFinite(fast)) ind.emaFast = round(fast);
      if (slow !== undefined && Number.isFinite(slow)) {
        ind.emaSlow = round(slow);
        if (Number.isFinite(fast)) ind.separation = round(fast! - slow);
      }

      if (bars.length < need) return say("warmup", `Warmup — ${bars.length} of ${need} candles`, [`Decides from candle ${need} on: ${rules.indicators.map(indicatorText).join(", ") || "no indicators"}.`], [], { ...ind, barsRevealed: bars.length, barsNeeded: need });

      const n = (x: number) => (Number.isFinite(x) ? String(round(x)) : "—");
      const line = (c: StrategyCondition) => `${holds(c) ? "✓" : "✗"} ${conditionText(c, byId, steps)}${isCompare(c) ? ` (${n(value(c.a))} vs ${n(value(c.b))})` : ""}`;
      const lines = (what: string, w: StrategyWhen) => w.map((g, k) => `${what}${w.length > 1 ? ` ${k + 1}` : ""}: ${g.map(line).join(" · ")}`);
      const why = (g: StrategyCondition[]) => g.map((c) => conditionText(c, byId, steps)).join(" and ");
      const clock = finishedAt(bar);
      const symbol = bar.symbol;
      const flatten = (reason: string): OrderIntent => ({ symbol, side: pos > 0 ? "long" : "short", action: "flatten", qty: Math.abs(pos), type: "market", reason });
      const enter = (side: "long" | "short", reason: string): OrderIntent => ({ symbol, side, action: "enter", qty, type: "market", reason });

      const longNow = met(rules.long);
      const shortNow = met(rules.short);
      const late = rules.flatAt !== undefined && clock >= rules.flatAt;
      const lossWait = rules.waitAfterLossMin && ctx.lastLossMs ? rules.waitAfterLossMin - (bar.time * 1000 + 60_000 - ctx.lastLossMs) / 60_000 : 0;
      // Why no entry now, whatever the signals say.
      const shut = late
        ? `flat from ${rules.flatAt}`
        : rules.from && clock < rules.from
          ? `entries from ${rules.from}`
          : rules.to && clock > rules.to
            ? `entries until ${rules.to}`
            : rules.maxTrades && (ctx.entries ?? 0) >= rules.maxTrades
              ? `${rules.maxTrades} trades made: no more today`
              : lossWait > 0
                ? `waiting ${Math.ceil(lossWait)} more minutes after a loss`
                : "";

      if (pos !== 0) {
        const long = pos > 0;
        const away = (d: { unit: "usd" | "pct"; value: number }) => (d.unit === "usd" ? d.value : ((ctx.avgEntry ?? 0) * d.value) / 100);
        let out = "";
        if (ctx.avgEntry && rules.stop) {
          const at = long ? ctx.avgEntry - away(rules.stop) : ctx.avgEntry + away(rules.stop);
          if (long ? bar.low <= at : bar.high >= at) out = `stop: the candle reached ${round(at)}, ${distanceText(rules.stop)} from the entry at ${round(ctx.avgEntry)}`;
        }
        if (!out && ctx.avgEntry && rules.target) {
          const at = long ? ctx.avgEntry + away(rules.target) : ctx.avgEntry - away(rules.target);
          if (long ? bar.high >= at : bar.low <= at) out = `target: the candle reached ${round(at)}, ${distanceText(rules.target)} from the entry at ${round(ctx.avgEntry)}`;
        }
        if (!out && late) out = `time: flat at ${rules.flatAt}`;
        const other = long ? shortNow : longNow;
        if (!out && other && rules.onOpposite === "flip" && !shut) {
          const side = long ? "short" : "long";
          const r = why(other);
          return say(`enter_${side}`, `TURN ${side.toUpperCase()} ×${qty} — ${r}`, lines(long ? "Short" : "Long", long ? rules.short : rules.long), [flatten(`turn ${side}: ${r}`), enter(side, r)], ind);
        }
        const exit = met(long ? rules.exitLong : rules.exitShort);
        if (!out && exit) out = why(exit);
        // The other signal at a time when it may not enter: it still ends this position.
        if (!out && other && rules.onOpposite === "flip") out = `${long ? "short" : "long"} signal (${shut}): out only`;
        const looked = [...lines("Exit", long ? rules.exitLong : rules.exitShort), ...(rules.onOpposite === "flip" ? lines(long ? "Short" : "Long", long ? rules.short : rules.long) : [])];
        if (out) return say(long ? "flatten_long" : "flatten_short", `${long ? "SELL" : "COVER"} ×${Math.abs(pos)} — ${out}`, looked, [flatten(out)], ind);
        return say("hold", `HOLD ${long ? "LONG" : "SHORT"} — no exit yet`, looked, [], ind);
      }

      const looked = [...lines("Long", rules.long), ...lines("Short", rules.short)];
      if (longNow && shortNow) return say("hold", "HOLD FLAT — long and short at once: waits", looked, [], ind);
      const now = longNow ?? shortNow;
      if (now && shut) return say("hold", `HOLD FLAT — ${longNow ? "long" : "short"} signal, but ${shut}`, looked, [], ind);
      if (now) {
        const side = longNow ? "long" : "short";
        return say(`enter_${side}`, `${longNow ? "BUY" : "SHORT"} ×${qty} — ${why(now)}`, looked, [enter(side, why(now))], ind);
      }
      return say("hold", `HOLD FLAT — no signal${shut ? ` (${shut})` : ""}`, looked, [], ind);
    },
  };
}
export { conditionText, indicatorText, operandText };
