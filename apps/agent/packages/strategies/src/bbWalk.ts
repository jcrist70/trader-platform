/**
 * BB Fade + Walk (platform 0.32.0), written as rules from the start: what runs is what "Copy and edit" opens.
 *
 * It fades the outer bands and gets out at the middle one. After that it waits for the opposite band, with one
 * exception: a price that is turned away at the middle often goes back to the band it came from and walks along it.
 * That is remembered in three steps a side (where it came from, turned away, walking), and only after `walk` candles of
 * walking does it get in there again.
 */
import type { StrategyCompare, StrategyCondition, StrategyOperand, StrategyRules, StrategyStep } from "@tp/contracts";
import type { RiskMandate, Strategy } from "@ta/shared";
import { createRulesStrategy } from "./rules.js";

const price = (field: "high" | "low" | "close", ago?: number): StrategyOperand => ({ k: "price", field, ...(ago ? { ago } : {}) });
const band = (out: "upper" | "mid" | "lower", ago?: number): StrategyOperand => ({ k: "ind", id: "bb", out, ...(ago ? { ago } : {}) });
const c = (a: StrategyOperand, op: StrategyCompare["op"], b: StrategyOperand): StrategyCondition => ({ a, op, b });
const step = (id: string, is = true, candles?: number): StrategyCondition => ({ k: "step", id, is, ...(candles && candles > 1 ? { for: candles } : {}) });
/** On, and since an earlier candle: the stages come on candles of their own, never all on one wide one. */
const earlier = (id: string): StrategyCondition => step(id, true, 2);

export function bbWalkRules(p: { period: number; mult: number; walk: number }): StrategyRules {
  const side = (s: "long" | "short") => {
    const low = s === "long";
    const [at, other, touch, beyond] = low ? (["lower", "upper", "low", "high"] as const) : (["upper", "lower", "high", "low"] as const);
    const [reach, back, through] = low ? (["<=", ">=", ">"] as const) : ([">=", "<=", "<"] as const);
    const inside = low ? "<" : ">";
    const steps: StrategyStep[] = [
      { id: `from_${at}`, name: `came from the ${at} band`, on: [[c(price(touch), reach, band(at))]], off: [[c(price(beyond), back, band(other))]] },
      {
        id: `turned_${at}`,
        name: `turned back at mid (${at})`,
        // A wick to the middle that closes short of it, or a close back through it.
        on: [
          [earlier(`from_${at}`), c(price(beyond), back, band("mid")), c(price("close"), inside, band("mid"))],
          [earlier(`from_${at}`), c(price("close"), low ? "crossesBelow" : "crossesAbove", band("mid"))],
        ],
        off: [[c(price("close"), through, band("mid"))], [step(`from_${at}`, false)], [{ k: "holding", side: s, is: true }]],
      },
      {
        id: `walk_${at}`,
        name: `walking the ${at} band`,
        on: [[earlier(`turned_${at}`), c(price(touch), reach, band(at))]],
        // One candle off the band is still walking; two in a row are not, nor is one back at the middle.
        off: [[c(price(beyond), back, band("mid"))], [c(price(touch), through, band(at)), c(price(touch, 1), through, band(at, 1))], [step(`turned_${at}`, false)]],
      },
    ];
    const entry = [
      [c(price("close"), reach, band(at)), { k: "last" as const, side: s, is: false }, step(`turned_${at}`, false)],
      [step(`walk_${at}`, true, p.walk), c(price(touch), reach, band(at))],
    ];
    return { steps, entry, exit: [[c(price(beyond), back, band("mid"))]] };
  };
  const [long, short] = [side("long"), side("short")];
  return {
    indicators: [{ id: "bb", type: "bb", period: p.period, mult: p.mult }],
    steps: [...long.steps, ...short.steps],
    long: long.entry,
    short: short.entry,
    exitLong: long.exit,
    exitShort: short.exit,
    onOpposite: "flip",
    warmup: p.period + 2,
  };
}

export function createBbWalkStrategy(opts: { id: string; period: number; mult: number; walk: number; qty: number; mandate: RiskMandate }): Strategy {
  let key = "";
  let run: Strategy | undefined;
  return {
    id: opts.id,
    version: "0.32.0",
    mandate: opts.mandate,
    onBar(ctx) {
      const p = { period: Number(ctx.params.period ?? opts.period), mult: Number(ctx.params.mult ?? opts.mult), walk: Number(ctx.params.walk ?? opts.walk) };
      if (!run || key !== JSON.stringify(p)) {
        key = JSON.stringify(p);
        run = createRulesStrategy({ id: opts.id, version: "0.32.0", qty: opts.qty, rules: bbWalkRules(p) });
      }
      return run.onBar(ctx);
    },
  };
}
