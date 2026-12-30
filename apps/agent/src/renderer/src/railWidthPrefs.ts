/** Right strategy rail width — survives restarts (renderer localStorage). */

const STORAGE_KEY = "ta.railWidthPx";

export const RAIL_W_DEFAULT = 400;
export const RAIL_W_MIN = 320;
export const RAIL_W_MAX = 640;

function clampRailW(n: number): number {
  if (!Number.isFinite(n)) return RAIL_W_DEFAULT;
  return Math.min(RAIL_W_MAX, Math.max(RAIL_W_MIN, Math.round(n)));
}

export function loadRailWidthPx(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw == null) return RAIL_W_DEFAULT;
    return clampRailW(Number(raw));
  } catch {
    return RAIL_W_DEFAULT;
  }
}

export function saveRailWidthPx(px: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(clampRailW(px)));
  } catch {
    /* ignore quota / private mode */
  }
}

export function clampRailWidthPx(px: number): number {
  return clampRailW(px);
}
