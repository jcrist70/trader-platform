import type { ProtectiveLegRequest, ProtectivePriceMode, Side } from "@tt/shared";

/**
 * Resolve absolute stop / take-profit prices from elective UI config.
 *
 * Delta mode is priced off the entry LIMIT at submit (historic path matches
 * TRADER/Alpaca: absolute prices at submit; true fill±delta is not a native field).
 *
 * LONG stop is below entry; SHORT stop is above. TP is the opposite.
 */

export function formatProtectivePrice(price: number): string {
  return price >= 1 ? price.toFixed(2) : price.toFixed(4);
}

export function resolveProtectiveAbsolutePrice(params: {
  side: Side;
  kind: "stop" | "takeProfit";
  entryLimit: number;
  mode: ProtectivePriceMode;
  value: number;
}): number {
  const { side, kind, entryLimit, mode, value } = params;
  if (!(entryLimit > 0) || !Number.isFinite(entryLimit)) {
    throw new Error("Protective target requires a valid entry limit");
  }
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new Error(`Protective ${kind} value must be a positive number`);
  }

  if (mode === "absolute") {
    return Number(formatProtectivePrice(value));
  }

  if (kind === "stop") {
    const raw = side === "long" ? entryLimit - value : entryLimit + value;
    if (!(raw > 0)) {
      throw new Error(
        `Stop delta ${value} from entry ${entryLimit} yields non-positive stop`,
      );
    }
    return Number(formatProtectivePrice(raw));
  }

  const raw = side === "long" ? entryLimit + value : entryLimit - value;
  if (!(raw > 0)) {
    throw new Error(
      `Take-profit delta ${value} from entry ${entryLimit} yields non-positive target`,
    );
  }
  return Number(formatProtectivePrice(raw));
}

export function inferPostFillExitKind(params: {
  side: Side;
  price: number;
  bid: number;
  ask: number;
}): "stop" | "takeProfit" {
  const { side, price, bid, ask } = params;
  if (!(price > 0) || !Number.isFinite(price)) {
    throw new Error("Exit price must be a positive number");
  }
  if (!(bid > 0) || !(ask > 0) || !Number.isFinite(bid) || !Number.isFinite(ask)) {
    throw new Error("Exit price requires a live bid/ask");
  }
  if (side === "long") {
    // Sell: at or below the bid is already through / a stop; above the bid is a target.
    return price <= bid + 1e-9 ? "stop" : "takeProfit";
  }
  // Cover: at or above the ask is a stop; below the ask is a target.
  return price >= ask - 1e-9 ? "stop" : "takeProfit";
}

export function validateProtectiveLegs(params: {
  side: Side;
  entryLimit: number;
  stopLoss: ProtectiveLegRequest;
  takeProfit: ProtectiveLegRequest;
}): {
  orderClass: "bracket" | "oto";
  stopPrice: number | null;
  takeProfitLimit: number | null;
} {
  const { side, entryLimit, stopLoss, takeProfit } = params;
  if (!stopLoss.enabled && !takeProfit.enabled) {
    throw new Error("Protective path requires stop loss and/or take profit enabled");
  }

  const stopPrice = stopLoss.enabled
    ? resolveProtectiveAbsolutePrice({
        side,
        kind: "stop",
        entryLimit,
        mode: stopLoss.mode,
        value: stopLoss.value,
      })
    : null;
  const takeProfitLimit = takeProfit.enabled
    ? resolveProtectiveAbsolutePrice({
        side,
        kind: "takeProfit",
        entryLimit,
        mode: takeProfit.mode,
        value: takeProfit.value,
      })
    : null;

  if (stopPrice != null && takeProfitLimit != null) {
    if (side === "long" && !(takeProfitLimit > stopPrice)) {
      throw new Error(
        `LONG bracket requires take-profit (${takeProfitLimit}) > stop (${stopPrice})`,
      );
    }
    if (side === "short" && !(takeProfitLimit < stopPrice)) {
      throw new Error(
        `SHORT bracket requires take-profit (${takeProfitLimit}) < stop (${stopPrice})`,
      );
    }
  }

  if (stopPrice != null) {
    if (side === "long" && !(stopPrice <= entryLimit - 0.01)) {
      throw new Error(
        `LONG stop (${stopPrice}) must be at least $0.01 below entry limit (${entryLimit})`,
      );
    }
    if (side === "short" && !(stopPrice >= entryLimit + 0.01)) {
      throw new Error(
        `SHORT stop (${stopPrice}) must be at least $0.01 above entry limit (${entryLimit})`,
      );
    }
  }

  const orderClass = stopLoss.enabled && takeProfit.enabled ? "bracket" : "oto";

  return { orderClass, stopPrice, takeProfitLimit };
}

export interface StopMarketFill {
  fill: number;
  overshoot: number;
  extraWalk: number;
  touch: number;
}

/**
 * Stop is a trigger, not a guaranteed price (stop → market).
 *
 * Calm tick-through (overshoot ≤ 1 tick): fill at the exit-side touch (bid long / ask short).
 * Jump through the stop: fill at the gapped touch PLUS a book-walk of 25% of the
 * overshoot, capped by the quote's own spread. Never invents a price wider than
 * the quoted book; never fills better than the stop.
 */
export function resolveStopMarketFill(params: {
  side: Side;
  stopPrice: number;
  bid: number;
  ask: number;
  spread?: number;
}): StopMarketFill {
  const { side, stopPrice, bid, ask, spread } = params;
  const tick = stopPrice >= 1 ? 0.01 : 0.0001;
  const touch = side === "long" ? bid : ask;
  if (!(touch > 0) || !Number.isFinite(touch)) {
    throw new Error("Stop fill requires a valid exit-side touch");
  }
  const overshoot = side === "long" ? stopPrice - touch : touch - stopPrice;
  const os = Math.max(0, overshoot);

  let fill = touch;
  let extraWalk = 0;
  if (os > tick + 1e-9) {
    const bookWidth =
      spread != null && Number.isFinite(spread) && spread > 0 ? spread : tick;
    extraWalk = Math.min(bookWidth, Math.max(tick, os * 0.25));
    fill = side === "long" ? fill - extraWalk : fill + extraWalk;
  }
  if (!(fill > 0) || !Number.isFinite(fill)) {
    throw new Error(`Stop fill yielded non-positive price ${fill}`);
  }
  return {
    fill: Number(formatProtectivePrice(fill)),
    overshoot: Number(formatProtectivePrice(os)),
    extraWalk: Number(formatProtectivePrice(extraWalk)),
    touch: Number(formatProtectivePrice(touch)),
  };
}
