/** What a playbook does on one day, as it would be drawn on its chart (0.35.0): each trade with where it was wrong and where it meant to get. */
import type { ChartBar } from "@ta/shared";
import { DEFAULT_COST, testDay } from "../daytest.js";
import { parsePlaybook } from "./lang.js";
import { startsAt } from "./market.js";
import { createPlaybookStrategy, type Entered, type Plan, warmupOfBook } from "./run.js";

export interface DrawnTrade extends Plan {
  side: "long" | "short";
  /** The candle it was decided on, once finished; the one it was filled at the open of; the one it got out at the open of. */
  decided: number;
  in: number;
  out: number;
  entry: number;
  exit: number;
  pl: number;
  exitWhy: string;
  /** What made it: the setup, and where its stages were. */
  by?: Entered;
  /** A share: what was at risk, and what there was to gain, when it was entered. */
  risk?: number;
  reward?: number;
}
export function tradesOn(text: string, qty: number, bars: ChartBar[], cost = DEFAULT_COST): DrawnTrade[] {
  const { book, problems } = parsePlaybook(text);
  if (problems.length || !book.setups.some((s) => s.side)) return [];
  const s = createPlaybookStrategy({ id: "drawn", version: "0", qty, book });
  const before = bars.filter((b) => startsAt(b.time) < "09:30");
  const session = bars.filter((b) => startsAt(b.time) >= "09:30" && startsAt(b.time) < "16:00");
  if (session.length + before.length < warmupOfBook(book)) return [];
  const plans = new Map<number, Plan>();
  const made = new Map<number, Entered>();
  // Its place is asked for on the first candle it is held, by what was so when it was decided.
  const asked = {
    ...s,
    onBar: (ctx: Parameters<typeof s.onBar>[0]) => {
      const i = ctx.bars.length - 1;
      const at = ctx.bars[i]!.time;
      if (ctx.positionQty && ctx.avgEntry && !plans.has(at) && !held) plans.set(at, s.plan(ctx.positionQty > 0 ? "long" : "short", ctx.avgEntry, i - 1));
      held = ctx.positionQty !== 0;
      const r = s.onBar(ctx);
      // Turned round on one candle: the next one is another trade.
      if (r?.intents.some((o) => o.action === "enter")) {
        held = false;
        made.set(at, s.entered()!);
      }
      return r;
    },
  };
  let held = false;
  const index = (hm: string, from = 0) => bars.findIndex((b, i) => i >= from && startsAt(b.time) === hm);
  return testDay(asked, {}, qty, cost, "", session, before).map((t) => {
    const i = index(t.in);
    const o = index(t.out, i);
    const p = plans.get(bars[i]!.time) ?? {};
    const d = t.side === "long" ? 1 : -1;
    const by = i ? made.get(bars[i - 1]!.time) : undefined;
    return {
      ...p,
      ...(by ? { by } : {}),
      side: t.side,
      decided: i - 1,
      in: i,
      out: o < 0 ? bars.length - 1 : o,
      entry: t.entry,
      exit: t.exit,
      pl: t.pl,
      exitWhy: t.exitWhy ?? "",
      ...(p.stop !== undefined ? { risk: d * (t.entry - p.stop) } : {}),
      ...(p.aim !== undefined ? { reward: d * (p.aim - t.entry) } : {}),
    };
  });
}
