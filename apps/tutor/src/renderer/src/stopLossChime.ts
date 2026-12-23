/**
 * Stop-loss chime — synthesized, no audio asset.
 * Descending two-tone so it is distinct from a fill/target chime.
 * Browsers block audio until a user gesture; unlock on FIRE click.
 */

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

export function unlockStopLossChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") void ctx.resume();
}

export function playStopLossChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const run = () => {
    if (ctx.state !== "running") return;
    const now = ctx.currentTime;
    const tones = [
      { freq: 784, start: 0, duration: 0.12 },
      { freq: 523.25, start: 0.11, duration: 0.22 },
    ];
    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = tone.freq;
      gain.gain.setValueAtTime(0.0001, now + tone.start);
      gain.gain.exponentialRampToValueAtTime(0.14, now + tone.start + 0.015);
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
