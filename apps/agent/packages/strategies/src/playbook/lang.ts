/**
 * Playbook (0.33.0, ADR-0030): a strategy as a person tells it. Stages in order, what may repeat, what cancels, when to
 * get out and what is expected. One line, one thing. This file reads the text and says what is wrong with it, line by
 * line; market.ts measures the words on candles, run.ts trades it, find.ts looks for it on stored days.
 *
 * The text is the strategy: the sketch and the form write lines of it, and whatever they do not know stays as it is.
 */
import { eventNamed, eventText } from "./events.js";

export interface Level {
  /**
   * upper, middle, lower, ema, sma, vwap, dayhigh, daylow, prehigh, prelow, orhigh, orlow, sopen, swinghigh, swinglow, round,
   * open, close, high, low, pathigh, patlow, pullhigh, pulllow, rsi, macd, volume, width, atr, num, time;
   * and what rules can name (0.37.0): xupper, xmiddle, xlower (other bands: n, m), macdline, macdsignal, macdhist (n, slow,
   * m: signal), watr (Wilder's ATR of n), rhigh, rlow (of the last n candles, this one not counted), volavg
   */
  k: string;
  n?: number;
  m?: number;
  slow?: number;
  /** As it was so many candles before. */
  ago?: number;
  /** The pattern's high or low counted from this stage on, not from the first. */
  since?: number;
  /** Added to it: dollars, or ATRs. */
  add?: Dist;
  /** Its change over so many candles, not itself. */
  change?: number;
}
export interface Dist {
  v: number;
  unit: "usd" | "atr";
}
export type Atom =
  | { w: "touch"; at: Level }
  | { w: "near"; at: Level; by: Dist }
  | { w: "turn"; at: Level; from?: "above" | "below" }
  | { w: "bounce"; at: Level; by: Dist; from?: "above" | "below" }
  | { w: "walk"; at: Level; n: number }
  | { w: "hold"; side: "above" | "below"; at: Level; n: number }
  | { w: "plateau"; n: number; by: Dist }
  | { w: "move"; up: boolean; by: Dist; n: number }
  | { w: "compare"; a: Level; op: ">" | ">=" | "<" | "<=" | "crossesAbove" | "crossesBelow"; b: Level; /** times its own normal */ normal?: boolean }
  | { w: "apart"; a: Level; b: Level; tol: number }
  /** So many candles in a row, this one the last. */
  | { w: "lasting"; a: Atom; n: number }
  /** Something remembered: on or off now, or before this candle, or on for so many candles. */
  | { w: "mem"; name: string; is: boolean; before?: true; n?: number }
  | { w: "trend"; a: Level; up: boolean; n: number }
  | { w: "extreme"; high: boolean; n: number }
  | { w: "candle"; up: boolean }
  | { w: "stay"; at: Level; n: number; by: Dist }
  | { w: "drift"; up: boolean; n: number }
  | { w: "retrace"; up: boolean; min: number; max?: number }
  | { w: "row"; up: boolean; n: number }
  | { w: "reclaim"; at: Level; up: boolean }
  | { w: "fail"; at: Level; up: boolean }
  | { w: "retest"; at: Level; from: "above" | "below" }
  | { w: "event"; id: string; up: boolean }
  | { w: "last"; side: "long" | "short"; is: boolean }
  | { w: "holding"; side: "long" | "short" | "nothing"; is: boolean }
  /** A position, for so many candles (0.40.0): a way out by time. */
  | { w: "held"; n: number }
  | { w: "past"; setup: string; n: number; is: boolean }
  | { w: "pattern"; what: "longer" | "shorter" | "taller" | "lower"; v: number };
/** Any of these groups; in a group, all. */
export type Cond = { not?: boolean; atom: Atom }[][];

export interface Stage {
  line: number;
  cond: Cond;
  /** Start over when it has not come this many candles after the stage before it. */
  within?: number;
  /** How much is given away when it is looked for, in ATRs: 0 is exactly as written. */
  give: number;
  /** Said of this stage itself. */
  how?: Match;
}
/** Goes on when one thing happens and off when another does; other lines ask for it by its name (0.37.0). */
export interface Memory {
  name: string;
  line: number;
  on: Cond;
  off?: Cond;
  /** Forgotten so many candles after "on" last held. */
  lasts?: number;
}
export type Stop = { v: number; unit: "usd" | "atr" | "pct" } | { pattern: "high" | "low"; /** counted from this stage on, or from where the pullback began */ since?: number | "pullback"; add: Dist };
export type Target = { v: number; unit: "usd" | "atr" | "pct" | "risk" };
export interface Out {
  exits: { line: number; cond: Cond }[];
  stop?: Stop;
  target?: Target;
}
export interface Setup extends Out {
  name: string;
  /** undefined: only looked for, never traded. */
  side?: "long" | "short";
  line: number;
  stages: Stage[];
  repeat?: { from: number; to: number; min: number; max?: number };
  /** `before`: only while it waits for a stage before this one. */
  over: { cond: Cond; before?: number }[];
  back: { to: number; cond: Cond }[];
  only: { line: number; cond: Cond }[];
  expect?: { cond: Cond; within: number; line: number };
}
export interface Playbook extends Out {
  bands: { period: number; mult: number };
  /** How exactly the patterns are looked for, in ATRs given away. Never the ways out, the stops, the fills or the clock. */
  give: number;
  /** Both sides of a mirrored setup are here, the second with everything the other way round. */
  setups: Setup[];
  memory: Memory[];
  /** Candles before the first decision; without it, as many as its lines need. */
  warmup?: number;
  from?: string;
  to?: string;
  flatAt?: string;
  maxTrades?: number;
  waitAfterLossMin?: number;
  flip: boolean;
}
export interface Problem {
  line: number;
  message: string;
}

/**
 * How exactly a pattern is looked for (0.35.0). What is given away grows together: how near counts as there, how many
 * candles of a walk may miss, how much smaller a move may be, how much later a stage may come.
 */
export const MATCH = { exactly: 0, closely: 0.15, loosely: 0.35, "very loosely": 0.6 } as const;
export type Match = keyof typeof MATCH;
export const MATCHES = Object.keys(MATCH) as Match[];

const NEAR: Dist = { v: 0.25, unit: "atr" };
const PLATEAU: Dist = { v: 1, unit: "atr" };

class Wrong extends Error {}
const num = (s: string) => Number(s);

// ------------------------------------------------------------------ levels

const LEVELS: [RegExp, (m: RegExpExecArray) => Level][] = [
  [/^bb (\d+) (\d*\.?\d+) (upper|middle|lower)/, (m) => ({ k: `x${m[3]}`, n: num(m[1]!), m: num(m[2]!) })],
  [/^macd (\d+) (\d+) (\d+) (line|signal|histogram)/, (m) => ({ k: `macd${m[4] === "histogram" ? "hist" : m[4]}`, n: num(m[1]!), slow: num(m[2]!), m: num(m[3]!) })],
  [/^atr (\d+)/, (m) => ({ k: "watr", n: num(m[1]!) })],
  [/^(high|low) of (?:the )?last (\d+) candles?/, (m) => ({ k: `r${m[1]}`, n: num(m[2]!) })],
  [/^average volume (\d+)/, (m) => ({ k: "volavg", n: num(m[1]!) })],
  [/^(?:the )?upper(?: band)?/, () => ({ k: "upper" })],
  [/^(?:the )?(?:middle|mid)(?: band)?/, () => ({ k: "middle" })],
  [/^(?:the )?lower(?: band)?/, () => ({ k: "lower" })],
  [/^ema ?(\d+)/, (m) => ({ k: "ema", n: num(m[1]!) })],
  [/^sma ?(\d+)/, (m) => ({ k: "sma", n: num(m[1]!) })],
  [/^vwap/, () => ({ k: "vwap" })],
  [/^high of (?:the )?day/, () => ({ k: "dayhigh" })],
  [/^low of (?:the )?day/, () => ({ k: "daylow" })],
  [/^pre-?market high/, () => ({ k: "prehigh" })],
  [/^pre-?market low/, () => ({ k: "prelow" })],
  [/^opening (\d+)(?: minutes?)? (high|low)/, (m) => ({ k: m[2] === "high" ? "orhigh" : "orlow", n: num(m[1]!) })],
  [/^opening price/, () => ({ k: "sopen" })],
  [/^(?:last )?swing (high|low)/, (m) => ({ k: `swing${m[1]}` })],
  [/^round number/, () => ({ k: "round" })],
  [/^(?:the )?pullback(?:'s)? (high|low)/, (m) => ({ k: `pull${m[1]}` })],
  [/^(?:the )?pattern(?:'s)? (high|low)(?: since (?:stage )?(\d+))?/, (m) => ({ k: `pat${m[1]}`, ...(m[2] ? { since: num(m[2]) } : {}) })],
  [/^band width/, () => ({ k: "width" })],
  [/^rsi(?: ?(\d+))?/, (m) => ({ k: "rsi", n: m[1] ? num(m[1]) : 14 })],
  [/^macd(?: hist(?:ogram)?)?/, () => ({ k: "macd" })],
  [/^volume/, () => ({ k: "volume" })],
  [/^atr/, () => ({ k: "atr" })],
  [/^(close|open|high|low|price)\b/, (m) => ({ k: m[1] === "price" ? "close" : m[1]! })],
  [/^time/, () => ({ k: "time" })],
  [/^(\d{1,2}):(\d\d)/, (m) => ({ k: "num", n: num(m[1]!) * 60 + num(m[2]!) })],
  [/^-?\$?(\d*\.?\d+)/, (m) => ({ k: "num", n: num(m[0].replace("$", "")) })],
];
const dist = (v: string, atr?: string): Dist => ({ v: num(v.replace("$", "")), unit: atr ? "atr" : "usd" });
/** Reads a level off the front of `s`. */
function level(s: string): [Level, string] {
  for (const [re, f] of LEVELS) {
    const m = re.exec(s);
    if (!m) continue;
    let l = f(m);
    let rest = s.slice(m[0].length).trimStart();
    if (l.n !== undefined && ["ema", "sma", "rsi"].includes(l.k) && (l.n < 1 || l.n > 400)) throw new Wrong(`${l.k} takes 1 to 400 candles`);
    if (l.k.startsWith("or") && (l.n! < 1 || l.n! > 120)) throw new Wrong("the opening range takes 1 to 120 minutes");
    const add = /^([+-]) ?(\$?\d*\.?\d+)( atr)?/.exec(rest);
    if (add) {
      l = { ...l, add: { v: num(add[2]!.replace("$", "")) * (add[1] === "-" ? -1 : 1), unit: add[3] ? "atr" : "usd" } };
      rest = rest.slice(add[0].length).trimStart();
    }
    const ch = /^change (\d+)/.exec(rest);
    if (ch) {
      l = { ...l, change: num(ch[1]!) };
      rest = rest.slice(ch[0].length).trimStart();
    }
    const ago = /^(\d+) (?:candles? )?ago/.exec(rest);
    if (ago) {
      if (num(ago[1]!) > 50) throw new Wrong("at most 50 candles ago");
      if (num(ago[1]!)) l = { ...l, ago: num(ago[1]!) };
      rest = rest.slice(ago[0].length).trimStart();
    }
    return [l, rest];
  }
  throw new Wrong(`"${s.split(" ").slice(0, 3).join(" ")}" is not a level: upper band, middle, lower band, ema 9, sma 20, vwap, high of day, low of day, premarket high, opening 15 high, opening price, swing high, round number, pattern high, pullback low, close, high, low, rsi 14, volume, band width, or a price`);
}
export const LINE = new Set(["upper", "middle", "lower", "ema", "sma", "vwap", "dayhigh", "daylow", "prehigh", "prelow", "orhigh", "orlow", "sopen", "swinghigh", "swinglow", "round", "pathigh", "patlow", "pullhigh", "pulllow", "open", "num", "xupper", "xmiddle", "xlower", "rhigh", "rlow"]);
/** A level that is a price on the chart, and nothing left after it. */
function line(s: string): Level {
  const [l, rest] = level(s);
  if (rest) throw new Wrong(`what does "${rest}" mean here?`);
  if (!LINE.has(l.k)) throw new Wrong(`"${s}" is not a line on the chart`);
  return l;
}

// ------------------------------------------------------------------ conditions

const N = (s: string) => {
  const n = num(s);
  if (!Number.isInteger(n) || n < 1 || n > 390) throw new Wrong("candles: a whole number from 1 to 390");
  return n;
};
const many = (s: string, min: number) => {
  if (N(s) < min) throw new Wrong(`that takes at least ${min} candles`);
  return num(s);
};
const CANDLES = "(\\d+)(?: candles?| bars?| minutes?)?";
const WORDS: [RegExp, (m: RegExpExecArray) => Atom][] = [
  [/^touch(?:es)? (.+)$/, (m) => ({ w: "touch", at: line(m[1]!) })],
  [/^near (.+?)(?: by (\$?\d*\.?\d+)( atr)?)?$/, (m) => ({ w: "near", at: line(m[1]!), by: m[2] ? dist(m[2], m[3]) : NEAR })],
  [/^turns? at (.+?)(?: from (above|below))?$/, (m) => ({ w: "turn", at: line(m[1]!), ...(m[2] ? { from: m[2] as "above" } : {}) })],
  [/^bounces? (?:at|off) (.+?)(?: from (above|below))?(?: by (\$?\d*\.?\d+)( atr)?)?$/, (m) => ({ w: "bounce", at: line(m[1]!), by: m[3] ? dist(m[3], m[4]) : NEAR, ...(m[2] ? { from: m[2] as "above" } : {}) })],
  [new RegExp(`^walks? (.+?) for ${CANDLES}$`), (m) => ({ w: "walk", at: line(m[1]!), n: N(m[2]!) })],
  [new RegExp(`^holds? (above|below) (.+?) for ${CANDLES}$`), (m) => ({ w: "hold", side: m[1] as "above", at: line(m[2]!), n: N(m[3]!) })],
  [new RegExp(`^(?:holds?|stays?) at (.+?) for ${CANDLES}(?: by (\\$?\\d*\\.?\\d+)( atr)?)?$`), (m) => ({ w: "stay", at: line(m[1]!), n: N(m[2]!), by: m[3] ? dist(m[3], m[4]) : { v: 0.5, unit: "atr" } })],
  [new RegExp(`^drifts? (up|down) for ${CANDLES}$`), (m) => ({ w: "drift", up: m[1] === "up", n: many(m[2]!, 3) })],
  [/^(pull|bounce)s? back (\d+)%(?: to (\d+)%)?$/, (m) => ({ w: "retrace", up: m[1] === "pull", min: num(m[2]!), ...(m[3] ? { max: num(m[3]) } : {}) })],
  [/^(\d+) (green|red) candles in a row$/, (m) => ({ w: "row", up: m[2] === "green", n: many(m[1]!, 2) })],
  [/^(reclaim|lose)s? (.+)$/, (m) => ({ w: "reclaim", at: line(m[2]!), up: m[1] === "reclaim" })],
  [/^failed break (above|below) (.+)$/, (m) => ({ w: "fail", at: line(m[2]!), up: m[1] === "above" })],
  [/^retests? (.+?) from (above|below)$/, (m) => ({ w: "retest", at: line(m[1]!), from: m[2] as "above" })],
  [new RegExp(`^(?:plateau|flat)s? for ${CANDLES}(?: by (\\$?\\d*\\.?\\d+)( atr)?)?$`), (m) => ({ w: "plateau", n: N(m[1]!), by: m[2] ? dist(m[2], m[3]) : PLATEAU })],
  [new RegExp(`^(rise|fall)s? (\\$?\\d*\\.?\\d+)( atr)? in ${CANDLES}$`), (m) => ({ w: "move", up: m[1] === "rise", by: dist(m[2]!, m[3]), n: N(m[4]!) })],
  [new RegExp(`^new (high|low) of ${CANDLES}$`), (m) => ({ w: "extreme", high: m[1] === "high", n: N(m[2]!) })],
  [/^(green|red) candle$/, (m) => ({ w: "candle", up: m[1] === "green" })],
  [/^last trade was (not )?(?:a )?(long|short)$/, (m) => ({ w: "last", side: m[2] as "long", is: !m[1] })],
  [/^(not )?holding (?:a )?(long|short|nothing)$/, (m) => ({ w: "holding", side: m[2] as "long", is: !m[1] })],
  [new RegExp(`^held for ${CANDLES}$`), (m) => ({ w: "held", n: Math.max(1, num(m[1]!)) })],
  [/^setup (.+) is (not )?past (\d+)$/, (m) => ({ w: "past", setup: m[1]!, n: num(m[3]!), is: !m[2] })],
  [new RegExp(`^pattern (longer|shorter) than ${CANDLES}$`), (m) => ({ w: "pattern", what: m[1] as "longer", v: N(m[2]!) })],
  [/^pattern (taller|lower) than (\d*\.?\d+) atr$/, (m) => ({ w: "pattern", what: m[1] as "taller", v: num(m[2]!) })],
];
function atom(s: string): Atom {
  const e = eventNamed(s);
  if (e) return { w: "event", ...e };
  const memo = /^"([^"]+)" (?:(is|was) (on|off)|on for (\d+) candles?)$/.exec(s);
  if (memo) return memo[4] ? { w: "mem", name: memo[1]!, is: true, n: many(memo[4], 2) } : { w: "mem", name: memo[1]!, is: memo[3] === "on", ...(memo[2] === "was" ? { before: true as const } : {}) };
  const long = /^(.+) for (\d+) candles in a row$/.exec(s);
  if (long) {
    const a = atom(long[1]!);
    if (!["touch", "near", "compare", "apart", "candle", "event"].includes(a.w)) throw new Wrong("only something that is so on one candle can be asked for in a row: touch upper band for 4 candles in a row");
    return { w: "lasting", a, n: many(long[2]!, 2) };
  }
  const apart = /^(.+) within (\d*\.?\d+) of (.+)$/.exec(s);
  if (apart) {
    const [a, x] = level(apart[1]!);
    const [b, y] = level(apart[3]!);
    if (x || y) throw new Wrong(`what does "${x || y}" mean here?`);
    return { w: "apart", a, b, tol: num(apart[2]!) };
  }
  for (const [re, f] of WORDS) {
    const m = re.exec(s);
    if (m) return f(m);
  }
  const time = /^time (after|before) (\d{1,2}):(\d\d)$/.exec(s);
  if (time) return { w: "compare", a: { k: "time" }, op: time[1] === "after" ? ">=" : "<", b: { k: "num", n: num(time[2]!) * 60 + num(time[3]!) } };
  const first = s.split(" ")[0]!;
  let a: Level;
  let rest: string;
  try {
    [a, rest] = level(s);
  } catch {
    throw new Wrong(`"${first}" is not a word it knows. Moves: touch, near, turn at, bounce at, retest, reclaim, lose, failed break above, walk, hold above, hold at, drift down, pull back 50%, plateau, rise, fall, new high of, hammer, higher low, volume spike and the others in the list; or compare: close above ema 9, rsi 14 below 40, volume above 2 x normal`);
  }
  const trend = new RegExp(`^(?:is )?(rising|falling)(?: for ${CANDLES})?$`).exec(rest);
  if (trend) return { w: "trend", a, up: trend[1] === "rising", n: trend[2] ? N(trend[2]) : 3 };
  const op = /^(?:is )?(crosses above|crosses below|at or above|at or below|above|below) (.+)$/.exec(rest);
  if (!op) throw new Wrong(`"${s}": say above, below, at or above, at or below, crosses above, crosses below, rising or falling`);
  const kind = { "crosses above": "crossesAbove", "crosses below": "crossesBelow", "at or above": ">=", "at or below": "<=", above: ">", below: "<" }[op[1]!] as ">";
  const normal = /^(\d*\.?\d+) ?x normal$/.exec(op[2]!);
  if (normal) {
    if (!["volume", "width", "atr"].includes(a.k)) throw new Wrong("only volume, band width and atr have a normal");
    return { w: "compare", a, op: kind, b: { k: "num", n: num(normal[1]!) }, normal: true };
  }
  const atr = /^(-?\d*\.?\d+) atr$/.exec(op[2]!);
  if (atr && (a.change || a.k === "width")) return { w: "compare", a, op: kind, b: { k: "atr", n: num(atr[1]!) } };
  const [b, left] = level(op[2]!);
  if (left) throw new Wrong(`what does "${left}" mean here?`);
  return { w: "compare", a, op: kind, b };
}
export function condition(text: string): Cond {
  // What stands in quotes is a name, whatever words are in it.
  const names: string[] = [];
  const s = text.replace(/"([^"]*)"/g, (_m, n: string) => `"${names.push(n) - 1}"`);
  return s.split(/ or (?!above|below)/).map((g) =>
    g.split(" and ").map((t) => {
      const x = t.trim().replace(/"(\d+)"/g, (_m, n: string) => `"${names[Number(n)]!}"`);
      if (!x) throw new Wrong("something is missing beside and / or");
      return /^not (?!holding)/.test(x) ? { not: true, atom: atom(x.slice(4)) } : { atom: atom(x) };
    }),
  );
}

// ------------------------------------------------------------------ the other way round

const SWAP: Record<string, string> = { upper: "lower", lower: "upper", dayhigh: "daylow", daylow: "dayhigh", prehigh: "prelow", prelow: "prehigh", orhigh: "orlow", orlow: "orhigh", swinghigh: "swinglow", swinglow: "swinghigh", pullhigh: "pulllow", pulllow: "pullhigh", xupper: "xlower", xlower: "xupper", rhigh: "rlow", rlow: "rhigh", pathigh: "patlow", patlow: "pathigh", high: "low", low: "high" };
const flipSide = <T extends string>(s: T): T => (({ long: "short", short: "long", above: "below", below: "above" }) as Record<string, string>)[s] as T ?? s;
const flipOp = { ">": "<", ">=": "<=", "<": ">", "<=": ">=", crossesAbove: "crossesBelow", crossesBelow: "crossesAbove" } as const;
const flipLevel = (l: Level): Level => ({ ...l, k: SWAP[l.k] ?? l.k, ...(l.add ? { add: { ...l.add, v: -l.add.v } } : {}) });
/** Volume, width, ATR and the clock have no other way round; RSI turns about 50, a change about nothing. */
function flipAtom(a: Atom): Atom {
  switch (a.w) {
    case "touch":
    case "near":
    case "walk":
    case "stay":
      return { ...a, at: flipLevel(a.at) };
    case "turn":
    case "bounce":
      return { ...a, at: flipLevel(a.at), ...(a.from ? { from: flipSide(a.from) } : {}) };
    case "retest":
      return { ...a, at: flipLevel(a.at), from: flipSide(a.from) };
    case "reclaim":
    case "fail":
      return { ...a, at: flipLevel(a.at), up: !a.up };
    case "event":
      return { ...a, up: eventText(a.id, !a.up) === eventText(a.id, a.up) ? a.up : !a.up };
    case "hold":
      return { ...a, at: flipLevel(a.at), side: flipSide(a.side) };
    case "move":
    case "drift":
    case "retrace":
    case "row":
    case "candle":
      return { ...a, up: !a.up };
    case "trend":
      return ["volume", "width", "atr"].includes(a.a.k) ? a : { ...a, a: flipLevel(a.a), up: !a.up };
    case "extreme":
      return { ...a, high: !a.high };
    case "lasting":
      return { ...a, a: flipAtom(a.a) };
    case "apart":
      return ["volume", "width", "atr", "watr", "volavg", "time", "rsi", "macd", "macdline", "macdsignal", "macdhist"].includes(a.a.k) ? a : { ...a, a: flipLevel(a.a), b: flipLevel(a.b) };
    case "last":
      return { ...a, side: flipSide(a.side) };
    case "holding":
      return { ...a, side: flipSide(a.side) };
    case "held":
      return a;
    case "compare": {
      if (["volume", "width", "atr", "watr", "volavg", "time"].includes(a.a.k)) return a;
      const about = (l: Level): Level => (l.k !== "num" && l.k !== "atr" ? flipLevel(l) : a.a.k === "rsi" && !a.a.change ? { ...l, n: 100 - l.n! } : a.a.change || a.a.k.startsWith("macd") ? { ...l, n: -l.n! } : l);
      return { ...a, a: flipLevel(a.a), op: flipOp[a.op], b: about(a.b) };
    }
    default:
      return a;
  }
}
const flipCond = (c: Cond): Cond => c.map((g) => g.map((x) => ({ ...x, atom: flipAtom(x.atom) })));
const flipOut = (o: Out): Out => ({ exits: o.exits.map((e) => ({ ...e, cond: flipCond(e.cond) })), ...(o.stop ? { stop: "pattern" in o.stop ? { ...o.stop, pattern: o.stop.pattern === "high" ? ("low" as const) : ("high" as const), add: { ...o.stop.add, v: -o.stop.add.v } } : o.stop } : {}), ...(o.target ? { target: o.target } : {}) });
const mirror = (s: Setup): Setup => ({
  ...s,
  ...flipOut(s),
  ...(s.side ? { side: flipSide(s.side) } : {}),
  stages: s.stages.map((x) => ({ ...x, cond: flipCond(x.cond) })),
  over: s.over.map((o) => ({ ...o, cond: flipCond(o.cond) })),
  back: s.back.map((b) => ({ ...b, cond: flipCond(b.cond) })),
  only: s.only.map((o) => ({ ...o, cond: flipCond(o.cond) })),
  ...(s.expect ? { expect: { ...s.expect, cond: flipCond(s.expect.cond) } } : {}),
});

// ------------------------------------------------------------------ the text

export type LineKind = "blank" | "bands" | "match" | "remember" | "warm" | "setup" | "mirrored" | "stage" | "repeat" | "over" | "back" | "only" | "exit" | "stop" | "target" | "expect" | "entries" | "flat" | "most" | "wait" | "turn";
/** What kind of line it is, and what follows the word that says so. */
export function lineKind(raw: string): [LineKind, string] {
  const s = raw.replace(/#.*$/, "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!s) return ["blank", ""];
  const kinds: [RegExp, LineKind][] = [
    [/^bands (.+)$/, "bands"],
    [/^match (.+)$/, "match"],
    [/^remember (.+)$/, "remember"],
    [/^warm up (.+)$/, "warm"],
    [/^setup (?!.* is (?:not )?past)(.+)$/, "setup"],
    [/^(mirrored)$/, "mirrored"],
    [/^\d+[.)]? (.+)$/, "stage"],
    [/^then (.+)$/, "stage"],
    [/^repeat (.+)$/, "repeat"],
    [/^start over if (.+)$/, "over"],
    [/^back to (.+)$/, "back"],
    [/^only if (.+)$/, "only"],
    [/^exit if (.+)$/, "exit"],
    [/^stop (.+)$/, "stop"],
    [/^target (.+)$/, "target"],
    [/^expect (.+)$/, "expect"],
    [/^entries (.+)$/, "entries"],
    [/^flat at (.+)$/, "flat"],
    [/^at most (.+)$/, "most"],
    [/^wait (.+)$/, "wait"],
    [/^(turn round)$/, "turn"],
  ];
  for (const [re, k] of kinds) {
    const m = re.exec(s);
    if (m) return [k, m[1]!];
  }
  throw new Wrong(`it does not know how to read this line. A line begins with a stage's number, or with bands, match, remember, warm up, setup, mirrored, repeat, start over if, back to, only if, stop, target, exit if, expect, entries, flat at, at most, wait, or turn round`);
}
const clock = (s: string) => {
  const m = /^(\d{1,2}):(\d\d)$/.exec(s);
  if (!m || num(m[1]!) > 23 || num(m[2]!) > 59) throw new Wrong(`"${s}" is not a time: 09:45`);
  return `${m[1]!.padStart(2, "0")}:${m[2]}`;
};

export function parsePlaybook(text: string): { book: Playbook; problems: Problem[] } {
  const problems: Problem[] = [];
  const top: Out = { exits: [] };
  const book: Playbook = { bands: { period: 20, mult: 2 }, give: 0, setups: [], memory: [], exits: top.exits, flip: false };
  const own: (Setup & { mirrored?: boolean })[] = [];
  let cur: (Setup & { mirrored?: boolean }) | undefined;
  text.split("\n").forEach((raw, i) => {
    const at = i + 1;
    try {
      const [kind, s] = lineKind(raw);
      const need = () => {
        if (!cur) throw new Wrong('this belongs to a setup: begin one above it, such as "setup walk then fade, short"');
        return cur;
      };
      const out = cur ?? book;
      switch (kind) {
        case "blank":
          break;
        case "bands": {
          const m = /^(\d+)[ ,x×]+(\d*\.?\d+)$/.exec(s);
          if (!m || num(m[1]!) < 2 || num(m[1]!) > 390 || !(num(m[2]!) > 0)) throw new Wrong("bands take a length and a width: bands 20 2");
          book.bands = { period: num(m[1]!), mult: num(m[2]!) };
          break;
        }
        case "match": {
          const w = /^within (\d*\.?\d+) atr$/.exec(s);
          if (w && num(w[1]!) <= 1.5) book.give = num(w[1]!);
          else if (s in MATCH) book.give = MATCH[s as Match];
          else throw new Wrong('say how: "match exactly", "match closely", "match loosely", "match very loosely" or "match within 0.3 atr" (up to 1.5)');
          break;
        }
        case "warm": {
          const w = /^(\d+) candles?$/.exec(s);
          if (!w || num(w[1]!) < 1 || num(w[1]!) > 389) throw new Wrong('"warm up 22 candles"');
          book.warmup = num(w[1]!);
          break;
        }
        case "remember": {
          const w = /^"([^"]{1,40})" when (.+?)(?:, until (.+?))?(?:, for (\d+) candles?)?$/.exec(s);
          if (!w) throw new Wrong('say what to call it and when: remember "touched" when touch upper band, until touch middle');
          if (cur) throw new Wrong("what is remembered stands above the first setup");
          if (book.memory.some((x) => x.name === w[1])) throw new Wrong(`"${w[1]}" is remembered already`);
          book.memory.push({ name: w[1]!, line: at, on: condition(w[2]!), ...(w[3] ? { off: condition(w[3]) } : {}), ...(w[4] ? { lasts: N(w[4]) } : {}) });
          break;
        }
        case "setup": {
          const m = /^(.*?),? ?(long|short)?$/.exec(s)!;
          const name = m[1]!.trim() || m[2] || "setup";
          if (own.some((x) => x.name === name)) throw new Wrong(`there is already a setup called "${name}"`);
          cur = { name, line: at, stages: [], over: [], back: [], only: [], exits: [], ...(m[2] ? { side: m[2] as "long" } : {}) };
          own.push(cur);
          break;
        }
        case "mirrored":
          need().mirrored = true;
          break;
        case "stage": {
          const m = /^(.*?)(?:,? within (\d+) candles?)?$/.exec(s)!;
          const how = /^(exactly|closely|loosely|very loosely) (.+)$/.exec(m[1]!);
          // Without a word of its own it goes by the line above the setups, wherever that line stands.
          need().stages.push({ line: at, cond: condition(how ? how[2]! : m[1]!), give: how ? MATCH[how[1] as Match] : NaN, ...(how ? { how: how[1] as Match } : {}), ...(m[2] ? { within: N(m[2]) } : {}) });
          break;
        }
        case "repeat": {
          const m = /^(\d+)(?: to (\d+))?(?:,? (?:(\d+) to (\d+) times|up to (\d+) times|(?:at least )?(\d+)(?: or more)? times?))?$/.exec(s);
          if (!m) throw new Wrong('say which stages: "repeat 2 to 3", "repeat 2 to 3, up to 5 times" or "repeat 2 to 3, at least 2 times"');
          const max = m[4] ?? m[5];
          need().repeat = { from: num(m[1]!), to: num(m[2] ?? m[1]!), min: num(m[3] ?? m[6] ?? "1"), ...(max ? { max: num(max) } : {}) };
          break;
        }
        case "over":
          {
            const m = /^(.*?)(?:,? before stage (\d+))?$/.exec(s)!;
            need().over.push({ cond: condition(m[1]!), ...(m[2] ? { before: num(m[2]) } : {}) });
          }
          break;
        case "back": {
          const m = /^(\d+) if (.+)$/.exec(s);
          if (!m) throw new Wrong('say where to: "back to 1 if close below middle"');
          need().back.push({ to: num(m[1]!), cond: condition(m[2]!) });
          break;
        }
        case "only":
          need().only.push({ line: at, cond: condition(s) });
          break;
        case "exit":
          out.exits.push({ line: at, cond: condition(s) });
          break;
        case "stop": {
          const p = /^(?:above |below |beyond )?(?:the )?(?:pattern|pullback)(?:'s)? (high|low)(?: since (?:stage )?\d+)?(?: ([+-]) ?(\$?\d*\.?\d+)( atr)?)?$/.exec(s);
          const since = /pullback/.test(s) ? ("pullback" as const) : / since (?:stage )?(\d+)/.test(s) ? num(/ since (?:stage )?(\d+)/.exec(s)![1]!) : undefined;
          const m = /^(\$?\d*\.?\d+)( atr)?$/.exec(s);
          const pct = /^(\d*\.?\d+)%$/.exec(s);
          if (pct && num(pct[1]!) > 0) out.stop = { v: num(pct[1]!), unit: "pct" };
          else if (p) out.stop = { pattern: p[1] as "high", ...(since !== undefined ? { since } : {}), add: { v: p[3] ? num(p[3].replace("$", "")) * (p[2] === "-" ? -1 : 1) : 0, unit: p[4] ? "atr" : "usd" } };
          else if (m && num(m[1]!.replace("$", "")) > 0) out.stop = dist(m[1]!, m[2]);
          else throw new Wrong('a stop is a distance or a place: "stop 0.10", "stop 1 atr", "stop pullback low - 0.02", "stop pattern high + 0.05", "stop pattern low since 2 - 0.02"');
          break;
        }
        case "target": {
          const m = /^(\$?\d*\.?\d+)( atr| x risk|%)?$/.exec(s);
          if (!m || !(num(m[1]!.replace("$", "")) > 0)) throw new Wrong('a target is a distance: "target 0.30", "target 2 atr", "target 2 x risk"');
          out.target = { v: num(m[1]!.replace("$", "")), unit: m[2] === " x risk" ? "risk" : m[2] === "%" ? "pct" : m[2] ? "atr" : "usd" };
          break;
        }
        case "expect": {
          const m = /^(.*?)(?:,? within (\d+) candles?)?$/.exec(s)!;
          need().expect = { cond: condition(m[1]!), within: m[2] ? N(m[2]) : 30, line: at };
          break;
        }
        case "entries": {
          const m = /^(?:from )?(\S+)(?: to (\S+))?$/.exec(s);
          if (!m) throw new Wrong('"entries 09:45 to 15:30"');
          book.from = clock(m[1]!);
          if (m[2]) book.to = clock(m[2]);
          break;
        }
        case "flat":
          book.flatAt = clock(s);
          break;
        case "most": {
          const m = /^(\d+) trades?(?: a day)?$/.exec(s);
          if (!m || !num(m[1]!)) throw new Wrong('"at most 5 trades a day"');
          book.maxTrades = num(m[1]!);
          break;
        }
        case "wait": {
          const m = /^(\d+) minutes? after a loss$/.exec(s);
          if (!m || !num(m[1]!)) throw new Wrong('"wait 15 minutes after a loss"');
          book.waitAfterLossMin = num(m[1]!);
          break;
        }
        case "turn":
          book.flip = true;
      }
    } catch (e) {
      if (!(e instanceof Wrong)) throw e;
      problems.push({ line: at, message: e.message });
    }
  });
  if (!own.length && !problems.length) problems.push({ line: 1, message: 'there is no setup yet: begin with "setup walk then fade, short"' });
  // What a setup lacks is only said once its lines are understood: a line with a mistake is not a missing one.
  const read = !problems.length;
  for (const s of own) {
    const say = (message: string, l = s.line) => read && problems.push({ line: l, message });
    const { mirrored, ...one } = s;
    if (!s.stages.length) say(`"${s.name}" has no stages yet: "1 touch upper band"`);
    if (s.repeat && !(s.repeat.from >= 1 && s.repeat.from <= s.repeat.to && s.repeat.to <= s.stages.length)) say(`repeat: there are ${s.stages.length} stages`);
    if (s.repeat && s.repeat.to === s.stages.length) say("repeat: a stage must come after the ones that repeat, to end them");
    if (s.repeat?.max !== undefined && s.repeat.max < s.repeat.min) say("repeat: the most must not be less than the least");
    for (const b of s.back) if (b.to < 1 || b.to >= s.stages.length) say(`back to ${b.to}: there is no such stage before the last`);
    if (s.side && !s.exits.length && !s.stop && !s.target && !book.exits.length && !book.stop && !book.target && !book.flatAt && !(book.flip && (s.mirrored || own.some((x) => x.side && x.side !== s.side)))) say(`"${s.name}" has no way out: add exit if, stop, target or flat at`);
    for (const o of [s, book] as Out[]) if (o.target?.unit === "risk" && !(o.stop ?? s.stop ?? book.stop)) say("a target in risk needs a stop");
    for (const o of [s, book] as Out[]) if (o.stop && "pattern" in o.stop && typeof o.stop.since === "number" && (o.stop.since < 1 || o.stop.since > s.stages.length)) say(`stop: there is no stage ${o.stop.since} to count from`);
    for (const x of s.stages) if (Number.isNaN(x.give)) x.give = book.give;
    const names = own.map((x) => x.name);
    const all = [...s.stages.map((x) => x.cond), ...s.over.map((x) => x.cond), ...s.back.map((x) => x.cond), ...s.only.map((x) => x.cond), ...s.exits.map((x) => x.cond)];
    for (const a of all.flat(2)) if (a.atom.w === "mem" && !book.memory.some((x) => x.name === (a.atom as { name: string }).name)) say(`nothing called "${a.atom.name}" is remembered`);
    if ([...s.stages.map((x) => x.cond), ...s.only.map((x) => x.cond)].flat(2).some((a) => a.atom.w === "held")) say("held for so many candles is a way out: exit if held for 20 candles");
    for (const a of all.flat(2)) if (a.atom.w === "past" && !names.includes(a.atom.setup)) say(`there is no setup called "${a.atom.setup}"`);
    book.setups.push(one);
    if (mirrored) book.setups.push(mirror(one));
  }
  for (const w of book.memory) for (const a of [...w.on, ...(w.off ?? [])].flat()) if (a.atom.w === "mem" && !book.memory.some((x) => x.name === (a.atom as { name: string }).name)) problems.push({ line: w.line, message: `nothing called "${a.atom.name}" is remembered` });
  if (book.from && book.to && book.from >= book.to) problems.push({ line: 1, message: "entries must end after they begin" });
  problems.sort((a, b) => a.line - b.line);
  return { book, problems };
}
/** The exits that belong to a side when it is not known which setup opened the position. */
export const flipExits = flipOut;
export { Wrong };

// ------------------------------------------------------------------ and back into words, for the form

/** Never 1e-7: the language has no such numbers. */
const plainNumber = (n: number) => (/e/.test(String(n)) ? n.toFixed(12).replace(/0+$/, "") : String(n));
const distText = (d: Dist) => `${Math.abs(d.v)}${d.unit === "atr" ? " atr" : ""}`;
const LEVEL_NAMES: Record<string, string> = { upper: "upper band", middle: "middle", lower: "lower band", vwap: "vwap", dayhigh: "high of day", daylow: "low of day", prehigh: "premarket high", prelow: "premarket low", orhigh: "high", orlow: "low", sopen: "opening price", swinghigh: "swing high", swinglow: "swing low", round: "round number", pullhigh: "pullback high", pulllow: "pullback low", pathigh: "pattern high", patlow: "pattern low", width: "band width" };
export function levelText(l: Level): string {
  const name = l.k === "num" ? plainNumber(l.n!) : /^x(upper|middle|lower)$/.test(l.k) ? `bb ${l.n} ${l.m} ${l.k.slice(1)}` : /^macd(line|signal|hist)$/.test(l.k) ? `macd ${l.n} ${l.slow} ${l.m} ${l.k === "macdhist" ? "histogram" : l.k.slice(4)}` : l.k === "watr" ? `atr ${l.n}` : l.k === "rhigh" || l.k === "rlow" ? `${l.k.slice(1)} of last ${l.n} candles` : l.k === "volavg" ? `average volume ${l.n}` : l.k === "orhigh" || l.k === "orlow" ? `opening ${l.n} ${LEVEL_NAMES[l.k]}` : `${LEVEL_NAMES[l.k] ?? l.k}${l.n !== undefined && ["ema", "sma", "rsi"].includes(l.k) ? ` ${l.n}` : ""}`;
  return `${name}${l.since ? ` since ${l.since}` : ""}${l.add ? ` ${l.add.v < 0 ? "-" : "+"} ${distText(l.add)}` : ""}${l.change ? ` change ${l.change}` : ""}${l.ago ? ` ${l.ago} ago` : ""}`;
}
const candles = (n: number) => `${n} candle${n === 1 ? "" : "s"}`;
/** The line that says it: reading it again gives the same thing. */
export function atomText(a: Atom): string {
  switch (a.w) {
    case "touch":
      return `touch ${levelText(a.at)}`;
    case "near":
      return `near ${levelText(a.at)} by ${distText(a.by)}`;
    case "turn":
      return `turn at ${levelText(a.at)}${a.from ? ` from ${a.from}` : ""}`;
    case "bounce":
      return `bounce at ${levelText(a.at)}${a.from ? ` from ${a.from}` : ""} by ${distText(a.by)}`;
    case "walk":
      return `walk ${levelText(a.at)} for ${candles(a.n)}`;
    case "hold":
      return `hold ${a.side} ${levelText(a.at)} for ${candles(a.n)}`;
    case "stay":
      return `hold at ${levelText(a.at)} for ${candles(a.n)} by ${distText(a.by)}`;
    case "drift":
      return `drift ${a.up ? "up" : "down"} for ${candles(a.n)}`;
    case "retrace":
      return `${a.up ? "pull" : "bounce"} back ${a.min}%${a.max !== undefined ? ` to ${a.max}%` : ""}`;
    case "row":
      return `${a.n} ${a.up ? "green" : "red"} candles in a row`;
    case "reclaim":
      return `${a.up ? "reclaim" : "lose"} ${levelText(a.at)}`;
    case "fail":
      return `failed break ${a.up ? "above" : "below"} ${levelText(a.at)}`;
    case "retest":
      return `retest ${levelText(a.at)} from ${a.from}`;
    case "event":
      return eventText(a.id, a.up);
    case "plateau":
      return `plateau for ${candles(a.n)} by ${distText(a.by)}`;
    case "move":
      return `${a.up ? "rise" : "fall"} ${distText(a.by)} in ${candles(a.n)}`;
    case "extreme":
      return `new ${a.high ? "high" : "low"} of ${candles(a.n)}`;
    case "candle":
      return `${a.up ? "green" : "red"} candle`;
    case "trend":
      return `${levelText(a.a)} ${a.up ? "rising" : "falling"} for ${candles(a.n)}`;
    case "lasting":
      return `${atomText(a.a)} for ${a.n} candles in a row`;
    case "apart":
      return `${levelText(a.a)} within ${plainNumber(a.tol)} of ${levelText(a.b)}`;
    case "mem":
      return a.n ? `"${a.name}" on for ${candles(a.n)}` : `"${a.name}" ${a.before ? "was" : "is"} ${a.is ? "on" : "off"}`;
    case "last":
      return `last trade was ${a.is ? "" : "not "}${a.side}`;
    case "held":
      return `held for ${a.n} candles`;
    case "holding":
      return `${a.is ? "" : "not "}holding ${a.side}`;
    case "past":
      return `setup ${a.setup} is ${a.is ? "" : "not "}past ${a.n}`;
    case "pattern":
      return `pattern ${a.what} than ${a.what === "longer" || a.what === "shorter" ? candles(a.v) : `${a.v} atr`}`;
    case "compare": {
      if (a.a.k === "time") return `time ${a.op === ">=" ? "after" : "before"} ${String(Math.floor(a.b.n! / 60)).padStart(2, "0")}:${String(a.b.n! % 60).padStart(2, "0")}`;
      const op = { ">": "above", ">=": "at or above", "<": "below", "<=": "at or below", crossesAbove: "crosses above", crossesBelow: "crosses below" }[a.op];
      return `${levelText(a.a)} ${op} ${a.normal ? `${a.b.n} x normal` : a.b.k === "atr" && a.b.n !== undefined ? `${a.b.n} atr` : levelText(a.b)}`;
    }
  }
}
export const condText = (c: Cond): string => c.map((g) => g.map((t) => `${t.not ? "not " : ""}${atomText(t.atom)}`).join(" and ")).join(" or ");

/** The other way round, of one line's condition. */
export const turned = (line: string): string => condText(flipCond(condition(line)));
/** The stages' numbers, in order again; what refers to a stage by its number is the person's to see to. */
export function renumber(text: string): string {
  let n = 0;
  return text
    .split("\n")
    .map((l) => {
      if (/^\s*setup /i.test(l)) n = 0;
      return /^\s*(\d+)[.)]? \S/.test(l) ? l.replace(/^(\s*)\d+[.)]? /, (_m, s: string) => `${s}${++n} `) : l;
    })
    .join("\n");
}
