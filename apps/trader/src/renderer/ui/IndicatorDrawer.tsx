import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  allIndicatorsOff,
  applyAllOffToggle,
  buildIndicatorExportPayload,
  countAdditionalVisible,
  countVisible,
  deletePreset,
  INDICATOR_LABELS,
  loadPersistingIndicators,
  partitionIndicatorLabels,
  loadIndicatorPresets,
  loadIndicatorStash,
  normalizePresetName,
  parseIndicatorExport,
  relocatePersistingIndicator,
  saveIndicatorPresets,
  saveIndicatorStash,
  savePersistingIndicators,
  upsertPreset,
  type IndicatorAxisTags,
  type IndicatorId,
  type IndicatorPresets,
  type IndicatorVisibility,
} from './indicatorVisibility';

/**
 * Indicator list, presets, and the all-off latch.
 *
 * PERFORMANCE CONTRACT — read before editing.
 *
 * Applying a whole set (preset load, import, all-off, restore) goes through
 * `onApplyVis` as ONE call, never as a loop over `onToggle`. Each visibility
 * change is a sanctioned structural `setData` repaint across ~20 series, so
 * nineteen sequential toggles would be nineteen full-series repaints back to
 * back — a visible stall on a full bar array. Keep it a single update.
 *
 * All preset/stash state lives here, in a leaf. It deliberately does not go in
 * `CandleChart`, because a preset rename has no business re-running the chart
 * component body. This drawer stays mounted (it is hidden with a class, not
 * unmounted), so the state survives open/close.
 */
export function IndicatorDrawer(props: {
  open: boolean;
  vis: IndicatorVisibility;
  axisTags: IndicatorAxisTags;
  profileId: number;
  onToggle: (id: IndicatorId) => void;
  onToggleAxisTag: (id: IndicatorId) => void;
  onApplyVis: (next: IndicatorVisibility) => void;
  onClose: () => void;
}) {
  const { profileId, vis, axisTags, onApplyVis } = props;

  const [presets, setPresets] = useState<IndicatorPresets>(() =>
    loadIndicatorPresets(profileId),
  );
  const [stash, setStash] = useState<IndicatorVisibility | null>(() =>
    loadIndicatorStash(profileId),
  );
  const [presetName, setPresetName] = useState('');
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [persistingIds, setPersistingIds] = useState<IndicatorId[]>(() =>
    loadPersistingIndicators(profileId),
  );
  const dragIdRef = useRef<IndicatorId | null>(null);
  const [dragOverId, setDragOverId] = useState<IndicatorId | null>(null);

  // Switching the controlling account switches which saved sets apply.
  useEffect(() => {
    setPresets(loadIndicatorPresets(profileId));
    setStash(loadIndicatorStash(profileId));
    setPersistingIds(loadPersistingIndicators(profileId));
    setSelected('');
    setNotice(null);
  }, [profileId]);

  const presetNames = Object.keys(presets).sort((a, b) => a.localeCompare(b));
  const additionalVisible = countAdditionalVisible(vis, persistingIds);
  const hidden = stash != null;
  const { persisting, additional } = partitionIndicatorLabels(persistingIds);

  function commitPersisting(next: IndicatorId[]): void {
    setPersistingIds(next);
    savePersistingIndicators(next, profileId);
  }

  function onDragStart(id: IndicatorId, e: DragEvent<HTMLLIElement>): void {
    dragIdRef.current = id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
  }

  function onDragEnd(): void {
    dragIdRef.current = null;
    setDragOverId(null);
  }

  function onDropRow(
    targetSection: 'persisting' | 'additional',
    beforeId: IndicatorId,
  ): void {
    const draggedId = dragIdRef.current;
    dragIdRef.current = null;
    setDragOverId(null);
    if (!draggedId || draggedId === beforeId) return;
    const next = relocatePersistingIndicator(
      persistingIds,
      draggedId,
      targetSection,
      targetSection === 'persisting' ? beforeId : undefined,
    );
    commitPersisting(next);
  }

  function onDropSectionEnd(targetSection: 'persisting' | 'additional'): void {
    const draggedId = dragIdRef.current;
    dragIdRef.current = null;
    setDragOverId(null);
    if (!draggedId) return;
    const next = relocatePersistingIndicator(
      persistingIds,
      draggedId,
      targetSection,
    );
    commitPersisting(next);
  }

  const renderIndicatorRow = (
    row: (typeof INDICATOR_LABELS)[number],
    section: 'persisting' | 'additional',
  ) => (
    <li
      key={row.id}
      className={`indicatorDrawer__item${
        dragOverId === row.id ? ' indicatorDrawer__item--dragOver' : ''
      }`}
      draggable
      onDragStart={(e) => onDragStart(row.id, e)}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDragOverId(row.id);
      }}
      onDragLeave={() => {
        setDragOverId((cur) => (cur === row.id ? null : cur));
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDropRow(section, row.id);
      }}
    >
      <span className="indicatorDrawer__grip" aria-hidden="true" title="Drag to move">
        ⠿
      </span>
      <label className="indicatorDrawer__row">
        <input
          type="checkbox"
          checked={props.vis[row.id]}
          onChange={() => props.onToggle(row.id)}
          onClick={(e) => e.stopPropagation()}
        />
        <span>{row.label}</span>
      </label>
      <label
        className="indicatorDrawer__row indicatorDrawer__row--axisTag"
        title="Show price-axis tag when this study is on"
      >
        <input
          type="checkbox"
          checked={axisTags[row.id]}
          onChange={() => props.onToggleAxisTag(row.id)}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Price axis tag for ${row.label}`}
        />
        <span>Tag</span>
      </label>
    </li>
  );

  const applySet = (next: IndicatorVisibility, why: string): void => {
    console.log('[tr-chart] indicator set applied', {
      why,
      profileId,
      visible: countVisible(next),
      total: INDICATOR_LABELS.length,
    });
    onApplyVis(next);
  };

  const onAllOffToggle = (): void => {
    const result = applyAllOffToggle(vis, stash, persistingIds);
    if (result.action === 'noop') {
      setNotice('Additional studies are already off.');
      return;
    }
    saveIndicatorStash(result.stash, profileId);
    setStash(result.stash);
    setNotice(null);
    applySet(result.next, result.action === 'off' ? 'all-off' : 'restore');
  };

  const onSavePreset = (): void => {
    const name = normalizePresetName(presetName);
    if (!name) {
      setNotice('Name the set before saving.');
      return;
    }
    const next = upsertPreset(presets, name, vis);
    saveIndicatorPresets(next, profileId);
    setPresets(next);
    setSelected(name);
    setPresetName('');
    setNotice(`Saved "${name}".`);
  };

  const onLoadPreset = (): void => {
    const preset = selected ? presets[selected] : undefined;
    if (!preset) {
      setNotice('Pick a saved set first.');
      return;
    }
    // Loading a set is an explicit choice about what to see, so it also clears
    // a pending all-off latch — otherwise Restore would silently throw the
    // just-loaded set away.
    saveIndicatorStash(null, profileId);
    setStash(null);
    setNotice(`Loaded "${selected}".`);
    applySet(preset, `preset:${selected}`);
  };

  const onDeletePreset = (): void => {
    if (!selected || !presets[selected]) {
      setNotice('Pick a saved set first.');
      return;
    }
    const next = deletePreset(presets, selected);
    saveIndicatorPresets(next, profileId);
    setPresets(next);
    setNotice(`Deleted "${selected}".`);
    setSelected('');
  };

  const onExport = async (): Promise<void> => {
    const name = normalizePresetName(presetName) || selected || 'indicators';
    const payload = buildIndicatorExportPayload(name, vis);
    try {
      const result = await window.api.indicatorsExport(
        name,
        JSON.stringify(payload, null, 2),
      );
      if (result.ok) setNotice(`Exported "${name}".`);
      else if (!('canceled' in result)) setNotice(result.error);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const onImport = async (): Promise<void> => {
    try {
      const result = await window.api.indicatorsImport();
      if (!result.ok) {
        if (!('canceled' in result)) setNotice(result.error);
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(result.json);
      } catch {
        setNotice(`${result.fileName} is not valid JSON.`);
        return;
      }
      const loaded = parseIndicatorExport(parsed);
      if (!loaded) {
        setNotice(`${result.fileName} is not an indicator set.`);
        return;
      }
      const nextPresets = upsertPreset(presets, loaded.name, loaded.visibility);
      saveIndicatorPresets(nextPresets, profileId);
      saveIndicatorStash(null, profileId);
      setPresets(nextPresets);
      setStash(null);
      setSelected(loaded.name);
      setNotice(`Imported "${loaded.name}".`);
      applySet(loaded.visibility, `import:${result.fileName}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <aside
      className={`indicatorDrawer${props.open ? ' indicatorDrawer--open' : ''}`}
      aria-hidden={!props.open}
      aria-label="Chart indicators"
    >
      <div className="indicatorDrawer__head">
        <h3>Indicators</h3>
        <button
          type="button"
          className="indicatorDrawer__close"
          onClick={props.onClose}
          title="Close indicator list"
        >
          Close
        </button>
      </div>

      <div className="indicatorPresets">
        <div className="indicatorPresets__row">
          <button
            type="button"
            className={`btn-indicator-allOff${hidden ? ' btn-indicator-allOff--restore' : ''}`}
            onClick={onAllOffToggle}
            title={
              hidden
                ? 'Turn additional studies back on (restore previous selection)'
                : 'Turn off additional studies; keeps EMAs, VWAP, BB, Lee–Ready volume, MACD. Press again to restore.'
            }
          >
            {hidden
              ? `Toggle Additional (${countAdditionalVisible(stash!, persistingIds)})`
              : `Toggle Additional (${additionalVisible})`}
          </button>
        </div>

        <div className="indicatorPresets__row">
          <input
            type="text"
            className="indicatorPresets__name"
            value={presetName}
            placeholder="Name this set…"
            maxLength={48}
            aria-label="Name for the indicator set to save or export"
            onChange={(e) => setPresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSavePreset();
            }}
          />
          <button
            type="button"
            className="btn-indicator-preset"
            onClick={onSavePreset}
            title="Save the current selection under this name"
          >
            Save
          </button>
        </div>

        <div className="indicatorPresets__row">
          <select
            className="indicatorPresets__select"
            value={selected}
            aria-label="Saved indicator sets"
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">
              {presetNames.length ? 'Saved sets…' : 'No saved sets'}
            </option>
            {presetNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-indicator-preset"
            disabled={!selected}
            onClick={onLoadPreset}
            title="Apply the selected set"
          >
            Load
          </button>
          <button
            type="button"
            className="btn-indicator-preset btn-indicator-preset--danger"
            disabled={!selected}
            onClick={onDeletePreset}
            title="Delete the selected set"
          >
            Delete
          </button>
        </div>

        <div className="indicatorPresets__row">
          <button
            type="button"
            className="btn-indicator-preset"
            onClick={() => void onExport()}
            title="Write the current selection to a .json file you can send to someone"
          >
            Export…
          </button>
          <button
            type="button"
            className="btn-indicator-preset"
            onClick={() => void onImport()}
            title="Load a .json indicator set someone sent you"
          >
            Import…
          </button>
          <button
            type="button"
            className="btn-indicator-preset"
            onClick={() => {
              saveIndicatorStash(null, profileId);
              setStash(null);
              setNotice(null);
              applySet(allIndicatorsOff(), 'clear-all');
            }}
            title="Turn everything off and forget the restore point"
          >
            Clear
          </button>
        </div>

        {notice ? (
          <div className="indicatorPresets__notice" role="status">
            {notice}
          </div>
        ) : null}
      </div>

      <ul className="indicatorDrawer__list">
        <li className="indicatorDrawer__divider" role="separator">
          <span className="indicatorDrawer__dividerLabel">PERSISTING</span>
        </li>
        {persisting.map((row) => renderIndicatorRow(row, 'persisting'))}
        <li
          className="indicatorDrawer__dropPad"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            onDropSectionEnd('persisting');
          }}
          aria-hidden="true"
        />
        <li className="indicatorDrawer__divider" role="separator">
          <span className="indicatorDrawer__dividerLabel">Additional</span>
        </li>
        {additional.map((row) => renderIndicatorRow(row, 'additional'))}
        <li
          className="indicatorDrawer__dropPad"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            onDropSectionEnd('additional');
          }}
          aria-hidden="true"
        />
      </ul>
    </aside>
  );
}
