import { useEffect, useRef, useState } from "react";
import type { BarAlertColor, BarClockAlert } from "./barClockAlertModel";
import {
  alertsCrossed,
  chimeAlerts,
  clampAlertAtSec,
  elapsedIntoBarSec,
  holdAlertColor,
  loadBarClockAlerts,
  patchBarClockAlert,
  pickFlashAlert,
  saveBarClockAlerts,
} from "./barClockAlertModel";
import { playBarClockChime, playBarClockChimes, unlockBarClockChime } from "./barClockChime";

const FLASH_MS = 800;

type AlertPatch = Partial<Pick<BarClockAlert, "enabled" | "atSec" | "chimeEnabled">>;

export function useBarClockAlerts(params: {
  sessionReady: boolean;
  countdownSec: number;
  intervalSec: number;
  simNowMs: number | null;
}): {
  alerts: BarClockAlert[];
  patch: (id: string, patch: AlertPatch) => void;
  elapsedSec: number;
  remainingSec: number;
  hold: BarAlertColor | null;
  flash: BarAlertColor | null;
} {
  const { sessionReady, countdownSec, intervalSec, simNowMs } = params;
  const [alerts, setAlerts] = useState<BarClockAlert[]>(() => loadBarClockAlerts());
  const [flash, setFlash] = useState<BarAlertColor | null>(null);
  const prevElapsedRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const elapsedSec = sessionReady ? elapsedIntoBarSec(countdownSec, intervalSec) : 0;
  const remainingSec = sessionReady ? Math.max(0, Math.floor(countdownSec)) : 0;
  const hold = sessionReady ? holdAlertColor(elapsedSec, alerts) : null;

  useEffect(() => {
    if (!sessionReady) {
      prevElapsedRef.current = null;
      setFlash(null);
      return;
    }
    const crossed = alertsCrossed(prevElapsedRef.current, elapsedSec, intervalSec, alerts);
    prevElapsedRef.current = elapsedSec;
    const top = pickFlashAlert(crossed);
    const chimes = chimeAlerts(crossed);
    if (!top && !chimes.length) return;
    console.log("[tt-bar-alert] fired", {
      flashId: top?.id ?? null,
      flashColor: top?.color ?? null,
      chimeColors: chimes.map((c) => c.color),
      elapsedSec,
      remainingSec,
      intervalSec,
      simNowMs,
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
  }, [sessionReady, elapsedSec, intervalSec, alerts, remainingSec, simNowMs]);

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
      console.log("[tt-bar-alert] config", {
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

  return { alerts, patch, elapsedSec, remainingSec, hold, flash };
}

export function BarClockAlertControls(props: {
  alerts: BarClockAlert[];
  intervalSec: number;
  onPatch: (id: string, patch: AlertPatch) => void;
}) {
  return (
    <div
      className="barClockAlerts"
      title="Flash chrome (not the candles) and/or chime at these seconds into the bar"
    >
      {props.alerts.map((a) => (
        <BarClockAlertRow
          key={a.id}
          alert={a}
          intervalSec={props.intervalSec}
          onPatch={props.onPatch}
        />
      ))}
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
  const tone = alert.color === "red" ? "red" : "orange";
  const armed = alert.enabled || alert.chimeEnabled;
  return (
    <div className={`barClockAlert barClockAlert--${tone}`}>
      <div className="btn-row barClockAlert__toggles">
        <button
          type="button"
          className={`btn-toggle btn-toggle--compact barClockAlert__on${
            alert.enabled ? " btn-toggle--active" : ""
          }`}
          aria-pressed={alert.enabled}
          title={`Enable ${tone} flash at ${alert.atSec}s into the bar`}
          onClick={() => onPatch(alert.id, { enabled: true })}
        >
          On
        </button>
        <button
          type="button"
          className={`btn-toggle btn-toggle--compact barClockAlert__off${
            !alert.enabled ? " btn-toggle--active" : ""
          }`}
          aria-pressed={!alert.enabled}
          title={`Disable ${tone} visual flash`}
          onClick={() => onPatch(alert.id, { enabled: false })}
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
      <span className="barClockAlert__hint">{left}s left</span>
      <div className="btn-row barClockAlert__chime">
        <button
          type="button"
          className={`btn-toggle btn-toggle--compact barClockAlert__chimeOn${
            alert.chimeEnabled ? " btn-toggle--active" : ""
          }`}
          aria-pressed={alert.chimeEnabled}
          title={`${tone} chime ${alert.chimeEnabled ? "on" : "off"} — separate from stop-loss chime`}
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
