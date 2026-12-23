import {
  DEFAULT_EMA9_CLOSE_STATE_SETTINGS,
  normalizeEma9CloseStateSettings,
  type Ema9CloseStateSettings,
} from "./ema9CloseState";

export type { Ema9CloseStateSettings, SlopeFontSize } from "./ema9CloseState";

export type IndicatorId =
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

export type IndicatorDef = {
  id: IndicatorId;
  label: string;
  hint: string;
  display: "overlay" | "pane" | "hud";
  defaultOn: boolean;
};

export const INDICATOR_CATALOG: IndicatorDef[] = [
  { id: "ema9", label: "EMA 9", hint: "Yellow overlay", display: "overlay", defaultOn: true },
  { id: "ema20", label: "EMA 20", hint: "Dashed light blue", display: "overlay", defaultOn: true },
  { id: "ema50", label: "EMA 50", hint: "Red overlay", display: "overlay", defaultOn: true },
  { id: "vwap", label: "VWAP", hint: "Session VWAP (RTH)", display: "overlay", defaultOn: true },
  { id: "bb20", label: "BB 20", hint: "Bollinger mid ±2σ", display: "overlay", defaultOn: false },
  {
    id: "mtfFvg",
    label: "MTF FVG",
    hint: "FVG zones + trend filter line (Zeiierman)",
    display: "overlay",
    defaultOn: false,
  },
  {
    id: "hangStar",
    label: "Hanging Man / Shooting Star",
    hint: "On-chart markers — next closed bar through the extreme",
    display: "overlay",
    defaultOn: true,
  },
  {
    id: "graveFly",
    label: "Gravestone / Firefly",
    hint: "Doji T / inverted-T — next-bar confirm",
    display: "overlay",
    defaultOn: true,
  },
  {
    id: "ig16",
    label: "IG 16 candlestick patterns",
    hint: "IG 16 pack — price-pane markers, same confirm rules as TRADER",
    display: "overlay",
    defaultOn: true,
  },
  {
    id: "groww38",
    label: "Groww 38 candlestick patterns",
    hint: "Groww 38 pack — g-prefixed labels, gaps only when they exist",
    display: "overlay",
    defaultOn: true,
  },
  { id: "macd", label: "MACD", hint: "12 / 26 / 9 pane", display: "pane", defaultOn: false },
  {
    id: "buyVol",
    label: "Buy Vol",
    hint: "Shared pane — green up from zero (SIP tick-rule)",
    display: "pane",
    defaultOn: false,
  },
  {
    id: "sellVol",
    label: "Sell Vol",
    hint: "Shared pane — red down from zero (SIP tick-rule)",
    display: "pane",
    defaultOn: false,
  },
  {
    id: "deltaVol",
    label: "Δ Vol",
    hint: "Bottom pane — buy − sell (tick-rule Δ)",
    display: "pane",
    defaultOn: false,
  },
  {
    id: "sessionAssist",
    label: "Session assist",
    hint: "Reclaim Δpp · 30m OTF · remaining ext · DualVol LR vs 09:30",
    display: "hud",
    defaultOn: true,
  },
  {
    id: "ema9CloseState",
    label: "EMA9 Close State",
    hint: "TV table — LONG/SHORT vs EMA9 · EMA9/20 slope · parallel",
    display: "hud",
    defaultOn: true,
  },
  {
    id: "hmmEnhanced",
    label: "HMM Enhanced",
    hint: "MA ribbon + envelope + trail dots (no candle tint)",
    display: "overlay",
    defaultOn: false,
  },
  {
    id: "hmmRegime",
    label: "HMM Regime Filter",
    hint: "Probability ribbon pane · confirmed up/range/down",
    display: "pane",
    defaultOn: false,
  },
];

export type IndicatorConfig = {
  enabled: IndicatorId[];
  ema9CloseState: Ema9CloseStateSettings;
};

const STORAGE_KEY = "tt-indicator-config-v8";
const PREV_STORAGE_KEYS = [
  "tt-indicator-config-v7",
  "tt-indicator-config-v5",
  "tt-indicator-config-v4",
  "tt-indicator-config-v3",
  "tt-indicator-config-v2",
  "tt-indicator-config-v1",
] as const;

export function defaultIndicatorConfig(): IndicatorConfig {
  return {
    enabled: INDICATOR_CATALOG.filter((d) => d.defaultOn).map((d) => d.id),
    ema9CloseState: { ...DEFAULT_EMA9_CLOSE_STATE_SETTINGS },
  };
}

function migrateId(id: string): IndicatorId | null {
  if (id === "footprint" || id === "volume") return null; // replaced by buyVol/sellVol
  const allowed = new Set(INDICATOR_CATALOG.map((d) => d.id));
  return allowed.has(id as IndicatorId) ? (id as IndicatorId) : null;
}

export function loadIndicatorConfig(): IndicatorConfig {
  try {
    const current = localStorage.getItem(STORAGE_KEY);
    let raw = current;
    if (!raw) {
      for (const key of PREV_STORAGE_KEYS) {
        raw = localStorage.getItem(key);
        if (raw) break;
      }
    }
    if (!raw) return defaultIndicatorConfig();
    const parsed = JSON.parse(raw) as { enabled?: string[]; ema9CloseState?: unknown };
    const hadVol =
      (parsed.enabled ?? []).includes("volume") || (parsed.enabled ?? []).includes("footprint");
    const enabled = (parsed.enabled ?? [])
      .map(migrateId)
      .filter((id): id is IndicatorId => id != null);
    if (hadVol) {
      if (!enabled.includes("buyVol")) enabled.push("buyVol");
      if (!enabled.includes("sellVol")) enabled.push("sellVol");
    }
    if (!current) {
      for (const id of ["hangStar", "graveFly", "ig16", "groww38"] as const) {
        if (!enabled.includes(id)) enabled.push(id);
      }
      if (!enabled.includes("sessionAssist")) enabled.push("sessionAssist");
      if (!enabled.includes("ema9CloseState")) enabled.push("ema9CloseState");
    }
    return {
      enabled: enabled.length ? enabled : defaultIndicatorConfig().enabled,
      ema9CloseState: normalizeEma9CloseStateSettings(parsed.ema9CloseState),
    };
  } catch {
    return defaultIndicatorConfig();
  }
}

export function saveIndicatorConfig(cfg: IndicatorConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

export function isEnabled(cfg: IndicatorConfig, id: IndicatorId): boolean {
  return cfg.enabled.includes(id);
}

export function toggleIndicator(cfg: IndicatorConfig, id: IndicatorId): IndicatorConfig {
  const on = cfg.enabled.includes(id);
  return {
    ...cfg,
    enabled: on ? cfg.enabled.filter((x) => x !== id) : [...cfg.enabled, id],
  };
}

export function patchEma9CloseStateSettings(
  cfg: IndicatorConfig,
  patch: Partial<Ema9CloseStateSettings>,
): IndicatorConfig {
  return {
    ...cfg,
    ema9CloseState: normalizeEma9CloseStateSettings({ ...cfg.ema9CloseState, ...patch }),
  };
}
