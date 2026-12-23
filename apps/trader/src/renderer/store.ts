import { create } from 'zustand';
import { playFillSound } from './sounds';
import { TERMINAL_PENDING_PHASES } from '../shared/types';
import { dismissAckAlert, mergeAckAlert } from '../shared/ackAlerts';
import { latestLedgerFillAtMs, noteLastFillAtMs } from '../shared/sinceLastFill';
import type {
  AckAlert,
  Account,
  ControlProfileInfo,
  ControlProfileSwitchPayload,
  LedgerRow,
  Notification,
  OrderIntent,
  OrderStateEvent,
  PendingOrder,
  PendingOrderPhase,
  Quote,
  SessionInfo,
  Side,
  Totals,
} from '../shared/types';

interface ProfileUiSlice {
  qty: number;
  tol: number;
  allowPartialFill: boolean;
  smartEntryPricing: boolean;
  entrySampleMs: number;
  advantageEntry: boolean;
  advantageTimeoutMs: number;
  exitPrice: string;
  exitPrice2: string;
  chartExitStamp: string;
  exitLineMode: boolean;
  pendingOrder: PendingOrder | null;
}

interface TraderState {
  symbol: string;
  qty: number;
  tol: number;
  allowPartialFill: boolean;
  smartEntryPricing: boolean;
  entrySampleMs: number;
  advantageEntry: boolean;
  advantageTimeoutMs: number;
  /** Active control profile — orders/ledger use this account. */
  controlProfile: number;
  accountProfile: number;
  availableProfiles: ControlProfileInfo[];
  accountAccentColor: string;
  accountHeaderBgColor: string;
  accountLabel: string | null;
  profileUiCache: Record<number, ProfileUiSlice>;
  quote: Quote | null;
  /** Last NBBO seen per symbol (for fav P/L tints on non-active symbols). */
  quoteMarks: Record<string, Quote>;
  account: Account | null;
  session: SessionInfo | null;
  ledger: LedgerRow[];
  totals: Totals;
  notifications: Notification[];
  /**
   * Latched alerts awaiting acknowledgement. Separate from `notifications`
   * because that list is newest-first and capped, and separate from
   * `pendingOrder` because that is a single slot every new click overwrites —
   * which is how a partial fill vanished behind twenty later attempts.
   */
  alerts: AckAlert[];
  /**
   * Epoch ms of the last real broker fill. The HUD clock ticks from this;
   * the store itself does not tick. Null means no fill has been seen in this
   * process (and the ledger had none to seed).
   */
  lastFillAtMs: number | null;
  orderEvents: OrderStateEvent[];
  tradingEnabled: boolean;
  inflightLock: boolean;
  initError: string | null;
  pendingOrder: PendingOrder | null;
  /** Draft Exit $ (stamp/type). Arm submits; Flatten clears. */
  exitPrice: string;
  exitPrice2: string;
  /** Single ⌥/Shift chart stamp — Arm (1) or (2) picks the slot. */
  chartExitStamp: string;
  /** ⌥-click stamp mode — blocks pan/zoom until Esc or Arm exit. */
  exitLineMode: boolean;
  setSymbol: (symbol: string) => void;
  setQty: (qty: number) => void;
  setTol: (tol: number) => void;
  setAllowPartialFill: (allow: boolean) => void;
  setSmartEntryPricing: (on: boolean) => void;
  setEntrySampleMs: (ms: number) => void;
  setAdvantageEntry: (on: boolean) => void;
  setAdvantageTimeoutMs: (ms: number) => void;
  beginEntryOrder: (
    side: Side,
    symbol: string,
    qty: number,
    tol: number,
    limitPrice: number | null,
  ) => void;
  beginExitOrder: (row: LedgerRow) => void;
  acknowledgeOrder: (orderId: string) => void;
  rejectPendingOrder: (error: string) => void;
  clearPendingOrder: () => void;
  dismissAlert: (key: string) => void;
  dismissAllAlerts: () => void;
  /**
   * Resolve a sync's preserved hand-entered rows. `keep` accepts the possible
   * Daily P/L double-count; `delete` removes them so the ledger matches the
   * broker. Either way the alert is retired, because both are answers.
   */
  resolveManualRows: (key: string, mode: 'keep' | 'delete') => Promise<void>;
  setExitPrice: (price: string) => void;
  setExitPrice2: (price: string) => void;
  setChartExitStamp: (price: string) => void;
  clearExitPrice: () => void;
  setExitLineMode: (on: boolean) => void;
  switchControlProfile: (profileId: number) => Promise<void>;
  init: () => Promise<() => void>;
}

const emptyTotals: Totals = {
  dailyP: 0,
  dailyL: 0,
  dailyChange: 0,
  openDollarTotal: 0,
  openPl: 0,
  winCount: 0,
  lossCount: 0,
};

function money(n: number): string {
  return n.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  });
}

function updatePending(
  pending: PendingOrder,
  patch: Partial<PendingOrder> & { phase?: PendingOrderPhase },
): PendingOrder {
  return { ...pending, ...patch, updatedAt: Date.now() };
}

function orderStateMatchesPending(
  pending: PendingOrder,
  e: OrderStateEvent,
): boolean {
  if (pending.orderId && e.orderId) return pending.orderId === e.orderId;
  return (
    pending.symbol === e.symbol.toUpperCase() && pending.side === e.side
  );
}

function fillNotifyMatches(n: Notification, pending: PendingOrder): boolean {
  const msg = n.message.toUpperCase();
  if (!msg.includes(pending.symbol.toUpperCase())) return false;
  if (pending.intent === 'cover' || pending.intent === 'sell') {
    return msg.includes('CLOSED') || msg.includes('PARTIAL CLOSE');
  }
  return msg.includes('FILLED') || msg.includes('PARTIAL FILL');
}

/** Fallback when fill notify arrives before orderId is wired (submit race). */
function fillNotifyMatchesFallback(
  n: Notification,
  pending: PendingOrder,
): boolean {
  if (pending.orderId) return false;
  return fillNotifyMatches(n, pending);
}

function sliceFromState(s: TraderState): ProfileUiSlice {
  return {
    qty: s.qty,
    tol: s.tol,
    allowPartialFill: s.allowPartialFill,
    smartEntryPricing: s.smartEntryPricing,
    entrySampleMs: s.entrySampleMs,
    advantageEntry: s.advantageEntry,
    advantageTimeoutMs: s.advantageTimeoutMs,
    exitPrice: s.exitPrice,
    exitPrice2: s.exitPrice2,
    chartExitStamp: s.chartExitStamp,
    exitLineMode: s.exitLineMode,
    pendingOrder: s.pendingOrder,
  };
}

function applyProfileUiSlice(slice: ProfileUiSlice): Partial<TraderState> {
  return {
    qty: slice.qty,
    tol: slice.tol,
    allowPartialFill: slice.allowPartialFill,
    smartEntryPricing: slice.smartEntryPricing,
    entrySampleMs: slice.entrySampleMs,
    advantageEntry: slice.advantageEntry,
    advantageTimeoutMs: slice.advantageTimeoutMs,
    exitPrice: slice.exitPrice,
    exitPrice2: slice.exitPrice2,
    chartExitStamp: slice.chartExitStamp,
    exitLineMode: slice.exitLineMode,
    pendingOrder: slice.pendingOrder,
  };
}

function applyTheme(profileId: number, accent: string, headerBg: string): void {
  document.documentElement.style.setProperty('--account-accent', accent);
  document.documentElement.style.setProperty('--account-header-bg', headerBg);
  document.documentElement.dataset.controlProfile = String(profileId);
}

function applyControlSwitch(payload: ControlProfileSwitchPayload): Partial<TraderState> {
  applyTheme(payload.profileId, payload.accentColor, payload.headerBgColor);
  return {
    controlProfile: payload.profileId,
    accountProfile: payload.profileId,
    accountAccentColor: payload.accentColor,
    accountHeaderBgColor: payload.headerBgColor,
    accountLabel: payload.label,
    account: payload.account,
    ledger: payload.ledger,
    totals: payload.totals,
    lastFillAtMs: latestLedgerFillAtMs(payload.ledger),
  };
}

export const useTraderStore = create<TraderState>((set, get) => ({
  symbol: 'RGTI',
  qty: 1000,
  tol: 0.005,
  allowPartialFill: true,
  smartEntryPricing: false,
  entrySampleMs: 250,
  advantageEntry: false,
  advantageTimeoutMs: 250,
  controlProfile: 1,
  accountProfile: 1,
  availableProfiles: [],
  accountAccentColor: '#3b82f6',
  accountHeaderBgColor: '#152a4a',
  accountLabel: null,
  profileUiCache: {},
  quote: null,
  quoteMarks: {},
  account: null,
  session: null,
  ledger: [],
  totals: emptyTotals,
  notifications: [],
  alerts: [],
  lastFillAtMs: null,
  orderEvents: [],
  tradingEnabled: false,
  inflightLock: false,
  initError: null,
  pendingOrder: null,
  exitPrice: '',
  exitPrice2: '',
  chartExitStamp: '',
  exitLineMode: false,

  setSymbol: (symbol) => {
    const next = symbol.toUpperCase().trim();
    if (!next) return;
    const prev = get().symbol;
    // Clear quote immediately in UI so buttons don't show the old symbol's price.
    set({
      symbol: next,
      quote: prev === next ? get().quote : null,
    });
    window.api?.symbolSet(next);
  },

  setQty: (qty) => set({ qty }),
  setTol: (tol) => set({ tol }),
  setAllowPartialFill: (allowPartialFill) => set({ allowPartialFill }),
  setSmartEntryPricing: (smartEntryPricing) =>
    set(
      smartEntryPricing
        ? { smartEntryPricing: true, advantageEntry: false }
        : { smartEntryPricing: false },
    ),
  setEntrySampleMs: (ms) => {
    const n = Number(ms);
    if (!Number.isFinite(n)) return;
    set({ entrySampleMs: Math.max(0, Math.min(5_000, Math.round(n))) });
  },
  setAdvantageEntry: (advantageEntry) =>
    set(
      advantageEntry
        ? { advantageEntry: true, allowPartialFill: true, smartEntryPricing: false }
        : { advantageEntry: false },
    ),
  setAdvantageTimeoutMs: (ms) => {
    const n = Number(ms);
    if (!Number.isFinite(n)) return;
    set({ advantageTimeoutMs: Math.max(0, Math.min(5_000, Math.round(n))) });
  },

  beginEntryOrder: (side, symbol, qty, tol, limitPrice) => {
    const priceText = limitPrice != null ? money(limitPrice) : '—';
    const fillMode = get().allowPartialFill
      ? 'partial OK · rest until fill/Tol'
      : 'full only · entire qty or cancel (FOK)';
    const smart = get().smartEntryPricing
      ? ` · smart sample ${get().entrySampleMs}ms`
      : '';
    const adv = get().advantageEntry
      ? ` · 1¢ adv ${get().advantageTimeoutMs}ms`
      : '';
    set({
      pendingOrder: {
        id: crypto.randomUUID(),
        intent: side,
        side,
        symbol: symbol.toUpperCase(),
        qty,
        tol,
        limitPrice,
        phase: 'submitting',
        detail: `Sending ${side.toUpperCase()} ${qty} ${symbol.toUpperCase()} click ${priceText} · Tol ${money(tol)} · ${fillMode}${smart}${adv}`,
        updatedAt: Date.now(),
      },
    });
  },

  beginExitOrder: (row) => {
    const intent: OrderIntent = row.side === 'long' ? 'sell' : 'cover';
    set({
      pendingOrder: {
        id: crypto.randomUUID(),
        intent,
        side: row.side,
        symbol: row.symbol.toUpperCase(),
        qty: row.qty,
        tol: 0,
        limitPrice: null,
        phase: 'submitting',
        rowId: row.id,
        detail: `Sending ${intent.toUpperCase()} ${row.qty} ${row.symbol.toUpperCase()} @ market`,
        updatedAt: Date.now(),
      },
    });
  },

  acknowledgeOrder: (orderId) => {
    set((s) => {
      if (!s.pendingOrder) return {};
      const pending = s.pendingOrder;
      return {
        pendingOrder: updatePending(pending, {
          orderId,
          phase: pending.phase === 'submitting' ? 'submitted' : pending.phase,
          detail:
            pending.phase === 'submitting'
              ? `Order ${orderId.slice(0, 8)}… live · ${pending.intent.toUpperCase()} ${pending.qty} ${pending.symbol}`
              : pending.detail,
        }),
      };
    });
  },

  rejectPendingOrder: (error) => {
    set((s) => {
      if (!s.pendingOrder) return {};
      return {
        pendingOrder: updatePending(s.pendingOrder, {
          phase: 'rejected',
          detail: error,
        }),
      };
    });
  },

  clearPendingOrder: () => set({ pendingOrder: null }),

  resolveManualRows: async (key, mode) => {
    const alert = get().alerts.find((a) => a.key === key);
    const rowIds = alert?.action?.kind === 'manualRows' ? alert.action.rowIds : [];
    if (!rowIds.length) {
      console.warn('[tr-alerts] resolveManualRows with no rows', { key, mode });
      return;
    }

    if (mode === 'delete') {
      const failed: string[] = [];
      for (const id of rowIds) {
        try {
          await window.api.ledgerDelete(id);
        } catch (err) {
          // A row already gone is fine; anything else must not be swallowed.
          failed.push(`${id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      console.log('[tr-alerts] manual rows deleted', {
        requested: rowIds.length,
        failed,
      });
      if (failed.length) {
        // Those rows are still in the ledger, so the double-count is still
        // there. Leave the prompt up rather than pretending it was resolved.
        window.alert(
          `Could not delete ${failed.length} of ${rowIds.length} row(s):\n${failed.join('\n')}`,
        );
        return;
      }
    } else {
      console.log('[tr-alerts] manual rows kept', {
        count: rowIds.length,
        note: 'Daily P/L may double-count these against the Alpaca aggregates',
      });
    }

    set((s) => ({ alerts: dismissAckAlert(s.alerts, key) }));
  },

  dismissAlert: (key) => {
    set((s) => {
      const target = s.alerts.find((a) => a.key === key);
      if (!target) return {};
      console.log('[tr-alerts] dismissed', {
        kind: target.kind,
        count: target.count,
        message: target.message,
        remaining: s.alerts.length - 1,
      });
      return { alerts: dismissAckAlert(s.alerts, key) };
    });
  },

  dismissAllAlerts: () => {
    set((s) => {
      if (s.alerts.length === 0) return {};
      // Alerts carrying an action are decisions, not notices. Clearing one
      // without answering it would leave Daily P/L wrong with nothing on screen
      // to say so, so bulk dismiss deliberately cannot reach them.
      const kept = s.alerts.filter((a) => a.action);
      console.log('[tr-alerts] dismissed all', {
        cleared: s.alerts.length - kept.length,
        keptAwaitingDecision: kept.length,
        kinds: s.alerts.map((a) => `${a.kind}x${a.count}`),
      });
      return { alerts: kept };
    });
  },

  setExitPrice: (exitPrice) => set({ exitPrice }),
  setExitPrice2: (exitPrice2) => set({ exitPrice2 }),
  setChartExitStamp: (chartExitStamp) => set({ chartExitStamp }),
  setExitLineMode: (on) => {
    console.log('[tr-exit] EXIT line mode', { on });
    set({ exitLineMode: on });
  },
  clearExitPrice: () => {
    console.log('[tr-exit] clearing pending Exit $ drafts', {
      was1: get().exitPrice,
      was2: get().exitPrice2,
      wasStamp: get().chartExitStamp,
    });
    set({ exitPrice: '', exitPrice2: '', chartExitStamp: '' });
  },

  switchControlProfile: async (profileId: number) => {
    const cur = get().controlProfile;
    if (profileId === cur) return;
    if (!get().availableProfiles.some((p) => p.id === profileId)) {
      console.warn('[store] switchControlProfile ignored — profile not loaded', {
        profileId,
      });
      return;
    }
    const cache = { ...get().profileUiCache, [cur]: sliceFromState(get()) };
    set({ profileUiCache: cache });
    console.log('[store] switching control profile', { from: cur, to: profileId });
    const payload = await window.api.controlProfileSet(profileId);
    const cached = cache[profileId];
    set({
      ...applyControlSwitch(payload),
      profileUiCache: cache,
      ...(cached ? applyProfileUiSlice(cached) : {}),
    });
  },

  init: async () => {
    const unsubscribers = [
      window.api.onQuote((quote) => {
        const active = get().symbol;
        if (quote == null) {
          set({ quote: null });
          return;
        }
        // Ignore late WS quotes for a symbol we already left.
        if (quote.symbol !== active) {
          console.warn('[renderer] dropped quote for non-active symbol', {
            quoteSymbol: quote.symbol,
            active,
          });
          return;
        }
        const key = quote.symbol.toUpperCase();
        set((s) => ({
          quote,
          quoteMarks: { ...s.quoteMarks, [key]: quote },
        }));
      }),
      window.api.onAccount((account) => set({ account })),
      window.api.onSession((session) =>
        set({ session, tradingEnabled: session.isOpen }),
      ),
      window.api.onLedgerChanged((ledger) => set({ ledger })),
      window.api.onTotals((totals) => set({ totals })),
      window.api.onNotify((n) =>
        set((s) => {
          if (n.kind === 'fill') {
            playFillSound();
            const nextFillAt = noteLastFillAtMs(s.lastFillAtMs, n.ts);
            if (nextFillAt !== s.lastFillAtMs) {
              console.log('[tr-fill-clock] last fill', {
                atMs: nextFillAt,
                atIso: nextFillAt != null ? new Date(nextFillAt).toISOString() : null,
                message: n.message,
              });
            }
            s = { ...s, lastFillAtMs: nextFillAt };
          }

          const notifications = [n, ...s.notifications].slice(0, 50);
          // Latch before anything else can early-return. The partial fill on
          // 2026-09-02 was correctly announced and then lost because every path
          // that could have surfaced it was either capped, overwritten by the
          // next click, or auto-dismissed on a timer.
          const alerts = n.requiresAck ? mergeAckAlert(s.alerts, n) : s.alerts;
          if (n.requiresAck) {
            console.warn('[tr-alerts] latched — needs acknowledgement', {
              kind: n.kind,
              message: n.message,
              openAlerts: alerts.length,
            });
          }

          let pendingOrder = s.pendingOrder;
          if (!pendingOrder) return { notifications, alerts, lastFillAtMs: s.lastFillAtMs };

          // T8: banner phase is driven by order:state + orderId. Notify only
          // supplements fill detail when orderId isn't wired yet (race) or for
          // partial-fill-via-cancel where state may be 'canceled' not 'filled'.
          if (
            n.kind === 'fill' &&
            (fillNotifyMatchesFallback(n, pendingOrder) ||
              fillNotifyMatches(n, pendingOrder))
          ) {
            const partial = n.message.toLowerCase().includes('partial');
            pendingOrder = updatePending(pendingOrder, {
              phase: partial ? 'partial' : 'filled',
              detail: n.message,
            });
          }

          if (
            (n.kind === 'fill_failed' || n.kind === 'error') &&
            !pendingOrder.orderId &&
            !TERMINAL_PENDING_PHASES.includes(pendingOrder.phase)
          ) {
            pendingOrder = updatePending(pendingOrder, {
              phase: 'rejected',
              detail: n.message,
            });
          }

          return { notifications, alerts, pendingOrder, lastFillAtMs: s.lastFillAtMs };
        }),
      ),
      window.api.onOrderState((e) =>
        set((s) => {
          const orderEvents = [e, ...s.orderEvents].slice(0, 20);
          let pendingOrder = s.pendingOrder;
          if (!pendingOrder) return { orderEvents };
          if (!orderStateMatchesPending(pendingOrder, e)) {
            return { orderEvents };
          }

          if (e.state === 'submitted') {
            pendingOrder = updatePending(pendingOrder, {
              phase: 'submitted',
              orderId: e.orderId,
              detail: `Order ${e.orderId.slice(0, 8)}… live · ${pendingOrder.intent.toUpperCase()} ${pendingOrder.qty} ${e.symbol} · Tol ${money(pendingOrder.tol)}`,
            });
          }

          if (e.state === 'filled') {
            pendingOrder = updatePending(pendingOrder, {
              phase: 'filled',
              orderId: e.orderId,
              detail:
                e.message ??
                `Filled · ${pendingOrder.intent.toUpperCase()} ${pendingOrder.qty} ${e.symbol}`,
            });
            const lastFillAtMs = noteLastFillAtMs(s.lastFillAtMs, Date.now());
            if (lastFillAtMs !== s.lastFillAtMs) {
              console.log('[tr-fill-clock] last fill (order state)', {
                atMs: lastFillAtMs,
                orderId: e.orderId,
                symbol: e.symbol,
              });
            }
            return { orderEvents, pendingOrder, lastFillAtMs };
          }

          if (
            e.state === 'canceled' &&
            !TERMINAL_PENDING_PHASES.includes(pendingOrder.phase)
          ) {
            pendingOrder = updatePending(pendingOrder, {
              phase: 'rejected',
              orderId: e.orderId,
              detail: e.message ?? `Order canceled · ${e.symbol}`,
            });
          }

          return { orderEvents, pendingOrder };
        }),
      ),
      window.api.onControlProfileSwitched((payload) => {
        const cached = get().profileUiCache[payload.profileId];
        set({
          ...applyControlSwitch(payload),
          ...(cached ? applyProfileUiSlice(cached) : {}),
        });
      }),
    ];

    try {
      const [ledger, account, session, defaults] = await Promise.all([
        window.api.ledgerList(),
        window.api.accountGet(),
        window.api.sessionGet(),
        window.api.defaultsGet(),
      ]);

      const seededFillAt = latestLedgerFillAtMs(ledger);
      set({
        ledger,
        account,
        session,
        symbol: defaults.symbol,
        qty: defaults.qty,
        tol: defaults.tol,
        allowPartialFill: defaults.allowPartialFill,
        inflightLock: defaults.inflightLock,
        smartEntryPricing: defaults.smartEntryPricing,
        entrySampleMs: defaults.entrySampleMs,
        advantageEntry: defaults.advantageEntry,
        advantageTimeoutMs: defaults.advantageTimeoutMs,
        accountProfile: defaults.controlProfile,
        controlProfile: defaults.controlProfile,
        availableProfiles: defaults.availableProfiles,
        accountAccentColor: defaults.accountAccentColor,
        accountHeaderBgColor: defaults.accountHeaderBgColor,
        accountLabel: defaults.accountLabel,
        tradingEnabled: session.isOpen,
        initError: null,
        lastFillAtMs: seededFillAt,
      });
      if (seededFillAt != null) {
        console.log('[tr-fill-clock] seeded from ledger', {
          atMs: seededFillAt,
          atIso: new Date(seededFillAt).toISOString(),
        });
      }
      applyTheme(
        defaults.controlProfile,
        defaults.accountAccentColor,
        defaults.accountHeaderBgColor,
      );
      get().setSymbol(defaults.symbol);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({ initError: `Startup failed: ${message}` });
    }

    return () => unsubscribers.forEach((u) => u());
  },
}));
