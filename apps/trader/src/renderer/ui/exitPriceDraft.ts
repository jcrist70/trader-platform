/** Exit $ draft helpers — stamp / fill default / flatten-clear. Never arms. */

import type { Side } from '../../shared/types';

export function formatExitPrice(n: number): string {
  if (!(n > 0) || !Number.isFinite(n)) return '';
  return n >= 1 ? n.toFixed(2) : n.toFixed(4);
}

/**
 * On entry fill: keep a stamped/edited draft; otherwise seed Exit $ to fill.
 */
export function nextExitPriceOnFill(current: string, fillPrice: number): string {
  const existing = Number(current);
  if (existing > 0 && Number.isFinite(existing)) return current;
  return formatExitPrice(fillPrice);
}

/** Slot 2 default: opposite touch — ask for long, bid for short (typical target side). */
export function defaultExitPrice2Touch(
  side: Side | undefined,
  bid: number | undefined,
  ask: number | undefined,
): number | null {
  if (side == null || bid == null || ask == null || !(bid > 0) || !(ask > 0)) {
    return null;
  }
  return side === 'long' ? ask : bid;
}

export function nextExitPrice2OnFill(
  current: string,
  side: Side,
  bid: number,
  ask: number,
): string {
  const existing = Number(current);
  if (existing > 0 && Number.isFinite(existing)) return current;
  const touch = defaultExitPrice2Touch(side, bid, ask);
  return touch != null ? formatExitPrice(touch) : '';
}

/** Use stored draft, else a live touch fallback (placeholder is not a controlled value). */
export function resolveExitDraftPrice(
  raw: string,
  fallback: number | null | undefined,
): number | null {
  const n = Number(raw);
  if (n > 0 && Number.isFinite(n)) return n;
  if (fallback != null && fallback > 0 && Number.isFinite(fallback)) return fallback;
  return null;
}

/** Drop the EXIT? draft when the desk goes from open → flat (Flatten or auto-exit). */
export function shouldClearPendingOnFlat(
  prevOpenCount: number,
  nextOpenCount: number,
): boolean {
  return prevOpenCount > 0 && nextOpenCount === 0;
}

/**
 * Pane Y for coordinateToPrice. Prefer param.point.y (series pane).
 * localY is relative to a canvas element and will miss-price or return null.
 */
export function resolveStampCoordinateY(param: {
  point?: { y?: number } | null;
  sourceEvent?: { localY?: number } | null;
}): number | null {
  const y = param.point?.y;
  if (typeof y === 'number' && Number.isFinite(y)) return y;
  const local = param.sourceEvent?.localY;
  if (typeof local === 'number' && Number.isFinite(local)) return local;
  return null;
}

export function isAltKeyEvent(e: { key?: string; code?: string }): boolean {
  return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';
}

/**
 * macOS Option+click often drops altKey on the mouse event (and may keyup Alt
 * before the click). Keep a short armed window after Option keydown. Shift is
 * the reliable Mac fallback.
 */
export function isStampModifier(params: {
  altKey?: boolean;
  shiftKey?: boolean;
  altHeld: boolean;
  altArmedUntilMs: number;
  nowMs: number;
}): boolean {
  if (params.shiftKey) return true;
  if (params.altKey) return true;
  if (params.altHeld) return true;
  return params.nowMs < params.altArmedUntilMs;
}

/**
 * After a successful ⌥/Shift-click stamp, EXIT line mode stays on and
 * captures pointerdown (blocks pan/zoom) until Esc or Arm exit.
 */
export function isChartStampCapture(params: {
  exitLineMode: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  altHeld: boolean;
  altArmedUntilMs: number;
  nowMs: number;
}): boolean {
  // Platform 0.15.2: stamping an exit on the chart belonged to Arm exit, which is removed pending review
  // (apps/trader/REVIEW.md). ⌥/Shift-clicks now go to the chart and its drawing tools as plain clicks.
  void params;
  return false;
}

/**
 * Option keyup on macOS often precedes the mouse event. Keep a post-keyup
 * window so the following pointerdown still stamps even after a long hold
 * (the keydown armed-until would already have expired).
 */
export function nextAltArmedUntilMs(
  nowMs: number,
  event: 'down' | 'up',
  prevUntil: number,
): number {
  if (event === 'down') return nowMs + 8_000;
  return Math.max(prevUntil, nowMs + 1_000);
}
