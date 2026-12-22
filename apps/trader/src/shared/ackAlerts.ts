import type { AckAlert, AckPriority, Notification, NotifyKind } from './types';

/**
 * Latched-alert bookkeeping.
 *
 * The problem being solved: on 2026-09-02 a 595/1000 partial fill was announced
 * correctly, then ~20 order rejections arrived behind it. In a newest-first
 * scrolling list the one message that mattered — you are now long 595 shares you
 * did not intend to hold — was pushed off screen by the noise, and the operator
 * only found out when the residual position blocked every subsequent order.
 *
 * So two rules drive everything here:
 *
 *   1. Near-identical messages COLLAPSE. The rejections differed only in their
 *      prices, so twenty of them are one fact repeated, not twenty facts.
 *   2. A position-changing event OUTRANKS a refusal. When the cap is reached,
 *      the routine refusal is what falls off, never the fill.
 */

/** Distinct rows kept. Beyond this the lowest-ranked, oldest rows fall off. */
export const MAX_ACK_ALERTS = 8;

/**
 * Reserved rows that only `position` alerts may occupy.
 *
 * Without a reservation the cap has a hole big enough to reproduce the original
 * bug: rejections arrive as kind `error`, so a run of rejections with distinct
 * collapse keys can fill all 8 rows, and since ties break on recency the oldest
 * row — the partial fill from before the flood — is the first thing dropped.
 * Refusals may therefore never take more than `MAX_ACK_ALERTS - MAX_POSITION_ALERTS`
 * rows while position rows are waiting.
 */
export const MAX_POSITION_ALERTS = 5;

/**
 * Collapse key: kind plus the message with every number blanked.
 *
 * Blanking numbers is the load-bearing part. "Price moved past tol — RGTI short
 * touch 14.66 is beyond 14.65" and the same sentence at 14.71/14.70 are the same
 * fact, but they are not string-equal, so a naive key would produce a fresh row
 * per click and re-create the flood this exists to prevent. Symbols and words
 * survive, so a fill never collapses into a rejection.
 */
export function ackAlertKey(kind: NotifyKind, message: string): string {
  return `${kind}::${message.replace(/[\d]+(\.[\d]+)?/g, '#')}`;
}

/**
 * Priority for a notification, defaulting from its kind when unstated.
 *
 * A `fill` always changed the account. Everything else is treated as a refusal
 * unless the emitter says otherwise — which `fillRecorder` does for a failed
 * ledger write, the one `error` that means shares really moved.
 */
export function ackAlertPriority(n: Pick<Notification, 'kind' | 'ackPriority'>): AckPriority {
  if (n.ackPriority) return n.ackPriority;
  return n.kind === 'fill' ? 'position' : 'refusal';
}

/**
 * Sort rank. Lower sorts first.
 *
 * Priority decides first — a position row always sits above a refusal, no matter
 * how recent the refusal is — then kind, so a hard `error` sits above a routine
 * `info` inside the same priority band.
 */
export function ackAlertRank(kind: NotifyKind): number {
  switch (kind) {
    case 'fill':
    case 'error':
      return 0;
    case 'fill_failed':
      return 1;
    case 'requested':
    case 'info':
      return 2;
  }
}

function sortAlerts(alerts: AckAlert[]): AckAlert[] {
  return [...alerts].sort(
    (a, b) =>
      (a.priority === 'position' ? 0 : 1) - (b.priority === 'position' ? 0 : 1) ||
      ackAlertRank(a.kind) - ackAlertRank(b.kind) ||
      b.lastTs - a.lastTs,
  );
}

/**
 * Apply the cap with the position reservation.
 *
 * Position rows are taken first, up to `MAX_POSITION_ALERTS`. Refusals then fill
 * whatever is actually left — which is the whole table when no position row is
 * present, so a quiet day still shows 8 refusals.
 */
function capAlerts(sorted: AckAlert[]): AckAlert[] {
  const position = sorted.filter((a) => a.priority === 'position').slice(0, MAX_POSITION_ALERTS);
  const refusalBudget = MAX_ACK_ALERTS - position.length;
  const refusals = sorted.filter((a) => a.priority === 'refusal').slice(0, refusalBudget);
  return sortAlerts([...position, ...refusals]);
}

/**
 * Fold a notification into the latched set.
 *
 * Never mutates the input. An existing key increments its count and adopts the
 * newer message, so the row shows the latest real numbers with the repeat count
 * beside it.
 */
export function mergeAckAlert(existing: AckAlert[], n: Notification): AckAlert[] {
  const key = ackAlertKey(n.kind, n.message);
  const prior = existing.find((a) => a.key === key);

  const next: AckAlert = prior
    ? {
        ...prior,
        message: n.message,
        count: prior.count + 1,
        firstTs: Math.min(prior.firstTs, n.ts),
        lastTs: Math.max(prior.lastTs, n.ts),
        // Adopt the newest action. A second sync reports the rows that are
        // outstanding NOW, so the stale id list must not win.
        action: n.ackAction ?? prior.action,
      }
    : {
        key,
        kind: n.kind,
        priority: ackAlertPriority(n),
        message: n.message,
        count: 1,
        firstTs: n.ts,
        lastTs: n.ts,
        action: n.ackAction,
      };

  const merged = [...existing.filter((a) => a.key !== key), next];
  return capAlerts(sortAlerts(merged));
}

export function dismissAckAlert(existing: AckAlert[], key: string): AckAlert[] {
  return existing.filter((a) => a.key !== key);
}

/** True when any latched alert reports a change to the account. */
export function hasPositionAffectingAlert(alerts: AckAlert[]): boolean {
  return alerts.some((a) => a.priority === 'position');
}
