import {
  LEDGER_LOCKOUT_CHOICES,
  LEDGER_URGENCY_VALUES,
  againstFromSelectValue,
  againstSelectValue,
  lockoutChoiceFromFields,
  lockoutFieldsFromChoice,
  type LedgerLockoutChoice,
  type LedgerRow,
  type LedgerTagPatch,
  type LedgerUrgency,
} from "@tt/shared";

export function LedgerRowTagSelects(props: {
  row: LedgerRow;
  onPatch: (rowId: string, patch: LedgerTagPatch) => void;
}) {
  const { row, onPatch } = props;
  const lockout = lockoutChoiceFromFields(row) ?? "";

  return (
    <>
      <td>
        <label className="ledgerTag">
          <span className="ledgerTag__name">urgency</span>
          <select
            className={`ledgerSelect${row.urgency ? " ledgerSelect--set" : ""}`}
            aria-label={`urgency ${row.symbol}`}
            title="Sticky 3-state: calm / strong / panic. None = unset."
            value={row.urgency ?? ""}
            onChange={(e) => {
              const raw = e.target.value;
              const urgency: LedgerUrgency | null =
                raw === "calm" || raw === "strong" || raw === "panic" ? raw : null;
              onPatch(row.id, { urgency });
            }}
          >
            <option value="">none</option>
            {LEDGER_URGENCY_VALUES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </td>
      <td>
        <label className="ledgerTag">
          <span className="ledgerTag__name">against</span>
          <select
            className={`ledgerSelect${row.against != null ? " ledgerSelect--set" : ""}`}
            aria-label={`against ${row.symbol}`}
            title="Did this order go against your read?"
            value={againstSelectValue(row.against)}
            onChange={(e) => {
              onPatch(row.id, { against: againstFromSelectValue(e.target.value) });
            }}
          >
            <option value="">none</option>
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
      </td>
      <td>
        <label className="ledgerTag">
          <span className="ledgerTag__name">lockout</span>
          <select
            className={`ledgerSelect${lockout ? " ledgerSelect--set" : ""}`}
            aria-label={`lockout ${row.symbol}`}
            title="inactive = timer off; active = timer running; override = you bypassed it (control group)"
            value={lockout}
            onChange={(e) => {
              const raw = e.target.value;
              const choice: LedgerLockoutChoice | null =
                raw === "inactive" || raw === "active" || raw === "override" ? raw : null;
              onPatch(row.id, lockoutFieldsFromChoice(choice));
            }}
          >
            <option value="">none</option>
            {LEDGER_LOCKOUT_CHOICES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </td>
    </>
  );
}
