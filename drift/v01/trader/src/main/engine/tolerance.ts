import type { Side } from '../../shared/types';

/**
 * Price comparison epsilon.
 *
 * This is required, not cosmetic. `entry + tol` is not exact in binary floating
 * point, so a price exactly one tick from the bound compares as beyond it for a
 * measurable share of the price grid: swept across every cent from $1.00 to
 * $30.00, the naive comparison reports a breach for 288 of 2901 prices that are
 * exactly one tick away. With this epsilon it reports zero, while a genuine
 * two-tick move still breaches.
 */
export const PRICE_EPSILON = 1e-9;

/**
 * Alpaca's minimum price increment: $0.01 at or above $1, $0.0001 below.
 * Mirrors `formatLimitPrice` in broker/rest.ts — the two must agree, or the
 * engine will price to a precision the broker rejects.
 */
export function tickSizeFor(price: number): number {
  return price >= 1 ? 0.01 : 0.0001;
}

/**
 * Tolerance actually enforced. A tol finer than one tick cannot be respected by
 * a venue that only quotes in ticks, so the first adverse tick is a guaranteed
 * breach: with DEFAULT_TOL=0.005 on 2026-08-06, 57 of 87 entry limit orders were
 * cancelled before filling and 53 of those never filled a single share.
 */
export function effectiveTolFor(requestedTol: number, price: number): number {
  return Math.max(requestedTol, tickSizeFor(price));
}

/**
 * The worst price an entry may fill at.
 *
 * `tol` bounds the ADVERSE side only. A favorable move is unbounded — a better
 * price than the click is always taken — so this is a ceiling for a long and a
 * floor for a short, never a symmetric band.
 */
export function entryBound(
  side: Side,
  clickBid: number,
  clickAsk: number,
  effectiveTol: number,
): number {
  return side === 'long' ? clickAsk + effectiveTol : clickBid - effectiveTol;
}

/** True when the touch is worse than the bound by more than rounding noise. */
export function isBeyondBound(
  side: Side,
  touch: number,
  bound: number,
): boolean {
  return side === 'long'
    ? touch > bound + PRICE_EPSILON
    : touch < bound - PRICE_EPSILON;
}

/**
 * True when a resting entry order has drifted past its tolerance and should be
 * cancelled. Long orders are judged on the ask (what a buy pays), shorts on the
 * bid (what a sell receives).
 */
export function isTolBreached(params: {
  side: Side;
  entry: number;
  tol: number;
  bid: number;
  ask: number;
}): boolean {
  return params.side === 'long'
    ? params.ask > params.entry + params.tol + PRICE_EPSILON
    : params.bid < params.entry - params.tol - PRICE_EPSILON;
}

/**
 * True when a limit order can execute immediately against the current book.
 * A buy must be willing to pay the ask; a sell must accept the bid. A limit
 * that is not marketable rests (TIF `day`) or is killed outright (TIF `fok`).
 */
export function isMarketable(params: {
  brokerSide: 'buy' | 'sell';
  limitPrice: number;
  bid: number;
  ask: number;
}): boolean {
  return params.brokerSide === 'buy'
    ? params.limitPrice + PRICE_EPSILON >= params.ask
    : params.limitPrice - PRICE_EPSILON <= params.bid;
}
