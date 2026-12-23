/**
 * Fill (entry) price lines — one thin horizontal line per OPEN ledger leg.
 *
 * Desk convention (tradeTutor / Jason):
 *   LONG  → light blue
 *   SHORT → orange
 *
 * Prices come from the ledger row's filled average (`fillPrice`) only.
 * Nothing here synthesizes, rounds, or estimates a price: if the row has no
 * positive fill price it produces no line.
 */
import type { LedgerRow, Side } from '../../shared/types';

/** Thin solid line colors. Distinct from ema20 (#87ceeb, dashed). */
export const FILL_LINE_COLOR: Record<Side, string> = {
  long: '#7fd4ff',
  short: '#ff9f43',
};

export interface FillLineSpec {
  /** Ledger row id — stable key used to diff create/remove on the chart */
  id: string;
  side: Side;
  /** Filled average entry price from the ledger row */
  price: number;
  qty: number;
}

/** Pane label next to the line (price itself is shown on the axis label). */
export function fillLineTitle(side: Side, qty: number): string {
  return `${side === 'long' ? 'LONG' : 'SHORT'} ${qty}`;
}

/**
 * Open legs for the charted symbol, in ledger order (one line per fill).
 * Closed rows are excluded — the line disappears when the leg is flat.
 */
export function fillLinesFromLedger(
  rows: readonly LedgerRow[],
  symbol: string,
): FillLineSpec[] {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return [];
  const out: FillLineSpec[] = [];
  for (const r of rows) {
    if (r.status !== 'open') continue;
    if (r.symbol.trim().toUpperCase() !== sym) continue;
    if (r.fillPrice == null || !Number.isFinite(r.fillPrice) || !(r.fillPrice > 0)) {
      continue;
    }
    out.push({ id: r.id, side: r.side, price: r.fillPrice, qty: r.qty });
  }
  return out;
}

/** Stable signature so chart sync runs on real changes, not every render. */
export function fillLinesSignature(specs: readonly FillLineSpec[]): string {
  return specs.map((s) => `${s.id}:${s.side}:${s.price}:${s.qty}`).join('|');
}
