/** Donchian-style breakout — long on N-bar high break, flatten on N-bar low break. */

import type {
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarFeedback,
  StrategyBarResult,
  StrategyContext,
} from "@ta/shared";
import { highestHigh, lowestLow, round } from "./indicators.js";

export type BreakoutOpts = {
  id: string;
  version?: string;
  lookback: number;
  qty: number;
  mandate: RiskMandate;
};

export function createBreakoutStrategy(opts: BreakoutOpts): Strategy {
  const version = opts.version ?? "0.1.0";
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const lookback = Number(ctx.params.lookback ?? opts.lookback);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = lookback + 2;

      if (bars.length < need) {
        const feedback: StrategyBarFeedback = {
          verdict: "warmup",
          summary: `Warmup — need ${need} bars for ${lookback}-bar channel (have ${bars.length})`,
          detailLines: [
            `Breakout needs prior ${lookback} bars (excluding current) to define channel.`,
            `Enter long when close > prior ${lookback}-bar high; flatten when close < prior ${lookback}-bar low.`,
            `Position: ${ctx.positionQty}.`,
          ],
          indicators: {
            barsRevealed: bars.length,
            barsNeeded: need,
            lookback,
            close: round(bar.close),
            positionQty: ctx.positionQty,
          },
        };
        return { intents: [], feedback };
      }

      const i = bars.length - 1;
      const from = i - lookback;
      const to = i - 1;
      const channelHigh = highestHigh(bars, from, to);
      const channelLow = lowestLow(bars, from, to);
      const breakUp = bar.close > channelHigh;
      const breakDown = bar.close < channelLow;

      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(bar.close),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        volume: bar.volume,
        channelHigh: round(channelHigh),
        channelLow: round(channelLow),
        lookback,
        breakUp,
        breakDown,
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      if (breakUp && ctx.positionQty <= 0) {
        const intents: OrderIntent[] = [
          {
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: close ${round(bar.close)} > ${lookback}-bar high ${round(channelHigh)}`,
          },
        ];
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary: `ENTER LONG ×${qty} — ${lookback}-bar high breakout`,
            detailLines: [
              `Trigger: close ${round(bar.close)} broke above prior ${lookback}-bar high ${round(channelHigh)}.`,
              `Channel low ${round(channelLow)} · thesis: momentum continuation after range expansion.`,
              `Exit: flatten when close breaks below prior ${lookback}-bar low.`,
              `Vol ${bar.volume} · mandate maxPos ${strategy.mandate.maxPositionShares}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      if (breakDown && ctx.positionQty > 0) {
        return {
          intents: [
            {
              symbol,
              side: "long",
              action: "flatten",
              qty: ctx.positionQty,
              type: "market",
              reason: `${opts.id}: close ${round(bar.close)} < ${lookback}-bar low ${round(channelLow)}`,
            },
          ],
          feedback: {
            verdict: "flatten_long",
            summary: `FLATTEN LONG ×${ctx.positionQty} — ${lookback}-bar low breakdown`,
            detailLines: [
              `Trigger: close ${round(bar.close)} broke below prior ${lookback}-bar low ${round(channelLow)}.`,
              `Channel high was ${round(channelHigh)} — momentum failed.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold",
          summary: breakUp
            ? `HOLD — breakout but already long`
            : `HOLD — inside ${lookback}-bar channel`,
          detailLines: [
            `Close ${round(bar.close)} vs channel [${round(channelLow)}, ${round(channelHigh)}].`,
            `Break-up=${breakUp} · break-down=${breakDown} · pos ${ctx.positionQty}.`,
            `Enter only on close > channel high while flat; flatten on close < channel low while long.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
