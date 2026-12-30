/**
 * Bollinger band-to-band fade (mean reversion):
 * - SHORT when close >= BB upper; exit SHORT when close <= BB lower (flip long)
 * - LONG when close <= BB lower; exit LONG when close >= BB upper (flip short)
 * Matches classic range fade; desk chart BB uses period SMA ± mult·σ (population).
 */

import type {
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarFeedback,
  StrategyBarResult,
  StrategyContext,
} from "@ta/shared";
import { bollingerAt, round } from "./indicators.js";

export type BbFadeOpts = {
  id: string;
  version?: string;
  period: number;
  mult: number;
  qty: number;
  mandate: RiskMandate;
};

export function createBbFadeStrategy(opts: BbFadeOpts): Strategy {
  const version = opts.version ?? "0.2.0";
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const period = Number(ctx.params.period ?? opts.period);
      const mult = Number(ctx.params.mult ?? opts.mult);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = period + 1;

      if (bars.length < need) {
        return {
          intents: [],
          feedback: {
            verdict: "warmup",
            summary: `Warmup — need ${need} bars for BB(${period},${mult}) (have ${bars.length})`,
            detailLines: [
              `SHORT @ BB high · out/flip LONG @ BB low · and vice versa.`,
              `Position: ${ctx.positionQty}.`,
            ],
            indicators: {
              barsRevealed: bars.length,
              barsNeeded: need,
              close: round(bar.close),
              positionQty: ctx.positionQty,
              period,
              mult,
            },
          },
        };
      }

      const closes = bars.map((b) => b.close);
      const i = closes.length - 1;
      const bb = bollingerAt(closes, i, period, mult);
      if (!bb) {
        return {
          intents: [],
          feedback: {
            verdict: "error",
            summary: "BB calc failed",
            detailLines: ["bollingerAt returned null after warmup."],
            indicators: { close: round(bar.close), positionQty: ctx.positionQty },
          },
        };
      }

      const close = bar.close;
      const atUpper = close >= bb.upper;
      const atLower = close <= bb.lower;
      const zone = atUpper ? "atUpper" : atLower ? "atLower" : "inside";
      const pctB =
        bb.upper === bb.lower ? 0.5 : (close - bb.lower) / (bb.upper - bb.lower);

      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(close),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        volume: bar.volume,
        emaFast: round(bb.upper),
        emaSlow: round(bb.lower),
        bbUpper: round(bb.upper),
        bbLower: round(bb.lower),
        bbMid: round(bb.mid),
        bbStdev: round(bb.stdev),
        separation: round(close - bb.mid),
        pctB: round(pctB, 3),
        atUpper,
        atLower,
        stack: zone,
        period,
        mult,
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      const intents: OrderIntent[] = [];
      let verdict: StrategyBarFeedback["verdict"] = "hold";
      let summary = "";
      const details: string[] = [];

      // BB high → short (flatten long first if needed)
      if (atUpper && ctx.positionQty >= 0) {
        if (ctx.positionQty > 0) {
          intents.push({
            symbol,
            side: "long",
            action: "flatten",
            qty: ctx.positionQty,
            type: "market",
            reason: `${opts.id}: close ${round(close)} ≥ BB upper ${round(bb.upper)} — flatten long`,
          });
        }
        intents.push({
          symbol,
          side: "short",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: SHORT at BB high ${round(bb.upper)}`,
        });
        verdict = "enter_short";
        summary = `ENTER SHORT ×${qty} — close ≥ BB upper`;
        details.push(
          `Fade: close ${round(close)} ≥ upper ${round(bb.upper)} (mid ${round(bb.mid)} · σ ${round(bb.stdev)}).`,
          `%B=${round(pctB, 3)} · exit/flip long when close ≤ lower ${round(bb.lower)}.`,
          ctx.positionQty > 0 ? `Was long ${ctx.positionQty}; flipping to short.` : `Flat → short.`,
        );
      } else if (atLower && ctx.positionQty <= 0) {
        // BB low → long (flatten short first if needed)
        if (ctx.positionQty < 0) {
          intents.push({
            symbol,
            side: "short",
            action: "flatten",
            qty: Math.abs(ctx.positionQty),
            type: "market",
            reason: `${opts.id}: close ${round(close)} ≤ BB lower ${round(bb.lower)} — flatten short`,
          });
        }
        intents.push({
          symbol,
          side: "long",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: LONG at BB low ${round(bb.lower)}`,
        });
        verdict = "enter_long";
        summary = `ENTER LONG ×${qty} — close ≤ BB lower`;
        details.push(
          `Fade: close ${round(close)} ≤ lower ${round(bb.lower)} (mid ${round(bb.mid)} · σ ${round(bb.stdev)}).`,
          `%B=${round(pctB, 3)} · exit/flip short when close ≥ upper ${round(bb.upper)}.`,
          ctx.positionQty < 0 ? `Was short ${ctx.positionQty}; flipping to long.` : `Flat → long.`,
        );
      } else if (atUpper && ctx.positionQty < 0) {
        summary = `HOLD SHORT — still at/above BB upper`;
        details.push(
          `Already short ${ctx.positionQty}; close ${round(close)} ≥ upper ${round(bb.upper)}.`,
          `Out of short only when close ≤ BB lower ${round(bb.lower)}.`,
        );
      } else if (atLower && ctx.positionQty > 0) {
        summary = `HOLD LONG — still at/below BB lower`;
        details.push(
          `Already long ${ctx.positionQty}; close ${round(close)} ≤ lower ${round(bb.lower)}.`,
          `Out of long only when close ≥ BB upper ${round(bb.upper)}.`,
        );
      } else if (ctx.positionQty > 0) {
        summary = `HOLD LONG — inside bands · waiting for BB upper exit`;
        details.push(
          `Long ${ctx.positionQty}; zone=${zone}. Exit/flip short at upper ${round(bb.upper)}.`,
          `Close ${round(close)} · mid ${round(bb.mid)} · %B=${round(pctB, 3)}.`,
        );
      } else if (ctx.positionQty < 0) {
        summary = `HOLD SHORT — inside bands · waiting for BB lower exit`;
        details.push(
          `Short ${ctx.positionQty}; zone=${zone}. Exit/flip long at lower ${round(bb.lower)}.`,
          `Close ${round(close)} · mid ${round(bb.mid)} · %B=${round(pctB, 3)}.`,
        );
      } else {
        summary = `HOLD FLAT — inside BB · waiting for band touch`;
        details.push(
          `No touch: upper ${round(bb.upper)} · lower ${round(bb.lower)} · close ${round(close)}.`,
          `SHORT @ high · LONG @ low · BB(${period},${mult}).`,
        );
      }

      return {
        intents,
        feedback: {
          verdict,
          summary,
          detailLines: details.length
            ? details
            : [`BB(${period},${mult}) zone=${zone} · pos ${ctx.positionQty}.`],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
