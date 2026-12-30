/** EMA family — cross-only or always-in stack (long while fast>slow). */

import type {
  ChartBar,
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarFeedback,
  StrategyBarResult,
  StrategyContext,
} from "@ta/shared";
import { emaSeries, round, rsiSeries } from "./indicators.js";

export type EmaEntryMode = "cross" | "stack";

export type EmaCrossOpts = {
  id: string;
  version?: string;
  fastPeriod: number;
  slowPeriod: number;
  qty: number;
  mandate: RiskMandate;
  /**
   * cross = only trade the flip bar (can stay flat for long stretches).
   * stack = always-in long while fast>slow; flatten while fast<slow (agent visibly works).
   */
  entryMode?: EmaEntryMode;
  /** Optional RSI gate: skip long entry when RSI >= maxRsiEnter */
  maxRsiEnter?: number;
  rsiPeriod?: number;
};

export function createEmaCrossStrategy(opts: EmaCrossOpts): Strategy {
  const version = opts.version ?? "0.2.0";
  const defaultMode: EmaEntryMode = opts.entryMode ?? "cross";
  const strategy: Strategy = {
    id: opts.id,
    version,
    mandate: opts.mandate,
    onBar(ctx: StrategyContext): StrategyBarResult | null {
      const fastP = Number(ctx.params.fastPeriod ?? opts.fastPeriod);
      const slowP = Number(ctx.params.slowPeriod ?? opts.slowPeriod);
      const qty = Number(ctx.params.qty ?? opts.qty);
      const entryMode = String(ctx.params.entryMode ?? defaultMode) as EmaEntryMode;
      const maxRsiEnter =
        ctx.params.maxRsiEnter != null
          ? Number(ctx.params.maxRsiEnter)
          : opts.maxRsiEnter;
      const rsiPeriod = Number(ctx.params.rsiPeriod ?? opts.rsiPeriod ?? 14);

      const bars = ctx.bars;
      const bar = bars[bars.length - 1]!;
      const symbol = bar.symbol;
      const need = Math.max(slowP + 2, maxRsiEnter != null ? rsiPeriod + 2 : 0);

      if (bars.length < need) {
        const feedback: StrategyBarFeedback = {
          verdict: "warmup",
          summary: `Warmup — need ${need} revealed bars (have ${bars.length})`,
          detailLines: [
            `Strategy ${opts.id} (${entryMode}) requires ${need} finalized bars.`,
            `Revealed: ${bars.length}. Remaining: ${need - bars.length}.`,
            `No OrderIntent yet.`,
            `Position: ${ctx.positionQty}.`,
          ],
          indicators: {
            barsRevealed: bars.length,
            barsNeeded: need,
            fastPeriod: fastP,
            slowPeriod: slowP,
            close: round(bar.close),
            positionQty: ctx.positionQty,
            entryMode,
          },
        };
        return { intents: [], feedback };
      }

      const closes = bars.map((b: ChartBar) => b.close);
      const fast = emaSeries(closes, fastP);
      const slow = emaSeries(closes, slowP);
      const i = closes.length - 1;
      const prev = i - 1;
      const f0 = fast[prev]!;
      const f1 = fast[i]!;
      const s0 = slow[prev]!;
      const s1 = slow[i]!;
      const sep = f1 - s1;
      const sepPrev = f0 - s0;
      const crossUp = f0 <= s0 && f1 > s1;
      const crossDown = f0 >= s0 && f1 < s1;
      const bullishStack = f1 > s1;
      const bearishStack = f1 < s1;
      const stack = bullishStack
        ? "fast>slow (bullish)"
        : bearishStack
          ? "fast<slow (bearish)"
          : "fast≈slow";

      let rsi: number | null = null;
      if (maxRsiEnter != null) {
        const series = rsiSeries(closes, rsiPeriod);
        const v = series[i]!;
        rsi = Number.isFinite(v) ? round(v, 2) : null;
      }

      const baseIndicators: Record<string, number | string | boolean | null> = {
        close: round(bar.close),
        open: round(bar.open),
        high: round(bar.high),
        low: round(bar.low),
        volume: bar.volume,
        emaFast: round(f1),
        emaSlow: round(s1),
        emaFastPrev: round(f0),
        emaSlowPrev: round(s0),
        separation: round(sep),
        separationPrev: round(sepPrev),
        crossUp,
        crossDown,
        bullishStack,
        bearishStack,
        stack,
        entryMode,
        fastPeriod: fastP,
        slowPeriod: slowP,
        positionQty: ctx.positionQty,
        orderQty: qty,
        barsRevealed: bars.length,
        rsi,
        maxRsiEnter: maxRsiEnter ?? null,
        strategyId: opts.id,
      };

      const wantEnter =
        entryMode === "stack"
          ? bullishStack && ctx.positionQty <= 0
          : crossUp && ctx.positionQty <= 0;
      const wantFlatten =
        entryMode === "stack"
          ? bearishStack && ctx.positionQty > 0
          : crossDown && ctx.positionQty > 0;

      if (wantEnter) {
        if (maxRsiEnter != null && rsi != null && rsi >= maxRsiEnter) {
          return {
            intents: [],
            feedback: {
              verdict: "hold",
              summary: `HOLD — bullish but RSI ${rsi} ≥ ${maxRsiEnter}`,
              detailLines: [
                `Entry blocked by RSI gate (${rsiPeriod}).`,
                `EMA${fastP}=${round(f1)} · EMA${slowP}=${round(s1)} · mode ${entryMode}.`,
              ],
              indicators: baseIndicators,
            },
          };
        }

        const intents: OrderIntent[] = [];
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
          reason:
            entryMode === "stack"
              ? `${opts.id}: always-in — fast>slow stack (EMA${fastP}/${slowP})`
              : `${opts.id}: fast(${fastP}) crossed above slow(${slowP})`,
        });
        return {
          intents,
          feedback: {
            verdict: "enter_long",
            summary:
              entryMode === "stack"
                ? `ENTER LONG ×${qty} — always-in bullish stack EMA${fastP}/${slowP}`
                : `ENTER LONG ×${qty} — EMA${fastP}/${slowP} bullish cross`,
            detailLines: [
              entryMode === "stack"
                ? `Mode=stack: fast>slow → must be long. Sep ${round(sep)} (prev ${round(sepPrev)}).`
                : `Mode=cross: bullish flip this bar. Sep ${round(sepPrev)} → ${round(sep)}.`,
              `EMA${fastP} ${round(f0)}→${round(f1)} · EMA${slowP} ${round(s0)}→${round(s1)}.`,
              `Close ${round(bar.close)} · vol ${bar.volume} · qty ${qty}.`,
              `Mandate maxPos ${strategy.mandate.maxPositionShares}.`,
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
              reason:
                entryMode === "stack"
                  ? `${opts.id}: always-in — fast<slow stack — flatten`
                  : `${opts.id}: fast(${fastP}) crossed below slow(${slowP}) — flatten`,
            },
          ],
          feedback: {
            verdict: "flatten_long",
            summary:
              entryMode === "stack"
                ? `FLATTEN LONG ×${ctx.positionQty} — always-in bearish stack`
                : `FLATTEN LONG ×${ctx.positionQty} — EMA${fastP}/${slowP} bearish cross`,
            detailLines: [
              entryMode === "stack"
                ? `Mode=stack: fast<slow → must be flat. Sep ${round(sep)}.`
                : `Mode=cross: bearish flip this bar.`,
              `EMA${fastP}=${round(f1)} · EMA${slowP}=${round(s1)} · close ${round(bar.close)}.`,
            ],
            indicators: baseIndicators,
          },
        };
      }

      // Hold — explain regime clearly for strategy development
      let summary: string;
      let why: string;
      if (entryMode === "stack") {
        if (bullishStack && ctx.positionQty > 0) {
          summary = `HOLD LONG — stack still bullish`;
          why = `Already long ${ctx.positionQty}; fast>slow continues (sep ${round(sep)}).`;
        } else if (bearishStack && ctx.positionQty <= 0) {
          summary = `HOLD FLAT — stack bearish (no long)`;
          why = `Always-in rule: stay flat while fast<slow. Waiting for bullish stack to enter.`;
        } else {
          summary = `HOLD — stack edge / flat≈`;
          why = `Stack ${stack}; pos ${ctx.positionQty}.`;
        }
      } else {
        if (bullishStack && ctx.positionQty > 0) {
          summary = `HOLD LONG — awaiting bearish cross`;
          why = `In long; no cross-down this bar.`;
        } else if (bearishStack && ctx.positionQty <= 0) {
          summary = `HOLD FLAT — awaiting bullish cross`;
          why = `Cross-only mode: no flip yet. Stack bearish.`;
        } else {
          summary = `HOLD — no cross`;
          why = `No EMA flip this bar.`;
        }
      }

      return {
        intents: [],
        feedback: {
          verdict: "hold",
          summary,
          detailLines: [
            why,
            `Mode=${entryMode} · EMA${fastP}=${round(f1)} · EMA${slowP}=${round(s1)} · sep=${round(sep)}.`,
            `Stack: ${stack} · close ${round(bar.close)} · pos ${ctx.positionQty} · size ${qty}.`,
            rsi != null ? `RSI=${rsi}.` : `Strategy ${opts.id}.`,
          ],
          indicators: baseIndicators,
        },
      };
    },
  };
  return strategy;
}
