/** The platform's tools in the community (0.18.5; for everyone from 0.20.0, ADR-0027). */
import type { Mode } from '@tp/contracts';
import type { ApiRoute } from './lan.ts';

export const TOOLS = [
  { id: 'trader', path: '/trader', label: 'Live Trader', hint: 'Your own Alpaca account: chart, orders, positions and the ledger. Paper first.', prodOk: true },
  // On AWS the platform runs as PROD only, and the tutor trades nothing real (the simulator account), so it is on there too (0.21.0).
  { id: 'tutor', path: '/tutor', label: 'Tutor', hint: 'Practise on a replayed day with your own simulator account.', prodOk: true },
  { id: 'stat', path: '/stat#page=data', label: 'tradeStat', hint: 'Your stored days and your trades on their candles, with timing measures.', prodOk: true },
  { id: 'trendstat', path: '/stat#page=studies', label: 'trendstat studies', hint: 'Run and read trendstat’s studies and findings on your own data.', prodOk: true },
  { id: 'desk', path: '/desk', label: 'Desk', hint: 'Your accounts, ledger, record, services and data.', prodOk: true },
] as const;

/**
 * The tools for everyone (0.20.0, ADR-0027): each person's own, in their own cell, through the gateway. The links
 * are the gateway's own paths on this same address; the community never holds a token and never reaches a cell.
 */
export function toolRoutes(_root: string, mode: Mode): ApiRoute[] {
  return [
    {
      method: 'GET',
      path: /^\/api\/tools$/,
      who: 'member',
      handler: () => ({
        body: {
          running: true,
          mode,
          tools: TOOLS.map((t) => ({ id: t.id, label: t.label, hint: t.hint, available: mode !== 'prod' || t.prodOk, url: t.path })),
        },
      }),
    },
  ];
}
