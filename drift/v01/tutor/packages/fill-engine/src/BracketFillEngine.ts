import { randomUUID } from "node:crypto";
import type {
  AttachProtectiveRequest,
  BracketOrderRequest,
  Notification,
  OrderStateEvent,
  ProtectiveLevels,
  Quote,
  Side,
} from "@tt/shared";
import { validateProtectiveLegs, inferPostFillExitKind, formatProtectivePrice, resolveStopMarketFill } from "./bracketTargets.js";
import type {
  LedgerPort,
  OrderUpdate,
  ProtectiveOrderSink,
  QuoteSource,
  SessionClock,
  StructuredLog,
} from "./ports.js";

type Emitters = {
  notify: (n: Notification) => void;
  orderState: (e: OrderStateEvent) => void;
  ledgerChanged: () => void;
  protectiveLevels: (levels: ProtectiveLevels | null) => void;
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
  finalizing: boolean;
  /** Parallel path only — parent id for child stop/TP legs. */
  parentOrderId?: string;
  protectiveKind?: "stop" | "takeProfit";
  triggerPrice?: number;
}

function formatLimitPrice(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

/**
 * PARALLEL elective entry path for historic bracket / OTO orders.
 *
 * When SL and/or TP are enabled in the UI, Long/Short route here.
 * FillEngineCore.placeLong / placeShort / orders.submitEntry are never called
 * from this class — zero coupling to the non-protective fill cycle.
 */
export class BracketFillEngine {
  private active = new Map<string, ActiveOrder>();
  private quoteUnsub: (() => void) | null = null;
  private tradeUnsub: (() => void) | null = null;
  private watchedSymbol: string | null = null;
  /** parent entry orderId → child leg orderIds awaiting rowId bind after fill. */
  private pendingLegs = new Map<string, string[]>();

  constructor(
    private readonly quotes: QuoteSource,
    private readonly orders: ProtectiveOrderSink,
    private readonly clock: SessionClock,
    private readonly ledger: LedgerPort,
    private readonly log: StructuredLog,
    private readonly emit: Emitters,
  ) {}

  start(symbol?: string): void {
    this.stop();
    this.watchedSymbol = symbol?.toUpperCase() ?? null;
    if (this.watchedSymbol) {
      this.quoteUnsub = this.quotes.subscribeQuotes(this.watchedSymbol, (q) => {
        this.checkTolForActiveOrders(q);
        void this.checkProtectiveTriggers(q);
      });
    }
    this.tradeUnsub = this.orders.subscribeOrderUpdates((u) => this.onTradeUpdate(u));
    this.log.event("bracket_fill_engine.start", {
      symbol: this.watchedSymbol,
      path: "PARALLEL_protective_not_FillEngineCore",
    });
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
      this.checkTolForActiveOrders(q);
      void this.checkProtectiveTriggers(q);
    });
    this.log.event("bracket_fill_engine.watch_symbol", { symbol: sym });
  }

  /**
   * Push current armed SL/TP prices to the chart.
   * Armed = exit legs bound to an open ledger row (after entry fill).
   * Flatten / ledger clear call this so lines drop even before the next quote.
   */
  publishArmedLevels(): void {
    const levels = this.snapshotArmedLevels();
    this.log.event("bracket_fill_engine.protective_levels", {
      armed: levels != null,
      symbol: levels?.symbol ?? null,
      side: levels?.side ?? null,
      stopPrice: levels?.stopPrice ?? null,
      takeProfitLimit: levels?.takeProfitLimit ?? null,
      activeCount: this.active.size,
      boundOpenExitCount: this.countBoundOpenExits(),
    });
    this.emit.protectiveLevels(levels);
  }

  private countBoundOpenExits(): number {
    let n = 0;
    for (const a of this.active.values()) {
      if (a.kind !== "exit" || !a.rowId) continue;
      const row = this.ledger.get(a.rowId);
      if (row?.status === "open") n += 1;
    }
    return n;
  }

  private snapshotArmedLevels(): ProtectiveLevels | null {
    let symbol: string | null = null;
    let side: Side | null = null;
    let stopPrice: number | null = null;
    let takeProfitLimit: number | null = null;
    for (const a of this.active.values()) {
      if (a.kind !== "exit") continue;
      if (!a.protectiveKind || a.triggerPrice == null || !Number.isFinite(a.triggerPrice)) continue;
      if (!a.rowId) continue;
      const row = this.ledger.get(a.rowId);
      if (!row || row.status !== "open") continue;
      symbol = a.symbol;
      side = a.side;
      if (a.protectiveKind === "stop") stopPrice = a.triggerPrice;
      else if (a.protectiveKind === "takeProfit") takeProfitLimit = a.triggerPrice;
    }
    if (symbol == null || side == null || (stopPrice == null && takeProfitLimit == null)) {
      return null;
    }
    return { symbol, side, stopPrice, takeProfitLimit };
  }

  async placeLong(
    req: BracketOrderRequest,
  ): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    return this.placeProtectiveEntry("long", req);
  }

  async placeShort(
    req: BracketOrderRequest,
  ): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    return this.placeProtectiveEntry("short", req);
  }

  /**
   * Arm a single absolute exit on an already-open row. Kind (stop vs take-profit)
   * is inferred from the live quote — not from fill±delta — so a long that has
   * run can still set a get-out above the entry. Does not call FillEngineCore.
   */
  async attachToOpen(
    req: AttachProtectiveRequest,
  ): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    try {
      if (!(await this.clock.isSessionOpen())) {
        return { ok: false, error: "Session closed — trading disabled" };
      }
      const price = Number(formatProtectivePrice(req.price));
      if (!(price > 0) || !Number.isFinite(price)) {
        return { ok: false, error: "Enter a positive exit price" };
      }
      const row = this.resolveAttachRow(req.rowId);
      if ("error" in row) return { ok: false, error: row.error };

      const quote = await this.quotes.getFreshQuote(row.symbol);
      const kind = inferPostFillExitKind({
        side: row.side,
        price,
        bid: quote.bid,
        ask: quote.ask,
      });

      const existing = [...this.active.values()].filter(
        (a) => a.kind === "exit" && a.rowId === row.id,
      );
      for (const old of existing) {
        await this.cancelActiveOrder(
          old.orderId,
          old,
          "manual",
          "Replaced post-fill exit",
        );
      }

      const parentOrderId = `attach:${row.id}`;
      this.log.event("bracket_fill_engine.attach_exit_price", {
        rowId: row.id,
        symbol: row.symbol,
        side: row.side,
        qty: row.qty,
        entryAvg: row.entryAvg,
        price,
        kind,
        bid: quote.bid,
        ask: quote.ask,
        last: quote.last ?? null,
        canceledPrior: existing.map((a) => a.orderId),
        path: "PARALLEL_single_exit_price_not_FillEngineCore",
      });

      const legs = await this.orders.submitProtectiveExits({
        symbol: row.symbol,
        qty: row.qty,
        side: row.side,
        rowId: row.id,
        stopPrice: kind === "stop" ? price : undefined,
        takeProfitLimit: kind === "takeProfit" ? price : undefined,
      });
      const snap = legs[0];
      if (!snap) {
        return { ok: false, error: "Broker did not accept the exit" };
      }
      this.active.set(snap.id, {
        orderId: snap.id,
        symbol: row.symbol,
        side: row.side,
        entry: row.entryAvg,
        tol: 0,
        clickPrice: row.entryAvg,
        qty: row.qty,
        kind: "exit",
        rowId: row.id,
        filledQty: 0,
        filledAvgPrice: null,
        ledgerRecorded: false,
        allowPartialFill: false,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        finalizing: false,
        parentOrderId,
        protectiveKind: kind,
        triggerPrice: price,
      });
      this.log.event("bracket_fill_engine.attached_leg", {
        rowId: row.id,
        legId: snap.id,
        protectiveKind: kind,
        triggerPrice: price,
        qty: row.qty,
      });
      this.emit.notify({
        id: randomUUID(),
        kind: "requested",
        message: `Exit armed at ${price.toFixed(2)} (${kind === "stop" ? "stop" : "target"}) · ${row.side.toUpperCase()} ${row.qty} ${row.symbol} — auto flatten when crossed`,
        ts: Date.now(),
      });
      this.publishArmedLevels();
      void this.checkProtectiveTriggers(quote);
      return { ok: true, orderId: snap.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.event("bracket_fill_engine.attach_exit_price_failed", { error: message });
      return { ok: false, error: message };
    }
  }

  private resolveAttachRow(
    rowId: string | undefined,
  ): { id: string; symbol: string; side: Side; qty: number; entryAvg: number } | { error: string } {
    if (rowId) {
      const row = this.ledger.get(rowId);
      if (!row || row.status !== "open") {
        return { error: "No open position for that row — fill first, then set an exit price" };
      }
      return row;
    }
    const open = this.ledger.listOpen().filter((r) => r.status === "open");
    if (open.length === 0) {
      return { error: "No open position — FIRE first, then set an exit price" };
    }
    if (open.length > 1) {
      return {
        error: `Multiple open rows (${open.length}) — flatten extras or pass a row id`,
      };
    }
    return open[0]!;
  }

  // Kept for a future dual-leg attach; single-price path cancels all exits on the row.
  // private findArmedLeg(
  //   rowId: string,
  //   kind: "stop" | "takeProfit",
  // ): ActiveOrder | undefined {
  //   return [...this.active.values()].find(
  //     (a) =>
  //       a.kind === "exit" &&
  //       a.rowId === rowId &&
  //       a.protectiveKind === kind &&
  //       !a.finalizing,
  //   );
  // }

  async cancelManual(orderId: string): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    const active = this.active.get(orderId);
    if (!active) return { ok: false, error: "Order is not active or already completed" };
    try {
      await this.cancelActiveOrder(orderId, active, "manual", "Canceled by user");
      return { ok: true, orderId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.event("bracket_fill_engine.cancel_manual_failed", { orderId, error: message });
      return { ok: false, error: message };
    }
  }

  private async placeProtectiveEntry(
    side: Side,
    req: BracketOrderRequest,
  ): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    try {
      if (!(await this.clock.isSessionOpen())) {
        return { ok: false, error: "Session closed — trading disabled" };
      }

      if (!req.stopLoss?.enabled && !req.takeProfit?.enabled) {
        return {
          ok: false,
          error: "Protective path requires stop loss and/or take profit enabled",
        };
      }

      const symbol = req.symbol.toUpperCase();
      this.setWatchedSymbol(symbol);
      const quote = await this.quotes.getFreshQuote(symbol);
      const entry = side === "long" ? quote.ask : quote.bid;
      const limitPrice = entry;
      if (!(limitPrice > 0) || !Number.isFinite(limitPrice)) {
        return { ok: false, error: `Invalid limit price ${limitPrice}` };
      }

      const legs = validateProtectiveLegs({
        side,
        entryLimit: limitPrice,
        stopLoss: req.stopLoss,
        takeProfit: req.takeProfit,
      });

      this.log.event("bracket_fill_engine.place_protective_entry", {
        side,
        symbol,
        qty: req.qty,
        bid: quote.bid,
        ask: quote.ask,
        entry,
        tol: req.tol,
        limitPrice,
        orderClass: legs.orderClass,
        stopPrice: legs.stopPrice,
        takeProfitLimit: legs.takeProfitLimit,
        // Historic analog of Alpaca advanced classes: always day TIF.
        timeInForce: "day",
        allowPartialFillIgnoredForTif: req.allowPartialFill,
        feedLabel: quote.feedLabel,
        quoteSource: quote.quoteSource,
        spread: quote.spread,
        path: "PARALLEL_protective_not_plain_submitEntry",
      });

      this.emit.notify({
        id: randomUUID(),
        kind: "requested",
        message: `${side.toUpperCase()} ${req.qty} ${symbol} lim ${formatLimitPrice(limitPrice)} · ${legs.orderClass.toUpperCase()}${
          legs.stopPrice != null ? ` SL ${legs.stopPrice}` : ""
        }${legs.takeProfitLimit != null ? ` TP ${legs.takeProfitLimit}` : ""} · Tol±${req.tol}`,
        ts: Date.now(),
      });

      this.emit.orderState({
        orderId: "pending",
        state: "requested",
        symbol,
        side,
        ts: Date.now(),
      });

      const submitted = await this.orders.submitProtectiveEntry({
        symbol,
        qty: req.qty,
        side,
        limitPrice,
        allowPartialFill: true,
        clickPrice: entry,
        tol: req.tol,
        quote,
        orderClass: legs.orderClass,
        stopPrice: legs.stopPrice ?? undefined,
        takeProfitLimit: legs.takeProfitLimit ?? undefined,
      });

      const order = submitted.parent;
      const submitFilledQty = order.filledQty;
      const submitFilledAvg = order.filledAvgPrice;

      const parent: ActiveOrder = {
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
        allowPartialFill: true,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        quoteSource: quote.quoteSource,
        spread: quote.spread,
        finalizing: false,
      };

      this.registerProtectiveEntry({
        parent,
        legs: submitted.legs,
        stopPrice: legs.stopPrice,
        takeProfitLimit: legs.takeProfitLimit,
      });

      this.emit.orderState({
        orderId: order.id,
        state: "submitted",
        symbol,
        side,
        filledQty: submitFilledQty,
        filledAvgPrice: submitFilledAvg,
        ts: Date.now(),
      });

      this.log.event("bracket_fill_engine.broker_accept", {
        orderId: order.id,
        status: order.status,
        filledQty: submitFilledQty,
        filledAvgPrice: submitFilledAvg,
        orderClass: legs.orderClass,
        legIds: submitted.legs.map((l) => l.id),
        immediateFill: submitFilledQty > 0,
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
        await this.handleFilled(parent, submitUpdate);
      } else if (order.status === "canceled" || order.status === "expired") {
        await this.handleCanceledOrExpired(parent, submitUpdate);
      } else if (order.status === "rejected") {
        this.dropUnboundLegsForParent(order.id, false);
        this.active.delete(order.id);
        this.publishArmedLevels();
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
      this.log.event("bracket_fill_engine.place_protective_error", { error: message });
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

  private registerProtectiveEntry(params: {
    parent: ActiveOrder;
    legs: Array<{ id: string }>;
    stopPrice: number | null;
    takeProfitLimit: number | null;
  }): void {
    const { parent, legs, stopPrice, takeProfitLimit } = params;
    this.active.set(parent.orderId, parent);
    const uniqueLegs = [...new Set(legs.map((l) => l.id).filter((id) => id && id !== parent.orderId))];
    const kinds: Array<"stop" | "takeProfit"> = [];
    if (stopPrice != null) kinds.push("stop");
    if (takeProfitLimit != null) kinds.push("takeProfit");

    uniqueLegs.forEach((legId, i) => {
      const kind = kinds[i] ?? "stop";
      const triggerPrice = kind === "stop" ? (stopPrice ?? 0) : (takeProfitLimit ?? 0);
      const leg: ActiveOrder = {
        orderId: legId,
        symbol: parent.symbol,
        side: parent.side,
        entry: parent.entry,
        tol: 0,
        clickPrice: parent.clickPrice,
        qty: parent.qty,
        kind: "exit",
        filledQty: 0,
        filledAvgPrice: null,
        ledgerRecorded: false,
        allowPartialFill: false,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        finalizing: false,
        parentOrderId: parent.orderId,
        protectiveKind: kind,
        triggerPrice,
      };
      this.active.set(legId, leg);
    });
    this.pendingLegs.set(parent.orderId, uniqueLegs);
    this.log.event("bracket_fill_engine.register_protective_entry", {
      parentOrderId: parent.orderId,
      symbol: parent.symbol,
      side: parent.side,
      qty: parent.qty,
      legOrderIds: uniqueLegs,
      stopPrice,
      takeProfitLimit,
      activeCount: this.active.size,
    });
  }

  private checkTolForActiveOrders(quote: Quote): void {
    if (this.active.size === 0) return;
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
        this.log.event("bracket_fill_engine.tol_breach", {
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
          this.log.event("bracket_fill_engine.tol_cancel_failed", {
            orderId,
            error: String(err),
          });
        });
      }
    }
  }

  /**
   * Historic analog of Alpaca resting stop / take-profit legs.
   * Stop becomes market at the triggering touch; take-profit fills at its limit.
   */
  private async checkProtectiveTriggers(quote: Quote): Promise<void> {
    if (this.active.size === 0) return;
    for (const [orderId, active] of this.active) {
      if (active.kind !== "exit") continue;
      if (!active.protectiveKind || active.triggerPrice == null) continue;
      if (quote.symbol !== active.symbol) continue;
      if (active.cancelInFlight) continue;
      if (!active.rowId) continue;
      const row = this.ledger.get(active.rowId);
      if (!row || row.status !== "open") {
        this.log.event("bracket_fill_engine.leg_dropped_row_closed", {
          orderId,
          rowId: active.rowId,
          rowStatus: row?.status ?? "missing",
        });
        void this.cancelActiveOrder(
          orderId,
          active,
          "manual",
          "Protective leg canceled — position already closed",
        ).catch((err) => {
          this.log.event("bracket_fill_engine.leg_drop_cancel_failed", {
            orderId,
            error: String(err),
          });
        });
        continue;
      }

      const hit = this.isProtectiveHit(active, quote);
      if (!hit) continue;

      const fillPrice = this.protectiveFillPrice(active, quote);
      if (!(fillPrice > 0) || !Number.isFinite(fillPrice)) {
        this.log.event("bracket_fill_engine.protective_fill_refuse_bad_price", {
          orderId,
          fillPrice,
          kind: active.protectiveKind,
          bid: quote.bid,
          ask: quote.ask,
        });
        continue;
      }

      this.log.event("bracket_fill_engine.protective_trigger", {
        orderId,
        kind: active.protectiveKind,
        triggerPrice: active.triggerPrice,
        fillPrice,
        bid: quote.bid,
        ask: quote.ask,
        last: quote.last ?? null,
        spread: quote.spread ?? null,
        side: active.side,
        rowId: active.rowId,
      });

      // Latch so the same quote cannot re-enter this leg. The adapter emits
      // the fill; onTradeUpdate → handleFilled is the single record path.
      active.cancelInFlight = true;
      try {
        await this.orders.fillProtectiveLeg(orderId, fillPrice);
      } catch (err) {
        if (this.active.has(orderId)) active.cancelInFlight = false;
        this.log.event("bracket_fill_engine.protective_fill_failed", {
          orderId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private isProtectiveHit(active: ActiveOrder, quote: Quote): boolean {
    const px = active.triggerPrice;
    if (px == null) return false;
    if (active.protectiveKind === "stop") {
      return active.side === "long" ? quote.bid <= px + 1e-9 : quote.ask >= px - 1e-9;
    }
    // take-profit limit: long sells when bid reaches limit; short covers when ask reaches limit
    return active.side === "long" ? quote.bid + 1e-9 >= px : quote.ask - 1e-9 <= px;
  }

  private protectiveFillPrice(active: ActiveOrder, quote: Quote): number {
    if (active.protectiveKind === "takeProfit" && active.triggerPrice != null) {
      return active.triggerPrice;
    }
    if (active.triggerPrice == null) {
      return active.side === "long" ? quote.bid : quote.ask;
    }
    const resolved = resolveStopMarketFill({
      side: active.side,
      stopPrice: active.triggerPrice,
      bid: quote.bid,
      ask: quote.ask,
      spread: quote.spread,
    });
    this.log.event("bracket_fill_engine.stop_gap_fill", {
      orderId: active.orderId,
      side: active.side,
      stopPrice: active.triggerPrice,
      touch: resolved.touch,
      overshoot: resolved.overshoot,
      extraWalk: resolved.extraWalk,
      fill: resolved.fill,
      spread: quote.spread ?? null,
      bid: quote.bid,
      ask: quote.ask,
    });
    return resolved.fill;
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
      this.log.event("bracket_fill_engine.cancel_result", {
        orderId,
        reason,
        ok: result.ok,
        status: result.status,
        filledQty: result.filledQty,
        kind: active.kind,
      });

      if (result.filledQty && result.filledQty > 0 && result.filledAvgPrice != null) {
        active.filledQty = result.filledQty;
        active.filledAvgPrice = result.filledAvgPrice;
        await this.recordLedgerForFills(active);
        if (active.kind === "entry") {
          this.bindProtectiveLegsAfterEntryFill(orderId);
        }
      }

      if (active.kind === "entry") {
        this.dropUnboundLegsForParent(orderId, Boolean(active.ledgerRecorded));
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
      this.publishArmedLevels();
    } finally {
      active.cancelInFlight = false;
    }
  }

  private onTradeUpdate(u: OrderUpdate): void {
    const active = this.active.get(u.orderId);
    if (!active) return;
    if (u.status === "filled" || u.event === "fill" || u.event === "protective_fill") {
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
    if (active.finalizing) {
      this.log.event("bracket_fill_engine.finalize_skipped", {
        orderId: active.orderId,
        path: "handleFilled",
        kind: active.kind,
      });
      return;
    }
    active.finalizing = true;

    if (active.kind === "exit" && !active.rowId) {
      this.tryBindExitRowId(active);
    }

    active.filledQty = u.filledQty > 0 ? u.filledQty : active.qty;
    active.filledAvgPrice = u.filledAvgPrice ?? active.clickPrice;
    await this.recordLedgerForFills(active);
    if (active.kind === "entry") {
      this.bindProtectiveLegsAfterEntryFill(active.orderId);
      const q = await this.quotes.getFreshQuote(active.symbol).catch(() => null);
      if (q) void this.checkProtectiveTriggers(q);
    }
    if (active.kind === "exit") {
      await this.cancelSiblingLegs(active);
    }
    this.active.delete(active.orderId);
    this.emit.orderState({
      orderId: active.orderId,
      state: "filled",
      symbol: active.symbol,
      side: active.side,
      filledQty: active.filledQty,
      filledAvgPrice: active.filledAvgPrice,
      ts: Date.now(),
      protectiveKind: active.protectiveKind,
    });
    this.emit.notify({
      id: randomUUID(),
      kind: "filled",
      message: `FILLED ${active.filledQty} ${active.symbol} @ ${active.filledAvgPrice?.toFixed(2)}${
        active.protectiveKind ? ` · ${active.protectiveKind}` : ""
      }`,
      ts: Date.now(),
    });
    this.emit.ledgerChanged();
    this.log.event("bracket_fill_engine.filled", {
      orderId: active.orderId,
      kind: active.kind,
      protectiveKind: active.protectiveKind ?? null,
      qty: active.filledQty,
      avg: active.filledAvgPrice,
      quoteSource: active.quoteSource,
      spread: active.spread,
    });
    this.publishArmedLevels();
  }

  private async cancelSiblingLegs(filled: ActiveOrder): Promise<void> {
    const siblings = [...this.active.values()].filter((a) => {
      if (a.kind !== "exit" || a.orderId === filled.orderId) return false;
      if (filled.rowId && a.rowId === filled.rowId) return true;
      if (
        filled.parentOrderId != null &&
        a.parentOrderId === filled.parentOrderId
      ) {
        return true;
      }
      return false;
    });
    for (const sib of siblings) {
      this.log.event("bracket_fill_engine.oco_cancel_sibling", {
        filledId: filled.orderId,
        siblingId: sib.orderId,
        parentOrderId: filled.parentOrderId,
      });
      await this.cancelActiveOrder(
        sib.orderId,
        sib,
        "manual",
        "OCO — sibling protective leg filled",
      ).catch((err) => {
        this.log.event("bracket_fill_engine.oco_cancel_failed", {
          siblingId: sib.orderId,
          error: String(err),
        });
      });
    }
  }

  private dropUnboundLegsForParent(parentOrderId: string, parentRecorded: boolean): void {
    const legIds = this.pendingLegs.get(parentOrderId);
    if (!legIds) return;
    if (parentRecorded) return;
    for (const legId of legIds) {
      if (this.active.has(legId)) {
        this.log.event("bracket_fill_engine.drop_leg_parent_cancel_no_fill", {
          parentOrderId,
          legId,
        });
        this.active.delete(legId);
      }
    }
    this.pendingLegs.delete(parentOrderId);
    this.publishArmedLevels();
  }

  private bindProtectiveLegsAfterEntryFill(parentOrderId: string): void {
    const legIds = this.pendingLegs.get(parentOrderId);
    if (!legIds || legIds.length === 0) return;
    const parent = this.active.get(parentOrderId);
    const bound =
      this.ledger.listOpen().find((r) => r.status === "open" && r.brokerOrderId === parentOrderId) ??
      this.ledger.listOpen().find(
        (r) =>
          r.status === "open" &&
          parent != null &&
          r.symbol === parent.symbol &&
          r.side === parent.side,
      );
    if (!bound) {
      this.log.event("bracket_fill_engine.parent_filled_no_open_row", {
        parentOrderId,
        legIds,
      });
      return;
    }
    for (const legId of legIds) {
      const leg = this.active.get(legId);
      if (!leg) {
        this.log.event("bracket_fill_engine.leg_missing_at_bind", {
          parentOrderId,
          legId,
          rowId: bound.id,
        });
        continue;
      }
      leg.rowId = bound.id;
      leg.qty = bound.qty;
      this.log.event("bracket_fill_engine.bound_leg", {
        parentOrderId,
        legId,
        rowId: bound.id,
        qty: bound.qty,
        symbol: bound.symbol,
        protectiveKind: leg.protectiveKind,
        triggerPrice: leg.triggerPrice,
      });
    }
    this.pendingLegs.delete(parentOrderId);
    this.publishArmedLevels();
  }

  private tryBindExitRowId(active: ActiveOrder): void {
    for (const [parentId, legIds] of this.pendingLegs) {
      if (!legIds.includes(active.orderId)) continue;
      const parent = this.active.get(parentId);
      const row =
        this.ledger.listOpen().find((r) => r.status === "open" && r.brokerOrderId === parentId) ??
        this.ledger.listOpen().find(
          (r) =>
            r.status === "open" &&
            parent != null &&
            r.symbol === parent.symbol &&
            r.side === parent.side,
        );
      if (!row) {
        this.log.event("bracket_fill_engine.exit_fill_before_row_bind", {
          parentId,
          legOrderId: active.orderId,
        });
        return;
      }
      active.rowId = row.id;
      active.qty = row.qty;
      this.log.event("bracket_fill_engine.late_bound_exit", {
        parentId,
        legOrderId: active.orderId,
        rowId: row.id,
      });
      return;
    }
    const open = this.ledger.listOpen().find(
      (r) => r.status === "open" && r.symbol === active.symbol && r.side === active.side,
    );
    if (open) {
      active.rowId = open.id;
      active.qty = open.qty;
      this.log.event("bracket_fill_engine.bound_exit_symbol_side", {
        legOrderId: active.orderId,
        rowId: open.id,
        symbol: open.symbol,
      });
    }
  }

  private async handleCanceledOrExpired(active: ActiveOrder, u: OrderUpdate): Promise<void> {
    if (active.finalizing) {
      this.log.event("bracket_fill_engine.finalize_skipped", {
        orderId: active.orderId,
        path: "handleCanceledOrExpired",
        kind: active.kind,
      });
      return;
    }
    active.finalizing = true;

    if (u.filledQty > 0 && u.filledAvgPrice != null) {
      active.filledQty = u.filledQty;
      active.filledAvgPrice = u.filledAvgPrice;
      await this.recordLedgerForFills(active);
      if (active.kind === "entry") {
        this.bindProtectiveLegsAfterEntryFill(active.orderId);
      }
    }
    if (active.kind === "entry") {
      this.dropUnboundLegsForParent(active.orderId, Boolean(active.ledgerRecorded));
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
    this.publishArmedLevels();
  }

  private async recordLedgerForFills(active: ActiveOrder): Promise<void> {
    if (active.ledgerRecorded) return;
    if (!(active.filledQty > 0) || active.filledAvgPrice == null) {
      this.log.event("bracket_fill_engine.ledger_refuse_null_avg", {
        orderId: active.orderId,
        filledQty: active.filledQty,
        filledAvgPrice: active.filledAvgPrice,
      });
      return;
    }
    if (active.kind === "entry") {
      this.ledger.createFromFill({
        symbol: active.symbol,
        side: active.side,
        qty: active.filledQty,
        entryAvg: active.filledAvgPrice,
        quoteSource: active.quoteSource,
        spread: active.spread,
        brokerOrderId: active.orderId,
      });
      active.ledgerRecorded = true;
    } else if (active.kind === "exit" && active.rowId) {
      this.ledger.closeFromFill({
        rowId: active.rowId,
        qty: active.filledQty,
        exitAvg: active.filledAvgPrice,
      });
      active.ledgerRecorded = true;
    }
  }
}
