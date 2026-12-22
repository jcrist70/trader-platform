import type { Quote, Side } from "@ta/shared";

export interface QuoteSource {
  getFreshQuote(symbol: string): Promise<Quote>;
  subscribeQuotes(symbol: string, cb: (q: Quote) => void): () => void;
}

export type BrokerOrderStatus =
  | "new"
  | "accepted"
  | "partially_filled"
  | "filled"
  | "canceled"
  | "expired"
  | "rejected";

export interface BrokerOrderSnapshot {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  filledQty: number;
  filledAvgPrice: number | null;
  status: BrokerOrderStatus;
  limitPrice?: number;
}

export interface EntrySubmit {
  symbol: string;
  qty: number;
  side: Side;
  limitPrice: number;
  allowPartialFill: boolean;
  clickPrice: number;
  tol: number;
  quote: Quote;
}

export interface ExitSubmit {
  symbol: string;
  qty: number;
  side: Side;
  /** broker buy/sell */
  brokerSide: "buy" | "sell";
  rowId: string;
  /** Touch mark at submit (bid for long exit / ask for short exit) */
  markPrice: number;
}

export interface CancelResult {
  ok: boolean;
  orderId: string;
  status?: BrokerOrderStatus;
  filledQty?: number;
  filledAvgPrice?: number | null;
  error?: string;
}

export interface OrderUpdate {
  orderId: string;
  event: string;
  symbol: string;
  side: string;
  filledAvgPrice: number | null;
  filledQty: number;
  status: BrokerOrderStatus | string;
}

export interface OrderSink {
  submitEntry(req: EntrySubmit): Promise<BrokerOrderSnapshot>;
  submitExit(req: ExitSubmit): Promise<BrokerOrderSnapshot>;
  cancel(orderId: string): Promise<CancelResult>;
  getOrder(orderId: string): Promise<BrokerOrderSnapshot>;
  subscribeOrderUpdates(cb: (u: OrderUpdate) => void): () => void;
}

export interface SessionClock {
  isSessionOpen(): Promise<boolean>;
}

export interface StructuredLog {
  event(name: string, payload: Record<string, unknown>): void;
}

export interface LedgerPort {
  createFromFill(input: {
    symbol: string;
    side: Side;
    qty: number;
    entryAvg: number;
    quoteSource?: Quote["quoteSource"];
    spread?: number;
    openedAtMs?: number;
  }): { id: string };
  closeFromFill(input: {
    rowId: string;
    qty: number;
    exitAvg: number;
    closedAtMs?: number;
  }): void;
  listOpen(): Array<{
    id: string;
    symbol: string;
    side: Side;
    qty: number;
    entryAvg: number;
    status: "open" | "closed";
  }>;
  get(rowId: string): {
    id: string;
    symbol: string;
    side: Side;
    qty: number;
    entryAvg: number;
    status: "open" | "closed";
  } | null;
}
