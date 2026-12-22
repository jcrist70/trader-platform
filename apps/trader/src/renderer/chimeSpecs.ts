export type BarChimeColor = 'orange' | 'red';

export const BAR_CLOCK_CHIME_WAVE = 'triangle' as const;
export const FILL_CHIME_WAVE = 'sine' as const;

export type ChimeTone = {
  freq: number;
  start: number;
  duration: number;
  peak: number;
};

/** Orange: E5 ping. Red: G5→C6. Triangle — not the fill sine arpeggio. */
export function barClockChimeTones(color: BarChimeColor): ChimeTone[] {
  if (color === 'red') {
    return [
      { freq: 783.99, start: 0, duration: 0.09, peak: 0.12 },
      { freq: 1046.5, start: 0.09, duration: 0.16, peak: 0.13 },
    ];
  }
  return [{ freq: 659.25, start: 0, duration: 0.11, peak: 0.11 }];
}

export function barClockChimeFreqs(color: BarChimeColor): number[] {
  return barClockChimeTones(color).map((t) => t.freq);
}

/** G4→B4→D5 sine — disjoint from bar-clock 659.25 / 783.99 / 1046.5. */
export const FILL_CHIME_TONES: readonly ChimeTone[] = [
  { freq: 392.0, start: 0, duration: 0.09, peak: 0.14 },
  { freq: 493.88, start: 0.1, duration: 0.09, peak: 0.14 },
  { freq: 587.33, start: 0.2, duration: 0.22, peak: 0.16 },
];

export function fillChimeFreqs(): number[] {
  return FILL_CHIME_TONES.map((t) => t.freq);
}

/** Fixed width so "09s left" → "10s left" does not shove neighboring controls. */
export function formatAlertLeftHint(sec: number): string {
  return `${String(Math.max(0, Math.floor(sec))).padStart(2, '0')}s left`;
}
