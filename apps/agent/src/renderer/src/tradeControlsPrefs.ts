/** Local prefs for Agent / risk controls — survive app restarts (renderer localStorage). */

export type TradeControlsPrefs = {
  qty: number;
  maxPositionShares: number;
  warmupBars: number;
  /** Strategy catalog id (selector value), e.g. bb-mid-exit-10 */
  catalogId: string;
};

const STORAGE_KEY = "ta-trade-controls-v1";

export function defaultTradeControlsPrefs(): TradeControlsPrefs {
  return {
    qty: 500,
    maxPositionShares: 500,
    warmupBars: 23,
    catalogId: "ema-cross-9-21",
  };
}

function clampPosInt(n: unknown, fallback: number): number {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v >= 1 ? v : fallback;
}

/** Warmup may be 0 (no desk gate). */
function clampWarmup(n: unknown, fallback: number): number {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

function clampCatalogId(n: unknown, fallback: string): string {
  if (typeof n !== "string") return fallback;
  const s = n.trim();
  return s.length > 0 ? s : fallback;
}

export function loadTradeControlsPrefs(): TradeControlsPrefs {
  const d = defaultTradeControlsPrefs();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return d;
    const parsed = JSON.parse(raw) as Partial<TradeControlsPrefs>;
    const qty = clampPosInt(parsed.qty, d.qty);
    const maxPositionShares = Math.max(
      qty,
      clampPosInt(parsed.maxPositionShares, d.maxPositionShares),
    );
    const warmupBars = clampWarmup(parsed.warmupBars, d.warmupBars);
    const catalogId = clampCatalogId(parsed.catalogId, d.catalogId);
    return { qty, maxPositionShares, warmupBars, catalogId };
  } catch {
    return d;
  }
}

export function saveTradeControlsPrefs(prefs: TradeControlsPrefs): void {
  const qty = clampPosInt(prefs.qty, 1);
  const payload: TradeControlsPrefs = {
    qty,
    maxPositionShares: Math.max(qty, clampPosInt(prefs.maxPositionShares, qty)),
    warmupBars: clampWarmup(prefs.warmupBars, 0),
    catalogId: clampCatalogId(prefs.catalogId, defaultTradeControlsPrefs().catalogId),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn("[tradeControlsPrefs] save failed", err);
  }
}
