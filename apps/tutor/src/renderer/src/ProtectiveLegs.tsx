import { useState } from "react";
import type { ProtectiveLegRequest, ProtectivePriceMode } from "@tt/shared";

function defaultLeg(): ProtectiveLegRequest {
  return { enabled: false, mode: "delta", value: 0.05 };
}

function ProtectiveLegRow(props: {
  title: string;
  leg: ProtectiveLegRequest;
  onChange: (next: ProtectiveLegRequest) => void;
  idPrefix: string;
}) {
  const { title, leg, onChange, idPrefix } = props;
  const absolute = leg.mode === "absolute";

  return (
    <div className="protective-row">
      <div className="protective-row__line">
        <span className="protective-row__title">{title}</span>
        <div className="btn-row protective-row__toggles">
          <button
            type="button"
            className={`btn-toggle btn-toggle--compact${leg.enabled ? " btn-toggle--active" : ""}`}
            aria-pressed={leg.enabled}
            title={`Enable ${title} — next FIRE (bracket/OTO) or Arm on open after fill`}
            onClick={() => onChange({ ...leg, enabled: true })}
          >
            On
          </button>
          <button
            type="button"
            className={`btn-toggle btn-toggle--compact${!leg.enabled ? " btn-toggle--active" : ""}`}
            aria-pressed={!leg.enabled}
            title={`${title} off`}
            onClick={() => onChange({ ...leg, enabled: false })}
          >
            Off
          </button>
        </div>
      </div>
      <div className="protective-row__line">
        <label className="protective-row__delta" htmlFor={`${idPrefix}-value`}>
          {absolute ? "Abs $" : "Δ $"}
        </label>
        <input
          id={`${idPrefix}-value`}
          className="protective-row__input"
          type="number"
          min={0}
          step={0.01}
          value={leg.value}
          disabled={!leg.enabled}
          onChange={(e) => onChange({ ...leg, value: Number(e.target.value) })}
        />
        <label className="protective-check" htmlFor={`${idPrefix}-abs`}>
          <input
            id={`${idPrefix}-abs`}
            type="checkbox"
            checked={absolute}
            disabled={!leg.enabled}
            onChange={(e) => {
              const mode: ProtectivePriceMode = e.target.checked ? "absolute" : "delta";
              onChange({ ...leg, mode });
            }}
          />
          Abs $
        </label>
      </div>
    </div>
  );
}

export function useProtectiveLegs() {
  const [stopLoss, setStopLoss] = useState<ProtectiveLegRequest>(defaultLeg);
  const [takeProfit, setTakeProfit] = useState<ProtectiveLegRequest>(defaultLeg);
  const protectiveActive = stopLoss.enabled || takeProfit.enabled;
  return { stopLoss, setStopLoss, takeProfit, setTakeProfit, protectiveActive };
}

export function ProtectiveLegsPanel(props: {
  stopLoss: ProtectiveLegRequest;
  takeProfit: ProtectiveLegRequest;
  onStopLoss: (next: ProtectiveLegRequest) => void;
  onTakeProfit: (next: ProtectiveLegRequest) => void;
}) {
  return (
    <div className="protective-stack">
      <ProtectiveLegRow
        title="Stop loss"
        idPrefix="sl"
        leg={props.stopLoss}
        onChange={props.onStopLoss}
      />
      <ProtectiveLegRow
        title="Take profit"
        idPrefix="tp"
        leg={props.takeProfit}
        onChange={props.onTakeProfit}
      />
    </div>
  );
}
