/**
 * Original export columns. New analysis fields are **appended** so positional
 * readers of the first 11 columns keep working.
 */
export const LEDGER_CSV_BASE_COLUMNS = [
  "id",
  "status",
  "side",
  "qty",
  "entryAvg",
  "exitAvg",
  "realizedPl",
  "quoteSource",
  "spread",
  "openedAtMs",
  "closedAtMs",
] as const;

export const LEDGER_CSV_ANALYSIS_COLUMNS = [
  "symbol",
  "entryBarTimeMs",
  "exitBarTimeMs",
  "sessionDate",
  "speed",
  "intraTicks",
  "mode",
] as const;

/** Per-row tags. Appended after analysis so earlier CSV column positions stay valid. */
export const LEDGER_CSV_TAG_COLUMNS = [
  "urgency",
  "against",
  "lockoutActive",
  "lockoutOverride",
] as const;

export const LEDGER_CSV_COLUMNS = [
  ...LEDGER_CSV_BASE_COLUMNS,
  ...LEDGER_CSV_ANALYSIS_COLUMNS,
  ...LEDGER_CSV_TAG_COLUMNS,
] as const;

export type LedgerCsvColumn = (typeof LEDGER_CSV_COLUMNS)[number];

/** Minimal row shape for CSV — avoids importing LedgerRow (circular with index). */
export type LedgerCsvRow = {
  id: string;
  status: string;
  side: string;
  qty: number;
  entryAvg: number;
  exitAvg?: number;
  realizedPl?: number;
  quoteSource?: string;
  spread?: number;
  openedAtMs: number;
  closedAtMs?: number;
  symbol?: string;
  entryBarTimeMs?: number;
  exitBarTimeMs?: number;
  sessionDate?: string;
  speed?: number;
  intraTicks?: number;
  mode?: string;
  urgency?: string;
  against?: boolean;
  lockoutActive?: boolean;
  lockoutOverride?: boolean;
};

function csvCell(value: unknown): string {
  if (value == null || value === "") return "";
  return String(value);
}

function cellForColumn(row: LedgerCsvRow, col: LedgerCsvColumn): string {
  switch (col) {
    case "id":
      return csvCell(row.id);
    case "status":
      return csvCell(row.status);
    case "side":
      return csvCell(row.side);
    case "qty":
      return csvCell(row.qty);
    case "entryAvg":
      return csvCell(row.entryAvg);
    case "exitAvg":
      return csvCell(row.exitAvg);
    case "realizedPl":
      return csvCell(row.realizedPl);
    case "quoteSource":
      return csvCell(row.quoteSource);
    case "spread":
      return csvCell(row.spread);
    case "openedAtMs":
      return csvCell(row.openedAtMs);
    case "closedAtMs":
      return csvCell(row.closedAtMs);
    case "symbol":
      return csvCell(row.symbol);
    case "entryBarTimeMs":
      return csvCell(row.entryBarTimeMs);
    case "exitBarTimeMs":
      return csvCell(row.exitBarTimeMs);
    case "sessionDate":
      return csvCell(row.sessionDate);
    case "speed":
      return csvCell(row.speed);
    case "intraTicks":
      return csvCell(row.intraTicks);
    case "mode":
      return csvCell(row.mode);
    case "urgency":
      return csvCell(row.urgency);
    case "against":
      return row.against == null ? "" : row.against ? "true" : "false";
    case "lockoutActive":
      return row.lockoutActive == null ? "" : row.lockoutActive ? "true" : "false";
    case "lockoutOverride":
      return row.lockoutOverride == null ? "" : row.lockoutOverride ? "true" : "false";
    default: {
      const _never: never = col;
      return csvCell(_never);
    }
  }
}

/** Empty cell for missing analysis fields — never 0 / never invented. */
export function formatLedgerCsv(rows: readonly LedgerCsvRow[]): string {
  const lines = [
    LEDGER_CSV_COLUMNS.join(","),
    ...rows.map((row) => LEDGER_CSV_COLUMNS.map((col) => cellForColumn(row, col)).join(",")),
  ];
  return lines.join("\n");
}
