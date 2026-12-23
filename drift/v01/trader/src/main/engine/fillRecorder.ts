import { randomUUID } from 'crypto';
import type { ActiveOrder } from './activeOrder';
import type { FillJournalPort, LedgerPort } from './ports';
import {
  entryEdgeCents,
  type FillJournalAppendInput,
  type Notification,
} from '../../shared/types';

/**
 * Journal the execution without ever endangering it.
 *
 * The journal is an audit trail, not a dependency. If SQLite refuses this
 * insert, the shares still executed and the ledger write must still stand — so
 * this swallows the throw and screams into the log rather than propagating and
 * being mistaken for a ledger failure by the caller's catch.
 */
function journalSafely(
  journal: FillJournalPort,
  entry: FillJournalAppendInput,
  context: Record<string, unknown>,
): void {
  try {
    const written = journal.append(entry);
    console.log('[fills] journaled', {
      journalId: written.id,
      outcome: written.outcome,
      kind: written.kind,
      symbol: written.symbol,
      filledQty: written.filledQty,
      edgeCents: written.edgeCents,
      ledgerRowId: written.ledgerRowId,
    });
  } catch (err) {
    console.error(
      '[fills] FILL JOURNAL WRITE FAILED — execution is recorded in the ledger but not the audit trail',
      { ...context, error: err instanceof Error ? err.message : String(err) },
    );
  }
}

/**
 * Money-safety invariant: any quantity that actually executed at the broker MUST
 * end up in the ledger.
 *
 * Returns true iff a ledger mutation happened. Returns false ONLY when nothing
 * executed (filledQty <= 0) or the broker gave no average price — never as a
 * quiet way to skip real shares. A price is never fabricated.
 */
export function recordLedgerForFills(params: {
  active: ActiveOrder;
  orderId: string;
  ledger: LedgerPort;
  journal: FillJournalPort;
  notify: (n: Notification) => void;
}): boolean {
  const { active, orderId, ledger, journal, notify } = params;

  if (
    active.ledgerRecorded ||
    active.filledQty <= 0 ||
    active.filledAvgPrice == null
  ) {
    if (active.filledQty > 0 && active.filledAvgPrice == null) {
      console.error(
        '[fills] executed shares with no avg price — NOT recorded (no fabrication)',
        { orderId, kind: active.kind, filledQty: active.filledQty },
      );
    }
    return false;
  }

  const partial = active.filledQty < active.qty;
  const price = active.filledAvgPrice.toFixed(2);

  if (active.kind === 'exit') {
    if (!active.rowId) {
      console.error('[fills] exit fill missing rowId', { orderId });
      return false;
    }

    const closed = partial
      ? ledger.closePartialFromFill({
          rowId: active.rowId,
          exitQty: active.filledQty,
          exitPrice: active.filledAvgPrice,
          brokerOrderId: orderId,
        })
      : ledger.closeFromFill({
          rowId: active.rowId,
          exitPrice: active.filledAvgPrice,
          brokerOrderId: orderId,
        });

    notify({
      id: randomUUID(),
      kind: 'fill',
      message: partial
        ? `Partial close ${active.filledQty}/${active.qty} ${active.symbol} @ ${price} — ${active.qty - active.filledQty} sh STILL OPEN`
        : `Closed ${active.qty} ${active.symbol} @ ${price}`,
      ts: Date.now(),
      // A partial close leaves live exposure the operator did not choose to keep.
      // A clean close needs no acknowledgement — it is what was asked for.
      requiresAck: partial,
    });
    active.ledgerRecorded = true;

    journalSafely(
      journal,
      {
        kind: 'exit',
        outcome: 'recorded',
        symbol: active.symbol,
        side: active.side,
        orderQty: active.qty,
        filledQty: active.filledQty,
        partial,
        clickPrice: active.clickPrice,
        fillPrice: closed.fillPrice,
        // See FillJournalEntry.edgeCents — an exit's clickPrice is the live mark,
        // not a chosen price, so there is no click to have beaten.
        edgeCents: null,
        exitPrice: active.filledAvgPrice,
        pl: closed.pl,
        brokerOrderId: orderId,
        clientOrderId: active.clientOrderId,
        ledgerRowId: closed.id,
        allowPartialFill: active.allowPartialFill,
        error: null,
      },
      { orderId, kind: 'exit', symbol: active.symbol },
    );

    console.log('[fills] exit recorded', {
      orderId,
      rowId: active.rowId,
      filledQty: active.filledQty,
      qty: active.qty,
      exitPrice: active.filledAvgPrice,
      entryFillPrice: closed.fillPrice,
      pl: closed.pl,
      price,
      partial,
    });
    return true;
  }

  // Entry — always create an Open row for the shares that actually filled.
  // Full-only entries use fok, but if shares executed anyway, record them.
  const clickPrice = active.clickPrice;
  const openRow = ledger.createFromFill({
    symbol: active.symbol,
    side: active.side,
    qty: active.filledQty,
    clickPrice,
    fillPrice: active.filledAvgPrice,
    brokerOrderId: orderId,
  });

  const edgeCents = entryEdgeCents(active.side, clickPrice, active.filledAvgPrice);

  // Written here, before the notify, because this is the row that has to outlive
  // everything: the ledger row above is correct now but `syncLedgerWithAlpaca`
  // will delete it once it closes and rebuild an aggregate that no longer knows
  // this fill's click price or broker order id.
  journalSafely(
    journal,
    {
      kind: 'entry',
      outcome: 'recorded',
      symbol: active.symbol,
      side: active.side,
      orderQty: active.qty,
      filledQty: active.filledQty,
      partial,
      clickPrice,
      fillPrice: active.filledAvgPrice,
      edgeCents,
      exitPrice: null,
      pl: null,
      brokerOrderId: orderId,
      clientOrderId: active.clientOrderId,
      ledgerRowId: openRow.id,
      allowPartialFill: active.allowPartialFill,
      error: null,
    },
    { orderId, kind: 'entry', symbol: active.symbol },
  );

  notify({
    id: randomUUID(),
    kind: 'fill',
    message: partial
      ? active.allowPartialFill
        ? `Partial fill ${active.side} ${active.filledQty}/${active.qty} ${active.symbol} @ ${price} — YOU ARE ${active.side.toUpperCase()} ${active.filledQty} sh`
        : `Partial recorded ${active.side} ${active.filledQty}/${active.qty} ${active.symbol} @ ${price} (full fill required — remainder canceled) — YOU ARE ${active.side.toUpperCase()} ${active.filledQty} sh`
      : `Filled ${active.side} ${active.filledQty} ${active.symbol} @ ${price}`,
    ts: Date.now(),
    // The whole point. A partial entry leaves a position that was never
    // requested, and it will block any later order that tries to cross through
    // flat — which is exactly how 2026-09-02 went. This must not scroll away.
    requiresAck: partial,
  });
  active.ledgerRecorded = true;
  console.log('[fills] entry recorded', {
    orderId,
    side: active.side,
    filledQty: active.filledQty,
    qty: active.qty,
    clickPrice,
    fillPrice: active.filledAvgPrice,
    fillVsClickCents:
      Math.round((active.filledAvgPrice - clickPrice) * 10000) / 100,
    // Same magnitude, signed so positive always means the fill beat the click.
    edgeCents,
    price,
    partial,
    allowPartialFill: active.allowPartialFill,
  });
  return true;
}

/**
 * Finding 1 — T1 money safety. Ledger writes throw (e.g. "Row is not open" when
 * a duplicate exit tries to close an already-closed row). Real shares executed
 * at the broker, so this must never be silent: scream in the log AND in the UI,
 * and point at Sync Alpaca as the reconciliation path. Never fabricate a row.
 */
export function reportFinalizeFailure(params: {
  active: ActiveOrder;
  orderId: string;
  err: unknown;
  journal: FillJournalPort;
  notify: (n: Notification) => void;
}): void {
  const { active, orderId, err, journal, notify } = params;
  const message = err instanceof Error ? err.message : String(err);

  // The most important journal row there is. The ledger just refused shares that
  // really executed, so without this the only trace is a console line in a
  // terminal that will be closed by tomorrow.
  journalSafely(
    journal,
    {
      kind: active.kind,
      outcome: 'write_failed',
      symbol: active.symbol,
      side: active.side,
      orderQty: active.qty,
      filledQty: active.filledQty,
      partial: active.filledQty < active.qty,
      clickPrice: active.clickPrice,
      fillPrice: active.filledAvgPrice,
      edgeCents:
        active.kind === 'entry' && active.filledAvgPrice != null
          ? entryEdgeCents(active.side, active.clickPrice, active.filledAvgPrice)
          : null,
      exitPrice: active.kind === 'exit' ? active.filledAvgPrice : null,
      // P/L is unknowable here: the close never landed, so there is no entry
      // price to pair against. Never fabricated.
      pl: null,
      brokerOrderId: orderId,
      clientOrderId: active.clientOrderId,
      ledgerRowId: null,
      allowPartialFill: active.allowPartialFill,
      error: message,
    },
    { orderId, kind: active.kind, symbol: active.symbol, ledgerError: message },
  );
  console.error(
    '[fills] LEDGER WRITE FAILED for a real broker execution — reconcile required',
    {
      orderId,
      kind: active.kind,
      rowId: active.rowId ?? null,
      symbol: active.symbol,
      side: active.side,
      qty: active.qty,
      filledQty: active.filledQty,
      filledAvgPrice: active.filledAvgPrice,
      clientOrderId: active.clientOrderId,
      error: message,
    },
  );
  notify({
    id: randomUUID(),
    kind: 'error',
    message: `Ledger write failed for ${active.symbol} ${active.kind} (${active.filledQty} sh) — shares executed at broker but NOT recorded: ${message}. Run Sync Alpaca.`,
    ts: Date.now(),
    // Real shares moved and the ledger does not know. Nothing is more important
    // for the operator to see, and it must survive any amount of later noise.
    requiresAck: true,
    // The one `error` that is not a refusal — without this it would rank
    // alongside routine rejections and could be evicted by them.
    ackPriority: 'position',
  });
}
