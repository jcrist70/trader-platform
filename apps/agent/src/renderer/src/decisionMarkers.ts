import type { AgentDecisionEvent, StrategyVerdict } from "@ta/shared";

export type DecisionMarkerKind = "long" | "short" | "sell" | "cover";

/** Why the trade marker fired — drives chart label suffix + price anchor. */
export type DecisionTrigger =
  | "re-cross"
  | "mid"
  | "outer"
  | "walk"
  | "flip"
  | null;

/** Chart-ready trade marker (one per trigger bar). */
export type DecisionChartMarker = {
  time: number;
  kind: DecisionMarkerKind;
  /** BB band / mid / entry price when available — place marker on that curve. */
  price: number | null;
  label: string;
  strategyId: string;
  trigger: DecisionTrigger;
};

const TRADE_VERDICTS = new Set<StrategyVerdict>([
  "enter_long",
  "enter_short",
  "flatten_long",
  "flatten_short",
]);

function numInd(
  ind: Record<string, number | string | boolean | null>,
  key: string,
): number | null {
  const v = ind[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** BB strategies expose bbUpper/bbMid/bbLower in feedback.indicators. */
export function hasBbBandSnapshot(
  ind: Record<string, number | string | boolean | null>,
): boolean {
  return numInd(ind, "bbUpper") != null && numInd(ind, "bbLower") != null;
}

function kindForVerdict(v: StrategyVerdict): DecisionMarkerKind | null {
  switch (v) {
    case "enter_long":
      return "long";
    case "enter_short":
      return "short";
    case "flatten_long":
      return "sell";
    case "flatten_short":
      return "cover";
    default:
      return null;
  }
}

/**
 * Classify from summary + intent reasons only (not detailLines — those dump
 * params like altCloseOnMid / "until walk" and false-positive triggers).
 */
function eventBlob(e: AgentDecisionEvent): string {
  return [e.feedback.summary ?? "", ...e.intents.map((i) => i.reason ?? "")]
    .join("\n")
    .toLowerCase();
}

/**
 * Classify exit/enter cause from summary + intent reasons.
 * Order: re-cross → walk → mid → flip → outer.
 */
export function triggerFromEvent(e: AgentDecisionEvent): DecisionTrigger {
  const blob = eventBlob(e);
  if (/\bre-cross\b/.test(blob) || /\bcancel (short|long)\b/.test(blob)) {
    return "re-cross";
  }
  // Walk re-entry / walk flatten — not the phrase "until walk" on normal entries.
  if (/\bwalk\s+(re-|flatten|re-short|re-long)/.test(blob) || /\bwalk re-/.test(blob)) {
    return "walk";
  }
  if (
    /\bmid stop\b/.test(blob) ||
    /\bmid-exit\b/.test(blob) ||
    /\bwalk mid exit\b/.test(blob) ||
    /\bmid exit\b/.test(blob) ||
    /\bbb mid cross\b/.test(blob) ||
    /\bthrough bb mid\b/.test(blob) ||
    /\bthrough mid\b/.test(blob)
  ) {
    return "mid";
  }
  if (/\bflip\b/.test(blob) || /→\s*open (long|short)/.test(blob) || /->\s*open (long|short)/.test(blob)) {
    return "flip";
  }
  if (/\bouter\b/.test(blob)) {
    return "outer";
  }
  return null;
}

/** Short ASCII labels — unicode middots have caused hard-to-see / dropped paint. */
function labelForKind(kind: DecisionMarkerKind, trigger: DecisionTrigger): string {
  const base =
    kind === "long" ? "LONG" : kind === "short" ? "SHORT" : kind === "sell" ? "SELL" : "COVER";
  switch (trigger) {
    case "re-cross":
      return `${base} reX`;
    case "mid":
      return `${base} mid`;
    case "outer":
      return `${base} outer`;
    case "walk":
      return `${base} walk`;
    case "flip":
      return kind === "long" || kind === "short" ? `${base} flip` : `${base} outer`;
    default:
      return base;
  }
}

/**
 * Price on the BB curve / entry for this trigger.
 * enter → outer band; mid-exit → mid; re-cross → entry; flip enter absorbs sell/cover.
 */
export function bandPriceForTrigger(
  kind: DecisionMarkerKind,
  ind: Record<string, number | string | boolean | null>,
  trigger: DecisionTrigger = null,
): number | null {
  if (!hasBbBandSnapshot(ind)) {
    if (trigger === "re-cross") return numInd(ind, "entryPrice") ?? numInd(ind, "close");
    return null;
  }
  if (kind === "long") return numInd(ind, "bbLower");
  if (kind === "short") return numInd(ind, "bbUpper");

  // sell / cover
  if (trigger === "re-cross") {
    return (
      numInd(ind, "triggerPrice") ??
      numInd(ind, "entryPrice") ??
      numInd(ind, "close") ??
      numInd(ind, "bbMid")
    );
  }
  if (trigger === "outer" || trigger === "flip") {
    return kind === "cover" ? numInd(ind, "bbLower") : numInd(ind, "bbUpper");
  }
  // mid (default for classic jc-bb / bb-mid-exit flattens)
  return numInd(ind, "bbMid") ?? numInd(ind, "close");
}

/**
 * Map agent decisions to chart markers.
 * - Only trade verdicts (enter_long, enter_short, flatten_long, flatten_short)
 * - One marker per barTime (enter wins over flatten if both appear)
 * - Flip bars (SELL+SHORT or COVER+LONG) collapse to the enter marker on the outer band
 * - Flatten labels include trigger (reX / mid / outer)
 */
export function decisionMarkersFromEvents(
  events: AgentDecisionEvent[],
): DecisionChartMarker[] {
  const chronological = [...events].sort((a, b) => a.barTime - b.barTime);
  const byTime = new Map<number, DecisionChartMarker>();

  for (const e of chronological) {
    const verdict = e.feedback.verdict;
    if (!TRADE_VERDICTS.has(verdict)) continue;
    // Prefer intents, but still paint if a trade verdict somehow has empty intents
    if (!e.intents.length && !verdict.startsWith("enter") && !verdict.startsWith("flatten")) {
      continue;
    }

    const kind = kindForVerdict(verdict);
    if (!kind) continue;

    const ind = e.feedback.indicators ?? {};
    const trigger = triggerFromEvent(e);
    const price = bandPriceForTrigger(kind, ind, trigger);
    const next: DecisionChartMarker = {
      time: e.barTime,
      kind,
      price,
      label: labelForKind(kind, trigger),
      strategyId: e.strategyId,
      trigger,
    };

    const prev = byTime.get(e.barTime);
    if (!prev) {
      byTime.set(e.barTime, next);
      continue;
    }
    const prevIsEnter = prev.kind === "long" || prev.kind === "short";
    const nextIsEnter = kind === "long" || kind === "short";
    if (nextIsEnter || !prevIsEnter) {
      byTime.set(e.barTime, next);
    }
  }

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
