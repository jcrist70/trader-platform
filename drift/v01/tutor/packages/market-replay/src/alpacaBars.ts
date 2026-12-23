import type { ChartBar, Timeframe } from "@tt/shared";
import { TIMEFRAME_MS } from "@tt/shared";

export type AlpacaBarsConfig = {
  key: string;
  secret: string;
  dataRestUrl: string;
};

export type SessionBarsBundle = {
  /** Warmup + RTH — for indicator seed (EMA valid on first RTH candle). */
  sessionBars: ChartBar[];
  /** RTH-only — replay / chart reveal. */
  rthBars: ChartBar[];
  warmupCount: number;
};

type AlpacaBar = {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
};

/** ATVC defaultWarmupMinutes — ≥100 bars lookback for EMA50. */
export function defaultWarmupMinutes(timeframe: Timeframe = "1Min"): number {
  const intervalMin = (TIMEFRAME_MS[timeframe] ?? 60_000) / 60_000;
  return Math.max(500, Math.ceil(100 * intervalMin));
}

async function fetchAlpacaBarsRange(
  cfg: AlpacaBarsConfig,
  symbol: string,
  startIso: string,
  endIso: string,
  timeframe: string,
): Promise<ChartBar[]> {
  const sym = symbol.toUpperCase();
  const base = cfg.dataRestUrl.replace(/\/$/, "");
  const all: ChartBar[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 20; page++) {
    const url = new URL(`${base}/v2/stocks/${encodeURIComponent(sym)}/bars`);
    url.searchParams.set("timeframe", timeframe);
    url.searchParams.set("start", startIso);
    url.searchParams.set("end", endIso);
    url.searchParams.set("adjustment", "raw");
    url.searchParams.set("feed", "sip");
    url.searchParams.set("limit", "10000");
    url.searchParams.set("sort", "asc");
    if (pageToken) url.searchParams.set("page_token", pageToken);

    const res = await fetch(url.toString(), {
      headers: {
        "APCA-API-KEY-ID": cfg.key,
        "APCA-API-SECRET-KEY": cfg.secret,
      },
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Alpaca bars ${res.status}: ${body.slice(0, 400)}`);
    }
    const json = (await res.json()) as {
      bars?: AlpacaBar[] | null;
      next_page_token?: string | null;
    };
    for (const b of json.bars ?? []) {
      const ms = Date.parse(b.t);
      all.push({
        symbol: sym,
        time: Math.floor(ms / 1000),
        open: Number(b.o),
        high: Number(b.h),
        low: Number(b.l),
        close: Number(b.c),
        volume: Number(b.v),
      });
    }
    pageToken = json.next_page_token ?? undefined;
    if (!pageToken) break;
  }
  return all;
}

/**
 * Fetch SIP bars: [RTH open − warmup, RTH close].
 * Warmup REQUIRED for indicator-valid first RTH candle (ATVC dual-series).
 */
export async function fetchAlpacaSessionBars(
  cfg: AlpacaBarsConfig,
  symbol: string,
  dateYmd: string,
  timeframe: Timeframe = "1Min",
): Promise<SessionBarsBundle> {
  if (!cfg.key || !cfg.secret) {
    throw new Error("ALPACA_KEY / ALPACA_SECRET missing — cannot load historic bars (no fake tape)");
  }

  const openMs = Date.parse(`${dateYmd}T09:30:00-04:00`);
  const closeMs = Date.parse(`${dateYmd}T16:00:00-04:00`);
  const warmupMin = defaultWarmupMinutes(timeframe);
  const startIso = new Date(openMs - warmupMin * 60_000).toISOString();
  const endIso = new Date(closeMs).toISOString();

  const sessionBars = await fetchAlpacaBarsRange(
    cfg,
    symbol,
    startIso,
    endIso,
    timeframe,
  );
  if (sessionBars.length === 0) {
    throw new Error(`No SIP ${timeframe} bars for ${symbol.toUpperCase()} on ${dateYmd}`);
  }

  const rthBars = filterRthEt(sessionBars, dateYmd);
  const rth = rthBars.length > 0 ? rthBars : sessionBars;
  const warmupCount = Math.max(0, sessionBars.length - rth.length);

  return { sessionBars, rthBars: rth, warmupCount };
}

/**
 * Fetch SIP RTH-only bars for a calendar day (America/New_York session).
 * Prefer fetchAlpacaSessionBars when indicators need warmup.
 */
export async function fetchAlpacaDayBars(
  cfg: AlpacaBarsConfig,
  symbol: string,
  dateYmd: string,
  timeframe: string = "1Min",
): Promise<ChartBar[]> {
  const bundle = await fetchAlpacaSessionBars(
    cfg,
    symbol,
    dateYmd,
    timeframe as Timeframe,
  );
  return bundle.rthBars;
}

function filterRthEt(bars: ChartBar[], dateYmd: string): ChartBar[] {
  // Approximate ET offset: use -04:00 (EDT). Good enough for M1 load; refine later.
  const openMs = Date.parse(`${dateYmd}T09:30:00-04:00`);
  const closeMs = Date.parse(`${dateYmd}T16:00:00-04:00`);
  if (!Number.isFinite(openMs) || !Number.isFinite(closeMs)) return bars;
  return bars.filter((b) => {
    const ms = b.time * 1000;
    return ms >= openMs && ms < closeMs;
  });
}

/**
 * Historic may load today (partial RTH tape from Alpaca) or any prior day.
 * Future dates are rejected.
 */
export function assertHistoricDateAllowed(dateYmd: string, now = new Date()): void {
  const todayEt = formatEtYmd(now);
  if (dateYmd > todayEt) {
    throw new Error(`Future date ${dateYmd} is not a valid Historic session`);
  }
}

function formatEtYmd(d: Date): string {
  // en-CA gives YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/** Default suggestion: previous weekday in America/New_York */
export function suggestPriorRthDay(now = new Date()): string {
  const d = new Date(now.getTime());
  for (let i = 0; i < 10; i++) {
    d.setUTCDate(d.getUTCDate() - 1);
    const ymd = formatEtYmd(d);
    const wd = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
    }).format(d);
    if (wd !== "Sat" && wd !== "Sun") return ymd;
  }
  return formatEtYmd(now);
}
