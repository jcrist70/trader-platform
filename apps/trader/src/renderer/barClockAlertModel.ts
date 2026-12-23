export type BarAlertColor = 'orange' | 'red';

export interface BarClockAlert {
  id: string;
  enabled: boolean;
  /** Seconds elapsed into the current bar (1m: 30 → 0:30 left, 50 → 0:10 left). */
  atSec: number;
  color: BarAlertColor;
  /** Independent of the visual flash — short chime at this mark. */
  chimeEnabled: boolean;
}

export const DEFAULT_BAR_CLOCK_ALERTS: BarClockAlert[] = [
  { id: 'orange', enabled: true, atSec: 30, color: 'orange', chimeEnabled: true },
  { id: 'red', enabled: true, atSec: 50, color: 'red', chimeEnabled: true },
];

export const LIVE_BAR_INTERVAL_SEC = 60;

const STORAGE_KEY = 'tr.barClockAlerts.v1';

/** Alpaca 1Min bars are left-aligned to Unix minute starts (UTC). */
export function elapsedIntoUnixBarSec(
  nowMs: number,
  intervalSec: number = LIVE_BAR_INTERVAL_SEC,
): number {
  const interval = Math.max(1, Math.floor(intervalSec));
  const unixSec = Math.floor(Math.max(0, nowMs) / 1000);
  return unixSec % interval;
}

export function remainingInUnixBarSec(
  nowMs: number,
  intervalSec: number = LIVE_BAR_INTERVAL_SEC,
): number {
  const interval = Math.max(1, Math.floor(intervalSec));
  return interval - elapsedIntoUnixBarSec(nowMs, interval);
}

export function elapsedIntoBarSec(countdownSec: number, intervalSec: number): number {
  const interval = Math.max(1, Math.floor(intervalSec));
  const remaining = Math.max(0, Math.floor(countdownSec));
  return Math.min(interval, Math.max(0, interval - remaining));
}

export function clampAlertAtSec(atSec: number, intervalSec: number): number {
  const interval = Math.max(1, Math.floor(intervalSec));
  if (!Number.isFinite(atSec)) return 1;
  return Math.min(interval, Math.max(1, Math.floor(atSec)));
}

/**
 * Alerts whose atSec was crossed between prevElapsed (exclusive) and nextElapsed
 * (inclusive). A wrap (elapsed dropped) is a new bar: fire leftover marks on the
 * old bar, then marks already reached on the new bar.
 */
export function alertsCrossed(
  prevElapsed: number | null,
  nextElapsed: number,
  intervalSec: number,
  alerts: BarClockAlert[],
): BarClockAlert[] {
  if (prevElapsed == null) return [];
  const interval = Math.max(1, Math.floor(intervalSec));
  const prev = Math.max(0, Math.floor(prevElapsed));
  const next = Math.max(0, Math.floor(nextElapsed));
  return alerts.filter((a) => {
    if (!a.enabled && !a.chimeEnabled) return false;
    const at = Math.floor(a.atSec);
    if (!(at > 0) || at > interval) return false;
    if (next >= prev) return prev < at && next >= at;
    const onOldBar = prev < at && at <= interval;
    const onNewBar = next >= at;
    return onOldBar || onNewBar;
  });
}

/** Later-in-bar enabled hit wins (50s red overrides 30s orange). */
export function holdAlertColor(
  elapsedSec: number,
  alerts: BarClockAlert[],
): BarAlertColor | null {
  const elapsed = Math.floor(elapsedSec);
  let best: BarClockAlert | null = null;
  for (const a of alerts) {
    if (!a.enabled) continue;
    if (!(a.atSec > 0) || elapsed < a.atSec) continue;
    if (!best || a.atSec >= best.atSec) best = a;
  }
  return best?.color ?? null;
}

export function pickFlashAlert(crossed: BarClockAlert[]): BarClockAlert | null {
  const visual = crossed.filter((a) => a.enabled);
  if (!visual.length) return null;
  return [...visual].sort((a, b) => b.atSec - a.atSec)[0] ?? null;
}

export function chimeAlerts(crossed: BarClockAlert[]): BarClockAlert[] {
  return crossed.filter((a) => a.chimeEnabled).sort((a, b) => a.atSec - b.atSec);
}

export function defaultBarClockAlerts(): BarClockAlert[] {
  return DEFAULT_BAR_CLOCK_ALERTS.map((a) => ({ ...a }));
}

function asAlertRow(raw: unknown): Partial<BarClockAlert> | null {
  if (!raw || typeof raw !== 'object') return null;
  return raw as Partial<BarClockAlert>;
}

export function loadBarClockAlerts(): BarClockAlert[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultBarClockAlerts();
    const parsed = JSON.parse(raw) as { alerts?: unknown };
    if (!Array.isArray(parsed.alerts) || parsed.alerts.length < 2) {
      return defaultBarClockAlerts();
    }
    const rows = parsed.alerts;
    return defaultBarClockAlerts().map((d, i) => {
      const row = asAlertRow(rows[i]);
      const atSec = Number(row?.atSec);
      return {
        ...d,
        enabled: row?.enabled === false ? false : true,
        atSec: Number.isFinite(atSec) && atSec > 0 ? Math.floor(atSec) : d.atSec,
        chimeEnabled: row?.chimeEnabled === false ? false : true,
      };
    });
  } catch {
    return defaultBarClockAlerts();
  }
}

export function saveBarClockAlerts(alerts: BarClockAlert[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ alerts }));
}

export function patchBarClockAlert(
  alerts: BarClockAlert[],
  id: string,
  patch: Partial<Pick<BarClockAlert, 'enabled' | 'atSec' | 'chimeEnabled'>>,
): BarClockAlert[] {
  return alerts.map((a) => (a.id === id ? { ...a, ...patch } : a));
}
