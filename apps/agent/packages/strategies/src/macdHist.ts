/**
 * MACD histogram always-in — long while hist>0, short while hist<0.
 * Aggressive trend-follow for 1m desk testing (uses standard 12/26/9).
 */

import type {
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarResult,
  StrategyContext,
} from "@ta/shared";
import { macdSeries, round } from "./indicators.js";

export type MacdHistOpts = {
  id: string;
  version?: string;
  fast: number;
  slow: number;
  signal: number;
  qty: number;
  mandate: RiskMandate;
};

export function createMacdHistStrategy(opts: MacdHistOpts): Strategy {
  const version = opts.version ?? "0.2.0";
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const fast = Number(ctx.params.fast ?? opts.fast);
      const slow = Number(ctx.params.slow ?? opts.slow);
      const signalP = Number(ctx.params.signal ?? opts.signal);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = slow + signalP + 2;

      if (bars.length < need) {
        return {
          intents: [],
          feedback: {
            verdict: "warmup",
            summary: `Warmup — MACD(${fast},${slow},${signalP}) needs ${need} bars (have ${bars.length})`,
            detailLines: [`Long while hist>0 · short while hist<0.`],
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
      const { macd, signal, hist } = macdSeries(closes, fast, slow, signalP);
      const i = closes.length - 1;
      const h = hist[i]!;
      const m = macd[i]!;
      const s = signal[i]!;
      if (!Number.isFinite(h)) {
        return {
          intents: [],
          feedback: {
            verdict: "hold",
            summary: "HOLD — MACD hist not ready",
            detailLines: ["Histogram NaN."],
            indicators: { close: round(bar.close), positionQty: ctx.positionQty },
          },
        };
      }

      const bull = h > 0;
      const bear = h < 0;
      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(bar.close),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        volume: bar.volume,
        emaFast: round(m),
        emaSlow: round(s),
        separation: round(h),
        macd: round(m),
        macdSignal: round(s),
        macdHist: round(h),
        stack: bull ? "hist>0" : bear ? "hist<0" : "hist≈0",
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      const intents: OrderIntent[] = [];

      if (bull && ctx.positionQty <= 0) {
        if (ctx.positionQty < 0) {
          intents.push({
            symbol,
            side: "short",
            action: "flatten",
            qty: Math.abs(ctx.positionQty),
            type: "market",
            reason: `${opts.id}: hist ${round(h)} > 0 — flatten short`,
          });
        }
        intents.push({
          symbol,
          side: "long",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: hist ${round(h)} > 0 — long`,
        });
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary: `ENTER LONG ×${qty} — MACD hist > 0`,
            detailLines: [
              `Hist ${round(h)} · MACD ${round(m)} · signal ${round(s)}.`,
              `Always-in: stay long while histogram positive.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      if (bear && ctx.positionQty >= 0) {
        if (ctx.positionQty > 0) {
          intents.push({
            symbol,
            side: "long",
            action: "flatten",
            qty: ctx.positionQty,
            type: "market",
            reason: `${opts.id}: hist ${round(h)} < 0 — flatten long`,
          });
        }
        intents.push({
          symbol,
          side: "short",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: hist ${round(h)} < 0 — short`,
        });
        return {
          intents,
          feedback: {
            verdict: "enter_short",
            summary: `ENTER SHORT ×${qty} — MACD hist < 0`,
            detailLines: [
              `Hist ${round(h)} · MACD ${round(m)} · signal ${round(s)}.`,
              `Always-in: stay short while histogram negative.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold",
          summary: bull
            ? `HOLD LONG — hist ${round(h)} still > 0`
            : bear
              ? `HOLD SHORT — hist ${round(h)} still < 0`
              : `HOLD — hist ≈ 0`,
          detailLines: [
            `MACD(${fast},${slow},${signalP}) hist=${round(h)} · pos ${ctx.positionQty}.`,
            `Close ${round(bar.close)}.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
