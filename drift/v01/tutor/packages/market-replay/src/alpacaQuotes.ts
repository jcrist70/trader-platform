import type { AlpacaBarsConfig } from "./alpacaBars.js";
import type { NbboQuote } from "./tradeSign.js";

type RawQuote = { t?: string; bp?: number; ap?: number };

const MAX_PAGES = 80;

/**
 * Historic SIP NBBO for an RTH window. Empty array is a real empty book —
 * never fabricates bid/ask. Truncation is reported, not smoothed over.
 */
export async function fetchAlpacaDayQuotes(
  cfg: AlpacaBarsConfig,
  symbol: string,
  dateYmd: string,
  log?: (name: string, payload: Record<string, unknown>) => void,
): Promise<{ quotes: NbboQuote[]; truncated: boolean }> {
  if (!cfg.key || !cfg.secret) {
    throw new Error("ALPACA_KEY / ALPACA_SECRET missing — cannot load SIP quotes (no fake NBBO)");
  }

  const sym = symbol.toUpperCase();
  const startMs = Date.parse(`${dateYmd}T09:30:00-04:00`);
  const endMs = Date.parse(`${dateYmd}T16:00:00-04:00`);
  const base = cfg.dataRestUrl.replace(/\/$/, "");
  const start = new Date(startMs).toISOString();
  const end = new Date(endMs).toISOString();

  const quotes: NbboQuote[] = [];
  let pageToken: string | undefined;
  let skipped = 0;

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${base}/v2/stocks/quotes`);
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
      throw new Error(`Alpaca quotes ${res.status}: ${body.slice(0, 400)}`);
    }
    const json = (await res.json()) as {
      quotes?: RawQuote[] | Record<string, RawQuote[] | null> | null;
      next_page_token?: string | null;
    };
    const raw = json.quotes;
    const rows: RawQuote[] = Array.isArray(raw) ? raw : (raw?.[sym] ?? []);
    for (const r of rows) {
      const tMs = r.t ? Date.parse(r.t) : Number.NaN;
      const bid = Number(r.bp);
      const ask = Number(r.ap);
      if (!Number.isFinite(tMs) || tMs <= 0 || !(bid > 0) || !(ask > 0) || ask < bid) {
        skipped += 1;
        continue;
      }
      quotes.push({ tMs, bid, ask });
    }

    log?.("replay.quotes_page", {
      page: page + 1,
      batch: rows.length,
      total: quotes.length,
      skipped,
      hasMore: Boolean(json.next_page_token),
    });

    pageToken = json.next_page_token ?? undefined;
    if (!pageToken) break;
  }

  quotes.sort((a, b) => a.tMs - b.tMs);
  const truncated = Boolean(pageToken);
  if (truncated) {
    log?.("replay.quotes_truncated", {
      symbol: sym,
      date: dateYmd,
      quotes: quotes.length,
      maxPages: MAX_PAGES,
      note: "Lee–Ready will miss later prints — not invented",
    });
  }
  log?.("replay.quotes_loaded", {
    symbol: sym,
    date: dateYmd,
    count: quotes.length,
    skipped,
    truncated,
    start,
    end,
  });
  return { quotes, truncated };
}
