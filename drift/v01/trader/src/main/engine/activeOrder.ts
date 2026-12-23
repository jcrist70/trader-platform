import type { OrderRequest, Side } from '../../shared/types';

/** A broker order this process is responsible for finishing. */
export interface ActiveOrder {
  orderId: string;
  symbol: string;
  side: Side;
  /**
   * Reference price at request time: the click for entries, the live mark for
   * exits. Never null — an order is not submitted without a live price.
   */
  entry: number;
  tol: number;
  clickPrice: number;
  qty: number;
  kind: 'entry' | 'exit';
  rowId?: string;
  /**
   * Post-fill SL/TP flatten: every open fill this exit must close, not just
   * `rowId` (the last/primary row). Omitted on single-fill and entry legs.
   */
  flattenRowIds?: string[];
  filledQty: number;
  filledAvgPrice: number | null;
  ledgerRecorded: boolean;
  allowPartialFill: boolean;
  /** grokFix1 Phase 2: one cancel attempt at a time. */
  cancelInFlight: boolean;
  /** grokFix1 Phase 2: do not re-fire cancel until this epoch ms. */
  cancelBackoffUntil: number;
  /** Finding 6: idempotency key sent with the submit body. */
  clientOrderId: string;
  /** Finding 7: epoch ms when this order was registered — sweep age gate. */
  createdAtMs: number;
  /**
   * Finding 11: single-flight finalize latch. Set SYNCHRONOUSLY on entry to a
   * finalize path, before any await, so two entrants (submit snapshot + WS
   * event, or cancel-sync + WS event) cannot both cross an await and both
   * write a ledger row. `ledgerRecorded` alone is too late — it is only set
   * after the write.
   */
  finalizing: boolean;
  /** Parallel protective path only — which Alpaca child this exit is. */
  protectiveKind?: 'stop' | 'takeProfit';
  /** Absolute trigger (stop) or limit (TP) from the resolved bracket, not UI deltas. */
  triggerPrice?: number;
  /**
   * 1¢ advantage: first rest at improved limit, cancel and re-submit at touch
   * when `advantageTimeoutMs` elapses with zero fill.
   */
  advantagePhase?: 'improved' | 'fallback';
  advantageFallbackLimit?: number;
  advantageTimeoutMs?: number;
  advantageEntryContext?: {
    req: OrderRequest;
    side: Side;
    effectiveTol: number;
  };
  advantageExitContext?: {
    rowId: string;
    action: 'sell' | 'cover';
    brokerSide: 'buy' | 'sell';
  };
}

/** Passed to OrderEngine when an improved-price rest times out unfilled. */
export interface AdvantageFallbackSnapshot {
  symbol: string;
  side: Side;
  qty: number;
  fallbackLimit: number;
  advantageEntryContext?: ActiveOrder['advantageEntryContext'];
  advantageExitContext?: ActiveOrder['advantageExitContext'];
}

export interface TradeUpdate {
  orderId: string;
  event: string;
  symbol: string;
  side: string;
  filledAvgPrice: number | null;
  filledQty: number;
  status: string;
}

/** Broker statuses that mean the order will never change again. */
export const TERMINAL_ORDER_STATUSES = new Set([
  'filled',
  'canceled',
  'expired',
  'rejected',
  'done_for_day',
]);

/**
 * Finding 10: a late or replayed event must never shrink a fill we already know
 * about. `Math.max` is the invariant — filled quantity only ever grows.
 */
export function applyFillSnapshot(
  active: ActiveOrder,
  update: TradeUpdate,
): void {
  if (update.filledQty > 0) {
    active.filledQty = Math.max(active.filledQty, update.filledQty);
    if (update.filledAvgPrice != null) {
      active.filledAvgPrice = update.filledAvgPrice;
    }
  }
}
