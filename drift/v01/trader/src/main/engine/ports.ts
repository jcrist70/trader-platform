import type {
  AlpacaOrder,
  AlpacaPosition,
  CancelOrderResult,
  SubmitMarketOrderParams,
  SubmitOrderParams,
  SubmitProtectiveEntryParams,
  SubmitProtectiveExitParams,
  SubmitProtectiveOcoExitParams,
} from '../broker/rest';
import type { TradeUpdateHandler } from '../broker/ws';
import type {
  FillJournalAppendInput,
  FillJournalEntry,
  LedgerRow,
  Notification,
  OrderStateEvent,
  ProtectiveLevels,
  Quote,
  Side,
} from '../../shared/types';

/** Everything the engine pushes at the renderer. */
export interface Emitters {
  notify: (n: Notification) => void;
  orderState: (e: OrderStateEvent) => void;
  ledgerChanged: () => void;
}

/** Extra renderer surface used ONLY by the parallel protective path. */
export interface BracketEmitters extends Emitters {
  protectiveLevels: (levels: ProtectiveLevels | null) => void;
}

/**
 * The engine's view of its collaborators.
 *
 * These exist so the order paths can be executed without a broker, a socket, or
 * SQLite. `AlpacaRest`, `AlpacaClock`, `AlpacaWs` and `LedgerStore` each satisfy
 * the matching port structurally, so production wiring is unchanged — but a
 * class with private fields cannot be stood in for by a test double, which is
 * why the engine depends on the port and not on the class.
 *
 * Keep these to exactly what the engine calls. A port that grows to mirror the
 * whole class stops being a seam.
 */

export interface BrokerPort {
  submitOrder(params: SubmitOrderParams): Promise<AlpacaOrder>;
  submitMarketOrder(params: SubmitMarketOrderParams): Promise<AlpacaOrder>;
  cancelOrder(orderId: string): Promise<CancelOrderResult>;
  getOrder(orderId: string): Promise<AlpacaOrder>;
  getOrderByClientOrderId(clientOrderId: string): Promise<AlpacaOrder | null>;
  getLatestQuote(
    symbol: string,
  ): Promise<{ bid: number; ask: number; tsMs: number }>;
  /**
   * Broker truth for what is actually held. The exit path reads this so an exit
   * can never cross through flat and open the opposite position — see
   * RECOVER-100126.md, where a second cover for an already-flat short opened a
   * long 1000 instead of closing anything.
   */
  getPositions(): Promise<AlpacaPosition[]>;
}

/** Extra broker surface used ONLY by BracketOrderEngine (parallel path). */
export interface ProtectiveBrokerPort extends BrokerPort {
  submitProtectiveEntryOrder(
    params: SubmitProtectiveEntryParams,
  ): Promise<AlpacaOrder>;
  submitProtectiveExitOrder(
    params: SubmitProtectiveExitParams,
  ): Promise<AlpacaOrder>;
  submitProtectiveOcoExitOrder(
    params: SubmitProtectiveOcoExitParams,
  ): Promise<AlpacaOrder>;
  listOpenOrders(symbol: string): Promise<AlpacaOrder[]>;
  getOrderNested(orderId: string): Promise<AlpacaOrder>;
}

export interface ClockPort {
  isRegularOpen(): Promise<boolean>;
}

export interface QuoteStreamPort {
  onQuote(handler: (q: Quote) => void): () => void;
  onTradeUpdate(handler: TradeUpdateHandler): () => void;
  /** Age of the newest accepted quote, or null if none has arrived yet. */
  getQuoteAgeMs(): number | null;
}

export interface LedgerPort {
  get(id: string): LedgerRow | null;
  createFromFill(params: {
    symbol: string;
    side: Side;
    qty: number;
    clickPrice: number;
    fillPrice: number;
    brokerOrderId: string;
  }): LedgerRow;
  closeFromFill(params: {
    rowId: string;
    exitPrice: number;
    brokerOrderId: string;
  }): LedgerRow;
  closePartialFromFill(params: {
    rowId: string;
    exitQty: number;
    exitPrice: number;
    brokerOrderId: string;
  }): LedgerRow;
}

/**
 * Append-only execution log. Intentionally write-only from the engine's side —
 * the engine has no reason to read it back, and no way to alter what it wrote.
 */
export interface FillJournalPort {
  append(entry: FillJournalAppendInput): FillJournalEntry;
}
