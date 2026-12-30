/** The platform's tools in the community (0.18.5; for everyone from 0.20.0, ADR-0027). */
import type { Mode } from '@tp/contracts';
import type { ApiRoute } from './lan.ts';

export const TOOLS = [
  { id: 'trader', path: '/trader', label: 'Live Trader', hint: 'Your own Alpaca account: chart, orders, positions and the ledger. Paper first.', prodOk: true },
  // On AWS the platform runs as PROD only, and the tutor trades nothing real (the simulator account), so it is on there too (0.21.0).
  { id: 'tutor', path: '/tutor', label: 'Tutor', hint: 'Practise on a replayed day with your own simulator account.', prodOk: true },
  { id: 'stat', path: '/stat#page=data', label: 'Trade Stats', hint: 'Your stored days and your trades on their candles, with timing measures.', prodOk: true },
  { id: 'trendstat', path: '/stat#page=studies', label: 'Trend Stats', hint: 'The platform’s statistics research (trendstat): run its studies and read its findings on your own data.', prodOk: true },
  // R3, first slice (0.25.0): a strategy trades a replayed day on the simulator account.
  { id: 'agent', path: '/agent', label: 'Trade Agent', hint: 'A strategy trades a replayed day on your simulator account, with its reasons for every candle.', prodOk: true },
  // The owner's quick-dev page (ADR-0012): the owner's only, here and at the gateway (0.24.8).
  { id: 'desk', path: '/desk', label: 'Desk', hint: 'Your accounts, ledger, record, services and data. Only you, the owner, see it.', prodOk: true, owner: true },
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
      handler: (r) => ({
        body: {
          running: true,
          mode,
          tools: TOOLS.filter((t) => !('owner' in t) || r.me?.role === 'owner').map((t) => ({ id: t.id, label: t.label, hint: t.hint, available: t.path !== null && (mode !== 'prod' || t.prodOk), soon: t.path === null, url: t.path })),
        },
      }),
    },
  ];
}
