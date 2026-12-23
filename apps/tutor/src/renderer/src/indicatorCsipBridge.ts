import {
  buildIndicatorExport,
  buildPackageExport,
  buildSetExport,
  importIndicatorFile,
  importPackageFile,
  importSetFile,
  indicatorToPine,
  parseJsonKind,
  pineToIndicatorJson,
  tutorToCanonical,
  type CanonicalIndicatorId,
  type TutorConfigSnapshot,
} from "@tt/csip";
import { normalizeEma9CloseStateSettings } from "./ema9CloseState";
import type { IndicatorConfig, IndicatorId } from "./indicatorConfig";
import { INDICATOR_CATALOG } from "./indicatorConfig";

export function configToSnapshot(cfg: IndicatorConfig): TutorConfigSnapshot {
  return {
    enabled: [...cfg.enabled],
    ema9CloseState: { ...cfg.ema9CloseState },
    persisting: [...cfg.enabled],
  };
}

export function snapshotToConfig(snap: TutorConfigSnapshot, prev: IndicatorConfig): IndicatorConfig {
  const allowed = new Set(INDICATOR_CATALOG.map((d) => d.id));
  const enabled = snap.enabled.filter((id): id is IndicatorId => allowed.has(id as IndicatorId));
  return {
    enabled: enabled.length ? enabled : prev.enabled,
    ema9CloseState: normalizeEma9CloseStateSettings({
      ...prev.ema9CloseState,
      ...(snap.ema9CloseState && typeof snap.ema9CloseState === "object" ? snap.ema9CloseState : {}),
    }),
  };
}

export const CSIP_OPEN_FILTERS = [
  { name: "CSIP / JSON / Pine", extensions: ["json", "pine"] },
  { name: "JSON", extensions: ["json"] },
  { name: "Pine", extensions: ["pine"] },
];

export const CSIP_JSON_FILTERS = [
  { name: "CSIP JSON", extensions: ["json"] },
  { name: "Pine", extensions: ["pine"] },
];

export function exportIndicatorPayload(cfg: IndicatorConfig, id: IndicatorId): string | null {
  const file = buildIndicatorExport(configToSnapshot(cfg), id);
  if (!file) return null;
  return JSON.stringify(file, null, 2);
}

export function exportIndicatorPine(cfg: IndicatorConfig, id: IndicatorId): string | null {
  const file = buildIndicatorExport(configToSnapshot(cfg), id);
  if (!file) return null;
  return indicatorToPine(file);
}

export function exportSetPayload(cfg: IndicatorConfig, name: string): string {
  return JSON.stringify(buildSetExport(configToSnapshot(cfg), name), null, 2);
}

export function exportPackagePayload(
  cfg: IndicatorConfig,
  name: string,
  includes: CanonicalIndicatorId[],
  commercial?: { sku?: string; license?: string },
): string {
  return JSON.stringify(buildPackageExport(configToSnapshot(cfg), name, includes, commercial), null, 2);
}

export function parseImportContent(
  content: string,
  fileName: string,
): { parsed: unknown; fromPine: boolean } {
  const isPine = fileName.toLowerCase().endsWith(".pine") || content.includes("//@version=");
  if (isPine) {
    const fromPine = pineToIndicatorJson(content);
    if (fromPine) return { parsed: fromPine, fromPine: true };
  }
  try {
    return { parsed: JSON.parse(content) as unknown, fromPine: false };
  } catch {
    return { parsed: null, fromPine: isPine };
  }
}

export function applyImportIndicator(cfg: IndicatorConfig, parsed: unknown) {
  return importIndicatorFile(configToSnapshot(cfg), parsed);
}

export function applyImportSet(cfg: IndicatorConfig, parsed: unknown) {
  return importSetFile(configToSnapshot(cfg), parsed);
}

export function applyImportPackage(cfg: IndicatorConfig, parsed: unknown) {
  return importPackageFile(configToSnapshot(cfg), parsed, "merge");
}

export function catalogCanonicalIds(): { id: IndicatorId; canonical: CanonicalIndicatorId | null }[] {
  return INDICATOR_CATALOG.map((d) => ({
    id: d.id,
    canonical: tutorToCanonical(d.id),
  }));
}

export { parseJsonKind };
