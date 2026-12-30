/**
 * Connors-style RSI(2) extremes — aggressive two-sided mean reversion.
 * Long when RSI(2) ≤ oversSold; short when RSI(2) ≥ overBought;
 * flatten long when RSI ≥ longExit; flatten short when RSI ≤ shortExit.
 */

import type {
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarFeedback,
  StrategyBarResult,
  StrategyContext,
} from "@ta/shared";
import { round, rsiSeries } from "./indicators.js";

export type Rsi2Opts = {
  id: string;
  version?: string;
  rsiPeriod: number;
  oversSold: number;
  overBought: number;
  longExit: number;
  shortExit: number;
  qty: number;
  mandate: RiskMandate;
};

export function createRsi2Strategy(opts: Rsi2Opts): Strategy {
  const version = opts.version ?? "0.2.0";
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const period = Number(ctx.params.rsiPeriod ?? opts.rsiPeriod);
      const oversSold = Number(ctx.params.oversSold ?? opts.oversSold);
      const overBought = Number(ctx.params.overBought ?? opts.overBought);
      const longExit = Number(ctx.params.longExit ?? opts.longExit);
      const shortExit = Number(ctx.params.shortExit ?? opts.shortExit);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = period + 3;

      if (bars.length < need) {
        return {
          intents: [],
          feedback: {
            verdict: "warmup",
            summary: `Warmup — RSI(${period}) needs ${need} bars (have ${bars.length})`,
            detailLines: [
              `Long ≤${oversSold} · short ≥${overBought} · exit L≥${longExit} / S≤${shortExit}.`,
            ],
            indicators: {
              barsRevealed: bars.length,
              barsNeeded: need,
              close: round(bar.close),
              positionQty: ctx.positionQty,
            },
          },
        };
      }

      const closes = bars.map((b) => b.close);
      const series = rsiSeries(closes, period);
      const i = closes.length - 1;
      const r = series[i]!;
      const rsi = Number.isFinite(r) ? round(r, 2) : null;
      if (rsi == null) {
        return {
          intents: [],
          feedback: {
            verdict: "hold",
            summary: "HOLD — RSI not ready",
            detailLines: ["RSI value NaN."],
            indicators: { close: round(bar.close), positionQty: ctx.positionQty },
          },
        };
      }

      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(bar.close),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        volume: bar.volume,
        emaFast: rsi,
        emaSlow: oversSold,
        separation: round(rsi - 50),
        rsi,
        oversSold,
        overBought,
        longExit,
        shortExit,
        stack: rsi <= oversSold ? "rsi-oversold" : rsi >= overBought ? "rsi-overbought" : "rsi-mid",
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      const intents: OrderIntent[] = [];

      // Exit / flip priority
      if (ctx.positionQty > 0 && rsi >= longExit) {
        intents.push({
          symbol,
          side: "long",
          action: "flatten",
          qty: ctx.positionQty,
          type: "market",
          reason: `${opts.id}: RSI ${rsi} ≥ longExit ${longExit}`,
        });
        if (rsi >= overBought) {
          intents.push({
            symbol,
            side: "short",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: flip SHORT RSI ${rsi} ≥ ${overBought}`,
          });
          return done("enter_short", `FLATTEN LONG + ENTER SHORT ×${qty} — RSI overbought`, intents, baseIndicators, rsi, opts);
        }
        return done("flatten_long", `FLATTEN LONG ×${ctx.positionQty} — RSI ${rsi} ≥ ${longExit}`, intents, baseIndicators, rsi, opts);
      }

      if (ctx.positionQty < 0 && rsi <= shortExit) {
        intents.push({
          symbol,
          side: "short",
          action: "flatten",
          qty: Math.abs(ctx.positionQty),
          type: "market",
          reason: `${opts.id}: RSI ${rsi} ≤ shortExit ${shortExit}`,
        });
        if (rsi <= oversSold) {
          intents.push({
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: flip LONG RSI ${rsi} ≤ ${oversSold}`,
          });
          return done("enter_long", `FLATTEN SHORT + ENTER LONG ×${qty} — RSI oversold`, intents, baseIndicators, rsi, opts);
        }
        return done("flatten_short", `FLATTEN SHORT ×${Math.abs(ctx.positionQty)} — RSI ${rsi} ≤ ${shortExit}`, intents, baseIndicators, rsi, opts);
      }

      if (rsi <= oversSold && ctx.positionQty <= 0) {
        if (ctx.positionQty < 0) {
          intents.push({
            symbol,
            side: "short",
            action: "flatten",
            qty: Math.abs(ctx.positionQty),
            type: "market",
            reason: `${opts.id}: flatten short before long`,
          });
        }
        intents.push({
          symbol,
          side: "long",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: RSI(${period}) ${rsi} ≤ ${oversSold}`,
        });
        return done("enter_long", `ENTER LONG ×${qty} — RSI(${period}) ≤ ${oversSold}`, intents, baseIndicators, rsi, opts);
      }

      if (rsi >= overBought && ctx.positionQty >= 0) {
        if (ctx.positionQty > 0) {
          intents.push({
            symbol,
            side: "long",
            action: "flatten",
            qty: ctx.positionQty,
            type: "market",
            reason: `${opts.id}: flatten long before short`,
          });
        }
        intents.push({
          symbol,
          side: "short",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: RSI(${period}) ${rsi} ≥ ${overBought}`,
        });
        return done("enter_short", `ENTER SHORT ×${qty} — RSI(${period}) ≥ ${overBought}`, intents, baseIndicators, rsi, opts);
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold",
          summary:
            ctx.positionQty > 0
              ? `HOLD LONG — RSI ${rsi} (exit ≥${longExit})`
              : ctx.positionQty < 0
                ? `HOLD SHORT — RSI ${rsi} (exit ≤${shortExit})`
                : `HOLD FLAT — RSI ${rsi} between ${oversSold}–${overBought}`,
          detailLines: [
            `RSI(${period})=${rsi} · L≤${oversSold} S≥${overBought} · exits L≥${longExit} S≤${shortExit}.`,
            `Close ${round(bar.close)} · pos ${ctx.positionQty}.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}

function done(
  verdict: StrategyBarFeedback["verdict"],
  summary: string,
  intents: OrderIntent[],
  indicators: Record<string, number | string | boolean | null>,
  rsi: number,
  opts: Rsi2Opts,
): StrategyBarResult {
  return {
    intents,
    feedback: {
      verdict,
      summary,
      detailLines: [
        `RSI=${rsi}. Connors-style extreme fade (${opts.id}).`,
        `Mandate maxPos ${opts.mandate.maxPositionShares}.`,
      ],
      indicators,
    },
  };
}
