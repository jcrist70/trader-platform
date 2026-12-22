/**
 * Order controls on the platform (0.15.2). Trader v01's IMM buttons, Smart entry (A/B) with 1¢ advantage,
 * Stop / Take profit and Arm exit were removed at the owner's request; each is catalogued in
 * apps/trader/REVIEW.md, to be reviewed one at a time and re-added (with a better design) or left out.
 * The v01 original of this file is TRADER-v01 src/renderer/ui/Controls.tsx at the commit in SOURCE.json.
 */
import { useTraderStore } from '../store';
import { unlockBarClockChime } from '../barClockChime';
import { isPendingOrderInFlight } from '../../shared/types';

function money(n: number): string {
  return n.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  });
}

export function Controls() {
  const symbol = useTraderStore((s) => s.symbol);
  const qty = useTraderStore((s) => s.qty);
  const tol = useTraderStore((s) => s.tol);
  const allowPartialFill = useTraderStore((s) => s.allowPartialFill);
  const tradingEnabled = useTraderStore((s) => s.tradingEnabled);
  const inflightLock = useTraderStore((s) => s.inflightLock);
  const pendingOrder = useTraderStore((s) => s.pendingOrder);
  const quote = useTraderStore((s) => s.quote);
  const beginEntryOrder = useTraderStore((s) => s.beginEntryOrder);
  const acknowledgeOrder = useTraderStore((s) => s.acknowledgeOrder);
  const rejectPendingOrder = useTraderStore((s) => s.rejectPendingOrder);
  const setQty = useTraderStore((s) => s.setQty);
  const setTol = useTraderStore((s) => s.setTol);
  const setAllowPartialFill = useTraderStore((s) => s.setAllowPartialFill);

  const quoteForSymbol = quote && quote.symbol === symbol ? quote : null;
  const longOrderPrice = quoteForSymbol?.ask ?? null;
  const shortOrderPrice = quoteForSymbol?.bid ?? null;

  const place = async (side: 'long' | 'short') => {
    unlockBarClockChime();
    const liveQuote = useTraderStore.getState().quote;
    if (
      !liveQuote ||
      liveQuote.symbol !== symbol ||
      !(liveQuote.bid > 0) ||
      !(liveQuote.ask > 0)
    ) {
      rejectPendingOrder('No quote for symbol — wait for bid/ask');
      return;
    }
    const clickBid = liveQuote.bid;
    const clickAsk = liveQuote.ask;
    beginEntryOrder(side, symbol, qty, tol, side === 'long' ? clickAsk : clickBid);
    const req = {
      symbol,
      qty,
      tol,
      allowPartialFill,
      clickBid,
      clickAsk,
      smartEntryPricing: false,
      entrySampleMs: 0,
    };
    try {
      const result =
        side === 'long' ? await window.api.orderLong(req) : await window.api.orderShort(req);
      if (result.ok && result.orderId) acknowledgeOrder(result.orderId);
      else if (!result.ok && result.error) rejectPendingOrder(result.error);
    } catch (err) {
      rejectPendingOrder(err instanceof Error ? err.message : String(err));
    }
  };

  const entryLocked = inflightLock && isPendingOrderInFlight(pendingOrder);
  const entryDisabled = !tradingEnabled || entryLocked;

  return (
    <section className="panel panel--controls">
      <h2>Controls</h2>

      <div className="controls-scroll">
        <div className="field-row">
          <div className="field">
            <label htmlFor="qty">Qty</label>
            <input
              id="qty"
              type="number"
              min={1}
              step={1}
              value={qty}
              onChange={(e) => setQty(Number(e.target.value))}
            />
          </div>
          <div className="field">
            <label htmlFor="tol">Tol (USD)</label>
            <input
              id="tol"
              type="number"
              min={0}
              step={0.001}
              value={tol}
              title="Not applied by the platform's order engine yet (under review, apps/trader/REVIEW.md)"
              onChange={(e) => setTol(Number(e.target.value))}
            />
          </div>
        </div>
        <div className="field">
          <span className="field-label">Partial fill (Long / Short)</span>
          <div className="btn-row">
            <button
              type="button"
              className={`btn-toggle${allowPartialFill ? ' btn-toggle--active' : ''}`}
              aria-pressed={allowPartialFill}
              onClick={() => setAllowPartialFill(true)}
            >
              Allow
            </button>
            <button
              type="button"
              className={`btn-toggle${!allowPartialFill ? ' btn-toggle--active' : ''}`}
              aria-pressed={!allowPartialFill}
              onClick={() => setAllowPartialFill(false)}
            >
              Full only
            </button>
          </div>
        </div>
      </div>

      <div className="controls-actions">
        <div className="btn-row">
          <button
            type="button"
            className="btn-long"
            disabled={entryDisabled}
            title={
              entryLocked
                ? 'Order in flight'
                : longOrderPrice != null
                  ? `Long · limit at the ask ${money(longOrderPrice)}`
                  : 'No quote'
            }
            onClick={() => void place('long')}
          >
            <span className="btn-entry__label">Long</span>
            <span className="btn-entry__price">
              {longOrderPrice != null ? money(longOrderPrice) : '—'}
            </span>
          </button>
          <button
            type="button"
            className="btn-short"
            disabled={entryDisabled}
            title={
              entryLocked
                ? 'Order in flight'
                : shortOrderPrice != null
                  ? `Short · limit at the bid ${money(shortOrderPrice)}`
                  : 'No quote'
            }
            onClick={() => void place('short')}
          >
            <span className="btn-entry__label">Short</span>
            <span className="btn-entry__price">
              {shortOrderPrice != null ? money(shortOrderPrice) : '—'}
            </span>
          </button>
        </div>
      </div>
    </section>
  );
}
