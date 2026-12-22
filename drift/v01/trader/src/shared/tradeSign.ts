/**
 * Trade-sign classifiers. Never invent a side.
 *
 * - Tick rule: price vs prior print (existing DualVol).
 * - Lee–Ready (1991): quote rule vs NBBO mid; tick rule only at the mid.
 * - Aggressor: only if the feed sent a taker/side field (SIP stocks do not).
 */

export type TradeSide = 'buy' | 'sell';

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
 * Lee–Ready quote rule. Mid-print uses `tickSide` (the tick test). Returns
 * null when the quote is unusable or the mid-print has no prior tick —
 * caller must skip the print, not guess.
 */
export function leeReadySide(
  price: number,
  quote: NbboQuote | null | undefined,
  tickSide: TradeSide | null,
): TradeSide | null {
  if (!(price > 0) || !Number.isFinite(price)) return null;
  if (!quoteIsUsable(quote)) return null;
  const mid = (quote.bid + quote.ask) / 2;
  if (price > mid + 1e-9) return 'buy';
  if (price < mid - 1e-9) return 'sell';
  return tickSide;
}

/**
 * Exchange/taker aggressor from a feed field only.
 * Alpaca SIP stock trades have no such field — returns undefined.
 * Crypto `tks` B/S is accepted when present.
 */
export function parseFeedAggressor(raw: unknown): TradeSide | undefined {
  if (raw == null) return undefined;
  const s = String(raw).trim().toLowerCase();
  if (s === '' || s === '-' || s === 'none' || s === 'unknown' || s === 'n') {
    return undefined;
  }
  if (s === 'b' || s === 'buy' || s === 'buyer') return 'buy';
  if (s === 's' || s === 'sell' || s === 'seller') return 'sell';
  console.warn('[tradeSign] unrecognized aggressor token — ignored, not guessed', {
    raw: String(raw).slice(0, 32),
  });
  return undefined;
}

/** Advance tick-rule side from this print vs prior price. */
export function tickRuleSide(
  price: number,
  priorPrice: number | null,
  lastSide: TradeSide,
): TradeSide {
  if (!(price > 0) || !Number.isFinite(price)) return lastSide;
  if (priorPrice == null || !Number.isFinite(priorPrice)) return lastSide;
  if (price > priorPrice) return 'buy';
  if (price < priorPrice) return 'sell';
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
  while (
    cursor.i < quotes.length &&
    quotes[cursor.i]!.tMs <= tradeMs
  ) {
    cursor.i += 1;
  }
  const idx = cursor.i - 1;
  if (idx < 0) return null;
  const q = quotes[idx]!;
  return quoteIsUsable(q) ? q : null;
}
