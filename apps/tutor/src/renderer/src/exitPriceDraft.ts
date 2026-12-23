/** Exit $ draft helpers — stamp / fill default / flatten-clear. Never arms. */

export function formatExitPrice(n: number): string {
  if (!(n > 0) || !Number.isFinite(n)) return "";
  return n >= 1 ? n.toFixed(2) : n.toFixed(4);
}

/**
 * On entry fill: keep a stamped/edited draft; otherwise seed Exit $ to fill (entryAvg).
 */
export function nextExitPriceOnFill(current: string, fillPrice: number): string {
  const existing = Number(current);
  if (existing > 0 && Number.isFinite(existing)) return current;
  return formatExitPrice(fillPrice);
}

/** Drop the EXIT? draft when the desk goes from open → flat (Flatten or auto-exit). */
export function shouldClearPendingOnFlat(prevOpenCount: number, nextOpenCount: number): boolean {
  return prevOpenCount > 0 && nextOpenCount === 0;
}
