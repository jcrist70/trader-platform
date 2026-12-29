/**
 * tradeStat's routes on the master (0.17.0): the store's catalog, and the record's trades with their timing
 * and decision measures. Nothing here changes the tapes or the record; counting a tape (0.24.0) writes its
 * summary beside the store (index/).
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { storeRoot } from '@tp/instance';
import { HttpError, queryOf, type Route, type ServiceContext } from '@tp/service-kit';
import { BuiltinCatalog, type CatalogEngine } from '../catalog/catalog.ts';
import type { RecordStore } from '../record/record.ts';
import { StoreMarket } from './market.ts';
import { statDay } from './trades.ts';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function statRoutes(ctx: ServiceContext, record: RecordStore): Route[] {
  const store = () => storeRoot();
  // 0.24.0: the counts live beside the store (index/), not in the instance; the old state/catalog.json goes.
  rmSync(join(ctx.root, 'state', 'catalog.json'), { force: true });
  const catalog: CatalogEngine = new BuiltinCatalog(store);
  const market = new StoreMarket(store);
  return [
    {
      method: 'GET',
      path: '/v1/catalog',
      auth: true,
      handler: async (req) => {
        const q = queryOf(req);
        for (const k of ['day', 'from', 'to'] as const) if (q.get(k) && !DAY.test(q.get(k)!)) throw new HttpError(400, `${k} is YYYY-MM-DD`);
        // count=1: count the chosen rows' tapes that have no summary yet (once; kept beside the store).
        const rows = await catalog.rows({ ...(q.get('feed') ? { feed: q.get('feed')! } : {}), ...(q.get('symbol') ? { symbol: q.get('symbol')! } : {}), ...(q.get('day') ? { day: q.get('day')! } : {}), ...(q.get('from') ? { from: q.get('from')! } : {}), ...(q.get('to') ? { to: q.get('to')! } : {}) }, { count: q.get('count') === '1' });
        return { status: 200, body: { engine: catalog.name, store: store(), rows } };
      },
    },
    {
      method: 'GET',
      path: '/v1/stat/days',
      auth: true,
      handler: () => ({ status: 200, body: { days: record.days() } }),
    },
    {
      method: 'GET',
      path: '/v1/stat/trades',
      auth: true,
      handler: async (req) => {
        const q = queryOf(req);
        const day = q.get('day') ?? '';
        if (!DAY.test(day)) throw new HttpError(400, 'day is YYYY-MM-DD (New York): the record day');
        const out = await statDay(day, record.read(day), market);
        const screen = q.get('screen');
        const account = q.get('account');
        if (screen || account) {
          out.trades = out.trades.filter((t) => (!screen || t.screen === screen) && (!account || t.account === account));
          out.orders = out.orders.filter((o) => (!screen || o.screen === screen) && (!account || o.account === account));
        }
        return { status: 200, body: out };
      },
    },
  ];
}
