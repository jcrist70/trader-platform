/**
 * A recorded session for the speed matrix (0.11.2): trades and 1-minute bars for one symbol, from the store's
 * day tape (live recording plus fills and imports) or a golden tape, cut to a window of the regular session.
 * Bars come from the tape's bars where it has them (Alpaca's official bars, or an MDX bundle's), else are
 * built from the trades.
 */
import type { Session, TapeBar, TapeTrade } from './harness.ts';
import { etOffset } from './harness.ts';
import { readTape } from '../../services/master/src/market/tape.ts';

export async function loadSession(symbolDir: string, day: string, symbol: string, window: { from: string; to: string }): Promise<Session> {
  const off = etOffset(day);
  const from = Date.parse(`${day}T${window.from}${off}`);
  const to = Date.parse(`${day}T${window.to}${off}`);
  const trades: TapeTrade[] = [];
  for (const r of await readTape(symbolDir, 'trades')) {
    const tMs = Date.parse(String(r.ts));
    if (tMs >= from && tMs < to) trades.push({ tMs, p: Number(r.price), s: Number(r.size) });
  }
  trades.sort((a, b) => a.tMs - b.tMs);
  const byTime = new Map<number, TapeBar>();
  for (const r of await readTape(symbolDir, 'bars')) {
    const t = Date.parse(String(r.t));
    if (!(t >= from && t < to)) continue;
    byTime.set(t / 1000, { time: t / 1000, open: Number(r.o), high: Number(r.h), low: Number(r.l), close: Number(r.c), volume: Number(r.v) });
  }
  if (!byTime.size) {
    for (const tr of trades) {
      const time = Math.floor(tr.tMs / 60_000) * 60;
      const b = byTime.get(time);
      if (!b) byTime.set(time, { time, open: tr.p, high: tr.p, low: tr.p, close: tr.p, volume: tr.s });
      else Object.assign(b, { high: Math.max(b.high, tr.p), low: Math.min(b.low, tr.p), close: tr.p, volume: b.volume + tr.s });
    }
  }
  const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
  if (!bars.length || !trades.length) throw new Error(`no trades or bars for ${symbol} ${day} ${window.from}–${window.to} in ${symbolDir}`);
  return { symbol, day, bars, trades };
}
