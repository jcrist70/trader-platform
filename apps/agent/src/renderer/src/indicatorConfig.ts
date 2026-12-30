export type IndicatorId =
  | "ema9"
  | "ema20"
  | "ema50"
  | "vwap"
  | "bb20"
  | "macd"
  | "footprint";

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
  { id: "macd", label: "MACD", hint: "12 / 26 / 9 pane", display: "pane", defaultOn: false },
  {
    id: "footprint",
    label: "Elegant FP",
    hint: "SIP tick-rule Δ HUD only — candle color stays OHLC",
    display: "hud",
    defaultOn: false,
  },
];

export type IndicatorConfig = {
  enabled: IndicatorId[];
};

const STORAGE_KEY = "tt-indicator-config-v1";

export function defaultIndicatorConfig(): IndicatorConfig {
  return {
    enabled: INDICATOR_CATALOG.filter((d) => d.defaultOn).map((d) => d.id),
  };
}

export function loadIndicatorConfig(): IndicatorConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultIndicatorConfig();
    const parsed = JSON.parse(raw) as { enabled?: string[] };
    const allowed = new Set(INDICATOR_CATALOG.map((d) => d.id));
    const enabled = (parsed.enabled ?? []).filter((id): id is IndicatorId =>
      allowed.has(id as IndicatorId),
    );
    return { enabled: enabled.length ? enabled : defaultIndicatorConfig().enabled };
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
    enabled: on ? cfg.enabled.filter((x) => x !== id) : [...cfg.enabled, id],
  };
}
