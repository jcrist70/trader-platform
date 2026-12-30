/** Playbooks to start from (0.33.0). */
export const WALK_BACK = `# BB Fade + Walk, as a playbook: the same trades as the built-in
bands 10 1.5
turn round

setup first touch, long
  1 close at or below lower band
  only if last trade was not long and not setup walk back is past 2
  exit if high at or above middle
  mirrored

setup walk back, long
  1 touch lower band
  2 turn at middle from below
  3 walk lower band for 3 candles
  back to 1 if close above middle or holding long
  start over if touch upper band
  exit if high at or above middle
  mirrored
`;
export const WALK_THEN_FADE = `# Hits the upper band and walks it, comes back to the middle and bounces, again and again,
# until it goes flat. Then: back through the middle, towards the lower band?
bands 20 2
flat at 15:55

setup walk then fade, short
  1 touch upper band
  2 hold above ema 9 for 3 candles
  3 bounce at middle from above by 0.5 atr
  repeat 2 to 3, at least 2 times
  4 plateau for 6 candles by 1 atr
  5 close below ema 9, within 10 candles
  start over if close below middle, before stage 5
  stop pattern high + 0.02
  exit if touch lower band
  expect touch lower band within 30 candles
`;
export const EMPTY = `bands 20 2
flat at 15:55

setup my setup, long
  1 touch lower band
  2 close above ema 9, within 10 candles
  stop pattern low - 0.02
  exit if touch upper band
  expect touch upper band within 30 candles
`;
export const EXAMPLES = [
  { id: "walk-then-fade", label: "Walk, bounces, plateau, fade", text: WALK_THEN_FADE },
  { id: "walk-back", label: "BB Fade + Walk", text: WALK_BACK },
  { id: "empty", label: "A short one to start from", text: EMPTY },
];
