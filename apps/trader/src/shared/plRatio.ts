import type { Totals } from './types';

/** P/L indicator: Daily P ÷ Daily L. Falls back when main has not sent plRatio yet. */
export function resolvePlRatio(
  t: Pick<Totals, 'dailyP' | 'dailyL' | 'plRatio'>,
): number | null {
  const fromWire = t.plRatio;
  if (typeof fromWire === 'number' && Number.isFinite(fromWire)) return fromWire;
  if (t.dailyL > 0 && Number.isFinite(t.dailyP)) return t.dailyP / t.dailyL;
  return null;
}
