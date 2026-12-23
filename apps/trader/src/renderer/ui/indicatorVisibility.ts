export type IndicatorId =
  | 'ema9'
  | 'ema20'
  | 'ema100'
  | 'vwap'
  | 'bb'
  | 'sc6Fade'
  | 'hangStar'
  | 'graveFly'
  | 'ig16'
  | 'groww38'
  | 'hmmEnhanced'
  | 'hmmRegime'
  | 'dualVol'
  | 'dualVolLeeReady'
  | 'dualVolAggressor'
  | 'macd'
  | 'mtfFvg'
  | 'sessionAssist';

export type IndicatorVisibility = Record<IndicatorId, boolean>;

/** Price-axis last-value / label tags per study (independent of on/off visibility). */
export type IndicatorAxisTags = Record<IndicatorId, boolean>;

export const DEFAULT_INDICATOR_AXIS_TAGS: IndicatorAxisTags = {
  ema9: false,
  ema20: false,
  ema100: false,
  vwap: false,
  bb: false,
  sc6Fade: false,
  hangStar: false,
  graveFly: false,
  ig16: false,
  groww38: false,
  hmmEnhanced: false,
  hmmRegime: false,
  dualVol: false,
  dualVolLeeReady: false,
  dualVolAggressor: false,
  macd: false,
  mtfFvg: false,
  sessionAssist: false,
};

export const INDICATOR_LABELS: { id: IndicatorId; label: string }[] = [
  { id: 'ema9', label: 'EMA 9' },
  { id: 'ema20', label: 'EMA 20' },
  { id: 'ema100', label: 'EMA 100' },
  { id: 'vwap', label: 'VWAP (session RTH)' },
  { id: 'bb', label: 'Bollinger Bands' },
  { id: 'sc6Fade', label: 'BB Fade (SC6)' },
  { id: 'hangStar', label: 'Hanging Man / Shooting Star (next-bar confirm)' },
  { id: 'graveFly', label: 'Gravestone / Firefly (next-bar confirm)' },
  { id: 'ig16', label: 'IG 16 candlestick patterns' },
  { id: 'groww38', label: 'Groww 38 candlestick patterns' },
  {
    id: 'hmmEnhanced',
    label: 'HMM Enhanced (ribbon + envelope + trail dots)',
  },
  { id: 'hmmRegime', label: 'HMM Regime Filter (probability pane)' },
  { id: 'dualVol', label: 'Dual Volume (tick-rule)' },
  { id: 'dualVolLeeReady', label: 'Dual Volume Lee–Ready (quote vs mid)' },
  { id: 'dualVolAggressor', label: 'Dual Volume Aggressor (feed side only)' },
  { id: 'macd', label: 'MACD (12, 26, 9 EMA)' },
  {
    id: 'mtfFvg',
    label: 'MTF FVG (Zeiierman)',
  },
  { id: 'sessionAssist', label: 'Session assist (reclaim / PB / OTF)' },
];

export const DEFAULT_INDICATOR_VISIBILITY: IndicatorVisibility = {
  ema9: true,
  ema20: true,
  ema100: true,
  vwap: true,
  bb: true,
  sc6Fade: true,
  hangStar: true,
  graveFly: true,
  ig16: true,
  groww38: true,
  hmmEnhanced: false,
  hmmRegime: false,
  dualVol: true,
  dualVolLeeReady: true,
  dualVolAggressor: true,
  macd: true,
  mtfFvg: false,
  sessionAssist: true,
};

export function indicatorStorageKey(profileId: number): string {
  const id = Number.isInteger(profileId) && profileId >= 1 ? profileId : 1;
  return `tr.indicatorVisibility.v2.p${id}`;
}

export function loadIndicatorVisibility(profileId: number): IndicatorVisibility {
  try {
    const key = indicatorStorageKey(profileId);
    let raw = localStorage.getItem(key);
    if (!raw && profileId === 1) {
      raw = localStorage.getItem('tr.indicatorVisibility.v2');
    }
    if (!raw) return { ...DEFAULT_INDICATOR_VISIBILITY };
    const parsed = JSON.parse(raw) as Partial<IndicatorVisibility>;
    const next = { ...DEFAULT_INDICATOR_VISIBILITY };
    for (const row of INDICATOR_LABELS) {
      if (typeof parsed[row.id] === 'boolean') next[row.id] = parsed[row.id]!;
    }
    return next;
  } catch {
    return { ...DEFAULT_INDICATOR_VISIBILITY };
  }
}

export function saveIndicatorVisibility(
  vis: IndicatorVisibility,
  profileId: number,
): void {
  localStorage.setItem(indicatorStorageKey(profileId), JSON.stringify(vis));
}

export function indicatorAxisTagsKey(profileId: number): string {
  const id = Number.isInteger(profileId) && profileId >= 1 ? profileId : 1;
  return `tr.indicatorAxisTags.v1.p${id}`;
}

export function loadIndicatorAxisTags(profileId: number): IndicatorAxisTags {
  try {
    const raw = localStorage.getItem(indicatorAxisTagsKey(profileId));
    if (!raw) return { ...DEFAULT_INDICATOR_AXIS_TAGS };
    const parsed = JSON.parse(raw) as Partial<IndicatorAxisTags>;
    const next = { ...DEFAULT_INDICATOR_AXIS_TAGS };
    for (const row of INDICATOR_LABELS) {
      if (typeof parsed[row.id] === 'boolean') next[row.id] = parsed[row.id]!;
    }
    return next;
  } catch {
    return { ...DEFAULT_INDICATOR_AXIS_TAGS };
  }
}

export function saveIndicatorAxisTags(tags: IndicatorAxisTags, profileId: number): void {
  localStorage.setItem(indicatorAxisTagsKey(profileId), JSON.stringify(tags));
}

export function toggleIndicatorAxisTag(
  tags: IndicatorAxisTags,
  id: IndicatorId,
): IndicatorAxisTags {
  return { ...tags, [id]: !tags[id] };
}

export function toggleIndicator(
  vis: IndicatorVisibility,
  id: IndicatorId,
): IndicatorVisibility {
  return { ...vis, [id]: !vis[id] };
}

/* ------------------------------------------------------------------------- *
 * Presets, sharing, and the all-off stash                                    *
 *                                                                            *
 * Every function below is pure or touches only localStorage. None of it runs *
 * on a paint or quote path — applying a set is a deliberate click, and a      *
 * visibility change is one of the sanctioned `setData` structural repaints    *
 * (see live-chart-render-budget). The one hard requirement is that applying   *
 * a whole set must reach the chart as a SINGLE state update: nineteen         *
 * sequential toggles would mean nineteen full-series repaints in a row.       *
 * ------------------------------------------------------------------------- */

/** Every indicator off. Fresh object each call — callers store it as state. */
export function allIndicatorsOff(): IndicatorVisibility {
  const out = {} as IndicatorVisibility;
  for (const row of INDICATOR_LABELS) out[row.id] = false;
  return out;
}

/** Default persisting set when Toggle Additional is pressed (core chart stack). */
export const ALL_OFF_KEEP_VISIBLE: readonly IndicatorId[] = [
  'ema9',
  'ema20',
  'ema100',
  'vwap',
  'bb',
  'dualVolLeeReady',
  'macd',
];

const VALID_INDICATOR_IDS = new Set<IndicatorId>(
  INDICATOR_LABELS.map((row) => row.id),
);

export function persistingIndicatorsKey(profileId: number): string {
  const id = Number.isInteger(profileId) && profileId >= 1 ? profileId : 1;
  return `tr.indicatorPersisting.v1.p${id}`;
}

export function normalizePersistingIds(raw: unknown): IndicatorId[] {
  if (!Array.isArray(raw)) return [...ALL_OFF_KEEP_VISIBLE];
  const out: IndicatorId[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const id = entry as IndicatorId;
    if (!VALID_INDICATOR_IDS.has(id) || out.includes(id)) continue;
    out.push(id);
  }
  return out.length > 0 ? out : [...ALL_OFF_KEEP_VISIBLE];
}

export function loadPersistingIndicators(profileId: number): IndicatorId[] {
  try {
    const raw = localStorage.getItem(persistingIndicatorsKey(profileId));
    if (!raw) return [...ALL_OFF_KEEP_VISIBLE];
    return normalizePersistingIds(JSON.parse(raw) as unknown);
  } catch {
    return [...ALL_OFF_KEEP_VISIBLE];
  }
}

export function savePersistingIndicators(
  ids: readonly IndicatorId[],
  profileId: number,
): void {
  localStorage.setItem(
    persistingIndicatorsKey(profileId),
    JSON.stringify([...ids]),
  );
}

/** Move an indicator between Persisting and Additional drawer sections. */
export function relocatePersistingIndicator(
  persisting: readonly IndicatorId[],
  draggedId: IndicatorId,
  targetSection: 'persisting' | 'additional',
  beforeId?: IndicatorId,
): IndicatorId[] {
  let next = persisting.filter((id) => id !== draggedId);
  if (targetSection === 'additional') return next;
  if (beforeId && next.includes(beforeId)) {
    const i = next.indexOf(beforeId);
    next = [...next.slice(0, i), draggedId, ...next.slice(i)];
  } else {
    next = [...next, draggedId];
  }
  return next;
}

/** Drawer list: persisting (Toggle Additional keeps these on) vs additional. */
export function partitionIndicatorLabels(persisting: readonly IndicatorId[]): {
  persisting: (typeof INDICATOR_LABELS)[number][];
  additional: (typeof INDICATOR_LABELS)[number][];
} {
  const keep = new Set<IndicatorId>(persisting);
  const byId = new Map(INDICATOR_LABELS.map((row) => [row.id, row]));
  const persistingRows = persisting
    .map((id) => byId.get(id))
    .filter((row): row is (typeof INDICATOR_LABELS)[number] => row != null);
  const additionalRows = INDICATOR_LABELS.filter((row) => !keep.has(row.id));
  return { persisting: persistingRows, additional: additionalRows };
}

/** All off except indicators in the persisting list. */
export function allOffMinimalVisibility(
  persisting: readonly IndicatorId[] = ALL_OFF_KEEP_VISIBLE,
): IndicatorVisibility {
  const out = allIndicatorsOff();
  for (const id of persisting) out[id] = true;
  return out;
}

export function isAllOffMinimal(
  vis: IndicatorVisibility,
  persisting: readonly IndicatorId[] = ALL_OFF_KEEP_VISIBLE,
): boolean {
  const keep = new Set(persisting);
  for (const row of INDICATOR_LABELS) {
    if (vis[row.id] !== keep.has(row.id)) return false;
  }
  return true;
}

export function isAllOff(vis: IndicatorVisibility): boolean {
  return INDICATOR_LABELS.every((row) => !vis[row.id]);
}

export function countVisible(vis: IndicatorVisibility): number {
  return INDICATOR_LABELS.reduce((n, row) => n + (vis[row.id] ? 1 : 0), 0);
}

/** Visible studies in the Additional section (not in persisting). */
export function countAdditionalVisible(
  vis: IndicatorVisibility,
  persisting: readonly IndicatorId[] = ALL_OFF_KEEP_VISIBLE,
): number {
  const keep = new Set<IndicatorId>(persisting);
  return INDICATOR_LABELS.reduce(
    (n, row) => n + (!keep.has(row.id) && vis[row.id] ? 1 : 0),
    0,
  );
}

/**
 * Coerce unknown JSON into a visibility set, or reject it.
 *
 * Used for imported files, which are explicitly meant to be passed between
 * people and are therefore untrusted input. Unknown keys are dropped and
 * missing keys fall back to the default, so a file written by an older or
 * newer build still loads instead of throwing. `null` is returned only when
 * the payload is not an object at all, or carries no recognised key — that is
 * the difference between "an old file" and "not an indicator file".
 */
export function sanitizeVisibility(parsed: unknown): IndicatorVisibility | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const src = parsed as Record<string, unknown>;
  const next = { ...DEFAULT_INDICATOR_VISIBILITY };
  let recognised = 0;
  for (const row of INDICATOR_LABELS) {
    if (typeof src[row.id] === 'boolean') {
      next[row.id] = src[row.id] as boolean;
      recognised += 1;
    }
  }
  return recognised > 0 ? next : null;
}

export type IndicatorPresets = Record<string, IndicatorVisibility>;

export function indicatorPresetsKey(profileId: number): string {
  const id = Number.isInteger(profileId) && profileId >= 1 ? profileId : 1;
  return `tr.indicatorPresets.v1.p${id}`;
}

export function loadIndicatorPresets(profileId: number): IndicatorPresets {
  try {
    const raw = localStorage.getItem(indicatorPresetsKey(profileId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: IndicatorPresets = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      const vis = sanitizeVisibility(value);
      if (vis) out[name] = vis;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveIndicatorPresets(
  presets: IndicatorPresets,
  profileId: number,
): void {
  localStorage.setItem(indicatorPresetsKey(profileId), JSON.stringify(presets));
}

/** Trim and bound a user-entered preset name. Empty means "not a name". */
export function normalizePresetName(raw: string): string {
  return raw.trim().slice(0, 48);
}

export function upsertPreset(
  presets: IndicatorPresets,
  name: string,
  vis: IndicatorVisibility,
): IndicatorPresets {
  return { ...presets, [name]: { ...vis } };
}

export function deletePreset(
  presets: IndicatorPresets,
  name: string,
): IndicatorPresets {
  const next = { ...presets };
  delete next[name];
  return next;
}

/* --- Shareable file payload ---------------------------------------------- */

export const INDICATOR_EXPORT_KIND = 'trader-v01.indicator-preset';
export const INDICATOR_EXPORT_VERSION = 1;

export type IndicatorExportPayload = {
  kind: typeof INDICATOR_EXPORT_KIND;
  version: number;
  exportedAt: string;
  name: string;
  visibility: IndicatorVisibility;
};

export function buildIndicatorExportPayload(
  name: string,
  vis: IndicatorVisibility,
): IndicatorExportPayload {
  return {
    kind: INDICATOR_EXPORT_KIND,
    version: INDICATOR_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    name,
    visibility: { ...vis },
  };
}

/**
 * Parse a shared file back into a named set.
 *
 * Accepts the wrapped payload this app writes, and also a bare visibility
 * object — someone hand-editing a set to send to a colleague should not have
 * to reproduce the envelope for it to load.
 */
export function parseIndicatorExport(
  parsed: unknown,
): { name: string; visibility: IndicatorVisibility } | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.kind === INDICATOR_EXPORT_KIND) {
    const vis = sanitizeVisibility(obj.visibility);
    if (!vis) return null;
    const name =
      typeof obj.name === 'string' && normalizePresetName(obj.name)
        ? normalizePresetName(obj.name)
        : 'Imported';
    return { name, visibility: vis };
  }
  const bare = sanitizeVisibility(parsed);
  return bare ? { name: 'Imported', visibility: bare } : null;
}

/* --- All-off stash -------------------------------------------------------- */

/**
 * The set that was on before "All off" was pressed.
 *
 * This is persisted rather than held in component state on purpose. Pressing
 * All off writes an all-false set through `saveIndicatorVisibility`, so if the
 * stash lived only in memory a reload while hidden would make the operator's
 * selection unrecoverable — a cosmetic button would have destroyed their
 * configuration.
 */
export function indicatorStashKey(profileId: number): string {
  const id = Number.isInteger(profileId) && profileId >= 1 ? profileId : 1;
  return `tr.indicatorStash.v1.p${id}`;
}

export function loadIndicatorStash(profileId: number): IndicatorVisibility | null {
  try {
    const raw = localStorage.getItem(indicatorStashKey(profileId));
    if (!raw) return null;
    return sanitizeVisibility(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

export function saveIndicatorStash(
  stash: IndicatorVisibility | null,
  profileId: number,
): void {
  const key = indicatorStashKey(profileId);
  if (stash) localStorage.setItem(key, JSON.stringify(stash));
  else localStorage.removeItem(key);
}

/**
 * One button, two directions.
 *
 * With no stash: remember what is on and collapse to {@link allOffMinimalVisibility}.
 * With a stash: put it back and forget it. Pressing All off when already at the
 * minimal set is a no-op so Restore never recalls an empty layout.
 */
export function applyAllOffToggle(
  current: IndicatorVisibility,
  stash: IndicatorVisibility | null,
  persisting: readonly IndicatorId[] = ALL_OFF_KEEP_VISIBLE,
): { next: IndicatorVisibility; stash: IndicatorVisibility | null; action: 'off' | 'restore' | 'noop' } {
  if (stash) {
    return { next: { ...stash }, stash: null, action: 'restore' };
  }
  if (isAllOffMinimal(current, persisting)) {
    return { next: current, stash: null, action: 'noop' };
  }
  return {
    next: allOffMinimalVisibility(persisting),
    stash: { ...current },
    action: 'off',
  };
}

/** Separate-pane studies, top → bottom under price. Overlays stay on pane 0. */
export type SubPaneId =
  | 'dualVol'
  | 'dualVolLeeReady'
  | 'dualVolAggressor'
  | 'hmmRegime'
  | 'macd';

export const SUB_PANE_ORDER: readonly SubPaneId[] = [
  'dualVol',
  'dualVolLeeReady',
  'dualVolAggressor',
  'hmmRegime',
  'macd',
];

export const SUB_PANE_STRETCH: Record<SubPaneId, number> = {
  dualVol: 0.22,
  dualVolLeeReady: 0.22,
  dualVolAggressor: 0.22,
  hmmRegime: 0.22,
  macd: 0.28,
};

export type SubPaneSlot = {
  id: SubPaneId;
  paneIndex: number;
  stretch: number;
};

/**
 * Contiguous pane indices for currently visible sub-panes.
 * Hidden studies must not occupy a slot — LWC floor is 30px, so stretch-hide
 * leaves an empty gutter.
 */
export function subPanePlan(vis: IndicatorVisibility): SubPaneSlot[] {
  const slots: SubPaneSlot[] = [];
  let paneIndex = 1;
  for (const id of SUB_PANE_ORDER) {
    if (!vis[id]) continue;
    slots.push({ id, paneIndex, stretch: SUB_PANE_STRETCH[id] });
    paneIndex += 1;
  }
  return slots;
}

export function subPanesMismatch(
  vis: IndicatorVisibility,
  present: Record<SubPaneId, boolean>,
): boolean {
  return SUB_PANE_ORDER.some((id) => vis[id] !== present[id]);
}
