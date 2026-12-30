/**
 * One strategy, seen as rules or as a playbook (0.37.0, ADR-0031). Every set of rules can be said as a playbook that
 * makes the very same trades. A playbook can be said as rules when it has no order to it: stages that follow one
 * another, patterns with a width and stops at a pattern have no place among rules, and then it says which.
 */
import { isCompare, type StrategyCompare, type StrategyCondition, type StrategyIndicator, type StrategyOperand, type StrategyRules, type StrategySpec, type StrategyStep, type StrategyWhen } from "@tp/contracts";
import { warmupOf } from "../rules.js";
import { type Atom, atomText, type Cond, condText, type Level, levelText, parsePlaybook, type Playbook, type Setup } from "./lang.js";
import { warmupOfBook } from "./run.js";

const BB = { upper: "upper", mid: "middle", lower: "lower" } as const;
const OPPOSITE: Partial<Record<StrategyCompare["op"], StrategyCompare["op"]>> = { ">": "<=", ">=": "<", "<": ">=", "<=": ">" };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function toPlaybook(r: StrategyRules): string {
  const byId = new Map(r.indicators.map((i) => [i.id, i]));
  // The ways out of a side that never gets in say nothing.
  const uses = [r.long, r.short, ...(r.long.length ? [r.exitLong] : []), ...(r.short.length ? [r.exitShort] : []), ...(r.steps ?? []).flatMap((s) => [s.on, s.off])].flat(2);
  // The first bands that anything goes by.
  const main = r.indicators.find((i) => i.type === "bb" && uses.some((c) => isCompare(c) && [c.a, c.b].some((o) => o.k === "ind" && o.id === i.id)));
  /** Something that is said goes by them. */
  let banded = false;
  const level = (o: StrategyOperand): Level => {
    if (o.k === "num") return { k: "num", n: o.value };
    const ago = o.ago ? { ago: o.ago } : {};
    if (o.k === "price") return { k: o.field, ...ago };
    const i = byId.get(o.id)!;
    switch (i.type) {
      case "bb": {
        const k = BB[(o.out ?? "upper") as keyof typeof BB];
        const mine = main?.type === "bb" && i.period === main.period && i.mult === main.mult;
        banded ||= mine;
        return mine ? { k, ...ago } : { k: `x${k}`, n: i.period, m: i.mult, ...ago };
      }
      case "macd": {
        const out = o.out ?? "macd";
        return out === "hist" && i.fast === 12 && i.slow === 26 && i.signal === 9 ? { k: "macd", ...ago } : { k: out === "macd" ? "macdline" : out === "signal" ? "macdsignal" : "macdhist", n: i.fast, slow: i.slow, m: i.signal, ...ago };
      }
      case "vwap":
        return { k: "vwap", ...ago };
      case "atr":
        return { k: "watr", n: i.period, ...ago };
      case "range":
        return { k: o.out === "low" ? "rlow" : "rhigh", n: i.period, ...ago };
      default:
        return { k: i.type, n: i.period, ...ago };
    }
  };
  const compare = (c: StrategyCompare): Atom => {
    const [a, b] = [level(c.a), level(c.b)];
    if (c.op === "within") return { w: "apart", a, b, tol: c.tol ?? 0 };
    if (same(a, { k: "high" }) && c.op === ">=" && same(b, { k: "upper" })) return { w: "touch", at: b };
    if (same(a, { k: "low" }) && c.op === "<=" && same(b, { k: "lower" })) return { w: "touch", at: b };
    return { w: "compare", a, op: c.op, b };
  };
  const steps = r.steps ?? [];
  /** A step that is on exactly while one thing is so needs no memory: "so many candles in a row" says it. */
  const plain = new Map<string, StrategyCompare>();
  for (const [n, s] of steps.entries()) {
    // A step above it, or itself, asks how it was on the candle before: that is memory.
    if (steps.slice(0, n + 1).some((x) => [x.on, x.off].flat(2).some((c) => !isCompare(c) && c.k === "step" && c.id === s.id))) continue;
    const [on, off] = [s.on.length === 1 && s.on[0]!.length === 1 ? s.on[0]![0]! : undefined, s.off.length === 1 && s.off[0]!.length === 1 ? s.off[0]![0]! : undefined];
    if (!on || !off || !isCompare(on) || !isCompare(off) || s.lasts || on.a.k === "num" || !OPPOSITE[on.op] || off.op !== OPPOSITE[on.op] || !same(on.a, off.a) || !same(on.b, off.b)) continue;
    if (uses.some((c) => !isCompare(c) && c.k === "step" && c.id === s.id && (c.before || !c.is))) continue;
    plain.set(s.id, on);
  }
  const names = new Map<string, string>();
  for (const s of steps) {
    const base = (s.name ?? s.id).toLowerCase().replace(/["#\n]/g, "").replace(/\s+/g, " ").trim().slice(0, 36) || s.id;
    let name = base;
    for (let n = 2; [...names.values()].includes(name); n++) name = `${base} ${n}`;
    names.set(s.id, name);
  }
  const atom = (c: StrategyCondition): Atom => {
    if (isCompare(c)) return compare(c);
    if (c.k === "last") return { w: "last", side: c.side, is: c.is };
    if (c.k === "holding") return { w: "holding", side: c.side, is: c.is };
    const p = plain.get(c.id);
    if (p) return c.for ? { w: "lasting", a: compare(p), n: c.for } : compare(p);
    return { w: "mem", name: names.get(c.id)!, is: c.is, ...(c.before ? { before: true as const } : {}), ...(c.for ? { n: c.for } : {}) };
  };
  const cond = (w: StrategyWhen): Cond => w.map((g) => g.map((c) => ({ atom: atom(c) })));
  const far = (d: { unit: "usd" | "pct"; value: number }) => `${d.value}${d.unit === "pct" ? "%" : ""}`;
  const out: string[] = [];
  if (r.onOpposite === "flip" && r.long.length && r.short.length) out.push("turn round");
  if (r.from || r.to) out.push(`entries ${r.from ?? "00:00"}${r.to ? ` to ${r.to}` : ""}`);
  if (r.flatAt) out.push(`flat at ${r.flatAt}`);
  if (r.maxTrades) out.push(`at most ${r.maxTrades} trade${r.maxTrades === 1 ? "" : "s"} a day`);
  if (r.waitAfterLossMin) out.push(`wait ${r.waitAfterLossMin} minutes after a loss`);
  if (r.stop) out.push(`stop ${far(r.stop)}`);
  if (r.target) out.push(`target ${far(r.target)}`);
  for (const s of steps) if (!plain.has(s.id)) out.push(`remember "${names.get(s.id)}" when ${condText(cond(s.on))}${s.off.length ? `, until ${condText(cond(s.off))}` : ""}${s.lasts ? `, for ${s.lasts} candle${s.lasts === 1 ? "" : "s"}` : ""}`);
  for (const side of ["long", "short"] as const) {
    if (!r[side].length) continue;
    out.push("", `setup ${side === "long" ? "buy" : "sell short"}, ${side}`, `  1 ${condText(cond(r[side]))}`);
    // Any of them is enough: a line each.
    for (const g of side === "long" ? r.exitLong : r.exitShort) out.push(`  exit if ${condText(cond([g]))}`);
  }
  if (main?.type === "bb" && banded) out.unshift(`bands ${main.period} ${main.mult}`);
  let text = `${out.join("\n").replace(/^\n+/, "")}\n`;
  // It begins to decide on the very same candle.
  const need = warmupOf(r);
  if (warmupOfBook(parsePlaybook(text).book) !== need) text = banded ? text.replace("\n", `\nwarm up ${need} candles\n`) : `warm up ${need} candles\n${text}`;
  return text;
}

class No extends Error {}
export function toRules(book: Playbook): { rules: StrategyRules } | { why: string } {
  try {
    const seq = book.setups.find((s) => s.stages.length > 1);
    if (seq) throw new No(`"${seq.name}" has ${seq.stages.length} stages that follow one another`);
    if (!book.setups.some((s) => s.side)) throw new No("it only looks for a pattern and does not trade");
    const indicators: StrategyIndicator[] = [];
    const steps: StrategyStep[] = [];
    const ind = (type: StrategyIndicator["type"], rest: Record<string, number>, out?: string, ago?: number): StrategyOperand => {
      const found = indicators.find((i) => i.type === type && Object.entries(rest).every(([k, v]) => (i as unknown as Record<string, number>)[k] === v));
      let id = found?.id;
      if (!id) {
        const base = `${type}${type === "bb" || type === "macd" || type === "vwap" ? "" : (rest.period ?? "")}`;
        id = base;
        for (let n = 2; indicators.some((i) => i.id === id); n++) id = `${base}_${n}`;
        indicators.push({ id, type, ...rest } as StrategyIndicator);
      }
      return { k: "ind", id, ...(out ? { out: out as "upper" } : {}), ...(ago ? { ago } : {}) };
    };
    // Its own bands first: the playbook of these rules has the same ones.
    if (/"k":"(upper|middle|lower)"/.test(JSON.stringify([book.memory, book.setups, book.exits]))) ind("bb", { period: book.bands.period, mult: book.bands.mult });
    const operand = (l: Level): StrategyOperand => {
      if (l.add || l.change || l.since) throw new No(`"${levelText(l)}" is a distance from a line`);
      const ago = l.ago;
      switch (l.k) {
        case "num":
          return { k: "num", value: l.n! };
        case "open":
        case "high":
        case "low":
        case "close":
        case "volume":
          return { k: "price", field: l.k, ...(ago ? { ago } : {}) };
        case "upper":
        case "middle":
        case "lower":
          return ind("bb", { period: book.bands.period, mult: book.bands.mult }, l.k === "middle" ? "mid" : l.k, ago);
        case "xupper":
        case "xmiddle":
        case "xlower":
          return ind("bb", { period: l.n!, mult: l.m! }, l.k === "xmiddle" ? "mid" : l.k.slice(1), ago);
        case "ema":
        case "sma":
        case "rsi":
          return ind(l.k, { period: l.n! }, undefined, ago);
        case "vwap":
          return ind("vwap", {}, undefined, ago);
        case "watr":
          return ind("atr", { period: l.n! }, undefined, ago);
        case "volavg":
          return ind("volavg", { period: l.n! }, undefined, ago);
        case "rhigh":
        case "rlow":
          return ind("range", { period: l.n! }, l.k.slice(1), ago);
        case "macd":
          return ind("macd", { fast: 12, slow: 26, signal: 9 }, "hist", ago);
        case "macdline":
        case "macdsignal":
        case "macdhist":
          return ind("macd", { fast: l.n!, slow: l.slow!, signal: l.m! }, l.k === "macdline" ? "macd" : l.k.slice(4), ago);
        default:
          throw new No(`rules have no "${levelText(l)}"`);
      }
    };
    const compare = (a: Atom): StrategyCompare | undefined => {
      if (a.w === "touch" && a.at.k === "upper") return { a: { k: "price", field: "high" }, op: ">=", b: operand(a.at) };
      if (a.w === "touch" && a.at.k === "lower") return { a: { k: "price", field: "low" }, op: "<=", b: operand(a.at) };
      if (a.w === "candle") return { a: { k: "price", field: "close" }, op: a.up ? ">" : "<", b: { k: "price", field: "open" } };
      if (a.w === "apart") return { a: operand(a.a), op: "within", b: operand(a.b), tol: a.tol };
      if (a.w === "compare" && !a.normal && a.a.k !== "time" && !(a.b.k === "atr")) return { a: operand(a.a), op: a.op, b: operand(a.b) };
      return undefined;
    };
    const ids = new Map<string, string>();
    const idOf = (name: string): string => {
      const had = ids.get(name);
      if (had) return had;
      const base = (name.replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "") || "step").slice(0, 20).replace(/_+$/, "");
      let id = base;
      for (let n = 2; [...ids.values()].includes(id); n++) id = `${base}_${n}`;
      ids.set(name, id);
      return id;
    };
    const condition = (t: { not?: boolean; atom: Atom }): StrategyCondition => {
      const a = t.atom;
      const no = new No(`rules have no words for "${t.not ? "not " : ""}${atomText(a)}"`);
      if (a.w === "last") return { k: "last", side: a.side, is: a.is !== !!t.not };
      if (a.w === "holding") return { k: "holding", side: a.side, is: a.is !== !!t.not };
      if (t.not) throw no;
      if (a.w === "mem") return { k: "step", id: idOf(a.name), is: a.is, ...(a.before ? { before: true as const } : {}), ...(a.n ? { for: a.n } : {}) };
      if (a.w === "lasting") {
        const c = compare(a.a);
        const off = c && OPPOSITE[c.op];
        if (!c || !off) throw no;
        const found = steps.find((s) => same(s.on, [[c]]) && same(s.off, [[{ ...c, op: off }]]));
        const id = found?.id ?? idOf(atomText(a.a));
        if (!found) steps.push({ id, name: atomText(a.a).slice(0, 40), on: [[c]], off: [[{ ...c, op: off }]] });
        return { k: "step", id, is: true, for: a.n };
      }
      const c = compare(a);
      if (!c) throw no;
      return c;
    };
    const when = (c: Cond): StrategyWhen => c.map((g) => g.map(condition));
    // What is remembered goes first, in its order: other steps may ask for it.
    for (const w of book.memory) idOf(w.name);
    for (const w of book.memory) {
      // What it counts in a row stands above it, so that it is counted up to this very candle.
      const [on, off] = [when(w.on), w.off ? when(w.off) : []];
      steps.push({ id: idOf(w.name), name: w.name, on, off, ...(w.lasts ? { lasts: w.lasts } : {}) });
    }
    const sides = { long: book.setups.filter((s) => s.side === "long"), short: book.setups.filter((s) => s.side === "short") };
    for (const side of ["long", "short"] as const) {
      const [a, ...more] = sides[side];
      if (more.some((b) => !same([a!.exits.map((e) => condText(e.cond)), a!.stop, a!.target], [b.exits.map((e) => condText(e.cond)), b.stop, b.target]))) throw new No(`the ${side} setups get out in different ways`);
    }
    for (const s of book.setups) {
      if (s.repeat || s.over.length || s.back.length) throw new No(`"${s.name}" repeats or starts over`);
      if (s.stages[0]!.give) throw new No("it is looked for less than exactly: rules are exact");
    }
    const entry = (list: Setup[]): StrategyWhen =>
      list.flatMap((s) => {
        // "only if" lines hold together with whichever way in it was.
        let ways: Cond = s.stages[0]!.cond;
        for (const o of s.only) ways = ways.flatMap((g) => o.cond.map((h) => [...g, ...h]));
        return when(ways);
      });
    const exits = (list: Setup[]): StrategyWhen => [...(list[0]?.exits ?? []), ...(list.length ? book.exits : [])].flatMap((e) => when(e.cond));
    const place = (k: "stop" | "target") => {
      const all = book.setups.filter((s) => s.side).map((s) => s[k] ?? book[k]);
      if (all.some((x) => !same(x, all[0]))) throw new No(`the setups have different ${k}s`);
      const x = all[0];
      if (!x) return undefined;
      if (!("unit" in x) || (x.unit !== "usd" && x.unit !== "pct")) throw new No(k === "stop" ? "its stop is at the pattern or in ATRs" : "its target is in risk or in ATRs");
      return { unit: x.unit, value: x.v };
    };
    const [long, short, exitLong, exitShort] = [entry(sides.long), entry(sides.short), exits(sides.long), exits(sides.short)];
    const [stop, target] = [place("stop"), place("target")];
    const all = steps;
    if (all.length > 12) throw new No("rules remember at most 12 things");
    const rules: StrategyRules = {
      indicators,
      ...(all.length ? { steps: all } : {}),
      long,
      short,
      exitLong,
      exitShort,
      onOpposite: book.flip ? "flip" : "ignore",
      ...(stop ? { stop } : {}),
      ...(target ? { target } : {}),
      ...(book.from && book.from !== "00:00" ? { from: book.from } : {}),
      ...(book.to ? { to: book.to } : {}),
      ...(book.flatAt ? { flatAt: book.flatAt } : {}),
      ...(book.maxTrades ? { maxTrades: book.maxTrades } : {}),
      ...(book.waitAfterLossMin ? { waitAfterLossMin: book.waitAfterLossMin } : {}),
    };
    const need = warmupOfBook(book);
    return { rules: warmupOf(rules) === need ? rules : { ...rules, warmup: Math.min(389, need) } };
  } catch (e) {
    if (e instanceof No) return { why: e.message };
    throw e;
  }
}

/** The playbook of any strategy that has one: its own text, or its rules said as one. A built-in kept with its settings has none. */
export function playbookOf(body: StrategySpec["body"]): string | undefined {
  return body.kind === "playbook" ? body.text : body.kind === "rules" ? toPlaybook(body.rules) : undefined;
}
