import type { ChartBar } from "../../shared/types";
import { computeEma } from "./chartOverlays";
import {
  etMinutesOfUnixSec,
  isRthMinute,
  rthOpenSecForUnixSec,
  RTH_OPEN_MIN,
} from "./rthClock";
import {
  lookupOtfContinue,
  lookupPbHold,
  lookupReclaimOdds,
  lookupRemaining,
  RECLAIM_PRIOR_SOURCE,
  type ReclaimLevelId,
  type ReclaimOddsLookup,
} from "./sessionAssistPrior";

/** Same thresholds as the RGTI 56-session calibration. */
export const AWAY_PCT = 0.004;
export const NEAR_PCT = 0.003;
const ATTEMPT_DEBOUNCE_BARS = 5;
const RTH_CLOSE_MIN = 16 * 60;
const DIR_BAR_MIN = 9 * 60 + 45;

export {
  etMinutesOfUnixSec,
  isRthMinute,
  rthOpenSecForUnixSec,
  RTH_OPEN_MIN,
} from "./rthClock";

export type SessionDir = -1 | 0 | 1;

export type ReclaimAttempt = {
  levelId: ReclaimLevelId;
  barIndex: number;
  time: number;
  etMinutes: number;
  extreme: number;
  level: number;
  outcome: "fail" | "success";
};

export type ReclaimLevelState = {
  id: ReclaimLevelId;
  label: string;
  price: number | null;
  failCount: number;
  lastExtreme: number | null;
  lastOutcome: "fail" | "success" | null;
  odds: ReclaimOddsLookup;
  retired: boolean;
};

export type DualVolCompare = {
  method: "lee-ready" | "tick-rule" | "unavailable";
  reason: string | null;
  open: { buyVol: number; sellVol: number; delta: number } | null;
  bounce: { buyVol: number; sellVol: number; delta: number; time: number } | null;
};

export type PullbackFail = {
  n: number;
  time: number;
  etMinutes: number;
  price: number;
  vsPrice: number;
  hm: string;
  label: string;
  live: boolean;
  confirmTime: number;
  takenPct: number;
  holdPct: number;
  extraExtP50: number;
  /** Frozen remaining-extension p50 at this fail's clock (not the pooled 75% take-rate). */
  leftoverP50: number | null;
  minsToTakenP50: number;
  priorN: number;
  realized: "holding" | "taken";
  takenHm: string | null;
};

export type SessionAssistView = {
  ready: boolean;
  reason: string | null;
  signature: string;
  dir: SessionDir;
  rthOpen: number | null;
  ovnVwap: number | null;
  ema100: number | null;
  etMinutes: number | null;
  levels: ReclaimLevelState[];
  lastFailedReclaim: ReclaimAttempt | null;
  pullbackFails: PullbackFail[];
  openRetired: boolean;
  liveMagnet: { price: number; title: string } | null;
  otf: {
    state: "none" | "down" | "up" | "broken";
    k: number;
    trail: number | null;
    pNextPct: number | null;
    n: number | null;
    formingHigh: number | null;
    formingLow: number | null;
    lastCompletedHm: string | null;
    breakNote: string | null;
  };
  remaining: {
    stillOnSide: boolean;
    hm: string;
    p25: number;
    p50: number;
    p75: number;
    n: number;
  } | null;
  dualVol: DualVolCompare;
  invalidation: string;
  invalidationState: "valid" | "invalid" | "pending";
  invalidationWhy: string;
  priorLabel: string;
  priceLines: {
    rthOpen: { price: number; retired: boolean } | null;
    liveMagnet: { price: number; title: string } | null;
    pullbackFails: PullbackFail[];
    otfTrail: { price: number; title: string } | null;
    ovnVwap: { price: number } | null;
    ema100: { price: number } | null;
  };
};

export type AssistLrMinute = {
  time: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  classified: number;
  unclassified: number;
};

export type AssistLrMeta = {
  quotes: number;
  truncated: boolean;
  classified: number;
  unclassified: number;
  error?: string;
};

export type SessionAssistInput = {
  sessionBars: ChartBar[];
  /** Closed RTH bars revealed so far — never pass future bars. */
  revealedRth: ChartBar[];
  lrMinutes?: AssistLrMinute[];
  lrMeta?: AssistLrMeta | null;
  tickFootprints?: Map<number, { buyVol: number; sellVol: number; delta: number }>;
  symbol?: string;
};

export function etHm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function typical(b: ChartBar): number {
  return (b.high + b.low + b.close) / 3;
}

/** Premarket 04:00–09:29 ET typical×volume. Null when no volume — not invented. */
export function overnightVwap(sessionBars: ChartBar[], rthOpenSec: number): number | null {
  let pv = 0;
  let v = 0;
  for (const b of sessionBars) {
    if (b.time >= rthOpenSec) continue;
    const mins = etMinutesOfUnixSec(b.time);
    if (mins < 4 * 60 || mins >= RTH_OPEN_MIN) continue;
    const vol = b.volume ?? 0;
    if (!(vol > 0)) continue;
    pv += typical(b) * vol;
    v += vol;
  }
  return v > 0 ? pv / v : null;
}

/** EMA100 frozen at the 09:30 bar (warmup included). */
export function ema100AtOpen(sessionBars: ChartBar[], rthOpenSec: number): number | null {
  const through = sessionBars.filter((b) => b.time <= rthOpenSec);
  if (!through.length) return null;
  const series = computeEma(through, 100);
  const last = series.at(-1);
  return last && Number.isFinite(last.value) ? last.value : null;
}

export function sessionDirFromBars(rth: ChartBar[]): SessionDir {
  if (!rth.length) return 0;
  const open = rth[0]!.open;
  const at945 = rth.find((b) => etMinutesOfUnixSec(b.time) === DIR_BAR_MIN);
  const close = (at945 ?? rth[rth.length - 1]!).close;
  if (close < open) return -1;
  if (close > open) return 1;
  return 0;
}

function nearLevel(bar: ChartBar, level: number, dir: SessionDir): boolean {
  if (!(level > 0) || dir === 0) return false;
  if (dir < 0) return bar.high + 1e-12 >= level * (1 - NEAR_PCT);
  return bar.low - 1e-12 <= level * (1 + NEAR_PCT);
}

function wasAway(prior: ChartBar[], level: number, dir: SessionDir): boolean {
  if (!(level > 0) || dir === 0 || !prior.length) return false;
  if (dir < 0) return prior.some((b) => b.low <= level * (1 - AWAY_PCT));
  return prior.some((b) => b.high >= level * (1 + AWAY_PCT));
}

/**
 * Bounce-bar fail: after being away, this closed bar tags the level and rejects
 * (closes back on the trend side). Success = close through the level.
 * No 20-minute lookahead — only this bar, which is already closed.
 */
export function reclaimAttemptsOnLevel(
  rth: ChartBar[],
  level: number,
  dir: SessionDir,
  levelId: ReclaimLevelId,
): ReclaimAttempt[] {
  if (!(level > 0) || dir === 0 || rth.length < 2) return [];
  const out: ReclaimAttempt[] = [];
  let lastIdx = -ATTEMPT_DEBOUNCE_BARS;
  for (let i = 1; i < rth.length; i++) {
    const bar = rth[i]!;
    const mins = etMinutesOfUnixSec(bar.time);
    if (mins < RTH_OPEN_MIN + 2 || mins >= RTH_CLOSE_MIN) continue;
    if (i - lastIdx < ATTEMPT_DEBOUNCE_BARS) continue;
    const prior = rth.slice(0, i);
    if (!wasAway(prior, level, dir)) continue;
    if (!nearLevel(bar, level, dir)) continue;
    const through = dir < 0 ? bar.close >= level : bar.close <= level;
    const outcome: "fail" | "success" = through ? "success" : "fail";
    out.push({
      levelId,
      barIndex: i,
      time: bar.time,
      etMinutes: mins,
      extreme: dir < 0 ? bar.high : bar.low,
      level,
      outcome,
    });
    lastIdx = i;
  }
  return out;
}

/** 5-bar swing high/low, confirmed 2 closed bars later — no lookahead. */
export function isConfirmedPivotHigh(rth: ChartBar[], i: number): boolean {
  if (i < 2 || i + 2 >= rth.length) return false;
  const h = rth[i]!.high;
  return (
    h >= rth[i - 1]!.high &&
    h >= rth[i - 2]!.high &&
    h >= rth[i + 1]!.high &&
    h > rth[i + 2]!.high
  );
}

export function isConfirmedPivotLow(rth: ChartBar[], i: number): boolean {
  if (i < 2 || i + 2 >= rth.length) return false;
  const l = rth[i]!.low;
  return (
    l <= rth[i - 1]!.low &&
    l <= rth[i - 2]!.low &&
    l <= rth[i + 1]!.low &&
    l < rth[i + 2]!.low
  );
}

function applyPbHoldPrior(rth: ChartBar[], dir: SessionDir, fails: PullbackFail[]): void {
  const prior = lookupPbHold();
  for (const f of fails) {
    f.takenPct = prior.takenPct;
    f.holdPct = prior.holdPct;
    f.extraExtP50 = prior.extraExtP50;
    f.leftoverP50 = lookupRemaining(f.etMinutes)?.p50 ?? null;
    f.minsToTakenP50 = prior.minsToTakenP50;
    f.priorN = prior.n;
    const hit = rth.find((b) => {
      if (b.time <= f.confirmTime) return false;
      return dir < 0 ? b.close >= f.price : b.close <= f.price;
    });
    if (hit) {
      f.realized = "taken";
      f.takenHm = etHm(etMinutesOfUnixSec(hit.time));
      f.label = `fail#${f.n} ${f.hm}  TAKEN ${f.takenHm}`;
    } else {
      f.realized = "holding";
      f.takenHm = null;
      f.label =
        f.leftoverP50 != null
          ? `fail#${f.n} ${f.hm}  p50+${f.leftoverP50.toFixed(1)}%`
          : `fail#${f.n} ${f.hm}`;
    }
  }
}

/**
 * After a failed open reclaim, or (if the open never got tagged) the first
 * confirmed 5-bar trend pullback: each later HL/LH that does not take the live
 * fight is a new fail. Not gTw/gBE — 5-bar pivot + 2-bar confirm only.
 * Every fail is kept (no trim) so prior yellow lines stay for performance review.
 */
export type PullbackSeed = {
  time: number;
  barIndex: number;
  extreme: number;
  confirmTime: number;
  kind: "reclaim" | "pullback";
};

/**
 * First 5-bar confirmed pivot against the 09:45 direction after price has
 * already left the open ≥0.4%. Used when the open/VWAP/EMA100 never got a
 * bounce-tag fail — otherwise an up-day that never retests 09:30 paints nothing
 * while pullbacks at 17 handle as failed auctions.
 * Pivot bar must be ≥09:45; confirm is two closed bars later (no lookahead).
 */
export function firstTrendPullbackSeed(
  rth: ChartBar[],
  dir: SessionDir,
  openPx: number,
): PullbackSeed | null {
  if (dir === 0 || !(openPx > 0) || rth.length < 5) return null;
  for (let i = 2; i < rth.length - 2; i++) {
    const mins = etMinutesOfUnixSec(rth[i]!.time);
    if (mins < DIR_BAR_MIN) continue;
    const pivot = dir < 0 ? isConfirmedPivotHigh(rth, i) : isConfirmedPivotLow(rth, i);
    if (!pivot) continue;
    const extreme = dir < 0 ? rth[i]!.high : rth[i]!.low;
    const onSide = dir < 0 ? extreme < openPx : extreme > openPx;
    if (!onSide) continue;
    const prior = rth.slice(0, i);
    const awayOpen =
      dir < 0
        ? prior.some((b) => b.low <= openPx * (1 - AWAY_PCT))
        : prior.some((b) => b.high >= openPx * (1 + AWAY_PCT));
    if (!awayOpen) continue;
    const pullbackExtent =
      dir < 0
        ? prior.some((b) => b.low <= extreme * (1 - AWAY_PCT))
        : prior.some((b) => b.high >= extreme * (1 + AWAY_PCT));
    if (!pullbackExtent) continue;
    return {
      time: rth[i]!.time,
      barIndex: i,
      extreme,
      confirmTime: rth[i + 2]!.time,
      kind: "pullback",
    };
  }
  return null;
}

export function failedPullbackChain(
  rth: ChartBar[],
  dir: SessionDir,
  seed: PullbackSeed | null,
): PullbackFail[] {
  if (dir === 0 || !seed || !(seed.extreme > 0)) return [];
  const seedMins = etMinutesOfUnixSec(seed.time);
  const seedHm = etHm(seedMins);
  const blank = (): Pick<
    PullbackFail,
    | "takenPct"
    | "holdPct"
    | "extraExtP50"
    | "leftoverP50"
    | "minsToTakenP50"
    | "priorN"
    | "realized"
    | "takenHm"
  > => ({
    takenPct: 0,
    holdPct: 0,
    extraExtP50: 0,
    leftoverP50: null,
    minsToTakenP50: 0,
    priorN: 0,
    realized: "holding",
    takenHm: null,
  });
  const out: PullbackFail[] = [
    {
      n: 1,
      time: seed.time,
      etMinutes: seedMins,
      price: seed.extreme,
      vsPrice: seed.extreme,
      hm: seedHm,
      label: `fail#1 ${seedHm}`,
      live: true,
      confirmTime: seed.confirmTime,
      ...blank(),
    },
  ];
  let magnet = seed.extreme;
  let lastIdx = seed.barIndex;
  for (let i = lastIdx + ATTEMPT_DEBOUNCE_BARS; i < rth.length - 2; i++) {
    const pivot = dir < 0 ? isConfirmedPivotHigh(rth, i) : isConfirmedPivotLow(rth, i);
    if (!pivot) continue;
    const extreme = dir < 0 ? rth[i]!.high : rth[i]!.low;
    const lowerHigh = dir < 0 ? extreme < magnet - 1e-9 : extreme > magnet + 1e-9;
    const between = rth.slice(lastIdx + 1, i);
    const away =
      dir < 0
        ? between.some((b) => b.low <= magnet * (1 - AWAY_PCT))
        : between.some((b) => b.high >= magnet * (1 + AWAY_PCT));
    if (!away) continue;
    const bounce = rth.slice(lastIdx, i + 1);
    const tookMagnet =
      dir < 0 ? bounce.some((b) => b.close >= magnet) : bounce.some((b) => b.close <= magnet);
    if (tookMagnet && dir < 0) continue;
    if (!tookMagnet && !lowerHigh) continue;
    const mins = etMinutesOfUnixSec(rth[i]!.time);
    const hm = etHm(mins);
    const n = out.length + 1;
    for (const prev of out) prev.live = false;
    out.push({
      n,
      time: rth[i]!.time,
      etMinutes: mins,
      price: extreme,
      vsPrice: magnet,
      hm,
      label: `fail#${n} ${hm}`,
      live: true,
      confirmTime: rth[i + 2]!.time,
      ...blank(),
    });
    magnet = extreme;
    lastIdx = i;
  }
  applyPbHoldPrior(rth, dir, out);
  return out;
}

type OtfPeriod = {
  slot: number;
  high: number;
  low: number;
  close: number;
  complete: boolean;
  startMin: number;
};

export function otf30FromRth(rth: ChartBar[], dir: SessionDir): {
  periods: OtfPeriod[];
  state: "none" | "down" | "up" | "broken";
  k: number;
  trail: number | null;
  formingHigh: number | null;
  formingLow: number | null;
  breakNote: string | null;
  lastCompletedHm: string | null;
} {
  const buckets = new Map<number, ChartBar[]>();
  for (const b of rth) {
    const mins = etMinutesOfUnixSec(b.time);
    if (mins < RTH_OPEN_MIN || mins >= RTH_CLOSE_MIN) continue;
    const slot = Math.floor((mins - RTH_OPEN_MIN) / 30);
    const list = buckets.get(slot) ?? [];
    list.push(b);
    buckets.set(slot, list);
  }
  const slots = [...buckets.keys()].sort((a, b) => a - b);
  const lastMin = rth.length ? etMinutesOfUnixSec(rth[rth.length - 1]!.time) : 0;
  const periods: OtfPeriod[] = slots.map((slot) => {
    const rows = buckets.get(slot)!;
    const startMin = RTH_OPEN_MIN + slot * 30;
    const lastSlotMin = startMin + 29;
    return {
      slot,
      high: Math.max(...rows.map((r) => r.high)),
      low: Math.min(...rows.map((r) => r.low)),
      close: rows[rows.length - 1]!.close,
      complete: lastMin >= lastSlotMin,
      startMin,
    };
  });
  const completed = periods.filter((p) => p.complete);
  const forming = periods.find((p) => !p.complete) ?? null;
  let k = 0;
  let state: "none" | "down" | "up" | "broken" = "none";
  let trail: number | null = null;
  let breakNote: string | null = null;

  if (completed.length >= 2 && dir !== 0) {
    let run = 0;
    let broken = false;
    for (let i = 1; i < completed.length; i++) {
      const prev = completed[i - 1]!;
      const cur = completed[i]!;
      const continues = dir < 0 ? cur.high <= prev.high + 1e-12 : cur.low >= prev.low - 1e-12;
      if (continues) {
        run += 1;
      } else {
        broken = true;
        run = 0;
        breakNote =
          dir < 0
            ? `OTF broke ${etHm(cur.startMin)} — high ${cur.high.toFixed(3)} > prior ${prev.high.toFixed(3)}`
            : `OTF broke ${etHm(cur.startMin)} — low ${cur.low.toFixed(3)} < prior ${prev.low.toFixed(3)}`;
      }
    }
    k = run;
    if (broken && run === 0) {
      state = "broken";
    } else if (run > 0) {
      state = dir < 0 ? "down" : "up";
    }
    const last = completed[completed.length - 1]!;
    trail = dir < 0 ? last.high : last.low;
  } else if (completed.length === 1 && dir !== 0) {
    const last = completed[0]!;
    trail = dir < 0 ? last.high : last.low;
  }

  return {
    periods,
    state,
    k,
    trail,
    formingHigh: forming?.high ?? (completed.at(-1)?.high ?? null),
    formingLow: forming?.low ?? (completed.at(-1)?.low ?? null),
    breakNote,
    lastCompletedHm: completed.length ? etHm(completed[completed.length - 1]!.startMin) : null,
  };
}

function fmtSignedPp(pp: number | null): string {
  if (pp == null || !Number.isFinite(pp)) return "—";
  const rounded = Math.round(pp * 10) / 10;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(1)} pp`;
}

export function evaluateSessionAssist(input: SessionAssistInput): SessionAssistView {
  const rth = [...input.revealedRth].filter((b) => b.partial !== true).sort((a, b) => a.time - b.time);
  const priorLabel = `${RECLAIM_PRIOR_SOURCE.symbol} prior · ${RECLAIM_PRIOR_SOURCE.nSessions} sessions · ${RECLAIM_PRIOR_SOURCE.window}`;
  const empty = (reason: string): SessionAssistView => ({
    ready: false,
    reason,
    signature: `empty:${reason}`,
    dir: 0,
    rthOpen: null,
    ovnVwap: null,
    ema100: null,
    etMinutes: null,
    levels: [],
    lastFailedReclaim: null,
    pullbackFails: [],
    openRetired: false,
    liveMagnet: null,
    otf: {
      state: "none",
      k: 0,
      trail: null,
      pNextPct: null,
      n: null,
      formingHigh: null,
      formingLow: null,
      lastCompletedHm: null,
      breakNote: null,
    },
    remaining: null,
    dualVol: { method: "unavailable", reason, open: null, bounce: null },
    invalidation: "short valid while OTF down and last failed-reclaim high holds",
    invalidationState: "pending",
    invalidationWhy: reason,
    priorLabel,
    priceLines: { rthOpen: null, liveMagnet: null, pullbackFails: [], otfTrail: null, ovnVwap: null, ema100: null },
  });

  if (!rth.length) return empty("no RTH bars revealed");

  const rthOpenSec = rthOpenSecForUnixSec(rth[0]!.time);
  const rthOpen = rth.find((b) => b.time === rthOpenSec) ?? rth[0]!;
  const openPx = rthOpen.open;
  const ovn = overnightVwap(input.sessionBars, rthOpenSec);
  const ema100 = ema100AtOpen(input.sessionBars, rthOpenSec);
  const dir = sessionDirFromBars(rth);
  const last = rth[rth.length - 1]!;
  const etMinutes = etMinutesOfUnixSec(last.time);

  const levelPrices: Record<ReclaimLevelId, number | null> = {
    open: openPx,
    ovnVwap: ovn,
    ema100,
  };

  const attemptsByLevel = (id: ReclaimLevelId): ReclaimAttempt[] => {
    const px = levelPrices[id];
    if (px == null) return [];
    return reclaimAttemptsOnLevel(rth, px, dir, id);
  };

  const openAttempts = attemptsByLevel("open");
  const vwapAttempts = attemptsByLevel("ovnVwap");
  const emaAttempts = attemptsByLevel("ema100");

  const failCount = (list: ReclaimAttempt[]) => list.filter((a) => a.outcome === "fail").length;
  const lastFail = (list: ReclaimAttempt[]) =>
    [...list].reverse().find((a) => a.outcome === "fail") ?? null;

  const openFails = failCount(openAttempts);
  const openRetired = openFails >= 1 && dir !== 0;

  const levels: ReclaimLevelState[] = (
    [
      ["open", "09:30 open", openAttempts],
      ["ovnVwap", "ovn VWAP", vwapAttempts],
      ["ema100", "EMA100", emaAttempts],
    ] as const
  ).map(([id, label, attempts]) => {
    const fails = failCount(attempts);
    const lf = lastFail(attempts);
    return {
      id,
      label,
      price: levelPrices[id],
      failCount: fails,
      lastExtreme: lf?.extreme ?? null,
      lastOutcome: attempts.at(-1)?.outcome ?? null,
      odds: lookupReclaimOdds(id, fails),
      retired: id === "open" && openRetired,
    };
  });

  const allFails = [...openAttempts, ...vwapAttempts, ...emaAttempts]
    .filter((a) => a.outcome === "fail")
    .sort((a, b) => a.time - b.time);
  /** Live fight after retiring the open is that level's last failed extreme — not a later EMA/VWAP tag. */
  const lastFailedReclaim = lastFail(openAttempts) ?? allFails.at(-1) ?? null;
  const reclaimSeed: PullbackSeed | null = lastFailedReclaim
    ? {
        time: lastFailedReclaim.time,
        barIndex: lastFailedReclaim.barIndex,
        extreme: lastFailedReclaim.extreme,
        confirmTime: lastFailedReclaim.time,
        kind: "reclaim",
      }
    : null;
  const pbSeed = reclaimSeed ?? firstTrendPullbackSeed(rth, dir, openPx);
  const pullbackFails = failedPullbackChain(rth, dir, pbSeed);
  const liveFail = pullbackFails.find((f) => f.live) ?? pullbackFails.at(-1) ?? null;
  const liveMagnet =
    liveFail != null
      ? {
          price: liveFail.price,
          title: liveFail.n === 1
            ? pbSeed?.kind === "pullback"
              ? dir < 0
                ? "failed-pullback high"
                : "failed-pullback low"
              : dir < 0
                ? "failed-reclaim high"
                : "failed-reclaim low"
            : liveFail.label,
        }
      : lastFailedReclaim != null
        ? {
            price: lastFailedReclaim.extreme,
            title: dir < 0 ? "failed-reclaim high" : "failed-reclaim low",
          }
        : null;

  const otf = otf30FromRth(rth, dir);
  const otfOdds = lookupOtfContinue(otf.k);
  const stillOnSide =
    dir < 0 ? last.close < openPx : dir > 0 ? last.close > openPx : false;
  const remRow = stillOnSide ? lookupRemaining(etMinutes) : null;
  const remaining =
    remRow && stillOnSide
      ? { stillOnSide, hm: remRow.hm, p25: remRow.p25, p50: remRow.p50, p75: remRow.p75, n: remRow.n }
      : null;

  const lrByTime = new Map((input.lrMinutes ?? []).map((m) => [m.time, m]));
  const meta = input.lrMeta;
  const bounceTime = liveFail?.time ?? lastFailedReclaim?.time ?? null;
  const lrAt = (time: number) => {
    const lr = lrByTime.get(time);
    if (lr && lr.classified > 0 && lr.buyVol + lr.sellVol > 0) {
      return { buyVol: lr.buyVol, sellVol: lr.sellVol, delta: lr.delta };
    }
    return null;
  };
  const tickAt = (time: number) => {
    const fp = input.tickFootprints?.get(time);
    if (fp && fp.buyVol + fp.sellVol > 0) {
      return { buyVol: fp.buyVol, sellVol: fp.sellVol, delta: fp.buyVol - fp.sellVol };
    }
    return null;
  };

  let dualVol: DualVolCompare;
  const quotesOk = Boolean(meta && meta.quotes > 0 && !meta.error);
  if (meta?.error) {
    const openTick = tickAt(rthOpen.time);
    const bounceTick = bounceTime != null ? tickAt(bounceTime) : null;
    dualVol = {
      method: "unavailable",
      reason: `LR unavailable — ${meta.error}`,
      open: openTick,
      bounce: bounceTick && bounceTime != null ? { ...bounceTick, time: bounceTime } : null,
    };
  } else if (quotesOk) {
    const openLr = lrAt(rthOpen.time);
    const bounceLr = bounceTime != null ? lrAt(bounceTime) : null;
    if (openLr || bounceLr) {
      dualVol = {
        method: "lee-ready",
        reason: meta!.truncated ? "SIP quotes truncated — later minutes may lack LR" : null,
        open: openLr,
        bounce: bounceLr && bounceTime != null ? { ...bounceLr, time: bounceTime } : null,
      };
    } else {
      dualVol = {
        method: "unavailable",
        reason: "LR unclassified on 09:30 / bounce minutes — prints skipped, not guessed",
        open: null,
        bounce: null,
      };
    }
  } else {
    const openTick = tickAt(rthOpen.time);
    const bounceTick = bounceTime != null ? tickAt(bounceTime) : null;
    dualVol = {
      method: openTick || bounceTick ? "tick-rule" : "unavailable",
      reason: "LR unavailable — no SIP quotes (tick-rule DualVol only; not 1m pivot volume)",
      open: openTick,
      bounce: bounceTick && bounceTime != null ? { ...bounceTick, time: bounceTime } : null,
    };
  }

  const invalidation =
    dir > 0
      ? "long valid while OTF up and last failed-reclaim low holds"
      : "short valid while OTF down and last failed-reclaim high holds";

  const otfAligned = dir < 0 ? otf.state === "down" : dir > 0 ? otf.state === "up" : false;
  const magnetPrice = liveMagnet?.price ?? lastFailedReclaim?.extreme ?? null;
  const magnetHolds =
    magnetPrice == null
      ? false
      : dir < 0
        ? last.close < magnetPrice
        : last.close > magnetPrice;
  const magnetTaken =
    magnetPrice != null &&
    (dir < 0 ? last.close >= magnetPrice : last.close <= magnetPrice);

  let invalidationState: "valid" | "invalid" | "pending" = "pending";
  let invalidationWhy: string;
  if (dir === 0) {
    invalidationWhy = "direction not set (need 09:45 close vs open)";
  } else if (otf.state === "none" && magnetPrice == null) {
    invalidationWhy = "waiting — no OTF yet, no failed-pullback extreme yet";
  } else if (otfAligned && magnetHolds) {
    invalidationState = "valid";
    invalidationWhy = `${otf.state} · ${liveFail?.label ?? (dir < 0 ? "failed high" : "failed low")} ${magnetPrice!.toFixed(3)} holds`;
  } else if (otf.state === "broken" || magnetTaken || (otf.state === "none" && magnetPrice != null && !magnetHolds)) {
    invalidationState = "invalid";
    const bits: string[] = [];
    if (otf.state === "broken") bits.push(otf.breakNote ?? "OTF broken");
    else if (!otfAligned) bits.push("OTF not in trend direction");
    if (magnetTaken) bits.push("last failed-pullback extreme taken");
    invalidationWhy = bits.join(" · ") || "conditions not met";
  } else if (otfAligned && magnetPrice == null) {
    invalidationWhy = `${otf.state} · no failed-pullback extreme yet`;
  } else if (magnetHolds && !otfAligned) {
    invalidationWhy = `failed extreme holds · OTF ${otf.state}`;
  } else {
    invalidationWhy = `OTF ${otf.state} · magnet ${magnetPrice != null ? magnetPrice.toFixed(3) : "n/a"}`;
  }

  const trailTitle =
    otf.state === "down" ? "OTF trail (prior 30m high)" : otf.state === "up" ? "OTF trail (prior 30m low)" : "OTF trail";

  const view: SessionAssistView = {
    ready: true,
    reason: null,
    signature: "",
    dir,
    rthOpen: openPx,
    ovnVwap: ovn,
    ema100,
    etMinutes,
    levels,
    lastFailedReclaim,
    pullbackFails,
    openRetired,
    liveMagnet,
    otf: {
      state: otf.state,
      k: otf.k,
      trail: otf.trail,
      pNextPct: otf.state === "none" ? null : otfOdds.pNextPct,
      n: otf.state === "none" ? null : otfOdds.n,
      formingHigh: otf.formingHigh,
      formingLow: otf.formingLow,
      lastCompletedHm: otf.lastCompletedHm,
      breakNote: otf.breakNote,
    },
    remaining,
    dualVol,
    invalidation,
    invalidationState,
    invalidationWhy,
    priorLabel:
      input.symbol && input.symbol.toUpperCase() !== RECLAIM_PRIOR_SOURCE.symbol
        ? `${priorLabel} — table is RGTI, not ${input.symbol.toUpperCase()}`
        : priorLabel,
    priceLines: {
      rthOpen: { price: openPx, retired: openRetired },
      liveMagnet,
      pullbackFails,
      otfTrail: otf.trail != null ? { price: otf.trail, title: trailTitle } : null,
      ovnVwap: ovn != null ? { price: ovn } : null,
      ema100: ema100 != null ? { price: ema100 } : null,
    },
  };
  view.signature = [
    dir,
    openFails,
    failCount(vwapAttempts),
    failCount(emaAttempts),
    openRetired ? 1 : 0,
    lastFailedReclaim?.extreme ?? 0,
    pbSeed?.kind ?? "",
    pbSeed?.extreme ?? 0,
    liveFail?.n ?? 0,
    liveFail?.price ?? 0,
    pullbackFails.map((f) => `${f.n}:${f.realized}:${f.takenHm ?? ""}`).join(","),
    otf.state,
    otf.k,
    otf.trail ?? 0,
    invalidationState,
    last.close,
  ].join("|");
  return view;
}

export function formatSignedPp(pp: number | null): string {
  return fmtSignedPp(pp);
}
