/** US Eastern RTH clock helpers — shared by session assist and chart overlays. */

export const RTH_OPEN_MIN = 9 * 60 + 30;
export const RTH_CLOSE_MIN = 16 * 60;

/*
 * PERF 2026-10-08 (RECOVER-100126, choppiness pass 2)
 * ---------------------------------------------------
 * Measured, not inferred. `tests/indicatorBench.test.ts` against real NVDA
 * 1-minute bars:
 *
 *     bars   computeSessionVwap
 *      190              4.88 ms
 *      400            189.20 ms
 *      720            913.62 ms      <- 99.9% of all indicator cost
 *
 * `computeSessionVwap` is a single O(N) loop, so a near-second per call made no
 * sense until you read what it calls. Two things in this file were pathological:
 *
 *   1. `rthOpenSecForUnixSec` brute-forces the ET session open by walking 1,801
 *      candidate minutes (-900..+900) and running `formatToParts` on each one
 *      until the wall string matches. For US Eastern Daylight Time it needs
 *      ~1,140 iterations before it hits. It was called once per RTH bar, on
 *      every paint — roughly 820,000 `formatToParts` calls per paint at 720
 *      bars, each allocating a Date, an array of parts and an object.
 *
 *   2. Both helpers constructed a fresh `Intl.DateTimeFormat` on every call.
 *      Constructing one is itself expensive (locale + timezone resolution);
 *      doing it per bar per paint is pure waste.
 *
 * The fix below is memoisation and formatter hoisting ONLY. The search loop,
 * the DST handling and every returned value are unchanged — this changes how
 * often the same computation runs, never its result. Nothing was shortened,
 * approximated or downsampled.
 *
 * The original un-memoised bodies are preserved verbatim as `computeEtMinutes`
 * and `searchRthOpenSec` so the arithmetic stays reviewable in place.
 */

/** Constructing an Intl.DateTimeFormat resolves locale + timezone data; do it once. */
let HM_FMT: Intl.DateTimeFormat | null = null;
function hmFmt(): Intl.DateTimeFormat {
  HM_FMT ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return HM_FMT;
}

let YMD_FMT: Intl.DateTimeFormat | null = null;
function ymdFmt(): Intl.DateTimeFormat {
  YMD_FMT ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return YMD_FMT;
}

let YMDHM_FMT: Intl.DateTimeFormat | null = null;
function ymdhmFmt(): Intl.DateTimeFormat {
  YMDHM_FMT ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return YMDHM_FMT;
}

/**
 * Caches are keyed by whole ET minute, which is sound because every helper here
 * reads at coarser-than-second resolution. Bounded and cleared wholesale rather
 * than evicted one at a time — a trading day is ~1,440 minutes, so the cap is
 * many sessions deep and the clear can only cost one rebuild.
 */
const CACHE_MAX_MINUTES = 20_000;
const ET_MINUTES_CACHE = new Map<number, number>();
const RTH_OPEN_BY_MINUTE = new Map<number, number>();
/** One entry per ET calendar day — this is what keeps the 1,801-step search off the hot path. */
const RTH_OPEN_BY_ET_DAY = new Map<string, number>();

/** Original body, unchanged. */
function computeEtMinutes(unixSec: number): number {
  const p = Object.fromEntries(
    hmFmt()
      .formatToParts(new Date(unixSec * 1000))
      .map((x) => [x.type, x.value]),
  );
  const hour = p.hour === '24' ? 0 : Number(p.hour);
  return hour * 60 + Number(p.minute);
}

export function etMinutesOfUnixSec(unixSec: number): number {
  const key = Math.floor(unixSec / 60);
  const hit = ET_MINUTES_CACHE.get(key);
  if (hit !== undefined) return hit;
  const mins = computeEtMinutes(unixSec);
  if (ET_MINUTES_CACHE.size >= CACHE_MAX_MINUTES) ET_MINUTES_CACHE.clear();
  ET_MINUTES_CACHE.set(key, mins);
  return mins;
}

export function isRthMinute(unixSec: number): boolean {
  const mins = etMinutesOfUnixSec(unixSec);
  return mins >= RTH_OPEN_MIN && mins < RTH_CLOSE_MIN;
}

/**
 * Original search body, unchanged — walks candidate minutes around the naive
 * UTC 09:30 until the ET wall clock reads 09:30 on the wanted date, which is
 * what makes it correct across DST transitions. Now runs once per ET day
 * instead of once per bar per paint.
 */
function searchRthOpenSec(y: number, mo: number, d: number): number {
  const want = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} 09:30`;
  const wallFmt = ymdhmFmt();
  const base = Date.UTC(y, mo - 1, d, 9, 30);
  for (let deltaMin = -900; deltaMin <= 900; deltaMin++) {
    const cand = new Date(base + deltaMin * 60_000);
    const p = Object.fromEntries(wallFmt.formatToParts(cand).map((x) => [x.type, x.value]));
    const hour = p.hour === '24' ? '00' : p.hour;
    const got = `${p.year}-${p.month}-${p.day} ${hour}:${p.minute}`;
    if (got === want) return Math.floor(cand.getTime() / 1000);
  }
  return Math.floor(base / 1000);
}

/** RTH open (09:30 America/New_York) as unix seconds for the ET calendar day of `unixSec`. */
export function rthOpenSecForUnixSec(unixSec: number): number {
  const minuteKey = Math.floor(unixSec / 60);
  const fast = RTH_OPEN_BY_MINUTE.get(minuteKey);
  if (fast !== undefined) return fast;

  const parts = Object.fromEntries(
    ymdFmt()
      .formatToParts(new Date(unixSec * 1000))
      .map((p) => [p.type, p.value]),
  );
  const y = Number(parts.year);
  const mo = Number(parts.month);
  const d = Number(parts.day);
  const dayKey = `${y}-${mo}-${d}`;

  let open = RTH_OPEN_BY_ET_DAY.get(dayKey);
  if (open === undefined) {
    open = searchRthOpenSec(y, mo, d);
    if (RTH_OPEN_BY_ET_DAY.size >= 512) RTH_OPEN_BY_ET_DAY.clear();
    RTH_OPEN_BY_ET_DAY.set(dayKey, open);
  }

  if (RTH_OPEN_BY_MINUTE.size >= CACHE_MAX_MINUTES) RTH_OPEN_BY_MINUTE.clear();
  RTH_OPEN_BY_MINUTE.set(minuteKey, open);
  return open;
}
