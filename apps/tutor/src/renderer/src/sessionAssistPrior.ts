/**
 * Measured RGTI prior — 56 RTH sessions, Alpaca SIP 1m, ~43k bars,
 * 1 Jun 2026 – 20 Aug 2026. Not a mock. Other symbols are unlabeled by this table.
 *
 * Fail = bounce within 0.3% of the level after being ≥0.4% away, then does not
 * hold a close through it. Δpp is signed: + adds to P(next fail), − detracts.
 */
export const RECLAIM_PRIOR_SOURCE = {
  symbol: "RGTI",
  nSessions: 56,
  barCount: 43_148,
  window: "2026-06-01..2026-08-20",
  feed: "Alpaca SIP 1m",
} as const;

export type ReclaimLevelId = "open" | "ovnVwap" | "ema100";

export type ReclaimPriorRow = {
  id: ReclaimLevelId;
  label: string;
  nSessionsWithAttempt: number;
  nFail1: number;
  /** P(fail) on 1st / 2nd / 3rd test, percent 0–100 */
  nextFailPct: [number, number, number];
  /** Δpp into the 2nd test (after fail #1) and into the 3rd (after fail #2) */
  deltaPp: [number, number];
  neverRetestPct: number;
  neverRetestK: number;
  neverRetestN: number;
  baseN: [number, number];
  after1N: [number, number];
  after2N: [number, number];
};

export const RECLAIM_PRIOR: Record<ReclaimLevelId, ReclaimPriorRow> = {
  open: {
    id: "open",
    label: "09:30 open",
    nSessionsWithAttempt: 44,
    nFail1: 28,
    nextFailPct: [63.6, 73.7, 77.8],
    deltaPp: [10.0, 4.1],
    neverRetestPct: 32.1,
    neverRetestK: 9,
    neverRetestN: 28,
    baseN: [28, 44],
    after1N: [14, 19],
    after2N: [7, 9],
  },
  ovnVwap: {
    id: "ovnVwap",
    label: "overnight VWAP",
    nSessionsWithAttempt: 40,
    nFail1: 23,
    nextFailPct: [57.5, 82.4, 70.0],
    deltaPp: [24.9, -12.4],
    neverRetestPct: 26.1,
    neverRetestK: 6,
    neverRetestN: 23,
    baseN: [23, 40],
    after1N: [14, 17],
    after2N: [7, 10],
  },
  ema100: {
    id: "ema100",
    label: "EMA100",
    nSessionsWithAttempt: 39,
    nFail1: 20,
    nextFailPct: [51.3, 87.5, 80.0],
    deltaPp: [36.2, -7.5],
    neverRetestPct: 20.0,
    neverRetestK: 4,
    neverRetestN: 20,
    baseN: [20, 39],
    after1N: [14, 16],
    after2N: [8, 10],
  },
};

/** P(next 30m OTF continue) given k already consecutive. n too small past k=5 to treat as a point estimate. */
export const OTF_PRIOR: Array<{ k: number; pNextPct: number; n: number }> = [
  { k: 0, pNextPct: 51.2, n: 322 },
  { k: 1, pNextPct: 62.1, n: 153 },
  { k: 2, pNextPct: 59.6, n: 89 },
  { k: 3, pNextPct: 61.2, n: 49 },
  { k: 4, pNextPct: 57.1, n: 28 },
  { k: 5, pNextPct: 46.7, n: 15 },
];

/**
 * Remaining extra % extension (in session direction) while still on the open's
 * side, from other RGTI sessions. Historic replay must use this table — never
 * today's leftover low/high.
 */
export const REMAINING_PRIOR: Array<{
  etMinutes: number;
  hm: string;
  n: number;
  p25: number;
  p50: number;
  p75: number;
}> = [
  { etMinutes: 575, hm: "09:35", n: 43, p25: 1.4, p50: 3.3, p75: 5.2 },
  { etMinutes: 600, hm: "10:00", n: 47, p25: 1.0, p50: 2.3, p75: 4.0 },
  { etMinutes: 630, hm: "10:30", n: 44, p25: 0.7, p50: 1.7, p75: 4.4 },
  { etMinutes: 660, hm: "11:00", n: 40, p25: 1.1, p50: 2.3, p75: 4.0 },
  { etMinutes: 710, hm: "11:50", n: 45, p25: 1.1, p50: 2.1, p75: 3.4 },
];

export type ReclaimOddsLookup = {
  failCount: number;
  nextFailPct: number;
  deltaPp: number | null;
  neverRetestPct: number | null;
  nLabel: string;
  row: ReclaimPriorRow;
};

/**
 * failCount = confirmed failed reclaims already in hand.
 * 0 → base rate (first test). 1 → after fail #1. ≥2 → after fail #2 row (small n; not invented past that).
 */
export function lookupReclaimOdds(id: ReclaimLevelId, failCount: number): ReclaimOddsLookup {
  const row = RECLAIM_PRIOR[id];
  const k = Math.max(0, Math.floor(failCount));
  if (k <= 0) {
    return {
      failCount: 0,
      nextFailPct: row.nextFailPct[0],
      deltaPp: null,
      neverRetestPct: null,
      nLabel: `${row.baseN[0]}/${row.baseN[1]}`,
      row,
    };
  }
  if (k === 1) {
    return {
      failCount: 1,
      nextFailPct: row.nextFailPct[1],
      deltaPp: row.deltaPp[0],
      neverRetestPct: row.neverRetestPct,
      nLabel: `${row.after1N[0]}/${row.after1N[1]}`,
      row,
    };
  }
  return {
    failCount: k,
    nextFailPct: row.nextFailPct[2],
    deltaPp: row.deltaPp[1],
    neverRetestPct: row.neverRetestPct,
    nLabel: `${row.after2N[0]}/${row.after2N[1]}`,
    row,
  };
}

export function lookupOtfContinue(k: number): { pNextPct: number; n: number; k: number; thin: boolean } {
  const idx = Math.min(OTF_PRIOR.length - 1, Math.max(0, Math.floor(k)));
  const row = OTF_PRIOR[idx]!;
  return { pNextPct: row.pNextPct, n: row.n, k: idx, thin: idx >= 5 };
}

export function lookupRemaining(etMinutes: number): (typeof REMAINING_PRIOR)[number] | null {
  let hit: (typeof REMAINING_PRIOR)[number] | null = null;
  for (const row of REMAINING_PRIOR) {
    if (etMinutes >= row.etMinutes) hit = row;
  }
  return hit;
}

/**
 * 1m 5-bar lower-high continuation was measured ~49–51% (n=847) on this same
 * window. That is a coin flip and is not displayed on fail lines.
 *
 * Valuable object (scripts/measure-pb-hold.mjs, SIP 1m, same detector as
 * failedPullbackChain): P(this fail extreme is closed through before RTH end).
 * 76/102 taken. Wilson hold 18–35%. Median 8 minutes to the taking close.
 * Leftover trend extension from the fail price: p50 +3.23%.
 */
export const PB_HOLD_PRIOR = {
  symbol: "RGTI",
  window: "2026-06-01..2026-08-20",
  nSessions: 57,
  nSessionsWithOpenFail: 45,
  n: 102,
  takenPct: 74.5,
  holdPct: 25.5,
  takenWithin30Pct: 59.8,
  minsToTakenP50: 8,
  extraExtP50: 3.23,
  extraExtP25: 1.46,
  extraExtP75: 5.81,
} as const;

export type PbHoldOdds = {
  takenPct: number;
  holdPct: number;
  n: number;
  minsToTakenP50: number;
  extraExtP50: number;
  takenWithin30Pct: number;
  label: string;
};

export function lookupPbHold(): PbHoldOdds {
  const takenShown = Math.round(PB_HOLD_PRIOR.takenPct);
  return {
    takenPct: PB_HOLD_PRIOR.takenPct,
    holdPct: PB_HOLD_PRIOR.holdPct,
    n: PB_HOLD_PRIOR.n,
    minsToTakenP50: PB_HOLD_PRIOR.minsToTakenP50,
    extraExtP50: PB_HOLD_PRIOR.extraExtP50,
    takenWithin30Pct: PB_HOLD_PRIOR.takenWithin30Pct,
    label: `${takenShown}% taken`,
  };
}

export function formatPbHoldPriorLine(): string {
  const p = PB_HOLD_PRIOR;
  return `${Math.round(p.takenPct)}% taken before close · ${Math.round(p.takenWithin30Pct)}% within 30m · med ${p.minsToTakenP50}m · leftover p50 +${p.extraExtP50.toFixed(1)}% n=${p.n}`;
}
