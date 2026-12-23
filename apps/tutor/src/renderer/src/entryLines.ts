/**
 * Entry price lines — one thin horizontal line per OPEN ledger leg.
 *
 * Desk convention (Jason):
 *   LONG  → light blue
 *   SHORT → orange
 *
 * Prices come from the ledger row's filled average (`entryAvg`) only. Nothing
 * here synthesizes, rounds, or estimates a price: if the row has no positive
 * fill price it produces no line.
 */
import type { LedgerRow, Side } from "@tt/shared";

/** Thin solid line colors. Deliberately distinct from ema20 (#87ceeb, dashed). */
export const ENTRY_LINE_COLOR: Record<Side, string> = {
  long: "#7fd4ff",
  short: "#ff9f43",
};

export interface EntryLineSpec {
  /** Ledger row id — stable key used to diff create/remove on the chart */
  id: string;
  side: Side;
  /** Filled average entry price from the ledger row */
  price: number;
  qty: number;
}

/** Pane label next to the line (price itself is shown on the axis label). */
export function entryLineTitle(side: Side, qty: number): string {
  return `${side === "long" ? "LONG" : "SHORT"} ${qty}`;
}

/**
 * Open legs for the charted symbol, in ledger order (one line per FIRE).
 * Closed rows are excluded — the line disappears when the leg is flat.
 */
export function entryLinesFromLedger(
  rows: readonly LedgerRow[],
  symbol: string,
): EntryLineSpec[] {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return [];
  const out: EntryLineSpec[] = [];
  for (const r of rows) {
    if (r.status !== "open") continue;
    if (r.symbol.trim().toUpperCase() !== sym) continue;
    if (!Number.isFinite(r.entryAvg) || !(r.entryAvg > 0)) continue;
    out.push({ id: r.id, side: r.side, price: r.entryAvg, qty: r.qty });
  }
  return out;
}

/** Stable signature so chart sync runs on real changes, not every render. */
export function entryLinesSignature(specs: readonly EntryLineSpec[]): string {
  return specs.map((s) => `${s.id}:${s.side}:${s.price}:${s.qty}`).join("|");
}
