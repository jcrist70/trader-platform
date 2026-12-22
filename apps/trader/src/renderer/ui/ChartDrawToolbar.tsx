import type { DrawTool } from './chartDrawings';

export type ChartDrawToolbarProps = {
  tool: DrawTool;
  onToolChange: (tool: DrawTool) => void;
  trendPending: boolean;
};

const TOOLS: { id: DrawTool; label: string; title: string }[] = [
  { id: 'pointer', label: '↖', title: 'Select / pan chart' },
  { id: 'trend', label: '╱', title: 'Trend line (click-drag-release)' },
  { id: 'hline', label: '─', title: 'Horizontal line' },
  { id: 'vline', label: '│', title: 'Vertical line' },
];

export function ChartDrawToolbar({ tool, onToolChange, trendPending }: ChartDrawToolbarProps) {
  return (
    <div className="chart-draw-rail" aria-label="Chart drawing tools">
      <div className="chart-draw-rail__tools">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`chart-draw-rail__btn${tool === t.id ? ' chart-draw-rail__btn--active' : ''}${
              t.id === 'trend' && trendPending ? ' chart-draw-rail__btn--pending' : ''
            }`}
            title={t.title}
            aria-pressed={tool === t.id}
            onClick={() => onToolChange(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}
