import {
  SPREAD_DEFAULTS,
  type Quote,
  type QuoteSourceLabel,
} from "@ta/shared";

function roundToTick(price: number, tick = SPREAD_DEFAULTS.TICK_SIZE): number {
  return Math.round(price / tick) * tick;
}

/**
 * Spec §7.6 hist-model: tick-referenced spread — NEVER bar.close alone.
 */
export function modelQuoteFromRefPrice(opts: {
  symbol: string;
  refPrice: number;
  atMs: number;
  quoteSource?: QuoteSourceLabel;
}): Quote {
  const ref = opts.refPrice;
  if (!(ref > 0) || !Number.isFinite(ref)) {
    throw new Error(`Invalid refPrice for historic quote: ${ref}`);
  }
  const raw =
    Math.max(SPREAD_DEFAULTS.TICK_MIN_SPREAD, (SPREAD_DEFAULTS.SPREAD_BPS / 10_000) * ref);
  const spread = Math.min(raw, SPREAD_DEFAULTS.SPREAD_MAX);
  const bid = roundToTick(ref - spread / 2);
  const ask = roundToTick(ref + spread / 2);
  const quoteSource = opts.quoteSource ?? "hist-model";
  return {
    symbol: opts.symbol.toUpperCase(),
    bid,
    ask,
    last: ref,
    atMs: opts.atMs,
    feedLabel: quoteSource,
    spread,
    quoteSource,
  };
}
