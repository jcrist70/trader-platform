/**
 * Trade-sign classifiers. Copied from TRADER-v01 DualVol (Lee–Ready 1991).
 * Never invent a side. Unusable quote or mid-print with no tick → null (skip).
 *
 * Quote lag: TRADER uses last usable NBBO at-or-before the print (no 5s delay).
 * The 1991 paper lagged 5s for specialist books that printed quotes ahead of
 * trades; modern SIP millisecond stamps do not get that lag here, so this
 * matches the DualVol already in TRADER.
 */

export type TradeSide = "buy" | "sell";

export interface NbboQuote {
  tMs: number;
  bid: number;
  ask: number;
}

export function quoteIsUsable(q: NbboQuote | null | undefined): q is NbboQuote {
  if (!q) return false;
  return (
    Number.isFinite(q.tMs) &&
    q.tMs > 0 &&
    q.bid > 0 &&
    q.ask > 0 &&
    q.ask >= q.bid
  );
}

/**
 * Lee–Ready quote rule. Mid-print uses `tickSide`. Returns null when the quote
 * is unusable or the mid-print has no prior tick — caller must skip, not guess.
 */
export function leeReadySide(
  price: number,
  quote: NbboQuote | null | undefined,
  tickSide: TradeSide | null,
): TradeSide | null {
  if (!(price > 0) || !Number.isFinite(price)) return null;
  if (!quoteIsUsable(quote)) return null;
  const mid = (quote.bid + quote.ask) / 2;
  if (price > mid + 1e-9) return "buy";
  if (price < mid - 1e-9) return "sell";
  return tickSide;
}

export function tickRuleSide(
  price: number,
  priorPrice: number | null,
  lastSide: TradeSide,
): TradeSide {
  if (!(price > 0) || !Number.isFinite(price)) return lastSide;
  if (priorPrice == null || !Number.isFinite(priorPrice)) return lastSide;
  if (price > priorPrice) return "buy";
  if (price < priorPrice) return "sell";
  return lastSide;
}

/**
 * Last usable NBBO with tMs <= tradeMs. Quotes must be sorted ascending.
 * Two-pointer: pass `cursor` from the previous trade.
 */
export function quoteAtOrBefore(
  quotes: readonly NbboQuote[],
  tradeMs: number,
  cursor: { i: number },
): NbboQuote | null {
  while (cursor.i < quotes.length && quotes[cursor.i]!.tMs <= tradeMs) {
    cursor.i += 1;
  }
  const idx = cursor.i - 1;
  if (idx < 0) return null;
  const q = quotes[idx]!;
  return quoteIsUsable(q) ? q : null;
}
