import type { ChartBar, Quote } from '../../shared/types';

const ET_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/**
 * Memo for utcSecondsToEtChartTime (RECOVER-100126).
 *
 * `Intl.DateTimeFormat.formatToParts` allocates a parts array on every call and
 * is the dominant per-frame cost on the paint path: paintOverlays converts ~20
 * series across EVERY bar on EVERY animation frame, so the call count scales
 * with bar count and the chart gets choppier the longer a session runs — which
 * is the reported symptom.
 *
 * The function is pure and its input domain is one entry per bar timestamp, so
 * memoizing collapses that to one conversion per bar per session. No numeric
 * behaviour changes: identical input still yields identical output. DST is a
 * non-issue because the input is an absolute epoch second, making the mapping
 * fixed per instant.
 *
 * Bounded, so symbol/timeframe churn over a long-lived window cannot grow it
 * without limit. A clear is cheap — the entries are rebuilt on the next paint.
 */
const ET_CHART_TIME_CACHE = new Map<number, number>();
const ET_CHART_TIME_CACHE_MAX = 20_000;

/**
 * Lightweight Charts labels timestamps as UTC clock faces. Shift so the face
 * matches America/New_York (9:30 open reads 09:30, not 13:30).
 * Does not invent OHLC — only the display epoch.
 */
export function utcSecondsToEtChartTime(utcSec: number): number {
  if (!Number.isFinite(utcSec) || utcSec <= 0) return utcSec;
  const cached = ET_CHART_TIME_CACHE.get(utcSec);
  if (cached !== undefined) return cached;
  const parts = ET_PARTS.formatToParts(new Date(utcSec * 1000));
  const value = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  const etSec = Math.floor(
    Date.UTC(
      value('year'),
      value('month') - 1,
      value('day'),
      value('hour') % 24,
      value('minute'),
      value('second'),
    ) / 1000,
  );
  if (ET_CHART_TIME_CACHE.size >= ET_CHART_TIME_CACHE_MAX) {
    console.log('[chartBars] ET chart-time memo full — clearing', {
      entries: ET_CHART_TIME_CACHE.size,
      max: ET_CHART_TIME_CACHE_MAX,
    });
    ET_CHART_TIME_CACHE.clear();
  }
  ET_CHART_TIME_CACHE.set(utcSec, etSec);
  return etSec;
}

export function dedupeSortBars(bars: ChartBar[]): ChartBar[] {
  const byTime = new Map<number, ChartBar>();
  for (const b of bars) {
    if (!Number.isFinite(b.time) || b.time <= 0) continue;
    byTime.set(b.time, b);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** Unix left edge of the current 1m bar — same basis as the BAR countdown. */
export function currentUnixMinuteStartSec(nowMs: number = Date.now()): number {
  return Math.floor(Math.floor(nowMs / 1000) / 60) * 60;
}

/** Insert flat placeholder minutes when the live series fell behind wall clock. */
export function advanceBarsToMinute(
  bars: ChartBar[],
  targetMinuteStart: number,
  px: number,
): ChartBar[] {
  if (bars.length === 0 || !(px > 0) || !Number.isFinite(px)) return bars;
  const last = bars[bars.length - 1]!;
  if (targetMinuteStart <= last.time) return bars;
  const out = [...bars];
  for (let t = last.time + 60; t <= targetMinuteStart; t += 60) {
    out.push({ time: t, open: px, high: px, low: px, close: px, volume: 0 });
  }
  return out;
}

/**
 * Paint the live NBBO onto the forming 1m bar. Quote is real; no fabricated history.
 *
 * The forming minute tracks wall clock (BAR countdown), not quote.ts. SIP quotes can
 * carry a stale exchange `t` while bid/ask still update — bucketing on quote.ts left
 * the chart minutes behind even though the footer NBBO moved.
 */
export function applyQuoteToLastBar(
  bars: ChartBar[],
  quote: Quote,
  nowMs: number = Date.now(),
): ChartBar[] {
  if (bars.length === 0) return bars;
  const mid = (quote.bid + quote.ask) / 2;
  if (!(mid > 0) || !Number.isFinite(mid)) return bars;
  const minuteStart = currentUnixMinuteStartSec(nowMs);
  const last = bars[bars.length - 1]!;
  if (minuteStart > last.time) {
    return advanceBarsToMinute(bars, minuteStart, mid);
  }
  if (minuteStart < last.time) {
    return bars;
  }
  return [
    ...bars.slice(0, -1),
    {
      time: last.time,
      open: last.open,
      high: Math.max(last.high, mid, last.open),
      low: Math.min(last.low, mid, last.open),
      close: mid,
      volume: last.volume,
    },
  ];
}

/**
 * PERF 2026-10-08 (RECOVER-100126) — O(1) sibling of `applyQuoteToLastBar` for
 * the per-quote path.
 *
 * `applyQuoteToLastBar` is pure and stays that way; it is the tested contract
 * and is still what callers should reach for by default. But it allocates two
 * N-length arrays (`bars.slice(0, -1)` and the spread) on every single inbound
 * NBBO quote, and N grows all session. At end-of-day bar counts and busy-tape
 * quote rates that is a steady megabytes-per-second of garbage whose volume
 * increases through the day — which is the wrong shape for a chart that is
 * supposed to cost the same at 15:55 as it did at 09:35.
 *
 * This variant replaces only the final slot. Values are computed identically —
 * `tests/chartBars.test.ts` asserts the two agree field for field.
 *
 * Two contracts the caller must respect, both satisfied by
 * `pushLiveCandleFromQuote`:
 *   1. It owns `bars` (a ref, not React state), because the ARRAY identity is
 *      deliberately preserved and nothing may be memoising on it.
 *   2. It captured the previous last bar BEFORE calling. The bar OBJECT is
 *      replaced rather than mutated, so a reference taken beforehand still
 *      reads the old close — which is exactly how the caller detects movement.
 *
 * The minute-advance path still returns a fresh array, since inserting bars
 * genuinely changes length. That happens once a minute, not once a quote.
 */
export function applyQuoteToLastBarInPlace(
  bars: ChartBar[],
  quote: Quote,
  nowMs: number = Date.now(),
): ChartBar[] {
  if (bars.length === 0) return bars;
  const mid = (quote.bid + quote.ask) / 2;
  if (!(mid > 0) || !Number.isFinite(mid)) return bars;
  const minuteStart = currentUnixMinuteStartSec(nowMs);
  const last = bars[bars.length - 1]!;
  if (minuteStart > last.time) {
    return advanceBarsToMinute(bars, minuteStart, mid);
  }
  if (minuteStart < last.time) {
    return bars;
  }
  bars[bars.length - 1] = {
    time: last.time,
    open: last.open,
    high: Math.max(last.high, mid, last.open),
    low: Math.min(last.low, mid, last.open),
    close: mid,
    volume: last.volume,
  };
  return bars;
}

export function pointerYInHost(rectTop: number, clientY: number): number {
  return clientY - rectTop;
}

export function barOhlcEqual(a: ChartBar, b: ChartBar): boolean {
  return (
    a.time === b.time &&
    a.open === b.open &&
    a.high === b.high &&
    a.low === b.low &&
    a.close === b.close
  );
}

/**
 * REST 1m snapshots must not replace the live forming candle. Union times,
 * keep the painted open, envelope high/low, and keep quote close while the
 * minute is still the last bar. Empty poll keeps live — never wipe the pane.
 */
export function mergePolledBars(live: ChartBar[], polled: ChartBar[]): ChartBar[] {
  if (polled.length === 0) return live;
  if (live.length === 0) return polled;

  const formingTime = Math.max(
    live[live.length - 1]!.time,
    polled[polled.length - 1]!.time,
  );
  const byTime = new Map<number, ChartBar>();
  for (const p of polled) byTime.set(p.time, { ...p });
  for (const l of live) {
    const existing = byTime.get(l.time);
    if (!existing) {
      byTime.set(l.time, { ...l });
      continue;
    }
    const forming = l.time === formingTime;
    byTime.set(l.time, {
      time: l.time,
      open: l.open,
      high: Math.max(l.high, existing.high),
      low: Math.min(l.low, existing.low),
      close: forming ? l.close : existing.close,
      volume: forming ? l.volume : (existing.volume ?? l.volume),
    });
  }
  return dedupeSortBars([...byTime.values()]);
}

function timelinesOverlap(prev: ChartBar[], next: ChartBar[]): boolean {
  if (prev.length === 0 || next.length === 0) return false;
  const nextTimes = new Set(next.map((b) => b.time));
  return prev.some((b) => nextTimes.has(b.time));
}

/**
 * Same-session poll: only the last forming bar plus any new minutes.
 * `'reseed'` when there is no shared timestamp (symbol / new session).
 * A sliding first bar must not rebuild the series — that clears wicks.
 */
export function tailBarsToUpdate(
  prev: ChartBar[],
  next: ChartBar[],
): ChartBar[] | 'reseed' {
  if (next.length === 0) return [];
  if (prev.length === 0) return 'reseed';
  if (!timelinesOverlap(prev, next)) return 'reseed';
  const lastPrev = prev[prev.length - 1]?.time;
  if (lastPrev == null) return 'reseed';
  return next.filter((b) => b.time >= lastPrev);
}

/** Newest-end window on symbol switch: ~40 bars, current (last) candle at mid.
 *  Half is whitespace to the right, so ~20 painted candles show — double the
 *  ~12 the 20-wide window produced. */
export const SYMBOL_SWITCH_VISIBLE_BARS = 40;

export function symbolSwitchLogicalRange(
  barCount: number,
  visibleBars: number = SYMBOL_SWITCH_VISIBLE_BARS,
): { from: number; to: number } | null {
  if (!(barCount > 0) || !Number.isFinite(barCount)) return null;
  const last = barCount - 1;
  const span = Math.max(2, visibleBars);
  const half = span / 2;
  return { from: last - half, to: last + half };
}
