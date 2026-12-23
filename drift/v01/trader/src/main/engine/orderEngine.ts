import { randomUUID } from 'crypto';
import type { AlpacaOrder } from '../broker/rest';
import { formatLimitPrice } from '../broker/rest';
import type { ActiveOrder, AdvantageFallbackSnapshot } from './activeOrder';
import { applyAdvantageToEntryLimit, applyAdvantageToExitLimit } from './advantagePricing';
import { resolveEntryLimit } from './entryPricing';
import { OrderTracker } from './orderTracker';
import type {
  BrokerPort,
  ClockPort,
  Emitters,
  FillJournalPort,
  LedgerPort,
  QuoteStreamPort,
} from './ports';
import { QuoteSource } from './quoteSource';
import { isMarketable } from './tolerance';
import type {
  ExitOrderOptions,
  LedgerRow,
  OrderRequest,
  Quote,
  Side,
} from '../../shared/types';

type OrderOutcome = { ok: boolean; orderId?: string; error?: string };

/**
 * Submits orders. Everything after the broker accepts one belongs to
 * OrderTracker.
 *
 * The single rule that shapes this file: no order is sent without a price whose
 * age has been verified. Both submit paths obtain that price before they touch
 * the broker, and both abort rather than guess — an outage produces a blocked
 * click and an instruction to use the Alpaca UI, never a blind order.
 */
export class OrderEngine {
  private readonly quotes: QuoteSource;
  private readonly tracker: OrderTracker;
  /**
   * Finding 1: rowIds with an exit submit in flight. Reserved SYNCHRONOUSLY
   * before the submit round trip, because the tracker is only populated after
   * the broker responds — a check against tracked orders alone cannot see a
   * sibling click that is still awaiting its own submit.
   */
  private exitInFlightRowIds = new Set<string>();

  constructor(
    private readonly rest: BrokerPort,
    private readonly clock: ClockPort,
    ws: QuoteStreamPort,
    private readonly ledger: LedgerPort,
    /** Append-only execution log. Survives the ledger rebuild that sync performs. */
    private readonly journal: FillJournalPort,
    private readonly emit: Emitters,
    /**
     * Seeded from config and surfaced to the UI via `defaults:get`. The engine
     * never reads it: every order carries the tol the operator actually had on
     * screen, in `OrderRequest.tol`. Kept as a parameter so the config value has
     * one owner and the wiring in ipc.ts stays honest about where it came from.
     */
    readonly defaultTol = 0.005,
    // T7: single latestQuote owner is LedgerCache in ipc.ts; engine reads via this.
    getSharedQuote: () => Quote | null = () => null,
  ) {
    this.quotes = new QuoteSource(rest, ws, getSharedQuote, emit.notify);
    this.tracker = new OrderTracker(rest, ws, ledger, journal, emit);
    this.tracker.setAdvantageFallbackHandler((snapshot) =>
      this.handleAdvantageFallback(snapshot),
    );
  }

  start(): void {
    this.tracker.start();
  }

  stop(): void {
    this.tracker.stop();
  }

  async placeLong(req: OrderRequest): Promise<OrderOutcome> {
    return this.placeEntry('long', req);
  }

  async placeShort(req: OrderRequest): Promise<OrderOutcome> {
    return this.placeEntry('short', req);
  }

  async cover(rowId: string, opts?: ExitOrderOptions): Promise<OrderOutcome> {
    const row = this.ledger.get(rowId);
    if (!row) return { ok: false, error: 'Row not found' };
    if (row.status !== 'open') return { ok: false, error: 'Row is not open' };
    if (row.side !== 'short') {
      return { ok: false, error: 'Cover is for short positions' };
    }
    return this.placeExit(row, 'cover', opts);
  }

  async sell(rowId: string, opts?: ExitOrderOptions): Promise<OrderOutcome> {
    const row = this.ledger.get(rowId);
    if (!row) return { ok: false, error: 'Row not found' };
    if (row.status !== 'open') return { ok: false, error: 'Row is not open' };
    if (row.side !== 'long') return { ok: false, error: 'Sell is for long positions' };
    return this.placeExit(row, 'sell', opts);
  }

  async cancelManual(orderId: string): Promise<OrderOutcome> {
    return this.tracker.cancelManual(orderId);
  }

  private async placeEntry(side: Side, req: OrderRequest): Promise<OrderOutcome> {
    try {
      if (!(await this.clock.isRegularOpen())) {
        return { ok: false, error: 'Market Closed — trading disabled' };
      }

      const symbol = req.symbol.toUpperCase();
      const brokerSide = side === 'long' ? 'buy' : 'sell';
      const fillMode = req.allowPartialFill ? 'partial_ok' : 'full_only';
      const tif = req.allowPartialFill ? 'day' : 'fok';

      const priced = await resolveEntryLimit({
        side,
        req,
        symbol,
        quotes: this.quotes,
      });
      if (!priced.ok) return { ok: false, error: priced.error };

      const { entry, limitPrice, quote, pricingMeta, effectiveTol, requestedTol, tickSize } =
        priced;

      const advantage = applyAdvantageToEntryLimit({
        req,
        side,
        touchLimit: limitPrice,
      });
      if (!advantage.ok) return { ok: false, error: advantage.error };

      const submitLimit = advantage.submitLimit;
      const marketable = isMarketable({
        brokerSide,
        limitPrice: submitLimit,
        bid: quote.bid,
        ask: quote.ask,
      });

      console.log('[orderEngine] placeEntry', {
        side,
        symbol,
        qty: req.qty,
        bid: quote.bid,
        ask: quote.ask,
        entry,
        tol: effectiveTol,
        requestedTol,
        tolClamped: effectiveTol > requestedTol,
        tickSize,
        touchLimit: limitPrice,
        limitPrice: submitLimit,
        limitFormatted: formatLimitPrice(submitLimit),
        fillMode,
        tif,
        allowPartialFill: req.allowPartialFill,
        marketable,
        advantageActive: advantage.active,
        advantageFallback: advantage.fallbackLimit,
        advantageTimeoutMs: advantage.timeoutMs,
        ...pricingMeta,
      });

      if (!marketable) {
        console.warn(
          '[orderEngine] placeEntry limit not marketable at submit — immediate fill unlikely',
          {
            side,
            symbol,
            limitPrice: submitLimit,
            bid: quote.bid,
            ask: quote.ask,
            tif,
            fillMode,
            immediateEntry: req.immediateEntry === true,
            limitMode: pricingMeta.limitMode,
          },
        );
        // RECOVER-100126: this condition used to be log-only. Under fok the
        // broker kills the order on arrival and the operator saw a generic
        // "Order canceled" with no cause — indistinguishable from the button
        // doing nothing. Name the cause at submit, while it is still actionable.
        //
        // `info`, not `error`: store.ts flips pendingOrder to 'rejected' on an
        // error notify that has no orderId yet, and this order has not been
        // rejected — it is about to be submitted and may still fill if the book
        // comes back. No requiresAck for the same reason; if it does die, the
        // existing fill_failed notification is the one that latches.
        this.emit.notify({
          id: randomUUID(),
          kind: 'info',
          message: req.allowPartialFill
            ? `${symbol} ${side.toUpperCase()} limit ${formatLimitPrice(submitLimit)} is behind the book (${quote.bid}/${quote.ask}) — it will REST, not fill immediately.`
            : `${symbol} ${side.toUpperCase()} limit ${formatLimitPrice(submitLimit)} is behind the book (${quote.bid}/${quote.ask}), and Full only (FOK) kills a limit the book has left — expect this order to be canceled unfilled. Switch to Allow partial to rest for it.`,
          ts: Date.now(),
        });
      }

      const advantageNote = advantage.active
        ? ` · 1¢ adv ${formatLimitPrice(submitLimit)}→${formatLimitPrice(advantage.fallbackLimit)} in ${advantage.timeoutMs}ms`
        : '';

      this.emit.notify({
        id: randomUUID(),
        kind: 'requested',
        message: `${side.toUpperCase()} ${req.qty} ${symbol} lim ${formatLimitPrice(submitLimit)} (click ${entry.toFixed(2)}, Tol±${effectiveTol}${
          effectiveTol > requestedTol ? ` clamped from ${requestedTol}` : ''
        }) · ${fillMode}/${tif}${
          req.immediateEntry
            ? ' · immediate click touch'
            : pricingMeta.smartEntry
              ? ` · smart ${pricingMeta.limitMode}/${pricingMeta.sampleMs}ms`
              : ''
        }${advantageNote}`,
        ts: Date.now(),
      });

      // Finding 6: idempotency key — if the submit response is lost, we query
      // the broker by this key and adopt the live order instead of dropping it.
      const clientOrderId = `trader-entry-${randomUUID()}`;
      let order: AlpacaOrder;
      try {
        order = await this.rest.submitOrder({
          symbol,
          qty: req.qty,
          side: brokerSide,
          limitPrice: submitLimit,
          allowPartialFill: req.allowPartialFill,
          clientOrderId,
        });
      } catch (submitErr) {
        const recovered = await this.recoverOrderByClientId(
          clientOrderId,
          'entry',
          symbol,
          submitErr,
        );
        if (!recovered) throw submitErr;
        order = recovered;
      }

      const submitFilledQty = Number(order.filled_qty ?? 0);
      console.log('[orderEngine] placeEntry broker accept', {
        orderId: order.id,
        status: order.status,
        filledQty: submitFilledQty,
        filledAvgPrice: order.filled_avg_price,
        allowPartialFill: req.allowPartialFill,
        tif,
        immediateFill: submitFilledQty > 0,
        immediatePartial: submitFilledQty > 0 && submitFilledQty < req.qty,
      });

      const active: ActiveOrder = {
        orderId: order.id,
        symbol,
        side,
        entry,
        // Finding 3: the watch must enforce the SAME tol that was quoted to the
        // user and used for pricing, not the raw sub-tick request.
        tol: effectiveTol,
        clickPrice: entry,
        qty: req.qty,
        kind: 'entry',
        filledQty: submitFilledQty > 0 ? submitFilledQty : 0,
        filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
        ledgerRecorded: false,
        allowPartialFill: req.allowPartialFill,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        clientOrderId,
        createdAtMs: Date.now(),
        finalizing: false,
        ...(advantage.active
          ? {
              advantagePhase: 'improved' as const,
              advantageFallbackLimit: advantage.fallbackLimit,
              advantageTimeoutMs: advantage.timeoutMs,
              advantageEntryContext: { req, side, effectiveTol },
            }
          : {}),
      };
      // RECOVER-100126: 'submitted' is emitted BEFORE register, not after.
      // The broker has already accepted, so it is true at this point — and
      // register() can now emit a terminal state synchronously when it replays
      // a fill that beat the submit response. The renderer applies 'submitted'
      // unconditionally (store.ts onOrderState), so a 'submitted' landing after
      // a 'filled' would pin pendingOrder in-flight forever and lock the row.
      this.emit.orderState({
        orderId: order.id,
        state: 'submitted',
        symbol,
        side,
      });

      this.tracker.register(active);

      await this.tracker.applySubmitSnapshot({
        active,
        order,
        requestedQty: req.qty,
        allowPartialFill: req.allowPartialFill,
      });

      return { ok: true, orderId: order.id };
    } catch (err) {
      return this.fail(err);
    }
  }

  private async placeExit(
    row: LedgerRow,
    action: 'cover' | 'sell',
    opts?: ExitOrderOptions,
  ): Promise<OrderOutcome> {
    // Finding 1 — the main process is authoritative on double-exit. Both checks
    // run before any await so a rapid double-click cannot interleave: the
    // reservation covers the submit round trip, the tracker covers the order
    // once registered. Without this, two Cover clicks place two real market
    // orders for row.qty each and the second fill has no row to close.
    const liveExit = this.tracker.findActiveExitForRow(row.id);
    if (liveExit || this.exitInFlightRowIds.has(row.id)) {
      console.warn('[orderEngine] placeExit rejected — exit already in flight for row', {
        rowId: row.id,
        symbol: row.symbol,
        action,
        existingOrderId: liveExit?.orderId ?? '(submit in flight)',
      });
      return {
        ok: false,
        error: `An exit for this ${row.symbol} row is already in flight`,
      };
    }
    this.exitInFlightRowIds.add(row.id);
    console.log('[orderEngine] placeExit reserved row', {
      rowId: row.id,
      symbol: row.symbol,
      action,
      qty: row.qty,
      reservedRows: this.exitInFlightRowIds.size,
    });

    try {
      if (!(await this.clock.isRegularOpen())) {
        return { ok: false, error: 'Market Closed — trading disabled' };
      }

      const brokerSide = row.side === 'long' ? 'sell' : 'buy';

      // NEVER submit an exit without a live price. If no fresh quote can be had
      // from the stream or REST, this throws and the order is not sent — the
      // operator is told to close in the Alpaca UI instead of trading blind.
      //
      // RECOVER-100126: the position read rides alongside the quote read rather
      // than after it, so the flat guard below costs no extra latency on a path
      // whose whole purpose is getting out fast.
      const [quote, available] = await Promise.all([
        this.quotes.require(row.symbol, action, row.qty),
        this.availableToClose(row),
      ]);

      // RECOVER-100126 — cross-through-flat guard.
      // On 2026-10-01 a second cover was accepted for a short that the first
      // cover had already closed. With nothing left to buy back, the order did
      // not close anything: it OPENED a long 1000 that the operator did not
      // know about until a Sync Alpaca found it 4 minutes later.
      //
      // `availableToClose` fails OPEN (returns null) when the broker cannot be
      // read. An exit must never be blocked by an API hiccup; this refuses only
      // on a definite answer from the broker.
      let exitQty = row.qty;
      if (available != null && available <= 0) {
        const wouldOpen = row.side === 'long' ? 'SHORT' : 'LONG';
        console.error('[orderEngine] placeExit refused — would cross through flat', {
          rowId: row.id,
          symbol: row.symbol,
          action,
          rowSide: row.side,
          rowQty: row.qty,
          brokerAvailable: available,
          note: 'ledger row is open but the broker holds nothing on this side',
        });
        return {
          ok: false,
          error:
            `${row.symbol}: the broker holds no ${row.side} shares left to ${action}. ` +
            `This order would have OPENED a ${wouldOpen} ${row.qty}, so it was not sent. ` +
            `The ledger row is stale — run Sync Alpaca.`,
        };
      }
      if (available != null && available < row.qty) {
        console.warn('[orderEngine] placeExit clamped to broker exposure', {
          rowId: row.id,
          symbol: row.symbol,
          action,
          rowQty: row.qty,
          brokerAvailable: available,
          submitting: available,
        });
        // `info` + requiresAck, not `error`: this fires BEFORE the submit, and
        // store.ts flips pendingOrder to 'rejected' on an error notify that has
        // no orderId yet. That would terminalize the banner mid-click and, worse,
        // briefly unlock the row's Cover button — the exact double-exit window
        // this whole change exists to close. The latched position alert carries
        // the severity; the chip colour does not.
        this.emit.notify({
          id: randomUUID(),
          kind: 'info',
          message:
            `${row.symbol}: ledger row shows ${row.qty} sh but the broker holds only ${available}. ` +
            `${action.toUpperCase()} clamped to ${available} so it cannot cross through flat. Run Sync Alpaca.`,
          ts: Date.now(),
          requiresAck: true,
          ackPriority: 'position',
        });
        exitQty = available;
      }

      const mark = row.side === 'long' ? quote.bid : quote.ask;
      const advantageOn = opts?.advantageEntry ?? false;
      const advantage = applyAdvantageToExitLimit({
        rowSide: row.side,
        touch: mark,
        advantageEntry: advantageOn,
        advantageTimeoutMs: opts?.advantageTimeoutMs,
      });

      if (advantage.active) {
        const submitLimit = advantage.submitLimit;
        this.emit.notify({
          id: randomUUID(),
          kind: 'requested',
          message: `${action.toUpperCase()} ${exitQty} ${row.symbol} lim ${formatLimitPrice(submitLimit)} · 1¢ adv → touch ${formatLimitPrice(advantage.fallbackLimit)} in ${advantage.timeoutMs}ms`,
          ts: Date.now(),
        });

        const clientOrderId = `trader-exit-${randomUUID()}`;
        let order: AlpacaOrder;
        try {
          order = await this.rest.submitOrder({
            symbol: row.symbol,
            qty: exitQty,
            side: brokerSide,
            limitPrice: submitLimit,
            allowPartialFill: true,
            clientOrderId,
          });
        } catch (submitErr) {
          const recovered = await this.recoverOrderByClientId(
            clientOrderId,
            'exit',
            row.symbol,
            submitErr,
          );
          if (!recovered) throw submitErr;
          order = recovered;
        }

        const submitFilledQty = Number(order.filled_qty ?? 0);
        const activeExit: ActiveOrder = {
          orderId: order.id,
          symbol: row.symbol,
          side: row.side,
          entry: mark,
          tol: 0,
          clickPrice: mark,
          // Deliberately the ROW size, not the (possibly clamped) submitted
          // size: fillRecorder compares filledQty against this to decide
          // close-vs-partial-close, so a clamped exit must read as a partial.
          qty: row.qty,
          kind: 'exit',
          rowId: row.id,
          filledQty: submitFilledQty > 0 ? submitFilledQty : 0,
          filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
          ledgerRecorded: false,
          allowPartialFill: true,
          cancelInFlight: false,
          cancelBackoffUntil: 0,
          clientOrderId,
          createdAtMs: Date.now(),
          finalizing: false,
          advantagePhase: 'improved',
          advantageFallbackLimit: advantage.fallbackLimit,
          advantageTimeoutMs: advantage.timeoutMs,
          advantageExitContext: {
            rowId: row.id,
            action,
            brokerSide,
          },
        };
        // Ordered before register — see placeEntry for why.
        this.emit.orderState({
          orderId: order.id,
          state: 'submitted',
          symbol: row.symbol,
          side: row.side,
        });

        this.tracker.register(activeExit);

        await this.tracker.applySubmitSnapshot({
          active: activeExit,
          order,
          requestedQty: exitQty,
          allowPartialFill: true,
        });

        return { ok: true, orderId: order.id };
      }

      this.emit.notify({
        id: randomUUID(),
        kind: 'requested',
        message: `${action.toUpperCase()} ${exitQty} ${row.symbol} @ market (~${mark.toFixed(2)})`,
        ts: Date.now(),
      });

      // D1 / T4 — exits intentionally use MARKET (not marketable-limit): immediate
      // fill to mitigate open-position risk. Slippage on the close is accepted.
      // Still gated by clock.isRegularOpen() above; submitMarketOrder sets
      // extended_hours:false (see broker/rest.ts submitMarketOrder).
      // Finding 6: market exits are the most dangerous place to lose a submit
      // response — they fill essentially for certain. Idempotency key + adopt.
      const clientOrderId = `trader-exit-${randomUUID()}`;
      let order: AlpacaOrder;
      try {
        order = await this.rest.submitMarketOrder({
          symbol: row.symbol,
          qty: exitQty,
          side: brokerSide,
          clientOrderId,
        });
      } catch (submitErr) {
        const recovered = await this.recoverOrderByClientId(
          clientOrderId,
          'exit',
          row.symbol,
          submitErr,
        );
        if (!recovered) throw submitErr;
        order = recovered;
      }

      // RECOVER-100126: seed from the submit response rather than zeros. A
      // market exit is routinely already `filled` by the time this resolves,
      // and zeros here meant the only record of those shares was a socket
      // event that had, by then, already been discarded.
      const marketFilledQty = Number(order.filled_qty ?? 0);
      const activeMarketExit: ActiveOrder = {
        orderId: order.id,
        symbol: row.symbol,
        side: row.side,
        entry: mark,
        tol: 0,
        clickPrice: mark,
        // Row size, not the submitted (possibly clamped) size — see the
        // advantage path above for why fillRecorder needs it this way.
        qty: row.qty,
        kind: 'exit',
        rowId: row.id,
        filledQty: Number.isFinite(marketFilledQty) && marketFilledQty > 0 ? marketFilledQty : 0,
        filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
        ledgerRecorded: false,
        allowPartialFill: false,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        clientOrderId,
        createdAtMs: Date.now(),
        finalizing: false,
      };
      // Ordered before register — see placeEntry for why.
      this.emit.orderState({
        orderId: order.id,
        state: 'submitted',
        symbol: row.symbol,
        side: row.side,
      });

      this.tracker.register(activeMarketExit);

      // RECOVER-100126: this was the ONLY submit path in the engine that never
      // reconciled the broker's own submit response — placeEntry and the
      // advantage-exit path above both do. A market exit that came back already
      // `filled` therefore depended entirely on the trade socket, and if that
      // event had already been discarded (see OrderTracker.onTradeUpdate) the
      // execution was lost: no journal row, no ledger write, no notification.
      //
      // allowPartialFill is true here on purpose: a market order cannot be
      // "full only", so a partial must be recorded against the row, never
      // canceled as a full-only violation.
      await this.tracker.applySubmitSnapshot({
        active: activeMarketExit,
        order,
        requestedQty: exitQty,
        allowPartialFill: true,
      });

      return { ok: true, orderId: order.id };
    } catch (err) {
      return this.fail(err);
    } finally {
      // Safe to release here: on success the tracker already holds the exit
      // (registered above with no await in between), so the guard stays continuous.
      this.exitInFlightRowIds.delete(row.id);
      console.log('[orderEngine] placeExit released row reservation', {
        rowId: row.id,
        symbol: row.symbol,
        stillTrackedExit: this.tracker.findActiveExitForRow(row.id)?.orderId ?? null,
      });
    }
  }

  /**
   * RECOVER-100126 — shares the broker actually has left to close on this row's
   * side, after subtracting exits already working, or `null` when the broker
   * could not be read.
   *
   * `null` means "unknown", and the caller treats unknown as permission to
   * proceed. That is deliberate: an exit is a risk-reducing action and must
   * never be blocked because a positions request timed out. The guard exists to
   * catch a *definite* mismatch — a ledger row that says open while the broker
   * says flat — which is the state that turned a second cover into an unwanted
   * long 1000 on 2026-10-01.
   */
  private async availableToClose(row: LedgerRow): Promise<number | null> {
    const startedMs = Date.now();
    try {
      const positions = await this.rest.getPositions();
      const symbol = row.symbol.toUpperCase();
      const held = positions
        .filter((p) => p.symbol.toUpperCase() === symbol && p.side === row.side)
        .reduce((sum, p) => sum + Math.abs(p.qty), 0);
      const working = this.tracker.inFlightExitQty(symbol, row.side);
      const available = Math.max(0, held - working);
      console.log('[orderEngine] exit exposure check', {
        rowId: row.id,
        symbol,
        rowSide: row.side,
        rowQty: row.qty,
        brokerHeld: held,
        exitsWorking: working,
        available,
        elapsedMs: Date.now() - startedMs,
      });
      return available;
    } catch (err) {
      console.warn(
        '[orderEngine] position read failed before exit — proceeding unguarded (an exit is never blocked on a broker read)',
        {
          rowId: row.id,
          symbol: row.symbol,
          elapsedMs: Date.now() - startedMs,
          error: err instanceof Error ? err.message : String(err),
        },
      );
      return null;
    }
  }

  private async handleAdvantageFallback(snapshot: AdvantageFallbackSnapshot): Promise<void> {
    if (snapshot.advantageEntryContext) {
      await this.resubmitEntryAtTouch(snapshot);
      return;
    }
    if (snapshot.advantageExitContext) {
      await this.resubmitExitAtTouch(snapshot);
    }
  }

  private async resubmitEntryAtTouch(snapshot: AdvantageFallbackSnapshot): Promise<void> {
    const ctx = snapshot.advantageEntryContext;
    if (!ctx) return;
    const { req, side, effectiveTol } = ctx;
    const symbol = snapshot.symbol.toUpperCase();
    const brokerSide = side === 'long' ? 'buy' : 'sell';
    const fallbackLimit = snapshot.fallbackLimit;

    console.log('[orderEngine] advantage fallback — resubmit entry at touch', {
      side,
      symbol,
      qty: req.qty,
      fallbackLimit,
      formatted: formatLimitPrice(fallbackLimit),
    });

    const clientOrderId = `trader-entry-advfb-${randomUUID()}`;
    let order: AlpacaOrder;
    try {
      order = await this.rest.submitOrder({
        symbol,
        qty: req.qty,
        side: brokerSide,
        limitPrice: fallbackLimit,
        allowPartialFill: true,
        clientOrderId,
      });
    } catch (submitErr) {
      const recovered = await this.recoverOrderByClientId(
        clientOrderId,
        'entry',
        symbol,
        submitErr,
      );
      if (!recovered) {
        this.fail(submitErr);
        return;
      }
      order = recovered;
    }

    const clickRef = side === 'long' ? Number(ctx.req.clickAsk) : Number(ctx.req.clickBid);
    const submitFilledQty = Number(order.filled_qty ?? 0);
    const active: ActiveOrder = {
      orderId: order.id,
      symbol,
      side,
      entry: clickRef,
      tol: effectiveTol,
      clickPrice: clickRef,
      qty: req.qty,
      kind: 'entry',
      filledQty: submitFilledQty > 0 ? submitFilledQty : 0,
      filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
      ledgerRecorded: false,
      allowPartialFill: true,
      cancelInFlight: false,
      cancelBackoffUntil: 0,
      clientOrderId,
      createdAtMs: Date.now(),
      finalizing: false,
      advantagePhase: 'fallback',
    };
    // Ordered before register — see placeEntry for why.
    this.emit.orderState({
      orderId: order.id,
      state: 'submitted',
      symbol,
      side,
    });
    this.tracker.register(active);
    this.emit.notify({
      id: randomUUID(),
      kind: 'info',
      message: `${side.toUpperCase()} ${req.qty} ${symbol} re-submitted at touch ${formatLimitPrice(fallbackLimit)}`,
      ts: Date.now(),
    });
    await this.tracker.applySubmitSnapshot({
      active,
      order,
      requestedQty: req.qty,
      allowPartialFill: true,
    });
  }

  private async resubmitExitAtTouch(snapshot: AdvantageFallbackSnapshot): Promise<void> {
    const ctx = snapshot.advantageExitContext;
    if (!ctx) return;
    const row = this.ledger.get(ctx.rowId);
    if (!row || row.status !== 'open') {
      console.warn('[orderEngine] advantage exit fallback — row gone', {
        rowId: ctx.rowId,
        symbol: snapshot.symbol,
      });
      return;
    }

    const fallbackLimit = snapshot.fallbackLimit;
    console.log('[orderEngine] advantage fallback — resubmit exit at touch', {
      action: ctx.action,
      rowId: ctx.rowId,
      symbol: row.symbol,
      fallbackLimit,
      formatted: formatLimitPrice(fallbackLimit),
    });

    const clientOrderId = `trader-exit-advfb-${randomUUID()}`;
    let order: AlpacaOrder;
    try {
      order = await this.rest.submitOrder({
        symbol: row.symbol,
        qty: row.qty,
        side: ctx.brokerSide,
        limitPrice: fallbackLimit,
        allowPartialFill: true,
        clientOrderId,
      });
    } catch (submitErr) {
      const recovered = await this.recoverOrderByClientId(
        clientOrderId,
        'exit',
        row.symbol,
        submitErr,
      );
      if (!recovered) {
        this.fail(submitErr);
        return;
      }
      order = recovered;
    }

    const submitFilledQty = Number(order.filled_qty ?? 0);
    const active: ActiveOrder = {
      orderId: order.id,
      symbol: row.symbol,
      side: row.side,
      entry: fallbackLimit,
      tol: 0,
      clickPrice: fallbackLimit,
      qty: row.qty,
      kind: 'exit',
      rowId: row.id,
      filledQty: submitFilledQty > 0 ? submitFilledQty : 0,
      filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
      ledgerRecorded: false,
      allowPartialFill: true,
      cancelInFlight: false,
      cancelBackoffUntil: 0,
      clientOrderId,
      createdAtMs: Date.now(),
      finalizing: false,
      advantagePhase: 'fallback',
    };
    // Ordered before register — see placeEntry for why.
    this.emit.orderState({
      orderId: order.id,
      state: 'submitted',
      symbol: row.symbol,
      side: row.side,
    });
    this.tracker.register(active);
    this.emit.notify({
      id: randomUUID(),
      kind: 'info',
      message: `${ctx.action.toUpperCase()} ${row.qty} ${row.symbol} re-submitted at touch ${formatLimitPrice(fallbackLimit)}`,
      ts: Date.now(),
    });
    await this.tracker.applySubmitSnapshot({
      active,
      order,
      requestedQty: row.qty,
      allowPartialFill: true,
    });
  }

  private fail(err: unknown): OrderOutcome {
    const message = err instanceof Error ? err.message : String(err);
    // Every refused click funnels through here — broker rejection, closed market,
    // no live price, tol rejection. One log line so the terminal always states why
    // an order did not go, not just that one didn't.
    console.error('[orderEngine] order NOT placed', {
      reason: message,
      errorName: err instanceof Error ? err.name : typeof err,
    });
    this.emit.notify({
      id: randomUUID(),
      kind: 'error',
      message,
      ts: Date.now(),
      // A refused click must be acknowledged, not merely logged. Repeats collapse
      // into one counted row, so twenty rejections read as "×20" rather than
      // burying everything else the way they did on 2026-09-02.
      requiresAck: true,
    });
    return { ok: false, error: message };
  }

  /**
   * Finding 6: a submit threw, but the broker may have created the order and
   * only the response was lost. Query by our idempotency key; if the order
   * exists, adopt it so it is tracked/recorded instead of silently live.
   * Returns null when the broker genuinely has no such order (clean failure).
   */
  private async recoverOrderByClientId(
    clientOrderId: string,
    kind: 'entry' | 'exit',
    symbol: string,
    submitErr: unknown,
  ): Promise<AlpacaOrder | null> {
    // The submit error is the ONLY explanation of a refused click, and it used to
    // be discarded here: this method logged the ids and then printed "clean
    // failure", which reads like a healthy no-op. On 2026-09-02 that turned ~20
    // broker rejections into a log with no cause anywhere in it.
    const submitError = submitErr instanceof Error ? submitErr.message : String(submitErr);
    const submitErrorName = submitErr instanceof Error ? submitErr.name : typeof submitErr;
    console.error('[orderEngine] submit threw — checking broker by client_order_id', {
      clientOrderId,
      kind,
      symbol,
      submitError,
      submitErrorName,
      isTimeout: submitErrorName === 'TimeoutError',
      note: 'lookup distinguishes a broker rejection from a lost response',
    });
    try {
      const order = await this.rest.getOrderByClientOrderId(clientOrderId);
      if (!order) {
        console.error(
          '[orderEngine] submit REJECTED — broker created no order, nothing is working the market',
          {
            clientOrderId,
            kind,
            symbol,
            submitError,
            submitErrorName,
            note: "reason above is the broker's own; no position or exposure resulted",
          },
        );
        return null;
      }
      console.warn('[orderEngine] recovery lookup: order EXISTS — adopting', {
        clientOrderId,
        orderId: order.id,
        status: order.status,
        filledQty: order.filled_qty,
        filledAvgPrice: order.filled_avg_price,
        kind,
        symbol,
      });
      this.emit.notify({
        id: randomUUID(),
        kind: 'info',
        message: `Submit response lost — recovered live ${kind} order for ${symbol} from broker`,
        ts: Date.now(),
      });
      return order;
    } catch (lookupErr) {
      // Lookup itself failed — we cannot prove absence. Surface loudly; the
      // Finding 7 sweep cannot see this order (no broker id), so the user's
      // ledger:sync is the remaining recovery path.
      const message = lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
      console.error(
        '[orderEngine] recovery lookup FAILED — order may exist untracked at broker',
        { clientOrderId, kind, symbol, message },
      );
      this.emit.notify({
        id: randomUUID(),
        kind: 'error',
        message: `Submit failed AND broker lookup failed for ${symbol} — verify at broker / run ledger sync`,
        ts: Date.now(),
      });
      return null;
    }
  }
}
