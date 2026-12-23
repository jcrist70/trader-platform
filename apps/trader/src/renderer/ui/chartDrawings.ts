import { LineStyle } from 'lightweight-charts';

export type DrawTool = 'pointer' | 'trend' | 'hline' | 'vline';

export type DrawingLineWidth = 1 | 2 | 3 | 4;

export type DrawingStyle = {
  color: string;
  lineWidth: DrawingLineWidth;
  lineStyle: LineStyle;
};

export const DEFAULT_DRAWING_STYLE: DrawingStyle = {
  color: '#2962FF',
  lineWidth: 2,
  lineStyle: LineStyle.Solid,
};

export type DrawingKind = 'hline' | 'vline' | 'trend';

export type DrawingHitPart = 'ep1' | 'ep2' | 'body';

export type DrawingHit = {
  id: string;
  part: DrawingHitPart;
};

export type DrawingRecord = {
  id: string;
  kind: DrawingKind;
  style: DrawingStyle;
  /** Horizontal line */
  price?: number;
  /** Vertical / trend anchor times (ET chart time) */
  time?: number;
  time2?: number;
  price2?: number;
};

export function newDrawingId(): string {
  return `dr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function cloneStyle(style: DrawingStyle): DrawingStyle {
  return { ...style };
}
