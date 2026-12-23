/**
 * Bar-clock mark chime — synthesized, no audio asset.
 * Ascending (orange: single E5 ping; red: G5→C6), triangle wave, own
 * AudioContext — distinct from the fill 3-note G4→B4→D5 sine in sounds.ts.
 * Browsers block until a user gesture — unlock on Long/Short, Chime, or first click.
 */

import type { BarAlertColor } from './barClockAlertModel';
import { BAR_CLOCK_CHIME_WAVE, barClockChimeTones } from './chimeSpecs';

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

export function unlockBarClockChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') void ctx.resume();
}

export function playBarClockChime(color: BarAlertColor, delaySec = 0): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const run = () => {
    if (ctx.state !== 'running') {
      console.log('[tr-bar-chime] skip — audio context not running', {
        color,
        delaySec,
        state: ctx.state,
      });
      return;
    }
    const now = ctx.currentTime + Math.max(0, delaySec);
    const tones = barClockChimeTones(color);
    console.log('[tr-bar-chime] play', {
      color,
      delaySec,
      wave: BAR_CLOCK_CHIME_WAVE,
      tones: tones.map((t) => t.freq),
      ctxTime: ctx.currentTime,
    });
    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = BAR_CLOCK_CHIME_WAVE;
      osc.frequency.value = tone.freq;
      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(tone.peak, now + tone.start + 0.012);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + tone.start + tone.duration,
      );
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

/** Play each mark in elapsed order, staggered so orange and red stay distinct. */
export function playBarClockChimes(colors: BarAlertColor[]): void {
  colors.forEach((color, i) => {
    playBarClockChime(color, i * 0.18);
  });
}
