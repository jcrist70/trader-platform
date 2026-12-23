import { computeOpenPl, type LedgerRow, type Quote } from './types';

export type SymbolOpenPlSummary = {
  hasOpen: boolean;
  openPl: number | null;
};

/** Open ledger rows for one symbol; mark must match symbol (mid NBBO). */
export function sumOpenPlForSymbol(
  rows: LedgerRow[],
  symbol: string,
  quote: Quote | null | undefined,
): SymbolOpenPlSummary {
  const sym = symbol.toUpperCase();
  const openRows = rows.filter(
    (r) =>
      r.status === 'open' &&
      r.symbol.toUpperCase() === sym &&
      r.fillPrice != null &&
      r.qty > 0,
  );
  if (openRows.length === 0) return { hasOpen: false, openPl: null };
  if (!quote || quote.symbol.toUpperCase() !== sym) {
    return { hasOpen: true, openPl: null };
  }
  const mark = (quote.bid + quote.ask) / 2;
  if (!(mark > 0) || !Number.isFinite(mark)) {
    return { hasOpen: true, openPl: null };
  }
  let openPl = 0;
  for (const row of openRows) {
    openPl += computeOpenPl(row.side, row.fillPrice!, mark, row.qty);
  }
  return { hasOpen: true, openPl };
}

export type SymbolFavOpenTone = 'profit' | 'loss';

export function symbolFavOpenTone(
  summary: SymbolOpenPlSummary,
): SymbolFavOpenTone | null {
  if (!summary.hasOpen || summary.openPl == null) return null;
  return summary.openPl >= 0 ? 'profit' : 'loss';
}
