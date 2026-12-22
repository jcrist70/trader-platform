import {
  MAX_HOLD_MS,
  TIMEFRAME_MS,
  type ChartBar,
  type ReplayStatePayload,
  type Timeframe,
} from "@tt/shared";
// Synthetic path intentionally disabled — kept for reference / tests only.
// import { formingBarFromPrice, minutePricePath } from "./minutePath.js";
import {
  formingBarFromTrade,
  tradesToVisualTicks,
  type BarTrade,
  type VisualTick,
} from "./tradeTicks.js";
import { footprintFromTrades, footprintsForBars } from "./footprint.js";

export type BarReplayerHandlers = {
  onBar: (
    bar: ChartBar,
    partial: boolean,
    footprint: import("@tt/shared").FootprintBar | null,
  ) => void;
  onTickPrice: (symbol: string, refPrice: number, atMs: number) => void;
  onSimNow: (simNowMs: number, countdownSec: number) => void;
  onState: (s: ReplayStatePayload) => void;
  onRevealReset: (
    revealed: ChartBar[],
    footprints: import("@tt/shared").FootprintBar[],
  ) => void;
  log: (name: string, payload: Record<string, unknown>) => void;
};

/** Default max visual frames per bar — downsample real SIP prints only (no synthesis). */
const DEFAULT_MAX_VISUAL_TICKS = 60;
const HEARTBEAT_WALL_MS = 250;

function countdownSec(simNowMs: number, barIntervalMs: number): number {
  const simSec = Math.floor(simNowMs / 1000);
  const intervalSec = Math.floor(barIntervalMs / 1000);
  const barStart = Math.floor(simSec / intervalSec) * intervalSec;
  return Math.max(0, barStart + intervalSec - simSec);
}

/**
 * Plays real SIP bars with real SIP trade prints for intra-candle development.
 * No synthetic O→H→L→C smoothing. Empty-trade minutes hold then finalize official OHLC.
 */
export class BarReplayer {
  private bars: ChartBar[] = [];
  private barTrades = new Map<number, BarTrade[]>();
  private symbol = "";
  private date = "";
  private timeframe: Timeframe = "1Min";
  private index = 0;
  private playing = false;
  private speed = 1;
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private simNowMs = 0;
  private loopGeneration = 0;
  private tradeCount = 0;
  /** Max visual frames per bar from real SIP prints (downsample budget). */
  private maxVisualTicks = DEFAULT_MAX_VISUAL_TICKS;
  /** Last trade price before current bar — tick-rule continuity */
  private priorTradePx: number | null = null;

  constructor(private readonly h: BarReplayerHandlers) {}

  private emitBar(bar: ChartBar, partial: boolean): void {
    const trades = this.barTrades.get(bar.time) ?? [];
    const used = partial ? trades.filter((t) => t.tMs <= this.simNowMs) : trades;
    const fp = footprintFromTrades(bar, used, this.priorTradePx);
    this.h.onBar(bar, partial, fp);
    if (!partial) {
      if (trades.length) {
        const last = [...trades].sort((a, b) => a.tMs - b.tMs).at(-1);
        this.priorTradePx = last?.p ?? bar.close;
      } else {
        this.priorTradePx = bar.close;
      }
    }
  }

  private barIntervalMs(): number {
    return TIMEFRAME_MS[this.timeframe] ?? 60_000;
  }

  load(
    symbol: string,
    date: string,
    bars: ChartBar[],
    barTrades: Map<number, BarTrade[]>,
    timeframe: Timeframe = "1Min",
  ): void {
    this.stopTimers();
    this.loopGeneration += 1;
    this.symbol = symbol.toUpperCase();
    this.date = date;
    this.timeframe = timeframe;
    this.bars = bars;
    this.barTrades = barTrades;
    this.tradeCount = 0;
    for (const bucket of barTrades.values()) this.tradeCount += bucket.length;
    this.index = 0;
    this.priorTradePx = null;
    this.playing = false;
    this.simNowMs = bars[0] ? bars[0].time * 1000 : Date.now();
    this.h.log("replay.load", {
      symbol: this.symbol,
      date: this.date,
      barCount: bars.length,
      tradePrints: this.tradeCount,
      barsWithTrades: barTrades.size,
      timeframe,
      engine: "alpaca-trades",
      data: "alpaca-sip",
    });
    this.h.onRevealReset([], []);
    this.emitState();
    this.emitSim();
  }

  getBars(): ChartBar[] {
    return this.bars;
  }

  getRevealedBars(): ChartBar[] {
    return this.bars.slice(0, this.index);
  }

  play(): void {
    if (this.bars.length === 0) {
      throw new Error("No session loaded");
    }
    if (this.index >= this.bars.length) {
      this.index = 0;
      this.priorTradePx = null;
      this.h.onRevealReset([], []);
    }
    this.playing = true;
    this.emitState();
    this.startHeartbeat();
    this.h.log("replay.play", {
      speed: this.speed,
      index: this.index,
      engine: "alpaca-trades",
      tradePrints: this.tradeCount,
    });
    const gen = ++this.loopGeneration;
    void this.runLoop(gen);
  }

  pause(): void {
    this.playing = false;
    this.clearTickTimer();
    this.emitState();
    this.h.log("replay.pause", { index: this.index, simNowMs: this.simNowMs });
  }

  /** Rewind to bar 0 without re-fetching — chart cleared. */
  reset(): void {
    this.playing = false;
    this.clearTickTimer();
    this.loopGeneration += 1;
    this.index = 0;
    this.priorTradePx = null;
    this.simNowMs = this.bars[0] ? this.bars[0].time * 1000 : this.simNowMs;
    this.h.onRevealReset([], []);
    if (this.bars[0]) {
      this.h.onTickPrice(this.symbol, this.bars[0].open, this.simNowMs);
    }
    this.emitState();
    this.emitSim();
    this.h.log("replay.reset", { symbol: this.symbol, date: this.date });
  }

  seek(barIndex: number): void {
    const i = Math.max(0, Math.min(barIndex, this.bars.length));
    this.playing = false;
    this.clearTickTimer();
    this.loopGeneration += 1;
    this.index = i;
    const revealed = this.bars.slice(0, i);
    const fps = footprintsForBars(revealed, this.barTrades);
    this.priorTradePx =
      revealed.length > 0 ? revealed[revealed.length - 1]!.close : null;
    this.h.onRevealReset(revealed, fps);
    if (i > 0 && this.bars[i - 1]) {
      this.simNowMs = this.bars[i - 1]!.time * 1000 + this.barIntervalMs();
      this.h.onTickPrice(this.symbol, this.bars[i - 1]!.close, this.simNowMs);
    } else if (this.bars[0]) {
      this.simNowMs = this.bars[0].time * 1000;
      this.h.onTickPrice(this.symbol, this.bars[0].open, this.simNowMs);
    }
    this.emitState();
    this.emitSim();
    this.h.log("replay.seek", { barIndex: i, revealed: revealed.length });
  }

  /**
   * Pause and reveal every RTH bar (ATVC reveal-all).
   * Reset still rewinds to bar 0; Play from end is a no-op until Reset.
   */
  revealAll(): void {
    this.h.log("replay.reveal_all", {
      prevIndex: this.index,
      total: this.bars.length,
      symbol: this.symbol,
      date: this.date,
    });
    this.seek(this.bars.length);
  }

  setSpeed(speed: number): void {
    this.speed = Math.max(0.25, Math.min(speed, 100));
    this.h.log("replay.set_speed", { speed: this.speed });
    this.emitState();
  }

  /**
   * Caps visual frames per bar when downsampling real SIP prints.
   * Never synthesizes prices — only thins the real tape (keeps first/last/extremes).
   */
  setIntraBarTicks(n: number): void {
    const allowed = [1, 5, 10, 20, 40, 60, 120, 200, 400];
    this.maxVisualTicks = allowed.includes(n) ? n : DEFAULT_MAX_VISUAL_TICKS;
    this.h.log("replay.set_intra_ticks", {
      maxVisualTicks: this.maxVisualTicks,
      engine: "alpaca-trades",
      note: "downsample real SIP prints only — no synthetic path",
    });
    this.emitState();
  }

  getSimNowMs(): number {
    return this.simNowMs;
  }

  getSpeed(): number {
    return this.speed;
  }

  getIntraBarTicks(): number {
    return this.maxVisualTicks;
  }

  getDate(): string {
    return this.date;
  }

  getTimeframe(): Timeframe {
    return this.timeframe;
  }

  dispose(): void {
    this.stopTimers();
  }

  private async runLoop(gen: number): Promise<void> {
    const intervalMs = this.barIntervalMs();
    while (this.playing && this.index < this.bars.length && gen === this.loopGeneration) {
      const bar = this.bars[this.index]!;
      const trades = this.barTrades.get(bar.time) ?? [];
      const ticks = tradesToVisualTicks(
        bar.time,
        intervalMs,
        trades,
        this.maxVisualTicks,
      );
      const barStartMs = bar.time * 1000;

      if (ticks.length === 0) {
        // No synthesis — hold full bar wall, then stamp official SIP OHLC.
        this.simNowMs = barStartMs;
        this.emitSim();
        this.h.log("replay.bar_no_trades", {
          barTime: bar.time,
          note: "hold then finalize official OHLC — no synthetic path",
        });
        await this.sleep(Math.max(16, intervalMs / this.speed));
        if (!this.playing || gen !== this.loopGeneration) return;
        this.simNowMs = barStartMs + intervalMs;
        this.emitBar({ ...bar, partial: false }, false);
        this.h.onTickPrice(this.symbol, bar.close, this.simNowMs);
        this.index += 1;
        this.emitState();
        this.emitSim();
        continue;
      }

      let runHigh = bar.open;
      let runLow = bar.open;
      let vol = 0;
      let prevOffset = 0;

      for (let i = 0; i < ticks.length; i++) {
        if (!this.playing || gen !== this.loopGeneration) return;
        const tick = ticks[i]!;
        const deltaMs = Math.max(0, tick.offsetMs - prevOffset);
        const wallWait = Math.max(8, deltaMs / this.speed);
        if (i > 0 || deltaMs > 0) {
          await this.sleep(wallWait);
        }
        if (!this.playing || gen !== this.loopGeneration) return;

        prevOffset = tick.offsetMs;
        vol += tick.size;
        runHigh = Math.max(runHigh, tick.price);
        runLow = Math.min(runLow, tick.price);
        this.simNowMs = barStartMs + tick.offsetMs;
        const forming = formingBarFromTrade(bar, tick.price, runHigh, runLow, vol);
        this.emitBar(forming, true);
        this.h.onTickPrice(this.symbol, tick.price, this.simNowMs);
        this.emitSim();
      }

      // Hold from last print to bar close (real tape gap — no filler prints)
      const last = ticks[ticks.length - 1]!;
      const remainMs = Math.max(0, intervalMs - last.offsetMs);
      await this.sleep(Math.max(16, remainMs / this.speed));
      if (!this.playing || gen !== this.loopGeneration) return;

      this.simNowMs = barStartMs + intervalMs;
      this.emitBar({ ...bar, partial: false }, false);
      this.h.onTickPrice(this.symbol, bar.close, this.simNowMs);
      this.index += 1;
      this.emitState();
      this.emitSim();
      await this.sleep(Math.min(MAX_HOLD_MS, 20 / this.speed));
    }
    this.playing = false;
    this.emitState();
    this.h.log("replay.complete", { index: this.index });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.playing) return;
      this.emitSim();
    }, HEARTBEAT_WALL_MS);
  }

  private stopTimers(): void {
    this.playing = false;
    this.clearTickTimer();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTickTimer(): void {
    if (this.tickTimer) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.tickTimer = setTimeout(() => {
        this.tickTimer = null;
        resolve();
      }, ms);
    });
  }

  private emitSim(): void {
    const cd = countdownSec(this.simNowMs, this.barIntervalMs());
    this.h.onSimNow(this.simNowMs, cd);
  }

  private emitState(): void {
    this.h.onState({
      playing: this.playing,
      speed: this.speed,
      index: this.index,
      total: this.bars.length,
      symbol: this.symbol,
      date: this.date,
      timeframe: this.timeframe,
      intraBarTicks: this.maxVisualTicks,
      countdownSec: countdownSec(this.simNowMs, this.barIntervalMs()),
    });
  }
}

export type { VisualTick };
