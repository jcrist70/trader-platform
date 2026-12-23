import type { IndicatorConfig } from "./indicatorConfig";
import { defaultIndicatorConfig, saveIndicatorConfig } from "./indicatorConfig";

const DEFAULT_KEY = "tt-indicator-default.v1";

export function saveIndicatorDefault(cfg: IndicatorConfig): void {
  localStorage.setItem(DEFAULT_KEY, JSON.stringify(cfg));
}

export function loadIndicatorDefault(): IndicatorConfig | null {
  try {
    const raw = localStorage.getItem(DEFAULT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as IndicatorConfig;
    if (!Array.isArray(parsed.enabled)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearAllIndicators(cfg: IndicatorConfig): IndicatorConfig {
  return { ...cfg, enabled: [] };
}

/** Apply recalled default and persist live config (single write). */
export function recallDefaultIntoLive(): IndicatorConfig | null {
  const d = loadIndicatorDefault();
  if (!d) return null;
  saveIndicatorConfig(d);
  return d;
}

export function saveDefaultFromLive(cfg: IndicatorConfig): void {
  saveIndicatorDefault(cfg);
}

export function hasIndicatorDefault(): boolean {
  return loadIndicatorDefault() != null;
}

export function resetDefaultSlotToFactory(): void {
  saveIndicatorDefault(defaultIndicatorConfig());
}
