/** TradingView-style: Option/Alt + Shift + H/V (use `code` — Option remaps `key`). */
export function isOptionShiftLetter(
  e: { altKey?: boolean; shiftKey?: boolean; code?: string; altHeld?: boolean },
  code: 'KeyH' | 'KeyV',
): boolean {
  const option = Boolean(e.altKey) || Boolean(e.altHeld);
  return option && Boolean(e.shiftKey) && e.code === code;
}

export function isHorizLineHotkey(e: {
  altKey?: boolean;
  shiftKey?: boolean;
  code?: string;
  altHeld?: boolean;
}): boolean {
  return isOptionShiftLetter(e, 'KeyH');
}

export function isVertLineHotkey(e: {
  altKey?: boolean;
  shiftKey?: boolean;
  code?: string;
  altHeld?: boolean;
}): boolean {
  return isOptionShiftLetter(e, 'KeyV');
}
