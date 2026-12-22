import { LineStyle, type IPriceLine, type ISeriesApi } from 'lightweight-charts';
import {
  FILL_LINE_COLOR,
  fillLineTitle,
  type FillLineSpec,
} from './entryLines';

export type HeldFillLine = {
  line: IPriceLine;
  price: number;
  side: FillLineSpec['side'];
  qty: number;
};

/**
 * Diff fill lines by ledger row id. Unchanged legs are not recreated.
 */
export function syncFillLines(
  series: ISeriesApi<'Candlestick'> | null,
  held: Map<string, HeldFillLine>,
  specs: readonly FillLineSpec[],
): void {
  if (!series) return;
  const wanted = new Map<string, FillLineSpec>();
  for (const s of specs) {
    if (!Number.isFinite(s.price) || !(s.price > 0)) {
      console.warn('[tr-chart] fill line skipped — no positive fill price', {
        rowId: s.id,
        side: s.side,
        price: s.price,
        qty: s.qty,
      });
      continue;
    }
    wanted.set(s.id, s);
  }

  for (const [id, h] of [...held]) {
    const w = wanted.get(id);
    const changed =
      w == null ||
      w.side !== h.side ||
      w.qty !== h.qty ||
      Math.abs(w.price - h.price) > 1e-9;
    if (!changed) continue;
    series.removePriceLine(h.line);
    held.delete(id);
    console.log('[tr-chart] fill line removed', {
      rowId: id,
      side: h.side,
      price: h.price,
      qty: h.qty,
      reason: w == null ? 'leg_closed_or_symbol_changed' : 'leg_values_changed',
      remaining: held.size,
    });
  }

  for (const [id, w] of wanted) {
    if (held.has(id)) continue;
    const color = FILL_LINE_COLOR[w.side];
    const title = fillLineTitle(w.side, w.qty);
    const line = series.createPriceLine({
      price: w.price,
      color,
      lineWidth: 1,
      lineStyle: LineStyle.Solid,
      axisLabelVisible: true,
      title,
    });
    held.set(id, { line, price: w.price, side: w.side, qty: w.qty });
    console.log('[tr-chart] fill line added', {
      rowId: id,
      side: w.side,
      price: w.price,
      qty: w.qty,
      color,
      title,
      lineWidth: 1,
      lineStyle: 'solid',
      total: held.size,
    });
  }
}

export function clearFillLines(
  series: ISeriesApi<'Candlestick'> | null,
  held: Map<string, HeldFillLine>,
): void {
  if (series) {
    for (const h of held.values()) series.removePriceLine(h.line);
  }
  if (held.size) {
    console.log('[tr-chart] fill lines cleared', { count: held.size });
  }
  held.clear();
}
