/**
 * Trading in the order engine (ADR-0001, the money path): picks the broker profile, applies the mode
 * guard and the risk gate, sends orders, follows the account's trade updates, and writes the execution
 * journal — append-only, one file per New York trading date, written only here (P4). Every order is
 * journaled with the client's click time, when it was sent, when the broker acknowledged it, and each
 * fill, so the other tools can see exactly where and when orders begin and end.
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Account, type BrokerProfile, type DayPnl, type Order, OrderRequest, type OrdersEvent, type Position } from '@tp/contracts';
import { HttpError, queryOf, readJson, type Route, type ServiceContext } from '@tp/service-kit';
import { AlpacaTrading, BrokerError, type BrokerKeys, normOrder, type TradeUpdate, TradeUpdatesStream, tradingStreamUrl } from './broker/alpaca.ts';
import { computeDayPnl } from './pnl.ts';
import { guardProfiles, loadProfiles } from './profiles.ts';

interface Risk {
  maxQty: number;
  maxNotional: number;
}
const DEFAULT_RISK: Risk = { maxQty: 1000, maxNotional: 50_000 };

const etDate = (d = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/** Midnight New York time today, as RFC 3339 UTC (for "today's orders"). */
function etMidnightIso(): string {
  const day = etDate();
  const noon = new Date(`${day}T12:00:00Z`);
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(noon).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const hours = Number(off.replace('GMT', '') || '0');
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), -hours)).toISOString();
}

interface Active {
  profile: BrokerProfile;
  broker: AlpacaTrading;
  stream: TradeUpdatesStream;
}

export class Trading {
  private active: Active | undefined;
  private state: { state: 'idle' | 'connecting' | 'live' | 'error'; message?: string } = { state: 'idle' };
  private refreshTimer: NodeJS.Timeout | undefined;
  private pickTimer: NodeJS.Timeout | undefined;
  private readonly sentAt = new Map<string, { clientTs?: string; sentTs: string }>();

  constructor(
    private readonly ctx: ServiceContext,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  start(): () => void {
    this.pick();
    // Profiles and keys can change while the engine runs; look again while nothing is usable.
    this.pickTimer = setInterval(() => {
      if (!this.active) this.pick();
    }, Number(this.env.TP_PROFILE_POLL_MS ?? 10_000));
    return () => {
      clearInterval(this.pickTimer);
      clearTimeout(this.refreshTimer);
      this.active?.stream.stop();
    };
  }

  // ------------------------------------------------------------ profile

  private keysFor(p: BrokerProfile): BrokerKeys | undefined {
    const raw = this.ctx.store.get(p.credentialRef);
    if (!raw) return undefined;
    try {
      const k = JSON.parse(raw) as BrokerKeys;
      return k.keyId && k.secret ? k : undefined;
    } catch {
      return undefined;
    }
  }

  private usable(): { profile: BrokerProfile; keys: BrokerKeys }[] {
    const profiles = loadProfiles(this.ctx.root);
    const status = guardProfiles(this.ctx.mode, profiles, (ref) => this.ctx.store.get(ref) !== undefined);
    return profiles
      .filter((p, i) => status[i]!.accepted)
      .map((p) => ({ profile: p, keys: this.keysFor(p) }))
      .filter((x): x is { profile: BrokerProfile; keys: BrokerKeys } => x.keys !== undefined);
  }

  private pick(): void {
    const first = this.usable()[0];
    if (!first) {
      this.setState('idle', `No usable broker profile in ${this.ctx.mode.toUpperCase()}. Run: pnpm profiles add paper-1 --account paper, with keys from pnpm secrets import <.env> --broker paper-1`);
      return;
    }
    if (this.active?.profile.id === first.profile.id) return;
    this.active?.stream.stop();
    const broker = new AlpacaTrading(first.profile.id, first.profile.account, first.keys, this.env);
    const stream = new TradeUpdatesStream(
      tradingStreamUrl(first.profile.account, this.env),
      first.keys,
      (u) => this.onUpdate(u),
      (state, message) => this.setState(state, message),
      this.ctx.log,
    );
    this.active = { profile: first.profile, broker, stream };
    stream.start();
    this.scheduleRefresh(0);
  }

  private setState(state: 'idle' | 'connecting' | 'live' | 'error', message?: string): void {
    this.state = { state, ...(message ? { message } : {}) };
    this.publish({ type: 'broker', state, ...(message ? { message } : {}), ...(this.active ? { profileId: this.active.profile.id } : {}) });
  }

  private publish(e: OrdersEvent): void {
    this.ctx.publish('orders', e);
  }

  // ------------------------------------------------------------ journal

  private journal(kind: string, fields: Record<string, unknown>): void {
    const dir = join(this.ctx.root, 'journal');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `${etDate()}.jsonl`), JSON.stringify({ ts: new Date().toISOString(), kind, ...fields }) + '\n');
  }

  // ------------------------------------------------------------ updates

  private onUpdate(u: TradeUpdate): void {
    const a = this.active;
    if (!a) return;
    const order = normOrder(u.order, a.profile.id);
    const sent = this.sentAt.get(order.clientOrderId);
    this.journal('update', {
      profileId: a.profile.id,
      event: u.event,
      orderId: order.id,
      clientOrderId: order.clientOrderId,
      symbol: order.symbol,
      side: order.side,
      status: order.status,
      brokerTs: u.timestamp,
      ...(u.qty != null ? { qty: u.qty } : {}),
      ...(u.price != null ? { price: u.price } : {}),
      ...(u.positionQty != null ? { positionQty: u.positionQty } : {}),
      ...(sent ? { clientTs: sent.clientTs, sentTs: sent.sentTs } : {}),
    });
    this.publish({ type: 'order', event: u.event, order, ts: u.timestamp });
    if ((u.event === 'fill' || u.event === 'partial_fill') && u.qty != null && u.price != null) {
      this.publish({
        type: 'fill',
        orderId: order.id,
        symbol: order.symbol,
        side: order.side,
        qty: u.qty,
        price: u.price,
        ts: u.timestamp,
        ...(u.positionQty != null ? { positionQty: u.positionQty } : {}),
      });
      this.scheduleRefresh(250);
    }
  }

  private scheduleRefresh(ms: number): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refresh(), ms);
  }

  private async refresh(): Promise<void> {
    const a = this.active;
    if (!a) return;
    try {
      const [positions, account, orders] = await Promise.all([a.broker.getPositions(), a.broker.getAccount(), a.broker.getOrders('all', etMidnightIso())]);
      this.publish({ type: 'positions', positions });
      this.publish({ type: 'account', account });
      this.publish({ type: 'pnl', pnl: computeDayPnl(etDate(), orders, positions) });
    } catch (err) {
      this.ctx.log('broker_refresh_error', { message: (err as Error).message });
    }
  }

  // ------------------------------------------------------------ rules and risk gate

  private risk(): Risk {
    const file = join(this.ctx.root, 'config', 'risk.json');
    if (!existsSync(file)) return DEFAULT_RISK;
    try {
      return { ...DEFAULT_RISK, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<Risk>) };
    } catch {
      return DEFAULT_RISK;
    }
  }

  private async gate(req: OrderRequest): Promise<{ active: Active } | { refuse: string; status: number }> {
    const a = this.active;
    if (!a) return { refuse: this.state.message ?? 'No usable broker profile.', status: 409 };
    if (req.profileId && req.profileId !== a.profile.id) {
      const ok = this.usable().some((u) => u.profile.id === req.profileId);
      return { refuse: ok ? `profile ${req.profileId} is usable but not active; only ${a.profile.id} trades in this rev` : `profile ${req.profileId} is not usable in ${this.ctx.mode.toUpperCase()}`, status: 409 };
    }
    if (req.type === 'limit' && req.limitPrice == null) return { refuse: 'a limit order needs a limit price', status: 422 };
    if (req.type === 'market' && req.limitPrice != null) return { refuse: 'a market order takes no limit price', status: 422 };
    if (req.extendedHours && !(req.type === 'limit' && req.timeInForce === 'day')) {
      return { refuse: 'extended hours needs a limit order with time in force day', status: 422 };
    }
    const r = this.risk();
    if (req.qty > r.maxQty) return { refuse: `quantity ${req.qty} is over this instance's limit of ${r.maxQty} shares per order (config/risk.json)`, status: 422 };
    const price = req.type === 'limit' ? req.limitPrice : await a.broker.latestPrice(req.symbol);
    if (price == null) return { refuse: `no current price for ${req.symbol} to check the order's value; use a limit order`, status: 422 };
    const notional = price * req.qty;
    if (notional > r.maxNotional) {
      return { refuse: `order value $${notional.toFixed(0)} is over this instance's limit of $${r.maxNotional} per order (config/risk.json)`, status: 422 };
    }
    return { active: a };
  }

  // ------------------------------------------------------------ routes

  routes(): Route[] {
    const broker = () => {
      if (!this.active) throw new HttpError(409, this.state.message ?? 'No usable broker profile.');
      return this.active.broker;
    };
    const wrap = async <T>(fn: () => Promise<T>) => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof BrokerError) throw new HttpError(502, err.message);
        throw err;
      }
    };
    return [
      {
        method: 'GET',
        path: '/v1/broker',
        auth: true,
        handler: async () => {
          let account: Account | undefined;
          let accountError: string | undefined;
          if (this.active) {
            try {
              account = await this.active.broker.getAccount();
            } catch (err) {
              accountError = (err as Error).message;
            }
          }
          return {
            status: 200,
            body: {
              ...this.state,
              ...(this.active ? { profile: this.active.profile } : {}),
              ...(account ? { account } : {}),
              ...(accountError ? { accountError } : {}),
              risk: this.risk(),
            },
          };
        },
      },
      {
        method: 'GET',
        path: '/v1/pnl',
        auth: true,
        handler: async () => {
          const b = broker();
          const [orders, positions] = await wrap(() => Promise.all([b.getOrders('all', etMidnightIso()), b.getPositions()]));
          return { status: 200, body: computeDayPnl(etDate(), orders, positions) satisfies DayPnl };
        },
      },
      { method: 'GET', path: '/v1/positions', auth: true, handler: async () => ({ status: 200, body: { positions: await wrap<Position[]>(() => broker().getPositions()) } }) },
      {
        method: 'GET',
        path: '/v1/orders',
        auth: true,
        handler: async (req) => {
          const status = queryOf(req).get('status') === 'all' ? 'all' : 'open';
          return { status: 200, body: { orders: await wrap<Order[]>(() => broker().getOrders(status, etMidnightIso())) } };
        },
      },
      {
        method: 'POST',
        path: '/v1/orders',
        auth: true,
        handler: async (req) => {
          const parsed = OrderRequest.safeParse(await readJson(req));
          if (!parsed.success) throw new HttpError(422, parsed.error.issues.map((i) => `${i.path.join('.') || 'order'}: ${i.message}`).join('; '));
          const o = parsed.data;
          const clientOrderId = `tp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
          this.journal('request', { clientOrderId, clientTs: o.clientTs, request: o });
          const g = await this.gate(o);
          if ('refuse' in g) {
            this.journal('refused', { clientOrderId, clientTs: o.clientTs, reason: g.refuse });
            throw new HttpError(g.status, g.refuse);
          }
          const sentTs = new Date().toISOString();
          this.sentAt.set(clientOrderId, { ...(o.clientTs ? { clientTs: o.clientTs } : {}), sentTs });
          if (this.sentAt.size > 5000) this.sentAt.delete(this.sentAt.keys().next().value as string);
          this.journal('sent', { clientOrderId, clientTs: o.clientTs, sentTs, profileId: g.active.profile.id, account: g.active.profile.account });
          try {
            const order = await g.active.broker.placeOrder({
              symbol: o.symbol,
              side: o.side,
              qty: o.qty,
              type: o.type,
              ...(o.limitPrice != null ? { limitPrice: o.limitPrice } : {}),
              timeInForce: o.timeInForce,
              extendedHours: o.extendedHours,
              clientOrderId,
            });
            this.journal('accepted', { clientOrderId, orderId: order.id, status: order.status, ackTs: new Date().toISOString(), ackMs: Date.now() - Date.parse(sentTs) });
            return { status: 201, body: { order } };
          } catch (err) {
            this.journal('broker_error', { clientOrderId, message: (err as Error).message });
            if (err instanceof BrokerError) throw new HttpError(err.status === 403 || err.status === 422 ? 422 : 502, err.message);
            throw err;
          }
        },
      },
      {
        method: 'POST',
        path: '/v1/orders/cancel',
        auth: true,
        handler: async (req) => {
          const { id } = await readJson<{ id?: string }>(req);
          if (!id) throw new HttpError(400, 'id is required');
          this.journal('cancel_request', { orderId: id });
          await wrap(() => broker().cancelOrder(id));
          return { status: 202, body: { id } };
        },
      },
      // Flatten (0.6.1): closing reduces risk, so it is not limited by the risk gate, only journaled.
      {
        method: 'POST',
        path: '/v1/positions/close',
        auth: true,
        handler: async (req) => {
          const { symbol, clientTs } = await readJson<{ symbol?: string; clientTs?: string }>(req);
          if (!symbol || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) throw new HttpError(400, 'symbol is required');
          const b = broker();
          this.journal('flatten_request', { symbol, clientTs, profileId: this.active?.profile.id });
          try {
            const order = await b.closePosition(symbol);
            this.journal('flatten_sent', { symbol, clientTs, orderId: order.id, side: order.side, qty: order.qty, ackTs: new Date().toISOString() });
            return { status: 201, body: { order } };
          } catch (err) {
            this.journal('broker_error', { symbol, action: 'flatten', message: (err as Error).message });
            if (err instanceof BrokerError) throw new HttpError(err.status === 404 ? 404 : err.status === 403 || err.status === 422 ? 422 : 502, err.status === 404 ? `no open ${symbol} position` : err.message);
            throw err;
          }
        },
      },
      {
        method: 'POST',
        path: '/v1/positions/close-all',
        auth: true,
        handler: async (req) => {
          const { clientTs } = await readJson<{ clientTs?: string }>(req);
          this.journal('flatten_all_request', { clientTs, profileId: this.active?.profile.id });
          const results = await wrap(() => broker().closeAll());
          this.journal('flatten_all_sent', { clientTs, results: results.map((r) => ({ symbol: r.symbol, status: r.status, orderId: r.order?.id, message: r.message })) });
          return { status: 201, body: { results } };
        },
      },
    ];
  }
}
