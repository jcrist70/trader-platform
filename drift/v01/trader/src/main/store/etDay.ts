/**
 * Trading-day boundaries in US Eastern time.
 *
 * The ledger's notion of "today" is the exchange's, not the machine's. Deriving
 * it from the local clock would silently mis-bucket every fill for an operator
 * in another timezone, and would break for everyone twice a year at the DST
 * boundary — which is exactly when a day-P/L mismatch is hardest to diagnose.
 */

const ET_YMD = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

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

/** Calendar date in ET as `YYYY-MM-DD`. */
export function etYmd(ms: number): string {
  return ET_YMD.format(new Date(ms));
}

/** ET offset from UTC at this instant, in ms (negative: ET is behind UTC). */
function etOffsetMs(atMs: number): number {
  const parts = ET_PARTS.formatToParts(new Date(atMs));
  const value = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  const wallClockAsUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour') % 24,
    value('minute'),
    value('second'),
  );
  // Compare against the whole-second instant; sub-second precision is not in
  // the formatted parts and would otherwise show up as offset noise.
  return wallClockAsUtc - Math.floor(atMs / 1000) * 1000;
}

/** Epoch ms of midnight ET on the day containing `atMs`. */
export function etDayStartMs(atMs: number): number {
  const offset = etOffsetMs(atMs);
  const localMidnight = Math.floor((atMs + offset) / 86_400_000) * 86_400_000;
  const guess = localMidnight - offset;
  // On a DST transition day the offset at midnight differs from the offset now,
  // so resolve once more at the candidate instant.
  const offsetAtGuess = etOffsetMs(guess);
  if (offsetAtGuess === offset) return guess;
  return localMidnight - offsetAtGuess;
}

/** Regular-hours open, 09:30 ET, in minutes past ET midnight. */
const RTH_OPEN_MINUTE_ET = 9 * 60 + 30;

/**
 * Epoch ms of 09:30 ET on the ET calendar day containing `atMs`.
 *
 * Derived from the wall clock rather than from an offset added to midnight,
 * because on a spring-forward day the offset at midnight (EST) is not the offset
 * at 09:30 (EDT) and a naive addition lands an hour late.
 *
 * Note this is the SCHEDULED open, not a holiday-aware or half-day-aware one. It
 * answers "how far into the session are we", which is a data-freshness question,
 * and it is never used to decide whether the market is open — `ClockPort` owns
 * that and is authoritative.
 */
export function rthOpenMs(atMs: number): number {
  const dayStart = etDayStartMs(atMs);
  const naive = dayStart + RTH_OPEN_MINUTE_ET * 60_000;
  const offsetAtDayStart = etOffsetMs(dayStart);
  const offsetAtNaive = etOffsetMs(naive);
  if (offsetAtDayStart === offsetAtNaive) return naive;
  return naive + (offsetAtDayStart - offsetAtNaive);
}

/** Minutes since 09:30 ET. Negative before the open. */
export function etMinutesSinceRthOpen(atMs: number): number {
  return (atMs - rthOpenMs(atMs)) / 60_000;
}
