import { LineStyle } from 'lightweight-charts';
import type { DrawingLineWidth, DrawingRecord, DrawingStyle } from './chartDrawings';

export type ChartDrawEditModalProps = {
  selected: DrawingRecord | null;
  onStyleChange: (id: string, patch: Partial<DrawingStyle>) => void;
  onDelete: () => void;
  onDismiss: () => void;
};

const WIDTHS: DrawingLineWidth[] = [1, 2, 3, 4];

const KIND_LABEL: Record<DrawingRecord['kind'], string> = {
  hline: 'Horizontal line',
  vline: 'Vertical line',
  trend: 'Trend line',
};

export function ChartDrawEditModal({
  selected,
  onStyleChange,
  onDelete,
  onDismiss,
}: ChartDrawEditModalProps) {
  if (!selected) return null;

  return (
    <div className="chart-draw-edit-panel-wrap" aria-live="polite">
      <div
        className="chart-draw-edit-modal"
        role="dialog"
        aria-labelledby="chart-draw-edit-title"
      >
        <header className="chart-draw-edit-modal__head">
          <h3 id="chart-draw-edit-title" className="chart-draw-edit-modal__title">
            {KIND_LABEL[selected.kind]}
          </h3>
          <button
            type="button"
            className="chart-draw-edit-modal__close"
            title="Deselect line"
            aria-label="Deselect line"
            onClick={onDismiss}
          >
            ×
          </button>
        </header>
        <div className="chart-draw-edit-modal__body">
          <label className="chart-draw-edit-modal__field">
            <span>Color</span>
            <input
              type="color"
              value={selected.style.color}
              onChange={(e) => onStyleChange(selected.id, { color: e.target.value })}
            />
          </label>
          <label className="chart-draw-edit-modal__field">
            <span>Width</span>
            <select
              value={selected.style.lineWidth}
              onChange={(e) =>
                onStyleChange(selected.id, {
                  lineWidth: Number(e.target.value) as DrawingLineWidth,
                })
              }
            >
              {WIDTHS.map((w) => (
                <option key={w} value={w}>
                  {w}px
                </option>
              ))}
            </select>
          </label>
          <label className="chart-draw-edit-modal__field">
            <span>Style</span>
            <select
              value={selected.style.lineStyle}
              onChange={(e) =>
                onStyleChange(selected.id, {
                  lineStyle: Number(e.target.value) as LineStyle,
                })
              }
            >
              <option value={LineStyle.Solid}>Solid</option>
              <option value={LineStyle.Dashed}>Dashed</option>
              <option value={LineStyle.Dotted}>Dotted</option>
            </select>
          </label>
        </div>
        <footer className="chart-draw-edit-modal__foot">
          <button
            type="button"
            className="chart-draw-edit-modal__delete"
            onClick={onDelete}
          >
            Delete line
          </button>
        </footer>
      </div>
    </div>
  );
}
