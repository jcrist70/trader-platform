/**
 * JC BB — fade outer BB bands with explicit cross OR proximity trigger.
 *
 * Entry (from flat):
 *   SHORT when close crosses up through BB upper, OR (tol > 0 and |close−upper| ≤ tol)
 *   LONG  when close crosses down through BB lower, OR (tol > 0 and |close−lower| ≤ tol)
 *   tol === 0 → cross only (proximity never fires)
 *
 * Exit: flatten on BB mid cross (cover/sale at midline).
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

export type JcBbOpts = {
  id: string;
  version?: string;
  period: number;
  mult: number;
  qty: number;
  boundaryTolUsd: number;
  mandate: RiskMandate;
};

/** True band cross: prior close on the inside, this close at/through the outer. */
export function crossedUpper(
  prevClose: number,
  close: number,
  prevUpper: number,
  upper: number,
): boolean {
  return prevClose < prevUpper && close >= upper;
}

export function crossedLower(
  prevClose: number,
  close: number,
  prevLower: number,
  lower: number,
): boolean {
  return prevClose > prevLower && close <= lower;
}

/** Trigger = cross, or (tol > 0 and within tol). tol=0 ⇒ cross only. */
export function bandTrigger(args: {
  crossed: boolean;
  dist: number;
  tol: number;
}): boolean {
  const tol = Math.max(0, args.tol);
  if (args.crossed) return true;
  if (tol <= 0) return false;
  return args.dist <= tol;
}

export function createJcBbStrategy(opts: JcBbOpts): Strategy {
  const version = opts.version ?? "0.1.0";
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
            summary: `Warmup — JC BB(${period},${mult}) need ${need} bars (have ${bars.length})`,
            detailLines: [
              `tol=$${tol} · ${tol <= 0 ? "CROSS-ONLY mode" : "cross OR |close−band|≤tol"}.`,
              `Exit: flatten on BB mid cross.`,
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
      const prevClose = closes[i - 1]!;
      const distUpper = Math.abs(close - bb.upper);
      const distLower = Math.abs(close - bb.lower);
      const crossUpper = crossedUpper(prevClose, close, bbPrev.upper, bb.upper);
      const crossLower = crossedLower(prevClose, close, bbPrev.lower, bb.lower);
      const fireUpper = bandTrigger({ crossed: crossUpper, dist: distUpper, tol });
      const fireLower = bandTrigger({ crossed: crossLower, dist: distLower, tol });

      const mid = bb.mid;
      const midPrev = bbPrev.mid;
      const crossMidDown = prevClose > midPrev && close <= mid;
      const crossMidUp = prevClose < midPrev && close >= mid;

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
        bbMid: round(mid),
        bbStdev: round(bb.stdev),
        separation: round(close - mid),
        distUpper: round(distUpper),
        distLower: round(distLower),
        boundaryTolUsd: tol,
        crossUpper,
        crossLower,
        nearUpper: tol > 0 && distUpper <= tol,
        nearLower: tol > 0 && distLower <= tol,
        fireUpper,
        fireLower,
        crossMidDown,
        crossMidUp,
        crossOnly: tol <= 0,
        stack: fireUpper ? "fireUpper" : fireLower ? "fireLower" : close > mid ? "aboveMid" : "belowMid",
        period,
        mult,
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      const pos = ctx.positionQty;
      const intents: OrderIntent[] = [];

      // --- exits first: mid cross ---
      if (pos < 0 && crossMidDown) {
        intents.push({
          symbol,
          side: "short",
          action: "flatten",
          qty: Math.abs(pos),
          type: "market",
          reason: `${opts.id}: cover short — close crossed BB mid ${round(mid)}`,
        });
        return {
          intents,
          feedback: {
            verdict: "flatten_short",
            summary: `FLATTEN SHORT ×${Math.abs(pos)} — BB mid cross`,
            detailLines: [
              `JC BB mid-exit: close ${round(close)} crossed down through mid ${round(mid)}.`,
              `Opened on outer-band cross/tol; target mid.`,
            ],
            indicators: baseIndicators,
          },
        };
      }
      if (pos > 0 && crossMidUp) {
        intents.push({
          symbol,
          side: "long",
          action: "flatten",
          qty: pos,
          type: "market",
          reason: `${opts.id}: sell long — close crossed BB mid ${round(mid)}`,
        });
        return {
          intents,
          feedback: {
            verdict: "flatten_long",
            summary: `FLATTEN LONG ×${pos} — BB mid cross`,
            detailLines: [
              `JC BB mid-exit: close ${round(close)} crossed up through mid ${round(mid)}.`,
              `Opened on outer-band cross/tol; target mid.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      // Prefer closer / stronger upper fire if both
      const preferUpper =
        fireUpper && (!fireLower || distUpper <= distLower);
      const preferLower =
        fireLower && (!fireUpper || distLower < distUpper);

      if (preferUpper && pos === 0 && close > mid) {
        intents.push({
          symbol,
          side: "short",
          action: "enter",
          qty,
          type: "market",
          reason: crossUpper
            ? `${opts.id}: SHORT — crossed BB upper ${round(bb.upper)}`
            : `${opts.id}: SHORT — within $${tol} of BB upper ${round(bb.upper)}`,
        });
        return {
          intents,
          feedback: {
            verdict: "enter_short",
            summary: crossUpper
              ? `ENTER SHORT ×${qty} — crossed BB upper · exit @ mid`
              : `ENTER SHORT ×${qty} — within $${tol} of upper · exit @ mid`,
            detailLines: [
              `Trigger: crossUpper=${crossUpper} · nearTol=${tol > 0 && distUpper <= tol} · tol=$${tol}.`,
              `Close ${round(close)} · upper ${round(bb.upper)} · mid ${round(mid)}.`,
              tol <= 0
                ? "tol=0 → CROSS-ONLY (proximity disabled)."
                : `tol>0 → cross OR |close−upper|≤$${tol}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      if (preferLower && pos === 0 && close < mid) {
        intents.push({
          symbol,
          side: "long",
          action: "enter",
          qty,
          type: "market",
          reason: crossLower
            ? `${opts.id}: LONG — crossed BB lower ${round(bb.lower)}`
            : `${opts.id}: LONG — within $${tol} of BB lower ${round(bb.lower)}`,
        });
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary: crossLower
              ? `ENTER LONG ×${qty} — crossed BB lower · exit @ mid`
              : `ENTER LONG ×${qty} — within $${tol} of lower · exit @ mid`,
            detailLines: [
              `Trigger: crossLower=${crossLower} · nearTol=${tol > 0 && distLower <= tol} · tol=$${tol}.`,
              `Close ${round(close)} · lower ${round(bb.lower)} · mid ${round(mid)}.`,
              tol <= 0
                ? "tol=0 → CROSS-ONLY (proximity disabled)."
                : `tol>0 → cross OR |close−lower|≤$${tol}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      let summary: string;
      if (pos > 0) {
        summary = `HOLD LONG — waiting for mid cross up (mid ${round(mid)})`;
      } else if (pos < 0) {
        summary = `HOLD SHORT — waiting for mid cross down (mid ${round(mid)})`;
      } else if (tol <= 0) {
        summary = "HOLD FLAT — need outer-band CROSS (tol=$0)";
      } else {
        summary = `HOLD FLAT — need band CROSS or |close−band|≤$${tol}`;
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold" as StrategyBarFeedback["verdict"],
          summary,
          detailLines: [
            `Close ${round(close)} · upper ${round(bb.upper)} · mid ${round(mid)} · lower ${round(bb.lower)}.`,
            `crossUpper=${crossUpper} · crossLower=${crossLower} · fireUpper=${fireUpper} · fireLower=${fireLower}.`,
            `JC BB: BB(${period},${mult}) · ${tol <= 0 ? "CROSS-ONLY" : `cross OR ±$${tol}`} · exit @ mid.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
