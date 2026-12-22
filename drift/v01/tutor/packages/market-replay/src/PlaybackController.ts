import type {
  ChartBar,
  LrLoadMeta,
  LrMinuteBar,
  ReplayLoadRequest,
  ReplayLoadResult,
  ReplayStatePayload,
  Timeframe,
} from "@tt/shared";
import {
  assertHistoricDateAllowed,
  fetchAlpacaSessionBars,
  type AlpacaBarsConfig,
} from "./alpacaBars.js";
import { attachSipTradesToBars, fetchAlpacaDayTrades } from "./alpacaTrades.js";
import { fetchAlpacaDayQuotes } from "./alpacaQuotes.js";
import { leeReadyMinutesFromTradesAndQuotes } from "./leeReady.js";
import { BarReplayer, type BarReplayerHandlers } from "./BarReplayer.js";

export type PlaybackControllerOptions = {
  alpaca: AlpacaBarsConfig;
  handlers: Omit<BarReplayerHandlers, "log"> & {
    log: BarReplayerHandlers["log"];
  };
};

export class PlaybackController {
  private readonly replayer: BarReplayer;
  private loadedBars: ChartBar[] = [];
  private sessionBars: ChartBar[] = [];
  private lastReq: ReplayLoadRequest | null = null;

  constructor(private readonly opts: PlaybackControllerOptions) {
    this.replayer = new BarReplayer(opts.handlers);
  }

  getLastLoadRequest(): ReplayLoadRequest | null {
    return this.lastReq;
  }

  getSimNowMs(): number {
    return this.replayer.getSimNowMs();
  }

  getSpeed(): number {
    return this.replayer.getSpeed();
  }

  getIntraBarTicks(): number {
    return this.replayer.getIntraBarTicks();
  }

  getDate(): string {
    return this.replayer.getDate();
  }

  getTimeframe(): Timeframe {
    return this.replayer.getTimeframe();
  }

  getLoadedBars(): ChartBar[] {
    return this.loadedBars;
  }

  getSessionBars(): ChartBar[] {
    return this.sessionBars;
  }

  async load(req: ReplayLoadRequest): Promise<ReplayLoadResult> {
    try {
      assertHistoricDateAllowed(req.date);
      const timeframe = (req.timeframe ?? "1Min") as Timeframe;
      const log = this.opts.handlers.log;

      const { sessionBars, rthBars, warmupCount } = await fetchAlpacaSessionBars(
        this.opts.alpaca,
        req.symbol,
        req.date,
        timeframe,
      );

      log("replay.bars_loaded", {
        symbol: req.symbol.toUpperCase(),
        date: req.date,
        sessionBars: sessionBars.length,
        rthBars: rthBars.length,
        warmupCount,
      });

      if (warmupCount < 50) {
        log("replay.warmup_thin", {
          warmupCount,
          note: "EMA50 on first RTH candle may be under-seeded — need ≥50 warmup bars",
        });
      }

      const trades = await fetchAlpacaDayTrades(
        this.opts.alpaca,
        req.symbol,
        req.date,
        log,
      );
      if (trades.length === 0) {
        throw new Error(
          `No SIP trades for ${req.symbol.toUpperCase()} on ${req.date} — refuse synthetic intra-candle path`,
        );
      }

      const byBar = attachSipTradesToBars(rthBars, trades, timeframe);
      const coverage = rthBars.length > 0 ? byBar.size / rthBars.length : 0;
      log("replay.trades_attached", {
        symbol: req.symbol.toUpperCase(),
        date: req.date,
        barCount: rthBars.length,
        tradePrints: trades.length,
        barsWithTrades: byBar.size,
        coveragePct: Math.round(coverage * 100),
      });

      let lrMinutes: LrMinuteBar[] = [];
      let lrMeta: LrLoadMeta = {
        quotes: 0,
        truncated: false,
        classified: 0,
        unclassified: trades.length,
      };
      try {
        const quotePage = await fetchAlpacaDayQuotes(
          this.opts.alpaca,
          req.symbol,
          req.date,
          log,
        );
        const lr = leeReadyMinutesFromTradesAndQuotes(rthBars, trades, quotePage.quotes);
        lrMinutes = lr.minutes;
        lrMeta = {
          quotes: quotePage.quotes.length,
          truncated: quotePage.truncated,
          classified: lr.classified,
          unclassified: lr.unclassified,
        };
        log("replay.lee_ready_classified", {
          symbol: req.symbol.toUpperCase(),
          date: req.date,
          quotes: quotePage.quotes.length,
          quotesTruncated: quotePage.truncated,
          lrMinutes: lr.minutes.length,
          classified: lr.classified,
          unclassified: lr.unclassified,
          note:
            quotePage.quotes.length === 0
              ? "LR unavailable — no SIP quotes; tick-rule DualVol still from trades"
              : "Lee–Ready vs last usable NBBO at-or-before print; unclassified skipped",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        lrMeta = {
          quotes: 0,
          truncated: false,
          classified: 0,
          unclassified: trades.length,
          error: message,
        };
        log("replay.lee_ready_unavailable", {
          symbol: req.symbol.toUpperCase(),
          date: req.date,
          error: message,
          note: "LR chip will read unavailable — not classified from modeled mids",
        });
      }

      this.loadedBars = rthBars;
      this.sessionBars = sessionBars;
      this.lastReq = { ...req, timeframe };
      this.replayer.load(req.symbol, req.date, rthBars, byBar, timeframe);
      if (rthBars[0]) {
        this.opts.handlers.onTickPrice(
          req.symbol.toUpperCase(),
          rthBars[0].open,
          rthBars[0].time * 1000,
        );
      }
      return {
        ok: true,
        symbol: req.symbol.toUpperCase(),
        date: req.date,
        barCount: rthBars.length,
        sessionBars,
        warmupCount,
        feedLabel: "hist-trade+model",
        timeframe,
        lrMinutes,
        lrMeta,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.opts.handlers.log("replay.load_failed", { error: message, ...req });
      return { ok: false, error: message };
    }
  }

  play(): { ok: boolean; error?: string } {
    try {
      this.replayer.play();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  pause(): { ok: boolean } {
    this.replayer.pause();
    return { ok: true };
  }

  reset(): { ok: boolean; error?: string } {
    if (this.loadedBars.length === 0) {
      return { ok: false, error: "No session loaded" };
    }
    this.replayer.reset();
    return { ok: true };
  }

  seek(barIndex: number): { ok: boolean; error?: string } {
    try {
      this.replayer.seek(barIndex);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Pause and reveal full RTH session (ATVC parity). */
  revealAll(): { ok: boolean; error?: string } {
    if (this.loadedBars.length === 0) {
      return { ok: false, error: "No session loaded" };
    }
    try {
      this.replayer.revealAll();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  setSpeed(speed: number): { ok: boolean } {
    this.replayer.setSpeed(speed);
    return { ok: true };
  }

  setIntraBarTicks(n: number): { ok: boolean } {
    this.replayer.setIntraBarTicks(n);
    return { ok: true };
  }

  dispose(): void {
    this.replayer.dispose();
  }
}

export type { ReplayStatePayload };
