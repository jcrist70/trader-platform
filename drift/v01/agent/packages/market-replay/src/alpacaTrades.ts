import type { ChartBar, Timeframe } from "@ta/shared";
import { TIMEFRAME_MS } from "@ta/shared";
import type { AlpacaBarsConfig } from "./alpacaBars.js";
import {
  filterTradesForSipBar,
  type BarTrade,
} from "./tradeTicks.js";

type RawTrade = { t: string; p: number; s?: number; u?: string };

/**
 * Fetch SIP historical trades for a window (paginated).
 * No fabrication — empty array if none returned.
 */
export async function fetchAlpacaDayTrades(
  cfg: AlpacaBarsConfig,
  symbol: string,
  dateYmd: string,
  log?: (name: string, payload: Record<string, unknown>) => void,
): Promise<BarTrade[]> {
  if (!cfg.key || !cfg.secret) {
    throw new Error("ALPACA_KEY / ALPACA_SECRET missing — cannot load SIP trades (no fake tape)");
  }

  const sym = symbol.toUpperCase();
  // RTH window (EDT-safe for M1; matches bar filter)
  const startMs = Date.parse(`${dateYmd}T09:30:00-04:00`);
  const endMs = Date.parse(`${dateYmd}T16:00:00-04:00`);
  const base = cfg.dataRestUrl.replace(/\/$/, "");
  const start = new Date(startMs).toISOString();
  const end = new Date(endMs).toISOString();

  const all: BarTrade[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 80; page++) {
    const url = new URL(`${base}/v2/stocks/trades`);
    url.searchParams.set("symbols", sym);
    url.searchParams.set("start", start);
    url.searchParams.set("end", end);
    url.searchParams.set("limit", "10000");
    url.searchParams.set("feed", "sip");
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
      throw new Error(`Alpaca trades ${res.status}: ${body.slice(0, 400)}`);
    }

    const json = (await res.json()) as {
      trades?: Record<string, RawTrade[] | null>;
      next_page_token?: string | null;
    };
    const rows = json.trades?.[sym] ?? [];
    for (const r of rows) {
      // Skip canceled / incorrect corrections
      if (r.u === "canceled" || r.u === "incorrect") continue;
      const tMs = Date.parse(r.t);
      if (!Number.isFinite(tMs) || !(r.p > 0)) continue;
      all.push({ tMs, p: Number(r.p), s: Number(r.s ?? 0) });
    }

    log?.("replay.trades_page", {
      page: page + 1,
      batch: rows.length,
      total: all.length,
      hasMore: Boolean(json.next_page_token),
    });

    pageToken = json.next_page_token ?? undefined;
    if (!pageToken) break;
  }

  all.sort((a, b) => a.tMs - b.tMs);
  log?.("replay.trades_loaded", {
    symbol: sym,
    date: dateYmd,
    count: all.length,
    start,
    end,
  });
  return all;
}

export function groupTradesByBar(
  trades: BarTrade[],
  timeframe: Timeframe,
): Map<number, BarTrade[]> {
  const intervalMs = TIMEFRAME_MS[timeframe] ?? 60_000;
  const map = new Map<number, BarTrade[]>();
  for (const tr of trades) {
    const barTimeSec = Math.floor(tr.tMs / intervalMs) * (intervalMs / 1000);
    const bucket = map.get(barTimeSec) ?? [];
    bucket.push(tr);
    map.set(barTimeSec, bucket);
  }
  return map;
}

/** Attach SIP trades to official bars; drop prints outside bar OHLC envelope. */
export function attachSipTradesToBars(
  bars: ChartBar[],
  trades: BarTrade[],
  timeframe: Timeframe,
): Map<number, BarTrade[]> {
  const grouped = groupTradesByBar(trades, timeframe);
  const barByTime = new Map(bars.map((b) => [b.time, b]));
  const out = new Map<number, BarTrade[]>();
  for (const [barTime, bucket] of grouped) {
    const bar = barByTime.get(barTime);
    if (!bar) continue;
    const filtered = filterTradesForSipBar(bar, bucket);
    if (filtered.length) out.set(barTime, filtered);
  }
  return out;
}
