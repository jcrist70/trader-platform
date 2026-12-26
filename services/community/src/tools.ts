/**
 * The platform's tools in the community (0.18.5, ADR-0026): the owner's Tools menu. The community only knows
 * where the master answers (its run record: a port, no token) and links to the master's /open page, which
 * signs the owner's browser in with the master's own cookie. The community never holds a token, and the links
 * work only on the Mac the platform runs on.
 */
import type { Mode } from '@tp/contracts';
import { readServiceRecord } from '@tp/instance';
import type { ApiRoute } from './lan.ts';

export const TOOLS = [
  { id: 'trader', app: 'trader', label: 'Live Trader', hint: 'Your Alpaca account: chart, orders, positions and the ledger. Real orders on a live account.', prodOk: true },
  { id: 'tutor', app: 'tutor', label: 'Tutor', hint: 'Practise on a replayed day with the simulator account (DEV only).', prodOk: false },
  { id: 'stat', app: 'stat', page: 'data', label: 'tradeStat', hint: 'Your stored days and your trades on their candles, with timing measures.', prodOk: true },
  { id: 'trendstat', app: 'stat', page: 'studies', label: 'trendstat studies', hint: 'Run and read trendstat’s studies and findings (in tradeStat).', prodOk: true },
  { id: 'desk', app: 'desk', label: 'Desk', hint: 'Accounts, the ledger, the record, services and data.', prodOk: true },
] as const;

export function toolRoutes(root: string, mode: Mode): ApiRoute[] {
  return [
    {
      method: 'GET',
      path: /^\/api\/tools$/,
      who: 'owner',
      handler: () => {
        const master = readServiceRecord(root, 'master');
        const base = master ? `http://127.0.0.1:${master.port}` : null;
        return {
          body: {
            running: !!master,
            mode,
            tools: TOOLS.map((t) => ({
              id: t.id,
              label: t.label,
              hint: t.hint,
              available: !!base && (mode !== 'prod' || t.prodOk),
              url: base ? `${base}/open?app=${t.app}${'page' in t ? `&page=${t.page}` : ''}` : null,
            })),
          },
        };
      },
    },
  ];
}
