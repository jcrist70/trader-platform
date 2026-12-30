/** @ta/strategy-runtime — drives OrderIntents from Strategy.onBar (N3: pure given ctx). */

import type {
  ChartBar,
  OrderIntent,
  RiskMandate,
  Strategy,
  StrategyBarFeedback,
  StrategyBarResult,
  StrategyContext,
  StrategyParams,
} from "@ta/shared";

export type StrategyRuntimeHooks = {
  /**
   * Called on every finalized bar with full result (intents may be empty).
   * Always includes StrategyBarFeedback for the Agent Log.
   */
  onBarResult: (result: StrategyBarResult, bar: ChartBar) => void | Promise<void>;
  log?: (name: string, payload: Record<string, unknown>) => void;
};

export class StrategyRuntime {
  private enabled = false;
  private revealed: ChartBar[] = [];
  /** The day's candles from before the open (platform 0.29.0): the strategy starts from them, decides on none of them. */
  private before: ChartBar[] = [];
  private positionQty = 0;
  /** What a strategy built from rules also asks about (platform 0.28.0). */
  private more: Pick<StrategyContext, "avgEntry" | "entries" | "lastLossMs" | "lastSide"> = {};
  private cash = 100_000;
  private strategy: Strategy;
  private params: StrategyParams;

  constructor(
    strategy: Strategy,
    private readonly hooks: StrategyRuntimeHooks,
    initialParams: StrategyParams = {},
  ) {
    this.strategy = strategy;
    this.params = { ...initialParams };
  }

  getStrategyId(): string {
    return `${this.strategy.id}@${this.strategy.version}`;
  }

  getCatalogId(): string {
    return this.strategy.id;
  }

  getMandate(): RiskMandate {
    return this.strategy.mandate;
  }

  getParams(): StrategyParams {
    return { ...this.params };
  }

  /**
   * Swap executable strategy mid-session. Keeps reveal series so the new
   * strategy can evaluate against the same look-ahead-guarded history.
   */
  setStrategy(strategy: Strategy, params: StrategyParams = {}): void {
    const prev = this.getStrategyId();
    this.strategy = strategy;
    this.params = { ...params };
    this.hooks.log?.("strategy.switched", {
      from: prev,
      to: this.getStrategyId(),
      params: this.params,
      revealedBars: this.revealed.length,
    });
  }

  setParams(params: StrategyParams): void {
    this.params = { ...this.params, ...params };
    this.hooks.log?.("strategy.params", { id: this.getStrategyId(), params: this.params });
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.hooks.log?.("strategy.enabled", { on, id: this.getStrategyId() });
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setPositionQty(qty: number, more: Pick<StrategyContext, "avgEntry" | "entries" | "lastLossMs" | "lastSide"> = {}): void {
    this.positionQty = qty;
    this.more = more;
  }

  resetReveal(): void {
    this.revealed = [...this.before];
  }

  /** Start warm: these candles count as seen, now and after every reset of this session. */
  setBefore(bars: ChartBar[]): void {
    this.before = [...bars];
    this.resetReveal();
  }

  /**
   * Look-ahead guard: only finalized (non-partial) bars enter the reveal series.
   * Forming-bar closes must never drive decisions (V-T4).
   * Always emits feedback via onBarResult — including holds / warmup / disabled.
   */
  async onFinalizedBar(bar: ChartBar, overrideParams?: StrategyParams): Promise<OrderIntent[]> {
    this.revealed.push(bar);
    const params = overrideParams ? { ...this.params, ...overrideParams } : { ...this.params };

    if (!this.enabled) {
      const feedback: StrategyBarFeedback = {
        verdict: "disabled",
        summary: "Agent disabled — bar observed, no decision",
        detailLines: [
          `StrategyRuntime is OFF; bar ${bar.symbol} @ ${bar.time} still recorded in reveal series for continuity.`,
          `Active strategy would be ${this.getStrategyId()}.`,
          `OHLC ${bar.open}/${bar.high}/${bar.low}/${bar.close} · vol ${bar.volume}.`,
          `Enable Agent to resume evaluation on subsequent finalized bars.`,
        ],
        indicators: {
          close: bar.close,
          positionQty: this.positionQty,
          barsRevealed: this.revealed.length,
          agentEnabled: false,
          strategyId: this.strategy.id,
        },
      };
      await this.hooks.onBarResult({ intents: [], feedback }, bar);
      return [];
    }

    const warmupBars = Math.max(0, Number(params.warmupBars ?? 0));
    if (warmupBars > 0 && this.revealed.length < warmupBars) {
      const feedback: StrategyBarFeedback = {
        verdict: "warmup",
        summary: `Warmup — ${this.revealed.length}/${warmupBars} bars (desk Warmup input)`,
        detailLines: [
          `Agent Warmup requires ${warmupBars} finalized bars before ${this.getStrategyId()} runs.`,
          `Seen ${this.revealed.length} (${this.before.length} from before the open). Remaining ${warmupBars - this.revealed.length}.`,
          `Qty/tol from trading controls apply after warmup.`,
        ],
        indicators: {
          close: bar.close,
          positionQty: this.positionQty,
          barsRevealed: this.revealed.length,
          barsNeeded: warmupBars,
          warmupBars,
          strategyId: this.strategy.id,
        },
      };
      await this.hooks.onBarResult({ intents: [], feedback }, bar);
      return [];
    }

    const ctx: StrategyContext = {
      nowMs: bar.time * 1000,
      bars: this.revealed,
      positionQty: this.positionQty,
      ...this.more,
      cash: this.cash,
      params,
      log: (msg, extra) =>
        this.hooks.log?.("strategy.log", { msg, ...(extra ?? {}), barTime: bar.time }),
    };

    const result =
      this.strategy.onBar(ctx) ??
      ({
        intents: [],
        feedback: {
          verdict: "error",
          summary: "Strategy returned null",
          detailLines: ["onBar returned null — treated as empty hold."],
          indicators: { close: bar.close, positionQty: this.positionQty },
        },
      } satisfies StrategyBarResult);

    for (const intent of result.intents) {
      if (!intent.symbol) intent.symbol = bar.symbol;
    }

    this.hooks.log?.("strategy.onBar", {
      barTime: bar.time,
      close: bar.close,
      strategyId: this.getStrategyId(),
      verdict: result.feedback.verdict,
      summary: result.feedback.summary,
      intentCount: result.intents.length,
      intents: result.intents.map((i) => ({
        side: i.side,
        action: i.action,
        qty: i.qty,
        reason: i.reason,
      })),
      indicators: result.feedback.indicators,
    });

    await this.hooks.onBarResult(result, bar);
    return result.intents;
  }
}

export type { Strategy, StrategyContext, OrderIntent, StrategyBarResult };
