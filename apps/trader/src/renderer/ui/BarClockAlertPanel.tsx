import { useEffect, useRef, useState } from 'react';
import type { BarAlertColor, BarClockAlert } from '../barClockAlertModel';
import {
  LIVE_BAR_INTERVAL_SEC,
  alertsCrossed,
  chimeAlerts,
  clampAlertAtSec,
  elapsedIntoUnixBarSec,
  holdAlertColor,
  loadBarClockAlerts,
  patchBarClockAlert,
  pickFlashAlert,
  remainingInUnixBarSec,
  saveBarClockAlerts,
} from '../barClockAlertModel';
import {
  playBarClockChime,
  playBarClockChimes,
  unlockBarClockChime,
} from '../barClockChime';
import { loadFillChimeEnabled, saveFillChimeEnabled } from '../fillChimePref';
import { playFillSound } from '../sounds';
import { formatAlertLeftHint } from '../chimeSpecs';
import {
  formatElapsedClock,
  latestOpenFillAtMs,
  oldestOpenFillAtMs,
} from '../../shared/sinceLastFill';
import { useTraderStore } from '../store';

const FLASH_MS = 800;
/** Land just past the whole second so `Math.floor(now / 1000)` has advanced. */
const SECOND_EPSILON_MS = 12;

type AlertPatch = Partial<
  Pick<BarClockAlert, 'enabled' | 'atSec' | 'chimeEnabled'>
>;

export function formatBarCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function useBarClockAlerts(params?: { intervalSec?: number }): {
  alerts: BarClockAlert[];
  patch: (id: string, patch: AlertPatch) => void;
  elapsedSec: number;
  remainingSec: number;
  intervalSec: number;
  hold: BarAlertColor | null;
  flash: BarAlertColor | null;
  nowMs: number;
} {
  const intervalSec = params?.intervalSec ?? LIVE_BAR_INTERVAL_SEC;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [alerts, setAlerts] = useState<BarClockAlert[]>(() => loadBarClockAlerts());
  const [flash, setFlash] = useState<BarAlertColor | null>(null);
  const prevElapsedRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  // A free-running 250ms interval renders 4x/sec and drifts off the second
  // boundary, so a starved frame makes the visible countdown hold a value and
  // then skip one. Re-deriving the next delay from the real clock every tick
  // pins the digit flip to the boundary and self-corrects after any stall.
  useEffect(() => {
    let timer: number | null = null;
    const tick = (): void => {
      const now = Date.now();
      setNowMs(now);
      timer = window.setTimeout(tick, 1000 - (now % 1000) + SECOND_EPSILON_MS);
    };
    tick();
    return () => {
      if (timer != null) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const unlock = () => unlockBarClockChime();
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  const elapsedSec = elapsedIntoUnixBarSec(nowMs, intervalSec);
  const remainingSec = remainingInUnixBarSec(nowMs, intervalSec);
  const hold = holdAlertColor(elapsedSec, alerts);

  useEffect(() => {
    const crossed = alertsCrossed(
      prevElapsedRef.current,
      elapsedSec,
      intervalSec,
      alerts,
    );
    prevElapsedRef.current = elapsedSec;
    const top = pickFlashAlert(crossed);
    const chimes = chimeAlerts(crossed);
    if (!top && !chimes.length) return;
    console.log('[tr-bar-alert] fired', {
      flashId: top?.id ?? null,
      flashColor: top?.color ?? null,
      chimeColors: chimes.map((c) => c.color),
      elapsedSec,
      remainingSec,
      intervalSec,
      nowMs,
      crossed: crossed.map((c) => ({
        id: c.id,
        atSec: c.atSec,
        color: c.color,
        enabled: c.enabled,
        chimeEnabled: c.chimeEnabled,
      })),
    });
    if (chimes.length) {
      playBarClockChimes(chimes.map((c) => c.color));
    }
    if (!top) return;
    setFlash(top.color);
    if (flashTimerRef.current != null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      setFlash(null);
      flashTimerRef.current = null;
    }, FLASH_MS);
  }, [elapsedSec, intervalSec, alerts, remainingSec, nowMs]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current != null) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  function patch(id: string, next: AlertPatch): void {
    setAlerts((prev) => {
      const patched =
        next.atSec != null
          ? patchBarClockAlert(prev, id, {
              ...next,
              atSec: clampAlertAtSec(next.atSec, intervalSec),
            })
          : patchBarClockAlert(prev, id, next);
      saveBarClockAlerts(patched);
      console.log('[tr-bar-alert] config', {
        id,
        patch: next,
        alerts: patched.map((a) => ({
          id: a.id,
          enabled: a.enabled,
          atSec: a.atSec,
          color: a.color,
          chimeEnabled: a.chimeEnabled,
        })),
      });
      return patched;
    });
  }

  return { alerts, patch, elapsedSec, remainingSec, intervalSec, hold, flash, nowMs };
}

export type BarAlertColorState = {
  hold: BarAlertColor | null;
  flash: BarAlertColor | null;
};

/**
 * Owns the countdown tick so a per-second re-render stays inside this subtree.
 * Calling `useBarClockAlerts` in App re-rendered the whole chart tree instead.
 * Only the alert colors, which change a few times per bar, are reported upward.
 */
export function BarClockHud(props: {
  onAlertColor?: (state: BarAlertColorState) => void;
}) {
  const bar = useBarClockAlerts();
  const onAlertColor = props.onAlertColor;

  useEffect(() => {
    onAlertColor?.({ hold: bar.hold, flash: bar.flash });
  }, [onAlertColor, bar.hold, bar.flash]);

  return (
    <BarClockAlertControls
      alerts={bar.alerts}
      intervalSec={bar.intervalSec}
      remainingSec={bar.remainingSec}
      hold={bar.hold}
      elapsedSec={bar.elapsedSec}
      flash={bar.flash}
      nowMs={bar.nowMs}
      onPatch={bar.patch}
    />
  );
}

export function BarClockAlertControls(props: {
  alerts: BarClockAlert[];
  intervalSec: number;
  remainingSec: number;
  hold: BarAlertColor | null;
  elapsedSec: number;
  flash: BarAlertColor | null;
  nowMs: number;
  onPatch: (id: string, patch: AlertPatch) => void;
}) {
  const firstOpenAtMs = useTraderStore((s) => oldestOpenFillAtMs(s.ledger));
  const lastOpenAtMs = useTraderStore((s) => latestOpenFillAtMs(s.ledger));
  const loggedOpenKeyRef = useRef<string | null>(null);
  const [fillChimeEnabled, setFillChimeEnabled] = useState(() =>
    loadFillChimeEnabled(),
  );
  const sinceFirst =
    firstOpenAtMs != null ? formatElapsedClock(props.nowMs - firstOpenAtMs) : null;
  const sinceLast =
    lastOpenAtMs != null ? formatElapsedClock(props.nowMs - lastOpenAtMs) : null;

  useEffect(() => {
    const key = `${firstOpenAtMs ?? 'null'}:${lastOpenAtMs ?? 'null'}`;
    if (loggedOpenKeyRef.current === key) return;
    loggedOpenKeyRef.current = key;
    console.log('[tr-fill-clock] still-open fills', {
      firstAtMs: firstOpenAtMs,
      lastAtMs: lastOpenAtMs,
      firstIso: firstOpenAtMs != null ? new Date(firstOpenAtMs).toISOString() : null,
      lastIso: lastOpenAtMs != null ? new Date(lastOpenAtMs).toISOString() : null,
    });
  }, [firstOpenAtMs, lastOpenAtMs]);

  return (
    <div className="barClockHud">
      <div
        className={`countdown${props.hold ? ` countdown--${props.hold}` : ''}`}
        title="Seconds remaining until this Alpaca 1m bar closes"
      >
        <span className="countdown__label">BAR</span>
        <span className="countdown__val">
          {formatBarCountdown(props.remainingSec)}
        </span>
      </div>
      <div
        className="countdown countdown--first"
        title={
          firstOpenAtMs != null
            ? `Time since first fill that is still open (${new Date(firstOpenAtMs).toLocaleTimeString()})`
            : 'Flat — no still-open fill'
        }
      >
        <span className="countdown__label">FIRST</span>
        <span className="countdown__val">{sinceFirst ?? '—'}</span>
      </div>
      <div
        className="countdown countdown--latest"
        title={
          lastOpenAtMs != null
            ? `Time since latest fill that is still open (${new Date(lastOpenAtMs).toLocaleTimeString()})`
            : 'Flat — no still-open fill'
        }
      >
        <span className="countdown__label">LATEST</span>
        <span className="countdown__val">{sinceLast ?? '—'}</span>
      </div>
      <div
        className="barClockAlerts"
        title="Flash chrome (not the candles) and/or chime at these seconds into the 1m bar"
      >
        {props.alerts.map((a) => (
          <BarClockAlertRow
            key={a.id}
            alert={a}
            intervalSec={props.intervalSec}
            onPatch={props.onPatch}
          />
        ))}
        <button
          type="button"
          className={`btn-toggle btn-toggle--compact barClockHud__fillChime${
            fillChimeEnabled ? ' btn-toggle--active' : ''
          }`}
          aria-pressed={fillChimeEnabled}
          title={
            fillChimeEnabled
              ? 'Fill chime on (G4→B4→D5 at each fill) — click to disable'
              : 'Fill chime off — click to enable'
          }
          onClick={() => {
            unlockBarClockChime();
            const next = !fillChimeEnabled;
            setFillChimeEnabled(next);
            saveFillChimeEnabled(next);
            if (next) playFillSound();
          }}
        >
          Fill Chime
        </button>
      </div>
      <span className="sr-only" aria-live="assertive">
        {props.flash
          ? `${props.flash} bar alert at ${props.elapsedSec}s into bar`
          : ''}
      </span>
    </div>
  );
}

function BarClockAlertRow(props: {
  alert: BarClockAlert;
  intervalSec: number;
  onPatch: (id: string, patch: AlertPatch) => void;
}) {
  const { alert, intervalSec, onPatch } = props;
  const left = Math.max(0, intervalSec - alert.atSec);
  const tone = alert.color === 'red' ? 'red' : 'orange';
  const armed = alert.enabled || alert.chimeEnabled;
  return (
    <div className={`barClockAlert barClockAlert--${tone}`}>
      <div className="btn-row barClockAlert__toggles">
        <button
          type="button"
          className={`btn-toggle btn-toggle--compact barClockAlert__on${
            alert.enabled ? ' btn-toggle--active' : ''
          }`}
          aria-pressed={alert.enabled}
          title={`Enable ${tone} flash at ${alert.atSec}s into the bar`}
          onClick={() =>
            onPatch(alert.id, { enabled: true, chimeEnabled: true })
          }
        >
          On
        </button>
        <button
          type="button"
          className={`btn-toggle btn-toggle--compact barClockAlert__off${
            !alert.enabled ? ' btn-toggle--active' : ''
          }`}
          aria-pressed={!alert.enabled}
          title={`Disable ${tone} flash and chime`}
          onClick={() =>
            onPatch(alert.id, { enabled: false, chimeEnabled: false })
          }
        >
          Off
        </button>
      </div>
      <label className="barClockAlert__time">
        <input
          type="number"
          min={1}
          max={intervalSec}
          step={1}
          value={alert.atSec}
          disabled={!armed}
          aria-label={`${tone} alert at seconds into bar`}
          onChange={(e) => onPatch(alert.id, { atSec: Number(e.target.value) })}
        />
        <span>s</span>
      </label>
      <span className="barClockAlert__hint">{formatAlertLeftHint(left)}</span>
      <div className="btn-row barClockAlert__chime">
        <button
          type="button"
          className={`btn-toggle btn-toggle--compact barClockAlert__chimeOn${
            alert.chimeEnabled ? ' btn-toggle--active' : ''
          }`}
          aria-pressed={alert.chimeEnabled}
          title={`${tone} chime ${alert.chimeEnabled ? 'on' : 'off'} — separate from fill chime`}
          onClick={() => {
            unlockBarClockChime();
            const next = !alert.chimeEnabled;
            onPatch(alert.id, { chimeEnabled: next });
            if (next) playBarClockChime(alert.color);
          }}
        >
          Chime
        </button>
      </div>
    </div>
  );
}
