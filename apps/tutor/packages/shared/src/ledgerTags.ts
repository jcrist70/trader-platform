export const LEDGER_URGENCY_VALUES = ["calm", "strong", "panic"] as const;
export type LedgerUrgency = (typeof LEDGER_URGENCY_VALUES)[number];

/** yes = the order went against the read. */
export const LEDGER_AGAINST_VALUES = ["yes", "no"] as const;
export type LedgerAgainst = (typeof LEDGER_AGAINST_VALUES)[number];

/**
 * One 3-choice control that writes the two analysis booleans.
 * inactive = timer not running; active = running and honored; override = running and bypassed.
 */
export const LEDGER_LOCKOUT_CHOICES = ["inactive", "active", "override"] as const;
export type LedgerLockoutChoice = (typeof LEDGER_LOCKOUT_CHOICES)[number];

export interface LedgerTagFields {
  urgency?: LedgerUrgency;
  /** true = against the read; false = with the read; absent = unset. */
  against?: boolean;
  lockoutActive?: boolean;
  lockoutOverride?: boolean;
}

/** `null` clears the key (back to unset). Omitted keys are left unchanged. */
export interface LedgerTagPatch {
  urgency?: LedgerUrgency | null;
  against?: boolean | null;
  lockoutActive?: boolean | null;
  lockoutOverride?: boolean | null;
}

export function isLedgerUrgency(v: unknown): v is LedgerUrgency {
  return v === "calm" || v === "strong" || v === "panic";
}

export function lockoutChoiceFromFields(fields: {
  lockoutActive?: boolean;
  lockoutOverride?: boolean;
}): LedgerLockoutChoice | undefined {
  if (fields.lockoutActive == null && fields.lockoutOverride == null) return undefined;
  if (fields.lockoutActive === true && fields.lockoutOverride === true) return "override";
  if (fields.lockoutActive === true) return "active";
  return "inactive";
}

export function lockoutFieldsFromChoice(choice: LedgerLockoutChoice | null): {
  lockoutActive: boolean | null;
  lockoutOverride: boolean | null;
} {
  if (choice == null) return { lockoutActive: null, lockoutOverride: null };
  if (choice === "inactive") return { lockoutActive: false, lockoutOverride: false };
  if (choice === "active") return { lockoutActive: true, lockoutOverride: false };
  return { lockoutActive: true, lockoutOverride: true };
}

export function againstSelectValue(against: boolean | undefined): "" | "yes" | "no" {
  if (against === true) return "yes";
  if (against === false) return "no";
  return "";
}

export function againstFromSelectValue(raw: string): boolean | null {
  if (raw === "yes") return true;
  if (raw === "no") return false;
  return null;
}
