import { randomUUID } from 'crypto';
import type { AlpacaOrder } from '../broker/rest';
import {
  applyFillSnapshot,
  TERMINAL_ORDER_STATUSES,
  type ActiveOrder,
  type TradeUpdate,
} from './activeOrder';
import { recordLedgerForFills, reportFinalizeFailure } from './fillRecorder';
import type {
  BracketEmitters,
  FillJournalPort,
  LedgerPort,
  ProtectiveBrokerPort,
  QuoteStreamPort,
} from './ports';
import { isTolBreached } from './tolerance';
import type { ProtectiveLevels, Quote, Side } from '../../shared/types';

/** Finding 7: reconciliation sweep cadence and minimum order age before polling. */
const SWEEP_INTERVAL_MS = 3_000;
const SWEEP_MIN_AGE_MS = 5_000;

/**
 * PARALLEL copy of OrderTracker for Alpaca bracket/OTO entries + child legs.
 * Independent active map / WS subscriptions — does not share state with the
 * plain OrderTracker used by OrderEngine.
 */
export class BracketOrderTracker {
  private active = new Map<string, ActiveOrder>();
  private quoteUnsub: (() => void) | null = null;
  private tradeUnsub: (() => void) | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  /** Finding 7: single-flight — one sweep pass at a time. */
  private sweepInFlight = false;
  /** parent entry orderId → child leg orderIds awaiting rowId bind after fill. */
  private pendingLegs = new Map<string, string[]>();

  constructor(
    private readonly rest: ProtectiveBrokerPort,
    private readonly ws: QuoteStreamPort,
    private readonly ledger: LedgerPort,
    private readonly journal: FillJournalPort,
    private readonly emit: BracketEmitters,
    /** Used to bind protective legs to the ledger row opened by the parent fill. */
    private readonly listRows: () => import('../../shared/types').LedgerRow[] = () => [],
  ) {}

  start(): void {
    // Tol watch needs live ticks; quote storage lives in LedgerCache (ipc.ts).
    this.quoteUnsub = this.ws.onQuote((q) => this.checkTolForActiveOrders(q));
    this.tradeUnsub = this.ws.onTradeUpdate((u) => this.onTradeUpdate(u));
    // Finding 7: the trade WS has no replay, so any terminal event missed
    // during a reconnect gap is recovered by polling.
    this.sweepTimer = setInterval(() => {
      void this.sweepActiveOrders().catch((err) => {
        console.error('[bracketTracker] sweep failed (swallowed)', err);
      });
    }, SWEEP_INTERVAL_MS);
  }

  stop(): void {
    this.quoteUnsub?.();
    this.tradeUnsub?.();
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  register(order: ActiveOrder): void {
    this.active.set(order.orderId, order);
  }

  /**
   * Register parent entry plus Alpaca child legs. Legs start without rowId;
   * bindProtectiveLegsAfterEntryFill assigns it once the open row exists.
   * Trigger prices are the resolved bracket prices (and broker nested fields
   * when present) — never UI delta fields.
   */
  registerProtectiveEntry(params: {
    parent: ActiveOrder;
    nestedLegs: AlpacaOrder[];
    stopPrice: number | null;
    takeProfitLimit: number | null;
  }): void {
    const { parent, nestedLegs, stopPrice, takeProfitLimit } = params;
    this.active.set(parent.orderId, parent);
    const uniqueLegs = [
      ...new Set(nestedLegs.map((l) => l.id).filter((id) => id && id !== parent.orderId)),
    ];
    const kinds: Array<'stop' | 'takeProfit'> = [];
    if (stopPrice != null) kinds.push('stop');
    if (takeProfitLimit != null) kinds.push('takeProfit');

    uniqueLegs.forEach((legId, i) => {
      const nested = nestedLegs.find((l) => l.id === legId);
      const classified = nested
        ? classifyProtectiveLeg(nested, stopPrice, takeProfitLimit)
        : null;
      const kind = classified ?? kinds[i] ?? 'stop';
      const triggerFromBroker =
        kind === 'stop'
          ? parseOptionalPrice(nested?.stop_price)
          : parseOptionalPrice(nested?.limit_price);
      const triggerPrice =
        triggerFromBroker ?? (kind === 'stop' ? stopPrice : takeProfitLimit) ?? 0;
      const leg: ActiveOrder = {
        orderId: legId,
        symbol: parent.symbol,
        side: parent.side,
        entry: parent.entry,
        tol: 0,
        clickPrice: parent.clickPrice,
        qty: parent.qty,
        kind: 'exit',
        filledQty: 0,
        filledAvgPrice: null,
        ledgerRecorded: false,
        allowPartialFill: false,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        clientOrderId: `bracket-leg-${legId}`,
        createdAtMs: Date.now(),
        finalizing: false,
        protectiveKind: kind,
        triggerPrice,
      };
      this.active.set(legId, leg);
    });
    this.pendingLegs.set(parent.orderId, uniqueLegs);
    console.log('[bracketTracker] registerProtectiveEntry', {
      parentOrderId: parent.orderId,
      symbol: parent.symbol,
      side: parent.side,
      qty: parent.qty,
      legOrderIds: uniqueLegs,
      stopPrice,
      takeProfitLimit,
      legKinds: uniqueLegs.map((id) => this.active.get(id)?.protectiveKind ?? null),
      triggerPrices: uniqueLegs.map((id) => this.active.get(id)?.triggerPrice ?? null),
      activeCount: this.active.size,
    });
  }

  /**
   * Push current armed SL/TP prices to the chart.
   * Armed = exit legs bound to an open ledger row (after parent fill).
   * Flatten / ledger clear call this so lines drop even before the next WS event.
   */
  publishArmedLevels(): void {
    const levels = this.snapshotArmedLevels();
    console.log('[bracketTracker] protective_levels', {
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
      if (a.kind !== 'exit') continue;
      if (this.exitCoversOpenRow(a)) n += 1;
    }
    return n;
  }

  private coveredRowIds(a: ActiveOrder): string[] {
    if (a.flattenRowIds && a.flattenRowIds.length > 0) return a.flattenRowIds;
    return a.rowId ? [a.rowId] : [];
  }

  private exitCoversRow(a: ActiveOrder, rowId: string): boolean {
    return a.kind === 'exit' && this.coveredRowIds(a).includes(rowId);
  }

  private exitCoversOpenRow(a: ActiveOrder): boolean {
    return this.coveredRowIds(a).some((id) => this.ledger.get(id)?.status === 'open');
  }

  private snapshotArmedLevels(): ProtectiveLevels | null {
    let symbol: string | null = null;
    let side: Side | null = null;
    let stopPrice: number | null = null;
    let takeProfitLimit: number | null = null;
    for (const a of this.active.values()) {
      if (a.kind !== 'exit') continue;
      if (!a.protectiveKind || a.triggerPrice == null || !Number.isFinite(a.triggerPrice)) continue;
      if (!this.exitCoversOpenRow(a)) continue;
      symbol = a.symbol;
      side = a.side;
      if (a.protectiveKind === 'stop') stopPrice = a.triggerPrice;
      else if (a.protectiveKind === 'takeProfit') takeProfitLimit = a.triggerPrice;
    }
    if (symbol == null || side == null || (stopPrice == null && takeProfitLimit == null)) {
      return null;
    }
    return { symbol, side, stopPrice, takeProfitLimit };
  }

  get(orderId: string): ActiveOrder | undefined {
    return this.active.get(orderId);
  }

  /** Finding 1: is there already a live exit order working this ledger row? */
  findActiveExitForRow(rowId: string): ActiveOrder | null {
    for (const a of this.active.values()) {
      if (this.exitCoversRow(a, rowId)) return a;
    }
    return null;
  }

  findExitLegForRowKind(
    rowId: string,
    kind: 'stop' | 'takeProfit',
  ): ActiveOrder | null {
    for (const a of this.active.values()) {
      if (this.exitCoversRow(a, rowId) && a.protectiveKind === kind) {
        return a;
      }
    }
    return null;
  }

  /**
   * Apply a broker snapshot taken at submit time. FOK and day orders can already
   * be filled, partially filled or dead before the trade socket says anything.
   */
  async applySubmitSnapshot(params: {
    active: ActiveOrder;
    order: AlpacaOrder;
    requestedQty: number;
    allowPartialFill: boolean;
  }): Promise<void> {
    const { active, order, requestedQty, allowPartialFill } = params;
    const filledQty = Number(order.filled_qty ?? 0);
    const update: TradeUpdate = {
      orderId: order.id,
      event: 'submit_snapshot',
      symbol: active.symbol,
      side: active.side === 'long' ? 'buy' : 'sell',
      filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
      filledQty,
      status: order.status,
    };

    if (order.status === 'filled') {
      void this.handleFilled(active, update).catch((err) => {
        console.error('[bracketTracker] submit handleFilled failed (swallowed)', order.id, err);
      });
      return;
    }
    if (order.status === 'canceled' || order.status === 'expired') {
      void this.handleCanceledOrExpired(active, update).catch((err) => {
        console.error(
          '[bracketTracker] submit handleCanceledOrExpired failed (swallowed)',
          order.id,
          err,
        );
      });
      return;
    }
    if (order.status !== 'partially_filled' || filledQty <= 0) return;

    if (!allowPartialFill && filledQty < requestedQty) {
      console.warn('[bracketTracker] full-only partial on submit — canceling remainder', {
        orderId: order.id,
        filledQty,
        qty: requestedQty,
      });
      void this.cancelActiveOrder(
        order.id,
        active,
        'full_only',
        'Full fill required — canceling partial remainder',
      ).catch((err) => {
        console.error(
          '[bracketTracker] full_only cancel after submit failed (swallowed)',
          order.id,
          err,
        );
      });
      return;
    }

    console.log(
      '[bracketTracker] allow-partial immediate partial — resting for remainder until fill/Tol',
      { orderId: order.id, filledQty, qty: requestedQty },
    );
  }

  async cancelManual(
    orderId: string,
  ): Promise<{ ok: boolean; orderId?: string; error?: string }> {
    const active = this.active.get(orderId);
    if (!active) {
      return { ok: false, error: 'Order is not active or already completed' };
    }
    try {
      console.log('[bracketTracker] cancelManual', {
        orderId,
        symbol: active.symbol,
        kind: active.kind,
        qty: active.qty,
      });
      await this.cancelActiveOrder(orderId, active, 'manual', 'Canceled by user');
      return { ok: true, orderId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[bracketTracker] cancelManual failed', orderId, message);
      return { ok: false, error: message };
    }
  }

  /**
   * Cancel every tracked exit bound to this open row (FIRE-time SL/TP or a
   * prior Arm). Used before attaching a replacement and before Flatten.
   */
  async cancelExitsForRow(rowId: string): Promise<void> {
    const exits = [...this.active.values()].filter((a) => this.exitCoversRow(a, rowId));
    console.log('[bracketTracker] cancelExitsForRow', {
      rowId,
      count: exits.length,
      orderIds: exits.map((a) => a.orderId),
    });
    for (const old of exits) {
      if (!this.active.has(old.orderId)) continue;
      try {
        await this.cancelActiveOrder(
          old.orderId,
          old,
          'manual',
          'Replaced or flattened post-fill exit',
        );
      } catch (err) {
        console.error('[bracketTracker] cancelExitsForRow leg failed', {
          rowId,
          orderId: old.orderId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.publishArmedLevels();
  }

  /** Cancel one armed leg (stop or take-profit) — other side stays live. */
  async cancelExitForRowKind(
    rowId: string,
    kind: 'stop' | 'takeProfit',
  ): Promise<void> {
    const exits = [...this.active.values()].filter(
      (a) => this.exitCoversRow(a, rowId) && a.protectiveKind === kind,
    );
    console.log('[bracketTracker] cancelExitForRowKind', {
      rowId,
      kind,
      count: exits.length,
      orderIds: exits.map((a) => a.orderId),
    });
    for (const old of exits) {
      if (!this.active.has(old.orderId)) continue;
      try {
        await this.cancelActiveOrder(
          old.orderId,
          old,
          'manual',
          `Replaced post-fill ${kind}`,
        );
      } catch (err) {
        console.error('[bracketTracker] cancelExitForRowKind leg failed', {
          rowId,
          kind,
          orderId: old.orderId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.publishArmedLevels();
  }

  /** Register a post-fill attached stop/limit — rowId is already known. */
  registerAttachedExit(params: {
    order: AlpacaOrder;
    rowId: string;
    flattenRowIds?: string[];
    symbol: string;
    side: Side;
    qty: number;
    entry: number;
    kind: 'stop' | 'takeProfit';
    triggerPrice: number;
  }): ActiveOrder {
    const { order, rowId, flattenRowIds, symbol, side, qty, entry, kind, triggerPrice } =
      params;
    const filledQty = Number(order.filled_qty ?? 0);
    const active: ActiveOrder = {
      orderId: order.id,
      symbol,
      side,
      entry,
      tol: 0,
      clickPrice: entry,
      qty,
      kind: 'exit',
      rowId,
      flattenRowIds:
        flattenRowIds && flattenRowIds.length > 0 ? [...flattenRowIds] : undefined,
      filledQty: filledQty > 0 ? filledQty : 0,
      filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
      ledgerRecorded: false,
      allowPartialFill: false,
      cancelInFlight: false,
      cancelBackoffUntil: 0,
      clientOrderId: order.client_order_id ?? `attach-${rowId}`,
      createdAtMs: Date.now(),
      finalizing: false,
      protectiveKind: kind,
      triggerPrice,
    };
    this.active.set(order.id, active);
    console.log('[bracketTracker] registerAttachedExit', {
      orderId: order.id,
      rowId,
      flattenRowIds: active.flattenRowIds ?? [rowId],
      flattenCount: (active.flattenRowIds ?? [rowId]).length,
      symbol,
      side,
      qty,
      kind,
      triggerPrice,
      status: order.status,
      filledQty: active.filledQty,
    });
    this.publishArmedLevels();
    return active;
  }

  /** Register both OCO legs on an open row — replaces separate full-qty exit orders. */
  registerAttachedOcoExit(params: {
    nested: AlpacaOrder;
    rowId: string;
    flattenRowIds?: string[];
    symbol: string;
    side: Side;
    qty: number;
    entry: number;
    stopPrice: number;
    takeProfitLimit: number;
  }): ActiveOrder {
    const { nested, rowId, flattenRowIds, symbol, side, qty, entry, stopPrice, takeProfitLimit } =
      params;
    const flattenIds =
      flattenRowIds && flattenRowIds.length > 0 ? [...flattenRowIds] : undefined;
    const legOrders = [nested, ...(nested.legs ?? [])];
    const allLegIds = [...new Set(legOrders.map((l) => l.id).filter(Boolean))];
    let primary: ActiveOrder | null = null;

    allLegIds.forEach((legId) => {
      const nestedLeg = legOrders.find((l) => l.id === legId) ?? nested;
      const classified =
        classifyProtectiveLeg(nestedLeg, stopPrice, takeProfitLimit) ??
        ((nestedLeg.type ?? '').toLowerCase().includes('stop') ? 'stop' : 'takeProfit');
      const triggerFromBroker =
        classified === 'stop'
          ? parseOptionalPrice(nestedLeg.stop_price ?? null)
          : parseOptionalPrice(nestedLeg.limit_price);
      const triggerPrice =
        triggerFromBroker ??
        (classified === 'stop' ? stopPrice : takeProfitLimit);
      const active: ActiveOrder = {
        orderId: legId,
        symbol,
        side,
        entry,
        tol: 0,
        clickPrice: entry,
        qty,
        kind: 'exit',
        rowId,
        flattenRowIds: flattenIds,
        filledQty: Number(nestedLeg.filled_qty ?? 0) > 0 ? Number(nestedLeg.filled_qty) : 0,
        filledAvgPrice: nestedLeg.filled_avg_price
          ? Number(nestedLeg.filled_avg_price)
          : null,
        ledgerRecorded: false,
        allowPartialFill: false,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        clientOrderId: nestedLeg.client_order_id ?? `attach-oco-${rowId}-${legId}`,
        createdAtMs: Date.now(),
        finalizing: false,
        protectiveKind: classified,
        triggerPrice,
      };
      this.active.set(legId, active);
      if (classified === 'takeProfit' || primary == null) primary = active;
    });

    console.log('[bracketTracker] registerAttachedOcoExit', {
      parentOrderId: nested.id,
      rowId,
      flattenRowIds: flattenIds ?? [rowId],
      flattenCount: (flattenIds ?? [rowId]).length,
      symbol,
      side,
      qty,
      stopPrice,
      takeProfitLimit,
      legOrderIds: allLegIds,
    });
    this.publishArmedLevels();
    return primary!;
  }

  private checkTolForActiveOrders(quote: Quote): void {
    if (this.active.size === 0) return;
    const now = Date.now();
    for (const [orderId, active] of this.active) {
      if (quote.symbol !== active.symbol) continue;
      if (active.kind === 'exit') continue;
      if (active.cancelInFlight) continue;
      // Finding 11: a finalize is already in progress — cancel is pointless.
      if (active.finalizing) continue;
      if (active.cancelBackoffUntil > now) continue;

      if (
        !isTolBreached({
          side: active.side,
          entry: active.entry,
          tol: active.tol,
          bid: quote.bid,
          ask: quote.ask,
        })
      ) {
        continue;
      }

      console.log('[bracketTracker] tol breach — requesting cancel', {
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
        'tol',
        'Price drifted past tolerance',
      ).catch((err) => {
        // Fire-and-forget must never become an unhandled rejection.
        console.error('[bracketTracker] tol cancel failed (swallowed)', orderId, err);
      });
    }
  }

  private async cancelActiveOrder(
    orderId: string,
    active: ActiveOrder,
    reason: 'tol' | 'manual' | 'full_only',
    stateMessage: string,
  ): Promise<void> {
    if (!this.active.has(orderId)) return;
    if (active.finalizing) {
      console.log('[bracketTracker] cancel skipped — order is finalizing', { orderId, reason });
      if (reason === 'manual') {
        throw new Error('Order is already completing — cancel no longer possible');
      }
      return;
    }
    if (active.cancelInFlight) {
      console.log('[bracketTracker] cancel skipped — already in flight', { orderId, reason });
      if (reason === 'manual') {
        throw new Error('Cancel already in progress for this order');
      }
      return;
    }
    const now = Date.now();
    if (active.cancelBackoffUntil > now) {
      console.log('[bracketTracker] cancel skipped — backoff', {
        orderId,
        reason,
        retryInMs: active.cancelBackoffUntil - now,
      });
      if (reason === 'manual') {
        throw new Error(
          `Cancel rate-limited — retry in ${Math.ceil((active.cancelBackoffUntil - now) / 1000)}s`,
        );
      }
      return;
    }

    active.cancelInFlight = true;
    try {
      const result = await this.rest.cancelOrder(orderId);

      if (!this.active.has(orderId)) {
        // Trade WS already finalized this order while cancel was in flight.
        return;
      }

      if (result.status === 'rate_limited' || result.status === 'timeout') {
        active.cancelBackoffUntil = Date.now() + result.retryAfterMs;
        active.cancelInFlight = false;
        console.warn(
          result.status === 'timeout'
            ? '[bracketTracker] cancel timed out — backing off'
            : '[bracketTracker] cancel rate limited — backing off',
          { orderId, reason, retryAfterMs: result.retryAfterMs },
        );
        if (reason === 'manual') {
          throw new Error(
            `Cancel ${result.status === 'timeout' ? 'timed out' : 'rate-limited'} — retry in ${Math.ceil(result.retryAfterMs / 1000)}s`,
          );
        }
        return;
      }

      if (result.status === 'failed') {
        active.cancelInFlight = false;
        const message = `Cancel failed (${result.statusCode}): ${result.body}`;
        this.emit.notify({
          id: randomUUID(),
          kind: 'error',
          message,
          ts: Date.now(),
        });
        if (reason === 'manual') throw new Error(message);
        return;
      }

      // canceled | already_terminal — hydrate + record any real fills, then clear.
      console.log('[bracketTracker] cancel resolved', {
        orderId,
        reason,
        cancelStatus: result.status,
      });
      const owned = await this.syncLedgerFromBroker(orderId, active, reason);
      if (!owned) {
        // Finding 11: another finalize path (WS terminal event) owns this order
        // and will emit its own state. Emitting 'canceled' here would contradict
        // a fill that is still being recorded.
        console.log('[bracketTracker] cancel resolved but finalize owned elsewhere', {
          orderId,
          reason,
        });
        return;
      }

      const fullyFilled =
        active.ledgerRecorded && active.filledQty >= active.qty && active.filledQty > 0;
      this.emit.orderState({
        orderId,
        state: fullyFilled ? 'filled' : 'canceled',
        symbol: active.symbol,
        side: active.side,
        message: fullyFilled ? 'Order filled while cancel was in flight' : stateMessage,
      });
    } catch (err) {
      // Only unexpected throws (network, etc). Structured cancel results do not throw.
      if (this.active.has(orderId)) {
        active.cancelInFlight = false;
      }
      const message = err instanceof Error ? err.message : String(err);
      if (reason === 'manual') throw err;
      this.emit.notify({
        id: randomUUID(),
        kind: 'error',
        message: `Cancel failed: ${message}`,
        ts: Date.now(),
      });
      console.error('[bracketTracker] cancelActiveOrder unexpected error', orderId, message);
    }
  }

  /**
   * Finding 7: low-frequency reconciliation of `active` against broker truth.
   * Covers terminal events missed during a trade-WS reconnect gap and finalizes
   * orders that would otherwise sit in the map forever.
   */
  private async sweepActiveOrders(): Promise<void> {
    if (this.sweepInFlight) return;
    if (this.active.size === 0) return;
    this.sweepInFlight = true;
    try {
      const now = Date.now();
      // Snapshot — finalize handlers mutate `active` during the loop.
      const candidates = [...this.active.entries()].filter(
        ([, a]) =>
          now - a.createdAtMs >= SWEEP_MIN_AGE_MS && !a.cancelInFlight && !a.finalizing,
      );
      for (const [orderId, active] of candidates) {
        if (!this.active.has(orderId)) continue;
        let order: AlpacaOrder;
        try {
          order = await this.rest.getOrder(orderId);
        } catch (err) {
          console.warn('[bracketTracker] sweep getOrder failed — retrying next pass', {
            orderId,
            symbol: active.symbol,
            error: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        // WS may have finalized this order while the poll was in flight.
        if (!this.active.has(orderId)) continue;
        if (active.cancelInFlight || active.finalizing) continue;

        const terminal = TERMINAL_ORDER_STATUSES.has(order.status);
        console.log('[bracketTracker] sweep check', {
          orderId,
          symbol: active.symbol,
          kind: active.kind,
          brokerStatus: order.status,
          terminal,
          ageMs: now - active.createdAtMs,
          filledQty: order.filled_qty,
          filledAvgPrice: order.filled_avg_price,
        });
        if (!terminal) continue;

        const update: TradeUpdate = {
          orderId,
          event: 'reconcile_sweep',
          symbol: active.symbol,
          side: order.side,
          filledAvgPrice: order.filled_avg_price
            ? Number(order.filled_avg_price)
            : null,
          filledQty: Number(order.filled_qty ?? 0),
          status: order.status,
        };
        applyFillSnapshot(active, update);
        try {
          if (order.status === 'filled') {
            console.warn('[bracketTracker] sweep finalizing missed FILL', { orderId });
            await this.handleFilled(active, update);
          } else {
            console.warn('[bracketTracker] sweep finalizing missed terminal state', {
              orderId,
              status: order.status,
            });
            await this.handleCanceledOrExpired(active, update);
          }
        } catch (err) {
          console.error(
            '[bracketTracker] sweep finalize failed — will retry next pass',
            { orderId, status: order.status },
            err,
          );
        }
      }
    } finally {
      this.sweepInFlight = false;
    }
  }

  // Pull authoritative filled_qty / filled_avg_price from the broker. We NEVER
  // fabricate a price (no-fallback rule): if Alpaca returns no avg, we log and
  // leave the snapshot untouched so recordLedgerForFills can decide honestly.
  /**
   * Returns the broker status observed, or null when the broker could not be
   * read. Callers that finalize MUST check that status is terminal — the
   * filled quantity on a working order is a running total, not a final one.
   */
  private async hydrateFromBroker(
    active: ActiveOrder,
    orderId: string,
  ): Promise<{ status: string } | null> {
    try {
      const order = await this.rest.getOrder(orderId);
      const filledQty = Number(order.filled_qty);
      const filledAvg = order.filled_avg_price ? Number(order.filled_avg_price) : null;
      if (filledQty > 0) active.filledQty = filledQty;
      if (filledAvg != null) active.filledAvgPrice = filledAvg;
      console.log('[bracketTracker] hydrateFromBroker', {
        orderId,
        status: order.status,
        terminal: TERMINAL_ORDER_STATUSES.has(order.status),
        filledQty: active.filledQty,
        filledAvgPrice: active.filledAvgPrice,
      });
      return { status: order.status };
    } catch (err) {
      console.error('[bracketTracker] hydrateFromBroker failed', orderId, err);
      return null;
    }
  }

  /**
   * Finding 11: claim the finalize path for this order. Synchronous — must be
   * called before the first await in any finalize path. Returns false when a
   * different entrant already owns finalization, in which case the caller must
   * do nothing (the owner emits the state event and writes the ledger).
   */
  private beginFinalize(
    active: ActiveOrder,
    orderId: string,
    path: 'ws_filled' | 'ws_terminal' | 'cancel_sync',
  ): boolean {
    if (active.finalizing) {
      console.log('[bracketTracker] finalize skipped — already finalizing', {
        orderId,
        path,
        kind: active.kind,
        ledgerRecorded: active.ledgerRecorded,
      });
      return false;
    }
    active.finalizing = true;
    console.log('[bracketTracker] finalize claimed', {
      orderId,
      path,
      kind: active.kind,
      symbol: active.symbol,
      filledQty: active.filledQty,
      filledAvgPrice: active.filledAvgPrice,
    });
    return true;
  }

  private record(active: ActiveOrder, orderId: string): boolean {
    const recorded = recordLedgerForFills({
      active,
      orderId,
      ledger: this.ledger,
      journal: this.journal,
      notify: this.emit.notify,
    });
    if (recorded && active.kind === 'exit') {
      this.closeFlattenSiblingRows(active, orderId);
    }
    return recorded;
  }

  /**
   * SL/TP flatten: fillRecorder closes `rowId` only. Remaining open fills of
   * the same position must close at the same exit price so the ledger matches
   * the broker flatten.
   */
  private closeFlattenSiblingRows(active: ActiveOrder, orderId: string): void {
    const ids = active.flattenRowIds;
    if (!ids || ids.length <= 1) return;
    if (active.filledAvgPrice == null || active.filledQty <= 0) return;

    const primary = active.rowId ? this.ledger.get(active.rowId) : null;
    let remaining = active.filledQty;
    if (primary) {
      remaining -= primary.qty;
    }

    console.log('[bracketTracker] closeFlattenSiblingRows start', {
      orderId,
      primaryRowId: active.rowId ?? null,
      flattenRowIds: ids,
      filledQty: active.filledQty,
      exitPrice: active.filledAvgPrice,
      remainingAfterPrimary: remaining,
    });

    for (const id of ids) {
      if (id === active.rowId) continue;
      if (remaining <= 0) {
        console.log('[bracketTracker] closeFlattenSiblingRows leftover row not covered by fill qty', {
          orderId,
          rowId: id,
          remaining,
        });
        break;
      }
      const row = this.ledger.get(id);
      if (!row || row.status !== 'open') {
        console.log('[bracketTracker] closeFlattenSiblingRows skip', {
          orderId,
          rowId: id,
          status: row?.status ?? 'missing',
        });
        continue;
      }
      if (remaining >= row.qty) {
        const closed = this.ledger.closeFromFill({
          rowId: id,
          exitPrice: active.filledAvgPrice,
          brokerOrderId: orderId,
        });
        remaining -= row.qty;
        console.log('[bracketTracker] closeFlattenSiblingRows closed fill', {
          orderId,
          rowId: id,
          qty: row.qty,
          exitPrice: active.filledAvgPrice,
          pl: closed.pl,
          remaining,
        });
      } else {
        const closed = this.ledger.closePartialFromFill({
          rowId: id,
          exitQty: remaining,
          exitPrice: active.filledAvgPrice,
          brokerOrderId: orderId,
        });
        console.log('[bracketTracker] closeFlattenSiblingRows partial fill', {
          orderId,
          rowId: id,
          exitQty: remaining,
          rowQty: row.qty,
          exitPrice: active.filledAvgPrice,
          pl: closed.pl,
        });
        remaining = 0;
      }
    }
  }

  /** Returns true iff this call owned finalization (see beginFinalize). */
  private async syncLedgerFromBroker(
    orderId: string,
    active: ActiveOrder,
    reason: 'tol' | 'manual' | 'canceled' | 'full_only',
  ): Promise<boolean> {
    // Finding 11: latch before the hydrate await so a WS terminal event landing
    // during that round trip cannot also record these shares.
    if (!this.beginFinalize(active, orderId, 'cancel_sync')) return false;

    let recorded = false;
    let writeFailed = false;
    let stillWorking = false;
    try {
      const snapshot = await this.hydrateFromBroker(active, orderId);

      // RECOVER-100126 / 2026-10-05 incident — same defect as OrderTracker.
      // Alpaca answers 422 both for an order that is already terminal AND for
      // one that is mid-execution and therefore no longer cancelable, and
      // `already_terminal` cannot tell them apart. Finalizing a still-working
      // order records its instantaneous filled_qty as final and abandons every
      // share that fills afterwards. Leave it tracked; the socket or the sweep
      // will finalize it on a genuinely terminal status.
      if (snapshot && !TERMINAL_ORDER_STATUSES.has(snapshot.status)) {
        stillWorking = true;
      } else {
        recorded = this.record(active, orderId);
      }
    } catch (err) {
      writeFailed = true;
      reportFinalizeFailure({
        active,
        orderId,
        err,
        journal: this.journal,
        notify: this.emit.notify,
      });
    } finally {
      // Finding 1: cleanup in `finally` — a ledger throw must never leave the
      // order in `active` (wedged forever, tol watch still evaluating it).
      // The still-working case above is the one deliberate exception.
      if (!stillWorking) this.active.delete(orderId);
    }

    if (stillWorking) {
      // Release both latches or the order wedges: `finalizing` blocks the WS
      // terminal handler, and `cancelInFlight` excludes it from the sweep.
      active.finalizing = false;
      active.cancelInFlight = false;
      console.warn(
        '[bracketTracker] cancel-sync: broker order is still working — NOT finalized, left tracked',
        {
          orderId,
          reason,
          kind: active.kind,
          symbol: active.symbol,
          filledSoFar: active.filledQty,
          qty: active.qty,
        },
      );
      this.emit.notify({
        id: randomUUID(),
        kind: 'info',
        message: `Cancel refused — ${active.symbol} order is already executing (${active.filledQty}/${active.qty} done). Letting it complete.`,
        ts: Date.now(),
      });
      return false;
    }

    this.publishArmedLevels();

    if (recorded) {
      this.emit.ledgerChanged();
      return true;
    }

    // recorded === false: either nothing executed, or another path already
    // recorded these shares. Only report a failure when no shares were ever
    // recorded — never contradict a real fill we already saved, and never claim
    // a clean cancel when the write itself failed.
    if (active.ledgerRecorded || writeFailed) return true;
    this.emit.notify({
      id: randomUUID(),
      kind: 'fill_failed',
      message:
        reason === 'tol'
          ? `Order canceled — price drifted past Tol (${active.tol})`
          : reason === 'manual'
            ? `Order canceled by user — ${active.symbol}`
            : reason === 'full_only'
              ? `Order canceled — full fill required (${active.symbol})`
              : `Order canceled: ${active.symbol}`,
      ts: Date.now(),
    });
    return true;
  }

  private onTradeUpdate(update: TradeUpdate): void {
    const active = this.active.get(update.orderId);
    if (!active) return;

    applyFillSnapshot(active, update);

    if (
      update.status === 'partially_filled' &&
      active.kind === 'entry' &&
      !active.allowPartialFill &&
      active.filledQty > 0 &&
      active.filledQty < active.qty
    ) {
      console.warn('[bracketTracker] full-only partial detected — canceling remainder', {
        orderId: update.orderId,
        filledQty: active.filledQty,
        qty: active.qty,
      });
      void this.cancelActiveOrder(
        update.orderId,
        active,
        'full_only',
        'Full fill required — canceling partial remainder',
      ).catch((err) => {
        console.error('[bracketTracker] full_only cancel failed (swallowed)', update.orderId, err);
      });
      return;
    }

    // Non-terminal events (e.g. 'new') only refresh the snapshot above; we
    // record on terminal states to avoid duplicate rows.
    if (update.status === 'filled') {
      void this.handleFilled(active, update).catch((err) => {
        console.error('[bracketTracker] ws handleFilled failed (swallowed)', update.orderId, err);
      });
      return;
    }
    if (update.status === 'canceled' || update.status === 'expired') {
      void this.handleCanceledOrExpired(active, update).catch((err) => {
        console.error(
          '[bracketTracker] ws handleCanceledOrExpired failed (swallowed)',
          update.orderId,
          err,
        );
      });
    }
  }

  private async handleFilled(active: ActiveOrder, update: TradeUpdate): Promise<void> {
    // Finding 11: latch before the hydrate await. Two entrants reach here for
    // the same order (submit snapshot + WS 'filled', or WS + reconcile sweep);
    // `ledgerRecorded` is set only after the write, so it cannot gate the await.
    if (!this.beginFinalize(active, update.orderId, 'ws_filled')) return;

    // Exit leg may race ahead of parent-fill bind — resolve rowId now.
    if (active.kind === 'exit' && !active.rowId) {
      this.tryBindExitRowId(active);
    }

    let recorded = false;
    try {
      // 'filled' is terminal and complete; hydrate only if the event somehow
      // arrived without an avg price (never fabricate — fetch the real value).
      if (active.filledAvgPrice == null) {
        await this.hydrateFromBroker(active, update.orderId);
      }
      recorded = this.record(active, update.orderId);
      if (recorded && active.kind === 'entry') {
        this.bindProtectiveLegsAfterEntryFill(update.orderId);
      }
    } catch (err) {
      reportFinalizeFailure({
        active,
        orderId: update.orderId,
        err,
        journal: this.journal,
        notify: this.emit.notify,
      });
    } finally {
      // Finding 1: cleanup and the state event live in `finally`. A ledger throw
      // used to skip both — leaving the order active forever and the UI banner
      // unresolved while real shares had executed.
      this.active.delete(update.orderId);
      this.emit.orderState({
        orderId: update.orderId,
        state: 'filled',
        symbol: active.symbol,
        side: active.side,
      });
      if (recorded) this.emit.ledgerChanged();
      this.publishArmedLevels();
    }
  }

  /** Drop child legs when parent dies with no position (Alpaca cancels the group). */
  private dropUnboundLegsForParent(parentOrderId: string, parentRecorded: boolean): void {
    const legIds = this.pendingLegs.get(parentOrderId);
    if (!legIds) return;
    if (parentRecorded) return; // legs stay tracked against the open row
    for (const legId of legIds) {
      if (this.active.has(legId)) {
        console.log('[bracketTracker] dropping leg after parent cancel with no fill', {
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
    const row = this.listRows().find(
      (r) => r.status === 'open' && r.brokerOrderId === parentOrderId,
    );
    if (!row) {
      console.error(
        '[bracketTracker] parent filled but no open ledger row for leg bind',
        { parentOrderId, legIds },
      );
      return;
    }
    for (const legId of legIds) {
      const leg = this.active.get(legId);
      if (!leg) {
        console.warn('[bracketTracker] leg missing at bind time', {
          parentOrderId,
          legId,
          rowId: row.id,
        });
        continue;
      }
      leg.rowId = row.id;
      // Parent fill qty is the position size the legs cover.
      leg.qty = row.qty;
      console.log('[bracketTracker] bound protective leg to ledger row', {
        parentOrderId,
        legId,
        rowId: row.id,
        qty: row.qty,
        symbol: row.symbol,
        triggerPrice: this.active.get(legId)?.triggerPrice ?? null,
        protectiveKind: this.active.get(legId)?.protectiveKind ?? null,
      });
    }
    this.pendingLegs.delete(parentOrderId);
    this.publishArmedLevels();
  }

  /** Last-chance bind when a child fill arrives before bindProtectiveLegs ran. */
  private tryBindExitRowId(active: ActiveOrder): void {
    for (const [parentId, legIds] of this.pendingLegs) {
      if (!legIds.includes(active.orderId)) continue;
      const row = this.listRows().find(
        (r) => r.status === 'open' && r.brokerOrderId === parentId,
      );
      if (!row) {
        console.error(
          '[bracketTracker] exit fill before row bind — no open row for parent',
          { parentId, legOrderId: active.orderId },
        );
        return;
      }
      active.rowId = row.id;
      active.qty = row.qty;
      console.log('[bracketTracker] late-bound exit leg rowId', {
        parentId,
        legOrderId: active.orderId,
        rowId: row.id,
      });
      return;
    }
    // Parent already finalized — search open rows by symbol/side.
    const open = this.listRows().find(
      (r) =>
        r.status === 'open' &&
        r.symbol === active.symbol &&
        r.side === active.side,
    );
    if (open) {
      active.rowId = open.id;
      active.qty = open.qty;
      console.log('[bracketTracker] bound exit leg via open symbol/side match', {
        legOrderId: active.orderId,
        rowId: open.id,
        symbol: open.symbol,
      });
    }
  }

  private async handleCanceledOrExpired(
    active: ActiveOrder,
    update: TradeUpdate,
  ): Promise<void> {
    // Finding 11: same single-flight latch as handleFilled.
    if (!this.beginFinalize(active, update.orderId, 'ws_terminal')) return;

    let recorded = false;
    let writeFailed = false;
    try {
      // T1: if real shares executed but the cancel event lacked an avg price,
      // fetch the authoritative fill before recording so partials are never lost.
      if (active.filledQty > 0 && active.filledAvgPrice == null) {
        await this.hydrateFromBroker(active, update.orderId);
      }
      recorded = this.record(active, update.orderId);
      // Parent cancel with a real partial still needs leg→row bind.
      if (recorded && active.kind === 'entry') {
        this.bindProtectiveLegsAfterEntryFill(update.orderId);
      }
    } catch (err) {
      writeFailed = true;
      reportFinalizeFailure({
        active,
        orderId: update.orderId,
        err,
        journal: this.journal,
        notify: this.emit.notify,
      });
    } finally {
      if (active.kind === 'entry') {
        this.dropUnboundLegsForParent(update.orderId, recorded);
      }
      this.active.delete(update.orderId);
      this.emit.orderState({
        orderId: update.orderId,
        state: 'canceled',
        symbol: active.symbol,
        side: active.side,
      });
      this.publishArmedLevels();
    }

    if (recorded) {
      this.emit.ledgerChanged();
    } else if (!active.ledgerRecorded && !writeFailed) {
      // Nothing executed — safe to report a clean cancel. (If another path
      // already recorded the shares, or the write itself failed, stay silent
      // rather than contradict a real fill.)
      this.emit.notify({
        id: randomUUID(),
        kind: 'fill_failed',
        message: `Order ${update.status}: ${active.symbol}`,
        ts: Date.now(),
      });
    }
  }
}

function parseOptionalPrice(raw: string | null | undefined): number | null {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function classifyProtectiveLeg(
  leg: AlpacaOrder,
  stopPrice: number | null,
  takeProfitLimit: number | null,
): 'stop' | 'takeProfit' | null {
  const type = (leg.type ?? '').toLowerCase();
  const stop = parseOptionalPrice(leg.stop_price ?? null);
  const limit = parseOptionalPrice(leg.limit_price);
  if (type.includes('stop')) return 'stop';
  if (
    stop != null &&
    stopPrice != null &&
    Math.abs(stop - stopPrice) < 1e-6
  ) {
    return 'stop';
  }
  if (
    limit != null &&
    takeProfitLimit != null &&
    Math.abs(limit - takeProfitLimit) < 1e-6
  ) {
    return 'takeProfit';
  }
  if (type === 'limit' && takeProfitLimit != null) return 'takeProfit';
  return null;
}
