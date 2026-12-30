/**
 * JC BB 2 — outer-band flip (does NOT modify JC BB).
 *
 * Outer trigger (any of):
 *   UPPER: high pierces BB upper
 *          OR (tol>0 && |high−upper|≤tol)   — wick proximity
 *          OR close crosses upper
 *          OR (tol>0 && |close−upper|≤tol)  — close proximity
 *   LOWER: low pierces BB lower
 *          OR (tol>0 && |low−lower|≤tol)    — wick proximity
 *          OR close crosses lower
 *          OR (tol>0 && |close−lower|≤tol)
 *
 * On UPPER fire: SELL LONG (if long) + OPEN SHORT
 * On LOWER fire: COVER SHORT (if short) + OPEN LONG
 *
 * Chart-matched defaults: BB(20, 2σ).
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
import { bandTrigger, crossedLower, crossedUpper } from "./jcBb.js";

export type JcBb2Opts = {
  id: string;
  version?: string;
  period: number;
  mult: number;
  qty: number;
  boundaryTolUsd: number;
  mandate: RiskMandate;
};

export function createJcBb2Strategy(opts: JcBb2Opts): Strategy {
  const version = opts.version ?? "0.2.0";
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const period = Number(ctx.params.period ?? opts.period);
      const mult = Number(ctx.params.mult ?? opts.mult);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const tol = Math.max(0, Number(ctx.params.boundaryTolUsd ?? opts.boundaryTolUsd));
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = period + 2;

      if (bars.length < need) {
        return {
          intents: [],
          feedback: {
            verdict: "warmup",
            summary: `Warmup — JC BB 2 (${period},${mult}) need ${need} bars (have ${bars.length})`,
            detailLines: [
              `Outer BB: high/low PIERCE · (tol>0) wick |H−up|/|L−lo|≤$${tol} · close cross/tol.`,
              `FLIP: sell long → open short · cover short → open long.`,
            ],
            indicators: {
              barsRevealed: bars.length,
              barsNeeded: need,
              close: round(bar.close),
              positionQty: ctx.positionQty,
              boundaryTolUsd: tol,
              strategyId: opts.id,
            },
          },
        };
      }

      const closes = bars.map((b) => b.close);
      const i = closes.length - 1;
      const bb = bollingerAt(closes, i, period, mult);
      const bbPrev = bollingerAt(closes, i - 1, period, mult);
      if (!bb || !bbPrev) {
        return {
          intents: [],
          feedback: {
            verdict: "error",
            summary: "BB calc failed",
            detailLines: ["bollingerAt returned null."],
            indicators: { close: round(bar.close), positionQty: ctx.positionQty },
          },
        };
      }

      const close = bar.close;
      const high = bar.high;
      const low = bar.low;
      const prevClose = closes[i - 1]!;
      const distUpper = Math.abs(close - bb.upper);
      const distLower = Math.abs(close - bb.lower);
      // Wick distance to outer band (0 when pierced / through)
      const wickDistUpper = high >= bb.upper ? 0 : bb.upper - high;
      const wickDistLower = low <= bb.lower ? 0 : low - bb.lower;
      // Wick/pierce of outer BB line — what you see on the chart when the wick tags BB up/lo
      const pierceUpper = high >= bb.upper;
      const pierceLower = low <= bb.lower;
      const nearWickUpper = tol > 0 && wickDistUpper <= tol;
      const nearWickLower = tol > 0 && wickDistLower <= tol;
      const nearCloseUpper = tol > 0 && distUpper <= tol;
      const nearCloseLower = tol > 0 && distLower <= tol;
      const crossUpper = crossedUpper(prevClose, close, bbPrev.upper, bb.upper);
      const crossLower = crossedLower(prevClose, close, bbPrev.lower, bb.lower);
      const fireUpper =
        pierceUpper ||
        nearWickUpper ||
        bandTrigger({ crossed: crossUpper, dist: distUpper, tol });
      const fireLower =
        pierceLower ||
        nearWickLower ||
        bandTrigger({ crossed: crossLower, dist: distLower, tol });
      const mid = bb.mid;

      // Prefer the band that was pierced / nearer by wick or close
      const upperScore = Math.min(wickDistUpper, distUpper);
      const lowerScore = Math.min(wickDistLower, distLower);
      const preferUpper =
        fireUpper && (!fireLower || upperScore <= lowerScore);
      const preferLower =
        fireLower && (!fireUpper || lowerScore < upperScore);

      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(close),
        open: round(bar.open),
        high: round(high),
        low: round(low),
        volume: bar.volume,
        emaFast: round(bb.upper),
        emaSlow: round(bb.lower),
        bbUpper: round(bb.upper),
        bbLower: round(bb.lower),
        bbMid: round(mid),
        bbStdev: round(bb.stdev),
        separation: round(close - mid),
        distUpper: round(distUpper),
        distLower: round(distLower),
        wickDistUpper: round(wickDistUpper),
        wickDistLower: round(wickDistLower),
        boundaryTolUsd: tol,
        pierceUpper,
        pierceLower,
        crossUpper,
        crossLower,
        nearWickUpper,
        nearWickLower,
        nearCloseUpper,
        nearCloseLower,
        nearUpper: nearCloseUpper || nearWickUpper,
        nearLower: nearCloseLower || nearWickLower,
        fireUpper,
        fireLower,
        crossOnly: tol <= 0,
        stack: preferUpper
          ? "fireUpper"
          : preferLower
            ? "fireLower"
            : close > mid
              ? "aboveMid"
              : "belowMid",
        period,
        mult,
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
        flipMode: "outer",
        wickTrigger: true,
        wickTol: true,
      };

      const pos = ctx.positionQty;
      const intents: OrderIntent[] = [];
      const trigLabel = (
        isUpper: boolean,
        pierced: boolean,
        wickNear: boolean,
        crossed: boolean,
      ) => {
        if (pierced) {
          return isUpper
            ? `HIGH pierced BB upper ${round(bb.upper)} (wick)`
            : `LOW pierced BB lower ${round(bb.lower)} (wick)`;
        }
        if (wickNear) {
          return isUpper
            ? `HIGH within $${tol} of BB upper ${round(bb.upper)} (wick tol)`
            : `LOW within $${tol} of BB lower ${round(bb.lower)} (wick tol)`;
        }
        if (crossed) {
          return `close crossed BB ${isUpper ? "upper" : "lower"}`;
        }
        return `close within $${tol} of BB ${isUpper ? "upper" : "lower"}`;
      };

      // UPPER → sell long (if any) + open short
      if (preferUpper && pos >= 0) {
        const why = trigLabel(true, pierceUpper, nearWickUpper, crossUpper);
        if (pos > 0) {
          intents.push({
            symbol,
            side: "long",
            action: "flatten",
            qty: pos,
            type: "market",
            reason: `${opts.id}: SELL LONG — ${why}`,
          });
        }
        intents.push({
          symbol,
          side: "short",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: OPEN SHORT — ${why}`,
        });
        return {
          intents,
          feedback: {
            verdict: "enter_short",
            summary:
              pos > 0
                ? `SELL LONG → OPEN SHORT ×${qty} — BB outer`
                : `OPEN SHORT ×${qty} — BB outer`,
            detailLines: [
              `JC BB 2 flip: ${pos > 0 ? "sell long then " : ""}open short.`,
              `Trigger: ${why}.`,
              `H/L/C ${round(high)}/${round(low)}/${round(close)} · BB up ${round(bb.upper)} · lo ${round(bb.lower)}.`,
              `wickDistUp=${round(wickDistUpper)} · distCloseUp=${round(distUpper)} · tol=$${tol}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      // LOWER → cover short (if any) + open long
      if (preferLower && pos <= 0) {
        const why = trigLabel(false, pierceLower, nearWickLower, crossLower);
        if (pos < 0) {
          intents.push({
            symbol,
            side: "short",
            action: "flatten",
            qty: Math.abs(pos),
            type: "market",
            reason: `${opts.id}: COVER SHORT — ${why}`,
          });
        }
        intents.push({
          symbol,
          side: "long",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: OPEN LONG — ${why}`,
        });
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary:
              pos < 0
                ? `COVER SHORT → OPEN LONG ×${qty} — BB outer`
                : `OPEN LONG ×${qty} — BB outer`,
            detailLines: [
              `JC BB 2 flip: ${pos < 0 ? "cover short then " : ""}open long.`,
              `Trigger: ${why}.`,
              `H/L/C ${round(high)}/${round(low)}/${round(close)} · BB lo ${round(bb.lower)} · up ${round(bb.upper)}.`,
              `wickDistLo=${round(wickDistLower)} · distCloseLo=${round(distLower)} · tol=$${tol}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      let summary: string;
      if (pos > 0) {
        summary =
          tol > 0
            ? `HOLD LONG — wait HIGH≥up or |HIGH−up|≤$${tol} (or close) to sell→short`
            : "HOLD LONG — wait HIGH≥BB up (wick) to sell→short";
      } else if (pos < 0) {
        summary =
          tol > 0
            ? `HOLD SHORT — wait LOW≤lo or |LOW−lo|≤$${tol} (or close) to cover→long`
            : "HOLD SHORT — wait LOW≤BB lo (wick) to cover→long";
      } else {
        summary =
          tol > 0
            ? `HOLD FLAT — wait outer pierce or wick/close within $${tol}`
            : "HOLD FLAT — wait HIGH/LOW pierce of BB outer";
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold" as StrategyBarFeedback["verdict"],
          summary,
          detailLines: [
            `H/L/C ${round(high)}/${round(low)}/${round(close)} · up ${round(bb.upper)} · mid ${round(mid)} · lo ${round(bb.lower)}.`,
            `pierceU/L=${pierceUpper}/${pierceLower} · nearWickU/L=${nearWickUpper}/${nearWickLower} · fireU/L=${fireUpper}/${fireLower}.`,
            `wickDistU/L=${round(wickDistUpper)}/${round(wickDistLower)} · closeDistU/L=${round(distUpper)}/${round(distLower)} · tol=$${tol}.`,
            `JC BB 2: wick pierce OR wick/close within tol · sell long→short · cover short→long.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
