import { quoteAgeBounds, type QuoteRegime, type QuoteSource } from './quoteSource';
import {
  effectiveTolFor,
  entryBound,
  isBeyondBound,
  tickSizeFor,
} from './tolerance';
import type { OrderRequest, Quote, Side } from '../../shared/types';

export interface EntryPricingMeta {
  smartEntry: boolean;
  limitMode: string;
  /** Window actually spent. Zero under fok — see resolveEntryLimit. */
  sampleMs: number;
  /** Window asked for, so a collapsed window is visible in the order log. */
  requestedSampleMs: number;
  sampleCount: number;
  clickBid: number;
  clickAsk: number;
  bestTouch: number | null;
  pricing: string;
  /**
   * Which quote-age regime priced this order, and how old the priced quote was.
   * Recorded on every order so a fill from the relaxed opening window can be told
   * apart from one priced under the tight bound, after the fact.
   */
  quoteRegime: QuoteRegime;
  minutesSinceOpen: number;
  quoteAgeMs: number | null;
  quoteMaxAgeMs: number;
}

export type EntryPricing =
  | {
      ok: true;
      /** Click reference: ask for a long, bid for a short. */
      entry: number;
      limitPrice: number;
      /** Freshest book seen — what marketability is judged against. */
      quote: Quote;
      /** Tolerance actually enforced, never finer than one tick. */
      effectiveTol: number;
      requestedTol: number;
      tickSize: number;
      pricingMeta: EntryPricingMeta;
    }
  | { ok: false; error: string };

/**
 * Turn a click into a limit price, or refuse.
 *
 * The contract, identical in both modes so `tol` means one thing:
 *   favorable move  → taken as-is, unbounded
 *   adverse, within click ± tol → submitted at the touch
 *   adverse, beyond the bound   → rejected before any broker round trip
 *
 * Rejecting beats submitting a clamped limit. A limit at the band edge is not
 * marketable, so under `day` it rests until the tol watch cancels it on the next
 * adverse tick, and under `fok` the broker kills it immediately. Rejecting costs
 * nothing and says why.
 */
export async function resolveEntryLimit(params: {
  side: Side;
  req: OrderRequest;
  symbol: string;
  quotes: QuoteSource;
}): Promise<EntryPricing> {
  const { side, req, symbol, quotes } = params;
  const clickBid = Number(req.clickBid);
  const clickAsk = Number(req.clickAsk);
  const tol = Number(req.tol);

  if (
    !(clickBid > 0) ||
    !(clickAsk > 0) ||
    !Number.isFinite(clickBid) ||
    !Number.isFinite(clickAsk) ||
    clickAsk < clickBid
  ) {
    return {
      ok: false,
      error: `Invalid click quote bid=${req.clickBid} ask=${req.clickAsk}`,
    };
  }
  if (!Number.isFinite(tol) || tol < 0) {
    return { ok: false, error: `Invalid tol ${req.tol}` };
  }

  if (req.immediateEntry) {
    return resolveImmediateEntryLimit({
      side,
      req,
      symbol,
      quotes,
      clickBid,
      clickAsk,
      tol,
    });
  }

  const entry = side === 'long' ? clickAsk : clickBid;
  const tickSize = tickSizeFor(entry);
  const effectiveTol = effectiveTolFor(tol, entry);
  if (effectiveTol > tol) {
    console.warn('[entryPricing] tol below one tick — clamped', {
      symbol,
      requestedTol: tol,
      effectiveTol,
      tickSize,
      entry,
    });
  }
  const bound = entryBound(side, clickBid, clickAsk, effectiveTol);

  const rejection = (touch: number): EntryPricing => ({
    ok: false,
    error: `Price moved past tol — ${symbol} ${side} touch ${touch.toFixed(2)} is beyond ${bound.toFixed(2)} (click ${entry.toFixed(2)} ±${effectiveTol}); no order sent`,
  });

  if (!req.smartEntryPricing) {
    // Finding 13: this was an unconditional REST hop on the critical path,
    // ~200ms of measured round trip while the price the operator clicked was
    // already in the stream cache. The cache is trusted only under
    // QUOTE_MAX_AGE_MS, so the fail-closed guarantee is unchanged — and pricing
    // off the same quote the UI displayed is more faithful, not less.
    const quote = await quotes.require(symbol, side, req.qty, {
      notifyOnRestFallback: false,
    });
    const rawTouch = side === 'long' ? quote.ask : quote.bid;

    if (isBeyondBound(side, rawTouch, bound)) {
      console.warn('[entryPricing] rejecting entry — touch already past tol at submit', {
        side,
        symbol,
        clickBid,
        clickAsk,
        entry,
        rawTouch,
        bound,
        effectiveTol,
        driftCents: Math.round((rawTouch - entry) * 10000) / 100,
      });
      return rejection(rawTouch);
    }
    if (!(rawTouch > 0) || !Number.isFinite(rawTouch)) {
      return {
        ok: false,
        error: `Invalid limit price ${rawTouch} (entry=${entry}, tol=${effectiveTol})`,
      };
    }

    return {
      ok: true,
      entry,
      limitPrice: rawTouch,
      quote,
      effectiveTol,
      requestedTol: tol,
      tickSize,
      pricingMeta: {
        smartEntry: false,
        limitMode: 'legacy_fresh_touch',
        sampleMs: 0,
        requestedSampleMs: 0,
        sampleCount: 1,
        clickBid,
        clickAsk,
        bestTouch: rawTouch,
        pricing: 'touch_limit_bounded_by_tol_reject',
        ...quoteRegimeMeta(quote),
      },
    };
  }

  const requestedSampleMs = Math.max(
    0,
    Math.min(5_000, Math.floor(req.entrySampleMs || 0)),
  );

  // Under fok the sampling window is dead weight, and worse than free.
  //
  // The favorable touch this window looks for is by construction a price the book
  // may already have left (min ask for a long, max bid for a short). Such a limit
  // is not marketable, so fok kills the ENTIRE order on arrival — which is why the
  // cherry-pick below is correctly restricted to `day`. But the window was still
  // being spent first, and the code then fell back to the CURRENT touch anyway.
  // The only effect was to push the final book read `sampleMs` further from the
  // click, which on a fast name moves the touch and makes a tol rejection MORE
  // likely. Net: smart entry under fok was strictly worse than legacy mode.
  //
  // Note this cannot cost a better price. Any improvement that persisted to submit
  // is already captured by the current touch; only improvements that have since
  // evaporated are lost, and those are exactly the ones fok refuses to fill.
  const sampleMs = req.allowPartialFill ? requestedSampleMs : 0;
  const windowCollapsed = sampleMs !== requestedSampleMs;

  console.log('[entryPricing] smartEntry sampling', {
    side,
    symbol,
    sampleMs,
    requestedSampleMs,
    windowCollapsed,
    windowCollapsedReason: windowCollapsed
      ? 'full-only (fok): a cherry-picked limit the book has left is killed on arrival, so the window cannot be used — taking the freshest touch with no added latency'
      : null,
    allowPartialFill: req.allowPartialFill,
    clickBid,
    clickAsk,
    tol,
  });

  const samples = await quotes.sampleWindow(symbol, sampleMs);
  if (samples.length === 0) {
    return { ok: false, error: 'Smart entry: no quotes during sample window' };
  }

  // The last sample is the freshest read of the book — taken after the window
  // closes, so it is the price that actually exists at submit time.
  const quote = samples[samples.length - 1]!;
  const currentTouch = side === 'long' ? quote.ask : quote.bid;
  const windowBest =
    side === 'long'
      ? Math.min(...samples.map((s) => s.ask))
      : Math.max(...samples.map((s) => s.bid));

  // Finding 4: the cherry-picked window best is, by construction, a price that
  // may already be gone. Whether that is acceptable depends entirely on TIF:
  //
  //   fok (full-only) — a limit the book has moved away from is NOT marketable,
  //                     so the broker kills the whole order on arrival. The
  //                     cherry-pick cannot win here; it can only waste a click.
  //   day (allow partial) — a non-marketable limit rests, and can still fill if
  //                     the touch ticks back. That is a legitimate bet, so the
  //                     cherry-pick is kept.
  const cherryPickUsable = req.allowPartialFill;
  const bestTouch = cherryPickUsable ? windowBest : currentTouch;

  if (!cherryPickUsable && windowBest !== currentTouch) {
    console.log(
      '[entryPricing] smartEntry cherry-pick skipped — fok kills a limit the book has left',
      { symbol, side, windowBest, currentTouch },
    );
  }

  if (isBeyondBound(side, bestTouch, bound)) {
    console.warn('[entryPricing] rejecting smart entry — touch past tol', {
      symbol,
      side,
      bestTouch,
      windowBest,
      currentTouch,
      bound,
      clickBid,
      clickAsk,
      effectiveTol,
      sampleCount: samples.length,
    });
    return rejection(bestTouch);
  }

  if (!(bestTouch > 0) || !Number.isFinite(bestTouch)) {
    return {
      ok: false,
      error: `Invalid smart limit ${bestTouch} (tol=${effectiveTol})`,
    };
  }

  const favorable = side === 'long' ? bestTouch <= entry : bestTouch >= entry;
  const limitMode = cherryPickUsable
    ? favorable
      ? side === 'long'
        ? 'favorable_min_ask'
        : 'favorable_max_bid'
      : 'adverse_within_tol'
    : favorable
      ? 'current_touch_favorable'
      : 'current_touch_within_tol';

  console.log('[entryPricing] smartEntry resolved', {
    side,
    limitMode,
    limitPrice: bestTouch,
    windowBest,
    currentTouch,
    cherryPickUsable,
    // Cents the window actually won versus pricing off the current touch. Zero
    // every time means the window is finding nothing — check `sampleCount` in
    // the preceding [quotes] sampleWindow line before blaming the pricing rule.
    advantageCents:
      Math.round((side === 'long' ? currentTouch - bestTouch : bestTouch - currentTouch) * 10000) /
      100,
    entry,
    sampleCount: samples.length,
    sampleMs,
    requestedSampleMs,
    windowCollapsed,
    lastBid: quote.bid,
    lastAsk: quote.ask,
  });

  return {
    ok: true,
    entry,
    limitPrice: bestTouch,
    quote,
    effectiveTol,
    requestedTol: tol,
    tickSize,
    pricingMeta: {
      smartEntry: true,
      limitMode,
      sampleMs,
      requestedSampleMs,
      sampleCount: samples.length,
      clickBid,
      clickAsk,
      bestTouch,
      pricing: 'smart_sample_favorable_or_click_tol',
      ...quoteRegimeMeta(quote),
    },
  };
}

/**
 * Regime stamp for the quote this order was actually priced off.
 *
 * `quoteAgeMs` is the exchange age of that quote, so a fill can be audited
 * against the bound that admitted it rather than against the constant that
 * happened to be in the source at the time.
 */
/**
 * Price and submit at the click touch — no sample window, no REST re-read.
 *
 * Pre-submit tol rejection is skipped: the operator explicitly locked the price
 * shown on the button. The post-submit watch still cancels if the book drifts
 * past click ± tol.
 */
async function resolveImmediateEntryLimit(params: {
  side: Side;
  req: OrderRequest;
  symbol: string;
  quotes: QuoteSource;
  clickBid: number;
  clickAsk: number;
  tol: number;
}): Promise<EntryPricing> {
  const { side, req, symbol, quotes, clickBid, clickAsk, tol } = params;
  const clickTs = Number(req.clickTs);
  if (!Number.isFinite(clickTs) || clickTs <= 0) {
    return {
      ok: false,
      error: 'Immediate entry requires a click quote timestamp — wait for live bid/ask',
    };
  }

  const bounds = quoteAgeBounds();
  const quoteAgeMs = Date.now() - clickTs;

  const entry = side === 'long' ? clickAsk : clickBid;
  const tickSize = tickSizeFor(entry);
  const effectiveTol = effectiveTolFor(tol, entry);

  // NONDESTRUCTIVE 2026-10-01 (RECOVER-100126) — previous gate, kept for reference:
  //
  //   if (quoteAgeMs > bounds.cachedMaxAgeMs) {
  //     return {
  //       ok: false,
  //       error: `Click quote too old (${quoteAgeMs}ms > ${bounds.cachedMaxAgeMs}ms ${bounds.regime}) — wait for fresh bid/ask`,
  //     };
  //   }
  //
  // Why that refusal was wrong. `clickTs` is the EXCHANGE timestamp of a quote
  // that then had to cross SIP -> Alpaca -> socket -> IPC -> React render ->
  // the operator's eye and hand -> IPC back. A 500ms budget on exchange age in
  // the `normal` regime is therefore a bound on human reaction time, not on
  // feed health. Measured on RGTI 2026-10-01, SIP *arrival* ages alone reached
  // 578ms with inter-quote gaps up to 1849ms while the main loop was idle
  // (loopLagMaxMs 4-6). Exchange age is strictly older than arrival age, so the
  // Immediate buttons refused essentially every click at busy times — and did
  // it with no fallback, which no other order path in this app does.
  //
  // What the gate was actually trying to establish is "is the market still
  // quoting right now". So ask that question directly, through the same
  // QuoteSource every other path uses: it enforces its own freshness bound and
  // falls back to REST. If no live price can be had, `require` throws and
  // nothing is submitted — the fail-closed guarantee is unchanged.
  //
  // The submitted limit stays at the CLICK touch regardless. Immediate means
  // the operator locked the price on the button; revalidating proves the feed
  // is alive, it does not re-price the order.
  let quote: Quote = {
    symbol: symbol.toUpperCase(),
    bid: clickBid,
    ask: clickAsk,
    ts: clickTs,
  };
  let revalidated = false;

  if (quoteAgeMs > bounds.cachedMaxAgeMs) {
    const live = await quotes.require(symbol, `${side} immediate`, req.qty, {
      notifyOnRestFallback: false,
    });
    // Marketability is judged against the freshest book we have; the limit is
    // not. Returning the live quote here keeps placeEntry's `isMarketable`
    // check honest instead of testing the click against itself.
    quote = live;
    revalidated = true;
    const liveTouch = side === 'long' ? live.ask : live.bid;
    console.log(
      '[entryPricing] immediateEntry — click quote aged out, revalidated against live book',
      {
        side,
        symbol,
        clickBid,
        clickAsk,
        clickAgeMs: quoteAgeMs,
        clickMaxAgeMs: bounds.cachedMaxAgeMs,
        quoteRegime: bounds.regime,
        minutesSinceOpen: bounds.minutesSinceOpen,
        liveBid: live.bid,
        liveAsk: live.ask,
        liveQuoteAgeMs: Number.isFinite(live.ts) ? Date.now() - live.ts : null,
        lockedLimit: entry,
        liveTouch,
        driftCents: Math.round((liveTouch - entry) * 10000) / 100,
        tol: effectiveTol,
        note: 'limit stays at the click touch — immediate does not re-price',
      },
    );
  } else {
    console.log('[entryPricing] immediateEntry — click touch, no re-price', {
      side,
      symbol,
      clickBid,
      clickAsk,
      limitPrice: entry,
      quoteAgeMs,
      quoteRegime: bounds.regime,
      tol: effectiveTol,
    });
  }

  return {
    ok: true,
    entry,
    limitPrice: entry,
    quote,
    effectiveTol,
    requestedTol: tol,
    tickSize,
    pricingMeta: {
      smartEntry: false,
      limitMode: revalidated
        ? 'immediate_click_touch_revalidated'
        : 'immediate_click_touch',
      sampleMs: 0,
      requestedSampleMs: 0,
      sampleCount: revalidated ? 1 : 0,
      clickBid,
      clickAsk,
      bestTouch: entry,
      pricing: 'immediate_click_touch_no_repricing',
      quoteRegime: bounds.regime,
      minutesSinceOpen: bounds.minutesSinceOpen,
      quoteAgeMs,
      quoteMaxAgeMs: bounds.cachedMaxAgeMs,
    },
  };
}

function quoteRegimeMeta(quote: Quote): {
  quoteRegime: QuoteRegime;
  minutesSinceOpen: number;
  quoteAgeMs: number | null;
  quoteMaxAgeMs: number;
} {
  const bounds = quoteAgeBounds();
  return {
    quoteRegime: bounds.regime,
    minutesSinceOpen: bounds.minutesSinceOpen,
    quoteAgeMs: Number.isFinite(quote.ts) ? Date.now() - quote.ts : null,
    quoteMaxAgeMs: bounds.cachedMaxAgeMs,
  };
}
