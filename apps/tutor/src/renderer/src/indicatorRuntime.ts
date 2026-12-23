import type { ChartBar } from "@tt/shared";
import {
  indicatorSeriesForDisplay,
  rthOpenSecForUnixSec,
  type IndicatorPoint,
} from "./indicators";

export type OverlayId = "ema9" | "ema20" | "ema50" | "vwap";

export type OverlaySnapshot = Record<OverlayId, IndicatorPoint | null>;

const EMA_LENGTHS: Record<"ema9" | "ema20" | "ema50", number> = {
  ema9: 9,
  ema20: 20,
  ema50: 50,
};

/**
 * Incremental EMA/VWAP — seed once from warmup sessionBars (ATVC dual-series).
 * Forming: provisional O(1). Finalize: commit O(1).
 */
export class IndicatorRuntime {
  private ema: Record<"ema9" | "ema20" | "ema50", number | null> = {
    ema9: null,
    ema20: null,
    ema50: null,
  };
  private vwapCumPv = 0;
  private vwapCumV = 0;
  private vwapSessionOpen: number | null = null;
  private lastCommittedTime: number | null = null;
  private seeded = false;

  isSeeded(): boolean {
    return this.seeded;
  }

  clear(): void {
    this.ema = { ema9: null, ema20: null, ema50: null };
    this.vwapCumPv = 0;
    this.vwapCumV = 0;
    this.vwapSessionOpen = null;
    this.lastCommittedTime = null;
    this.seeded = false;
  }

  /**
   * Seed EMA through all bars with time < rthOpen (warmup).
   * VWAP stays empty until first RTH bar (ATVC).
   * If `throughTime` set, also commit finalized RTH bars ≤ throughTime.
   */
  seed(sessionBars: ChartBar[], throughTime: number | null = null): void {
    this.clear();
    // Platform 0.16.6: no pre-market bars is still a seed (an empty one); otherwise the EMAs restart on every
    // candle and sit on the price.
    this.seeded = true;
    if (!sessionBars.length) return;

    for (const b of sessionBars) {
      if (throughTime != null && b.time > throughTime) break;
      this.commitBar(b);
    }
    this.seeded = true;
  }

  private commitBar(b: ChartBar): void {
    for (const id of ["ema9", "ema20", "ema50"] as const) {
      const k = 2 / (EMA_LENGTHS[id] + 1);
      const prev = this.ema[id];
      this.ema[id] = prev == null ? b.close : b.close * k + prev * (1 - k);
    }

    const openSec = rthOpenSecForUnixSec(b.time);
    if (this.vwapSessionOpen == null || openSec !== this.vwapSessionOpen) {
      this.vwapSessionOpen = openSec;
      this.vwapCumPv = 0;
      this.vwapCumV = 0;
    }
    if (b.time >= openSec) {
      const tp = (b.high + b.low + b.close) / 3;
      const vol = b.volume ?? 0;
      this.vwapCumPv += tp * vol;
      this.vwapCumV += vol;
    }
    this.lastCommittedTime = b.time;
  }

  finalize(bar: ChartBar): OverlaySnapshot {
    if (this.lastCommittedTime !== bar.time) {
      this.commitBar(bar);
    }
    this.seeded = true;
    return this.snapshotAt(bar.time);
  }

  /** Provisional from live forming bar — does not mutate committed EMA/VWAP state. */
  provisional(liveBar: ChartBar): OverlaySnapshot {
    const out: OverlaySnapshot = {
      ema9: null,
      ema20: null,
      ema50: null,
      vwap: null,
    };

    for (const id of ["ema9", "ema20", "ema50"] as const) {
      const k = 2 / (EMA_LENGTHS[id] + 1);
      const prev = this.ema[id];
      const value = prev == null ? liveBar.close : liveBar.close * k + prev * (1 - k);
      out[id] = { time: liveBar.time, value };
    }

    const openSec = rthOpenSecForUnixSec(liveBar.time);
    if (liveBar.time < openSec) return out;

    let cumPv = this.vwapCumPv;
    let cumV = this.vwapCumV;
    if (this.vwapSessionOpen == null || openSec !== this.vwapSessionOpen) {
      cumPv = 0;
      cumV = 0;
    }
    // New minute (not yet committed): add live typical*vol
    if (this.lastCommittedTime !== liveBar.time) {
      const tp = (liveBar.high + liveBar.low + liveBar.close) / 3;
      cumPv += tp * (liveBar.volume ?? 0);
      cumV += liveBar.volume ?? 0;
    }
    out.vwap = {
      time: liveBar.time,
      value: cumV > 0 ? cumPv / cumV : (liveBar.high + liveBar.low + liveBar.close) / 3,
    };
    return out;
  }

  snapshotAt(time: number): OverlaySnapshot {
    const openSec = rthOpenSecForUnixSec(time);
    let vwap: IndicatorPoint | null = null;
    if (time >= openSec && this.vwapCumV > 0) {
      vwap = { time, value: this.vwapCumPv / this.vwapCumV };
    }
    return {
      ema9: this.ema.ema9 != null ? { time, value: this.ema.ema9 } : null,
      ema20: this.ema.ema20 != null ? { time, value: this.ema.ema20 } : null,
      ema50: this.ema.ema50 != null ? { time, value: this.ema.ema50 } : null,
      vwap,
    };
  }
}

export function batchOverlayForDisplay(
  sessionBars: ChartBar[],
  displayBars: ChartBar[],
  liveBar?: ChartBar | null,
): Record<OverlayId, IndicatorPoint[]> {
  return {
    ema9: indicatorSeriesForDisplay(sessionBars, displayBars, "ema9", liveBar),
    ema20: indicatorSeriesForDisplay(sessionBars, displayBars, "ema20", liveBar),
    ema50: indicatorSeriesForDisplay(sessionBars, displayBars, "ema50", liveBar),
    vwap: indicatorSeriesForDisplay(sessionBars, displayBars, "vwap", liveBar),
  };
}
