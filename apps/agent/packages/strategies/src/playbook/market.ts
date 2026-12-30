/**
 * The playbook's words, measured on candles (0.33.0). Everything at a candle uses that candle and the ones before it,
 * never a later one. Indicators start from the day's pre-market candles; VWAP, the day's high and low and what is
 * normal for volume count from the open, as on the chart.
 */
import type { ChartBar } from "@ta/shared";
import { bollingerAt, emaSeries, macdSeries, rsiSeries, smaAt } from "../indicators.js";
import type { Atom, Cond, Dist, Level } from "./lang.js";

const ny = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** New York time at which a one-minute candle is finished, HH:MM. */
export const doneAt = (sec: number): string => ny.format(new Date((sec + 60) * 1000));
export const startsAt = (sec: number): string => ny.format(new Date(sec * 1000));
const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));

/** What a condition may need besides the candles. */
export interface Around {
  /** The candle of the stage before: what is counted, is counted after it. -1: from the open. */
  after: number;
  /** The candle the pattern began on. */
  from: number;
  held: number;
  last: "long" | "short" | null;
  past: (setup: string, n: number) => boolean;
}
export const NOTHING: Around = { after: -1, from: 0, held: 0, last: null, past: () => false };

export class Market {
  bars: ChartBar[] = [];
  open = 0;
  private closes: number[] = [];
  private memo = new Map<string, number[]>();
  private bb = new Map<number, { upper: number; middle: number; lower: number }>();

  constructor(readonly bands: { period: number; mult: number }) {}

  /** The day so far; called again as candles come. */
  see(bars: ChartBar[], open: number): this {
    if (bars[0]?.time !== this.bars[0]?.time || open !== this.open || bars.length < this.closes.length) this.bb.clear();
    this.bars = bars;
    this.open = open;
    this.closes = bars.map((b) => b.close);
    this.memo.clear();
    return this;
  }
  private series(key: string, make: () => number[]): number[] {
    let s = this.memo.get(key);
    if (!s) this.memo.set(key, (s = make()));
    return s;
  }
  band(j: number): { upper: number; middle: number; lower: number } {
    let b = this.bb.get(j);
    if (!b) {
      const x = bollingerAt(this.closes, j, this.bands.period, this.bands.mult);
      b = x ? { upper: x.upper, middle: x.mid, lower: x.lower } : { upper: NaN, middle: NaN, lower: NaN };
      this.bb.set(j, b);
    }
    return b;
  }
  atr(j: number): number {
    return (
      this.series("atr", () => {
        const out: number[] = [];
        this.bars.forEach((b, i) => {
          const p = this.bars[i - 1];
          const tr = p ? Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close)) : b.high - b.low;
          out.push(i ? out[i - 1]! + (tr - out[i - 1]!) / Math.min(14, i + 1) : tr);
        });
        return out;
      })[j] ?? NaN
    );
  }
  /** Over the candles before this one: what it is usually. */
  normal(k: string, j: number): number {
    const [n, first] = k === "atr" ? [60, 0] : [20, k === "volume" ? this.open : 0];
    let s = 0;
    let c = 0;
    for (let i = Math.max(first, j - n); i < j; i++) {
      const v = this.raw({ k }, i, 0);
      if (Number.isFinite(v)) {
        s += v;
        c++;
      }
    }
    return c >= 5 ? s / c : NaN;
  }
  private raw(l: Level, j: number, from: number): number {
    const b = this.bars[j];
    if (!b) return NaN;
    switch (l.k) {
      case "open":
      case "close":
      case "high":
      case "low":
      case "volume":
        return b[l.k];
      case "upper":
      case "middle":
      case "lower":
        return this.band(j)[l.k];
      case "width":
        return this.band(j).upper - this.band(j).lower;
      case "ema":
        return this.series(`ema${l.n}`, () => emaSeries(this.closes, l.n!))[j] ?? NaN;
      case "sma":
        return smaAt(this.closes, l.n!, j) ?? NaN;
      case "rsi":
        return this.series(`rsi${l.n}`, () => rsiSeries(this.closes, l.n!))[j] ?? NaN;
      case "macd":
        return this.series("macd", () => macdSeries(this.closes, 12, 26, 9).hist)[j] ?? NaN;
      case "atr":
        return this.atr(j);
      case "vwap":
        return (
          this.series("vwap", () => {
            let pv = 0;
            let v = 0;
            return this.bars.map((x, i) => {
              if (i < this.open) return NaN;
              pv += ((x.high + x.low + x.close) / 3) * x.volume;
              v += x.volume;
              return v ? pv / v : NaN;
            });
          })[j] ?? NaN
        );
      // The day's high and low as they stood before this candle: a candle can touch them, or pass them.
      case "dayhigh":
      case "daylow": {
        const s = this.series(l.k, () => {
          const f = l.k === "dayhigh" ? Math.max : Math.min;
          let m = NaN;
          return this.bars.map((x, i) => {
            const was = m;
            if (i >= this.open) m = Number.isNaN(m) ? (l.k === "dayhigh" ? x.high : x.low) : f(m, l.k === "dayhigh" ? x.high : x.low);
            return was;
          });
        });
        return s[j] ?? NaN;
      }
      case "prehigh":
        return this.open ? Math.max(...this.bars.slice(0, this.open).map((x) => x.high)) : NaN;
      case "prelow":
        return this.open ? Math.min(...this.bars.slice(0, this.open).map((x) => x.low)) : NaN;
      case "pathigh":
        return Math.max(...this.bars.slice(from, j + 1).map((x) => x.high));
      case "patlow":
        return Math.min(...this.bars.slice(from, j + 1).map((x) => x.low));
      case "time":
        return minutes(doneAt(b.time));
      case "num":
        return l.n!;
      default:
        return NaN;
    }
  }
  size(d: Dist, j: number): number {
    return d.unit === "atr" ? d.v * this.atr(j) : d.v;
  }
  value(l: Level, j: number, from = 0): number {
    if (j < 0) return NaN;
    const v = this.raw(l, j, from) + (l.add ? this.size(l.add, j) : 0);
    return l.change ? v - (this.raw(l, j - l.change, from) + (l.add ? this.size(l.add, j) : 0)) : v;
  }

  /** The upper band is touched from below and the lower from above, however far the candle goes; other lines by being crossed. */
  touch(at: Level, j: number, from = 0): boolean {
    const b = this.bars[j]!;
    const v = this.value(at, j, from);
    if (at.k === "upper") return b.high >= v;
    if (at.k === "lower") return b.low <= v;
    if (b.low <= v && b.high >= v) return true;
    const p = this.bars[j - 1];
    const w = this.value(at, j - 1, from);
    return !!p && ((p.close < w && b.close > v) || (p.close > w && b.close < v));
  }
  near(at: Level, by: Dist, j: number, from = 0): boolean {
    const b = this.bars[j]!;
    const v = this.value(at, j, from);
    const d = b.low > v ? b.low - v : b.high < v ? v - b.high : Number.isFinite(v) ? 0 : NaN;
    return d <= this.size(by, j);
  }
  /**
   * Candles walked along a line so far, counted after `after`: from a touch on; one candle away from it is still
   * walking, two in a row are not, nor is one that goes back to the middle band. Lines other than the outer bands are
   * walked by staying within half an ATR of them.
   */
  walked(at: Level, j: number, after: number, from = 0): number {
    const outer = at.k === "upper" || at.k === "lower";
    const on = (k: number) => (outer ? this.touch(at, k, from) : this.near(at, { v: 0.5, unit: "atr" }, k, from));
    const back = (k: number) => outer && (at.k === "lower" ? this.bars[k]!.high >= this.band(k).middle : this.bars[k]!.low <= this.band(k).middle);
    let n = 0;
    for (let k = Math.max(after + 1, this.open, 0); k <= j; k++) {
      if (n) n = back(k) || (!on(k) && !on(k - 1)) ? 0 : n + 1;
      else if (on(k)) n = 1;
    }
    return n && on(j) ? n : 0;
  }

  atom(a: Atom, j: number, x: Around): boolean {
    const b = this.bars[j]!;
    const p = this.bars[j - 1];
    const v = (l: Level, k = j) => this.value(l, k, x.from);
    const first = Math.max(x.after, 0);
    switch (a.w) {
      case "touch":
        return this.touch(a.at, j, x.from);
      case "near":
        return this.near(a.at, a.by, j, x.from);
      case "turn": {
        if (!p) return false;
        const [now, was] = [v(a.at), v(a.at, j - 1)];
        const below = a.from ? a.from === "below" : p.close < was || (p.close === was && b.open < now);
        return below ? (b.high >= now && b.close < now) || (p.close >= was && b.close < now) : (b.low <= now && b.close > now) || (p.close <= was && b.close > now);
      }
      case "bounce": {
        if (!p) return false;
        const now = v(a.at);
        const d = this.size(a.by, j);
        const above = a.from ? a.from === "above" : b.close > now;
        const two = j - 1 > x.after ? [p, b] : [b];
        // It was on that side already: coming through the line is not bouncing off it.
        const was = v(a.at, j - 1);
        if (above ? p.close < was - d : p.close > was + d) return false;
        const before = this.bars[j - 2];
        if (before && (above ? before.close < v(a.at, j - 2) - d : before.close > v(a.at, j - 2) + d)) return false;
        return above ? Math.min(...two.map((k) => k.low)) <= now + d && b.close > now && b.close > p.close : Math.max(...two.map((k) => k.high)) >= now - d && b.close < now && b.close < p.close;
      }
      case "walk":
        return this.walked(a.at, j, x.after, x.from) >= a.n;
      case "hold": {
        if (j - a.n + 1 < first) return false;
        for (let k = j - a.n + 1; k <= j; k++) if (!(a.side === "above" ? this.bars[k]!.close > v(a.at, k) : this.bars[k]!.close < v(a.at, k))) return false;
        return true;
      }
      case "plateau": {
        if (j - a.n + 1 < first) return false;
        const c = this.bars.slice(j - a.n + 1, j + 1).map((k) => k.close);
        return Math.max(...c) - Math.min(...c) <= this.size(a.by, j);
      }
      case "move": {
        const w = this.bars.slice(Math.max(first, j - a.n + 1), j + 1);
        return (a.up ? b.close - Math.min(...w.map((k) => k.low)) : Math.max(...w.map((k) => k.high)) - b.close) >= this.size(a.by, j);
      }
      case "extreme": {
        if (j < a.n) return false;
        const w = this.bars.slice(j - a.n, j);
        return a.high ? b.high > Math.max(...w.map((k) => k.high)) : b.low < Math.min(...w.map((k) => k.low));
      }
      case "candle":
        return a.up ? b.close > b.open : b.close < b.open;
      case "trend":
        return a.up ? v(a.a) > v(a.a, j - a.n) : v(a.a) < v(a.a, j - a.n);
      case "last":
        return (x.last === a.side) === a.is;
      case "holding":
        return (a.side === "long" ? x.held > 0 : a.side === "short" ? x.held < 0 : x.held === 0) === a.is;
      case "past":
        return x.past(a.setup, a.n) === a.is;
      case "pattern": {
        const n = j - x.from + 1;
        const tall = (v({ k: "pathigh" }) - v({ k: "patlow" })) / this.atr(j);
        return a.what === "longer" ? n > a.v : a.what === "shorter" ? n < a.v : a.what === "taller" ? tall > a.v : tall < a.v;
      }
      case "compare": {
        const at = (k: number): [number, number] => [v(a.a, k), a.b.k === "atr" && a.b.n !== undefined ? a.b.n * this.atr(k) : a.normal ? a.b.n! * this.normal(a.a.k, k) : v(a.b, k)];
        const [l, r] = at(j);
        switch (a.op) {
          case ">":
            return l > r;
          case ">=":
            return l >= r;
          case "<":
            return l < r;
          case "<=":
            return l <= r;
          default: {
            const [l0, r0] = at(j - 1);
            return a.op === "crossesAbove" ? l0 <= r0 && l > r : l0 >= r0 && l < r;
          }
        }
      }
    }
  }
  holds(c: Cond, j: number, x: Around): boolean {
    return c.some((g) => g.every((t) => this.atom(t.atom, j, x) !== !!t.not));
  }
}
