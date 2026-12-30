import {
  INDICATOR_CATALOG,
  isEnabled,
  type IndicatorConfig,
  type IndicatorId,
  toggleIndicator,
} from "./indicatorConfig";

export type IndicatorPanelProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: IndicatorConfig;
  onConfigChange: (cfg: IndicatorConfig) => void;
};

/**
 * Closable left rail for indicator selection — no always-visible chip strip.
 */
export function IndicatorPanel({
  open,
  onOpenChange,
  config,
  onConfigChange,
}: IndicatorPanelProps) {
  function onToggle(id: IndicatorId): void {
    const next = toggleIndicator(config, id);
    onConfigChange(next);
  }

  return (
    <div className={`indPanel ${open ? "isOpen" : "isClosed"}`}>
      <button
        type="button"
        className="indPanel__toggle"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-controls="tt-indicator-panel"
        title={open ? "Close indicators" : "Open indicators"}
      >
        <span className="indPanel__chevron" aria-hidden>
          {open ? "‹" : "›"}
        </span>
        {!open ? <span className="indPanel__tabLabel">Ind</span> : null}
      </button>

      {open ? (
        <aside id="tt-indicator-panel" className="indPanel__body" aria-label="Indicators">
          <header className="indPanel__head">
            <h2>Indicators</h2>
            <button
              type="button"
              className="indPanel__close"
              onClick={() => onOpenChange(false)}
              aria-label="Close indicator panel"
            >
              ✕
            </button>
          </header>
          <ul className="indPanel__list">
            {INDICATOR_CATALOG.map((def) => {
              const on = isEnabled(config, def.id);
              return (
                <li key={def.id}>
                  <label className={`indPanel__row ${on ? "isOn" : ""}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => onToggle(def.id)}
                    />
                    <span className="indPanel__label">
                      <strong>{def.label}</strong>
                      <small>{def.hint}</small>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <p className="indPanel__note">
            Footprint uses real SIP prints + tick-rule sides (Alpaca has no aggressor). Empty bars
            stay unlabeled.
          </p>
        </aside>
      ) : null}
    </div>
  );
}
