/**
 * The built-in strategies as rules (0.28.0), for "Copy and edit": the same decisions, candle for candle
 * (tests/strategy-rules.test.ts runs both on the same days). JC BB 3 has steps that rules cannot say yet (the
 * mid-walk arms and disarms), so its copy keeps the built-in and changes its settings.
 */
import type { StrategyCondition, StrategyOperand, StrategyRules, StrategySpec } from "@tp/contracts";
import type { StrategyParams } from "@ta/shared";
import { createRulesStrategy } from "./rules.js";
import { getStrategyBundle, type StrategyBundle } from "./index.js";

const close: StrategyOperand = { k: "price", field: "close" };
const price = (field: "high" | "low" | "close", ago?: number): StrategyOperand => ({ k: "price", field, ...(ago ? { ago } : {}) });
const ind = (id: string, out?: "upper" | "mid" | "lower" | "hist" | "high" | "low", ago?: number): StrategyOperand => ({ k: "ind", id, ...(out ? { out } : {}), ...(ago ? { ago } : {}) });
const num = (value: number): StrategyOperand => ({ k: "num", value });
const c = (a: StrategyOperand, op: StrategyCondition["op"], b: StrategyOperand, tol?: number): StrategyCondition => ({ a, op, b, ...(tol !== undefined ? { tol } : {}) });

export function rulesFor(id: string, p: StrategyParams): StrategyRules | undefined {
  const n = (k: string) => Number(p[k]);
  const none = { long: [], short: [], exitLong: [], exitShort: [] };
  if (id.startsWith("price-ema-")) {
    const [up, down] = p.alwaysIn === false ? (["crossesAbove", "crossesBelow"] as const) : ([">", "<"] as const);
    return { ...none, indicators: [{ id: "ema", type: "ema", period: n("emaPeriod") }], long: [[c(close, up, ind("ema"))]], exitLong: [[c(close, down, ind("ema"))]], onOpposite: "ignore", warmup: n("emaPeriod") + 2 };
  }
  if (p.fastPeriod !== undefined && p.slowPeriod !== undefined) {
    const [up, down] = p.entryMode === "stack" ? ([">", "<"] as const) : (["crossesAbove", "crossesBelow"] as const);
    const gate = p.maxRsiEnter !== undefined;
    return {
      ...none,
      indicators: [{ id: "fast", type: "ema", period: n("fastPeriod") }, { id: "slow", type: "ema", period: n("slowPeriod") }, ...(gate ? [{ id: "rsi", type: "rsi" as const, period: n("rsiPeriod") }] : [])],
      long: [[c(ind("fast"), up, ind("slow")), ...(gate ? [c(ind("rsi"), "<", num(n("maxRsiEnter")))] : [])]],
      exitLong: [[c(ind("fast"), down, ind("slow"))]],
      onOpposite: "ignore",
      warmup: Math.max(n("slowPeriod") + 2, gate ? n("rsiPeriod") + 2 : 0),
    };
  }
  const bb = { id: "bb", type: "bb" as const, period: n("period"), mult: n("mult") };
  const [upper, mid, lower] = [ind("bb", "upper"), ind("bb", "mid"), ind("bb", "lower")];
  const tol = Math.max(0, n("boundaryTolUsd") || 0);
  if (id.startsWith("bb-fade")) return { ...none, indicators: [bb], short: [[c(close, ">=", upper)]], long: [[c(close, "<=", lower)]], onOpposite: "flip", warmup: bb.period + 1 };
  const crossMidUp = [c(price("close", 1), "<", ind("bb", "mid", 1)), c(close, ">=", mid)];
  const crossMidDown = [c(price("close", 1), ">", ind("bb", "mid", 1)), c(close, "<=", mid)];
  if (id.startsWith("bb-mid-exit")) return { ...none, indicators: [bb], short: [[c(close, "within", upper, tol), c(close, ">", mid)]], long: [[c(close, "within", lower, tol), c(close, "<", mid)]], exitLong: [crossMidUp], exitShort: [crossMidDown], onOpposite: "ignore", warmup: bb.period + 2 };
  if (id.startsWith("bb-boundary")) return { ...none, indicators: [bb], short: [[c(close, "within", upper, tol), c(close, ">=", mid)]], long: [[c(close, "within", lower, tol), c(close, "<", mid)]], onOpposite: "flip", warmup: bb.period + 2 };
  if (id === "jc-bb") {
    return {
      ...none,
      indicators: [bb],
      short: [[c(price("close", 1), "<", ind("bb", "upper", 1)), c(close, ">=", upper), c(close, ">", mid)], ...(tol ? [[c(close, "within", upper, tol), c(close, ">", mid)]] : [])],
      long: [[c(price("close", 1), ">", ind("bb", "lower", 1)), c(close, "<=", lower), c(close, "<", mid)], ...(tol ? [[c(close, "within", lower, tol), c(close, "<", mid)]] : [])],
      exitLong: [crossMidUp],
      exitShort: [crossMidDown],
      onOpposite: "ignore",
      warmup: bb.period + 2,
    };
  }
  // A candle that reaches both bands counts as the upper one, as in the built-in. Only without a tolerance: with one,
  // the built-in weighs the distances, which rules cannot say.
  if (id === "jc-bb-2" && !tol) return { ...none, indicators: [bb], short: [[c(price("high"), ">=", upper)]], long: [[c(price("low"), "<=", lower), c(price("high"), "<", upper)]], onOpposite: "flip", warmup: bb.period + 2 };
  if (id === "rsi2-extremes") {
    return { ...none, indicators: [{ id: "rsi", type: "rsi", period: n("rsiPeriod") }], long: [[c(ind("rsi"), "<=", num(n("oversSold")))]], short: [[c(ind("rsi"), ">=", num(n("overBought")))]], exitLong: [[c(ind("rsi"), ">=", num(n("longExit")))]], exitShort: [[c(ind("rsi"), "<=", num(n("shortExit")))]], onOpposite: "flip", warmup: n("rsiPeriod") + 3 };
  }
  if (id === "macd-hist-always") return { ...none, indicators: [{ id: "macd", type: "macd", fast: n("fast"), slow: n("slow"), signal: n("signal") }], long: [[c(ind("macd", "hist"), ">", num(0))]], short: [[c(ind("macd", "hist"), "<", num(0))]], onOpposite: "flip", warmup: n("slow") + n("signal") + 2 };
  if (id.startsWith("breakout")) return { ...none, indicators: [{ id: "range", type: "range", period: n("lookback") }], long: [[c(close, ">", ind("range", "high"))]], exitLong: [[c(close, "<", ind("range", "low"))]], onOpposite: "ignore", warmup: n("lookback") + 2 };
  if (id === "rsi-mean-revert") return { ...none, indicators: [{ id: "rsi", type: "rsi", period: n("rsiPeriod") }], long: [[c(ind("rsi"), "crossesAbove", num(n("oversSold")))]], exitLong: [[c(ind("rsi"), "crossesAbove", num(n("takeProfitRsi")))]], onOpposite: "ignore", warmup: n("rsiPeriod") + 3 };
  return undefined;
}

/** A built-in as a strategy of one's own, to change and save: as rules where rules can say it, else its settings. */
export function copyOf(id: string, params: StrategyParams = {}, qty?: number): StrategySpec | undefined {
  const b = getStrategyBundle(id);
  if (!b) return undefined;
  const { warmupBars: _w, qty: own, ...p } = { ...b.meta.defaultParams, ...params };
  const rules = rulesFor(id, p);
  return { format: 1, name: `${b.meta.label.slice(0, 50)} (mine)`, description: b.meta.description, qty: qty ?? Number(own ?? 100), basedOn: id, body: rules ? { kind: "rules", rules } : { kind: "builtin", base: id, params: p } };
}

/** What runs a spec: the interpreter for rules, or the built-in with the spec's settings. */
export function strategyFrom(spec: StrategySpec, id: string, version: string): { strategy: StrategyBundle["strategy"]; params: StrategyParams } {
  if (spec.body.kind === "rules") return { strategy: createRulesStrategy({ id, version, qty: spec.qty, rules: spec.body.rules }), params: { qty: spec.qty } };
  const b = getStrategyBundle(spec.body.base);
  if (!b) throw new Error(`there is no built-in strategy "${spec.body.base}"`);
  return { strategy: { ...b.strategy, id, version, mandate: { ...b.strategy.mandate, maxOrderQty: spec.qty, maxPositionShares: spec.qty } }, params: { ...b.meta.defaultParams, ...spec.body.params, qty: spec.qty, warmupBars: 0 } };
}
