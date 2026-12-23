import { LineStyle, type IPriceLine, type ISeriesApi } from 'lightweight-charts';
import type { SessionAssistView } from './sessionAssist';

export type HeldAssistLine = { line: IPriceLine; key: string };

type Spec = {
  price: number;
  color: string;
  style: LineStyle;
  title: string;
  width: 1 | 2;
};

function specKey(s: Spec, axisLabels: boolean): string {
  return `${axisLabels ? 1 : 0}|${s.price.toFixed(6)}|${s.color}|${s.style}|${s.title}|${s.width}`;
}

export function clearAssistLines(
  series: ISeriesApi<'Candlestick'> | null,
  held: Map<string, HeldAssistLine>,
): void {
  if (series) {
    for (const h of held.values()) series.removePriceLine(h.line);
  }
  held.clear();
}

/**
 * Diff session-assist price lines by id. Unchanged specs are not recreated.
 */
export function syncAssistLines(
  series: ISeriesApi<'Candlestick'> | null,
  held: Map<string, HeldAssistLine>,
  view: SessionAssistView | null,
  options?: { axisLabels?: boolean },
): void {
  const axisLabels = options?.axisLabels ?? false;
  if (!series) {
    held.clear();
    return;
  }
  if (!view?.ready) {
    clearAssistLines(series, held);
    return;
  }

  const wanted = new Map<string, Spec>();
  const addWanted = (id: string, spec: Spec) => {
    if (!(spec.price > 0) || !Number.isFinite(spec.price)) return;
    wanted.set(id, spec);
  };
  const pl = view.priceLines;
  if (pl.rthOpen) {
    addWanted('open', {
      price: pl.rthOpen.price,
      color: pl.rthOpen.retired ? '#64748b' : '#c5d0dc',
      style: pl.rthOpen.retired ? LineStyle.Dashed : LineStyle.Solid,
      title: pl.rthOpen.retired ? 'open (retired)' : '09:30 open',
      width: 1,
    });
  }
  if (pl.pullbackFails.length) {
    for (const f of pl.pullbackFails) {
      addWanted(`pb-${f.n}`, {
        price: f.price,
        color: f.realized === 'taken' ? '#c45c5c' : '#e6b450',
        style: LineStyle.Solid,
        title: f.label,
        width: 2,
      });
    }
  } else if (pl.liveMagnet) {
    addWanted('magnet', {
      price: pl.liveMagnet.price,
      color: '#e6b450',
      style: LineStyle.Solid,
      title: pl.liveMagnet.title,
      width: 2,
    });
  }
  if (pl.otfTrail) {
    addWanted('otf', {
      price: pl.otfTrail.price,
      color: '#f07178',
      style: LineStyle.Dashed,
      title: pl.otfTrail.title,
      width: 2,
    });
  }
  if (pl.ovnVwap) {
    addWanted('ovnVwap', {
      price: pl.ovnVwap.price,
      color: '#a78bfa',
      style: LineStyle.Dotted,
      title: 'ovn VWAP',
      width: 1,
    });
  }
  if (pl.ema100) {
    addWanted('ema100', {
      price: pl.ema100.price,
      color: '#fb923c',
      style: LineStyle.Dotted,
      title: 'EMA100 (09:30)',
      width: 1,
    });
  }

  for (const [id, h] of [...held]) {
    const w = wanted.get(id);
    if (w && specKey(w, axisLabels) === h.key) continue;
    series.removePriceLine(h.line);
    held.delete(id);
  }
  let added = 0;
  for (const [id, w] of wanted) {
    if (held.has(id)) continue;
    const line = series.createPriceLine({
      price: w.price,
      color: w.color,
      lineWidth: w.width,
      lineStyle: w.style,
      axisLabelVisible: axisLabels,
      title: w.title,
    });
    held.set(id, { line, key: specKey(w, axisLabels) });
    added += 1;
  }
  if (added > 0 || held.size !== wanted.size) {
    console.log('[tr-chart] session-assist lines', {
      signature: view.signature,
      ids: [...held.keys()],
      pullbackFails: pl.pullbackFails.map((f) => ({
        n: f.n,
        price: f.price,
        live: f.live,
        label: f.label,
        leftoverP50: f.leftoverP50,
        realized: f.realized,
      })),
      invalidationState: view.invalidationState,
    });
  }
}
