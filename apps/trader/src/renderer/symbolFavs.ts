const STORAGE_KEY = 'trader.symbolFavs.v1';
const MAX_FAVS = 24;

export function loadSymbolFavs(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.toUpperCase().trim())
      .filter(Boolean)
      .slice(0, MAX_FAVS);
  } catch (err) {
    console.error('[symbolFavs] load failed', err);
    return [];
  }
}

export function saveSymbolFavs(symbols: string[]): void {
  const cleaned = [
    ...new Set(
      symbols.map((s) => s.toUpperCase().trim()).filter(Boolean),
    ),
  ].slice(0, MAX_FAVS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
    console.log('[symbolFavs] saved', { count: cleaned.length, symbols: cleaned });
  } catch (err) {
    console.error('[symbolFavs] save failed', err);
  }
}

/**
 * Pin a symbol without shuffling the row. Already-pinned names keep their
 * index (click-to-select must not reorder). New names append; at cap the
 * leftmost (oldest) chip is dropped.
 */
export function nextSymbolFavs(symbol: string, existing: string[]): string[] {
  const next = symbol.toUpperCase().trim();
  if (!next) return existing;
  if (existing.some((s) => s === next)) return existing;
  return [...existing, next].slice(-MAX_FAVS);
}

export function rememberSymbolFav(symbol: string, existing: string[]): string[] {
  const next = symbol.toUpperCase().trim();
  const updated = nextSymbolFavs(next, existing);
  if (updated === existing) {
    console.log('[symbolFavs] remember skipped — already pinned, order kept', {
      symbol: next,
      symbols: existing,
    });
    return existing;
  }
  console.log('[symbolFavs] remember append', {
    symbol: next,
    before: existing,
    after: updated,
  });
  saveSymbolFavs(updated);
  return updated;
}

export function removeSymbolFav(symbol: string, existing: string[]): string[] {
  const next = symbol.toUpperCase().trim();
  const updated = existing.filter((s) => s !== next);
  saveSymbolFavs(updated);
  return updated;
}

/** Click vs drag: movement below this stays a select. */
export const FAV_DRAG_THRESHOLD_PX = 6;

export function dragExceededThreshold(
  startX: number,
  startY: number,
  clientX: number,
  clientY: number,
  thresholdPx: number = FAV_DRAG_THRESHOLD_PX,
): boolean {
  const dx = clientX - startX;
  const dy = clientY - startY;
  return dx * dx + dy * dy >= thresholdPx * thresholdPx;
}

export function reorderSymbolFavs(
  symbols: string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= symbols.length ||
    toIndex >= symbols.length
  ) {
    return symbols;
  }
  const next = [...symbols];
  const [item] = next.splice(fromIndex, 1);
  if (item == null) return symbols;
  next.splice(toIndex, 0, item);
  return next;
}

export function dropIndexAtPoint(
  clientX: number,
  clientY: number,
  rects: Array<{ left: number; right: number; top: number; bottom: number }>,
): number {
  if (rects.length === 0) return 0;
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const d = (clientX - cx) ** 2 + (clientY - cy) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

export function persistSymbolFavsOrder(symbols: string[]): string[] {
  saveSymbolFavs(symbols);
  return symbols;
}
