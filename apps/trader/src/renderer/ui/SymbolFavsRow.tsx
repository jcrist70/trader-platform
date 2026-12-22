import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  dropIndexAtPoint,
  dragExceededThreshold,
  persistSymbolFavsOrder,
  reorderSymbolFavs,
} from '../symbolFavs';

type DragSession = {
  pointerId: number;
  fromIndex: number;
  startX: number;
  startY: number;
  active: boolean;
  snapshot: string[];
};

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

export function SymbolFavsRow(props: {
  favs: string[];
  activeSymbol: string;
  openToneBySymbol?: Record<string, 'profit' | 'loss'>;
  onSelect: (sym: string) => void;
  onRemove: (sym: string) => void;
  onOrderChange: (next: string[]) => void;
}) {
  const { favs, activeSymbol, openToneBySymbol = {}, onSelect, onRemove, onOrderChange } =
    props;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const favsRef = useRef(favs);
  const onOrderChangeRef = useRef(onOrderChange);
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickRef = useRef(false);
  const [draggingSym, setDraggingSym] = useState<string | null>(null);
  favsRef.current = favs;
  onOrderChangeRef.current = onOrderChange;

  function endDrag(opts: { persist: boolean; restore: boolean; source: string }): void {
    const session = dragRef.current;
    dragRef.current = null;
    setDraggingSym(null);
    if (!session?.active) return;
    if (opts.restore) {
      console.log('[symbolFavs] drag cancel', {
        source: opts.source,
        restored: session.snapshot,
      });
      onOrderChangeRef.current(session.snapshot);
      favsRef.current = session.snapshot;
      return;
    }
    const next = favsRef.current;
    if (opts.persist && !sameOrder(session.snapshot, next)) {
      console.log('[symbolFavs] drop — order saved', {
        source: opts.source,
        before: session.snapshot,
        after: next,
      });
      persistSymbolFavsOrder(next);
      onOrderChangeRef.current(next);
      return;
    }
    console.log('[symbolFavs] drop — order unchanged', {
      source: opts.source,
      favs: next,
    });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !dragRef.current?.active) return;
      e.preventDefault();
      suppressClickRef.current = true;
      endDrag({ persist: false, restore: true, source: 'escape' });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const onPickPointerDown = (sym: string, index: number, e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      fromIndex: index,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      snapshot: [...favsRef.current],
    };
    console.log('[symbolFavs] pointer down (click until threshold)', {
      symbol: sym,
      index,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const onPickPointerMove = (sym: string, e: PointerEvent<HTMLButtonElement>) => {
    const session = dragRef.current;
    if (!session || e.pointerId !== session.pointerId) return;
    if (!session.active) {
      if (!dragExceededThreshold(session.startX, session.startY, e.clientX, e.clientY)) {
        return;
      }
      session.active = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraggingSym(sym);
      console.log('[symbolFavs] drag start', {
        symbol: sym,
        fromIndex: session.fromIndex,
        favs: favsRef.current,
        dx: e.clientX - session.startX,
        dy: e.clientY - session.startY,
      });
    }
    e.preventDefault();
    const row = rowRef.current;
    if (!row) return;
    const rects = [...row.querySelectorAll<HTMLElement>('.symbol-fav')].map((el) =>
      el.getBoundingClientRect(),
    );
    const toIndex = dropIndexAtPoint(e.clientX, e.clientY, rects);
    if (toIndex === session.fromIndex) return;
    const next = reorderSymbolFavs(favsRef.current, session.fromIndex, toIndex);
    if (next === favsRef.current) return;
    console.log('[symbolFavs] drag move', {
      symbol: sym,
      fromIndex: session.fromIndex,
      toIndex,
      after: next,
      x: e.clientX,
      y: e.clientY,
    });
    session.fromIndex = toIndex;
    favsRef.current = next;
    onOrderChangeRef.current(next);
  };

  const onPickPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const session = dragRef.current;
    if (!session || e.pointerId !== session.pointerId) return;
    if (session.active) {
      suppressClickRef.current = true;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      endDrag({ persist: true, restore: false, source: 'pointerup' });
      return;
    }
    dragRef.current = null;
  };

  const onPickPointerCancel = (e: PointerEvent<HTMLButtonElement>) => {
    const session = dragRef.current;
    if (!session || e.pointerId !== session.pointerId) return;
    if (session.active) suppressClickRef.current = true;
    endDrag({ persist: false, restore: true, source: 'pointercancel' });
  };

  return (
    <div
      ref={rowRef}
      className={`symbol-favs${draggingSym ? ' symbol-favs--dragging' : ''}`}
      aria-label="Favorite symbols"
    >
      {favs.map((sym, index) => {
        const key = sym.toUpperCase();
        const isActive = key === activeSymbol.toUpperCase();
        const openTone = isActive ? null : openToneBySymbol[key];
        const pickClass = isActive
          ? 'symbol-fav__pick symbol-fav__pick--active'
          : openTone === 'profit'
            ? 'symbol-fav__pick symbol-fav__pick--open-pos'
            : openTone === 'loss'
              ? 'symbol-fav__pick symbol-fav__pick--open-neg'
              : 'symbol-fav__pick';
        const title =
          openTone === 'profit'
            ? `${sym} · open position in profit (cached mark) · drag to reorder`
            : openTone === 'loss'
              ? `${sym} · open position in loss (cached mark) · drag to reorder`
              : `Select ${sym} · drag to reorder`;
        return (
        <div
          key={sym}
          className={`symbol-fav${sym === draggingSym ? ' symbol-fav--dragging' : ''}`}
        >
          <button
            type="button"
            className={pickClass}
            title={title}
            onPointerDown={(e) => onPickPointerDown(sym, index, e)}
            onPointerMove={(e) => onPickPointerMove(sym, e)}
            onPointerUp={onPickPointerUp}
            onPointerCancel={onPickPointerCancel}
            onClick={() => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                console.log('[symbolFavs] click suppressed after drag', { symbol: sym });
                return;
              }
              onSelect(sym);
            }}
          >
            {sym}
          </button>
          <button
            type="button"
            className="symbol-fav__remove"
            aria-label={`Remove ${sym} from favs`}
            title={`Remove ${sym}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onRemove(sym)}
          >
            ×
          </button>
        </div>
        );
      })}
    </div>
  );
}
