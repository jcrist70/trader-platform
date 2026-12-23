import type {
  ProtectiveLegRequest,
  ProtectivePriceMode,
  Side,
} from '../../shared/types';
import { formatLimitPrice } from '../broker/rest';

/**
 * Resolve absolute Alpaca stop / take-profit prices from elective UI config.
 *
 * Delta mode is priced off the entry LIMIT at submit (Alpaca requires absolute
 * prices on the POST; true fill±delta is not a native field).
 *
 * LONG stop is below entry; SHORT stop is above. TP is the opposite.
 */
export function resolveProtectiveAbsolutePrice(params: {
  side: Side;
  kind: 'stop' | 'takeProfit';
  entryLimit: number;
  mode: ProtectivePriceMode;
  value: number;
}): number {
  const { side, kind, entryLimit, mode, value } = params;
  if (!(entryLimit > 0) || !Number.isFinite(entryLimit)) {
    throw new Error('Protective target requires a valid entry limit');
  }
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new Error(`Protective ${kind} value must be a positive number`);
  }

  if (mode === 'absolute') {
    return Number(formatLimitPrice(value));
  }

  // delta from entry limit
  if (kind === 'stop') {
    const raw = side === 'long' ? entryLimit - value : entryLimit + value;
    if (!(raw > 0)) {
      throw new Error(
        `Stop delta ${value} from entry ${entryLimit} yields non-positive stop`,
      );
    }
    return Number(formatLimitPrice(raw));
  }

  const raw = side === 'long' ? entryLimit + value : entryLimit - value;
  if (!(raw > 0)) {
    throw new Error(
      `Take-profit delta ${value} from entry ${entryLimit} yields non-positive target`,
    );
  }
  return Number(formatLimitPrice(raw));
}

/**
 * Kind for a post-fill single exit price. Uses the live quote, not fill±delta,
 * so a long that has run can still arm a get-out above the entry.
 */
export function inferPostFillExitKind(params: {
  side: Side;
  price: number;
  bid: number;
  ask: number;
}): 'stop' | 'takeProfit' {
  const { side, price, bid, ask } = params;
  if (!(price > 0) || !Number.isFinite(price)) {
    throw new Error('Exit price must be a positive number');
  }
  if (!(bid > 0) || !(ask > 0) || !Number.isFinite(bid) || !Number.isFinite(ask)) {
    throw new Error('Exit price requires a live bid/ask');
  }
  if (side === 'long') {
    return price <= bid + 1e-9 ? 'stop' : 'takeProfit';
  }
  return price >= ask - 1e-9 ? 'stop' : 'takeProfit';
}

export function validateProtectiveLegs(params: {
  side: Side;
  entryLimit: number;
  stopLoss: ProtectiveLegRequest;
  takeProfit: ProtectiveLegRequest;
}): {
  orderClass: 'bracket' | 'oto';
  stopPrice: number | null;
  takeProfitLimit: number | null;
} {
  const { side, entryLimit, stopLoss, takeProfit } = params;
  if (!stopLoss.enabled && !takeProfit.enabled) {
    throw new Error('Protective path requires stop loss and/or take profit enabled');
  }

  const stopPrice = stopLoss.enabled
    ? resolveProtectiveAbsolutePrice({
        side,
        kind: 'stop',
        entryLimit,
        mode: stopLoss.mode,
        value: stopLoss.value,
      })
    : null;
  const takeProfitLimit = takeProfit.enabled
    ? resolveProtectiveAbsolutePrice({
        side,
        kind: 'takeProfit',
        entryLimit,
        mode: takeProfit.mode,
        value: takeProfit.value,
      })
    : null;

  if (stopPrice != null && takeProfitLimit != null) {
    // Alpaca: TP must be above stop for buy (long), below for sell (short).
    if (side === 'long' && !(takeProfitLimit > stopPrice)) {
      throw new Error(
        `LONG bracket requires take-profit (${takeProfitLimit}) > stop (${stopPrice})`,
      );
    }
    if (side === 'short' && !(takeProfitLimit < stopPrice)) {
      throw new Error(
        `SHORT bracket requires take-profit (${takeProfitLimit}) < stop (${stopPrice})`,
      );
    }
  }

  if (stopPrice != null) {
    // Alpaca: stop must be at least $0.01 adverse of entry limit.
    if (side === 'long' && !(stopPrice <= entryLimit - 0.01)) {
      throw new Error(
        `LONG stop (${stopPrice}) must be at least $0.01 below entry limit (${entryLimit})`,
      );
    }
    if (side === 'short' && !(stopPrice >= entryLimit + 0.01)) {
      throw new Error(
        `SHORT stop (${stopPrice}) must be at least $0.01 above entry limit (${entryLimit})`,
      );
    }
  }

  const orderClass =
    stopLoss.enabled && takeProfit.enabled ? 'bracket' : 'oto';

  console.log('[bracketTargets] resolved', {
    side,
    entryLimit,
    orderClass,
    stopEnabled: stopLoss.enabled,
    stopMode: stopLoss.mode,
    stopValue: stopLoss.value,
    stopPrice,
    tpEnabled: takeProfit.enabled,
    tpMode: takeProfit.mode,
    tpValue: takeProfit.value,
    takeProfitLimit,
  });

  return { orderClass, stopPrice, takeProfitLimit };
}
