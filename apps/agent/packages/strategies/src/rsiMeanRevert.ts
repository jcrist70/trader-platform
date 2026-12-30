/** RSI mean-reversion — long when oversold, flatten when recovered / overbought. */

import type {
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarFeedback,
  StrategyBarResult,
  StrategyContext,
} from "@ta/shared";
import { round, rsiSeries } from "./indicators.js";

export type RsiMeanRevertOpts = {
  id: string;
  version?: string;
  rsiPeriod: number;
  /** Enter long when RSI crosses up through this level (e.g. 30) */
  oversSold: number;
  /** Flatten long when RSI crosses up through this level (e.g. 55) */
  takeProfitRsi: number;
  qty: number;
  mandate: RiskMandate;
};

export function createRsiMeanRevertStrategy(opts: RsiMeanRevertOpts): Strategy {
  const version = opts.version ?? "0.1.0";
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const period = Number(ctx.params.rsiPeriod ?? opts.rsiPeriod);
      const oversSold = Number(ctx.params.oversSold ?? opts.oversSold);
      const takeProfitRsi = Number(ctx.params.takeProfitRsi ?? opts.takeProfitRsi);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = period + 3;

      if (bars.length < need) {
        const feedback: StrategyBarFeedback = {
          verdict: "warmup",
          summary: `Warmup — need ${need} bars for RSI(${period}) (have ${bars.length})`,
          detailLines: [
            `Mean-reversion RSI needs ${need} finalized bars.`,
            `Enter when RSI rises through ${oversSold}; flatten when RSI rises through ${takeProfitRsi}.`,
            `Position: ${ctx.positionQty}.`,
          ],
          indicators: {
            barsRevealed: bars.length,
            barsNeeded: need,
            close: round(bar.close),
            positionQty: ctx.positionQty,
          },
        };
        return { intents: [], feedback };
      }

      const closes = bars.map((b) => b.close);
      const series = rsiSeries(closes, period);
      const i = closes.length - 1;
      const r0 = series[i - 1]!;
      const r1 = series[i]!;
      const rsi0 = Number.isFinite(r0) ? round(r0, 2) : null;
      const rsi1 = Number.isFinite(r1) ? round(r1, 2) : null;

      const crossUpOversold =
        rsi0 != null && rsi1 != null && rsi0 <= oversSold && rsi1 > oversSold;
      const crossUpTakeProfit =
        rsi0 != null && rsi1 != null && rsi0 <= takeProfitRsi && rsi1 > takeProfitRsi;

      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(bar.close),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        volume: bar.volume,
        rsi: rsi1,
        rsiPrev: rsi0,
        oversSold,
        takeProfitRsi,
        rsiPeriod: period,
        crossUpOversold,
        crossUpTakeProfit,
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      if (crossUpOversold && ctx.positionQty <= 0) {
        const intents: OrderIntent[] = [
          {
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: RSI(${period}) crossed up through ${oversSold}`,
          },
        ];
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary: `ENTER LONG ×${qty} — RSI bounce from oversold`,
            detailLines: [
              `Trigger: RSI(${period}) ${rsi0} → ${rsi1} crossed above oversold ${oversSold}.`,
              `Thesis: mean-reversion — selling pressure may be exhausting.`,
              `Take-profit flatten when RSI crosses above ${takeProfitRsi}.`,
              `Close ${round(bar.close)} · vol ${bar.volume} · mandate maxPos ${strategy.mandate.maxPositionShares}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      if (crossUpTakeProfit && ctx.positionQty > 0) {
        return {
          intents: [
            {
              symbol,
              side: "long",
              action: "flatten",
              qty: ctx.positionQty,
              type: "market",
              reason: `${opts.id}: RSI(${period}) crossed up through take-profit ${takeProfitRsi}`,
            },
          ],
          feedback: {
            verdict: "flatten_long",
            summary: `FLATTEN LONG ×${ctx.positionQty} — RSI recovered to ${takeProfitRsi}`,
            detailLines: [
              `Trigger: RSI(${period}) ${rsi0} → ${rsi1} crossed above ${takeProfitRsi}.`,
              `Mean-reversion exit: momentum recovered; lock the bounce.`,
              `Close ${round(bar.close)}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold",
          summary:
            rsi1 != null && rsi1 <= oversSold
              ? `HOLD — RSI ${rsi1} still ≤ oversold ${oversSold} (await cross-up)`
              : `HOLD — no RSI mean-reversion trigger`,
          detailLines: [
            `RSI(${period})=${rsi1} (prev ${rsi0}). Oversold=${oversSold} · TP=${takeProfitRsi}.`,
            crossUpOversold
              ? `Oversold cross fired but already positioned (pos ${ctx.positionQty}).`
              : `Enter only on RSI cross-up through ${oversSold} while flat.`,
            `Flatten only on RSI cross-up through ${takeProfitRsi} while long.`,
            `Close ${round(bar.close)} · OHLC ${round(bar.open)}/${round(bar.high)}/${round(bar.low)}/${round(bar.close)}.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
