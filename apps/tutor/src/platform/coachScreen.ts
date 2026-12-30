/**
 * What the coach is told of a practice screen (0.26.0): shared by the Tutor's and Trade Agent's Coach tabs, so both
 * tell it the same things in the same words. Plain text, built when a question is sent.
 *
 * Never past the replay's clock: finished candles, and the forming one only as far as it has formed on the screen.
 * (Until 0.25.1 the Tutor sent the recorded candle of the current minute, with its final high, low and close.)
 */
export interface ScreenBar {
  /** Unix seconds, the candle's start. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  partial?: boolean;
}
export interface ScreenRow {
  side: string;
  qty: number;
  entryAvg: number;
  exitAvg?: number;
  realizedPl?: number;
  status: string;
  /** The replayed session's time of the entry and the exit. */
  entryBarTimeMs?: number;
  exitBarTimeMs?: number;
}

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
/** New York day and time of a moment. */
export function et(ms: number): { day: string; hm: string; hms: string } {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, hms: `${p.hour}:${p.minute}:${p.second}` };
}

export const replayTime = (simNowMs: number | null): string => (simNowMs != null ? `replay time ${et(simNowMs).hms} ET` : 'no replay started on this screen yet');

/** Every trade in the ledger, oldest first, with the replayed session's times (the screens keep it newest first). */
export function ledgerText(rows: readonly ScreenRow[], date: string): string {
  if (!rows.length) return 'No trades in the ledger.';
  const at = (ms: number | undefined) => {
    if (ms == null) return '(time not known)';
    const t = et(ms);
    return t.day === date ? t.hms : `${t.day} ${t.hms}`;
  };
  return `The ledger, oldest first (New York time of the replayed day):\n${[...rows]
    .reverse()
    .map((r) => `${r.side} ${r.qty}: in ${at(r.entryBarTimeMs)} @ ${r.entryAvg}${r.status === 'closed' ? `, out ${at(r.exitBarTimeMs)} @ ${r.exitAvg ?? '?'}, P/L $${r.realizedPl?.toFixed(2) ?? '?'}` : ' (open)'}`)
    .join('\n')}`;
}

/** The regular session's one-minute candles shown so far. */
export function candlesText(bars: readonly ScreenBar[], live: ScreenBar | null | undefined, simNowMs: number | null): string {
  if (simNowMs == null) return '';
  const line = (b: ScreenBar) => `${et(b.time * 1000).hm} ${b.open} ${b.high} ${b.low} ${b.close} ${b.volume}`;
  const seen = bars.filter((b) => (b.time + 60) * 1000 <= simNowMs && et(b.time * 1000).hm >= '09:30');
  const forming = live?.partial && live.time * 1000 <= simNowMs && !seen.some((b) => b.time === live.time) ? live : undefined;
  if (!seen.length && !forming) return '';
  return `The one-minute candles they have seen since the open (time open high low close volume); nothing after them is known to you or to them:\n${[...seen.map(line), ...(forming ? [`${line(forming)} (still forming)`] : [])].join('\n')}`;
}

/** The headlines window (0.20.4): the replayed symbol, from that New York day's midnight to the replay's time. */
export function newsWindow(symbol: string, simNowMs: number | null): { symbol: string; start: string; end: string } | undefined {
  if (simNowMs == null || !symbol) return undefined;
  const [h, m] = et(simNowMs).hm.split(':').map(Number);
  const start = simNowMs - ((h ?? 0) * 60 + (m ?? 0)) * 60_000 - (simNowMs % 60_000);
  return { symbol: symbol.toUpperCase(), start: new Date(start).toISOString(), end: new Date(simNowMs).toISOString() };
}
