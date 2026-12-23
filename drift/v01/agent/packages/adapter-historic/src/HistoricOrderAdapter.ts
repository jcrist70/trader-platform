import { randomUUID } from "node:crypto";
import type {
  BrokerOrderSnapshot,
  CancelResult,
  EntrySubmit,
  ExitSubmit,
  OrderSink,
  OrderUpdate,
  StructuredLog,
} from "@ta/fill-engine";

type WorkingOrder = {
  snap: BrokerOrderSnapshot;
  entry?: EntrySubmit;
  exit?: ExitSubmit;
  fillAtSimMs: number;
};

export type SimNowProvider = () => number;

/**
 * Simulated OrderSink — same touch/Tol/FOK semantics as Paper, against Historic quotes.
 * Fill delay is a sim-time scheduler (non-blocking).
 */
export class HistoricOrderAdapter implements OrderSink {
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

  private drainDueFills(): void {
    const now = this.getSimNowMs();
    for (const [id, w] of this.working) {
      if (w.snap.status === "filled" || w.snap.status === "canceled") continue;
      if (now < w.fillAtSimMs) continue;
      if (w.entry) {
        this.completeFill(id, w.entry.limitPrice, w.entry.qty);
      } else if (w.exit) {
        this.completeFill(id, w.exit.markPrice, w.exit.qty);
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
}
