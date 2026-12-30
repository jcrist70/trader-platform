/**
 * BB boundary strategies (does NOT modify classic bb-fade):
 * 1) exitMode "opposite" — enter/exit only when close is within boundaryTolUsd of upper/lower
 * 2) exitMode "mid" — enter at boundary (with tol); exit when close crosses BB mid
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

export type BbExitMode = "opposite" | "mid";

export type BbBoundaryOpts = {
  id: string;
  version?: string;
  period: number;
  mult: number;
  qty: number;
  /** Dollars from band line to count as "at boundary" (e.g. 0.02 or 0.2) */
  boundaryTolUsd: number;
  exitMode: BbExitMode;
  mandate: RiskMandate;
};

export function createBbBoundaryStrategy(opts: BbBoundaryOpts): Strategy {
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
      const exitMode = String(ctx.params.exitMode ?? opts.exitMode) as BbExitMode;
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = period + 2;

      if (bars.length < need) {
        return {
          intents: [],
          feedback: {
            verdict: "warmup",
            summary: `Warmup — BB(${period},${mult}) need ${need} bars (have ${bars.length})`,
            detailLines: [
              `Boundary tol ±$${tol} · exitMode=${exitMode}.`,
              exitMode === "mid"
                ? `Enter @ upper/lower (±tol) · exit on mid cross.`
                : `Enter/exit only when within ±$${tol} of upper or lower band.`,
            ],
            indicators: {
              barsRevealed: bars.length,
              barsNeeded: need,
              close: round(bar.close),
              positionQty: ctx.positionQty,
              boundaryTolUsd: tol,
              exitMode,
            },
          },
        };
      }

      const closes = bars.map((b) => b.close);
      const i = closes.length - 1;
      const bb = bollingerAt(closes, i, period, mult);
      const bbPrev = bollingerAt(closes, i - 1, period, mult);
      if (!bb) {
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
      const nearUpper = distUpper <= tol;
      const nearLower = distLower <= tol;
      // Mid cross: prior on one side of mid, now on/through the other
      const mid = bb.mid;
      const midPrev = bbPrev?.mid ?? mid;
      const crossMidDown = prevClose > midPrev && close <= mid;
      const crossMidUp = prevClose < midPrev && close >= mid;

      const zone = nearUpper
        ? "nearUpper"
        : nearLower
          ? "nearLower"
          : close > mid
            ? "aboveMid"
            : close < mid
              ? "belowMid"
              : "atMid";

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
        nearUpper,
        nearLower,
        crossMidDown,
        crossMidUp,
        exitMode,
        stack: zone,
        period,
        mult,
        positionQty: ctx.positionQty,
        orderQty: qty,
        strategyId: opts.id,
      };

      if (exitMode === "mid") {
        return midExitLogic({
          opts,
          symbol,
          qty,
          tol,
          close,
          mid,
          nearUpper,
          nearLower,
          crossMidDown,
          crossMidUp,
          pos: ctx.positionQty,
          baseIndicators,
          bb,
        });
      }

      return oppositeBoundaryLogic({
        opts,
        symbol,
        qty,
        tol,
        close,
        nearUpper,
        nearLower,
        distUpper,
        distLower,
        pos: ctx.positionQty,
        baseIndicators,
        bb,
      });
    },
  };
  return strategy;
}

function oppositeBoundaryLogic(args: {
  opts: BbBoundaryOpts;
  symbol: string;
  qty: number;
  tol: number;
  close: number;
  nearUpper: boolean;
  nearLower: boolean;
  distUpper: number;
  distLower: number;
  pos: number;
  baseIndicators: Record<string, number | string | boolean | null>;
  bb: { upper: number; lower: number; mid: number; stdev: number };
}): StrategyBarResult {
  const { opts, symbol, qty, tol, close, nearUpper, nearLower, pos, baseIndicators, bb } = args;
  const intents: OrderIntent[] = [];

  // Prefer closer band if both in tol
  const fireUpper =
    nearUpper && (!nearLower || args.distUpper <= args.distLower);
  const fireLower =
    nearLower && (!nearUpper || args.distLower < args.distUpper);

  if (fireUpper && pos >= 0) {
    if (pos > 0) {
      intents.push({
        symbol,
        side: "long",
        action: "flatten",
        qty: pos,
        type: "market",
        reason: `${opts.id}: at BB upper (±$${tol}) — flatten long`,
      });
    }
    intents.push({
      symbol,
      side: "short",
      action: "enter",
      qty,
      type: "market",
      reason: `${opts.id}: SHORT — close within $${tol} of BB upper ${round(bb.upper)}`,
    });
    return {
      intents,
      feedback: {
        verdict: "enter_short",
        summary: `ENTER SHORT ×${qty} — at BB upper (±$${tol})`,
        detailLines: [
          `Boundary rule: |close−upper|=${round(args.distUpper)} ≤ tol $${tol}.`,
          `Close ${round(close)} · upper ${round(bb.upper)} · lower ${round(bb.lower)}.`,
          `Exit short only when within ±$${tol} of BB lower.`,
        ],
        indicators: baseIndicators,
      },
    };
  }

  if (fireLower && pos <= 0) {
    if (pos < 0) {
      intents.push({
        symbol,
        side: "short",
        action: "flatten",
        qty: Math.abs(pos),
        type: "market",
        reason: `${opts.id}: at BB lower (±$${tol}) — flatten short`,
      });
    }
    intents.push({
      symbol,
      side: "long",
      action: "enter",
      qty,
      type: "market",
      reason: `${opts.id}: LONG — close within $${tol} of BB lower ${round(bb.lower)}`,
    });
    return {
      intents,
      feedback: {
        verdict: "enter_long",
        summary: `ENTER LONG ×${qty} — at BB lower (±$${tol})`,
        detailLines: [
          `Boundary rule: |close−lower|=${round(args.distLower)} ≤ tol $${tol}.`,
          `Close ${round(close)} · lower ${round(bb.lower)} · upper ${round(bb.upper)}.`,
          `Exit long only when within ±$${tol} of BB upper.`,
        ],
        indicators: baseIndicators,
      },
    };
  }

  let summary: string;
  let why: string;
  if (pos > 0) {
    summary = nearUpper
      ? `HOLD — near upper but already long (need short path)`
      : `HOLD LONG — waiting for BB upper (±$${tol})`;
    why = `Long ${pos}. Exit/flip only when |close−upper|≤$${tol} (now distUpper=${round(args.distUpper)}).`;
  } else if (pos < 0) {
    summary = nearLower
      ? `HOLD — near lower but already short`
      : `HOLD SHORT — waiting for BB lower (±$${tol})`;
    why = `Short ${pos}. Exit/flip only when |close−lower|≤$${tol} (now distLower=${round(args.distLower)}).`;
  } else {
    summary = `HOLD FLAT — not within ±$${tol} of either band`;
    why = `distUpper=${round(args.distUpper)} · distLower=${round(args.distLower)} · need ≤$${tol}.`;
  }

  return {
    intents: [],
    feedback: {
      verdict: "hold",
      summary,
      detailLines: [
        why,
        `Close ${round(close)} · upper ${round(bb.upper)} · mid ${round(bb.mid)} · lower ${round(bb.lower)}.`,
        `No enter/exit unless at boundary (±$${tol}).`,
      ],
      indicators: baseIndicators,
    },
  };
}

function midExitLogic(args: {
  opts: BbBoundaryOpts;
  symbol: string;
  qty: number;
  tol: number;
  close: number;
  mid: number;
  nearUpper: boolean;
  nearLower: boolean;
  crossMidDown: boolean;
  crossMidUp: boolean;
  pos: number;
  baseIndicators: Record<string, number | string | boolean | null>;
  bb: { upper: number; lower: number; mid: number; stdev: number };
}): StrategyBarResult {
  const {
    opts,
    symbol,
    qty,
    tol,
    close,
    mid,
    nearUpper,
    nearLower,
    crossMidDown,
    crossMidUp,
    pos,
    baseIndicators,
    bb,
  } = args;
  const intents: OrderIntent[] = [];

  // Exit ONLY on a real mid cross (not "already on mid side") — avoids scratch/loss exits
  if (pos < 0 && crossMidDown) {
    intents.push({
      symbol,
      side: "short",
      action: "flatten",
      qty: Math.abs(pos),
      type: "market",
      reason: `${opts.id}: short exit — close crossed down through BB mid ${round(mid)}`,
    });
    return {
      intents,
      feedback: {
        verdict: "flatten_short",
        summary: `FLATTEN SHORT ×${Math.abs(pos)} — BB mid cross`,
        detailLines: [
          `Mid-exit: close ${round(close)} crossed down through mid ${round(mid)}.`,
          `Opened at BB upper (±$${tol}); target mid — not opposite band.`,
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
      reason: `${opts.id}: long exit — close crossed up through BB mid ${round(mid)}`,
    });
    return {
      intents,
      feedback: {
        verdict: "flatten_long",
        summary: `FLATTEN LONG ×${pos} — BB mid cross`,
        detailLines: [
          `Mid-exit: close ${round(close)} crossed up through mid ${round(mid)}.`,
          `Opened at BB lower (±$${tol}); target mid — not opposite band.`,
        ],
        indicators: baseIndicators,
      },
    };
  }

  // Entries: only from flat, and only when on the correct side of mid
  if (nearUpper && pos === 0 && close > mid) {
    intents.push({
      symbol,
      side: "short",
      action: "enter",
      qty,
      type: "market",
      reason: `${opts.id}: SHORT at BB upper (±$${tol}) · target mid`,
    });
    return {
      intents,
      feedback: {
        verdict: "enter_short",
        summary: `ENTER SHORT ×${qty} — BB upper (±$${tol}) · exit @ mid`,
        detailLines: [
          `Open short near upper ${round(bb.upper)} (dist ${round(Math.abs(close - bb.upper))}).`,
          `Exit only when close crosses mid ${round(mid)} from above.`,
        ],
        indicators: baseIndicators,
      },
    };
  }
  if (nearLower && pos === 0 && close < mid) {
    intents.push({
      symbol,
      side: "long",
      action: "enter",
      qty,
      type: "market",
      reason: `${opts.id}: LONG at BB lower (±$${tol}) · target mid`,
    });
    return {
      intents,
      feedback: {
        verdict: "enter_long",
        summary: `ENTER LONG ×${qty} — BB lower (±$${tol}) · exit @ mid`,
        detailLines: [
          `Open long near lower ${round(bb.lower)} (dist ${round(Math.abs(close - bb.lower))}).`,
          `Exit only when close crosses mid ${round(mid)} from below.`,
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
  } else {
    summary = `HOLD FLAT — need BB boundary (±$${tol}) on correct side of mid`;
  }

  return {
    intents: [],
    feedback: {
      verdict: "hold" as StrategyBarFeedback["verdict"],
      summary,
      detailLines: [
        `Close ${round(close)} · upper ${round(bb.upper)} · mid ${round(mid)} · lower ${round(bb.lower)}.`,
        `nearUpper=${nearUpper} · nearLower=${nearLower} · tol=$${tol}.`,
        `Mode: open at boundary · exit only on mid cross (no opposite-band flip).`,
      ],
      indicators: baseIndicators,
    },
  };
}
