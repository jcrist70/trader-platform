/**
 * Bar-clock mark chime — synthesized, no audio asset.
 * Ascending (orange: single E5 ping; red: G5→C6) so it cannot be mistaken
 * for the descending stop-loss two-tone in stopLossChime.ts.
 * Own AudioContext; browsers block until a user gesture — unlock on Play/FIRE/Chime On.
 */

import type { BarAlertColor } from "./barClockAlertModel";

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
  if (ctx.state === "suspended") void ctx.resume();
}

type Tone = { freq: number; start: number; duration: number; peak: number };

function tonesFor(color: BarAlertColor): Tone[] {
  if (color === "red") {
    return [
      { freq: 783.99, start: 0, duration: 0.09, peak: 0.12 },
      { freq: 1046.5, start: 0.09, duration: 0.16, peak: 0.13 },
    ];
  }
  return [{ freq: 659.25, start: 0, duration: 0.11, peak: 0.11 }];
}

export function playBarClockChime(color: BarAlertColor, delaySec = 0): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const run = () => {
    if (ctx.state !== "running") {
      console.log("[tt-bar-chime] skip — audio context not running", {
        color,
        delaySec,
        state: ctx.state,
      });
      return;
    }
    const now = ctx.currentTime + Math.max(0, delaySec);
    const tones = tonesFor(color);
    console.log("[tt-bar-chime] play", {
      color,
      delaySec,
      tones: tones.map((t) => t.freq),
      ctxTime: ctx.currentTime,
    });
    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = tone.freq;
      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(tone.peak, now + tone.start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + tone.start);
      osc.stop(now + tone.start + tone.duration + 0.02);
    }
  };

  if (ctx.state === "suspended") {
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
