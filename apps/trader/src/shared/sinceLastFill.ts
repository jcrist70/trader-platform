import type { LedgerRow } from './types';

/**
 * Elapsed time since the last real broker fill.
 *
 * The clock is a pacing tool: how long has it been since shares actually
 * executed. Ledger sync rebuilds closed rows with a new `createdAt`, so those
 * synthetic ids must never reset the timer. Hand-entered rows are not fills.
 */

export function isBrokerFillRow(row: LedgerRow): boolean {
  if (row.manual) return false;
  if (row.fillPrice == null) return false;
  const id = row.brokerOrderId ?? '';
  if (id.startsWith('alpaca-day-') || id.startsWith('alpaca-sync-')) return false;
  return true;
}

/**
 * Best available fill instant on a ledger row.
 *
 * An open row's `createdAt` is the entry fill. A closed row's `updatedAt` is
 * the exit fill, which is later. Never invented.
 */
export function ledgerRowFillAtMs(row: LedgerRow): number {
  return row.status === 'closed' ? row.updatedAt : row.createdAt;
}

export function latestLedgerFillAtMs(rows: LedgerRow[]): number | null {
  let latest: number | null = null;
  for (const row of rows) {
    if (!isBrokerFillRow(row)) continue;
    const t = ledgerRowFillAtMs(row);
    if (!Number.isFinite(t) || t <= 0) continue;
    if (latest == null || t > latest) latest = t;
  }
  return latest;
}

function openFillCreatedAtMs(row: LedgerRow): number | null {
  if (row.status !== 'open') return null;
  if (row.fillPrice == null) return null;
  const t = row.createdAt;
  if (!Number.isFinite(t) || t <= 0) return null;
  return t;
}

/**
 * First fill that is still open. Scale-ins do not restart this.
 * Flattening (no open filled rows) returns null.
 * Includes `alpaca-sync-` imported opens and still-open manuals — live exposure.
 */
export function oldestOpenFillAtMs(rows: LedgerRow[]): number | null {
  let oldest: number | null = null;
  for (const row of rows) {
    const t = openFillCreatedAtMs(row);
    if (t == null) continue;
    if (oldest == null || t < oldest) oldest = t;
  }
  return oldest;
}

/**
 * Last fill that is still open. A closed/exit print does not count.
 * One open lot → same stamp as `oldestOpenFillAtMs`. Scale-in moves this
 * forward. Flatten returns null.
 */
export function latestOpenFillAtMs(rows: LedgerRow[]): number | null {
  let latest: number | null = null;
  for (const row of rows) {
    const t = openFillCreatedAtMs(row);
    if (t == null) continue;
    if (latest == null || t > latest) latest = t;
  }
  return latest;
}

/** Keep the newest fill instant. Ignores non-finite or non-positive stamps. */
export function noteLastFillAtMs(prev: number | null, atMs: number): number | null {
  if (!Number.isFinite(atMs) || atMs <= 0) return prev;
  if (prev == null || atMs >= prev) return atMs;
  return prev;
}

/**
 * `m:ss` under an hour, `h:mm:ss` after. Always non-negative.
 * Matches the BAR countdown's tabular feel (`3:07`, not `03:07` for minutes
 * under ten) so the two clocks read as a pair.
 */
export function formatElapsedClock(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}
