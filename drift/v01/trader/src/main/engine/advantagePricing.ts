import { tickSizeFor } from './tolerance';
import type { OrderRequest, Side } from '../../shared/types';

/** Rest one tick away from touch for price improvement; fall back to touch. */
export function advantageLimitsForEntry(
  side: Side,
  touch: number,
): { improved: number; fallback: number; tick: number } {
  const tick = tickSizeFor(touch);
  return side === 'long'
    ? { improved: touch - tick, fallback: touch, tick }
    : { improved: touch + tick, fallback: touch, tick };
}

/** Sell higher / cover lower than the live mark when resting for improvement. */
export function advantageLimitsForExit(
  rowSide: Side,
  touch: number,
): { improved: number; fallback: number; tick: number } {
  const tick = tickSizeFor(touch);
  return rowSide === 'long'
    ? { improved: touch + tick, fallback: touch, tick }
    : { improved: touch - tick, fallback: touch, tick };
}

export function normalizeAdvantageTimeoutMs(raw: number | undefined): number {
  const n = Number(raw ?? 250);
  if (!Number.isFinite(n)) return 250;
  return Math.max(0, Math.min(5_000, Math.round(n)));
}

export type AdvantageApplyResult =
  | {
      ok: true;
      submitLimit: number;
      fallbackLimit: number;
      timeoutMs: number;
      active: boolean;
    }
  | { ok: false; error: string };

/** Resolve first-submit limit when 1¢ advantage is enabled on an entry. */
export function applyAdvantageToEntryLimit(params: {
  req: OrderRequest;
  side: Side;
  touchLimit: number;
}): AdvantageApplyResult {
  const { req, side, touchLimit } = params;
  if (!req.advantageEntry) {
    return {
      ok: true,
      submitLimit: touchLimit,
      fallbackLimit: touchLimit,
      timeoutMs: 0,
      active: false,
    };
  }
  if (!req.allowPartialFill) {
    return {
      ok: false,
      error: '1¢ advantage requires Allow partial fill (day TIF) — Full only cannot rest then fall back',
    };
  }
  const timeoutMs = normalizeAdvantageTimeoutMs(req.advantageTimeoutMs);
  const { improved, fallback } = advantageLimitsForEntry(side, touchLimit);
  if (timeoutMs <= 0) {
    return {
      ok: true,
      submitLimit: touchLimit,
      fallbackLimit: touchLimit,
      timeoutMs: 0,
      active: false,
    };
  }
  return {
    ok: true,
    submitLimit: improved,
    fallbackLimit: fallback,
    timeoutMs,
    active: true,
  };
}

export interface AdvantageExitApplyResult {
  submitLimit: number;
  fallbackLimit: number;
  timeoutMs: number;
  active: boolean;
}

export function applyAdvantageToExitLimit(params: {
  rowSide: Side;
  touch: number;
  advantageEntry: boolean;
  advantageTimeoutMs?: number;
}): AdvantageExitApplyResult {
  const { rowSide, touch, advantageEntry, advantageTimeoutMs } = params;
  if (!advantageEntry) {
    return {
      submitLimit: touch,
      fallbackLimit: touch,
      timeoutMs: 0,
      active: false,
    };
  }
  const timeoutMs = normalizeAdvantageTimeoutMs(advantageTimeoutMs);
  const { improved, fallback } = advantageLimitsForExit(rowSide, touch);
  if (timeoutMs <= 0) {
    return {
      submitLimit: touch,
      fallbackLimit: touch,
      timeoutMs: 0,
      active: false,
    };
  }
  return {
    submitLimit: improved,
    fallbackLimit: fallback,
    timeoutMs,
    active: true,
  };
}
