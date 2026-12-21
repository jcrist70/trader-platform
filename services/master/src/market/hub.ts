/**
 * Market hub (master component, ADR-0001): one Alpaca stream for every client, fanned out on the
 * `market` channel. The watch list lives in `<instance>/config/market.json`, so a restart resubscribes
 * by itself (P2). Quotes are coalesced per symbol to at most one per 100 ms; the latest always goes out.
 *
 * SIP fallback: when the key's plan has no SIP access (stream error 409, or REST refusing recent SIP
 * data), the hub switches the stream, snapshots, and bars to IEX together, says so in the status, and
 * remembers it in market.json. Every 30 minutes it asks the REST API whether SIP works now (this does
 * not use the key's one stream connection) and switches back when it does.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MarketBars, type MarketQuote, type MarketSnapshot, type MarketStatus, type MarketTrade, Symbol as SymbolSchema } from '@tp/contracts';
import { replaceFile } from '@tp/instance';
import { HttpError, queryOf, readJson, type Route, type ServiceContext } from '@tp/service-kit';
import { listTapes, Recorder } from './recorder.ts';
import { ALPACA_DATA_URL, ALPACA_STREAM_URL, AlpacaRestError, AlpacaStream, type DataKeys, type Feed, fetchBars, fetchSnapshot, isNoSip } from './alpaca.ts';

const QUOTE_INTERVAL_MS = 100;
const MAX_SYMBOLS = 30;

type Fallback = NonNullable<MarketStatus['fallback']>;
interface MarketConfig {
  feed: Feed;
  watch: string[];
  fallback?: Fallback;
}

export class MarketHub {
  private readonly file: string;
  private config: MarketConfig;
  private status: MarketStatus;
  private stream: AlpacaStream;
  private readonly pendingQuotes = new Map<string, MarketQuote>();
  private readonly lastQuote = new Map<string, MarketQuote>();
  private readonly lastTrade = new Map<string, MarketTrade>();
  private flushTimer: NodeJS.Timeout | undefined;
  private keyWatch: NodeJS.Timeout | undefined;
  private sipProbe: NodeJS.Timeout | undefined;
  private readonly recorder: Recorder;

  constructor(
    private readonly ctx: ServiceContext,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.file = join(ctx.root, 'config', 'market.json');
    this.config = this.load();
    this.status = this.makeStatus('idle');
    this.recorder = new Recorder(ctx.mode, ctx.log, env);
    this.stream = this.makeStream(this.feed);
  }

  /** The feed in use: the configured one, or IEX while falling back. */
  get feed(): Feed {
    return this.config.fallback ? 'iex' : this.config.feed;
  }

  private makeStatus(state: MarketStatus['state'], message?: string): MarketStatus {
    return {
      type: 'status',
      provider: 'alpaca',
      feed: this.feed,
      state,
      ...(message ? { message } : {}),
      symbols: [...this.config.watch],
      since: new Date().toISOString(),
      ...(this.config.fallback ? { fallback: this.config.fallback } : {}),
    };
  }

  private makeStream(feed: Feed): AlpacaStream {
    return new AlpacaStream(ALPACA_STREAM_URL(feed, this.env), feed, () => this.keys(), {
      onTrade: (t) => {
        this.lastTrade.set(t.symbol, t);
        this.recorder.trade(t);
        this.ctx.publish('market', t);
      },
      onQuote: (q) => {
        this.lastQuote.set(q.symbol, q);
        this.recorder.quote(q); // every raw quote is recorded; only the published stream is coalesced
        this.pendingQuotes.set(q.symbol, q);
      },
      onBar: (b) => {
        this.recorder.bar(b);
        this.ctx.publish('market', b);
      },
      onState: (state, message) => this.setState(state, message),
      onError: (code) => {
        if (code !== 409 || feed !== 'sip') return false;
        queueMicrotask(() => this.useFallback('The Alpaca stream refused SIP for this key (plan without SIP).'));
        return true;
      },
      log: this.ctx.log,
    });
  }

  /** Switch everything to IEX because this key has no SIP access. */
  private useFallback(reason: string): void {
    if (this.config.fallback || this.config.feed !== 'sip') return;
    this.config.fallback = { from: 'sip', to: 'iex', reason, since: new Date().toISOString() };
    this.save();
    this.ctx.log('market_feed_fallback', { reason });
    this.switchStream();
  }

  /** Back to SIP once the key has it. */
  private clearFallback(): void {
    if (!this.config.fallback) return;
    delete this.config.fallback;
    this.save();
    this.ctx.log('market_feed_restored', { feed: this.config.feed });
    this.switchStream();
  }

  private switchStream(): void {
    this.stream.stop();
    this.stream = this.makeStream(this.feed);
    this.status = this.makeStatus('connecting');
    this.ctx.publish('market', this.status);
    this.apply();
  }

  private async probeSip(): Promise<void> {
    const keys = this.keys();
    if (!this.config.fallback || !keys) return;
    try {
      await fetchSnapshot(ALPACA_DATA_URL(this.env), keys, this.config.watch[0] ?? 'SPY', 'sip');
      this.clearFallback();
    } catch (err) {
      if (!isNoSip(err)) this.ctx.log('sip_probe_error', { message: (err as Error).message });
    }
  }

  start(): () => void {
    const stopRecorder = this.recorder.start();
    this.flushTimer = setInterval(() => this.flushQuotes(), QUOTE_INTERVAL_MS);
    this.apply();
    // Keys can be imported while the master runs; look again every 10 s while they are missing.
    this.keyWatch = setInterval(() => {
      if (this.status.state === 'no-keys' && this.keys()) this.apply();
    }, Number(this.env.TP_MARKET_KEY_POLL_MS ?? 10_000));
    this.sipProbe = setInterval(() => void this.probeSip(), Number(this.env.TP_SIP_PROBE_MS ?? 30 * 60_000));
    return () => {
      clearInterval(this.flushTimer);
      clearInterval(this.keyWatch);
      clearInterval(this.sipProbe);
      this.stream.stop();
      stopRecorder();
    };
  }

  // ------------------------------------------------------------ state

  private load(): MarketConfig {
    let saved: Partial<MarketConfig> = {};
    if (existsSync(this.file)) {
      try {
        saved = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<MarketConfig>;
      } catch {
        saved = {};
      }
    }
    const envFeed = this.env.TP_DATA_FEED;
    const feed: Feed = envFeed === 'iex' || envFeed === 'sip' ? envFeed : saved.feed === 'iex' ? 'iex' : 'sip';
    const watch = (saved.watch ?? []).filter((s) => SymbolSchema.safeParse(s).success);
    const fallback = feed === 'sip' && saved.fallback?.from === 'sip' ? saved.fallback : undefined;
    return { feed, watch, ...(fallback ? { fallback } : {}) };
  }

  private save(): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.config, null, 2) + '\n');
    replaceFile(tmp, this.file);
  }

  private keys(): DataKeys | undefined {
    const raw = this.ctx.store.get('data.alpaca');
    if (!raw) return undefined;
    try {
      const k = JSON.parse(raw) as DataKeys;
      return k.keyId && k.secret ? k : undefined;
    } catch {
      return undefined;
    }
  }

  private setState(state: MarketStatus['state'], message?: string): void {
    if (state === this.status.state && message === this.status.message && this.status.feed === this.feed) return;
    this.status = this.makeStatus(state, message);
    this.recorder.streamState(state === 'live', this.feed, this.config.watch, message ?? state);
    this.ctx.log('market_state', { state, message, feed: this.feed });
    this.ctx.publish('market', this.status);
  }

  private apply(): void {
    if (this.config.watch.length && !this.keys()) {
      this.setState('no-keys', 'No market-data key in this instance. Run: pnpm secrets import <path to .env> --data alpaca');
      return;
    }
    this.stream.setSymbols(this.config.watch);
    // Keep the published symbol list and feed current even when the state does not change.
    this.status = { ...this.makeStatus(this.status.state, this.status.message), since: this.status.since };
    this.ctx.publish('market', this.status);
  }

  private flushQuotes(): void {
    if (!this.pendingQuotes.size) return;
    for (const q of this.pendingQuotes.values()) this.ctx.publish('market', q);
    this.pendingQuotes.clear();
  }

  watch(symbol: string, on: boolean): MarketStatus {
    const s = SymbolSchema.safeParse(symbol.trim().toUpperCase());
    if (!s.success) throw new HttpError(400, `"${symbol}" is not a symbol`);
    const set = new Set(this.config.watch);
    if (on) {
      if (!set.has(s.data) && set.size >= MAX_SYMBOLS) throw new HttpError(400, `the watch list holds at most ${MAX_SYMBOLS} symbols`);
      set.add(s.data);
    } else set.delete(s.data);
    this.config.watch = [...set];
    this.save();
    this.apply();
    return this.status;
  }

  // ------------------------------------------------------------ REST

  routes(): Route[] {
    const requireKeys = () => {
      const k = this.keys();
      if (!k) throw new HttpError(409, 'No market-data key in this instance. Run: pnpm secrets import <path to .env> --data alpaca');
      return k;
    };
    const symbolParam = (req: Parameters<Route['handler']>[0]) => {
      const s = SymbolSchema.safeParse((queryOf(req).get('symbol') ?? '').toUpperCase());
      if (!s.success) throw new HttpError(400, 'symbol is required, e.g. ?symbol=RGTI');
      return s.data;
    };
    // Every REST call runs on the feed in use; a no-SIP refusal switches the hub to IEX and retries once.
    const rest = async <T>(fn: (feed: Feed) => Promise<T>) => {
      try {
        return await fn(this.feed);
      } catch (err) {
        if (isNoSip(err) && this.feed === 'sip') {
          this.useFallback('Alpaca refused recent SIP data for this key (plan without SIP).');
          return await rest(fn);
        }
        if (err instanceof AlpacaRestError) throw new HttpError(502, err.message);
        throw err;
      }
    };
    return [
      {
        method: 'GET',
        path: '/v1/market',
        auth: true,
        handler: () => ({
          status: 200,
          body: {
            status: this.status,
            latest: Object.fromEntries(this.config.watch.map((s) => [s, { trade: this.lastTrade.get(s), quote: this.lastQuote.get(s) }])),
          },
        }),
      },
      { method: 'GET', path: '/v1/recorder', auth: true, handler: () => ({ status: 200, body: this.recorder.status() }) },
      { method: 'GET', path: '/v1/tapes', auth: true, handler: () => ({ status: 200, body: { store: this.recorder.status().store, tapes: listTapes(this.recorder.status().store) } }) },
      {
        method: 'POST',
        path: '/v1/market/watch',
        auth: true,
        handler: async (req) => {
          const body = await readJson<{ symbol?: string; watch?: boolean }>(req);
          return { status: 200, body: this.watch(String(body.symbol ?? ''), body.watch !== false) };
        },
      },
      {
        method: 'GET',
        path: '/v1/market/bars',
        auth: true,
        handler: async (req) => {
          const symbol = symbolParam(req);
          const date = queryOf(req).get('date') ?? undefined;
          let used: Feed = this.feed;
          const bars = await rest((feed) => ((used = feed), fetchBars(ALPACA_DATA_URL(this.env), requireKeys(), symbol, feed, date)));
          return { status: 200, body: MarketBars.parse({ symbol, feed: used, bars }) };
        },
      },
      {
        method: 'GET',
        path: '/v1/market/snapshot',
        auth: true,
        handler: async (req) => {
          const symbol = symbolParam(req);
          const snap: MarketSnapshot = await rest((feed) => fetchSnapshot(ALPACA_DATA_URL(this.env), requireKeys(), symbol, feed));
          return { status: 200, body: snap };
        },
      },
    ];
  }
}
