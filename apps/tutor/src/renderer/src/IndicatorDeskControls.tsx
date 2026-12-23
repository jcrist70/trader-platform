import { useCallback, useMemo, useState } from "react";
import type { IndicatorConfig, IndicatorId } from "./indicatorConfig";
import { INDICATOR_CATALOG } from "./indicatorConfig";
import {
  clearAllIndicators,
  loadIndicatorDefault,
  saveDefaultFromLive,
} from "./indicatorDefault";
import {
  applyImportIndicator,
  applyImportPackage,
  applyImportSet,
  catalogCanonicalIds,
  CSIP_JSON_FILTERS,
  CSIP_OPEN_FILTERS,
  exportIndicatorPayload,
  exportIndicatorPine,
  exportPackagePayload,
  exportSetPayload,
  parseImportContent,
  parseJsonKind,
  snapshotToConfig,
} from "./indicatorCsipBridge";
import type { CanonicalIndicatorId } from "@tt/csip";

type Props = {
  config: IndicatorConfig;
  onConfigChange: (cfg: IndicatorConfig) => void;
};

export function IndicatorDeskControls({ config, onConfigChange }: Props) {
  const [notice, setNotice] = useState<string | null>(null);
  const [packageOpen, setPackageOpen] = useState(false);
  const [setPreview, setSetPreview] = useState<{ warnings: string[]; parsed: unknown } | null>(
    null,
  );
  const [pkgName, setPkgName] = useState("Package");
  const [pkgSku, setPkgSku] = useState("");
  const [pkgChecks, setPkgChecks] = useState<Record<string, boolean>>({});

  const catalogCanon = useMemo(() => catalogCanonicalIds(), []);

  const applyOnce = useCallback(
    (next: IndicatorConfig) => {
      onConfigChange(next);
    },
    [onConfigChange],
  );

  const onSaveDefault = useCallback(() => {
    saveDefaultFromLive(config);
    setNotice("Default saved.");
  }, [config]);

  const onRecallDefault = useCallback(() => {
    const d = loadIndicatorDefault();
    if (!d) {
      setNotice("No default saved yet.");
      return;
    }
    applyOnce(d);
    setNotice("Recalled default.");
  }, [applyOnce]);

  const onClear = useCallback(() => {
    applyOnce(clearAllIndicators(config));
    setNotice("All indicators cleared — Save default to keep this as your default.");
  }, [applyOnce, config]);

  const saveFile = useCallback(async (defaultName: string, content: string, pine = false) => {
    const filters = pine
      ? [{ name: "Pine", extensions: ["pine"] }, ...CSIP_JSON_FILTERS]
      : CSIP_JSON_FILTERS;
    const res = await window.tt.csip.saveFile({ defaultName, content, filters });
    if (res.ok) setNotice(`Exported ${defaultName}`);
    else if (!("canceled" in res && res.canceled)) setNotice(res.error ?? "Export failed.");
  }, []);

  const openFile = useCallback(async () => {
    return window.tt.csip.openFile({ filters: CSIP_OPEN_FILTERS });
  }, []);

  const onImportIndicator = useCallback(async () => {
    const res = await openFile();
    if (!res.ok) return;
    if ("canceled" in res && res.canceled) return;
    const { parsed } = parseImportContent(res.content, res.fileName);
    if (!parsed) {
      setNotice(`${res.fileName} is not valid JSON or CSIP Pine.`);
      return;
    }
    const kind = parseJsonKind(parsed);
    if (kind === "set") {
      setNotice("This is a set file. Use Import set…");
      return;
    }
    if (kind === "package") {
      setNotice("This is a package file. Use Import package…");
      return;
    }
    const result = applyImportIndicator(config, parsed);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    applyOnce(snapshotToConfig(result.config, config));
    const parity = result.parity?.status ?? "full";
    setNotice(
      `Imported indicator ${result.label} — parity ${parity}${
        result.warnings.length ? ` · ${result.warnings.join(" ")}` : ""
      }`,
    );
  }, [applyOnce, config, openFile]);

  const onExportSet = useCallback(async () => {
    const name = `set-${new Date().toISOString().slice(0, 10)}`;
    await saveFile(`${name}.csip-set.json`, exportSetPayload(config, name));
  }, [config, saveFile]);

  const onImportSet = useCallback(async () => {
    const res = await openFile();
    if (!res.ok || ("canceled" in res && res.canceled)) return;
    const { parsed } = parseImportContent(res.content, res.fileName);
    if (!parsed || parseJsonKind(parsed) !== "set") {
      setNotice("Not a CSIP set file.");
      return;
    }
    const preview = applyImportSet(config, parsed);
    if (!preview.ok) {
      setNotice(preview.error);
      return;
    }
    setSetPreview({ warnings: preview.warnings, parsed });
  }, [config, openFile]);

  const confirmImportSet = useCallback(() => {
    if (!setPreview) return;
    const result = applyImportSet(config, setPreview.parsed);
    if (result.ok) {
      applyOnce(snapshotToConfig(result.config, config));
      setNotice(
        result.warnings.length
          ? `Set applied with warnings: ${result.warnings.join("; ")}`
          : "Set applied.",
      );
    }
    setSetPreview(null);
  }, [applyOnce, config, setPreview]);

  const openPackageModal = useCallback(() => {
    const checks: Record<string, boolean> = {};
    for (const row of catalogCanon) {
      if (row.canonical) checks[row.canonical] = config.enabled.includes(row.id);
    }
    setPkgChecks(checks);
    setPackageOpen(true);
  }, [catalogCanon, config.enabled]);

  const onExportPackageContinue = useCallback(async () => {
    const includes = Object.entries(pkgChecks)
      .filter(([, on]) => on)
      .map(([c]) => c as CanonicalIndicatorId);
    if (!includes.length) {
      setNotice("Select at least one indicator for the package.");
      return;
    }
    const payload = exportPackagePayload(
      config,
      pkgName.trim() || "package",
      includes,
      pkgSku.trim() ? { sku: pkgSku.trim() } : undefined,
    );
    setPackageOpen(false);
    await saveFile(`${pkgName.trim() || "package"}.csip-package.json`, payload);
  }, [config, pkgChecks, pkgName, pkgSku, saveFile]);

  const onImportPackage = useCallback(async () => {
    const res = await openFile();
    if (!res.ok || ("canceled" in res && res.canceled)) return;
    const { parsed } = parseImportContent(res.content, res.fileName);
    if (!parsed || parseJsonKind(parsed) !== "package") {
      setNotice("Not a CSIP package file.");
      return;
    }
    const result = applyImportPackage(config, parsed);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    applyOnce(snapshotToConfig(result.config, config));
    setNotice(
      `Package imported (${result.included.join(", ")})${
        result.warnings.length ? ` · ${result.warnings.join(" ")}` : ""
      }`,
    );
  }, [applyOnce, config, openFile]);

  return (
    <>
      <div className="indPanel__desk">
        <div className="indPanel__deskLabel" role="separator">
          Desk
        </div>
        <div className="indPanel__deskGrid indPanel__deskGrid--3">
          <button type="button" className="indPanel__deskBtn" onClick={onSaveDefault}>
            Save default
          </button>
          <button type="button" className="indPanel__deskBtn" onClick={onRecallDefault}>
            Recall default
          </button>
          <button type="button" className="indPanel__deskBtn" onClick={onClear}>
            Clear
          </button>
        </div>
        <div className="indPanel__deskGrid indPanel__deskGrid--2">
          <button type="button" className="indPanel__deskBtn" onClick={() => void onExportSet()}>
            Export set…
          </button>
          <button type="button" className="indPanel__deskBtn" onClick={() => void onImportSet()}>
            Import set…
          </button>
          <button type="button" className="indPanel__deskBtn" onClick={() => void onImportIndicator()}>
            Import indicator…
          </button>
          <button type="button" className="indPanel__deskBtn" onClick={openPackageModal}>
            Export package…
          </button>
          <button type="button" className="indPanel__deskBtn indPanel__deskGrid__span2" onClick={() => void onImportPackage()}>
            Import package…
          </button>
        </div>
        {notice ? (
          <div className="indPanel__notice" role="status">
            {notice}
          </div>
        ) : null}
      </div>

      {setPreview ? (
        <div className="indPanel__modalBackdrop" role="presentation">
          <div className="indPanel__modal" role="dialog" aria-labelledby="import-set-title">
            <h3 id="import-set-title">Import set</h3>
            {setPreview.warnings.length ? (
              <ul className="indPanel__modalList">
                {setPreview.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            ) : (
              <p className="indPanel__modalHint">All indicators in this set are supported.</p>
            )}
            <div className="indPanel__modalActions">
              <button type="button" className="indPanel__deskBtn" onClick={() => setSetPreview(null)}>
                Cancel
              </button>
              <button type="button" className="indPanel__deskBtn indPanel__deskBtn--primary" onClick={confirmImportSet}>
                Apply to chart
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {packageOpen ? (
        <div className="indPanel__modalBackdrop" role="presentation">
          <div className="indPanel__modal indPanel__modal--wide" role="dialog" aria-labelledby="export-pkg-title">
            <h3 id="export-pkg-title">Export package</h3>
            <label className="indPanel__pkgField">
              Package name
              <input value={pkgName} onChange={(e) => setPkgName(e.target.value)} />
            </label>
            <label className="indPanel__pkgField">
              SKU (optional)
              <input value={pkgSku} onChange={(e) => setPkgSku(e.target.value)} />
            </label>
            <div className="indPanel__pkgList">
              {catalogCanon.map((row) =>
                row.canonical ? (
                  <label key={row.id} className="indPanel__pkgCheck">
                    <input
                      type="checkbox"
                      checked={Boolean(pkgChecks[row.canonical])}
                      onChange={(e) =>
                        setPkgChecks((prev) => ({
                          ...prev,
                          [row.canonical!]: e.target.checked,
                        }))
                      }
                    />
                    <span>{INDICATOR_CATALOG.find((d) => d.id === row.id)?.label ?? row.id}</span>
                  </label>
                ) : null,
              )}
            </div>
            <div className="indPanel__modalActions">
              <button type="button" className="indPanel__deskBtn" onClick={() => setPackageOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="indPanel__deskBtn indPanel__deskBtn--primary"
                onClick={() => void onExportPackageContinue()}
              >
                Continue to save…
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export async function exportIndicatorFile(
  cfg: IndicatorConfig,
  id: IndicatorId,
  format: "json" | "pine",
): Promise<void> {
  const content =
    format === "pine" ? exportIndicatorPine(cfg, id) : exportIndicatorPayload(cfg, id);
  if (!content) return;
  const base = `${id}-export`;
  const filters =
    format === "pine"
      ? [{ name: "Pine", extensions: ["pine"] }]
      : [{ name: "CSIP indicator", extensions: ["json"] }];
  await window.tt.csip.saveFile({
    defaultName: format === "pine" ? `${base}.pine` : `${base}.csip-indicator.json`,
    content,
    filters,
  });
}

export function IndicatorRowExport(props: {
  id: IndicatorId;
  config: IndicatorConfig;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="indPanel__rowExport">
      <button
        type="button"
        className="indPanel__deskBtn indPanel__deskBtn--export"
        aria-expanded={open}
        title={`Export indicator — ${props.label}`}
        onClick={() => setOpen((v) => !v)}
      >
        Export…
      </button>
      {open ? (
        <div className="indPanel__exportMenu">
          <button
            type="button"
            className="indPanel__deskBtn indPanel__deskBtn--compact"
            onClick={() => {
              setOpen(false);
              void exportIndicatorFile(props.config, props.id, "json");
            }}
          >
            CSIP JSON
          </button>
          <button
            type="button"
            className="indPanel__deskBtn indPanel__deskBtn--compact"
            onClick={() => {
              setOpen(false);
              void exportIndicatorFile(props.config, props.id, "pine");
            }}
          >
            Pine (.pine)
          </button>
        </div>
      ) : null}
    </div>
  );
}
