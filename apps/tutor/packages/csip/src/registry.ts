/** Canonical ids for cross-tool interchange (TRADER / tutor / agent). */
export type CanonicalIndicatorId =
  | "ema9"
  | "ema20"
  | "emaSlow"
  | "vwap"
  | "bb"
  | "mtfFvg"
  | "hangStar"
  | "graveFly"
  | "ig16"
  | "groww38"
  | "macd"
  | "buyVol"
  | "sellVol"
  | "deltaVol"
  | "sessionAssist"
  | "ema9CloseState"
  | "hmmEnhanced"
  | "hmmRegime"
  | "dualVolLeeReady";

export type TutorIndicatorId =
  | "ema9"
  | "ema20"
  | "ema50"
  | "vwap"
  | "bb20"
  | "mtfFvg"
  | "hangStar"
  | "graveFly"
  | "ig16"
  | "groww38"
  | "macd"
  | "buyVol"
  | "sellVol"
  | "deltaVol"
  | "sessionAssist"
  | "ema9CloseState"
  | "hmmEnhanced"
  | "hmmRegime";

const TO_CANONICAL: Record<string, CanonicalIndicatorId> = {
  ema9: "ema9",
  ema20: "ema20",
  ema50: "emaSlow",
  vwap: "vwap",
  bb20: "bb",
  mtfFvg: "mtfFvg",
  hangStar: "hangStar",
  graveFly: "graveFly",
  ig16: "ig16",
  groww38: "groww38",
  macd: "macd",
  buyVol: "buyVol",
  sellVol: "sellVol",
  deltaVol: "deltaVol",
  sessionAssist: "sessionAssist",
  ema9CloseState: "ema9CloseState",
  hmmEnhanced: "hmmEnhanced",
  hmmRegime: "hmmRegime",
};

const FROM_CANONICAL: Partial<Record<CanonicalIndicatorId, TutorIndicatorId>> = {
  ema9: "ema9",
  ema20: "ema20",
  emaSlow: "ema50",
  vwap: "vwap",
  bb: "bb20",
  mtfFvg: "mtfFvg",
  hangStar: "hangStar",
  graveFly: "graveFly",
  ig16: "ig16",
  groww38: "groww38",
  macd: "macd",
  buyVol: "buyVol",
  sellVol: "sellVol",
  deltaVol: "deltaVol",
  sessionAssist: "sessionAssist",
  ema9CloseState: "ema9CloseState",
  hmmEnhanced: "hmmEnhanced",
  hmmRegime: "hmmRegime",
  dualVolLeeReady: "buyVol",
};

export function tutorToCanonical(id: string): CanonicalIndicatorId | null {
  return TO_CANONICAL[id] ?? null;
}

export function canonicalToTutor(id: CanonicalIndicatorId): TutorIndicatorId | null {
  return FROM_CANONICAL[id] ?? null;
}

export function tutorSupportsCanonical(id: CanonicalIndicatorId): boolean {
  return canonicalToTutor(id) != null;
}

/** Soft deps for set export warnings */
export const RECOMMENDED_WITH: Partial<Record<CanonicalIndicatorId, CanonicalIndicatorId[]>> = {
  buyVol: ["sellVol", "deltaVol"],
  sellVol: ["buyVol", "deltaVol"],
  deltaVol: ["buyVol", "sellVol"],
};

export type PineParityLevel = "full" | "partial" | "none";

export function pineParityFor(id: CanonicalIndicatorId): PineParityLevel {
  if (id === "macd" || id === "bb" || id === "ema9" || id === "ema20" || id === "emaSlow") {
    return "full";
  }
  if (id === "ema9CloseState" || id === "mtfFvg" || id === "hmmEnhanced" || id === "hmmRegime") {
    return "partial";
  }
  if (id === "sessionAssist") return "none";
  return "partial";
}
