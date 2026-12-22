import type { LedgerCloseFromFillInput, LedgerCreateFromFillInput, Quote, Side } from "@tt/shared";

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

/** Extra broker surface used ONLY by BracketFillEngine (parallel path). */
export interface ProtectiveEntrySubmit extends EntrySubmit {
  orderClass: "bracket" | "oto";
  /** Absolute stop trigger; omit when SL disabled (oto TP-only). */
  stopPrice?: number;
  /** Absolute take-profit limit; omit when TP disabled (oto SL-only). */
  takeProfitLimit?: number;
}

export interface ProtectiveSubmitResult {
  parent: BrokerOrderSnapshot;
  legs: BrokerOrderSnapshot[];
}

/** Post-fill OCO/OTO analog — legs only, no new entry. BracketFillEngine only. */
export interface ProtectiveExitSubmit {
  symbol: string;
  qty: number;
  side: Side;
  rowId: string;
  stopPrice?: number;
  takeProfitLimit?: number;
  /** Already-armed leg ids on this row so OCO sibling lists stay complete. */
  existingSiblingIds?: string[];
}

export interface ProtectiveOrderSink extends OrderSink {
  submitProtectiveEntry(req: ProtectiveEntrySubmit): Promise<ProtectiveSubmitResult>;
  /** Historic analog of a child stop/TP fill — never used by FillEngineCore. */
  fillProtectiveLeg(legId: string, fillPrice: number): Promise<BrokerOrderSnapshot>;
  /** Arm stop/TP on an already-open ledger row — never used by FillEngineCore. */
  submitProtectiveExits(req: ProtectiveExitSubmit): Promise<BrokerOrderSnapshot[]>;
}

export interface SessionClock {
  isSessionOpen(): Promise<boolean>;
}

export interface StructuredLog {
  event(name: string, payload: Record<string, unknown>): void;
}

export interface LedgerPort {
  createFromFill(input: LedgerCreateFromFillInput): { id: string };
  closeFromFill(input: LedgerCloseFromFillInput): void;
  listOpen(): Array<{
    id: string;
    symbol: string;
    side: Side;
    qty: number;
    entryAvg: number;
    status: "open" | "closed";
    brokerOrderId?: string;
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
