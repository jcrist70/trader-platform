const FILL_CHIME_ENABLED_KEY = 'tr.fillChimeEnabled.v1';

/** Default on — operator can disable fill chime from the chart HUD. */
export function loadFillChimeEnabled(): boolean {
  try {
    return localStorage.getItem(FILL_CHIME_ENABLED_KEY) !== '0';
  } catch {
    return true;
  }
}

export function saveFillChimeEnabled(enabled: boolean): void {
  localStorage.setItem(FILL_CHIME_ENABLED_KEY, enabled ? '1' : '0');
}
