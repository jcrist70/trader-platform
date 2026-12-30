/**
 * tradeAgent's `window.ta`, on the platform (0.25.0, R3 first slice). In tradeAgent v01 these calls went to its
 * Electron main process (deskRuntime.ts), which replayed Alpaca bars with modelled ticks, filled orders with its
 * own fill engine and kept a ledger in memory. Here:
 *  - The session, the orders and the ledger are the Tutor's on the platform (apps/tutor/src/platform/api.ts):
 *    the master's replay of a recorded day, and the order engine's simulator account (`sim`), which fills
 *    against that replay. Orders are named `agent` in the record, and the order engine refuses an `agent` order
 *    on any account but `sim` (replay only; no broker account is ever reached from this screen).
 *  - The agent is tradeAgent v01's own: StrategyRuntime and the strategy catalog decide on each finished
 *    candle (never the forming one), the RiskEngine checks each intent (fail-closed), and what passes is sent as
 *    the Long / Short / Flatten a person would click. Its logic is v01's deskRuntime, with the replay and the
 *    fill engine replaced.
 */
import type { LedgerRow as TutorLedgerRow } from '../../../tutor/packages/shared/src/index.ts';
import { platformTutor, type Wiring } from '../../../tutor/src/platform/api.ts';
import type {
  AgentDecisionEvent,
  AgentState,
  ChartBar,
  LedgerRow,
  Notification,
  OrderIntent,
  OrderRequest,
  RiskDecision,
  TradeAgentApi,
} from '../../packages/shared/src/index.ts';
import { RiskEngine } from '../../packages/risk-engine/src/index.ts';
import { StrategyRuntime } from '../../packages/strategy-runtime/src/index.ts';
import { DEFAULT_STRATEGY_ID, getStrategyBundle, listStrategyCatalog } from '../../packages/strategies/src/index.ts';

/** v01's environment defaults (RISK_MAX_POSITION_SHARES, AGENT_DEFAULT_QTY, RISK_QUOTE_STALENESS_MS, RISK_MAX_ORDERS_PER_MIN). */
const MAX_POS_FLOOR = 500;
const DEFAULT_QTY = 100;
const STALE_MS = 60_000;
const MAX_ORDERS_PER_MIN = 30;

/** The sim account's rows with the replayed day's times (0.25.0): v01's ledger shows when in the session a trade was opened and closed. */
const sessionRows = (rows: TutorLedgerRow[]): LedgerRow[] =>
  rows.map((r) => ({ ...r, openedAtMs: r.entryBarTimeMs ?? r.openedAtMs, ...(r.status === 'closed' ? { closedAtMs: r.exitBarTimeMs ?? r.closedAtMs } : {}) }) as unknown as LedgerRow);

function netOpenQty(rows: { status: string; symbol: string; side: string; qty: number }[], symbol: string): number {
  let q = 0;
  for (const r of rows) {
    if (r.status !== 'open' || r.symbol !== symbol.toUpperCase()) continue;
    q += r.side === 'long' ? r.qty : -r.qty;
  }
  return q;
}

export function platformAgent(w: Omit<Wiring, 'screen'>): TradeAgentApi & { close(): void } {
  const tt = platformTutor({ ...w, screen: 'agent' });

  const decisionCbs = new Set<(e: AgentDecisionEvent) => void>();
  const notifyCbs = new Set<(n: Notification) => void>();
  const notify = (kind: Notification['kind'], message: string) => {
    const n: Notification = { id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, kind, message, ts: Date.now() };
    for (const cb of notifyCbs) cb(n);
  };

  let rows: TutorLedgerRow[] = [];
  tt.onLedger((r) => (rows = r));
  void tt.ledger.list().then((r) => (rows = r), () => undefined);
  let simNowMs = 0;
  let lastQuoteAtMs = 0;
  let symbol = '';
  tt.onSimNow(({ simNowMs: ms }) => (simNowMs = ms));
  tt.onQuote((q) => {
    lastQuoteAtMs = q.atMs;
    simNowMs = Math.max(simNowMs, q.atMs);
  });

  let ordersThisMinute = 0;
  let minuteBucket = Math.floor(Date.now() / 60_000);
  const bump = () => {
    const b = Math.floor(Date.now() / 60_000);
    if (b !== minuteBucket) {
      minuteBucket = b;
      ordersThisMinute = 0;
    }
    ordersThisMinute += 1;
  };

  const defaultBundle = getStrategyBundle(DEFAULT_STRATEGY_ID)!;
  const risk = new RiskEngine(defaultBundle.strategy.mandate);
  let activeMeta = defaultBundle.meta;
  let deskQty = DEFAULT_QTY;
  let deskTolUsd = 0.05;
  let deskWarmupBars = defaultBundle.meta.defaultWarmupBars;
  let deskMaxPos = Math.max(MAX_POS_FLOOR, deskQty);
  const syncRiskCaps = () => {
    deskMaxPos = Math.max(deskMaxPos, deskQty, MAX_POS_FLOOR);
    const m = risk.getMandate();
    risk.setMandate({ ...m, maxOrderQty: Math.max(m.maxOrderQty, deskQty), maxPositionShares: Math.max(m.maxPositionShares, deskMaxPos) });
  };
  syncRiskCaps();

  const executeIntent = async (intent: OrderIntent): Promise<RiskDecision> => {
    const sym = (intent.symbol || symbol).toUpperCase();
    intent.symbol = sym;
    const decision = risk.evaluate({
      intent,
      mandate: risk.getMandate(),
      positionQty: netOpenQty(rows, sym),
      maxPositionShares: deskMaxPos,
      ...(lastQuoteAtMs > 0 ? { quoteAgeMs: Math.max(0, simNowMs - lastQuoteAtMs) } : {}),
      stalenessMs: STALE_MS,
      ordersThisMinute,
      maxOrdersPerMin: MAX_ORDERS_PER_MIN,
    });
    if (!decision.ok) {
      notify('error', `Risk reject: ${decision.reason}`);
      return decision;
    }
    bump();
    const req: OrderRequest = { symbol: sym, qty: intent.qty, tol: intent.tolUsd ?? deskTolUsd, allowPartialFill: true };
    const sent = intent.action === 'flatten' || intent.action === 'exit' ? await tt.orders.flatten() : intent.side === 'long' ? await tt.orders.placeLong(req) : await tt.orders.placeShort(req);
    // What the order engine said is part of the decision: a refused order is not a trade (the log shows it).
    if (!sent.ok) {
      notify('error', `Order not sent: ${sent.error ?? 'refused'}`);
      return { ...decision, ok: false, reason: `order engine: ${sent.error ?? 'refused'}` };
    }
    return decision;
  };

  const runtime: StrategyRuntime = new StrategyRuntime(
    defaultBundle.strategy,
    {
      onBarResult: async (result, bar) => {
        const decisions: RiskDecision[] = [];
        for (const intent of result.intents) {
          if (!intent.symbol) intent.symbol = bar.symbol;
          if (intent.action === 'enter' || intent.action === 'add') intent.qty = deskQty;
          intent.tolUsd = deskTolUsd;
          decisions.push(await executeIntent(intent));
        }
        const e: AgentDecisionEvent = {
          strategyId: runtime.getStrategyId(),
          symbol: bar.symbol,
          barTime: bar.time,
          bar: { open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume },
          positionQty: netOpenQty(rows, bar.symbol),
          intents: result.intents,
          decisions,
          feedback: result.feedback,
          agentEnabled: runtime.isEnabled(),
          atMs: Date.now(),
        };
        for (const cb of decisionCbs) cb(e);
      },
    },
    defaultBundle.meta.defaultParams,
  );
  // On by default, as in v01: Load → Play shows decisions without extra clicks.
  runtime.setEnabled(true);

  // Finished candles only (look-ahead guard, v01's V-T4), one at a time and in order.
  let chain: Promise<unknown> = Promise.resolve();
  tt.onBar(({ bar, partial }) => {
    if (partial) return;
    const b = bar as ChartBar;
    chain = chain.then(() => {
      runtime.setPositionQty(netOpenQty(rows, b.symbol));
      return runtime.onFinalizedBar(b, { qty: deskQty, warmupBars: deskWarmupBars });
    }).catch((err: unknown) => notify('error', `Agent: ${(err as Error).message}`));
  });
  tt.onRevealReset(() => runtime.resetReveal());

  const agentState = (): AgentState => ({
    enabled: runtime.isEnabled(),
    catalogId: activeMeta.id,
    strategyId: runtime.getStrategyId(),
    label: activeMeta.label,
    description: activeMeta.description,
    help: activeMeta.help,
    aggressiveness: activeMeta.aggressiveness,
    rank: activeMeta.rank,
    params: runtime.getParams(),
    mandate: runtime.getMandate(),
    tradeControls: { qty: deskQty, tolUsd: deskTolUsd, warmupBars: deskWarmupBars, maxPositionShares: deskMaxPos },
    defaultWarmupBars: activeMeta.defaultWarmupBars,
  });

  return {
    getMode: async () => 'historic',
    replay: {
      load: async (req) => {
        const r = await tt.replay.load({ symbol: req.symbol, date: req.date });
        if (r.ok) {
          symbol = (r.symbol ?? req.symbol).toUpperCase();
          runtime.resetReveal();
        }
        return r as Awaited<ReturnType<TradeAgentApi['replay']['load']>>;
      },
      play: () => tt.replay.play(),
      pause: () => tt.replay.pause(),
      reset: async () => {
        runtime.resetReveal();
        return tt.replay.reset();
      },
      seek: (i) => tt.replay.seek(i),
      setSpeed: (s) => tt.replay.setSpeed(s),
      setIntraBarTicks: (n) => tt.replay.setIntraBarTicks(n),
    },
    orders: {
      placeLong: (req) => tt.orders.placeLong(req),
      placeShort: (req) => tt.orders.placeShort(req),
      flatten: () => tt.orders.flatten(),
      cancel: (id) => tt.orders.cancel(id),
      setFillDelayMaxSec: (sec) => tt.orders.setFillDelayMaxSec(sec),
    },
    agent: {
      setEnabled: async (on) => {
        runtime.setEnabled(on);
        return { ok: true, state: agentState() };
      },
      getState: async () => agentState(),
      listStrategies: async () => listStrategyCatalog(),
      setStrategy: async (catalogId) => {
        const bundle = getStrategyBundle(catalogId);
        if (!bundle) return { ok: false, error: `Unknown strategy id: ${catalogId}` };
        activeMeta = bundle.meta;
        runtime.setStrategy(bundle.strategy, { ...bundle.meta.defaultParams, qty: deskQty, warmupBars: deskWarmupBars });
        risk.setMandate({
          ...bundle.strategy.mandate,
          maxOrderQty: Math.max(bundle.strategy.mandate.maxOrderQty, deskQty),
          maxPositionShares: Math.max(bundle.strategy.mandate.maxPositionShares, deskMaxPos, deskQty),
        });
        syncRiskCaps();
        notify('info', `Strategy → ${activeMeta.label} · warmup ${deskWarmupBars} · maxPos ${deskMaxPos}`);
        return { ok: true, state: agentState() };
      },
      setParams: async (params) => {
        runtime.setParams(params);
        if (typeof params.warmupBars === 'number') {
          deskWarmupBars = Math.max(0, Math.floor(Number(params.warmupBars) || 0));
          runtime.setParams({ warmupBars: deskWarmupBars });
        }
        if (typeof params.qty === 'number') {
          deskQty = Math.max(1, Number(params.qty));
          syncRiskCaps();
        }
        return { ok: true, state: agentState() };
      },
      setTradeControls: async (c) => {
        deskQty = Math.max(1, Math.floor(Number(c.qty) || 1));
        deskTolUsd = Math.max(0, Number(c.tolUsd) || 0);
        deskWarmupBars = Math.max(0, Math.floor(Number(c.warmupBars) || 0));
        if (c.maxPositionShares != null) deskMaxPos = Math.max(1, Math.floor(Number(c.maxPositionShares) || 1));
        deskMaxPos = Math.max(deskMaxPos, deskQty, MAX_POS_FLOOR);
        runtime.setParams({ qty: deskQty, warmupBars: deskWarmupBars });
        syncRiskCaps();
        return { ok: true, state: agentState() };
      },
    },
    ledger: {
      list: async () => sessionRows(await tt.ledger.list()),
      clear: async () => {
        const r = await tt.ledger.clear();
        if (!r.ok && r.error) notify('error', r.error);
        return { ok: r.ok };
      },
    },
    onBar: (cb) => tt.onBar(cb as Parameters<typeof tt.onBar>[0]),
    onQuote: (cb) => tt.onQuote(cb as Parameters<typeof tt.onQuote>[0]),
    onOrderState: (cb) => tt.onOrderState(cb as Parameters<typeof tt.onOrderState>[0]),
    onLedger: (cb) => tt.onLedger((r) => cb(sessionRows(r))),
    onNotify: (cb) => {
      notifyCbs.add(cb);
      const off = tt.onNotify(cb as Parameters<typeof tt.onNotify>[0]);
      return () => {
        notifyCbs.delete(cb);
        off();
      };
    },
    onReplayState: (cb) => tt.onReplayState(cb as Parameters<typeof tt.onReplayState>[0]),
    onSimNow: (cb) => tt.onSimNow(cb),
    onRevealReset: (cb) => tt.onRevealReset(cb as Parameters<typeof tt.onRevealReset>[0]),
    onAgentDecision: (cb) => {
      decisionCbs.add(cb);
      return () => decisionCbs.delete(cb);
    },
    close: () => tt.close(),
  };
}
