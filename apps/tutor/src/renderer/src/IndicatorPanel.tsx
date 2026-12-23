import {
  INDICATOR_CATALOG,
  isEnabled,
  patchEma9CloseStateSettings,
  type IndicatorConfig,
  type IndicatorId,
  toggleIndicator,
} from "./indicatorConfig";
import { useEffect, useRef, useState } from "react";
import { SLOPE_FONT_OPTIONS, type Ema9CloseStateSettings } from "./ema9CloseState";
import { IndicatorDeskControls, IndicatorRowExport } from "./IndicatorDeskControls";

export type IndicatorPanelProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: IndicatorConfig;
  onConfigChange: (cfg: IndicatorConfig) => void;
};

/**
 * Closable left drawer overlaid on the chart — does not consume main grid width.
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
          <IndicatorDeskControls config={config} onConfigChange={onConfigChange} />
          <ul className="indPanel__list">
            {INDICATOR_CATALOG.map((def) => {
              const on = isEnabled(config, def.id);
              return (
                <li key={def.id} className="indPanel__item">
                  <div className={`indPanel__card${on ? " indPanel__card--on" : ""}`}>
                    <label className="indPanel__row">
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
                    <IndicatorRowExport id={def.id} config={config} label={def.label} />
                  </div>
                  {def.id === "ema9CloseState" && on ? (
                    <Ema9CloseStateInputs
                      settings={config.ema9CloseState}
                      onChange={(patch) =>
                        onConfigChange(patchEma9CloseStateSettings(config, patch))
                      }
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className="indPanel__note">
            Buy Vol (green↑) and Sell Vol (red↓) share one pane, one scale, and a common zero line.
            Δ Vol is buy − sell. All use SIP prints + tick-rule (Alpaca has no aggressor). Empty-trade
            minutes stay blank — no invent. Hanging Man / Gravestone / IG 16 / Groww 38 are on-chart
            markers (not panes); singles wait for the next closed bar. Session assist is a HUD +
            price lines (reclaim Δpp, 30m OTF trail, remaining-extension, DualVol Lee–Ready bounce
            vs 09:30). Δpp table is RGTI SIP prior — not invented, not other-symbol. EMA9 Close State
            is the TradingView table: LONG/SHORT vs EMA9 on the last closed candle, OLS EMA9/EMA20
            slope, parallel when |s9−s20| ≤ tolerance. Forming replay bars freeze on close[1].
          </p>
        </aside>
      ) : null}
    </div>
  );
}

function Ema9CloseStateInputs({
  settings,
  onChange,
}: {
  settings: Ema9CloseStateSettings;
  onChange: (patch: Partial<Ema9CloseStateSettings>) => void;
}) {
  return (
    <fieldset className="indPanel__inputs" aria-label="EMA9 Close State inputs">
      <legend>Inputs</legend>
      <label className="indPanel__input">
        <span>EMA slope candles</span>
        <DraftNumberInput
          value={settings.slopeLength}
          min={2}
          step={1}
          integer
          onCommit={(n) => onChange({ slopeLength: n })}
        />
      </label>
      <label className="indPanel__input">
        <span>Slope green above</span>
        <DraftNumberInput
          value={settings.slopeGreen}
          min={0}
          step={0.0001}
          onCommit={(n) => onChange({ slopeGreen: n })}
        />
      </label>
      <label className="indPanel__input">
        <span>Slope red below</span>
        <DraftNumberInput
          value={settings.slopeRed}
          min={0}
          step={0.0001}
          onCommit={(n) => onChange({ slopeRed: n })}
        />
      </label>
      <label className="indPanel__input">
        <span>Slope number font size</span>
        <select
          value={settings.slopeFont}
          onChange={(e) =>
            onChange({ slopeFont: e.target.value as Ema9CloseStateSettings["slopeFont"] })
          }
        >
          {SLOPE_FONT_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </label>
      <label className="indPanel__input">
        <span>EMA9/EMA20 parallel tolerance</span>
        <DraftNumberInput
          value={settings.parallelTol}
          min={0}
          step={0.0001}
          onCommit={(n) => onChange({ parallelTol: n })}
        />
      </label>
    </fieldset>
  );
}

/** Keep "0.003" typable — do not coerce mid-keystroke empties / trailing dots. */
function canCommitNumber(raw: string): boolean {
  const s = raw.trim();
  if (s === "" || s === "-" || s === "." || s === "-.") return false;
  if (s.endsWith(".")) return false;
  return Number.isFinite(Number(s));
}

function DraftNumberInput({
  value,
  min,
  step,
  integer,
  onCommit,
}: {
  value: number;
  min: number;
  step: number;
  integer?: boolean;
  onCommit: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusedRef.current) setDraft(String(value));
  }, [value]);

  function commit(raw: string): void {
    if (!canCommitNumber(raw)) {
      setDraft(String(value));
      return;
    }
    const n = Number(raw);
    onCommit(integer ? Math.floor(n) : n);
  }

  return (
    <input
      type="number"
      min={min}
      step={step}
      value={draft}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (canCommitNumber(raw)) {
          const n = Number(raw);
          onCommit(integer ? Math.floor(n) : n);
        }
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        commit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
      }}
    />
  );
}
