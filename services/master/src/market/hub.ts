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
import { type MarketBar, MarketBars, type MarketQuote, type MarketSnapshot, type MarketStatus, type MarketTrade, type ReplayStatus, Symbol as SymbolSchema } from '@tp/contracts';
import { replaceFile } from '@tp/instance';
import { HttpError, queryOf, readJson, type Route, type ServiceContext } from '@tp/service-kit';
import { etDay, listTapes, Recorder } from './recorder.ts';
import { goldenDir, listGolden, verifyGolden } from './golden.ts';
import { History } from './history.ts';
import { Replay, replayAllowed, replayDays } from './replay.ts';
import { readTape } from './tape.ts';
import { dualVolFromAggressor, dualVolFromLeeReady, dualVolFromTrades } from '../../../../apps/trader/src/shared/dualVolume.ts';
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
  /** A recorded session playing back (DEV and TEST). While set, it, not the live stream, feeds the channel. */
  private replay: Replay | undefined;
  /** What else hears the replay as it plays (0.16.0: the simulator fills against it). */
  private replayTap: { quote: (q: MarketQuote) => void; trade: (t: MarketTrade) => void; status: (s: ReplayStatus) => void } | undefined;

  tapReplay(tap: NonNullable<MarketHub['replayTap']>): void {
    this.replayTap = tap;
  }
  /** Fills from Alpaca history (0.9.4): the master holds the data key, so the master fetches. */
  readonly history: History;
  private afterCloseTimer: NodeJS.Timeout | undefined;
  private afterCloseDone = '';

  constructor(
    private readonly ctx: ServiceContext,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.file = join(ctx.root, 'config', 'market.json');
    this.config = this.load();
    this.status = this.makeStatus('idle');
    this.recorder = new Recorder(ctx.mode, ctx.log, env);
    this.stream = this.makeStream(this.feed);
    this.history = new History(
      this.recorder.status().store,
      {
        base: ALPACA_DATA_URL(env),
        keys: () => this.keys(),
        sipPlan: () => this.config.feed === 'sip' && !this.config.fallback,
        log: (e, f) => ctx.log(e, f),
        ...(env.TP_HISTORY_RPM ? { rpm: Number(env.TP_HISTORY_RPM) } : {}),
      },
      (job) => ctx.publish('market', { type: 'history', job }),
    );
  }

  /** The feed in use: the configured one, or IEX while falling back. */
  get feed(): Feed {
    return this.config.fallback ? 'iex' : this.config.feed;
  }

  /** The status clients see: during a replay its symbol list is the replay's. */
  private view(): MarketStatus {
    return this.replay ? { ...this.status, symbols: [...this.replay.symbols] } : this.status;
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
      // The live stream is always recorded; while a replay plays, only the replay is published.
      onTrade: (t) => {
        this.lastTrade.set(t.symbol, t);
        this.recorder.trade(t);
        if (!this.replay) this.ctx.publish('market', t);
      },
      onQuote: (q) => {
        this.lastQuote.set(q.symbol, q);
        this.recorder.quote(q); // every raw quote is recorded; only the published stream is coalesced
        if (!this.replay) this.pendingQuotes.set(q.symbol, q);
      },
      onBar: (b) => {
        this.recorder.bar(b);
        if (!this.replay) this.ctx.publish('market', b);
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
    this.ctx.publish('market', this.view());
    this.apply();
  }

  /**
   * Fill today's gaps from history once the session is over (16:20 ET, or TP_AFTER_CLOSE_AT HH:MM), on the
   * feed recorded, for the symbols recorded. Only the master holding the recorder lock does it.
   */
  private afterClose(): void {
    const st = this.recorder.status();
    if (st.state !== 'recording' && st.state !== 'idle') return;
    if (!this.keys()) return;
    const now = new Date();
    const day = etDay(now.toISOString());
    if (this.afterCloseDone === day) return;
    const [h, m] = (this.env.TP_AFTER_CLOSE_AT ?? '16:20').split(':').map(Number);
    const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
    const [nh, nm] = hm.split(':').map(Number);
    if (nh! * 60 + nm! < h! * 60 + m!) return;
    this.afterCloseDone = day;
    for (const feed of ['sip', 'iex'] as const) {
      const p = this.history.plan(feed, day);
      if (!p.recordedBefore || !p.gaps.length) continue;
      try {
        this.history.fill(feed, day, undefined, 'after-close');
      } catch (err) {
        this.ctx.log('after_close_fill_error', { feed, day, message: (err as Error).message });
      }
    }
  }

  /** True when SIP worked and the fallback was cleared (which reconnects on SIP). */
  private async probeSip(): Promise<boolean> {
    const keys = this.keys();
    if (!this.config.fallback || !keys) return false;
    try {
      await fetchSnapshot(ALPACA_DATA_URL(this.env), keys, this.config.watch[0] ?? 'SPY', 'sip');
      this.clearFallback();
      return true;
    } catch (err) {
      if (!isNoSip(err)) this.ctx.log('sip_probe_error', { message: (err as Error).message });
      return false;
    }
  }

  start(): () => void {
    const stopRecorder = this.recorder.start();
    this.flushTimer = setInterval(() => this.flushQuotes(), QUOTE_INTERVAL_MS);
    // After a fallback to IEX, check SIP before connecting (0.9.3): a plan upgraded since then starts on
    // SIP straight away, instead of switching feeds (and splitting the day's recording) half an hour later.
    if (this.config.fallback && this.keys()) void this.probeSip().then((cleared) => cleared || this.apply());
    else this.apply();
    // Keys can be imported while the master runs; look again every 10 s while they are missing.
    this.keyWatch = setInterval(() => {
      if (this.status.state === 'no-keys' && this.keys()) this.apply();
    }, Number(this.env.TP_MARKET_KEY_POLL_MS ?? 10_000));
    this.sipProbe = setInterval(() => void this.probeSip(), Number(this.env.TP_SIP_PROBE_MS ?? 30 * 60_000));
    // After the close, the recording master fills the day's gaps from history, once a day (0.9.4).
    this.afterCloseTimer = setInterval(() => this.afterClose(), Number(this.env.TP_AFTER_CLOSE_POLL_MS ?? 60_000));
    return () => {
      clearInterval(this.afterCloseTimer);
      clearInterval(this.flushTimer);
      clearInterval(this.keyWatch);
      clearInterval(this.sipProbe);
      this.stream.stop();
      this.replay?.stop();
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
    this.ctx.publish('market', this.view());
  }

  private apply(): void {
    if (this.config.watch.length && !this.keys()) {
      this.setState('no-keys', 'No market-data key in this instance. Run: pnpm secrets import <path to .env> --data alpaca');
      return;
    }
    this.stream.setSymbols(this.config.watch);
    // Keep the published symbol list and feed current even when the state does not change.
    this.status = { ...this.makeStatus(this.status.state, this.status.message), since: this.status.since };
    this.ctx.publish('market', this.view());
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

  // ------------------------------------------------------------ replay

  private replayStatus(): ReplayStatus {
    return this.replay ? this.replay.status() : { type: 'replay', state: 'off' };
  }

  /**
   * The chart's bars during a replay: the recorded bars so far, preceded by the provider's bars for the
   * part of that day before recording began (when a key is present), never past the replay clock.
   */
  private async replayBars(symbol: string): Promise<Omit<MarketBar, 'type' | 'symbol' | 'corrected'>[]> {
    const r = this.replay!;
    const clock = Date.parse(r.status().clock!);
    const taped = (r.bars.get(symbol) ?? []).map(({ type: _t, symbol: _s, corrected: _c, ...b }) => b);
    const firstTaped = taped.length ? Date.parse(taped[0]!.t) : Infinity;
    let before: typeof taped = [];
    const keys = this.keys();
    if (keys) {
      try {
        before = (await fetchBars(ALPACA_DATA_URL(this.env), keys, symbol, r.feed, r.day)).filter((b) => Date.parse(b.t) < firstTaped && Date.parse(b.t) + 60_000 <= clock);
      } catch (err) {
        this.ctx.log('replay_bars_error', { symbol, message: (err as Error).message });
      }
    }
    return [...before, ...taped];
  }

  /** The quote header during a replay: day figures from the replayed bars, latest trade and quote from the tape. */
  private async replaySnapshot(symbol: string): Promise<MarketSnapshot> {
    const r = this.replay!;
    const bars = await this.replayBars(symbol);
    const trade = r.lastTrade.get(symbol);
    const quote = r.lastQuote.get(symbol);
    let prevClose: number | undefined;
    const keys = this.keys();
    // The previous close is known for today's date; for an older day the header shows the day's range only.
    if (keys && r.day === etDay(new Date().toISOString())) {
      try {
        prevClose = (await fetchSnapshot(ALPACA_DATA_URL(this.env), keys, symbol, r.feed)).prevClose;
      } catch {
        /* header without the previous close */
      }
    }
    return {
      symbol,
      ...(trade ? { lastTrade: { price: trade.price, size: trade.size, ts: trade.ts, ...(trade.exchange ? { exchange: trade.exchange } : {}) } } : {}),
      ...(quote ? { quote: { bid: quote.bid, bidSize: quote.bidSize, ask: quote.ask, askSize: quote.askSize, ts: quote.ts } } : {}),
      ...(prevClose != null ? { prevClose } : {}),
      ...(bars.length
        ? { dayOpen: bars[0]!.o, dayHigh: Math.max(...bars.map((b) => b.h)), dayLow: Math.min(...bars.map((b) => b.l)), dayVolume: bars.reduce((a, b) => a + b.v, 0) }
        : {}),
    };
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
            status: this.view(),
            latest: this.replay
              ? Object.fromEntries(this.replay.symbols.map((s) => [s, { trade: this.replay!.lastTrade.get(s), quote: this.replay!.lastQuote.get(s) }]))
              : Object.fromEntries(this.config.watch.map((s) => [s, { trade: this.lastTrade.get(s), quote: this.lastQuote.get(s) }])),
            replay: this.replayStatus(),
          },
        }),
      },
      {
        method: 'GET',
        path: '/v1/history',
        auth: true,
        handler: (req) => {
          const q = queryOf(req);
          const id = q.get('id');
          if (id) {
            const job = this.history.get(id);
            if (!job) throw new HttpError(404, `no fill ${id}`);
            return { status: 200, body: job };
          }
          const feed = q.get('feed');
          const day = q.get('day');
          // With feed and day: what a fill would fetch now.
          if ((feed === 'iex' || feed === 'sip') && day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
            const p = this.history.plan(feed, day, q.get('symbols')?.split(',').filter(Boolean), { warmup: q.get('warmup') === '1' });
            return { status: 200, body: { feed, day, symbols: p.symbols, recordedBefore: p.recordedBefore, gaps: p.gaps.map((g) => ({ from: new Date(g.from).toISOString(), to: new Date(g.to).toISOString(), seconds: Math.round((g.to - g.from) / 1000), kinds: g.kinds })) } };
          }
          return { status: 200, body: { jobs: this.history.list() } };
        },
      },
      {
        method: 'POST',
        path: '/v1/history/fill',
        auth: true,
        handler: async (req) => {
          const body = await readJson<{ feed?: string; day?: string; symbols?: string[]; warmup?: boolean }>(req);
          if (body.feed !== 'iex' && body.feed !== 'sip') throw new HttpError(400, 'feed is "iex" or "sip"');
          if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.day ?? ''))) throw new HttpError(400, 'day is required, e.g. "2026-12-21"');
          if (body.symbols && !body.symbols.every((s) => /^[A-Za-z.]{1,10}$/.test(String(s)))) throw new HttpError(400, 'symbols are tickers, e.g. ["RGTI"]');
          if (!this.keys()) throw new HttpError(409, 'no market-data key: pnpm secrets import');
          if (body.day! > etDay(new Date().toISOString())) throw new HttpError(400, 'that day has not happened yet');
          try {
            return { status: 201, body: this.history.fill(body.feed, body.day!, body.symbols, 'manual', { warmup: body.warmup === true }) };
          } catch (err) {
            throw new HttpError(400, (err as Error).message);
          }
        },
      },
      {
        method: 'GET',
        path: '/v1/replay',
        auth: true,
        handler: () => {
          const store = this.recorder.status().store;
          return { status: 200, body: { allowed: replayAllowed(this.ctx.mode), status: this.replayStatus(), days: replayDays(store), golden: listGolden(store).map((g) => ({ id: g.id, feed: g.feed, day: g.day, symbols: g.symbols, createdAt: g.createdAt, ...(g.note ? { note: g.note } : {}) })) } };
        },
      },
      {
        method: 'POST',
        path: '/v1/replay/start',
        auth: true,
        handler: async (req) => {
          if (!replayAllowed(this.ctx.mode)) throw new HttpError(403, 'Replay runs in DEV and TEST only; PROD trades the live market.');
          const body = await readJson<{ day?: string; feed?: string; golden?: string; symbols?: string[]; speed?: number; from?: string; paused?: boolean }>(req);
          // A golden tape is checked against its hashes before a single event plays.
          let golden: { dir: string; id: string } | undefined;
          if (body.golden) {
            let v: ReturnType<typeof verifyGolden>;
            try {
              v = verifyGolden(this.recorder.status().store, String(body.golden));
            } catch (err) {
              throw new HttpError(400, (err as Error).message);
            }
            if (!v.ok) throw new HttpError(409, `golden tape ${body.golden} no longer matches its hashes: ${v.problems.join('; ')}`);
            golden = { dir: goldenDir(this.recorder.status().store, v.manifest.id), id: v.manifest.id };
            body.day = v.manifest.day;
            body.feed = v.manifest.feed;
          }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.day ?? ''))) throw new HttpError(400, 'day (or golden) is required, e.g. "2026-12-21"');
          if (body.from != null && !/^\d{2}:\d{2}(:\d{2})?$/.test(body.from)) throw new HttpError(400, 'from is an ET time, e.g. "09:30"');
          const feed: Feed = body.feed === 'sip' ? 'sip' : body.feed === 'iex' ? 'iex' : (replayDays(this.recorder.status().store).find((d) => d.day === body.day)?.feed ?? 'iex');
          let replay: Replay;
          try {
            replay = await Replay.open(
              this.recorder.status().store,
              { day: body.day!, feed, ...(golden ? { golden } : {}), ...(body.symbols ? { symbols: body.symbols.map((x) => String(x).toUpperCase()) } : {}), ...(body.speed != null ? { speed: Number(body.speed) } : {}), ...(body.from ? { from: body.from } : {}) },
              {
                trade: (t) => {
                  this.replayTap?.trade(t);
                  this.ctx.publish('market', t);
                },
                quote: (q) => {
                  this.replayTap?.quote(q);
                  this.pendingQuotes.set(q.symbol, q);
                },
                bar: (b) => this.ctx.publish('market', b),
                status: (st) => {
                  this.replayTap?.status(st);
                  this.ctx.publish('market', st);
                },
              },
            );
          } catch (err) {
            throw new HttpError(400, (err as Error).message);
          }
          this.replay?.stop();
          this.pendingQuotes.clear();
          this.replay = replay;
          this.replayTap?.status(replay.status());
          // A replay started part-way through the day: the book as it stood at that time.
          for (const t of replay.lastTrade.values()) this.replayTap?.trade(t);
          for (const q of replay.lastQuote.values()) this.replayTap?.quote(q);
          this.ctx.log('replay_start', { day: replay.day, feed: replay.feed, golden: replay.golden, symbols: replay.symbols, from: body.from });
          this.ctx.publish('market', this.view());
          // paused (0.16.1): loaded and ready, as the tutor's Load does; Play starts it.
          if (body.paused) replay.hold();
          else replay.play();
          return { status: 201, body: replay.status() };
        },
      },
      {
        // A recorded day's 1-minute bars for one symbol, the whole day (0.16.1): the tutor seeds its indicators
        // and maps Select Bar with them. The recorded bars, or, where none were recorded, bars built from the
        // recorded trades. Never past what was recorded; nothing invented.
        method: 'GET',
        path: '/v1/replay/bars',
        auth: true,
        handler: async (req) => {
          const q = queryOf(req);
          const day = q.get('day') ?? '';
          const symbol = (q.get('symbol') ?? '').toUpperCase();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !symbol) throw new HttpError(400, 'day (YYYY-MM-DD) and symbol are required');
          const store = this.recorder.status().store;
          const feed = q.get('feed') ?? replayDays(store).find((d) => d.day === day && d.symbols.includes(symbol))?.feed;
          if (!feed) throw new HttpError(404, `nothing recorded for ${symbol} on ${day}`);
          const dir = join(store, 'tapes', feed, day, symbol);
          const byT = new Map<string, { t: string; o: number; h: number; l: number; c: number; v: number }>();
          for (const b of (await readTape(dir, 'bars')) as unknown as MarketBar[]) byT.set(b.t, { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
          let source = 'recorded bars';
          if (!byT.size) {
            source = 'built from recorded trades';
            for (const t of (await readTape(dir, 'trades')) as unknown as MarketTrade[]) {
              const ms = Date.parse(t.ts.replace(/(\.\d{3})\d+/, '$1'));
              const key = new Date(Math.floor(ms / 60_000) * 60_000).toISOString().replace('.000Z', 'Z');
              const b = byT.get(key);
              if (!b) byT.set(key, { t: key, o: t.price, h: t.price, l: t.price, c: t.price, v: t.size });
              else Object.assign(b, { h: Math.max(b.h, t.price), l: Math.min(b.l, t.price), c: t.price, v: b.v + t.size });
            }
          }
          const bars = [...byT.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
          return { status: 200, body: { day, symbol, feed, source, bars } };
        },
      },
      {
        method: 'POST',
        path: '/v1/replay/control',
        auth: true,
        handler: async (req) => {
          const body = await readJson<{ action?: string; speed?: number }>(req);
          const r = this.replay;
          if (!r) throw new HttpError(409, 'no replay is running');
          try {
            if (body.action === 'pause') r.pause();
            else if (body.action === 'resume') r.play();
            else if (body.action === 'speed') r.setSpeed(Number(body.speed));
            else if (body.action === 'stop') {
              r.stop();
              this.replay = undefined;
              this.pendingQuotes.clear();
              this.replayTap?.status({ type: 'replay', state: 'off' });
              this.ctx.log('replay_stop', { day: r.day });
              this.ctx.publish('market', this.replayStatus());
              this.ctx.publish('market', this.view());
            } else throw new HttpError(400, 'action is pause, resume, speed, or stop');
          } catch (err) {
            if (err instanceof HttpError) throw err;
            throw new HttpError(400, (err as Error).message);
          }
          this.replayTap?.status(this.replayStatus());
          return { status: 200, body: this.replayStatus() };
        },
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
          if (this.replay) return { status: 200, body: MarketBars.parse({ symbol, feed: this.replay.feed, bars: await this.replayBars(symbol) }) };
          const date = queryOf(req).get('date') ?? undefined;
          let used: Feed = this.feed;
          const bars = await rest((feed) => ((used = feed), fetchBars(ALPACA_DATA_URL(this.env), requireKeys(), symbol, feed, date)));
          return { status: 200, body: MarketBars.parse({ symbol, feed: used, bars }) };
        },
      },
      {
        // Buy and sell volume per minute (tick rule, Lee–Ready, aggressor), computed with Trader v01's own code
        // (apps/trader/src/shared/dualVolume.ts) from the day's recorded trades and quotes, so nothing is
        // fetched again (0.15.0). Bars are the same ones /v1/market/bars gives.
        method: 'GET',
        path: '/v1/market/dualvol',
        auth: true,
        handler: async (req) => {
          const symbol = symbolParam(req);
          const day = this.replay ? this.replay.day : etDay(new Date().toISOString());
          const feed = this.replay ? this.replay.feed : this.feed;
          const dir = this.replay?.golden ? join(goldenDir(this.recorder.status().store, this.replay.golden), symbol) : join(this.recorder.status().store, 'tapes', feed, day, symbol);
          const marketBars = this.replay ? await this.replayBars(symbol) : await rest((f) => fetchBars(ALPACA_DATA_URL(this.env), requireKeys(), symbol, f, undefined));
          const bars = marketBars.map((b) => ({ time: Math.floor(Date.parse(b.t) / 1000), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v }));
          const trades = (await readTape(dir, 'trades')).map((t) => ({ tMs: Date.parse(String(t.ts)), p: Number(t.price), s: Number(t.size) }));
          const quotes = (await readTape(dir, 'quotes')).map((q) => ({ tMs: Date.parse(String(q.ts)), bid: Number(q.bid), ask: Number(q.ask) }));
          const tick = dualVolFromTrades(bars, trades);
          const lr = dualVolFromLeeReady(bars, trades, quotes);
          const agg = dualVolFromAggressor(bars, trades);
          return {
            status: 200,
            body: { tick, leeReady: lr.bars, aggressor: agg.bars, trades: trades.length, quotes: quotes.length, lrClassified: lr.classified, lrUnclassified: lr.unclassified, aggressorSided: agg.sided, aggressorUnsigned: agg.unsigned, quotesTruncated: false },
          };
        },
      },
      {
        method: 'GET',
        path: '/v1/market/snapshot',
        auth: true,
        handler: async (req) => {
          const symbol = symbolParam(req);
          if (this.replay) return { status: 200, body: await this.replaySnapshot(symbol) };
          const snap: MarketSnapshot = await rest((feed) => fetchSnapshot(ALPACA_DATA_URL(this.env), requireKeys(), symbol, feed));
          return { status: 200, body: snap };
        },
      },
    ];
  }
}
