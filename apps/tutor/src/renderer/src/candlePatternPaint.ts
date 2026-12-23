import type { UTCTimestamp } from "lightweight-charts";
import type { ChartBar } from "@tt/shared";
import type { CatalogSignal } from "./candlePatternGeom";
import { evaluateIg16, IG16_MARKER } from "./candlePatternsIg";
import { evaluateGroww38, GROWW38_MARKER } from "./candlePatternsGroww";
import {
  evaluateGraveFly,
  evaluateHangingStar,
  GRAVE_FLY_MARKER,
  REVERSAL_MARKER,
} from "./candleReversal";
import { isEnabled, type IndicatorConfig } from "./indicatorConfig";

export type PatternOverlayMarker = {
  time: UTCTimestamp;
  position: "belowBar" | "aboveBar" | "inBar";
  shape: "arrowUp" | "arrowDown" | "circle";
  color: string;
  text: string;
};

export function displayIsForming(bars: ChartBar[], live: ChartBar | null): boolean {
  const last = bars[bars.length - 1];
  if (!last) return false;
  if (last.partial === true) return true;
  return live != null && live.time === last.time && live.partial === true;
}

function catalogMarker(
  s: CatalogSignal,
  colors: { long: string; short: string; neutral: string },
): PatternOverlayMarker {
  const bias = s.bias;
  return {
    time: s.time as UTCTimestamp,
    position: bias === "long" ? "belowBar" : bias === "short" ? "aboveBar" : "inBar",
    shape: bias === "long" ? "arrowUp" : bias === "short" ? "arrowDown" : "circle",
    color: bias === "long" ? colors.long : bias === "short" ? colors.short : colors.neutral,
    text: s.label,
  };
}

/**
 * Merge enabled pattern packs onto the price pane.
 * `formingLast` must drop the in-progress 1m — same contract as TRADER.
 */
export function patternMarkersForDisplay(
  bars: ChartBar[],
  cfg: IndicatorConfig,
  live: ChartBar | null,
): PatternOverlayMarker[] {
  const forming = displayIsForming(bars, live);
  const out: PatternOverlayMarker[] = [];
  if (isEnabled(cfg, "hangStar")) {
    for (const s of evaluateHangingStar(bars, forming)) {
      out.push({
        time: s.time as UTCTimestamp,
        position: s.bias === "long" ? "belowBar" : "aboveBar",
        shape: s.bias === "long" ? "arrowUp" : "arrowDown",
        color: s.bias === "long" ? REVERSAL_MARKER.long : REVERSAL_MARKER.short,
        text: s.label,
      });
    }
  }
  if (isEnabled(cfg, "graveFly")) {
    for (const s of evaluateGraveFly(bars, forming)) {
      out.push({
        time: s.time as UTCTimestamp,
        position: s.bias === "long" ? "belowBar" : "aboveBar",
        shape: s.bias === "long" ? "arrowUp" : "arrowDown",
        color: s.bias === "long" ? GRAVE_FLY_MARKER.long : GRAVE_FLY_MARKER.short,
        text: s.label,
      });
    }
  }
  if (isEnabled(cfg, "ig16")) {
    for (const s of evaluateIg16(bars, forming)) out.push(catalogMarker(s, IG16_MARKER));
  }
  if (isEnabled(cfg, "groww38")) {
    for (const s of evaluateGroww38(bars, forming)) out.push(catalogMarker(s, GROWW38_MARKER));
  }
  out.sort((a, b) => (a.time as number) - (b.time as number));
  return out;
}

export function patternLogSummary(
  bars: ChartBar[],
  cfg: IndicatorConfig,
  live: ChartBar | null,
): {
  forming: boolean;
  hangStar: number;
  graveFly: number;
  ig16: number;
  groww38: number;
} {
  const forming = displayIsForming(bars, live);
  return {
    forming,
    hangStar: isEnabled(cfg, "hangStar") ? evaluateHangingStar(bars, forming).length : 0,
    graveFly: isEnabled(cfg, "graveFly") ? evaluateGraveFly(bars, forming).length : 0,
    ig16: isEnabled(cfg, "ig16") ? evaluateIg16(bars, forming).length : 0,
    groww38: isEnabled(cfg, "groww38") ? evaluateGroww38(bars, forming).length : 0,
  };
}
