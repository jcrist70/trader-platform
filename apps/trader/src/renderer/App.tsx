import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { CandleChart } from './ui/CandleChart';
import { AccountSidePanel } from './ui/AccountSidePanel';
import { Ledger, OpenPlHero } from './ui/Ledger';
import { StatusDock } from './ui/StatusDock';
import { AppHeader } from './ui/AppHeader';
import { BarClockHud, type BarAlertColorState } from './ui/BarClockAlertPanel';
import { useTraderStore } from './store';

export function App() {
  const initError = useTraderStore((s) => s.initError);
  const [barAlert, setBarAlert] = useState<BarAlertColorState>({
    hold: null,
    flash: null,
  });
  /** Collapsed-by-default ledger (toolbar + peek at OPEN); drag chart resize handle to expand */
  const [ledgerH, setLedgerH] = useState(96);
  const [statusBodyH, setStatusBodyH] = useState(() => {
    const raw = Number(localStorage.getItem('tr.statusDock.height.v1'));
    if (!Number.isFinite(raw) || raw <= 0) return 120;
    return Math.min(320, Math.max(48, raw));
  });
  const chartDragRef = useRef<{ startY: number; startH: number } | null>(null);
  const statusDragRef = useRef<{ startY: number; startH: number } | null>(null);
  const barAlertClass = [
    barAlert.hold ? `barAlert-hold-${barAlert.hold}` : '',
    barAlert.flash ? `barAlert-flash-${barAlert.flash}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  // Stable element identity — the memoized chart must not re-render when App
  // re-renders for an alert color change or a ledger resize drag.
  const barClock = useMemo(() => <BarClockHud onAlertColor={setBarAlert} />, []);

  function onChartResizeStart(e: PointerEvent<HTMLDivElement>): void {
    chartDragRef.current = { startY: e.clientY, startH: ledgerH };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onChartResizeMove(e: PointerEvent<HTMLDivElement>): void {
    if (!chartDragRef.current) return;
    const dy = chartDragRef.current.startY - e.clientY;
    const next = Math.min(480, Math.max(64, chartDragRef.current.startH + dy));
    setLedgerH(next);
  }

  function onChartResizeEnd(): void {
    chartDragRef.current = null;
  }

  function onStatusSepStart(e: PointerEvent<HTMLDivElement>): void {
    statusDragRef.current = { startY: e.clientY, startH: statusBodyH };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onStatusSepMove(e: PointerEvent<HTMLDivElement>): void {
    if (!statusDragRef.current) return;
    const dy = e.clientY - statusDragRef.current.startY;
    const next = Math.min(
      320,
      Math.max(48, statusDragRef.current.startH + dy),
    );
    setStatusBodyH(next);
  }

  function onStatusSepEnd(): void {
    if (!statusDragRef.current) return;
    statusDragRef.current = null;
    setStatusBodyH((h) => {
      localStorage.setItem('tr.statusDock.height.v1', String(h));
      return h;
    });
  }

  if (initError) {
    return (
      <div className="panel" style={{ margin: 24, borderColor: '#7f1d1d' }}>
        <h2>Startup Error</h2>
        <p>{initError}</p>
      </div>
    );
  }

  return (
    <div className={`app-shell${barAlertClass ? ` ${barAlertClass}` : ''}`}>
      <AppHeader />
      <div className="app">
        <AccountSidePanel />
        <div className="right-col">
          <OpenPlHero />
          <CandleChart barClock={barClock} />
          <div
            className="chartResize"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize chart height"
            tabIndex={0}
            title="Drag to resize chart height"
            onPointerDown={onChartResizeStart}
            onPointerMove={onChartResizeMove}
            onPointerUp={onChartResizeEnd}
          />
          <div className="ledgerColumn">
            <div className="ledgerScroll" style={{ height: ledgerH }}>
              <Ledger />
            </div>
            <div
              className="ledgerStatusSep"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize status area height"
              aria-valuenow={statusBodyH}
              tabIndex={0}
              title="Drag to resize status height"
              onPointerDown={onStatusSepStart}
              onPointerMove={onStatusSepMove}
              onPointerUp={onStatusSepEnd}
              onPointerCancel={onStatusSepEnd}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  setStatusBodyH((h) => {
                    const next = Math.min(320, h + 16);
                    localStorage.setItem('tr.statusDock.height.v1', String(next));
                    return next;
                  });
                } else if (e.key === 'ArrowUp') {
                  setStatusBodyH((h) => {
                    const next = Math.max(48, h - 16);
                    localStorage.setItem('tr.statusDock.height.v1', String(next));
                    return next;
                  });
                } else {
                  return;
                }
                e.preventDefault();
              }}
            />
            <StatusDock bodyHeight={statusBodyH} />
          </div>
        </div>
      </div>
    </div>
  );
}
