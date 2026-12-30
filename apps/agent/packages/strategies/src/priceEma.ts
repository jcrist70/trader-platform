/** Price vs EMA — enter when close crosses above EMA; flatten when close crosses below. High activity for desk testing. */

import type {
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarFeedback,
  StrategyBarResult,
  StrategyContext,
} from "@ta/shared";
import { emaSeries, round } from "./indicators.js";

export type PriceEmaOpts = {
  id: string;
  version?: string;
  emaPeriod: number;
  qty: number;
  mandate: RiskMandate;
  /** If true, stay long whenever close>EMA (not only on cross). */
  alwaysIn?: boolean;
};

export function createPriceEmaStrategy(opts: PriceEmaOpts): Strategy {
  const version = opts.version ?? "0.2.0";
  const alwaysIn = opts.alwaysIn ?? true;
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const period = Number(ctx.params.emaPeriod ?? opts.emaPeriod);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const modeAlways = Boolean(ctx.params.alwaysIn ?? alwaysIn);
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = period + 2;

      if (bars.length < need) {
        const feedback: StrategyBarFeedback = {
          verdict: "warmup",
          summary: `Warmup — need ${need} bars for EMA${period} (have ${bars.length})`,
          detailLines: [
            `Price×EMA${period} needs ${need} finalized bars.`,
            `Enter when close > EMA; flatten when close < EMA (always-in=${modeAlways}).`,
          ],
          indicators: {
            barsRevealed: bars.length,
            barsNeeded: need,
            close: round(bar.close),
            positionQty: ctx.positionQty,
            emaPeriod: period,
          },
        };
        return { intents: [], feedback };
      }

      const closes = bars.map((b) => b.close);
      const ema = emaSeries(closes, period);
      const i = closes.length - 1;
      const e0 = ema[i - 1]!;
      const e1 = ema[i]!;
      const c0 = closes[i - 1]!;
      const c1 = closes[i]!;
      const above = c1 > e1;
      const below = c1 < e1;
      const crossUp = c0 <= e0 && c1 > e1;
      const crossDown = c0 >= e0 && c1 < e1;

      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(c1),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        volume: bar.volume,
        emaFast: round(e1),
        emaSlow: round(e1),
        emaPeriod: period,
        separation: round(c1 - e1),
        above,
        below,
        crossUp,
        crossDown,
        alwaysIn: modeAlways,
        stack: above ? "close>ema" : below ? "close<ema" : "close≈ema",
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      const wantEnter = modeAlways
        ? above && ctx.positionQty <= 0
        : crossUp && ctx.positionQty <= 0;
      const wantFlatten = modeAlways
        ? below && ctx.positionQty > 0
        : crossDown && ctx.positionQty > 0;

      if (wantEnter) {
        const intents: OrderIntent[] = [
          {
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: close ${round(c1)} > EMA${period} ${round(e1)}`,
          },
        ];
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary: `ENTER LONG ×${qty} — close > EMA${period}`,
            detailLines: [
              `Close ${round(c1)} vs EMA${period} ${round(e1)} (sep ${round(c1 - e1)}).`,
              `Mode always-in=${modeAlways} · prior close ${round(c0)} vs EMA ${round(e0)}.`,
              `Vol ${bar.volume} · mandate maxPos ${strategy.mandate.maxPositionShares}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      if (wantFlatten) {
        return {
          intents: [
            {
              symbol,
              side: "long",
              action: "flatten",
              qty: ctx.positionQty,
              type: "market",
              reason: `${opts.id}: close ${round(c1)} < EMA${period} ${round(e1)}`,
            },
          ],
          feedback: {
            verdict: "flatten_long",
            summary: `FLATTEN LONG ×${ctx.positionQty} — close < EMA${period}`,
            detailLines: [
              `Close ${round(c1)} dropped under EMA${period} ${round(e1)}.`,
              `Sep ${round(c1 - e1)}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold",
          summary: above
            ? `HOLD LONG — close still above EMA${period}`
            : `HOLD FLAT — close still below EMA${period}`,
          detailLines: [
            `Close ${round(c1)} · EMA${period} ${round(e1)} · sep ${round(c1 - e1)}.`,
            `Pos ${ctx.positionQty} · always-in=${modeAlways}.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
