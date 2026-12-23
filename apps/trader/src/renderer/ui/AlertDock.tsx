import { useTraderStore } from '../store';
import type { AckAlert } from '../../shared/types';

/**
 * Alerts that stay put until acknowledged.
 *
 * Every other surface in the app is transient by design: the Notifications panel
 * is newest-first and capped at 50, and the order banner is a single slot that
 * each new click overwrites and a timer clears after 6s. That is fine for
 * progress reporting and useless for "you are now long 595 shares you did not
 * ask for" — which is precisely what got lost on 2026-09-02.
 *
 * So this surface has exactly one rule: nothing leaves it except by a click.
 * No timers, no caps that can evict a position-changing event, no auto-clear on
 * the next order.
 */

function severityClass(a: AckAlert): string {
  if (a.action?.kind === 'manualRows') return 'alert-dock__row--decide';
  if (a.priority === 'position') {
    return a.kind === 'fill' ? 'alert-dock__row--position' : 'alert-dock__row--error';
  }
  return a.kind === 'error' ? 'alert-dock__row--error' : 'alert-dock__row--refused';
}

function severityLabel(a: AckAlert): string {
  // A decision prompt is not a report of something that went wrong, so it must
  // not borrow the failure wording.
  if (a.action?.kind === 'manualRows') return 'DECIDE';
  if (a.priority === 'position') {
    return a.kind === 'fill' ? 'POSITION CHANGED' : 'NOT RECORDED';
  }
  return a.kind === 'error' ? 'NOT PLACED' : 'CANCELED';
}

function timeRange(a: AckAlert): string {
  const first = new Date(a.firstTs).toLocaleTimeString();
  if (a.count === 1) return first;
  return `${first} → ${new Date(a.lastTs).toLocaleTimeString()}`;
}

export function AlertDock() {
  const alerts = useTraderStore((s) => s.alerts);
  const dismissAlert = useTraderStore((s) => s.dismissAlert);
  const dismissAllAlerts = useTraderStore((s) => s.dismissAllAlerts);
  const resolveManualRows = useTraderStore((s) => s.resolveManualRows);

  if (alerts.length === 0) return null;

  const positionAlerts = alerts.filter((a) => a.priority === 'position').length;

  return (
    <section
      className="alert-dock"
      role="alert"
      aria-live="assertive"
      aria-label="Alerts requiring acknowledgement"
    >
      <header className="alert-dock__head">
        <span className="alert-dock__title">
          Needs acknowledgement
          <span className="alert-dock__badge">{alerts.length}</span>
          {positionAlerts > 0 && (
            <span className="alert-dock__badge alert-dock__badge--position">
              {positionAlerts} affecting your position
            </span>
          )}
        </span>
        <button
          type="button"
          className="btn-alert-dismiss btn-alert-dismiss--all"
          onClick={dismissAllAlerts}
          title="Clear every alert. Rows awaiting a Keep/Delete decision stay put."
        >
          Dismiss all
        </button>
      </header>

      <ul className="alert-dock__list">
        {alerts.map((a) => (
          <li key={a.key} className={`alert-dock__row ${severityClass(a)}`}>
            <span className="alert-dock__kind">{severityLabel(a)}</span>
            <span className="alert-dock__message">{a.message}</span>
            {a.count > 1 && (
              <span className="alert-dock__count" title={`Repeated ${a.count} times`}>
                ×{a.count}
              </span>
            )}
            <span className="alert-dock__time">{timeRange(a)}</span>
            {a.action?.kind === 'manualRows' ? (
              // A decision, not an acknowledgement — there is no "Dismiss" that
              // would be honest here, because ignoring it leaves Daily P/L wrong.
              <span className="alert-dock__choice">
                <button
                  type="button"
                  className="btn-alert-dismiss btn-alert-dismiss--keep"
                  onClick={() => void resolveManualRows(a.key, 'keep')}
                  title="Keep my hand-entered rows. Daily P/L may double-count them."
                >
                  Keep
                </button>
                <button
                  type="button"
                  className="btn-alert-dismiss btn-alert-dismiss--delete"
                  onClick={() => void resolveManualRows(a.key, 'delete')}
                  title="Delete my hand-entered rows so Daily P/L matches Alpaca."
                >
                  Delete {a.action.rowIds.length}
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="btn-alert-dismiss"
                onClick={() => dismissAlert(a.key)}
                title="Acknowledge this alert"
                aria-label={`Acknowledge: ${a.message}`}
              >
                Dismiss
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
