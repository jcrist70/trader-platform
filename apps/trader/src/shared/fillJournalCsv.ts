import type { FillJournalEntry } from './types';

/**
 * CSV for the append-only fill journal.
 *
 * Purpose: get the per-execution history out of the app and into a spreadsheet,
 * because the ledger cannot answer these questions after a sync — it aggregates
 * today's closed rows per symbol+side and overwrites `clickPrice` with the fill
 * price. `edgeCents` in particular exists nowhere else, and it is the column
 * that decides whether smart entry and tol are worth running.
 *
 * ISO timestamps are included alongside the raw epoch so the file is readable
 * without a formula, and sortable without a parse.
 */

const COLUMNS = [
  'ts_iso',
  'ts_epoch_ms',
  'kind',
  'outcome',
  'symbol',
  'side',
  'order_qty',
  'filled_qty',
  'partial',
  'click_price',
  'fill_price',
  'edge_cents',
  'exit_price',
  'pl',
  'broker_order_id',
  'client_order_id',
  'ledger_row_id',
  'allow_partial_fill',
  'error',
] as const;

/**
 * RFC 4180 quoting.
 *
 * Broker error text is free-form and has already been observed to contain
 * commas — `insufficient qty available for order (requested: 1000, available:
 * 595)` — so unquoted output would silently shift every column after it.
 */
function cell(value: string | number | boolean | null): string {
  if (value === null) return '';
  const s = String(value);
  if (!/[",\r\n]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

function row(e: FillJournalEntry): string {
  return [
    cell(new Date(e.ts).toISOString()),
    cell(e.ts),
    cell(e.kind),
    cell(e.outcome),
    cell(e.symbol),
    cell(e.side),
    cell(e.orderQty),
    cell(e.filledQty),
    cell(e.partial),
    cell(e.clickPrice),
    cell(e.fillPrice),
    cell(e.edgeCents),
    cell(e.exitPrice),
    cell(e.pl),
    cell(e.brokerOrderId),
    cell(e.clientOrderId),
    cell(e.ledgerRowId),
    cell(e.allowPartialFill),
    cell(e.error),
  ].join(',');
}

/** Header row is always present, so an empty journal still exports a valid file. */
export function buildFillJournalCsv(entries: FillJournalEntry[]): string {
  return [COLUMNS.join(','), ...entries.map(row)].join('\r\n') + '\r\n';
}

export const FILL_JOURNAL_CSV_COLUMNS = COLUMNS;
