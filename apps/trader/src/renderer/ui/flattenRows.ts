import type { LedgerRow } from '../../shared/types';

export interface FlattenRowResult {
  row: LedgerRow;
  ok: boolean;
  error?: string;
}

export interface FlattenSummary {
  attempted: number;
  succeeded: number;
  failed: FlattenRowResult[];
}

/**
 * Send an exit for EVERY open row, even after one fails.
 *
 * The loop used to stop at the first failure. That was wrong in the one moment
 * the button exists for: exits now refuse to submit without a live price, so a
 * single blocked row would abandon every position behind it — the operator
 * presses Flatten expecting to be flat and is left holding most of the book.
 *
 * A failure here is never silent. Each one is returned so the caller can name
 * the rows that are still open and send the operator to the Alpaca UI for them.
 */
export async function flattenRows(
  rows: LedgerRow[],
  submitExit: (row: LedgerRow) => Promise<{ ok: boolean; error?: string }>,
): Promise<FlattenSummary> {
  const results: FlattenRowResult[] = [];

  for (const row of rows) {
    try {
      const result = await submitExit(row);
      results.push({ row, ok: result.ok, error: result.error });
    } catch (err) {
      results.push({
        row,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log('[flatten] finished', {
    attempted: results.length,
    succeeded: results.length - failed.length,
    failed: failed.length,
    failedRows: failed.map((f) => ({
      symbol: f.row.symbol,
      side: f.row.side,
      qty: f.row.qty,
      rowId: f.row.id,
      error: f.error ?? null,
    })),
  });

  return {
    attempted: results.length,
    succeeded: results.length - failed.length,
    failed,
  };
}

/** Operator-facing summary, or null when every row was sent. */
export function describeFlattenFailures(summary: FlattenSummary): string | null {
  if (summary.failed.length === 0) return null;

  const lines = summary.failed.map(
    (f) =>
      `• ${f.row.side === 'long' ? 'SELL' : 'COVER'} ${f.row.qty} ${f.row.symbol} — ${
        f.error ?? 'unknown error'
      }`,
  );

  return [
    `Flatten sent ${summary.succeeded} of ${summary.attempted} exits.`,
    '',
    `${summary.failed.length} position(s) are STILL OPEN and were not sent:`,
    ...lines,
    '',
    'Close these in the Alpaca UI.',
  ].join('\n');
}
