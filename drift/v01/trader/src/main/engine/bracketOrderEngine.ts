import { randomUUID } from 'crypto';
import type { AlpacaOrder } from '../broker/rest';
import { formatLimitPrice } from '../broker/rest';
import { validateProtectiveLegs, inferPostFillExitKind } from './bracketTargets';
import { BracketOrderTracker } from './bracketOrderTracker';
import type { ActiveOrder } from './activeOrder';
import { resolveEntryLimit } from './entryPricing';
import type {
  BracketEmitters,
  ClockPort,
  FillJournalPort,
  LedgerPort,
  ProtectiveBrokerPort,
  QuoteStreamPort,
} from './ports';
import { QuoteSource } from './quoteSource';
import { isMarketable } from './tolerance';
import type { BracketOrderRequest, LedgerRow, Quote, Side } from '../../shared/types';

type OrderOutcome = { ok: boolean; orderId?: string; error?: string };

/**
 * PARALLEL elective entry path for Alpaca bracket / OTO orders.
 *
 * When SL and/or TP are enabled in the UI, Long/Short route here.
 * Plain OrderEngine.placeEntry / rest.submitOrder are never called from this
 * class — zero coupling to the non-protective fill cycle.
 */
export class BracketOrderEngine {
  private readonly quotes: QuoteSource;
  private readonly tracker: BracketOrderTracker;
  private readonly listRows: () => LedgerRow[];

  constructor(
    private readonly rest: ProtectiveBrokerPort,
    private readonly clock: ClockPort,
    ws: QuoteStreamPort,
    private readonly ledger: LedgerPort,
    /** Append-only execution log. Survives the ledger rebuild that sync performs. */
    private readonly journal: FillJournalPort,
    private readonly emit: BracketEmitters,
    listRows: () => LedgerRow[],
    getSharedQuote: () => Quote | null = () => null,
  ) {
    this.listRows = listRows;
    this.quotes = new QuoteSource(rest, ws, getSharedQuote, emit.notify);
    this.tracker = new BracketOrderTracker(rest, ws, ledger, journal, emit, listRows);
  }

  start(): void {
    this.tracker.start();
    console.log('[bracketOrderEngine] started (parallel protective path)');
  }

  stop(): void {
    this.tracker.stop();
    console.log('[bracketOrderEngine] stopped');
  }

  publishArmedLevels(): void {
    this.tracker.publishArmedLevels();
  }

  async placeLong(req: BracketOrderRequest): Promise<OrderOutcome> {
    return this.placeProtectiveEntry('long', req);
  }

  async placeShort(req: BracketOrderRequest): Promise<OrderOutcome> {
    return this.placeProtectiveEntry('short', req);
  }

  async cancelManual(orderId: string): Promise<OrderOutcome> {
    return this.tracker.cancelManual(orderId);
  }

  async cancelExitsForRow(rowId: string): Promise<void> {
    await this.tracker.cancelExitsForRow(rowId);
  }

  async cancelExitForRowKind(
    rowId: string,
    kind: 'stop' | 'takeProfit',
  ): Promise<void> {
    await this.tracker.cancelExitForRowKind(rowId, kind);
  }

  /**
   * Arm one absolute exit on an already-open ledger row. Kind (stop vs TP)
   * is inferred from the live quote — not fill±delta. Does not call OrderEngine
   * or rest.submitOrder / submitMarketOrder.
   */
  async attachToOpen(req: {
    rowId?: string;
    price: number;
  }): Promise<OrderOutcome> {
    try {
      if (!(await this.clock.isRegularOpen())) {
        return { ok: false, error: 'Market Closed — trading disabled' };
      }
      const price = Number(formatLimitPrice(req.price));
      if (!(price > 0) || !Number.isFinite(price)) {
        return { ok: false, error: 'Enter a positive exit price' };
      }
      const rows = this.resolveAttachRows(req.rowId);
      if ('error' in rows) return { ok: false, error: rows.error };

      // One protective order per symbol+side — qty is the sum of every open
      // fill, not the last row. Per-row submits + qty-matched orphan cancel
      // left only the newest fill armed (same click size → sibling cancel).
      const outcomes: OrderOutcome[] = [];
      for (const group of groupRowsByPosition(rows)) {
        outcomes.push(await this.attachFlattenToOpenRows(group, price));
      }

      const ok = outcomes.filter((o) => o.ok);
      const bad = outcomes.filter((o) => !o.ok);
      if (ok.length === 0) {
        return { ok: false, error: bad[0]?.error ?? 'Arm exit failed' };
      }
      if (bad.length > 0) {
        this.emit.notify({
          id: randomUUID(),
          kind: 'requested',
          message: `Exit armed on ${ok.length}/${rows.length} open rows — ${bad[0]!.error}`,
          ts: Date.now(),
        });
      }
      return { ok: true, orderId: ok[0]!.orderId };
    } catch (err) {
      return this.fail(err);
    }
  }

  private async attachFlattenToOpenRows(
    rows: LedgerRow[],
    price: number,
  ): Promise<OrderOutcome> {
    const primary = [...rows].sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!primary) return { ok: false, error: 'No open position — Long/Short first, then set an exit price' };
    const flattenRowIds = rows.map((r) => r.id);
    const qty = rows.reduce((sum, r) => sum + r.qty, 0);
    try {
      const quote = await this.quotes.require(
        primary.symbol,
        'attach post-fill exit flatten',
        qty,
      );
      const kind = inferPostFillExitKind({
        side: primary.side,
        price,
        bid: quote.bid,
        ask: quote.ask,
      });
      const oppositeKind = kind === 'stop' ? 'takeProfit' : 'stop';
      const oppositeLeg = flattenRowIds
        .map((id) => this.tracker.findExitLegForRowKind(id, oppositeKind))
        .find((leg) => leg != null) ?? null;
      const brokerSide = primary.side === 'long' ? 'sell' : 'buy';
      const entry = primary.fillPrice ?? primary.clickPrice;
      console.log('[bracketOrderEngine] attachFlattenToOpenRows', {
        primaryRowId: primary.id,
        flattenRowIds,
        symbol: primary.symbol,
        side: primary.side,
        fillCount: rows.length,
        qtyByRow: rows.map((r) => ({ rowId: r.id, qty: r.qty, createdAt: r.createdAt })),
        flattenQty: qty,
        price,
        kind,
        oppositeArmed: oppositeLeg?.triggerPrice ?? null,
        bid: quote.bid,
        ask: quote.ask,
        path: 'PARALLEL_flatten_all_open_fills',
      });

      if (
        oppositeLeg?.triggerPrice != null &&
        Number.isFinite(oppositeLeg.triggerPrice) &&
        oppositeLeg.triggerPrice > 0
      ) {
        const stopPrice = kind === 'stop' ? price : oppositeLeg.triggerPrice;
        const takeProfitLimit = kind === 'takeProfit' ? price : oppositeLeg.triggerPrice;
        for (const r of rows) {
          await this.tracker.cancelExitsForRow(r.id);
        }
        await this.releaseBrokerExitsForPosition({
          symbol: primary.symbol,
          exitSide: brokerSide,
        });

        const clientOrderId = `trader-attach-oco-${randomUUID()}`;
        console.log('[bracketOrderEngine] attachToOpen OCO flatten', {
          primaryRowId: primary.id,
          flattenRowIds,
          symbol: primary.symbol,
          side: primary.side,
          qty,
          stopPrice,
          takeProfitLimit,
          bid: quote.bid,
          ask: quote.ask,
          path: 'PARALLEL_oco_post_fill_flatten',
        });

        let nested = await this.submitProtectiveExitWithRetry({
          submit: () =>
            this.rest.submitProtectiveOcoExitOrder({
              symbol: primary.symbol,
              qty,
              side: brokerSide,
              clientOrderId,
              stopPrice,
              takeProfitLimit,
            }),
          clientOrderId,
          symbol: primary.symbol,
        });
        if (nested.legs == null || nested.legs.length === 0) {
          nested = await this.rest.getOrderNested(nested.id);
        }

        const active = this.tracker.registerAttachedOcoExit({
          nested,
          rowId: primary.id,
          flattenRowIds,
          symbol: primary.symbol,
          side: primary.side,
          qty,
          entry,
          stopPrice,
          takeProfitLimit,
        });

        this.emit.notify({
          id: randomUUID(),
          kind: 'requested',
          message: `Exit OCO armed · stop ${stopPrice.toFixed(2)} / target ${takeProfitLimit.toFixed(2)} · ${primary.side.toUpperCase()} ${qty} ${primary.symbol} · flatten ${rows.length} fill(s)`,
          ts: Date.now(),
        });

        this.emit.orderState({
          orderId: nested.id,
          state: 'submitted',
          symbol: primary.symbol,
          side: primary.side,
        });

        await this.tracker.applySubmitSnapshot({
          active,
          order: nested,
          requestedQty: qty,
          allowPartialFill: false,
        });

        return { ok: true, orderId: nested.id };
      }

      for (const r of rows) {
        await this.tracker.cancelExitForRowKind(r.id, kind);
      }
      await this.releaseBrokerExitsForPosition({
        symbol: primary.symbol,
        exitSide: brokerSide,
      });

      const clientOrderId = `trader-attach-${randomUUID()}`;
      console.log('[bracketOrderEngine] attachToOpen flatten', {
        primaryRowId: primary.id,
        flattenRowIds,
        symbol: primary.symbol,
        side: primary.side,
        qty,
        fillPrices: rows.map((r) => r.fillPrice),
        price,
        kind,
        bid: quote.bid,
        ask: quote.ask,
        fillCount: rows.length,
        path: 'PARALLEL_flatten_exit_not_submitOrder',
      });

      const order = await this.submitProtectiveExitWithRetry({
        submit: () =>
          this.rest.submitProtectiveExitOrder({
            symbol: primary.symbol,
            qty,
            side: brokerSide,
            clientOrderId,
            kind,
            price,
          }),
        clientOrderId,
        symbol: primary.symbol,
      });

      const active = this.tracker.registerAttachedExit({
        order,
        rowId: primary.id,
        flattenRowIds,
        symbol: primary.symbol,
        side: primary.side,
        qty,
        entry,
        kind,
        triggerPrice: price,
      });

      this.emit.notify({
        id: randomUUID(),
        kind: 'requested',
        message: `Exit armed at ${price.toFixed(2)} (${kind === 'stop' ? 'stop' : 'target'}) · ${primary.side.toUpperCase()} ${qty} ${primary.symbol} · flatten ${rows.length} fill(s) — Alpaca ${kind === 'stop' ? 'stop' : 'limit'} when crossed`,
        ts: Date.now(),
      });

      this.emit.orderState({
        orderId: order.id,
        state: 'submitted',
        symbol: primary.symbol,
        side: primary.side,
      });

      await this.tracker.applySubmitSnapshot({
        active,
        order,
        requestedQty: qty,
        allowPartialFill: false,
      });

      return { ok: true, orderId: order.id };
    } catch (err) {
      return this.fail(err);
    }
  }

  /**
   * Cancel every open stop/limit on this symbol+exit side. Flatten SL/TP is
   * position-sized; leftover last-fill qty exits would hold shares or get
   * treated as the only live protection.
   */
  private async releaseBrokerExitsForPosition(params: {
    symbol: string;
    exitSide: 'buy' | 'sell';
  }): Promise<void> {
    let open: AlpacaOrder[];
    try {
      open = await this.rest.listOpenOrders(params.symbol);
    } catch (err) {
      console.warn('[bracketOrderEngine] releaseBrokerExitsForPosition — listOpenOrders failed', {
        symbol: params.symbol,
        exitSide: params.exitSide,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    for (const o of open) {
      if (o.side !== params.exitSide) continue;
      const type = (o.type ?? '').toLowerCase();
      if (!type.includes('stop') && type !== 'limit') continue;
      console.log('[bracketOrderEngine] releaseBrokerExitsForPosition — cancel orphan exit', {
        orderId: o.id,
        symbol: o.symbol,
        side: o.side,
        qty: o.qty,
        type: o.type,
        note: 'flatten attach — cancel any leftover last-fill-sized exit',
      });
      const result = await this.rest.cancelOrder(o.id);
      if (result.status === 'failed') {
        console.warn('[bracketOrderEngine] releaseBrokerExitsForPosition — cancel failed', {
          orderId: o.id,
          body: result.body,
        });
      }
    }
  }

  private async submitProtectiveExitWithRetry(params: {
    submit: () => Promise<AlpacaOrder>;
    clientOrderId: string;
    symbol: string;
  }): Promise<AlpacaOrder> {
    try {
      return await params.submit();
    } catch (submitErr) {
      const related = parseRelatedOrderIds(submitErr);
      if (related.length > 0) {
        console.warn('[bracketOrderEngine] exit submit qty held — canceling related orders', {
          symbol: params.symbol,
          related,
        });
        for (const orderId of related) {
          await this.rest.cancelOrder(orderId);
        }
        try {
          return await params.submit();
        } catch (retryErr) {
          const recovered = await this.recoverOrderByClientId(
            params.clientOrderId,
            params.symbol,
          );
          if (recovered) return recovered;
          throw retryErr;
        }
      }
      const recovered = await this.recoverOrderByClientId(
        params.clientOrderId,
        params.symbol,
      );
      if (recovered) return recovered;
      throw submitErr;
    }
  }

  /**
   * Every open fill of the position — never the named/last row alone.
   * A rowId only seeds symbol+side; siblings flatten with it.
   */
  private resolveAttachRows(
    rowId: string | undefined,
  ): LedgerRow[] | { error: string } {
    if (rowId) {
      const row = this.ledger.get(rowId);
      if (!row || row.status !== 'open') {
        return { error: 'No open position for that row — fill first, then set an exit price' };
      }
      const siblings = this.listRows().filter(
        (r) => r.status === 'open' && r.symbol === row.symbol && r.side === row.side,
      );
      console.log('[bracketOrderEngine] resolveAttachRows flatten from rowId', {
        rowId,
        symbol: row.symbol,
        side: row.side,
        siblingCount: siblings.length,
        siblingIds: siblings.map((r) => r.id),
        siblingQtys: siblings.map((r) => r.qty),
      });
      return siblings.length > 0 ? siblings : [row];
    }
    const open = this.listRows().filter((r) => r.status === 'open');
    if (open.length === 0) {
      return { error: 'No open position — Long/Short first, then set an exit price' };
    }
    console.log('[bracketOrderEngine] resolveAttachRows flatten all open', {
      openCount: open.length,
      positions: open.map((r) => ({
        rowId: r.id,
        symbol: r.symbol,
        side: r.side,
        qty: r.qty,
      })),
    });
    return open;
  }

  private async placeProtectiveEntry(
    side: Side,
    req: BracketOrderRequest,
  ): Promise<OrderOutcome> {
    try {
      if (!(await this.clock.isRegularOpen())) {
        return { ok: false, error: 'Market Closed — trading disabled' };
      }

      if (!req.stopLoss?.enabled && !req.takeProfit?.enabled) {
        return {
          ok: false,
          error: 'Protective path requires stop loss and/or take profit enabled',
        };
      }

      const symbol = req.symbol.toUpperCase();
      const brokerSide = side === 'long' ? 'buy' : 'sell';

      const priced = await resolveEntryLimit({
        side,
        req,
        symbol,
        quotes: this.quotes,
      });
      if (!priced.ok) return { ok: false, error: priced.error };

      const { entry, limitPrice, quote, pricingMeta, effectiveTol, requestedTol, tickSize } =
        priced;

      const legs = validateProtectiveLegs({
        side,
        entryLimit: limitPrice,
        stopLoss: req.stopLoss,
        takeProfit: req.takeProfit,
      });

      const marketable = isMarketable({
        brokerSide,
        limitPrice,
        bid: quote.bid,
        ask: quote.ask,
      });

      console.log('[bracketOrderEngine] placeProtectiveEntry', {
        side,
        symbol,
        qty: req.qty,
        bid: quote.bid,
        ask: quote.ask,
        entry,
        tol: effectiveTol,
        requestedTol,
        tickSize,
        limitPrice,
        limitFormatted: formatLimitPrice(limitPrice),
        orderClass: legs.orderClass,
        stopPrice: legs.stopPrice,
        takeProfitLimit: legs.takeProfitLimit,
        // Alpaca advanced classes require day/gtc — never FOK on this path.
        timeInForce: 'day',
        allowPartialFillIgnoredForTif: req.allowPartialFill,
        marketable,
        ...pricingMeta,
        path: 'PARALLEL_protective_not_plain_submitOrder',
      });

      this.emit.notify({
        id: randomUUID(),
        kind: 'requested',
        message: `${side.toUpperCase()} ${req.qty} ${symbol} lim ${formatLimitPrice(limitPrice)} · Alpaca ${legs.orderClass.toUpperCase()}${
          legs.stopPrice != null ? ` SL ${legs.stopPrice}` : ''
        }${legs.takeProfitLimit != null ? ` TP ${legs.takeProfitLimit}` : ''} · Tol±${effectiveTol}`,
        ts: Date.now(),
      });

      const clientOrderId = `trader-bracket-${randomUUID()}`;
      let order: AlpacaOrder;
      try {
        order = await this.rest.submitProtectiveEntryOrder({
          symbol,
          qty: req.qty,
          side: brokerSide,
          limitPrice,
          clientOrderId,
          orderClass: legs.orderClass,
          stopPrice: legs.stopPrice ?? undefined,
          takeProfitLimit: legs.takeProfitLimit ?? undefined,
        });
      } catch (submitErr) {
        const recovered = await this.recoverOrderByClientId(clientOrderId, symbol);
        if (!recovered) throw submitErr;
        order = recovered;
      }

      // Ensure child legs are known (POST sometimes omits nested legs).
      let legIds = (order.legs ?? []).map((l) => l.id).filter(Boolean);
      if (legIds.length === 0) {
        try {
          const nested = await this.rest.getOrderNested(order.id);
          order = nested;
          legIds = (nested.legs ?? []).map((l) => l.id).filter(Boolean);
        } catch (nestErr) {
          console.error(
            '[bracketOrderEngine] getOrderNested failed — legs may be untracked until sync',
            {
              orderId: order.id,
              error: nestErr instanceof Error ? nestErr.message : String(nestErr),
            },
          );
        }
      }

      const submitFilledQty = Number(order.filled_qty ?? 0);
      console.log('[bracketOrderEngine] broker accept', {
        orderId: order.id,
        status: order.status,
        filledQty: submitFilledQty,
        filledAvgPrice: order.filled_avg_price,
        orderClass: legs.orderClass,
        legIds,
        immediateFill: submitFilledQty > 0,
      });

      const parent: ActiveOrder = {
        orderId: order.id,
        symbol,
        side,
        entry,
        tol: effectiveTol,
        clickPrice: entry,
        qty: req.qty,
        kind: 'entry',
        filledQty: submitFilledQty > 0 ? submitFilledQty : 0,
        filledAvgPrice: order.filled_avg_price ? Number(order.filled_avg_price) : null,
        ledgerRecorded: false,
        // Protective path always day TIF — partials allowed at broker.
        allowPartialFill: true,
        cancelInFlight: false,
        cancelBackoffUntil: 0,
        clientOrderId,
        createdAtMs: Date.now(),
        finalizing: false,
      };

      this.tracker.registerProtectiveEntry({
        parent,
        nestedLegs: order.legs ?? [],
        stopPrice: legs.stopPrice,
        takeProfitLimit: legs.takeProfitLimit,
      });

      this.emit.orderState({
        orderId: order.id,
        state: 'submitted',
        symbol,
        side,
      });

      await this.tracker.applySubmitSnapshot({
        active: parent,
        order,
        requestedQty: req.qty,
        allowPartialFill: true,
      });

      return { ok: true, orderId: order.id };
    } catch (err) {
      return this.fail(err);
    }
  }

  private fail(err: unknown): OrderOutcome {
    const message = err instanceof Error ? err.message : String(err);
    this.emit.notify({
      id: randomUUID(),
      kind: 'error',
      message,
      ts: Date.now(),
    });
    return { ok: false, error: message };
  }

  private async recoverOrderByClientId(
    clientOrderId: string,
    symbol: string,
  ): Promise<AlpacaOrder | null> {
    console.warn('[bracketOrderEngine] submit threw — checking broker by client_order_id', {
      clientOrderId,
      symbol,
    });
    try {
      const order = await this.rest.getOrderByClientOrderId(clientOrderId);
      if (!order) {
        console.log('[bracketOrderEngine] recovery lookup: no order at broker', {
          clientOrderId,
          symbol,
        });
        return null;
      }
      console.warn('[bracketOrderEngine] recovery lookup: order EXISTS — adopting', {
        clientOrderId,
        orderId: order.id,
        status: order.status,
        filledQty: order.filled_qty,
        symbol,
      });
      this.emit.notify({
        id: randomUUID(),
        kind: 'info',
        message: `Submit response lost — recovered live protective order for ${symbol}`,
        ts: Date.now(),
      });
      return order;
    } catch (lookupErr) {
      const message = lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
      console.error('[bracketOrderEngine] recovery lookup FAILED', {
        clientOrderId,
        symbol,
        message,
      });
      this.emit.notify({
        id: randomUUID(),
        kind: 'error',
        message: `Protective submit failed AND broker lookup failed for ${symbol} — verify at broker / run ledger sync`,
        ts: Date.now(),
      });
      return null;
    }
  }
}

function groupRowsByPosition(rows: LedgerRow[]): LedgerRow[][] {
  const groups = new Map<string, LedgerRow[]>();
  for (const row of rows) {
    const key = `${row.symbol}|${row.side}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()];
}

function parseRelatedOrderIds(err: unknown): string[] {
  if (!(err instanceof Error)) return [];
  const jsonStart = err.message.indexOf('{');
  if (jsonStart < 0) return [];
  try {
    const payload = JSON.parse(err.message.slice(jsonStart)) as {
      related_orders?: string[];
    };
    return Array.isArray(payload.related_orders) ? payload.related_orders : [];
  } catch {
    return [];
  }
}
