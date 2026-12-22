import { randomUUID } from "node:crypto";
import type {
  Notification,
  OrderRequest,
  OrderStateEvent,
  Quote,
  Side,
} from "@ta/shared";
import type {
  LedgerPort,
  OrderSink,
  OrderUpdate,
  QuoteSource,
  SessionClock,
  StructuredLog,
} from "./ports.js";

type Emitters = {
  notify: (n: Notification) => void;
  orderState: (e: OrderStateEvent) => void;
  ledgerChanged: () => void;
};

interface ActiveOrder {
  orderId: string;
  symbol: string;
  side: Side;
  entry: number;
  tol: number;
  clickPrice: number;
  qty: number;
  kind: "entry" | "exit";
  rowId?: string;
  filledQty: number;
  filledAvgPrice: number | null;
  ledgerRecorded: boolean;
  allowPartialFill: boolean;
  cancelInFlight: boolean;
  cancelBackoffUntil: number;
  quoteSource?: Quote["quoteSource"];
  spread?: number;
}

function formatLimitPrice(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

/**
 * Shared order-to-fill state machine for Historic + Paper.
 * Adapters own I/O; this core owns lifecycle decisions (touch / Tol / FOK / partials).
 */
export class FillEngineCore {
  private active = new Map<string, ActiveOrder>();
  private quoteUnsub: (() => void) | null = null;
  private tradeUnsub: (() => void) | null = null;
  private watchedSymbol: string | null = null;
  /** Latest quote clock per symbol (sim/session ms in historic mode). */
  private lastQuoteAtMsBySymbol = new Map<string, number>();

  constructor(
    private readonly quotes: QuoteSource,
    private readonly orders: OrderSink,
    private readonly clock: SessionClock,
    private readonly ledger: LedgerPort,
    private readonly log: StructuredLog,
    private readonly emit: Emitters,
  ) {}

  private noteQuoteClock(q: Quote): void {
    if (q.atMs > 0 && Number.isFinite(q.atMs)) {
      this.lastQuoteAtMsBySymbol.set(q.symbol.toUpperCase(), q.atMs);
    }
  }

  private resolveFillAtMs(symbol: string): number {
    return this.lastQuoteAtMsBySymbol.get(symbol.toUpperCase()) ?? Date.now();
  }

  start(symbol?: string): void {
    this.stop();
    this.watchedSymbol = symbol?.toUpperCase() ?? null;
    if (this.watchedSymbol) {
      this.quoteUnsub = this.quotes.subscribeQuotes(this.watchedSymbol, (q) => {
        this.noteQuoteClock(q);
        this.checkTolForActiveOrders(q);
      });
    }
    this.tradeUnsub = this.orders.subscribeOrderUpdates((u) => this.onTradeUpdate(u));
    this.log.event("fill_engine.start", { symbol: this.watchedSymbol });
  }

  stop(): void {
    this.quoteUnsub?.();
    this.tradeUnsub?.();
    this.quoteUnsub = null;
    this.tradeUnsub = null;
  }

  setWatchedSymbol(symbol: string): void {
    const sym = symbol.toUpperCase();
    if (this.watchedSymbol === sym) return;
    this.quoteUnsub?.();
    this.watchedSymbol = sym;
    this.quoteUnsub = this.quotes.subscribeQuotes(sym, (q) => {
      this.noteQuoteClock(q);
      this.checkTolForActiveOrders(q);
    });
    this.log.event("fill_engine.watch_symbol", { symbol: sym });
  }

  async placeLong(req: OrderRequest): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    return this.placeEntry("long", req);
  }

  async placeShort(req: OrderRequest): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    return this.placeEntry("short", req);
  }

  async flatten(): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    const open = this.ledger.listOpen();
    if (open.length === 0) return { ok: false, error: "No open positions" };
    let last: { ok: boolean; orderId?: string; error?: string } = { ok: false, error: "No opens" };
    for (const row of open) {
      last =
        row.side === "long"
          ? await this.placeExit(row, "sell")
          : await this.placeExit(row, "cover");
      if (!last.ok) return last;
    }
    return last;
  }

  async cancelManual(orderId: string): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    const active = this.active.get(orderId);
    if (!active) return { ok: false, error: "Order is not active or already completed" };
    try {
      await this.cancelActiveOrder(orderId, active, "manual", "Canceled by user");
      return { ok: true, orderId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.event("fill_engine.cancel_manual_failed", { orderId, error: message });
      return { ok: false, error: message };
    }
  }

  private async placeEntry(
    side: Side,
    req: OrderRequest,
  ): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    try {
      if (!(await this.clock.isSessionOpen())) {
        return { ok: false, error: "Session closed — trading disabled" };
      }

      const symbol = req.symbol.toUpperCase();
      this.setWatchedSymbol(symbol);
      const quote = await this.quotes.getFreshQuote(symbol);
      this.noteQuoteClock(quote);
      const entry = side === "long" ? quote.ask : quote.bid;
      const limitPrice = entry;
      if (!(limitPrice > 0) || !Number.isFinite(limitPrice)) {
        return { ok: false, error: `Invalid limit price ${limitPrice}` };
      }

      const fillMode = req.allowPartialFill ? "partial_ok" : "full_only";
      const tif = req.allowPartialFill ? "day" : "fok";

      this.log.event("fill_engine.place_entry", {
        side,
        symbol,
        qty: req.qty,
        bid: quote.bid,
        ask: quote.ask,
        entry,
        tol: req.tol,
        limitPrice,
        fillMode,
        tif,
        feedLabel: quote.feedLabel,
        quoteSource: quote.quoteSource,
        spread: quote.spread,
        pricing: "touch_limit_tol_cancel_only",
      });

      this.emit.notify({
        id: randomUUID(),
        kind: "requested",
        message: `${side.toUpperCase()} ${req.qty} ${symbol} lim ${formatLimitPrice(limitPrice)} (touch) · ${fillMode}/${tif}`,
        ts: Date.now(),
      });

      this.emit.orderState({
        orderId: "pending",
        state: "requested",
        symbol,
        side,
        ts: Date.now(),
      });

      const order = await this.orders.submitEntry({
        symbol,
        qty: req.qty,
        side,
        limitPrice,
        allowPartialFill: req.allowPartialFill,
        clickPrice: entry,
        tol: req.tol,
        quote,
      });

      const submitFilledQty = order.filledQty;
      const submitFilledAvg = order.filledAvgPrice;

      const active: ActiveOrder = {
        orderId: order.id,
        symbol,
        side,
        entry,
        tol: req.tol,
        clickPrice: entry,
        qty: req.qty,
        kind: "entry",
        filledQty: submitFilledQty > 0 ? submitFilledQty : 0,
        filledAvgPrice: submitFilledAvg,
        ledgerRecorded: false,
        allowPartialFill: req.allowPartialFill,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        quoteSource: quote.quoteSource,
        spread: quote.spread,
      };
      this.active.set(order.id, active);

      this.emit.orderState({
        orderId: order.id,
        state: "submitted",
        symbol,
        side,
        filledQty: submitFilledQty,
        filledAvgPrice: submitFilledAvg,
        ts: Date.now(),
      });

      const submitUpdate: OrderUpdate = {
        orderId: order.id,
        event: "submit_snapshot",
        symbol,
        side: side === "long" ? "buy" : "sell",
        filledAvgPrice: submitFilledAvg,
        filledQty: submitFilledQty,
        status: order.status,
      };

      if (order.status === "filled") {
        void this.handleFilled(active, submitUpdate);
      } else if (order.status === "canceled" || order.status === "expired") {
        void this.handleCanceledOrExpired(active, submitUpdate);
      } else if (
        order.status === "partially_filled" &&
        !req.allowPartialFill &&
        submitFilledQty > 0 &&
        submitFilledQty < req.qty
      ) {
        void this.cancelActiveOrder(
          order.id,
          active,
          "full_only",
          "Full fill required — canceling partial remainder",
        ).catch((err) => {
          this.log.event("fill_engine.full_only_cancel_failed", {
            orderId: order.id,
            error: String(err),
          });
        });
      } else if (order.status === "rejected") {
        this.active.delete(order.id);
        this.emit.orderState({
          orderId: order.id,
          state: "rejected",
          symbol,
          side,
          message: "Broker rejected",
          ts: Date.now(),
        });
      }

      return { ok: true, orderId: order.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.event("fill_engine.place_entry_error", { error: message });
      this.emit.notify({ id: randomUUID(), kind: "error", message, ts: Date.now() });
      this.emit.orderState({
        orderId: "none",
        state: "fill_failed",
        symbol: req.symbol.toUpperCase(),
        side,
        message,
        ts: Date.now(),
      });
      return { ok: false, error: message };
    }
  }

  private async placeExit(
    row: NonNullable<ReturnType<LedgerPort["get"]>>,
    action: "cover" | "sell",
  ): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    try {
      if (!(await this.clock.isSessionOpen())) {
        return { ok: false, error: "Session closed — trading disabled" };
      }
      if (row.status !== "open") return { ok: false, error: "Row is not open" };

      const quote = await this.quotes.getFreshQuote(row.symbol);
      this.noteQuoteClock(quote);
      const brokerSide = row.side === "long" ? "sell" : "buy";
      const mark = row.side === "long" ? quote.bid : quote.ask;

      this.log.event("fill_engine.place_exit", {
        action,
        rowId: row.id,
        symbol: row.symbol,
        qty: row.qty,
        mark,
        brokerSide,
      });

      this.emit.notify({
        id: randomUUID(),
        kind: "requested",
        message: `${action.toUpperCase()} ${row.qty} ${row.symbol} @ market (~${mark.toFixed(2)})`,
        ts: Date.now(),
      });

      const order = await this.orders.submitExit({
        symbol: row.symbol,
        qty: row.qty,
        side: row.side,
        brokerSide,
        rowId: row.id,
        markPrice: mark,
      });

      this.active.set(order.id, {
        orderId: order.id,
        symbol: row.symbol,
        side: row.side,
        entry: mark,
        tol: 0,
        clickPrice: mark,
        qty: row.qty,
        kind: "exit",
        rowId: row.id,
        filledQty: order.filledQty,
        filledAvgPrice: order.filledAvgPrice,
        ledgerRecorded: false,
        allowPartialFill: false,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
      });

      this.emit.orderState({
        orderId: order.id,
        state: "submitted",
        symbol: row.symbol,
        side: row.side,
        ts: Date.now(),
      });

      if (order.status === "filled" || order.filledQty >= row.qty) {
        void this.handleFilled(this.active.get(order.id)!, {
          orderId: order.id,
          event: "submit_snapshot",
          symbol: row.symbol,
          side: brokerSide,
          filledAvgPrice: order.filledAvgPrice,
          filledQty: order.filledQty || row.qty,
          status: "filled",
        });
      }

      return { ok: true, orderId: order.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit.notify({ id: randomUUID(), kind: "error", message, ts: Date.now() });
      return { ok: false, error: message };
    }
  }

  private checkTolForActiveOrders(quote: Quote): void {
    const now = Date.now();
    for (const [orderId, active] of this.active) {
      if (quote.symbol !== active.symbol) continue;
      if (active.kind === "exit") continue;
      if (active.cancelInFlight) continue;
      if (active.cancelBackoffUntil > now) continue;

      const invalid =
        active.side === "long"
          ? quote.ask > active.entry + active.tol
          : quote.bid < active.entry - active.tol;

      if (invalid) {
        this.log.event("fill_engine.tol_breach", {
          orderId,
          side: active.side,
          entry: active.entry,
          tol: active.tol,
          bid: quote.bid,
          ask: quote.ask,
        });
        void this.cancelActiveOrder(
          orderId,
          active,
          "tol",
          "Price drifted past tolerance",
        ).catch((err) => {
          this.log.event("fill_engine.tol_cancel_failed", {
            orderId,
            error: String(err),
          });
        });
      }
    }
  }

  private async cancelActiveOrder(
    orderId: string,
    active: ActiveOrder,
    reason: "tol" | "manual" | "full_only",
    stateMessage: string,
  ): Promise<void> {
    if (!this.active.has(orderId)) return;
    if (active.cancelInFlight) {
      if (reason === "manual") throw new Error("Cancel already in progress for this order");
      return;
    }
    active.cancelInFlight = true;
    active.cancelBackoffUntil = Date.now() + 500;
    try {
      const result = await this.orders.cancel(orderId);
      this.log.event("fill_engine.cancel_result", {
        orderId,
        reason,
        ok: result.ok,
        status: result.status,
        filledQty: result.filledQty,
      });

      if (result.filledQty && result.filledQty > 0 && result.filledAvgPrice != null) {
        active.filledQty = result.filledQty;
        active.filledAvgPrice = result.filledAvgPrice;
        await this.recordLedgerForFills(active);
      }

      this.active.delete(orderId);
      this.emit.orderState({
        orderId,
        state: "canceled",
        symbol: active.symbol,
        side: active.side,
        message: stateMessage,
        filledQty: active.filledQty,
        filledAvgPrice: active.filledAvgPrice,
        ts: Date.now(),
      });
      this.emit.notify({
        id: randomUUID(),
        kind: "canceled",
        message: `${stateMessage} (${reason})`,
        ts: Date.now(),
      });
      this.emit.ledgerChanged();
    } finally {
      active.cancelInFlight = false;
    }
  }

  private onTradeUpdate(u: OrderUpdate): void {
    const active = this.active.get(u.orderId);
    if (!active) return;
    if (u.status === "filled" || u.event === "fill") {
      void this.handleFilled(active, u);
    } else if (u.status === "partially_filled") {
      active.filledQty = u.filledQty;
      active.filledAvgPrice = u.filledAvgPrice;
      this.emit.orderState({
        orderId: u.orderId,
        state: "partial",
        symbol: active.symbol,
        side: active.side,
        filledQty: u.filledQty,
        filledAvgPrice: u.filledAvgPrice,
        ts: Date.now(),
      });
    } else if (u.status === "canceled" || u.status === "expired") {
      void this.handleCanceledOrExpired(active, u);
    }
  }

  private async handleFilled(active: ActiveOrder, u: OrderUpdate): Promise<void> {
    active.filledQty = u.filledQty > 0 ? u.filledQty : active.qty;
    active.filledAvgPrice = u.filledAvgPrice ?? active.clickPrice;
    await this.recordLedgerForFills(active);
    this.active.delete(active.orderId);
    this.emit.orderState({
      orderId: active.orderId,
      state: "filled",
      symbol: active.symbol,
      side: active.side,
      filledQty: active.filledQty,
      filledAvgPrice: active.filledAvgPrice,
      ts: Date.now(),
    });
    this.emit.notify({
      id: randomUUID(),
      kind: "filled",
      message: `FILLED ${active.filledQty} ${active.symbol} @ ${active.filledAvgPrice?.toFixed(2)}`,
      ts: Date.now(),
    });
    this.emit.ledgerChanged();
    this.log.event("fill_engine.filled", {
      orderId: active.orderId,
      kind: active.kind,
      qty: active.filledQty,
      avg: active.filledAvgPrice,
      quoteSource: active.quoteSource,
      spread: active.spread,
    });
  }

  private async handleCanceledOrExpired(active: ActiveOrder, u: OrderUpdate): Promise<void> {
    if (u.filledQty > 0 && u.filledAvgPrice != null) {
      active.filledQty = u.filledQty;
      active.filledAvgPrice = u.filledAvgPrice;
      await this.recordLedgerForFills(active);
    }
    this.active.delete(active.orderId);
    this.emit.orderState({
      orderId: active.orderId,
      state: "canceled",
      symbol: active.symbol,
      side: active.side,
      message: String(u.status),
      ts: Date.now(),
    });
    this.emit.ledgerChanged();
  }

  private async recordLedgerForFills(active: ActiveOrder): Promise<void> {
    if (active.ledgerRecorded) return;
    if (!(active.filledQty > 0) || active.filledAvgPrice == null) {
      this.log.event("fill_engine.ledger_refuse_null_avg", {
        orderId: active.orderId,
        filledQty: active.filledQty,
        filledAvgPrice: active.filledAvgPrice,
      });
      return;
    }
    const fillAtMs = this.resolveFillAtMs(active.symbol);
    if (active.kind === "entry") {
      this.ledger.createFromFill({
        symbol: active.symbol,
        side: active.side,
        qty: active.filledQty,
        entryAvg: active.filledAvgPrice,
        quoteSource: active.quoteSource,
        spread: active.spread,
        openedAtMs: fillAtMs,
      });
      active.ledgerRecorded = true;
      this.log.event("fill_engine.ledger_open", {
        orderId: active.orderId,
        symbol: active.symbol,
        side: active.side,
        qty: active.filledQty,
        entryAvg: active.filledAvgPrice,
        openedAtMs: fillAtMs,
        openedAtIso: new Date(fillAtMs).toISOString(),
        quoteSource: active.quoteSource,
        spread: active.spread,
      });
    } else if (active.kind === "exit" && active.rowId) {
      this.ledger.closeFromFill({
        rowId: active.rowId,
        qty: active.filledQty,
        exitAvg: active.filledAvgPrice,
        closedAtMs: fillAtMs,
      });
      active.ledgerRecorded = true;
      this.log.event("fill_engine.ledger_close", {
        orderId: active.orderId,
        rowId: active.rowId,
        symbol: active.symbol,
        qty: active.filledQty,
        exitAvg: active.filledAvgPrice,
        closedAtMs: fillAtMs,
        closedAtIso: new Date(fillAtMs).toISOString(),
      });
    }
  }
}
