import { randomUUID } from 'crypto';
import type { AlpacaOrder } from '../broker/rest';
import {
  applyFillSnapshot,
  TERMINAL_ORDER_STATUSES,
  type ActiveOrder,
  type AdvantageFallbackSnapshot,
  type TradeUpdate,
} from './activeOrder';
import { recordLedgerForFills, reportFinalizeFailure } from './fillRecorder';
import type {
  BrokerPort,
  Emitters,
  FillJournalPort,
  LedgerPort,
  QuoteStreamPort,
} from './ports';
import { isTolBreached } from './tolerance';
import type { Quote, Side } from '../../shared/types';

/** Finding 7: reconciliation sweep cadence and minimum order age before polling. */
const SWEEP_INTERVAL_MS = 3_000;
const SWEEP_MIN_AGE_MS = 5_000;

/**
 * RECOVER-100126: how long a trade update waits for the `register()` that
 * claims it before it is escalated as an untracked fill. Generous relative to a
 * submit round trip (hundreds of ms) so a slow broker response never triggers a
 * false alarm, short enough that the operator hears about a real orphan while
 * the position is still on their screen.
 */
const ORPHAN_ALERT_MS = 10_000;
/** Bound on the orphan buffer so foreign/stale order ids cannot grow it forever. */
const ORPHAN_MAX_ORDERS = 200;

/**
 * Owns every order that has been accepted by the broker but not yet finished.
 *
 * Split from OrderEngine because the two halves fail differently: submission is
 * a request/response that either produces an order id or does not, while
 * tracking is a long-lived reconciliation problem across three racing inputs
 * (the trade socket, the cancel response, and the polling sweep). The finalize
 * latch that keeps those three from double-writing the ledger lives here, next
 * to the state it guards.
 */
export class OrderTracker {
  private active = new Map<string, ActiveOrder>();
  private quoteUnsub: (() => void) | null = null;
  private tradeUnsub: (() => void) | null = null;
  private sweepTimer: NodeJS.Timeout | null = null;
  /** Finding 7: single-flight — one sweep pass at a time. */
  private sweepInFlight = false;
  private advantageTimers = new Map<string, NodeJS.Timeout>();
  private onAdvantageFallback: ((snapshot: AdvantageFallbackSnapshot) => Promise<void>) | null =
    null;
  /**
   * RECOVER-100126: trade updates that arrived before `register()` ran.
   *
   * On 2026-10-01 a market cover filled 430ms after submit — inside the window
   * between `submitMarketOrder` resolving and `register()` putting the order in
   * `active`. `onTradeUpdate` looked it up, found nothing, and returned
   * silently. The fill was never journaled, the ledger row stayed open, and the
   * second cover the operator then sent flipped the account from flat to long
   * 1000. The sweep could not recover it either, because `sweepActiveOrders`
   * only iterates `active`.
   *
   * Buffering here turns that race into a replay. Anything still unclaimed
   * after ORPHAN_ALERT_MS is a broker execution this process cannot account
   * for, and is escalated to the operator instead of dropped.
   */
  private orphanUpdates = new Map<string, TradeUpdate[]>();
  private orphanFirstSeenMs = new Map<string, number>();

  constructor(
    private readonly rest: BrokerPort,
    private readonly ws: QuoteStreamPort,
    private readonly ledger: LedgerPort,
    private readonly journal: FillJournalPort,
    private readonly emit: Emitters,
  ) {}

  start(): void {
    // Tol watch needs live ticks; quote storage lives in LedgerCache (ipc.ts).
    this.quoteUnsub = this.ws.onQuote((q) => this.checkTolForActiveOrders(q));
    this.tradeUnsub = this.ws.onTradeUpdate((u) => this.onTradeUpdate(u));
    // Finding 7: the trade WS has no replay, so any terminal event missed
    // during a reconnect gap is recovered by polling.
    this.sweepTimer = setInterval(() => {
      // Cheap, synchronous, and must not be starved by a slow getOrder poll.
      this.sweepOrphanUpdates();
      void this.sweepActiveOrders().catch((err) => {
        console.error('[tracker] sweep failed (swallowed)', err);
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
    for (const timer of this.advantageTimers.values()) {
      clearTimeout(timer);
    }
    this.advantageTimers.clear();
    // Surface anything still buffered before the socket goes away, otherwise a
    // shutdown would swallow exactly the event this buffer exists to catch.
    this.sweepOrphanUpdates({ force: true });
    this.orphanUpdates.clear();
    this.orphanFirstSeenMs.clear();
  }

  setAdvantageFallbackHandler(
    handler: (snapshot: AdvantageFallbackSnapshot) => Promise<void>,
  ): void {
    this.onAdvantageFallback = handler;
  }

  register(order: ActiveOrder): void {
    this.active.set(order.orderId, order);
    if (
      order.advantagePhase === 'improved' &&
      order.advantageFallbackLimit != null &&
      order.advantageTimeoutMs != null &&
      order.advantageTimeoutMs > 0
    ) {
      this.scheduleAdvantageWatch(order.orderId, order.advantageTimeoutMs);
    }
    // Must run after the order is in `active`, or the replayed update orphans
    // itself straight back into the buffer.
    this.replayOrphanUpdates(order);
  }

  /** Shares still working as exits for this symbol+side, for the flat guard. */
  inFlightExitQty(symbol: string, side: Side): number {
    const sym = symbol.toUpperCase();
    let qty = 0;
    for (const a of this.active.values()) {
      if (a.kind !== 'exit') continue;
      if (a.side !== side) continue;
      if (a.symbol.toUpperCase() !== sym) continue;
      qty += Math.max(0, a.qty - a.filledQty);
    }
    return qty;
  }

  /** RECOVER-100126: hand a late-registered order the events it already missed. */
  private replayOrphanUpdates(order: ActiveOrder): void {
    const buffered = this.orphanUpdates.get(order.orderId);
    this.orphanUpdates.delete(order.orderId);
    this.orphanFirstSeenMs.delete(order.orderId);
    if (!buffered || buffered.length === 0) return;
    console.warn('[tracker] replaying trade updates that beat register()', {
      orderId: order.orderId,
      symbol: order.symbol,
      kind: order.kind,
      side: order.side,
      buffered: buffered.length,
      statuses: buffered.map((u) => u.status),
      filledQtys: buffered.map((u) => u.filledQty),
      note: 'the socket outran the submit response — without this buffer these fills were dropped silently',
    });
    for (const update of buffered) this.onTradeUpdate(update);
  }

  /**
   * RECOVER-100126: hold an update whose order is not registered (yet).
   *
   * This is deliberately permissive about what it accepts — `trade_updates` is
   * account-wide, so orders placed from the Alpaca UI land here too. Those are
   * discarded by the sweep below once they age out with nothing executed; only
   * an orphan that actually moved shares raises an alarm.
   */
  private bufferOrphanUpdate(update: TradeUpdate): void {
    const existing = this.orphanUpdates.get(update.orderId);
    if (!existing && this.orphanUpdates.size >= ORPHAN_MAX_ORDERS) {
      console.error('[tracker] orphan trade-update buffer full — dropping update', {
        orderId: update.orderId,
        symbol: update.symbol,
        status: update.status,
        filledQty: update.filledQty,
        buffered: this.orphanUpdates.size,
      });
      return;
    }
    const list = existing ?? [];
    list.push(update);
    this.orphanUpdates.set(update.orderId, list);
    if (!this.orphanFirstSeenMs.has(update.orderId)) {
      this.orphanFirstSeenMs.set(update.orderId, Date.now());
    }
    console.warn('[tracker] trade update for an unregistered order — buffered', {
      orderId: update.orderId,
      symbol: update.symbol,
      side: update.side,
      event: update.event,
      status: update.status,
      filledQty: update.filledQty,
      filledAvgPrice: update.filledAvgPrice,
      buffered: list.length,
      trackedOrders: this.active.size,
      note: 'either a submit response still in flight, or an order this app did not place',
    });
  }

  /**
   * Retire buffered updates that no `register()` ever claimed.
   *
   * Nothing executed → it was someone else's order, drop it quietly. Shares
   * executed → real money moved with no ledger row and no journal row behind
   * it, and that must reach the operator, not just the log.
   */
  private sweepOrphanUpdates(opts?: { force?: boolean }): void {
    if (this.orphanUpdates.size === 0) return;
    const now = Date.now();
    for (const [orderId, updates] of [...this.orphanUpdates]) {
      const firstSeenMs = this.orphanFirstSeenMs.get(orderId) ?? now;
      const ageMs = now - firstSeenMs;
      if (!opts?.force && ageMs < ORPHAN_ALERT_MS) continue;
      this.orphanUpdates.delete(orderId);
      this.orphanFirstSeenMs.delete(orderId);

      const last = updates[updates.length - 1];
      if (!last) continue;
      const executedQty = updates.reduce((max, u) => Math.max(max, u.filledQty), 0);
      if (executedQty <= 0) {
        console.log('[tracker] discarding unclaimed trade updates — nothing executed', {
          orderId,
          symbol: last.symbol,
          side: last.side,
          statuses: updates.map((u) => u.status),
          ageMs,
        });
        continue;
      }

      const avgPrice = updates.reduce<number | null>(
        (acc, u) => (u.filledAvgPrice != null ? u.filledAvgPrice : acc),
        null,
      );
      console.error(
        '[tracker] UNCLAIMED FILL — broker executed shares for an order this process never registered',
        {
          orderId,
          symbol: last.symbol,
          side: last.side,
          executedQty,
          filledAvgPrice: avgPrice,
          lastStatus: last.status,
          events: updates.map((u) => u.event),
          ageMs,
          trackedOrders: this.active.size,
          note: 'no ledger row and no fill-journal row exists for this execution — reconcile against the broker',
        },
      );
      this.emit.notify({
        id: randomUUID(),
        kind: 'error',
        message:
          `UNTRACKED FILL: ${last.symbol} ${last.side} ${executedQty} sh executed at the broker ` +
          `(order ${orderId.slice(0, 8)}…${avgPrice != null ? ` @ ${avgPrice}` : ''}) but this app never tracked it. ` +
          `It is NOT in your ledger. Run Sync Alpaca before trading ${last.symbol} again.`,
        ts: Date.now(),
        requiresAck: true,
        ackPriority: 'position',
      });
    }
  }

  private scheduleAdvantageWatch(orderId: string, timeoutMs: number): void {
    this.clearAdvantageWatch(orderId);
    const timer = setTimeout(() => {
      this.advantageTimers.delete(orderId);
      void this.onAdvantageTimeout(orderId).catch((err) => {
        console.error('[tracker] advantage timeout failed (swallowed)', orderId, err);
      });
    }, timeoutMs);
    this.advantageTimers.set(orderId, timer);
    console.log('[tracker] advantage watch scheduled', { orderId, timeoutMs });
  }

  private clearAdvantageWatch(orderId: string): void {
    const timer = this.advantageTimers.get(orderId);
    if (timer) {
      clearTimeout(timer);
      this.advantageTimers.delete(orderId);
    }
  }

  private async onAdvantageTimeout(orderId: string): Promise<void> {
    const active = this.active.get(orderId);
    if (!active) return;
    if (active.finalizing || active.cancelInFlight) return;
    if (active.advantagePhase !== 'improved') return;
    if (active.filledQty > 0) {
      console.log('[tracker] advantage timeout skipped — partial fill in progress', {
        orderId,
        filledQty: active.filledQty,
      });
      return;
    }
    console.log('[tracker] advantage timeout — canceling improved rest for touch fallback', {
      orderId,
      symbol: active.symbol,
      kind: active.kind,
      fallbackLimit: active.advantageFallbackLimit,
    });
    await this.cancelForAdvantageFallback(orderId, active);
  }

  get(orderId: string): ActiveOrder | undefined {
    return this.active.get(orderId);
  }

  /** Finding 1: is there already a live exit order working this ledger row? */
  findActiveExitForRow(rowId: string): ActiveOrder | null {
    for (const a of this.active.values()) {
      if (a.kind === 'exit' && a.rowId === rowId) return a;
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
        console.error('[tracker] submit handleFilled failed (swallowed)', order.id, err);
      });
      return;
    }
    if (order.status === 'canceled' || order.status === 'expired') {
      void this.handleCanceledOrExpired(active, update).catch((err) => {
        console.error(
          '[tracker] submit handleCanceledOrExpired failed (swallowed)',
          order.id,
          err,
        );
      });
      return;
    }
    if (order.status !== 'partially_filled' || filledQty <= 0) return;

    if (!allowPartialFill && filledQty < requestedQty) {
      console.warn('[tracker] full-only partial on submit — canceling remainder', {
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
          '[tracker] full_only cancel after submit failed (swallowed)',
          order.id,
          err,
        );
      });
      return;
    }

    console.log(
      '[tracker] allow-partial immediate partial — resting for remainder until fill/Tol',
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
      console.log('[tracker] cancelManual', {
        orderId,
        symbol: active.symbol,
        kind: active.kind,
        qty: active.qty,
      });
      await this.cancelActiveOrder(orderId, active, 'manual', 'Canceled by user');
      return { ok: true, orderId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[tracker] cancelManual failed', orderId, message);
      return { ok: false, error: message };
    }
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

      console.log('[tracker] tol breach — requesting cancel', {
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
        console.error('[tracker] tol cancel failed (swallowed)', orderId, err);
      });
    }
  }

  private async cancelForAdvantageFallback(
    orderId: string,
    active: ActiveOrder,
  ): Promise<void> {
    if (!this.active.has(orderId)) return;
    if (active.finalizing) return;
    if (active.cancelInFlight) return;

    this.clearAdvantageWatch(orderId);
    active.cancelInFlight = true;
    try {
      const result = await this.rest.cancelOrder(orderId);
      if (!this.active.has(orderId)) return;

      if (result.status === 'rate_limited' || result.status === 'timeout') {
        active.cancelBackoffUntil = Date.now() + result.retryAfterMs;
        active.cancelInFlight = false;
        console.warn('[tracker] advantage cancel backed off — will retry on next timeout', {
          orderId,
          retryAfterMs: result.retryAfterMs,
        });
        this.scheduleAdvantageWatch(orderId, Math.max(50, result.retryAfterMs));
        return;
      }

      if (result.status === 'failed') {
        active.cancelInFlight = false;
        this.emit.notify({
          id: randomUUID(),
          kind: 'error',
          message: `Advantage fallback cancel failed (${result.statusCode}): ${result.body}`,
          ts: Date.now(),
        });
        return;
      }

      await this.hydrateFromBroker(active, orderId);

      if (active.filledQty > 0) {
        if (!this.beginFinalize(active, orderId, 'cancel_sync')) return;
        let recorded = false;
        try {
          recorded = this.record(active, orderId);
        } catch (err) {
          reportFinalizeFailure({
            active,
            orderId,
            err,
            journal: this.journal,
            notify: this.emit.notify,
          });
        } finally {
          this.active.delete(orderId);
          this.emit.orderState({
            orderId,
            state: 'filled',
            symbol: active.symbol,
            side: active.side,
            message: 'Filled at improved price during advantage window',
          });
          if (recorded) this.emit.ledgerChanged();
        }
        return;
      }

      const fallbackLimit = active.advantageFallbackLimit;
      const snapshot: AdvantageFallbackSnapshot = {
        symbol: active.symbol,
        side: active.side,
        qty: active.qty,
        fallbackLimit: fallbackLimit ?? active.entry,
        advantageEntryContext: active.advantageEntryContext,
        advantageExitContext: active.advantageExitContext,
      };

      if (!this.beginFinalize(active, orderId, 'cancel_sync')) return;
      this.active.delete(orderId);
      this.emit.orderState({
        orderId,
        state: 'canceled',
        symbol: active.symbol,
        side: active.side,
        message: 'No fill at improved price — re-submitting at touch',
      });
      this.emit.notify({
        id: randomUUID(),
        kind: 'info',
        message: `${active.symbol}: no fill at 1¢ advantage — retry at touch ${fallbackLimit?.toFixed(2) ?? active.entry.toFixed(2)}`,
        ts: Date.now(),
      });

      const handler = this.onAdvantageFallback;
      if (handler) {
        await handler(snapshot);
      } else {
        console.error('[tracker] advantage fallback handler missing — touch resubmit skipped', {
          orderId,
          symbol: active.symbol,
        });
      }
    } catch (err) {
      if (this.active.has(orderId)) {
        active.cancelInFlight = false;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.emit.notify({
        id: randomUUID(),
        kind: 'error',
        message: `Advantage fallback failed: ${message}`,
        ts: Date.now(),
      });
      console.error('[tracker] cancelForAdvantageFallback error', orderId, message);
    }
  }

  private async cancelActiveOrder(
    orderId: string,
    active: ActiveOrder,
    reason: 'tol' | 'manual' | 'full_only',
    stateMessage: string,
  ): Promise<void> {
    this.clearAdvantageWatch(orderId);
    if (!this.active.has(orderId)) return;
    if (active.finalizing) {
      console.log('[tracker] cancel skipped — order is finalizing', { orderId, reason });
      if (reason === 'manual') {
        throw new Error('Order is already completing — cancel no longer possible');
      }
      return;
    }
    if (active.cancelInFlight) {
      console.log('[tracker] cancel skipped — already in flight', { orderId, reason });
      if (reason === 'manual') {
        throw new Error('Cancel already in progress for this order');
      }
      return;
    }
    const now = Date.now();
    if (active.cancelBackoffUntil > now) {
      console.log('[tracker] cancel skipped — backoff', {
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
            ? '[tracker] cancel timed out — backing off'
            : '[tracker] cancel rate limited — backing off',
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
      console.log('[tracker] cancel resolved', {
        orderId,
        reason,
        cancelStatus: result.status,
      });
      const owned = await this.syncLedgerFromBroker(orderId, active, reason);
      if (!owned) {
        // Finding 11: another finalize path (WS terminal event) owns this order
        // and will emit its own state. Emitting 'canceled' here would contradict
        // a fill that is still being recorded.
        console.log('[tracker] cancel resolved but finalize owned elsewhere', {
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
      console.error('[tracker] cancelActiveOrder unexpected error', orderId, message);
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
          console.warn('[tracker] sweep getOrder failed — retrying next pass', {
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
        console.log('[tracker] sweep check', {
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
            console.warn('[tracker] sweep finalizing missed FILL', { orderId });
            await this.handleFilled(active, update);
          } else {
            console.warn('[tracker] sweep finalizing missed terminal state', {
              orderId,
              status: order.status,
            });
            await this.handleCanceledOrExpired(active, update);
          }
        } catch (err) {
          console.error(
            '[tracker] sweep finalize failed — will retry next pass',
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
      console.log('[tracker] hydrateFromBroker', {
        orderId,
        status: order.status,
        terminal: TERMINAL_ORDER_STATUSES.has(order.status),
        filledQty: active.filledQty,
        filledAvgPrice: active.filledAvgPrice,
      });
      return { status: order.status };
    } catch (err) {
      console.error('[tracker] hydrateFromBroker failed', orderId, err);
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
      console.log('[tracker] finalize skipped — already finalizing', {
        orderId,
        path,
        kind: active.kind,
        ledgerRecorded: active.ledgerRecorded,
      });
      return false;
    }
    active.finalizing = true;
    console.log('[tracker] finalize claimed', {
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
    return recordLedgerForFills({
      active,
      orderId,
      ledger: this.ledger,
      journal: this.journal,
      notify: this.emit.notify,
    });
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

      // RECOVER-100126 / 2026-10-05 incident. A refused cancel does NOT mean
      // the order stopped. Alpaca answers 422 both for an order that is already
      // terminal AND for one that is mid-execution and therefore no longer
      // cancelable — `already_terminal` covers both and cannot tell them apart.
      //
      // Finalizing here on a still-working order records its INSTANTANEOUS
      // filled_qty as if it were final and deletes the order from `active`, so
      // every share that fills afterwards is abandoned. That is exactly how a
      // 1000-share RGTI cover was booked as 496 on 2026-10-05: Alpaca paper
      // injected a 496/504 split, a cancel landed between the two executions,
      // and the ledger was left showing a 504 phantom short against a broker
      // that was already flat.
      //
      // Leave it in `active` instead and let the trade socket or the reconcile
      // sweep finish it. Those paths only act on a genuinely terminal status.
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
      // The one exception is the still-working case above, which deliberately
      // keeps the order so it can be finalized for real.
      if (!stillWorking) this.active.delete(orderId);
    }

    if (stillWorking) {
      // Release both latches or the order wedges: `finalizing` blocks the WS
      // terminal handler, and `cancelInFlight` excludes it from the sweep.
      active.finalizing = false;
      active.cancelInFlight = false;
      console.warn(
        '[tracker] cancel-sync: broker order is still working — NOT finalized, left tracked',
        {
          orderId,
          reason,
          kind: active.kind,
          symbol: active.symbol,
          filledSoFar: active.filledQty,
          qty: active.qty,
          note: 'cancel was refused because the order is already executing; the fill will complete',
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
    // NONDESTRUCTIVE 2026-10-01 (RECOVER-100126) — previous line, kept for reference:
    //   if (!active) return;
    // That silent return is how `trader-exit-820e7a53` was lost: a real fill,
    // no journal row, no ledger write, no error, no notification. Buffer it so
    // a `register()` that is still a few ms behind the socket can claim it.
    if (!active) {
      this.bufferOrphanUpdate(update);
      return;
    }

    applyFillSnapshot(active, update);

    if (
      update.status === 'partially_filled' &&
      active.kind === 'entry' &&
      !active.allowPartialFill &&
      active.filledQty > 0 &&
      active.filledQty < active.qty
    ) {
      console.warn('[tracker] full-only partial detected — canceling remainder', {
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
        console.error('[tracker] full_only cancel failed (swallowed)', update.orderId, err);
      });
      return;
    }

    // Non-terminal events (e.g. 'new') only refresh the snapshot above; we
    // record on terminal states to avoid duplicate rows.
    if (update.status === 'filled') {
      void this.handleFilled(active, update).catch((err) => {
        console.error('[tracker] ws handleFilled failed (swallowed)', update.orderId, err);
      });
      return;
    }
    if (update.status === 'canceled' || update.status === 'expired') {
      void this.handleCanceledOrExpired(active, update).catch((err) => {
        console.error(
          '[tracker] ws handleCanceledOrExpired failed (swallowed)',
          update.orderId,
          err,
        );
      });
    }
  }

  private async handleFilled(active: ActiveOrder, update: TradeUpdate): Promise<void> {
    this.clearAdvantageWatch(update.orderId);
    // Finding 11: latch before the hydrate await. Two entrants reach here for
    // the same order (submit snapshot + WS 'filled', or WS + reconcile sweep);
    // `ledgerRecorded` is set only after the write, so it cannot gate the await.
    if (!this.beginFinalize(active, update.orderId, 'ws_filled')) return;

    let recorded = false;
    try {
      // 'filled' is terminal and complete; hydrate only if the event somehow
      // arrived without an avg price (never fabricate — fetch the real value).
      if (active.filledAvgPrice == null) {
        await this.hydrateFromBroker(active, update.orderId);
      }
      recorded = this.record(active, update.orderId);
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
    }
  }

  private async handleCanceledOrExpired(
    active: ActiveOrder,
    update: TradeUpdate,
  ): Promise<void> {
    this.clearAdvantageWatch(update.orderId);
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
      this.active.delete(update.orderId);
      this.emit.orderState({
        orderId: update.orderId,
        state: 'canceled',
        symbol: active.symbol,
        side: active.side,
      });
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
