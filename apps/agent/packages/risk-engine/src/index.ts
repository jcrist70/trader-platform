/** @ta/risk-engine — deterministic pre-trade gate (N0/N6). Reject+log in HIST/BT/PAPER; sign in LIVE (later). */

import type { OrderIntent, RiskDecision, RiskMandate, Side } from "@ta/shared";

export type RiskGateInput = {
  intent: OrderIntent;
  mandate: RiskMandate;
  /** Current open position qty for symbol (signed: long +, short −) */
  positionQty: number;
  /** Absolute max shares allowed after this intent */
  maxPositionShares: number;
  quoteAgeMs?: number;
  stalenessMs?: number;
  ordersThisMinute?: number;
  maxOrdersPerMin?: number;
};

export class RiskEngine {
  constructor(private mandate: RiskMandate) {}

  getMandate(): RiskMandate {
    return this.mandate;
  }

  setMandate(mandate: RiskMandate): void {
    this.mandate = mandate;
  }

  /**
   * Fail-closed: any failed check ⇒ rejected (never signed).
   * HIST/BT/PAPER: caller journals reject and skips submit.
   */
  evaluate(input: RiskGateInput): RiskDecision {
    const { intent } = input;
    const m = input.mandate;

    if (!m.instruments.includes(intent.symbol) && m.instruments.length > 0) {
      return reject(intent, `instrument ${intent.symbol} not in mandate allowlist`);
    }

    if (intent.qty <= 0 || !Number.isFinite(intent.qty)) {
      return reject(intent, "qty must be positive finite");
    }

    // Getting out only lowers the risk: no limit of size, age or pace may hold it back (platform 0.28.0, as the order
    // engine does since 0.6.1). Before, a position larger than one order could never be closed.
    if (intent.action === "flatten" || intent.action === "exit") {
      return { ok: true, intent, signed: false, reason: "approved (closing)", atMs: Date.now() };
    }

    if (intent.qty > m.maxOrderQty) {
      return reject(intent, `qty ${intent.qty} > mandate.maxOrderQty ${m.maxOrderQty}`);
    }

    const projected = projectPosition(input.positionQty, intent);
    if (Math.abs(projected) > input.maxPositionShares) {
      return reject(
        intent,
        `projected |pos| ${Math.abs(projected)} > maxPositionShares ${input.maxPositionShares}`,
      );
    }
    if (Math.abs(projected) > m.maxPositionShares) {
      return reject(
        intent,
        `projected |pos| ${Math.abs(projected)} > mandate.maxPositionShares ${m.maxPositionShares}`,
      );
    }

    const staleLimit = input.stalenessMs ?? 2000;
    if (input.quoteAgeMs != null && input.quoteAgeMs > staleLimit) {
      return reject(intent, `quote stale ${input.quoteAgeMs}ms > ${staleLimit}ms`);
    }

    const maxRate = input.maxOrdersPerMin ?? 30;
    if (input.ordersThisMinute != null && input.ordersThisMinute >= maxRate) {
      return reject(intent, `throttle: ${input.ordersThisMinute} orders this minute >= ${maxRate}`);
    }

    return {
      ok: true,
      intent,
      signed: false,
      reason: "approved (HIST/BT — unsigned; LIVE signing deferred to P3)",
      atMs: Date.now(),
    };
  }
}

function projectPosition(pos: number, intent: OrderIntent): number {
  const signed =
    intent.side === "long" ? intent.qty : -intent.qty;
  switch (intent.action) {
    case "enter":
    case "add":
      return pos + signed;
    case "reduce":
      return pos - Math.sign(pos || signed) * Math.abs(intent.qty);
    case "exit":
    case "flatten":
      return 0;
    default:
      return pos;
  }
}

function reject(intent: OrderIntent, reason: string): RiskDecision {
  return {
    ok: false,
    intent,
    signed: false,
    reason,
    atMs: Date.now(),
  };
}

export type { Side };
