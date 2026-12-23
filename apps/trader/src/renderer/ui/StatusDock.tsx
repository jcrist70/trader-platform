import { useEffect, useMemo, useState } from 'react';
import { useTraderStore } from '../store';
import type { AckAlert, PendingOrder } from '../../shared/types';
import { OrderBanner } from './OrderBanner';
import { AlertDock } from './AlertDock';

/**
 * Order status + acknowledgement alerts, embedded under the ledger.
 *
 * Collapsed by default and never auto-opens. New pending-order or alert activity
 * bumps an unread signature; the header shows a cue (dot + summary) until the
 * operator expands the tray once.
 */

const COLLAPSED_KEY = 'tr.statusDock.collapsed.v1';
const ACK_KEY = 'tr.statusDock.ackSignature.v1';

/** Default collapsed — operator opens explicitly. */
function loadCollapsed(): boolean {
  return localStorage.getItem(COLLAPSED_KEY) !== '0';
}

function buildStatusSignature(
  pending: PendingOrder | null,
  alerts: AckAlert[],
): string {
  const p = pending
    ? `${pending.id}:${pending.phase}:${pending.updatedAt}:${pending.detail}`
    : '';
  const a = alerts
    .map((x) => `${x.key}:${x.count}:${x.lastTs}`)
    .sort()
    .join('|');
  return `${p}#${a}`;
}

function statusSummary(
  pending: PendingOrder | null,
  alerts: AckAlert[],
): string {
  const positionAlerts = alerts.filter((a) => a.priority === 'position').length;
  return [
    pending ? `${pending.intent.toUpperCase()} ${pending.qty} ${pending.symbol}` : null,
    alerts.length > 0 ? `${alerts.length} alert${alerts.length === 1 ? '' : 's'}` : null,
    positionAlerts > 0 ? `${positionAlerts} affecting position` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

type StatusDockProps = {
  /** Scrollable body height — adjusted via the ledger/status separator in App. */
  bodyHeight: number;
};

export function StatusDock({ bodyHeight }: StatusDockProps) {
  const pending = useTraderStore((s) => s.pendingOrder);
  const alerts = useTraderStore((s) => s.alerts);

  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [ackSignature, setAckSignature] = useState(
    () => localStorage.getItem(ACK_KEY) ?? '',
  );

  const signature = useMemo(
    () => buildStatusSignature(pending, alerts),
    [pending, alerts],
  );
  const hasContent = pending != null || alerts.length > 0;
  const unread = hasContent && signature !== ackSignature;
  const summary = statusSummary(pending, alerts);
  const positionAlerts = alerts.filter((a) => a.priority === 'position').length;

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  useEffect(() => {
    if (!collapsed && hasContent) {
      setAckSignature(signature);
      localStorage.setItem(ACK_KEY, signature);
    }
  }, [collapsed, signature, hasContent]);

  return (
    <section
      className={`status-dock status-dock--embedded${
        collapsed ? ' status-dock--collapsed' : ''
      }${positionAlerts > 0 ? ' status-dock--position' : ''}${
        unread ? ' status-dock--unread' : ''
      }`}
      aria-label="Order status and alerts"
    >
      <header className="status-dock__head">
        <button
          type="button"
          className="status-dock__collapse"
          aria-expanded={!collapsed}
          title={
            collapsed
              ? unread
                ? 'Expand to read status (unread)'
                : 'Expand order status and alerts'
              : 'Collapse status'
          }
          onClick={() => setCollapsed((v) => !v)}
        >
          <span className="status-dock__chevron" aria-hidden="true">
            {collapsed ? '▴' : '▾'}
          </span>
          <span className="status-dock__title">Status</span>
          {unread ? (
            <span className="status-dock__unreadDot" aria-hidden="true" title="Unread" />
          ) : null}
        </button>
        {collapsed && unread && summary ? (
          <span className="status-dock__summary">{summary}</span>
        ) : null}
        {collapsed && !unread && !summary ? (
          <span className="status-dock__summary status-dock__summary--idle">
            No orders or alerts
          </span>
        ) : null}
        {unread && alerts.length > 0 ? (
          <span
            className={`status-dock__badge${
              positionAlerts > 0 ? ' status-dock__badge--position' : ''
            }`}
            title="Unread alerts"
          >
            {positionAlerts > 0 ? positionAlerts : alerts.length}
          </span>
        ) : null}
      </header>

      {!collapsed ? (
        <div
          className="status-dock__body"
          style={{ height: bodyHeight, maxHeight: bodyHeight }}
          aria-live="polite"
        >
          {hasContent ? (
            <>
              <OrderBanner />
              <AlertDock />
            </>
          ) : (
            <p className="status-dock__empty">No pending orders or alerts.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
