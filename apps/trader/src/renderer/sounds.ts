/**
 * Fill chime — synthesized, no audio asset.
 * Three-note G4→B4→D5 sine in a lower register than the bar-clock marks
 * (orange E5 triangle ping, red G5→C6 triangle). Contour, count, wave, and
 * pitch set are all different so a fill cannot be heard as a 30s/50s mark.
 */

import {
  FILL_CHIME_TONES,
  FILL_CHIME_WAVE,
  fillChimeFreqs,
} from './chimeSpecs';
import { loadFillChimeEnabled } from './fillChimePref';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (audioCtx) return audioCtx;
  try {
    audioCtx = new AudioContext();
    return audioCtx;
  } catch {
    return null;
  }
}

export function playFillSound(): void {
  if (!loadFillChimeEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const run = () => {
    if (ctx.state !== 'running') {
      console.log('[tr-fill-chime] skip — audio context not running', {
        state: ctx.state,
        freqs: fillChimeFreqs(),
        wave: FILL_CHIME_WAVE,
      });
      return;
    }
    const now = ctx.currentTime;
    console.log('[tr-fill-chime] play', {
      wave: FILL_CHIME_WAVE,
      tones: fillChimeFreqs(),
      ctxTime: ctx.currentTime,
    });
    for (const tone of FILL_CHIME_TONES) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = FILL_CHIME_WAVE;
      osc.frequency.value = tone.freq;
      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(tone.peak, now + tone.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + tone.start);
      osc.stop(now + tone.start + tone.duration + 0.02);
    }
  };

  if (ctx.state === 'suspended') {
    void ctx.resume().then(run);
    return;
  }
  run();
}
