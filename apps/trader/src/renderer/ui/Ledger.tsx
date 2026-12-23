import { useState } from 'react';
import type { LedgerRow, Side } from '../../shared/types';
import { isPendingOrderInFlight } from '../../shared/types';
import { useTraderStore } from '../store';
import { describeFlattenFailures, flattenRows } from './flattenRows';

function money(n: number | null): string {
  if (n == null) return '—';
  return n.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  });
}

export function OpenPlHero() {
  const [flattening, setFlattening] = useState(false);
  const openPl = useTraderStore((s) => s.totals.openPl);
  const quote = useTraderStore((s) => s.quote);
  const openCount = useTraderStore(
    (s) => s.ledger.filter((r) => r.status === 'open').length,
  );
  const tradingEnabled = useTraderStore((s) => s.tradingEnabled);
  const beginExitOrder = useTraderStore((s) => s.beginExitOrder);
  const acknowledgeOrder = useTraderStore((s) => s.acknowledgeOrder);
  const rejectPendingOrder = useTraderStore((s) => s.rejectPendingOrder);
  const plClass = openPl >= 0 ? 'pl-pos' : 'pl-neg';

  const flatten = async () => {
    if (flattening || !tradingEnabled) return;
    const openRows = useTraderStore
      .getState()
      .ledger.filter((r) => r.status === 'open');
    useTraderStore.getState().clearExitPrice();
    if (openRows.length === 0) return;

    setFlattening(true);
    try {
      useTraderStore.getState().clearExitPrice();
      // Every row is attempted. One blocked row (no live price, exit already in
      // flight) must not leave the rest of the book open behind it.
      const summary = await flattenRows(openRows, (row) =>
        submitExitForRow(row, beginExitOrder, acknowledgeOrder, rejectPendingOrder),
      );
      const failureReport = describeFlattenFailures(summary);
      if (failureReport) window.alert(failureReport);
    } finally {
      setFlattening(false);
    }
  };

  return (
    <div className="open-pl-hero" aria-live="polite">
      <div className="open-pl-hero__main">
        <div className="open-pl-hero__headline">
          <div className={`open-pl-hero__value ${plClass}`}>{money(openPl)}</div>
          <div className="open-pl-hero__label">Open P/L</div>
        </div>
        {openCount > 0 && quote && (
          <div className="open-pl-hero__mark">
            {quote.symbol} · P/L mark {money((quote.bid + quote.ask) / 2)}{' '}
            (mid · Alpaca-aligned) · bid {money(quote.bid)} · ask{' '}
            {money(quote.ask)}
          </div>
        )}
      </div>
      <button
        type="button"
        className="btn-flatten"
        disabled={!tradingEnabled || openCount === 0 || flattening}
        title={
          openCount === 0
            ? 'No open positions'
            : `Sell/Cover all ${openCount} open row(s)`
        }
        onClick={() => void flatten()}
      >
        {flattening ? 'Flattening…' : 'Flatten'}
      </button>
    </div>
  );
}

async function submitExitForRow(
  row: LedgerRow,
  beginExitOrder: (row: LedgerRow) => void,
  acknowledgeOrder: (orderId: string) => void,
  rejectPendingOrder: (error: string) => void,
): Promise<{ ok: boolean; error?: string }> {
  beginExitOrder(row);
  const { advantageEntry, advantageTimeoutMs } = useTraderStore.getState();
  const exitOpts =
    advantageEntry ? { advantageEntry: true, advantageTimeoutMs } : undefined;
  try {
    const result =
      row.side === 'long'
        ? await window.api.orderSell(row.id, exitOpts)
        : await window.api.orderCover(row.id, exitOpts);
    if (result.ok && result.orderId) {
      acknowledgeOrder(result.orderId);
      return { ok: true };
    }
    const error = result.error ?? 'Exit rejected with no reason given';
    rejectPendingOrder(error);
    return { ok: false, error };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    rejectPendingOrder(error);
    return { ok: false, error };
  }
}

function formatTs(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function RowActions({ row }: { row: LedgerRow }) {
  const tradingEnabled = useTraderStore((s) => s.tradingEnabled);
  const inflightLock = useTraderStore((s) => s.inflightLock);
  const pendingOrder = useTraderStore((s) => s.pendingOrder);
  const beginExitOrder = useTraderStore((s) => s.beginExitOrder);
  const acknowledgeOrder = useTraderStore((s) => s.acknowledgeOrder);
  const rejectPendingOrder = useTraderStore((s) => s.rejectPendingOrder);

  if (row.status !== 'open') return null;

  const exit = () =>
    submitExitForRow(
      row,
      beginExitOrder,
      acknowledgeOrder,
      rejectPendingOrder,
    );

  // Finding 1 — defence in depth for the double-exit. The main process is
  // authoritative (it rejects a second exit for this rowId); this mirrors
  // `entryLocked` in Controls so the button does not invite the second click.
  const exitLocked =
    inflightLock &&
    isPendingOrderInFlight(pendingOrder) &&
    pendingOrder?.rowId === row.id;

  return (
    <button
      type="button"
      className={row.side === 'long' ? 'btn-exit-sell' : 'btn-exit-cover'}
      disabled={!tradingEnabled || exitLocked}
      title={
        exitLocked
          ? 'Exit already in flight for this row'
          : `${row.side === 'long' ? 'Sell' : 'Cover'} ${row.qty} ${row.symbol} @ market`
      }
      onClick={() => void exit()}
    >
      {row.side === 'long' ? 'Sell' : 'Cover'}
    </button>
  );
}

function LedgerTable({ title, rows }: { title: string; rows: LedgerRow[] }) {
  return (
    <div className="ledger-section">
      <h2>{title}</h2>
      <table className="ledger-table">
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Side</th>
            <th>Qty</th>
            <th>Click</th>
            <th>Fill</th>
            <th>Exit</th>
            <th>P/L</th>
            <th>Opened</th>
            <th>Closed</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={10}>No rows</td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.id}>
                <td>{row.symbol}</td>
                <td>{row.side}</td>
                <td>{row.qty}</td>
                <td>{money(row.clickPrice)}</td>
                <td>{money(row.fillPrice)}</td>
                <td>{money(row.exitPrice)}</td>
                <td
                  className={
                    row.pl == null
                      ? ''
                      : row.pl >= 0
                        ? 'pl-pos'
                        : 'pl-neg'
                  }
                >
                  {money(row.pl)}
                </td>
                <td className="ledger-ts">{formatTs(row.createdAt)}</td>
                <td className="ledger-ts">
                  {row.status === 'closed' ? formatTs(row.updatedAt) : '—'}
                </td>
                <td>
                  {/* Platform 0.15.3: rows are the order engine's lots and pairs, kept from broker fills; Edit and × removed (REVIEW.md item 11). */}
                  <RowActions row={row} />
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Ledger() {
  const ledger = useTraderStore((s) => s.ledger);
  const open = ledger.filter((r) => r.status === 'open');
  const closed = ledger.filter((r) => r.status === 'closed');
  const hasRows = ledger.length > 0;
  const dayPl = closed.reduce((a, r) => a + (r.pl ?? 0), 0);

  const exportLedger = async () => {
    if (!hasRows) return;
    const result = await window.api.ledgerExport();
    if (!result.ok && 'error' in result) {
      window.alert(result.error);
    }
  };

  /** Today's executions from the platform's record, as CSV (v01's columns, with click-vs-fill edge). */
  const exportFills = async () => {
    const result = await window.api.journalExport();
    if (!result.ok && 'error' in result) {
      window.alert(result.error);
    }
  };

  /*
   * Platform 0.15.3 (owner: "ledger needs to compress further … add export"): one slim toolbar line with
   * counts and the day's closed P/L, and the two exports. Add Row, Sync Alpaca, Import and Clear are removed:
   * the ledger is the order engine's lots and pairs, kept from the broker's fills (REVIEW.md item 11).
   */
  return (
    <section className="panel panel--ledger panel--ledger-compact">
      <div className="ledger-toolbar">
        <h2 className="ledger-toolbar__title">Ledger</h2>
        <span className="ledger-toolbar__summary">
          Open {open.length} · Closed {closed.length}
          {closed.length > 0 ? (
            <>
              {' · '}
              <span className={dayPl >= 0 ? 'pl-pos' : 'pl-neg'}>{money(dayPl)}</span>
            </>
          ) : null}
        </span>
        <div className="ledger-toolbar__actions">
          <button
            type="button"
            className="btn-secondary btn-compact"
            disabled={!hasRows}
            title="Download the ledger (open lots and today's closed pairs) as JSON, in Trader v01's export format"
            onClick={() => void exportLedger()}
          >
            Export
          </button>
          <button
            type="button"
            className="btn-secondary btn-compact"
            title="Download today's executions as CSV: one line per fill, with click price and click-vs-fill edge"
            onClick={() => void exportFills()}
          >
            Export Fills
          </button>
        </div>
      </div>
      <LedgerTable title="Open" rows={open} />
      <LedgerTable title="Closed" rows={closed} />
    </section>
  );
}
