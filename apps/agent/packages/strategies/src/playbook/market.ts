/**
 * The playbook's words, measured on candles (0.33.0). Everything at a candle uses that candle and the ones before it,
 * never a later one. Indicators start from the day's pre-market candles; VWAP, the day's high and low and what is
 * normal for volume count from the open, as on the chart.
 */
import type { ChartBar } from "@ta/shared";
import { bollingerAt, emaSeries, highestHigh, lowestLow, macdSeries, round, rsiSeries, smaAt } from "../indicators.js";
import { eventOf, SWING } from "./events.js";
import { type Atom, type Cond, type Dist, type Level, LINE, type Memory } from "./lang.js";

const ny = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** New York time at which a one-minute candle is finished, HH:MM. */
export const doneAt = (sec: number): string => ny.format(new Date((sec + 60) * 1000));
export const startsAt = (sec: number): string => ny.format(new Date(sec * 1000));
/** Whether a playbook gets in when this candle closes, by its entries line. */
export const inHours = (book: { from?: string | undefined; to?: string | undefined }, bar: { time: number }): boolean => {
  if (!book.from && !book.to) return true;
  const at = startsAt(bar.time + 60);
  return (!book.from || at >= book.from) && (!book.to || at <= book.to);
};
const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));

/** What a condition may need besides the candles. */
export interface Around {
  /** The candle of the stage before: what is counted, is counted after it. -1: from the open. */
  after: number;
  /** The candle the pattern began on. */
  from: number;
  /** The candle each stage began on, by its number. */
  starts?: readonly (number | undefined)[];
  /** How much is given away, in ATRs (0.35.0). Below 0: more than what is written is asked. */
  give?: number;
  held: number;
  /** The candle the position was filled on (0.40.0). */
  since?: number;
  last: "long" | "short" | null;
  past: (setup: string, n: number) => boolean;
  /** What is remembered, as it stands. */
  mem?: Remembered;
}
export const NOTHING: Around = { after: -1, from: 0, held: 0, last: null, past: () => false };

/** What a playbook remembers through a day (0.37.0), as rules remember their steps: looked at in order, one change a candle. */
export class Remembered {
  private on = new Map<string, { held: number; since: number }>();
  private was = new Set<string>();
  constructor(readonly all: readonly Memory[]) {}
  step(m: Market, j: number, held: number, last: "long" | "short" | null): void {
    this.was = new Set(this.on.keys());
    const x: Around = { after: -1, from: 0, held, last, past: () => false, mem: this };
    for (const s of this.all) {
      const at = this.on.get(s.name);
      if (at && s.lasts && j - at.held > s.lasts) this.on.delete(s.name);
      if (this.on.has(s.name) && s.off && m.holds(s.off, j, x)) this.on.delete(s.name);
      else if (m.holds(s.on, j, x)) this.on.set(s.name, { held: j, since: this.on.get(s.name)?.since ?? j });
    }
  }
  asks(a: Extract<Atom, { w: "mem" }>, j: number): boolean {
    return (a.before ? this.was : this.on).has(a.name) === a.is && (!a.n || j - (this.on.get(a.name)?.since ?? j) + 1 >= a.n);
  }
}

export class Market {
  bars: ChartBar[] = [];
  open = 0;
  /** The first candle anything is decided on: what is counted in a row, is counted from there. */
  start = 0;
  private closes: number[] = [];
  private memo = new Map<string, number[]>();
  private bb = new Map<number, { upper: number; middle: number; lower: number }>();

  constructor(readonly bands: { period: number; mult: number }) {}

  /** The day so far; called again as candles come. */
  see(bars: ChartBar[], open: number): this {
    if (bars[0]?.time !== this.bars[0]?.time || open !== this.open || bars.length < this.closes.length) this.bb.clear();
    this.bars = bars;
    this.open = this.start = open;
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
      // Two decimals, as the rules and the built-in strategies compare it.
      case "rsi": {
        const v = this.series(`rsi${l.n}`, () => rsiSeries(this.closes, l.n!))[j] ?? NaN;
        return Number.isFinite(v) ? round(v, 2) : NaN;
      }
      case "xupper":
      case "xmiddle":
      case "xlower": {
        const x = bollingerAt(this.closes, j, l.n!, l.m!);
        return x ? (l.k === "xupper" ? x.upper : l.k === "xmiddle" ? x.mid : x.lower) : NaN;
      }
      case "macdline":
      case "macdsignal":
      case "macdhist": {
        const out = l.k === "macdline" ? "macd" : l.k === "macdsignal" ? "signal" : "hist";
        return this.series(`${l.k}${l.n}/${l.slow}/${l.m}`, () => macdSeries(this.closes, l.n!, l.slow!, l.m!)[out])[j] ?? NaN;
      }
      case "watr":
        return this.series(`watr${l.n}`, () => {
          const tr = this.bars.map((x, i) => (i ? Math.max(x.high - x.low, Math.abs(x.high - this.bars[i - 1]!.close), Math.abs(x.low - this.bars[i - 1]!.close)) : x.high - x.low));
          const out: number[] = [];
          const n = l.n!;
          tr.forEach((x, i) => out.push(i < n - 1 ? NaN : i === n - 1 ? tr.slice(0, n).reduce((a, y) => a + y, 0) / n : (out[i - 1]! * (n - 1) + x) / n));
          return out;
        })[j] ?? NaN;
      case "rhigh":
        return j < l.n! ? NaN : highestHigh(this.bars, j - l.n!, j - 1);
      case "rlow":
        return j < l.n! ? NaN : lowestLow(this.bars, j - l.n!, j - 1);
      case "volavg":
        return j - this.open < l.n! ? NaN : this.bars.slice(j - l.n!, j).reduce((a, x) => a + x.volume, 0) / l.n!;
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
      // The first minutes' high and low, once they are over.
      case "orhigh":
      case "orlow": {
        const until = (this.bars[this.open]?.time ?? 0) + l.n! * 60;
        if (j < this.open || b.time < until) return NaN;
        const s = this.series(`${l.k}${l.n}`, () => {
          const w = this.bars.slice(this.open).filter((x) => x.time < until);
          return [l.k === "orhigh" ? Math.max(...w.map((x) => x.high)) : Math.min(...w.map((x) => x.low))];
        });
        return s[0]!;
      }
      case "sopen":
        return j >= this.open ? (this.bars[this.open]?.open ?? NaN) : NaN;
      case "swinghigh":
      case "swinglow": {
        const at = this.swings(j - 1, l.k === "swinghigh").at(-1);
        return at === undefined ? NaN : l.k === "swinghigh" ? this.bars[at]!.high : this.bars[at]!.low;
      }
      // Every half dollar under 20, every dollar under 100, every five above.
      case "round": {
        const by = b.close < 20 ? 0.5 : b.close < 100 ? 1 : 5;
        return Math.round(b.close / by) * by;
      }
      // A pullback begins at the pattern's farthest candle: its low is the lowest since the high, and the other way round.
      case "pulllow":
      case "pullhigh": {
        const w = this.bars.slice(from, j + 1);
        const low = l.k === "pulllow";
        let top = 0;
        w.forEach((x, i) => (low ? x.high >= w[top]!.high : x.low <= w[top]!.low) && (top = i));
        const after = w.slice(Math.min(top + 1, w.length - 1));
        return low ? Math.min(...after.map((x) => x.low)) : Math.max(...after.map((x) => x.high));
      }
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
  /** Candles that stand out from the three on either side of them, up to j, as they are known at j. */
  swings(j: number, high: boolean): number[] {
    const all = this.series(high ? "swinghighs" : "swinglows", () => {
      const out: number[] = [];
      const v = (k: number) => (high ? this.bars[k]!.high : -this.bars[k]!.low);
      for (let i = SWING; i < this.bars.length - SWING; i++) {
        let stands = true;
        // Two alike count once, as the first.
        for (let k = 1; k <= SWING && stands; k++) stands = v(i) > v(i - k) && v(i) >= v(i + k);
        if (stands) out.push(i);
      }
      return out;
    });
    return all.filter((i) => i + SWING <= j);
  }
  size(d: Dist, j: number): number {
    return d.unit === "atr" ? d.v * this.atr(j) : d.v;
  }
  value(l: Level, now: number, from = 0): number {
    const j = now - (l.ago ?? 0);
    if (j < 0) return NaN;
    const v = this.raw(l, j, from) + (l.add ? this.size(l.add, j) : 0);
    return l.change ? v - (this.raw(l, j - l.change, from) + (l.add ? this.size(l.add, j) : 0)) : v;
  }

  /** The upper band is touched from below and the lower from above, however far the candle goes; other lines by being crossed. `give`: near enough. */
  touch(at: Level, j: number, from = 0, give = 0): boolean {
    const b = this.bars[j]!;
    const v = this.value(at, j, from);
    const by = give ? give * this.atr(j) : 0;
    if (at.k === "upper") return b.high >= v - by;
    if (at.k === "lower") return b.low <= v + by;
    if (b.low <= v + Math.max(0, by) && b.high >= v - Math.max(0, by)) return true;
    const p = this.bars[j - 1];
    const w = this.value(at, j - 1, from);
    return !!p && ((p.close < w && b.close > v) || (p.close > w && b.close < v));
  }
  near(at: Level, by: Dist, j: number, from = 0, give = 0): boolean {
    const b = this.bars[j]!;
    const v = this.value(at, j, from);
    const d = b.low > v ? b.low - v : b.high < v ? v - b.high : Number.isFinite(v) ? 0 : NaN;
    return d <= this.size(by, j) + (give ? give * this.atr(j) : 0);
  }
  /**
   * Candles walked along a line so far, counted after `after`: from a touch on; one candle away from it is still
   * walking, two in a row are not, nor is one that goes back to the middle band. Lines other than the outer bands are
   * walked by staying within half an ATR of them. Loosely, two or three candles in a row may be away.
   */
  walked(at: Level, j: number, after: number, from = 0, give = 0): number {
    const outer = at.k === "upper" || at.k === "lower";
    const on = (k: number) => (outer ? this.touch(at, k, from, give) : this.near(at, { v: 0.5, unit: "atr" }, k, from, give));
    const back = (k: number) => outer && (at.k === "lower" ? this.bars[k]!.high >= this.band(k).middle : this.bars[k]!.low <= this.band(k).middle);
    const may = 1 + (give >= 0.35 ? 1 : 0) + (give >= 0.6 ? 1 : 0);
    let n = 0;
    let away = 0;
    for (let k = Math.max(after + 1, this.open, 0); k <= j; k++) {
      if (n) {
        away = on(k) ? 0 : away + 1;
        // Looked for loosely, a candle that ends one walk may begin the next.
        n = back(k) || away > may ? (give > 0 && on(k) ? 1 : 0) : n + 1;
      } else if (on(k)) [n, away] = [1, 0];
    }
    return n && on(j) ? n : 0;
  }

  atom(a: Atom, j: number, x: Around): boolean {
    const b = this.bars[j]!;
    const p = this.bars[j - 1];
    const from = (l: Level) => (l.since ? (x.starts?.[l.since] ?? x.from) : x.from);
    const v = (l: Level, k = j) => this.value(l, k, from(l));
    const first = Math.max(x.after, 0);
    /** What is given away: a distance, and a share of what is asked. */
    const g = x.give ?? 0;
    const G = g ? g * this.atr(j) : 0;
    const share = Math.max(0.1, 1 - 0.6 * g);
    /** So many candles of n have to do it. */
    const enough = (n: number) => (g > 0 ? Math.max(1, Math.ceil(n * share - 1e-9)) : n);
    switch (a.w) {
      case "touch":
        return this.touch(a.at, j, from(a.at), g);
      case "near":
        return this.near(a.at, a.by, j, from(a.at), g);
      case "turn": {
        if (!p) return false;
        const [now, was] = [v(a.at), v(a.at, j - 1)];
        const below = a.from ? a.from === "below" : p.close < was || (p.close === was && b.open < now);
        return below ? (b.high >= now - G && b.close < now) || (p.close >= was && b.close < now) : (b.low <= now + G && b.close > now) || (p.close <= was && b.close > now);
      }
      case "bounce": {
        if (!p) return false;
        const now = v(a.at);
        const d = this.size(a.by, j) + G;
        const above = a.from ? a.from === "above" : b.close > now;
        const two = j - 1 > x.after ? [p, b] : [b];
        // It was on that side already: coming through the line is not bouncing off it.
        const was = v(a.at, j - 1);
        if (above ? p.close < was - d : p.close > was + d) return false;
        const before = this.bars[j - 2];
        if (before && (above ? before.close < v(a.at, j - 2) - d : before.close > v(a.at, j - 2) + d)) return false;
        return above ? Math.min(...two.map((k) => k.low)) <= now + d && b.close > now && b.close > p.close : Math.max(...two.map((k) => k.high)) >= now - d && b.close < now && b.close < p.close;
      }
      case "retest": {
        const above = a.from === "above";
        const d = above ? 1 : -1;
        const now = v(a.at);
        if (!(d * (b.close - now) > 0) || !this.near(a.at, { v: 0.25, unit: "atr" }, j, from(a.at), g)) return false;
        // Through it lately, an ATR away since, and back at it.
        for (let k = j - 2; k > Math.max(this.open, j - 30); k--) {
          const [q, r] = [this.bars[k]!, this.bars[k - 1]];
          if (!r || !(d * (q.close - v(a.at, k)) > 0 && d * (r.close - v(a.at, k - 1)) <= 0)) continue;
          return this.bars.slice(k, j).some((c, i) => d * ((above ? c.high : c.low) - v(a.at, k + i)) >= share * this.atr(j));
        }
        return false;
      }
      case "reclaim": {
        const d = a.up ? 1 : -1;
        if (j < 3 || !(d * (b.close - v(a.at)) > -Math.max(0, G))) return false;
        const other = [1, 2, 3].filter((k) => d * (this.bars[j - k]!.close - v(a.at, j - k)) < 0).length;
        // Exactly: three closes on the other side, and this one back.
        return d * (this.bars[j - 1]!.close - v(a.at, j - 1)) < 0 && other >= (g >= 0.35 ? 2 : 3);
      }
      case "fail": {
        if (j < 3) return false;
        const d = a.up ? 1 : -1;
        const at = v(a.at, j - 2);
        const past = (k: number) => d * ((a.up ? this.bars[k]!.high : this.bars[k]!.low) - at) > -Math.max(0, G);
        // From this side of it, past it, and closed back within three candles.
        return d * (this.bars[j - 3]!.close - at) <= 0 && d * (b.close - at) < 0 && (past(j) || d * (p!.close - at) > 0);
      }
      case "walk":
        return this.walked(a.at, j, x.after, from(a.at), g) >= enough(a.n);
      case "hold": {
        if (j - a.n + 1 < first) return false;
        let on = 0;
        for (let k = j - a.n + 1; k <= j; k++) if (a.side === "above" ? this.bars[k]!.close > v(a.at, k) - G : this.bars[k]!.close < v(a.at, k) + G) on++;
        return on >= enough(a.n);
      }
      case "stay": {
        if (j - a.n + 1 < first) return false;
        const by = this.size(a.by, j) + G;
        let on = 0;
        for (let k = j - a.n + 1; k <= j; k++) if (Math.abs(this.bars[k]!.close - v(a.at, k)) <= by) on++;
        return on >= enough(a.n) && Math.abs(b.close - v(a.at)) <= by;
      }
      // Slowly one way: some way made, at most 0.3 ATR a candle over all, and no single jump of more than 1.5.
      case "drift": {
        if (j - a.n + 1 < first) return false;
        const d = a.up ? 1 : -1;
        const c = this.bars.slice(j - a.n + 1, j + 1).map((k) => (d * k.close) / this.atr(j));
        const net = c.at(-1)! - c[0]!;
        let jump = 0;
        for (let k = 1; k < c.length; k++) jump = Math.max(jump, c[k]! - c[k - 1]!);
        return net >= Math.max(0.5, 0.04 * a.n) * share && net <= (0.3 * a.n) / share && jump <= 1.5 / share;
      }
      // How much of the move so far was given back: from its farthest point, against all of it.
      case "retrace": {
        // Before the open there is no session to count from: the hour before, then.
        const start = x.after < 0 ? Math.max(j >= this.open ? this.open : 0, j - 60) : x.from;
        const w = this.bars.slice(start, j + 1);
        if (w.length < 2) return false;
        const far = (k: ChartBar) => (a.up ? k.high : -k.low);
        const near = (k: ChartBar) => (a.up ? k.low : -k.high);
        let top = 0;
        w.forEach((k, i) => far(k) >= far(w[top]!) && (top = i));
        if (top === w.length - 1) return false;
        const all = far(w[top]!) - Math.min(...w.slice(0, top + 1).map(near));
        const back = (100 * (far(w[top]!) - Math.min(...w.slice(top + 1).map(near)))) / all;
        return all >= share * this.atr(j) && back >= a.min * share && (a.max === undefined || back <= a.max / share);
      }
      case "row": {
        if (j - a.n + 1 < first) return false;
        const w = this.bars.slice(j - a.n + 1, j + 1).filter((k) => (a.up ? k.close > k.open : k.close < k.open));
        return w.length >= enough(a.n);
      }
      case "event":
        return j > 0 && eventOf(a.id).is(this, j, a.up, g);
      case "plateau": {
        if (j - a.n + 1 < first) return false;
        const c = this.bars.slice(j - a.n + 1, j + 1).map((k) => k.close);
        return Math.max(...c) - Math.min(...c) <= this.size(a.by, j) + G;
      }
      case "move": {
        const w = this.bars.slice(Math.max(first, j - a.n + 1), j + 1);
        return (a.up ? b.close - Math.min(...w.map((k) => k.low)) : Math.max(...w.map((k) => k.high)) - b.close) >= this.size(a.by, j) * share;
      }
      case "extreme": {
        if (j < a.n) return false;
        const w = this.bars.slice(j - a.n, j);
        return a.high ? b.high > Math.max(...w.map((k) => k.high)) - G : b.low < Math.min(...w.map((k) => k.low)) + G;
      }
      case "candle":
        return a.up ? b.close > b.open : b.close < b.open;
      case "trend":
        return a.up ? v(a.a) > v(a.a, j - a.n) : v(a.a) < v(a.a, j - a.n);
      case "lasting":
        if (j - a.n + 1 < Math.max(first, this.start)) return false;
        return this.bars.slice(j - a.n + 1, j + 1).filter((_b, i) => this.atom(a.a, j - a.n + 1 + i, x)).length >= enough(a.n) && (g > 0 || this.atom(a.a, j, x));
      case "apart":
        return Math.abs(v(a.a) - v(a.b)) <= a.tol + Math.max(0, LINE.has(a.a.k) || ["close", "high", "low"].includes(a.a.k) ? G : 0);
      case "mem":
        return !!x.mem?.asks(a, j);
      case "last":
        return (x.last === a.side) === a.is;
      case "held":
        return x.held !== 0 && x.since !== undefined && j - x.since + 1 >= a.n;
      case "holding":
        return (a.side === "long" ? x.held > 0 : a.side === "short" ? x.held < 0 : x.held === 0) === a.is;
      case "past":
        return x.past(a.setup, a.n) === a.is;
      case "pattern": {
        const n = j - x.from + 1;
        const tall = (v({ k: "pathigh" }) - v({ k: "patlow" })) / this.atr(j);
        return a.what === "longer" ? n > a.v * share : a.what === "shorter" ? n < a.v / share : a.what === "taller" ? tall > a.v * share : tall < a.v / share;
      }
      case "compare": {
        const at = (k: number): [number, number] => [v(a.a, k), a.b.k === "atr" && a.b.n !== undefined ? a.b.n * this.atr(k) : a.normal ? a.b.n! * this.normal(a.a.k, k) : v(a.b, k)];
        const [l, r] = at(j);
        // Near enough, in what is compared: a price in ATRs, RSI in points, a multiple of normal by its share. The clock is exact.
        const price = LINE.has(a.a.k) || ["close", "high", "low"].includes(a.a.k);
        const by = !g ? 0 : a.normal ? Math.abs(r) * 0.4 * g : a.a.k === "rsi" ? 12 * g : price ? G : 0;
        switch (a.op) {
          case ">":
            return l > r - by;
          case ">=":
            return l >= r - by;
          case "<":
            return l < r + by;
          case "<=":
            return l <= r + by;
          default: {
            const up = a.op === "crossesAbove";
            const [l0, r0] = at(j - 1);
            if (up ? l0 <= r0 && l > r + Math.max(0, -by) : l0 >= r0 && l < r - Math.max(0, -by)) return true;
            if (g <= 0) return false;
            // It came from the other side within a few candles, and is as good as across.
            if (!(up ? l > r - by : l < r + by)) return false;
            for (let k = 1; k <= 1 + Math.round(6 * g); k++) {
              const [q, s] = at(j - k);
              if (up ? q <= s - by : q >= s + by) return true;
            }
            return false;
          }
        }
      }
    }
  }
  holds(c: Cond, j: number, x: Around): boolean {
    // "not" is given away the other way: less of it is enough to be none.
    const no: Around = x.give ? { ...x, give: -x.give } : x;
    return c.some((g) => g.every((t) => (t.not ? !this.atom(t.atom, j, no) : this.atom(t.atom, j, x))));
  }
}
