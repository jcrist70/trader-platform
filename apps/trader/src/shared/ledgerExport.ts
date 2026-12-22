import type { LedgerRow, RowStatus, Side } from './types';

export interface LedgerExportPayload {
  version: 1;
  exportedAt: number;
  rows: LedgerRow[];
}

export function buildLedgerExportPayload(rows: LedgerRow[]): LedgerExportPayload {
  return {
    version: 1,
    exportedAt: Date.now(),
    rows,
  };
}

function isSide(value: unknown): value is Side {
  return value === 'long' || value === 'short';
}

function isRowStatus(value: unknown): value is RowStatus {
  return value === 'open' || value === 'closed';
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || typeof value === 'number';
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isLedgerRow(value: unknown): value is LedgerRow {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === 'string' &&
    typeof row.symbol === 'string' &&
    isSide(row.side) &&
    typeof row.qty === 'number' &&
    typeof row.clickPrice === 'number' &&
    isNullableNumber(row.fillPrice) &&
    isNullableNumber(row.exitPrice) &&
    isRowStatus(row.status) &&
    isNullableNumber(row.pl) &&
    isNullableString(row.brokerOrderId) &&
    typeof row.createdAt === 'number' &&
    typeof row.updatedAt === 'number' &&
    typeof row.manual === 'boolean'
  );
}

export function parseLedgerExport(data: unknown): LedgerRow[] | null {
  if (!data || typeof data !== 'object') return null;
  const payload = data as Record<string, unknown>;

  if (payload.version === 1 && Array.isArray(payload.rows)) {
    if (!payload.rows.every(isLedgerRow)) return null;
    return payload.rows.map((row) => ({
      ...row,
      symbol: row.symbol.toUpperCase(),
    }));
  }

  if (Array.isArray(data) && data.every(isLedgerRow)) {
    return data.map((row) => ({
      ...row,
      symbol: row.symbol.toUpperCase(),
    }));
  }

  return null;
}
