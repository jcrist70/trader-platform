/**
 * JC BB 3 — JC BB 2 outer flip + optional LONG/SHORT walk / mid-close mode.
 *
 * Base = JC BB 2 (outer pierce / wick-tol / close → flip).
 * Param midWalk (UI: "mid-walk"): when false, pure BB2 (walk code inert).
 *
 * Walk mode LONG (midWalk=true):
 *   1. LONG open (from lower).
 *   2. Price hits BB mid, then comes back into lower B → arm walkSide=long.
 *   3. While armed: FLATTEN on mid cross-up (no flip); re-LONG on next lower.
 *   4. Upper B fire → reset to normal BB2 (flip short if applicable).
 *
 * Walk mode SHORT (mirror, midWalk=true):
 *   1. SHORT open (from upper).
 *   2. Price hits BB mid, then comes back into upper B → arm walkSide=short.
 *   3. While armed: FLATTEN on mid cross-down (no flip); re-SHORT on next upper.
 *   4. Lower B fire → reset to normal BB2 (flip long if applicable).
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

export type JcBb3Opts = {
  id: string;
  version?: string;
  period: number;
  mult: number;
  qty: number;
  boundaryTolUsd: number;
  /** When false, walk/mid-exit paths are disabled (pure BB2). Default false. */
  midWalk?: boolean;
  mandate: RiskMandate;
};

type WalkSide = "long" | "short";

type WalkState = {
  /** Armed mid-exit / re-entry loop side; null = normal BB2. */
  walkSide: WalkSide | null;
  /** Saw BB mid while in the open that may arm walk. */
  taggedMid: boolean;
};

function resetWalk(s: WalkState): void {
  s.walkSide = null;
  s.taggedMid = false;
}

function walkModeOn(s: WalkState): boolean {
  return s.walkSide !== null;
}

export function createJcBb3Strategy(opts: JcBb3Opts): Strategy {
  const version = opts.version ?? "0.3.3";
  const walk: WalkState = { walkSide: null, taggedMid: false };
  /** Platform 0.30.0: the walk belongs to one run of one day; v01 carried it into the next. */
  let seen = { first: 0, last: 0 };

  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const period = Number(ctx.params.period ?? opts.period);
      const mult = Number(ctx.params.mult ?? opts.mult);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const tol = Math.max(0, Number(ctx.params.boundaryTolUsd ?? opts.boundaryTolUsd));
      const midWalk = Boolean(ctx.params.midWalk ?? opts.midWalk ?? false);
      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = period + 2;
      const pos = ctx.positionQty;

      if (bars[0]!.time !== seen.first || bar.time <= seen.last) resetWalk(walk);
      seen = { first: bars[0]!.time, last: bar.time };

      // Nondestructive kill-switch: mid-walk OFF → clear walk state, pure BB2 path.
      if (!midWalk) resetWalk(walk);

      if (bars.length < need) {
        return {
          intents: [],
          feedback: {
            verdict: "warmup",
            summary: `Warmup — JC BB 3 (${period},${mult}) need ${need} bars (have ${bars.length})`,
            detailLines: [
              midWalk
                ? `BB2 outer flip + LONG/SHORT walk (mid-walk ON).`
                : `BB2 outer flip only (mid-walk OFF).`,
            ],
            indicators: {
              barsRevealed: bars.length,
              barsNeeded: need,
              close: round(bar.close),
              positionQty: pos,
              boundaryTolUsd: tol,
              midWalk,
              walkMode: walkModeOn(walk),
              walkSide: walk.walkSide,
              taggedMid: walk.taggedMid,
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
            indicators: { close: round(bar.close), positionQty: pos },
          },
        };
      }

      const close = bar.close;
      const high = bar.high;
      const low = bar.low;
      const prevClose = closes[i - 1]!;
      const mid = bb.mid;
      const midPrev = bbPrev.mid;
      const distUpper = Math.abs(close - bb.upper);
      const distLower = Math.abs(close - bb.lower);
      const wickDistUpper = high >= bb.upper ? 0 : bb.upper - high;
      const wickDistLower = low <= bb.lower ? 0 : low - bb.lower;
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

      const upperScore = Math.min(wickDistUpper, distUpper);
      const lowerScore = Math.min(wickDistLower, distLower);
      const preferUpper = fireUpper && (!fireLower || upperScore <= lowerScore);
      const preferLower = fireLower && (!fireUpper || lowerScore < upperScore);

      // Mid tags / exits (side-specific)
      const hitMidLong = high >= mid || close >= mid;
      const hitMidShort = low <= mid || close <= mid;
      const midCrossUp = prevClose < midPrev && close >= mid;
      const midCrossDown = prevClose > midPrev && close <= mid;
      const midExitLong = midCrossUp || (low <= mid && high >= mid && close >= mid);
      const midExitShort = midCrossDown || (high >= mid && low <= mid && close <= mid);

      if (pos === 0 && !walkModeOn(walk)) {
        walk.taggedMid = false;
      }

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
        fireUpper,
        fireLower,
        hitMidLong,
        hitMidShort,
        midCrossUp,
        midCrossDown,
        midExitLong,
        midExitShort,
        midWalk,
        walkMode: walkModeOn(walk),
        walkSide: walk.walkSide,
        taggedMid: walk.taggedMid,
        period,
        mult,
        positionQty: pos,
        orderQty: qty,
        strategyId: opts.id,
        flipMode: midWalk ? "outer+walkMid" : "outer",
      };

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

      // --- LONG + walkSide=long: upper resets; else mid-up → flatten only ---
      if (midWalk && pos > 0 && walk.walkSide === "long") {
        if (preferUpper) {
          const why = trigLabel(true, pierceUpper, nearWickUpper, crossUpper);
          intents.push({
            symbol,
            side: "long",
            action: "flatten",
            qty: pos,
            type: "market",
            reason: `${opts.id}: SELL LONG — walk RESET @ upper · ${why}`,
          });
          intents.push({
            symbol,
            side: "short",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN SHORT — walk RESET @ upper · ${why}`,
          });
          resetWalk(walk);
          return {
            intents,
            feedback: {
              verdict: "enter_short",
              summary: `SELL LONG → OPEN SHORT ×${qty} — walk RESET @ upper`,
              detailLines: [
                `JC BB 3: upper crossed — long walk off, normal BB2 flip.`,
                `Trigger: ${why}.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · up ${round(bb.upper)} · mid ${round(mid)}.`,
              ],
              indicators: baseIndicators,
            },
          };
        }

        if (midExitLong) {
          intents.push({
            symbol,
            side: "long",
            action: "flatten",
            qty: pos,
            type: "market",
            reason: `${opts.id}: FLATTEN LONG — walk mid exit @ ${round(mid)}`,
          });
          walk.taggedMid = false;
          return {
            intents,
            feedback: {
              verdict: "flatten_long",
              summary: `FLATTEN LONG ×${pos} — walk mid exit`,
              detailLines: [
                `JC BB 3 long walk: exit at BB mid (no flip).`,
                `Re-LONG on next lower; reset on upper.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · mid ${round(mid)}.`,
              ],
              indicators: { ...baseIndicators, walkMode: true, walkSide: "long" },
            },
          };
        }

        return holdWalk(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
      }

      // --- SHORT + walkSide=short: lower resets; else mid-down → flatten only ---
      if (midWalk && pos < 0 && walk.walkSide === "short") {
        if (preferLower) {
          const why = trigLabel(false, pierceLower, nearWickLower, crossLower);
          intents.push({
            symbol,
            side: "short",
            action: "flatten",
            qty: Math.abs(pos),
            type: "market",
            reason: `${opts.id}: COVER SHORT — walk RESET @ lower · ${why}`,
          });
          intents.push({
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN LONG — walk RESET @ lower · ${why}`,
          });
          resetWalk(walk);
          return {
            intents,
            feedback: {
              verdict: "enter_long",
              summary: `COVER SHORT → OPEN LONG ×${qty} — walk RESET @ lower`,
              detailLines: [
                `JC BB 3: lower crossed — short walk off, normal BB2 flip.`,
                `Trigger: ${why}.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · lo ${round(bb.lower)} · mid ${round(mid)}.`,
              ],
              indicators: baseIndicators,
            },
          };
        }

        if (midExitShort) {
          intents.push({
            symbol,
            side: "short",
            action: "flatten",
            qty: Math.abs(pos),
            type: "market",
            reason: `${opts.id}: FLATTEN SHORT — walk mid exit @ ${round(mid)}`,
          });
          walk.taggedMid = false;
          return {
            intents,
            feedback: {
              verdict: "flatten_short",
              summary: `FLATTEN SHORT ×${Math.abs(pos)} — walk mid exit`,
              detailLines: [
                `JC BB 3 short walk: exit at BB mid (no flip).`,
                `Re-SHORT on next upper; reset on lower.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · mid ${round(mid)}.`,
              ],
              indicators: { ...baseIndicators, walkMode: true, walkSide: "short" },
            },
          };
        }

        return holdWalk(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
      }

      // --- LONG + normal: arm walk on mid→lower (if midWalk); else BB2 upper flip ---
      if (pos > 0 && walk.walkSide !== "long") {
        // If somehow short-walk state while long, clear and treat as normal
        if (walk.walkSide === "short") resetWalk(walk);

        if (midWalk) {
          if (hitMidLong) walk.taggedMid = true;
          if (walk.taggedMid && fireLower) {
            walk.walkSide = "long";
            baseIndicators.walkMode = true;
            baseIndicators.walkSide = "long";
            return holdWalk(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
          }
        }

        if (preferUpper) {
          const why = trigLabel(true, pierceUpper, nearWickUpper, crossUpper);
          intents.push({
            symbol,
            side: "long",
            action: "flatten",
            qty: pos,
            type: "market",
            reason: `${opts.id}: SELL LONG — ${why}`,
          });
          intents.push({
            symbol,
            side: "short",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN SHORT — ${why}`,
          });
          resetWalk(walk);
          return {
            intents,
            feedback: {
              verdict: "enter_short",
              summary: `SELL LONG → OPEN SHORT ×${qty} — BB outer`,
              detailLines: [
                `JC BB 3 (BB2 path): sell long then open short.`,
                `Trigger: ${why}.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · BB up ${round(bb.upper)}.`,
              ],
              indicators: baseIndicators,
            },
          };
        }

        return holdNormal(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
      }

      // --- SHORT + normal: arm walk on mid→upper (if midWalk); else BB2 lower flip ---
      if (pos < 0 && walk.walkSide !== "short") {
        if (walk.walkSide === "long") resetWalk(walk);

        if (midWalk) {
          if (hitMidShort) walk.taggedMid = true;
          if (walk.taggedMid && fireUpper) {
            walk.walkSide = "short";
            baseIndicators.walkMode = true;
            baseIndicators.walkSide = "short";
            return holdWalk(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
          }
        }

        if (preferLower) {
          const why = trigLabel(false, pierceLower, nearWickLower, crossLower);
          intents.push({
            symbol,
            side: "short",
            action: "flatten",
            qty: Math.abs(pos),
            type: "market",
            reason: `${opts.id}: COVER SHORT — ${why}`,
          });
          intents.push({
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN LONG — ${why}`,
          });
          resetWalk(walk);
          return {
            intents,
            feedback: {
              verdict: "enter_long",
              summary: `COVER SHORT → OPEN LONG ×${qty} — BB outer`,
              detailLines: [
                `JC BB 3 (BB2 path): cover short then open long.`,
                `Trigger: ${why}.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · BB lo ${round(bb.lower)}.`,
              ],
              indicators: baseIndicators,
            },
          };
        }

        return holdNormal(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
      }

      // --- FLAT + walkSide=long: re-LONG at lower; upper clears walk + opens short ---
      if (midWalk && pos === 0 && walk.walkSide === "long") {
        if (preferUpper) {
          const why = trigLabel(true, pierceUpper, nearWickUpper, crossUpper);
          intents.push({
            symbol,
            side: "short",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN SHORT — walk RESET @ upper · ${why}`,
          });
          resetWalk(walk);
          return {
            intents,
            feedback: {
              verdict: "enter_short",
              summary: `OPEN SHORT ×${qty} — walk RESET @ upper`,
              detailLines: [
                `JC BB 3: upper while flat in long walk — resume normal.`,
                `Trigger: ${why}.`,
              ],
              indicators: baseIndicators,
            },
          };
        }
        if (preferLower) {
          const why = trigLabel(false, pierceLower, nearWickLower, crossLower);
          intents.push({
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN LONG — walk re-entry @ lower · ${why}`,
          });
          walk.taggedMid = false;
          return {
            intents,
            feedback: {
              verdict: "enter_long",
              summary: `OPEN LONG ×${qty} — walk re-entry @ lower`,
              detailLines: [
                `JC BB 3 long walk: re-LONG at lower; exit next mid.`,
                `Trigger: ${why}.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · lo ${round(bb.lower)}.`,
              ],
              indicators: { ...baseIndicators, walkMode: true, walkSide: "long" },
            },
          };
        }
        return holdWalk(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
      }

      // --- FLAT + walkSide=short: re-SHORT at upper; lower clears walk + opens long ---
      if (midWalk && pos === 0 && walk.walkSide === "short") {
        if (preferLower) {
          const why = trigLabel(false, pierceLower, nearWickLower, crossLower);
          intents.push({
            symbol,
            side: "long",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN LONG — walk RESET @ lower · ${why}`,
          });
          resetWalk(walk);
          return {
            intents,
            feedback: {
              verdict: "enter_long",
              summary: `OPEN LONG ×${qty} — walk RESET @ lower`,
              detailLines: [
                `JC BB 3: lower while flat in short walk — resume normal.`,
                `Trigger: ${why}.`,
              ],
              indicators: baseIndicators,
            },
          };
        }
        if (preferUpper) {
          const why = trigLabel(true, pierceUpper, nearWickUpper, crossUpper);
          intents.push({
            symbol,
            side: "short",
            action: "enter",
            qty,
            type: "market",
            reason: `${opts.id}: OPEN SHORT — walk re-entry @ upper · ${why}`,
          });
          walk.taggedMid = false;
          return {
            intents,
            feedback: {
              verdict: "enter_short",
              summary: `OPEN SHORT ×${qty} — walk re-entry @ upper`,
              detailLines: [
                `JC BB 3 short walk: re-SHORT at upper; exit next mid.`,
                `Trigger: ${why}.`,
                `H/L/C ${round(high)}/${round(low)}/${round(close)} · up ${round(bb.upper)}.`,
              ],
              indicators: { ...baseIndicators, walkMode: true, walkSide: "short" },
            },
          };
        }
        return holdWalk(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
      }

      // --- FLAT + normal BB2 ---
      if (preferUpper) {
        const why = trigLabel(true, pierceUpper, nearWickUpper, crossUpper);
        intents.push({
          symbol,
          side: "short",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: OPEN SHORT — ${why}`,
        });
        resetWalk(walk);
        walk.taggedMid = false;
        return {
          intents,
          feedback: {
            verdict: "enter_short",
            summary: `OPEN SHORT ×${qty} — BB outer`,
            detailLines: [
              `JC BB 3 (BB2 path): open short · walk arms if mid then back to upper.`,
              `Trigger: ${why}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      if (preferLower) {
        const why = trigLabel(false, pierceLower, nearWickLower, crossLower);
        intents.push({
          symbol,
          side: "long",
          action: "enter",
          qty,
          type: "market",
          reason: `${opts.id}: OPEN LONG — ${why}`,
        });
        resetWalk(walk);
        walk.taggedMid = false;
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary: `OPEN LONG ×${qty} — BB outer`,
            detailLines: [
              `JC BB 3 (BB2 path): open long · walk arms if mid then back to lower.`,
              `Trigger: ${why}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      return holdNormal(pos, walk, baseIndicators, high, low, close, bb.upper, mid, bb.lower, tol);
    },
  };

  return strategy;
}

function holdWalk(
  pos: number,
  walk: WalkState,
  baseIndicators: Record<string, number | string | boolean | null>,
  high: number,
  low: number,
  close: number,
  upper: number,
  mid: number,
  lower: number,
  tol: number,
): StrategyBarResult {
  let summary: string;
  if (walk.walkSide === "long") {
    summary =
      pos > 0
        ? `HOLD LONG · walkMode — exit @ mid cross`
        : `HOLD FLAT · long walk — re-LONG @ lower · reset @ upper`;
  } else if (walk.walkSide === "short") {
    summary =
      pos < 0
        ? `HOLD SHORT · walkMode — exit @ mid cross`
        : `HOLD FLAT · short walk — re-SHORT @ upper · reset @ lower`;
  } else {
    summary = pos > 0 ? "HOLD LONG" : pos < 0 ? "HOLD SHORT" : "HOLD FLAT";
  }
  return {
    intents: [],
    feedback: {
      verdict: "hold" as StrategyBarFeedback["verdict"],
      summary,
      detailLines: [
        `H/L/C ${round(high)}/${round(low)}/${round(close)} · up ${round(upper)} · mid ${round(mid)} · lo ${round(lower)}.`,
        `walkSide=${walk.walkSide ?? "off"} · taggedMid=${walk.taggedMid} · tol=$${tol}.`,
      ],
      indicators: {
        ...baseIndicators,
        walkMode: walkModeOn(walk),
        walkSide: walk.walkSide,
        taggedMid: walk.taggedMid,
      },
    },
  };
}

function holdNormal(
  pos: number,
  walk: WalkState,
  baseIndicators: Record<string, number | string | boolean | null>,
  high: number,
  low: number,
  close: number,
  upper: number,
  mid: number,
  lower: number,
  tol: number,
): StrategyBarResult {
  let summary: string;
  if (pos > 0) {
    summary = walk.taggedMid
      ? `HOLD LONG — tagged mid · arm walk if back to lower`
      : `HOLD LONG — wait upper (or mid→lower arms walk)`;
  } else if (pos < 0) {
    summary = walk.taggedMid
      ? `HOLD SHORT — tagged mid · arm walk if back to upper`
      : `HOLD SHORT — wait lower (or mid→upper arms walk)`;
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
        `H/L/C ${round(high)}/${round(low)}/${round(close)} · up ${round(upper)} · mid ${round(mid)} · lo ${round(lower)}.`,
        `walkSide=${walk.walkSide ?? "off"} · taggedMid=${walk.taggedMid} · tol=$${tol}.`,
      ],
      indicators: {
        ...baseIndicators,
        walkMode: walkModeOn(walk),
        walkSide: walk.walkSide,
        taggedMid: walk.taggedMid,
      },
    },
  };
}
