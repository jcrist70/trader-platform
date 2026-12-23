import { randomUUID } from "node:crypto";
import type {
  BrokerOrderSnapshot,
  CancelResult,
  EntrySubmit,
  ExitSubmit,
  OrderUpdate,
  ProtectiveEntrySubmit,
  ProtectiveExitSubmit,
  ProtectiveOrderSink,
  ProtectiveSubmitResult,
  StructuredLog,
} from "@tt/fill-engine";

type WorkingOrder = {
  snap: BrokerOrderSnapshot;
  entry?: EntrySubmit;
  exit?: ExitSubmit;
  fillAtSimMs: number;
  /** Parallel path only — unused by submitEntry / submitExit. */
  protectiveParent?: {
    orderClass: "bracket" | "oto";
    stopPrice?: number;
    takeProfitLimit?: number;
    legIds: string[];
    fillPrice: number;
    fillQty: number;
  };
  protectiveLeg?: {
    parentId: string;
    kind: "stop" | "takeProfit";
    siblingIds: string[];
    armed: boolean;
  };
};

export type SimNowProvider = () => number;

/**
 * Simulated OrderSink — same touch/Tol/FOK semantics as Paper, against Historic quotes.
 * Fill delay is a sim-time scheduler (non-blocking).
 */
export class HistoricOrderAdapter implements ProtectiveOrderSink {
  private working = new Map<string, WorkingOrder>();
  private updateListeners = new Set<(u: OrderUpdate) => void>();
  private fillDelaySimMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly getSimNowMs: SimNowProvider,
    private readonly log: StructuredLog,
    fillDelaySimMs = 0,
  ) {
    this.fillDelaySimMs = fillDelaySimMs;
    this.timer = setInterval(() => this.drainDueFills(), 50);
  }

  setFillDelaySimMs(ms: number): void {
    this.fillDelaySimMs = Math.max(0, ms);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async submitEntry(req: EntrySubmit): Promise<BrokerOrderSnapshot> {
    const id = randomUUID();
    const brokerSide = req.side === "long" ? "buy" : "sell";
    const marketable =
      brokerSide === "buy"
        ? req.limitPrice + 1e-9 >= req.quote.ask
        : req.limitPrice - 1e-9 <= req.quote.bid;

    this.log.event("historic_orders.submit_entry", {
      id,
      symbol: req.symbol,
      side: req.side,
      limitPrice: req.limitPrice,
      qty: req.qty,
      marketable,
      allowPartialFill: req.allowPartialFill,
      quoteSource: req.quote.quoteSource,
      spread: req.quote.spread,
      fillDelaySimMs: this.fillDelaySimMs,
    });

    if (!marketable) {
      const snap: BrokerOrderSnapshot = {
        id,
        symbol: req.symbol,
        side: brokerSide,
        qty: req.qty,
        filledQty: 0,
        filledAvgPrice: null,
        status: "accepted",
        limitPrice: req.limitPrice,
      };
      this.working.set(id, {
        snap,
        entry: req,
        fillAtSimMs: Number.POSITIVE_INFINITY,
      });
      return snap;
    }

    const fillAt = this.getSimNowMs() + this.fillDelaySimMs;
    const snap: BrokerOrderSnapshot = {
      id,
      symbol: req.symbol,
      side: brokerSide,
      qty: req.qty,
      filledQty: 0,
      filledAvgPrice: null,
      status: "accepted",
      limitPrice: req.limitPrice,
    };
    this.working.set(id, { snap, entry: req, fillAtSimMs: fillAt });

    if (this.fillDelaySimMs === 0) {
      this.completeFill(id, req.limitPrice, req.qty);
      return this.working.get(id)!.snap;
    }
    return snap;
  }

  async submitExit(req: ExitSubmit): Promise<BrokerOrderSnapshot> {
    const id = randomUUID();
    const fillAt = this.getSimNowMs() + this.fillDelaySimMs;
    const snap: BrokerOrderSnapshot = {
      id,
      symbol: req.symbol,
      side: req.brokerSide,
      qty: req.qty,
      filledQty: 0,
      filledAvgPrice: null,
      status: "accepted",
    };
    this.working.set(id, { snap, exit: req, fillAtSimMs: fillAt });
    this.log.event("historic_orders.submit_exit", {
      id,
      symbol: req.symbol,
      qty: req.qty,
      brokerSide: req.brokerSide,
      markPrice: req.markPrice,
      fillAtSimMs: fillAt,
    });

    if (this.fillDelaySimMs === 0) {
      this.completeFill(id, req.markPrice, req.qty);
      return this.working.get(id)!.snap;
    }
    return snap;
  }

  async cancel(orderId: string): Promise<CancelResult> {
    const w = this.working.get(orderId);
    if (!w) return { ok: false, orderId, error: "not found" };
    w.snap.status = "canceled";
    this.log.event("historic_orders.cancel", {
      orderId,
      filledQty: w.snap.filledQty,
      filledAvgPrice: w.snap.filledAvgPrice,
    });
    return {
      ok: true,
      orderId,
      status: "canceled",
      filledQty: w.snap.filledQty,
      filledAvgPrice: w.snap.filledAvgPrice,
    };
  }

  async getOrder(orderId: string): Promise<BrokerOrderSnapshot> {
    const w = this.working.get(orderId);
    if (!w) throw new Error(`order not found: ${orderId}`);
    return { ...w.snap };
  }

  subscribeOrderUpdates(cb: (u: OrderUpdate) => void): () => void {
    this.updateListeners.add(cb);
    return () => this.updateListeners.delete(cb);
  }

  /**
   * Parallel protective submit — DOES NOT call submitEntry.
   * Historic analog of Alpaca order_class bracket (both legs) or oto (one leg).
   * Parent uses the same touch/delay fill scheduler; child legs rest until
   * BracketFillEngine calls fillProtectiveLeg.
   */
  async submitProtectiveEntry(req: ProtectiveEntrySubmit): Promise<ProtectiveSubmitResult> {
    const id = randomUUID();
    const brokerSide = req.side === "long" ? "buy" : "sell";
    const marketable =
      brokerSide === "buy"
        ? req.limitPrice + 1e-9 >= req.quote.ask
        : req.limitPrice - 1e-9 <= req.quote.bid;
    const exitSide = brokerSide === "buy" ? "sell" : "buy";

    const parentSnap: BrokerOrderSnapshot = {
      id,
      symbol: req.symbol,
      side: brokerSide,
      qty: req.qty,
      filledQty: 0,
      filledAvgPrice: null,
      status: "accepted",
      limitPrice: req.limitPrice,
    };

    const legs: BrokerOrderSnapshot[] = [];
    const addLeg = (kind: "stop" | "takeProfit") => {
      const legId = randomUUID();
      const snap: BrokerOrderSnapshot = {
        id: legId,
        symbol: req.symbol,
        side: exitSide,
        qty: req.qty,
        filledQty: 0,
        filledAvgPrice: null,
        status: "accepted",
      };
      legs.push(snap);
      this.working.set(legId, {
        snap,
        fillAtSimMs: Number.POSITIVE_INFINITY,
        protectiveLeg: {
          parentId: id,
          kind,
          siblingIds: [],
          armed: false,
        },
      });
    };
    if (req.stopPrice != null) addLeg("stop");
    if (req.takeProfitLimit != null) addLeg("takeProfit");
    const legIds = legs.map((l) => l.id);
    for (const legId of legIds) {
      const w = this.working.get(legId);
      if (w?.protectiveLeg) {
        w.protectiveLeg.siblingIds = legIds.filter((x) => x !== legId);
      }
    }

    const fillAt = marketable
      ? this.getSimNowMs() + this.fillDelaySimMs
      : Number.POSITIVE_INFINITY;

    this.working.set(id, {
      snap: parentSnap,
      fillAtSimMs: fillAt,
      protectiveParent: {
        orderClass: req.orderClass,
        stopPrice: req.stopPrice,
        takeProfitLimit: req.takeProfitLimit,
        legIds,
        fillPrice: req.limitPrice,
        fillQty: req.qty,
      },
    });

    this.log.event("historic_orders.submit_protective_entry", {
      id,
      symbol: req.symbol,
      side: req.side,
      limitPrice: req.limitPrice,
      qty: req.qty,
      marketable,
      orderClass: req.orderClass,
      stopPrice: req.stopPrice ?? null,
      takeProfitLimit: req.takeProfitLimit ?? null,
      legIds,
      fillDelaySimMs: this.fillDelaySimMs,
      path: "PARALLEL_protective_not_submitEntry",
    });

    if (marketable && this.fillDelaySimMs === 0) {
      this.completeProtectiveParentFill(id);
      return {
        parent: this.working.get(id)!.snap,
        legs: legIds.map((legId) => this.working.get(legId)!.snap),
      };
    }
    return { parent: parentSnap, legs };
  }

  /**
   * Post-fill legs only — no parent entry, no submitEntry.
   * Legs are armed immediately because the position already exists.
   */
  async submitProtectiveExits(req: ProtectiveExitSubmit): Promise<BrokerOrderSnapshot[]> {
    if (req.stopPrice == null && req.takeProfitLimit == null) {
      throw new Error("Protective exits require stop and/or take-profit price");
    }
    const exitSide = req.side === "long" ? "sell" : "buy";
    const parentId = `attach:${req.rowId}`;
    const legs: BrokerOrderSnapshot[] = [];
    const addLeg = (kind: "stop" | "takeProfit") => {
      const legId = randomUUID();
      const snap: BrokerOrderSnapshot = {
        id: legId,
        symbol: req.symbol,
        side: exitSide,
        qty: req.qty,
        filledQty: 0,
        filledAvgPrice: null,
        status: "accepted",
      };
      legs.push(snap);
      this.working.set(legId, {
        snap,
        fillAtSimMs: Number.POSITIVE_INFINITY,
        protectiveLeg: {
          parentId,
          kind,
          siblingIds: [],
          armed: true,
        },
      });
    };
    if (req.stopPrice != null) addLeg("stop");
    if (req.takeProfitLimit != null) addLeg("takeProfit");
    const newIds = legs.map((l) => l.id);
    const allIds = [...new Set([...newIds, ...(req.existingSiblingIds ?? [])])];
    for (const id of allIds) {
      const w = this.working.get(id);
      if (w?.protectiveLeg) {
        w.protectiveLeg.siblingIds = allIds.filter((x) => x !== id);
        w.protectiveLeg.parentId = parentId;
        w.protectiveLeg.armed = true;
      }
    }
    this.log.event("historic_orders.submit_protective_exits", {
      rowId: req.rowId,
      parentId,
      symbol: req.symbol,
      side: req.side,
      qty: req.qty,
      stopPrice: req.stopPrice ?? null,
      takeProfitLimit: req.takeProfitLimit ?? null,
      newLegIds: newIds,
      siblingIds: allIds,
      path: "PARALLEL_protective_exits_not_submitEntry",
    });
    return legs;
  }

  async fillProtectiveLeg(legId: string, fillPrice: number): Promise<BrokerOrderSnapshot> {
    const w = this.working.get(legId);
    if (!w?.protectiveLeg) {
      throw new Error(`protective leg not found: ${legId}`);
    }
    if (w.snap.status === "filled" || w.snap.status === "canceled") {
      return { ...w.snap };
    }
    if (!(fillPrice > 0) || !Number.isFinite(fillPrice)) {
      this.log.event("historic_orders.protective_leg_refuse_bad_price", {
        legId,
        fillPrice,
      });
      throw new Error(`Protective leg fill refused — invalid price ${fillPrice}`);
    }
    w.snap.filledQty = w.snap.qty;
    w.snap.filledAvgPrice = fillPrice;
    w.snap.status = "filled";
    this.emitUpdate({
      orderId: legId,
      event: "protective_fill",
      symbol: w.snap.symbol,
      side: w.snap.side,
      filledAvgPrice: fillPrice,
      filledQty: w.snap.qty,
      status: "filled",
    });
    this.log.event("historic_orders.protective_leg_filled", {
      legId,
      kind: w.protectiveLeg.kind,
      parentId: w.protectiveLeg.parentId,
      fillPrice,
      qty: w.snap.qty,
    });

    for (const sibId of w.protectiveLeg.siblingIds) {
      const sib = this.working.get(sibId);
      if (!sib || sib.snap.status === "filled" || sib.snap.status === "canceled") continue;
      sib.snap.status = "canceled";
      this.emitUpdate({
        orderId: sibId,
        event: "oco_cancel",
        symbol: sib.snap.symbol,
        side: sib.snap.side,
        filledAvgPrice: sib.snap.filledAvgPrice,
        filledQty: sib.snap.filledQty,
        status: "canceled",
      });
      this.log.event("historic_orders.protective_oco_cancel_sibling", {
        filledLegId: legId,
        siblingId: sibId,
        parentId: w.protectiveLeg.parentId,
      });
    }
    return { ...w.snap };
  }

  private drainDueFills(): void {
    const now = this.getSimNowMs();
    for (const [id, w] of this.working) {
      if (w.snap.status === "filled" || w.snap.status === "canceled") continue;
      if (now < w.fillAtSimMs) continue;
      if (w.entry) {
        this.completeFill(id, w.entry.limitPrice, w.entry.qty);
      } else if (w.exit) {
        this.completeFill(id, w.exit.markPrice, w.exit.qty);
      } else if (w.protectiveParent) {
        this.completeProtectiveParentFill(id);
      }
    }
  }

  private completeFill(id: string, price: number, qty: number): void {
    const w = this.working.get(id);
    if (!w) return;
    if (!(price > 0)) {
      this.log.event("historic_orders.fill_refuse_bad_price", { id, price, qty });
      return;
    }
    w.snap.filledQty = qty;
    w.snap.filledAvgPrice = price;
    w.snap.status = "filled";
    const u: OrderUpdate = {
      orderId: id,
      event: "fill",
      symbol: w.snap.symbol,
      side: w.snap.side,
      filledAvgPrice: price,
      filledQty: qty,
      status: "filled",
    };
    for (const cb of this.updateListeners) cb(u);
    this.log.event("historic_orders.filled", { id, price, qty });
  }

  private completeProtectiveParentFill(id: string): void {
    const w = this.working.get(id);
    if (!w?.protectiveParent) return;
    const price = w.protectiveParent.fillPrice;
    const qty = w.protectiveParent.fillQty;
    if (!(price > 0)) {
      this.log.event("historic_orders.protective_parent_refuse_bad_price", { id, price, qty });
      return;
    }
    w.snap.filledQty = qty;
    w.snap.filledAvgPrice = price;
    w.snap.status = "filled";
    for (const legId of w.protectiveParent.legIds) {
      const leg = this.working.get(legId);
      if (leg?.protectiveLeg) {
        leg.protectiveLeg.armed = true;
      }
    }
    this.emitUpdate({
      orderId: id,
      event: "fill",
      symbol: w.snap.symbol,
      side: w.snap.side,
      filledAvgPrice: price,
      filledQty: qty,
      status: "filled",
    });
    this.log.event("historic_orders.protective_parent_filled", {
      id,
      price,
      qty,
      orderClass: w.protectiveParent.orderClass,
      legIds: w.protectiveParent.legIds,
      armedLegs: w.protectiveParent.legIds.length,
    });
  }

  private emitUpdate(u: OrderUpdate): void {
    for (const cb of this.updateListeners) cb(u);
  }
}
