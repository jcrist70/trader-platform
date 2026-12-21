/**
 * Day P/L (0.6.2): realized P/L from today's fills, matched first-in, first-out per symbol, long and
 * short alike, plus each open position's unrealized P/L. A position carried in from a previous day
 * enters at its previous close (Alpaca's lastday_price), the usual day-P/L convention; if that price is
 * unknown the carried shares are left out and the result says so.
 */
import type { DayPnl, Order, Position } from '@tp/contracts';

interface Lot {
  qty: number; // positive long, negative short
  price: number;
}

export function computeDayPnl(day: string, orders: Order[], positions: Position[]): DayPnl {
  const fills = orders
    .filter((o) => o.filledQty > 0 && o.filledAvgPrice != null)
    .sort((a, b) => (a.filledAt ?? a.createdAt).localeCompare(b.filledAt ?? b.createdAt));
  const symbols = new Set([...fills.map((o) => o.symbol), ...positions.map((p) => p.symbol)]);
  const notes: string[] = [];
  const perSymbol: DayPnl['perSymbol'] = [];

  for (const symbol of [...symbols].sort()) {
    const mine = fills.filter((o) => o.symbol === symbol);
    const pos = positions.find((p) => p.symbol === symbol);
    const netToday = mine.reduce((a, o) => a + (o.side === 'buy' ? o.filledQty : -o.filledQty), 0);
    const carried = (pos?.qty ?? 0) - netToday;
    const lots: Lot[] = [];
    if (carried !== 0) {
      if (pos?.lastdayPrice != null) lots.push({ qty: carried, price: pos.lastdayPrice });
      else notes.push(`${symbol}: ${carried} shares carried from a previous day are left out (no previous close)`);
    }
    let realized = 0;
    let traded = 0;
    let closed = 0;
    for (const o of mine) {
      let q = o.side === 'buy' ? o.filledQty : -o.filledQty;
      const p = o.filledAvgPrice!;
      traded += o.filledQty;
      // Close opposite lots first, oldest first.
      while (q !== 0 && lots.length && Math.sign(lots[0]!.qty) !== Math.sign(q)) {
        const lot = lots[0]!;
        const m = Math.min(Math.abs(q), Math.abs(lot.qty));
        realized += lot.qty > 0 ? (p - lot.price) * m : (lot.price - p) * m;
        closed += m;
        lot.qty += lot.qty > 0 ? -m : m;
        q += q > 0 ? -m : m;
        if (lot.qty === 0) lots.shift();
      }
      if (q !== 0) lots.push({ qty: q, price: p });
    }
    const unrealized = pos?.unrealizedPl ?? 0;
    perSymbol.push({ symbol, realized: round(realized), unrealized: round(unrealized), closed, traded, openQty: pos?.qty ?? 0 });
  }
  const realized = round(perSymbol.reduce((a, s) => a + s.realized, 0));
  const unrealized = round(perSymbol.reduce((a, s) => a + s.unrealized, 0));
  return { day, realized, unrealized, total: round(realized + unrealized), perSymbol, ...(notes.length ? { notes } : {}) };
}

const round = (n: number) => Math.round(n * 100) / 100;
