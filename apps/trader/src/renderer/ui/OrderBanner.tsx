import { useEffect, useState } from 'react';
import { useTraderStore } from '../store';
import { isPendingOrderInFlight } from '../../shared/types';
import type { PendingOrderPhase } from '../../shared/types';

/**
 * Terminal phases that may clear themselves on a timer.
 *
 * NONDESTRUCTIVE 2026-09-02 — previously:
 *   const TERMINAL: PendingOrderPhase[] = ['filled', 'partial', 'rejected'];
 *
 * `partial` and `rejected` were auto-dismissed after 6s alongside `filled`. A
 * clean fill is what was asked for and can go quietly, but a partial leaves
 * unintended exposure and a rejection means nothing happened — both need the
 * operator to actually see them, so they now stay until replaced or dismissed,
 * and they are additionally latched in AlertDock which no timer can clear.
 */
const AUTO_CLEAR: PendingOrderPhase[] = ['filled'];

function phaseLabel(phase: PendingOrderPhase): string {
  switch (phase) {
    case 'submitting':
      return 'Submitting…';
    case 'submitted':
      return 'Working…';
    case 'filled':
      return 'Filled';
    case 'partial':
      return 'Partial fill';
    case 'rejected':
      return 'Rejected';
  }
}

export function OrderBanner() {
  const pending = useTraderStore((s) => s.pendingOrder);
  const clear = useTraderStore((s) => s.clearPendingOrder);
  const rejectPendingOrder = useTraderStore((s) => s.rejectPendingOrder);
  const [canceling, setCanceling] = useState(false);

  useEffect(() => {
    if (!pending || !AUTO_CLEAR.includes(pending.phase)) return;
    const timer = setTimeout(() => clear(), 6000);
    return () => clearTimeout(timer);
  }, [pending, clear]);

  if (!pending) return null;

  const inFlight = isPendingOrderInFlight(pending);
  const canCancel = inFlight && Boolean(pending.orderId) && !canceling;
  const needsDismiss = pending.phase === 'partial' || pending.phase === 'rejected';

  const cancel = async () => {
    if (!pending.orderId || canceling) return;
    setCanceling(true);
    try {
      const result = await window.api.orderCancel(pending.orderId);
      if (!result.ok && result.error) {
        rejectPendingOrder(result.error);
      }
    } catch (err) {
      rejectPendingOrder(err instanceof Error ? err.message : String(err));
    } finally {
      setCanceling(false);
    }
  };

  return (
    <div className={`order-banner order-banner--${pending.phase}`} role="status">
      <div className="order-banner__head">
        <div className="order-banner__head-main">
          <span className="order-banner__phase">{phaseLabel(pending.phase)}</span>
          <span className="order-banner__meta">
            {pending.intent.toUpperCase()} {pending.qty} {pending.symbol}
            {pending.limitPrice != null &&
              ` @ ${pending.limitPrice.toFixed(2)}`}
            {' · '}Tol {pending.tol.toFixed(2)}
          </span>
        </div>
        {inFlight && (
          <button
            type="button"
            className="btn-order-cancel"
            disabled={!canCancel}
            title={
              pending.orderId
                ? 'Cancel working order at broker'
                : 'Waiting for order to reach broker…'
            }
            onClick={() => void cancel()}
          >
            {canceling ? 'Canceling…' : 'Cancel'}
          </button>
        )}
        {needsDismiss && (
          <button
            type="button"
            className="btn-alert-dismiss"
            title="Acknowledge and clear this banner"
            onClick={clear}
          >
            Dismiss
          </button>
        )}
      </div>
      <div className="order-banner__detail">{pending.detail}</div>
      {pending.orderId && (
        <div className="order-banner__id">Order {pending.orderId}</div>
      )}
    </div>
  );
}
