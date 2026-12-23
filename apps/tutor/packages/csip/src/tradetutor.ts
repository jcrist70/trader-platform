import {
  CSIP_KIND_INDICATOR,
  CSIP_KIND_INDICATOR_LEGACY,
  CSIP_KIND_PACKAGE,
  CSIP_KIND_SET,
  CSIP_KIND_SET_LEGACY,
} from "./kinds.js";
import {
  canonicalToTutor,
  pineParityFor,
  RECOMMENDED_WITH,
  tutorSupportsCanonical,
  tutorToCanonical,
  type CanonicalIndicatorId,
} from "./registry.js";

export type TutorConfigSnapshot = {
  enabled: readonly string[];
  ema9CloseState: Record<string, unknown>;
  persisting?: readonly string[];
};

export type CsipIndicatorFile = {
  kind: typeof CSIP_KIND_INDICATOR;
  version: 1;
  exportedAt: string;
  indicator: {
    id: CanonicalIndicatorId;
    enabled?: boolean;
    displayName?: string;
    parameters: Record<string, unknown>;
  };
  producer?: { tool: string; build?: string };
};

export type CsipSetFile = {
  kind: typeof CSIP_KIND_SET;
  version: 1;
  exportedAt: string;
  name: string;
  set: {
    enabled: CanonicalIndicatorId[];
    persisting: CanonicalIndicatorId[];
    parameters: Partial<Record<CanonicalIndicatorId, Record<string, unknown>>>;
  };
  dependencyCheck?: { satisfied: CanonicalIndicatorId[]; warnings: string[] };
  producer?: { tool: string; build?: string };
};

export type CsipPackageFile = {
  kind: typeof CSIP_KIND_PACKAGE;
  version: 1;
  exportedAt: string;
  name: string;
  commercial?: { sku?: string; license?: string };
  includes: CanonicalIndicatorId[];
  indicators: Partial<Record<CanonicalIndicatorId, { parameters: Record<string, unknown> }>>;
  producer?: { tool: string; build?: string };
};

export type ParityReport = {
  indicatorId: CanonicalIndicatorId;
  direction: "nativeToPine" | "pineToNative";
  status: "full" | "partial" | "failed";
  matched: string[];
  nativeOnly: string[];
  pineOnly: string[];
};

export type ImportIndicatorResult =
  | { ok: true; config: TutorConfigSnapshot; label: string; warnings: string[]; parity?: ParityReport }
  | { ok: false; error: string };

export type ImportSetResult =
  | { ok: true; config: TutorConfigSnapshot; warnings: string[] }
  | { ok: false; error: string };

export type ImportPackageResult =
  | { ok: true; config: TutorConfigSnapshot; warnings: string[]; included: CanonicalIndicatorId[] }
  | { ok: false; error: string };

function parametersForTutorId(
  cfg: TutorConfigSnapshot,
  tutorId: string,
): Record<string, unknown> {
  if (tutorId === "ema9CloseState") {
    return { ...cfg.ema9CloseState };
  }
  return {};
}

function enabledCanonical(cfg: TutorConfigSnapshot): CanonicalIndicatorId[] {
  const out: CanonicalIndicatorId[] = [];
  for (const id of cfg.enabled) {
    const c = tutorToCanonical(id);
    if (c) out.push(c);
  }
  return out;
}

function persistingCanonical(cfg: TutorConfigSnapshot): CanonicalIndicatorId[] {
  const src = cfg.persisting?.length ? cfg.persisting : cfg.enabled;
  const out: CanonicalIndicatorId[] = [];
  for (const id of src) {
    const c = tutorToCanonical(id);
    if (c) out.push(c);
  }
  return out;
}

export function buildIndicatorExport(
  cfg: TutorConfigSnapshot,
  tutorIndicatorId: string,
  displayName?: string,
): CsipIndicatorFile | null {
  const canonical = tutorToCanonical(tutorIndicatorId);
  if (!canonical) return null;
  return {
    kind: CSIP_KIND_INDICATOR,
    version: 1,
    exportedAt: new Date().toISOString(),
    indicator: {
      id: canonical,
      enabled: cfg.enabled.includes(tutorIndicatorId),
      displayName,
      parameters: parametersForTutorId(cfg, tutorIndicatorId),
    },
    producer: { tool: "tradeTutor-v01" },
  };
}

export function buildSetExport(cfg: TutorConfigSnapshot, name: string): CsipSetFile {
  const enabled = enabledCanonical(cfg);
  const persisting = persistingCanonical(cfg);
  const parameters: CsipSetFile["set"]["parameters"] = {};
  for (const id of cfg.enabled) {
    const c = tutorToCanonical(id);
    if (c) parameters[c] = parametersForTutorId(cfg, id);
  }
  const warnings: string[] = [];
  for (const id of enabled) {
    const rec = RECOMMENDED_WITH[id];
    if (!rec) continue;
    for (const dep of rec) {
      if (!enabled.includes(dep)) {
        warnings.push(`${id} is often used with ${dep} (not enabled in this set).`);
      }
    }
  }
  return {
    kind: CSIP_KIND_SET,
    version: 1,
    exportedAt: new Date().toISOString(),
    name,
    set: { enabled, persisting, parameters },
    dependencyCheck: { satisfied: enabled, warnings },
    producer: { tool: "tradeTutor-v01" },
  };
}

export function buildPackageExport(
  cfg: TutorConfigSnapshot,
  name: string,
  includes: CanonicalIndicatorId[],
  commercial?: { sku?: string; license?: string },
): CsipPackageFile {
  const indicators: CsipPackageFile["indicators"] = {};
  for (const c of includes) {
    const tutorId = canonicalToTutor(c);
    if (!tutorId) continue;
    indicators[c] = { parameters: parametersForTutorId(cfg, tutorId) };
  }
  return {
    kind: CSIP_KIND_PACKAGE,
    version: 1,
    exportedAt: new Date().toISOString(),
    name,
    commercial,
    includes: [...includes],
    indicators,
    producer: { tool: "tradeTutor-v01" },
  };
}

function applyParameters(
  cfg: TutorConfigSnapshot,
  tutorId: string,
  parameters: Record<string, unknown>,
): TutorConfigSnapshot {
  if (tutorId === "ema9CloseState" && parameters && typeof parameters === "object") {
    return {
      ...cfg,
      ema9CloseState: { ...cfg.ema9CloseState, ...parameters },
    };
  }
  return cfg;
}

function enableTutorId(cfg: TutorConfigSnapshot, tutorId: string): TutorConfigSnapshot {
  if (cfg.enabled.includes(tutorId)) return cfg;
  return { ...cfg, enabled: [...cfg.enabled, tutorId] };
}

export function importIndicatorFile(
  cfg: TutorConfigSnapshot,
  parsed: unknown,
): ImportIndicatorResult {
  const file = normalizeIndicatorPayload(parsed);
  if (!file) {
    return { ok: false, error: "Not a CSIP indicator file." };
  }
  const tutorId = canonicalToTutor(file.indicator.id);
  if (!tutorId) {
    return {
      ok: false,
      error: `Indicator "${file.indicator.id}" is not supported in tradeTutor.`,
    };
  }
  let next = applyParameters(cfg, tutorId, file.indicator.parameters ?? {});
  if (file.indicator.enabled !== false) {
    next = enableTutorId(next, tutorId);
  }
  const level = pineParityFor(file.indicator.id);
  const parity: ParityReport = {
    indicatorId: file.indicator.id,
    direction: "pineToNative",
    status: level === "none" ? "failed" : level,
    matched: Object.keys(file.indicator.parameters ?? {}),
    nativeOnly: level === "none" ? ["native-only behavior"] : [],
    pineOnly: [],
  };
  const label =
    file.indicator.displayName ?? file.indicator.id;
  return { ok: true, config: next, label, warnings: [], parity };
}

export function importSetFile(cfg: TutorConfigSnapshot, parsed: unknown): ImportSetResult {
  const file = normalizeSetPayload(parsed);
  if (!file) return { ok: false, error: "Not a CSIP set file." };
  const warnings = [...(file.dependencyCheck?.warnings ?? [])];
  const enabledTutor: string[] = [];
  for (const c of file.set.enabled) {
    const t = canonicalToTutor(c);
    if (!t) {
      warnings.push(`Skipped unsupported indicator: ${c}`);
      continue;
    }
    enabledTutor.push(t);
  }
  if (!enabledTutor.length) {
    return { ok: false, error: "Set contained no indicators supported in tradeTutor." };
  }
  const persistingTutor = file.set.persisting
    .map((c) => canonicalToTutor(c))
    .filter((t): t is NonNullable<ReturnType<typeof canonicalToTutor>> => t != null);
  let next: TutorConfigSnapshot = {
    ...cfg,
    enabled: enabledTutor,
    persisting: persistingTutor,
  };
  for (const [c, params] of Object.entries(file.set.parameters ?? {})) {
    const t = canonicalToTutor(c as CanonicalIndicatorId);
    if (t && params) next = applyParameters(next, t, params);
  }
  return { ok: true, config: next, warnings };
}

export function importPackageFile(
  cfg: TutorConfigSnapshot,
  parsed: unknown,
  mode: "merge" | "replace",
): ImportPackageResult {
  const file = normalizePackagePayload(parsed);
  if (!file) return { ok: false, error: "Not a CSIP package file." };
  const warnings: string[] = [];
  const included: CanonicalIndicatorId[] = [];
  let next = cfg;
  if (mode === "replace") {
    next = { ...cfg, enabled: [] };
  }
  for (const c of file.includes) {
    if (!tutorSupportsCanonical(c)) {
      warnings.push(`Package included ${c} — not supported here (omitted).`);
      continue;
    }
    included.push(c);
    const t = canonicalToTutor(c)!;
    const block = file.indicators[c];
    if (block?.parameters) next = applyParameters(next, t, block.parameters);
    next = enableTutorId(next, t);
  }
  return { ok: true, config: next, warnings, included };
}

function normalizeIndicatorPayload(parsed: unknown): CsipIndicatorFile | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  const kind = o.kind;
  if (kind !== CSIP_KIND_INDICATOR && kind !== CSIP_KIND_INDICATOR_LEGACY) return null;
  const ind = o.indicator ?? o.study;
  if (!ind || typeof ind !== "object") return null;
  const row = ind as Record<string, unknown>;
  if (typeof row.id !== "string") return null;
  const canonical =
    tutorToCanonical(row.id) ?? (row.id as CanonicalIndicatorId);
  if (!canonicalToTutor(canonical)) return null;
  return {
    kind: CSIP_KIND_INDICATOR,
    version: 1,
    exportedAt: typeof o.exportedAt === "string" ? o.exportedAt : new Date().toISOString(),
    indicator: {
      id: canonical,
      enabled: typeof row.enabled === "boolean" ? row.enabled : undefined,
      displayName: typeof row.displayName === "string" ? row.displayName : undefined,
      parameters:
        row.parameters && typeof row.parameters === "object" && !Array.isArray(row.parameters)
          ? (row.parameters as Record<string, unknown>)
          : {},
    },
  };
}

function normalizeSetPayload(parsed: unknown): CsipSetFile | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  const kind = o.kind;
  if (kind !== CSIP_KIND_SET && kind !== CSIP_KIND_SET_LEGACY) return null;
  const layout = o.set ?? o.layout;
  if (!layout || typeof layout !== "object") return null;
  const L = layout as Record<string, unknown>;
  const enabled = parseIdList(L.enabled);
  const persisting = parseIdList(L.persisting ?? L.enabled);
  if (!enabled.length) return null;
  return {
    kind: CSIP_KIND_SET,
    version: 1,
    exportedAt: typeof o.exportedAt === "string" ? o.exportedAt : new Date().toISOString(),
    name: typeof o.name === "string" ? o.name : "Imported set",
    set: {
      enabled,
      persisting,
      parameters: parseParametersMap(L.parameters),
    },
    dependencyCheck: o.dependencyCheck as CsipSetFile["dependencyCheck"],
  };
}

function normalizePackagePayload(parsed: unknown): CsipPackageFile | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const o = parsed as Record<string, unknown>;
  if (o.kind !== CSIP_KIND_PACKAGE) return null;
  const includes = parseIdList(o.includes);
  if (!includes.length) return null;
  return {
    kind: CSIP_KIND_PACKAGE,
    version: 1,
    exportedAt: typeof o.exportedAt === "string" ? o.exportedAt : new Date().toISOString(),
    name: typeof o.name === "string" ? o.name : "Package",
    commercial: o.commercial as CsipPackageFile["commercial"],
    includes,
    indicators: (o.indicators as CsipPackageFile["indicators"]) ?? {},
  };
}

function parseIdList(raw: unknown): CanonicalIndicatorId[] {
  if (!Array.isArray(raw)) return [];
  const out: CanonicalIndicatorId[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const c = tutorToCanonical(item) ?? (item as CanonicalIndicatorId);
    if (canonicalToTutor(c)) out.push(c);
  }
  return out;
}

function parseParametersMap(
  raw: unknown,
): Partial<Record<CanonicalIndicatorId, Record<string, unknown>>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Partial<Record<CanonicalIndicatorId, Record<string, unknown>>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const c = tutorToCanonical(k) ?? (k as CanonicalIndicatorId);
    if (!canonicalToTutor(c)) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[c] = v as Record<string, unknown>;
    }
  }
  return out;
}

export function parseJsonKind(parsed: unknown):
  | "indicator"
  | "set"
  | "package"
  | "unknown" {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "unknown";
  const kind = (parsed as Record<string, unknown>).kind;
  if (kind === CSIP_KIND_INDICATOR || kind === CSIP_KIND_INDICATOR_LEGACY) return "indicator";
  if (kind === CSIP_KIND_SET || kind === CSIP_KIND_SET_LEGACY) return "set";
  if (kind === CSIP_KIND_PACKAGE) return "package";
  return "unknown";
}
