/**
 * The strategy editor inside another tool (0.39.0, ADR-0032): the tool frames /agent/editor and says what to open. One
 * editor, the same everywhere; both pages come from the person's own cell, and only that address is listened to.
 */
import type { StrategySpec } from "@tp/contracts";

/** A trade as the tool saw it: times are the recorded day's. */
export interface TradeSeen {
  symbol: string;
  side: "long" | "short";
  qty: number;
  /** Unix ms. */
  inAt: number;
  inPrice: number;
  outAt?: number;
  outPrice?: number;
  pl?: number;
  /** Two candles that were picked, not a trade that was made. */
  picked?: boolean;
}
export type EditorOpen = (
  | { open: "trade"; trade: TradeSeen }
  /** Several at once (0.40.0): the winners as yes, the others as no; into one of the person's own, or a new one. */
  | { open: "trades"; trades: TradeSeen[]; addTo?: string }
  /** Nothing yet, to be drawn on this day. */
  | { open: "day"; symbol: string; day: string }
  | { open: "mine"; id: string }
  /** What the coach wrote in this tool. */
  | { open: "draft"; spec: StrategySpec; forId?: string; chat?: string }
) & {
  /** The tool it is in, in words. */
  tool: string;
  symbol: string;
  /** Where its replay stands, while the day is not over there. */
  until?: { symbol: string; day: string; ms: number };
};
/** Between the two pages. The editor says `ready` first; then it is told what to open. */
export type EditorMessage = { type: "tp-editor-ready" } | { type: "tp-editor-open"; what: EditorOpen } | { type: "tp-editor-saved"; id: string; version: number; name: string } | { type: "tp-editor-closed" };
