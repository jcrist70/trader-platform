/** Built-in accent per profile when ALPACA_ACCOUNT_COLOR_N is unset. */
export const PROFILE_ACCENTS: Record<number, string> = {
  1: '#3b82f6',
  2: '#a855f7',
  3: '#14b8a6',
  4: '#f97316',
  5: '#ec4899',
};

/** Distinct header backgrounds — visibly different at a glance per profile. */
export const PROFILE_HEADER_BGS: Record<number, string> = {
  1: '#152a4a',
  2: '#3b1860',
  3: '#0f3d34',
  4: '#4a2810',
  5: '#4a1535',
};

export function parseAccountProfileId(raw: string | undefined): number {
  if (raw == null || raw.trim() === '' || raw.trim() === '1') return 1;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1 || n > 9) {
    throw new Error(`Invalid TRADER_ACCOUNT_PROFILE: ${raw}. Use integer 1..9.`);
  }
  return n;
}

/** Separate SQLite file per profile so paper accounts do not share a ledger. */
export function ledgerDbFileName(profileId: number): string {
  return profileId === 1 ? 'trader-ledger.db' : `trader-ledger-${profileId}.db`;
}

export function accentColorForProfile(
  profileId: number,
  override?: string | null,
): string {
  const trimmed = override?.trim();
  if (trimmed) return trimmed;
  return PROFILE_ACCENTS[profileId] ?? PROFILE_ACCENTS[1]!;
}

export function headerBgColorForProfile(
  profileId: number,
  override?: string | null,
): string {
  const trimmed = override?.trim();
  if (trimmed) return trimmed;
  return PROFILE_HEADER_BGS[profileId] ?? PROFILE_HEADER_BGS[1]!;
}

export function envSuffix(profileId: number): string {
  return profileId === 1 ? '' : `_${profileId}`;
}

/** Dev Vite port — profile 1 → 4001, profile 2 → 4002 (run both side-by-side). */
export function devRendererPortForProfile(profileId: number): number {
  return 4000 + profileId;
}
