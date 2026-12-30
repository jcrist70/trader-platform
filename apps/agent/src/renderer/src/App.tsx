import {
  FILL_DELAY_MAX_OPTIONS,
  INTRA_TICK_OPTIONS,
  type AgentDecisionEvent,
  type ChartBar,
  type FootprintBar,
  type LedgerRow,
  type Notification,
  type OrderStateEvent,
  type Quote,
  type ReplayStatePayload,
  type StrategyCatalogItem,
  type StrategyParams,
} from "@ta/shared";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CandleChart } from "./CandleChart";
import { FootprintHud } from "./FootprintHud";
import { hotStore, quoteRef } from "./hotStore";
import {
  isEnabled,
  loadIndicatorConfig,
  saveIndicatorConfig,
  type IndicatorConfig,
} from "./indicatorConfig";
import { IndicatorPanel } from "./IndicatorPanel";
import { aggregateOpenPos, unrealizedPlAllOpens } from "./openPositionMath";
import {
  loadTradeControlsPrefs,
  saveTradeControlsPrefs,
} from "./tradeControlsPrefs";
import {
  clampRailWidthPx,
  loadRailWidthPx,
  RAIL_W_MAX,
  RAIL_W_MIN,
  saveRailWidthPx,
} from "./railWidthPrefs";
import { decisionMarkersFromEvents } from "./decisionMarkers";
import { CoachPanel } from "../../../../tutor/src/renderer/src/CoachPanel";
import { newsWindow } from "../../../../tutor/src/platform/coachScreen";
import { agentScreen } from "../../platform/coachScreen";
import { emptySpec, StrategyEditor, type EditorStart } from "../../platform/StrategyEditor";
import { Guard } from "../../platform/Guard";
import type { StrategySpec } from "@tp/contracts";

function todayEtYmd(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function formatBarTimeEt(unixSec: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(unixSec * 1000));
}

/** Ledger entry/exit clock — America/New_York session time. */
function formatLedgerTimeEt(ms: number): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

function fmtPl(n: number): string {
  const sign = n >= 0 ? "+" : "-";
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}

function fmtNum(n: number | string | boolean | null | undefined, d = 4): string {
  if (n == null) return "—";
  if (typeof n === "boolean") return n ? "true" : "false";
  if (typeof n === "string") return n;
  if (!Number.isFinite(n)) return String(n);
  return n.toFixed(d);
}

function exportLedgerCsv(rows: LedgerRow[]): void {
  const header = [
    "id",
    "status",
    "side",
    "qty",
    "entryAvg",
    "exitAvg",
    "realizedPl",
    "quoteSource",
    "spread",
    "openedAtMs",
    "openedAtIso",
    "closedAtMs",
    "closedAtIso",
  ];
  const lines = [
    header.join(","),
    ...rows.map((r) =>
      [
        r.id,
        r.status,
        r.side,
        r.qty,
        r.entryAvg,
        r.exitAvg ?? "",
        r.realizedPl ?? "",
        r.quoteSource ?? "",
        r.spread ?? "",
        r.openedAtMs,
        new Date(r.openedAtMs).toISOString(),
        r.closedAtMs ?? "",
        r.closedAtMs != null ? new Date(r.closedAtMs).toISOString() : "",
      ].join(","),
    ),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `tradeagent-ledger-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

declare const __TP_VERSION__: string;

export function App() {
  const [symbol, setSymbol] = useState("RGTI");
  const [date, setDate] = useState(todayEtYmd);
  const [fillDelayMax, setFillDelayMax] = useState(0);
  const [resetBars, setResetBars] = useState<ChartBar[] | null>(null);
  const [resetSeq, setResetSeq] = useState(0);
  const [sessionBars, setSessionBars] = useState<ChartBar[]>([]);
  const [sessionReady, setSessionReady] = useState(false);
  const [forming, setForming] = useState(false);
  const [replay, setReplay] = useState<ReplayStatePayload | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [status, setStatus] = useState("Load a session, then Play.");
  const [notice, setNotice] = useState<string | null>(null);
  const [qty, setQty] = useState(() => loadTradeControlsPrefs().qty);
  const [intraTicks, setIntraTicks] = useState(60);
  const [tol, setTol] = useState(0.05);
  const [allowPartial, setAllowPartial] = useState(true);
  const [busy, setBusy] = useState(false);
  const [simNowMs, setSimNowMs] = useState<number | null>(null);
  const [countdownSec, setCountdownSec] = useState(0);
  const [ledgerH, setLedgerH] = useState(240);
  const [railW, setRailW] = useState(() => loadRailWidthPx());
  /** Chart-owned bar state — do not rely on hotStore snapshot for series paint */
  const [chartLiveBar, setChartLiveBar] = useState<ChartBar | null>(null);
  const [barRecvCount, setBarRecvCount] = useState(0);
  const [chartPaint, setChartPaint] = useState("none");
  const [indPanelOpen, setIndPanelOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  /** The strategy editor (platform 0.28.0): open on this. */
  const [editing, setEditing] = useState<EditorStart | null>(null);
  /** The strategy as it stands in the open editor. */
  const draft = useRef<EditorStart["spec"] | null>(null);
  if (!editing) draft.current = null;
  const [strategySpec, setStrategySpec] = useState<StrategySpec | undefined>(undefined);
  const [strategyLast, setStrategyLast] = useState<Awaited<ReturnType<typeof window.ta.agent.getState>>["last"]>(undefined);
  const [indicatorConfig, setIndicatorConfig] = useState<IndicatorConfig>(() => loadIndicatorConfig());
  const [liveFootprint, setLiveFootprint] = useState<FootprintBar | null>(null);
  const [agentOn, setAgentOn] = useState(true);
  const [strategyId, setStrategyId] = useState("ema-cross-9-21@0.1.0");
  const [catalogId, setCatalogId] = useState(() => loadTradeControlsPrefs().catalogId);
  const [strategyLabel, setStrategyLabel] = useState("EMA Cross 9/21");
  const [strategyDesc, setStrategyDesc] = useState("");
  const [strategyHelp, setStrategyHelp] = useState("");
  const [strategyAgg, setStrategyAgg] = useState("aggressive");
  const [strategyParams, setStrategyParams] = useState<StrategyParams>({});
  const [bbBoundaryTol, setBbBoundaryTol] = useState(0.05);
  const [warmupBars, setWarmupBars] = useState(() => loadTradeControlsPrefs().warmupBars);
  const [maxPos, setMaxPos] = useState(() => loadTradeControlsPrefs().maxPositionShares);
  const [helpOpen, setHelpOpen] = useState(true);
  const [strategies, setStrategies] = useState<StrategyCatalogItem[]>([]);
  const [agentEvents, setAgentEvents] = useState<AgentDecisionEvent[]>([]);
  const [bottomTab, setBottomTab] = useState<"ledger" | "agent">("agent");
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);
  const railDragRef = useRef<{ startX: number; startW: number } | null>(null);

  useEffect(() => {
    saveRailWidthPx(railW);
  }, [railW]);

  const storeVersion = useSyncExternalStore(hotStore.subscribe, hotStore.getSnapshot, () => 0);
  const quote = hotStore.quote;
  void storeVersion;

  const playing = replay?.playing === true;
  const hasStarted =
    playing || forming || (replay?.index ?? 0) > 0 || !!chartLiveBar?.partial;
  const isPaused = sessionReady && !playing && hasStarted;

  const decisionMarkers = useMemo(
    () => decisionMarkersFromEvents(agentEvents),
    [agentEvents],
  );

  const summary = useMemo(() => {
    const open = ledger.filter((r) => r.status === "open");
    const closed = ledger.filter((r) => r.status === "closed");
    const winRows = closed.filter((r) => (r.realizedPl ?? 0) > 0);
    const lossRows = closed.filter((r) => (r.realizedPl ?? 0) < 0);
    const wins = winRows.length;
    const losses = lossRows.length;
    const winUsd = winRows.reduce((s, r) => s + (r.realizedPl ?? 0), 0);
    const lossUsd = lossRows.reduce((s, r) => s + (r.realizedPl ?? 0), 0);
    const net = closed.reduce((s, r) => s + (r.realizedPl ?? 0), 0);
    const q = quoteRef.current;
    const unrealized = unrealizedPlAllOpens(open, q);
    const agg = aggregateOpenPos(open);
    return {
      openCount: open.length,
      closedCount: closed.length,
      wins,
      losses,
      winUsd,
      lossUsd,
      net,
      unrealized,
      openLegs: open,
      posLabel: agg?.label ?? "Flat",
      openQty: agg?.totalQty ?? 0,
    };
  }, [ledger, quote, storeVersion]);

  useEffect(() => {
    const offBar = window.ta.onBar(({ bar, partial, footprint }) => {
      const next = { ...bar, partial: !!partial };
      hotStore.writeLiveBar(next);
      setChartLiveBar(next);
      setBarRecvCount((n) => n + 1);
      setForming(!!partial);
      setLiveFootprint(footprint ?? null);
    });
    const offQuote = window.ta.onQuote((q: Quote) => {
      quoteRef.current = q;
      hotStore.writeQuote(q);
    });
    const offOrder = window.ta.onOrderState((e: OrderStateEvent) => {
      setStatus(`${e.state.toUpperCase()} ${e.side} ${e.symbol}${e.message ? ` — ${e.message}` : ""}`);
    });
    const offLedger = window.ta.onLedger((rows) => setLedger(rows));
    const offNotify = window.ta.onNotify((n: Notification) => {
      setStatus(n.message);
      if (n.kind === "error") setNotice(n.message);
    });
    const offReplay = window.ta.onReplayState((s) => {
      setReplay(s);
      setCountdownSec(s.countdownSec);
      if (s.intraBarTicks) setIntraTicks(s.intraBarTicks);
    });
    const offSim = window.ta.onSimNow(({ simNowMs: ms, countdownSec: cd }) => {
      setSimNowMs(ms);
      setCountdownSec(cd);
    });
    const offReveal = window.ta.onRevealReset(({ bars, footprints: fps }) => {
      hotStore.writeLiveBar(null);
      setChartLiveBar(null);
      setBarRecvCount(0);
      setChartPaint("cleared");
      setResetBars(bars);
      setResetSeq((n) => n + 1);
      setForming(false);
      setLiveFootprint(fps?.length ? fps[fps.length - 1]! : null);
      setAgentEvents([]);
    });
    const offAgent = window.ta.onAgentDecision((e: AgentDecisionEvent) => {
      setAgentEvents((prev) => [e, ...prev].slice(0, 400));
      // Do not auto-flip Ledger ↔ Agent Log — user may be watching ledger performance.
      const rej = e.decisions.find((d) => !d.ok);
      if (rej) setNotice(`Risk: ${rej.reason}`);
      else if (e.intents.length > 0) {
        setStatus(`${e.feedback.verdict.toUpperCase()} — ${e.feedback.summary}`);
      }
    });
    void window.ta.ledger.list().then(setLedger);
    void window.ta.agent.getState().then(async (s) => {
      setAgentOn(s.enabled);
      const prefs = loadTradeControlsPrefs();
      let state = s;
      // Restore last strategy before trade controls (setStrategy resets warmup floor)
      if (prefs.catalogId && prefs.catalogId !== s.catalogId) {
        const sr = await window.ta.agent.setStrategy(prefs.catalogId);
        if (sr.ok && sr.state) state = sr.state;
      }
      setStrategyId(state.strategyId);
      setCatalogId(state.catalogId);
      setStrategyLabel(state.label);
      setStrategyDesc(state.description);
      setStrategyHelp(state.help);
      setStrategyAgg(state.aggressiveness);
      setStrategyParams(state.params);
      setStrategySpec(state.spec);
      setStrategyLast(state.last);
      if (typeof state.params.boundaryTolUsd === "number") {
        setBbBoundaryTol(state.params.boundaryTolUsd);
      }
      const r = await window.ta.agent.setTradeControls({
        qty: prefs.qty,
        tolUsd: state.tradeControls.tolUsd,
        warmupBars: prefs.warmupBars,
        maxPositionShares: prefs.maxPositionShares,
      });
      const tc = r.state.tradeControls;
      setQty(tc.qty);
      setTol(tc.tolUsd);
      setWarmupBars(tc.warmupBars);
      setMaxPos(tc.maxPositionShares);
      setCatalogId(r.state.catalogId);
      saveTradeControlsPrefs({
        qty: tc.qty,
        maxPositionShares: tc.maxPositionShares,
        warmupBars: tc.warmupBars,
        catalogId: r.state.catalogId,
      });
    });
    void window.ta.agent.listStrategies().then(setStrategies);
    return () => {
      offBar();
      offQuote();
      offOrder();
      offLedger();
      offNotify();
      offReplay();
      offSim();
      offReveal();
      offAgent();
    };
  }, []);

  const onLoad = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    setSessionReady(false);
    hotStore.writeLiveBar(null);
    setChartLiveBar(null);
    setBarRecvCount(0);
    setChartPaint("none");
    setSessionBars([]);
    setLiveFootprint(null);
    setAgentEvents([]);
    const res = await window.ta.replay.load({
      symbol: symbol.trim().toUpperCase(),
      date,
      timeframe: "1Min",
    });
    setBusy(false);
    if (!res.ok) {
      setNotice(res.error ?? "Load failed");
      setStatus("Load failed");
      return;
    }
    setSessionBars(res.sessionBars ?? []);
    setSessionReady(true);
    await window.ta.replay.setIntraBarTicks(intraTicks);
    setStatus(
      `Loaded ${res.barCount} bars · warmup ${res.warmupCount ?? 0} · ${res.symbol} · ${res.date} · recorded trades — chart cleared; Play to reveal`,
    );
  }, [symbol, date, intraTicks]);

  async function onPlay() {
    const res = await window.ta.replay.play();
    if (!res.ok) setNotice(res.error ?? "Play failed");
    else setStatus("PLAYING — revealing candles");
  }

  async function onPause() {
    await window.ta.replay.pause();
  }

  async function onReset() {
    const res = await window.ta.replay.reset();
    if (!res.ok) setNotice(res.error ?? "Reset failed");
    else setStatus("Reset to bar 0 — chart cleared");
  }

  async function onIntraChange(n: number) {
    setIntraTicks(n);
    await window.ta.replay.setIntraBarTicks(n);
  }

  async function onFillDelayChange(sec: number) {
    setFillDelayMax(sec);
    await window.ta.orders.setFillDelayMaxSec(sec);
  }

  async function pushTradeControls(next?: {
    qty?: number;
    tolUsd?: number;
    warmupBars?: number;
    maxPositionShares?: number;
  }) {
    const c = {
      qty: next?.qty ?? qty,
      tolUsd: next?.tolUsd ?? tol,
      warmupBars: next?.warmupBars ?? warmupBars,
      maxPositionShares: next?.maxPositionShares ?? maxPos,
    };
    const r = await window.ta.agent.setTradeControls(c);
    setStrategyParams(r.state.params);
    setWarmupBars(r.state.tradeControls.warmupBars);
    setMaxPos(r.state.tradeControls.maxPositionShares);
    setQty(r.state.tradeControls.qty);
    saveTradeControlsPrefs({
      qty: r.state.tradeControls.qty,
      maxPositionShares: r.state.tradeControls.maxPositionShares,
      warmupBars: r.state.tradeControls.warmupBars,
      catalogId: r.state.catalogId,
    });
    return r;
  }

  async function fire(side: "long" | "short") {
    setNotice(null);
    if (!quoteRef.current) {
      setNotice("No quote — Load and Play first");
      return;
    }
    await pushTradeControls();
    const req = {
      symbol: symbol.trim().toUpperCase(),
      qty,
      tol,
      allowPartialFill: allowPartial,
    };
    const res =
      side === "long"
        ? await window.ta.orders.placeLong(req)
        : await window.ta.orders.placeShort(req);
    if (!res.ok) setNotice(res.error ?? "Order failed");
  }

  async function onFlatten() {
    const res = await window.ta.orders.flatten();
    if (!res.ok) setNotice(res.error ?? "Flatten failed");
  }

  async function onClearLedger() {
    await window.ta.ledger.clear();
    setStatus("Ledger cleared");
  }

  function onResizeStart(e: React.PointerEvent) {
    dragRef.current = { startY: e.clientY, startH: ledgerH };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onResizeMove(e: React.PointerEvent) {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    setLedgerH(Math.min(420, Math.max(80, dragRef.current.startH + dy)));
  }

  function onResizeEnd() {
    dragRef.current = null;
  }

  function onRailResizeStart(e: React.PointerEvent) {
    railDragRef.current = { startX: e.clientX, startW: railW };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onRailResizeMove(e: React.PointerEvent) {
    if (!railDragRef.current) return;
    // Drag handle left → wider rail (right panel)
    const dx = railDragRef.current.startX - e.clientX;
    setRailW(clampRailWidthPx(railDragRef.current.startW + dx));
  }

  function onRailResizeEnd() {
    railDragRef.current = null;
  }

  function onRailResizeKey(e: React.KeyboardEvent) {
    const step = e.shiftKey ? 24 : 12;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setRailW((w) => clampRailWidthPx(w + step));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setRailW((w) => clampRailWidthPx(w - step));
    } else if (e.key === "Home") {
      e.preventDefault();
      setRailW(RAIL_W_MIN);
    } else if (e.key === "End") {
      e.preventDefault();
      setRailW(RAIL_W_MAX);
    }
  }

  async function chooseStrategy(id: string) {
    const r = await window.ta.agent.setStrategy(id);
    if (!r.ok || !r.state) {
      setNotice(r.error ?? "Strategy switch failed");
      return;
    }
    setCatalogId(r.state.catalogId);
    setStrategyId(r.state.strategyId);
    setStrategyLabel(r.state.label);
    setStrategyDesc(r.state.description);
    setStrategyHelp(r.state.help);
    setStrategyAgg(r.state.aggressiveness);
    setStrategyParams(r.state.params);
    setStrategySpec(r.state.spec);
    setStrategyLast(r.state.last);
    setQty(r.state.tradeControls.qty);
    setWarmupBars(r.state.tradeControls.warmupBars);
    setMaxPos(r.state.tradeControls.maxPositionShares);
    saveTradeControlsPrefs({
      qty: r.state.tradeControls.qty,
      maxPositionShares: r.state.tradeControls.maxPositionShares,
      warmupBars: r.state.tradeControls.warmupBars,
      catalogId: r.state.catalogId,
    });
    if (typeof r.state.params.boundaryTolUsd === "number") {
      setBbBoundaryTol(Number(r.state.params.boundaryTolUsd));
    }
    setAgentEvents([]);
    setHelpOpen(true);
    setStatus(
      `Strategy → ${r.state.label} · warmup ${r.state.tradeControls.warmupBars} · maxPos ${r.state.tradeControls.maxPositionShares}`,
    );
  }

  const isOwn = catalogId.startsWith("my-");
  async function editStrategy() {
    try {
      if (isOwn) {
        const s = await window.ta.strategies.get(catalogId);
        setEditing({ spec: s.spec, id: s.id, version: s.version, origin: "", ...(s.last ? { last: s.last } : {}) });
      } else {
        const spec = window.ta.strategies.copy(catalogId);
        if (spec) setEditing({ spec, origin: `a copy of ${strategyLabel}, not saved yet` });
      }
    } catch (err) {
      setNotice((err as Error).message);
    }
  }
  /** What the coach drafted opens in the editor; nothing is saved until the person saves it. */
  async function openDraft(spec: StrategySpec, forId?: string, chat?: string) {
    const mine = forId ? await window.ta.strategies.get(forId).catch(() => undefined) : undefined;
    const from = chat ? { chat } : {};
    setEditing(mine ? { spec, id: mine.id, version: mine.version, origin: "", changed: true, ...from } : { spec, origin: "drafted with the coach, not saved yet", ...from });
  }

  // A page left open over an update runs the old version, and lacks what came since (0.33.0).
  const [newer, setNewer] = useState("");
  useEffect(() => {
    const look = () =>
      void fetch("/health").then((r) => (r.ok ? r.json() : {})).then((h: { version?: string }) => setNewer(h.version && h.version !== __TP_VERSION__ ? h.version : ""), () => undefined);
    look();
    const t = setInterval(look, 60_000);
    window.addEventListener("focus", look);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", look);
    };
  }, []);

  const posLabel = summary.posLabel;

  return (
    <div className="app">
      {newer && (
        <p className="newerBar" role="status">
          This page is version {__TP_VERSION__}; {newer} is running now. Save what you are working on, then
          <button type="button" className="btnTiny" onClick={() => location.reload()}>
            reload
          </button>
        </p>
      )}
      <header className="topbar">
        <span className="brand">Trade Agent {__TP_VERSION__}</span>
        <span className="badge">Historic</span>
        <span className="badge">Agent · {strategyLabel}</span>
        <span className="badge disabled" title="Replay only: the agent trades the simulator account, never a broker account">Paper (later)</span>
        <div className="countdown" title="Sim time remaining until bar close">
          <span className="countdown__label">BAR</span>
          <span className="countdown__val">{formatCountdown(countdownSec)}</span>
        </div>
        <span className="muted" style={{ marginLeft: "auto", fontSize: "0.8rem" }}>
          Recorded session replay · simulator fills (order engine, sim account)
        </span>
      </header>

      <div className="toolbar">
        <label className="field rowish">
          <span className="muted">Symbol</span>
          <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} size={6} />
        </label>
        <label className="field rowish">
          <span className="muted">Date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>

        <button
          type="button"
          className={`btn btnLoad ${busy ? "isBusy" : ""} ${sessionReady && !playing ? "isReady" : ""}`}
          disabled={busy}
          onClick={() => void onLoad()}
          aria-busy={busy}
        >
          {busy ? "Loading…" : "Load"}
        </button>
        <button
          type="button"
          className={`btn btnPlay ${playing ? "isActive" : ""}`}
          onClick={() => void onPlay()}
          disabled={!sessionReady || busy || playing}
          aria-pressed={playing}
        >
          Play
        </button>
        <button
          type="button"
          className={`btn btnPause ${isPaused ? "isActive" : ""}`}
          onClick={() => void onPause()}
          disabled={!sessionReady || busy || !playing}
          aria-pressed={isPaused}
        >
          Pause
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => void onReset()}
          disabled={!sessionReady || busy}
          title="Rewind to bar 0 without reloading data"
        >
          Reset
        </button>

        <label className="field rowish">
          <span className="muted">Speed</span>
          <select
            value={String(replay?.speed ?? 1)}
            onChange={(e) => void window.ta.replay.setSpeed(Number(e.target.value))}
          >
            <option value="1">1×</option>
            <option value="2">2×</option>
            <option value="5">5×</option>
            <option value="10">10×</option>
            <option value="30">30×</option>
          </select>
        </label>

        <span className="muted statusMeta">
          {!sessionReady
            ? "No session"
            : playing
              ? `PLAYING · bar ${replay?.index ?? 0}/${replay?.total ?? 0}`
              : isPaused
                ? `PAUSED · bar ${replay?.index ?? 0}/${replay?.total ?? 0}`
                : `READY · bar ${replay?.index ?? 0}/${replay?.total ?? 0}`}
          {simNowMs != null ? ` · ${new Date(simNowMs).toLocaleTimeString()}` : ""}
        </span>
      </div>

      <div
        className="main"
        style={{ gridTemplateColumns: `auto minmax(0, 1fr) 8px ${railW}px` }}
      >
        <div className="leftTabs">
          {!coachOpen ? (
            <IndicatorPanel
              open={indPanelOpen}
              onOpenChange={setIndPanelOpen}
              config={indicatorConfig}
              onConfigChange={(cfg) => {
                setIndicatorConfig(cfg);
                saveIndicatorConfig(cfg);
              }}
            />
          ) : null}
          {!indPanelOpen ? (
            <CoachPanel
              tool="agent"
              open={coachOpen}
              onOpenChange={setCoachOpen}
              news={() => newsWindow(symbol.trim(), simNowMs)}
              onStrategy={(spec, forId, chat) => void openDraft(spec, forId, chat)}
              screen={() =>
                agentScreen({
                  symbol: symbol.trim().toUpperCase(),
                  date,
                  simNowMs,
                  bars: sessionBars,
                  live: chartLiveBar,
                  ledger,
                  events: agentEvents,
                  strategy: { id: strategyId, label: strategyLabel, description: strategyDesc, help: strategyHelp, params: strategyParams, own: isOwn, ...(strategySpec ? { spec: strategySpec } : {}), ...(strategyLast ? { last: strategyLast } : {}) },
                  controls: { on: agentOn, qty, maxPos, tol, warmupBars },
                })
              }
            />
          ) : null}
        </div>
        <div className="chart-wrap">
          <div className="ohlc-strip">
            <span>
              Last <strong>{quote?.last?.toFixed(2) ?? "—"}</strong>
            </span>
            <span>
              Bid <strong>{quote?.bid?.toFixed(2) ?? "—"}</strong>
            </span>
            <span>
              Ask <strong>{quote?.ask?.toFixed(2) ?? "—"}</strong>
            </span>
            <span className="feed-label">
              feed <strong>{quote?.feedLabel ?? "—"}</strong>
            </span>
            <span title="Renderer bar receive / chart paint diagnostics">
              barsRecv <strong>{barRecvCount}</strong> · paint <strong>{chartPaint}</strong>
              {chartLiveBar
                ? ` · c ${chartLiveBar.close.toFixed(2)}`
                : ""}
            </span>
          </div>
          <div style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden", position: "relative" }}>
            <CandleChart
              sessionBars={sessionBars}
              resetBars={resetBars}
              resetSeq={resetSeq}
              liveBar={chartLiveBar}
              indicatorConfig={indicatorConfig}
              decisionMarkers={decisionMarkers}
              onChartError={(message) => setNotice(`Chart: ${message}`)}
              onChartPaint={(info) =>
                setChartPaint(
                  info.mode === "update"
                    ? `upd ${info.time ?? ""}`
                    : info.mode === "seed"
                      ? `seed ${info.time ?? ""}`
                      : info.mode,
                )
              }
            />
            <FootprintHud
              visible={isEnabled(indicatorConfig, "footprint")}
              fp={liveFootprint}
            />
          </div>
        </div>

        <div
          className="railResize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize strategy rail"
          aria-valuemin={RAIL_W_MIN}
          aria-valuemax={RAIL_W_MAX}
          aria-valuenow={railW}
          tabIndex={0}
          title="Drag to resize strategy rail width"
          onPointerDown={onRailResizeStart}
          onPointerMove={onRailResizeMove}
          onPointerUp={onRailResizeEnd}
          onKeyDown={onRailResizeKey}
        />

        <aside className="rail">
          <div className="liveStatus" aria-live="polite">
            <div className="liveStatus__sym">{symbol.trim().toUpperCase() || "—"}</div>
            <div className="liveStatus__book">
              <span className="bid">Bid {quote?.bid != null ? quote.bid.toFixed(2) : "—"}</span>
              <span className="ask">Ask {quote?.ask != null ? quote.ask.toFixed(2) : "—"}</span>
            </div>
            <div className="liveStatus__last">
              Last {quote?.last != null ? quote.last.toFixed(4) : "—"}
            </div>
            <div className={`liveStatus__pos ${summary.openCount === 0 ? "isFlat" : ""}`}>
              {posLabel}
            </div>
            {summary.openCount > 0 ? (
              <div className={summary.unrealized >= 0 ? "plWin" : "plLoss"}>
                uP/L {fmtPl(summary.unrealized)}
              </div>
            ) : null}
          </div>

          <div className="agentPanel">
            <div className="agentPanel__title">StrategyRuntime</div>
            <label className="field">
              <span className="muted">Strategy selector</span>
              <select
                value={catalogId}
                aria-label="Strategy selector"
                onChange={(e) => void chooseStrategy(e.target.value)}
              >
                {strategies.some((s) => s.own) ? (
                  <optgroup label="My strategies">
                    {strategies.filter((s) => s.own).map((s) => (
                      <option key={s.id} value={s.id} title={s.help}>
                        {s.label} — v{s.version}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                <optgroup label="Built-in">
                  {strategies.filter((s) => !s.own).map((s) => (
                    <option key={s.id} value={s.id} title={s.help}>
                      [{s.rank}] {s.label} — {s.aggressiveness}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            <div className="strategyActs">
              <button type="button" className="btnTiny" onClick={() => void editStrategy()}>
                {isOwn ? "Edit" : "Copy and edit"}
              </button>
              <button type="button" className="btnTiny" onClick={() => setEditing({ spec: emptySpec(qty), origin: "new, not saved yet" })}>
                New
              </button>
              {isOwn ? (
                <>
                  <button type="button" className="btnTiny" title="Share it in the community, with how it did on stored days" onClick={() => window.open(`/strategies/${encodeURIComponent(catalogId)}`, "_blank", "noopener")}>
                    Share
                  </button>
                  <button
                    type="button"
                    className="btnTiny"
                    onClick={() => {
                      if (!confirm(`Remove "${strategyLabel}" from your list? Its versions are kept, because your record names them.`)) return;
                      void window.ta.strategies.archive(catalogId).then(async () => {
                        await chooseStrategy("ema-cross-9-21");
                        setStrategies(await window.ta.agent.listStrategies());
                      }, (e: Error) => setNotice(e.message));
                    }}
                  >
                    Remove
                  </button>
                </>
              ) : null}
            </div>
            <div className={`strategyMeta strategyMeta--${strategyAgg}`}>
              <span className="strategyMeta__badge">{isOwn ? "mine" : strategyAgg}</span>
              <span className="muted" style={{ fontSize: "0.72rem" }}>
                {strategyId}
              </span>
              <button
                type="button"
                className="btnTiny"
                aria-expanded={helpOpen}
                onClick={() => setHelpOpen((o) => !o)}
              >
                {helpOpen ? "Hide help" : "Strategy help"}
              </button>
            </div>
            <p className="muted strategyMeta__desc">{strategyDesc || "Risk-gated · finalized bars only"}</p>
            {helpOpen && strategyHelp ? (
              <pre className="strategyHelp" role="note">
                {strategyHelp}
              </pre>
            ) : null}
            {typeof strategyParams.boundaryTolUsd === "number" ||
            catalogId === "jc-bb" ||
            catalogId === "jc-bb-2" ||
            catalogId === "jc-bb-3" ||
            catalogId.startsWith("bb-boundary") ||
            catalogId.startsWith("bb-mid") ? (
              <label className="field">
                <span className="muted">BB boundary tol ($)</span>
                <div className="tolRow">
                  <input
                    className="tolInput"
                    type="number"
                    min={0}
                    step={0.001}
                    value={bbBoundaryTol}
                    aria-label="BB boundary tolerance dollars"
                    onChange={(e) => {
                      const v = Math.max(0, Number(e.target.value) || 0);
                      setBbBoundaryTol(v);
                      void window.ta.agent.setParams({ boundaryTolUsd: v }).then((r) => {
                        setStrategyParams(r.state.params);
                        setStatus(
                          v === 0
                            ? "BB boundary tol → $0 (CROSS-ONLY)"
                            : `BB boundary tol → $${v}`,
                        );
                      });
                    }}
                  />
                  <span className="tolPresets">
                    {[0, 0.005, 0.01, 0.02].map((p) => (
                      <button
                        key={p}
                        type="button"
                        className={`btnTiny ${bbBoundaryTol === p ? "isActive" : ""}`}
                        onClick={() => {
                          setBbBoundaryTol(p);
                          void window.ta.agent.setParams({ boundaryTolUsd: p }).then((r) => {
                            setStrategyParams(r.state.params);
                            setStatus(
                              p === 0
                                ? "BB boundary tol → $0 (CROSS-ONLY)"
                                : `BB boundary tol → $${p}`,
                            );
                          });
                        }}
                      >
                        {p}
                      </button>
                    ))}
                  </span>
                </div>
                <span className="muted" style={{ fontSize: "0.68rem" }}>
                  {catalogId === "jc-bb-3"
                    ? "JC BB 3: same outer tol as BB2. Use mid-walk checkbox to enable mid→outer arm / mid-exit loop."
                    : catalogId === "jc-bb-2"
                      ? "JC BB 2: pierce always; tol>0 also |HIGH−up|/|LOW−lo|≤tol (wick) and |close−band|≤tol. $0 = pierce/cross only."
                      : catalogId === "jc-bb"
                        ? "JC BB: CROSS always; tol>0 also |close−band|≤tol. $0 = cross-only."
                        : "Trigger when |close − band| ≤ tol (not fill Tol)."}
                </span>
              </label>
            ) : null}
            {catalogId === "jc-bb-3" ? (
              <label className="field rowish">
                <input
                  type="checkbox"
                  checked={strategyParams.midWalk === true}
                  aria-label="mid-walk"
                  onChange={(e) => {
                    const on = e.target.checked;
                    void window.ta.agent.setParams({ midWalk: on }).then((r) => {
                      setStrategyParams(r.state.params);
                      setStatus(on ? "JC BB 3 mid-walk ON" : "JC BB 3 mid-walk OFF (pure BB2)");
                    });
                  }}
                />
                mid-walk
              </label>
            ) : null}
            <label className="field rowish">
              <input
                type="checkbox"
                checked={agentOn}
                onChange={(e) => {
                  const on = e.target.checked;
                  void window.ta.agent.setEnabled(on).then((r) => {
                    setAgentOn(r.state.enabled);
                    setStrategyId(r.state.strategyId);
                    setCatalogId(r.state.catalogId);
                    setStatus(on ? "Agent ON — decisions on finalized bars" : "Agent OFF");
                  });
                }}
              />
              Agent enabled
            </label>
            <p className="muted" style={{ fontSize: "0.72rem", margin: 0 }}>
              Detailed rationale for every bar is in the <strong>Agent Log</strong> tab below.
            </p>
          </div>

          <div className="agentPanel">
            <div className="agentPanel__title">Agent / risk controls</div>
            <div className="muted" style={{ fontSize: "0.68rem", marginBottom: 4 }}>
              Qty / Max pos / Warmup persist across restarts (local prefs).
            </div>
            <div className="field">
              <label htmlFor="qty">Qty (agent + manual)</label>
              <input
                id="qty"
                type="number"
                min={1}
                value={qty}
                onChange={(e) => {
                  const v = Math.max(1, Number(e.target.value) || 1);
                  setQty(v);
                  // Raising qty also raises maxPos so entries are not REJ'd
                  const nextMax = Math.max(maxPos, v);
                  setMaxPos(nextMax);
                  void pushTradeControls({ qty: v, maxPositionShares: nextMax });
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="maxPos">Max position (risk)</label>
              <input
                id="maxPos"
                type="number"
                min={1}
                value={maxPos}
                title="Must be ≥ Qty or Risk rejects enters (was stuck at .env 500)"
                onChange={(e) => {
                  const v = Math.max(1, Math.floor(Number(e.target.value) || 1));
                  setMaxPos(v);
                  void pushTradeControls({ maxPositionShares: v });
                }}
              />
              <span className="muted" style={{ fontSize: "0.68rem" }}>
                Must be ≥ Qty. Your REJ was qty 1000 &gt; maxPos 500 (.env).
              </span>
            </div>
            <div className="field">
              <label htmlFor="tol">Tol ($) — fills</label>
              <input
                id="tol"
                type="number"
                step={0.01}
                value={tol}
                onChange={(e) => {
                  const v = Math.max(0, Number(e.target.value) || 0);
                  setTol(v);
                  void pushTradeControls({ tolUsd: v });
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="warmup">Warmup (bars)</label>
              <input
                id="warmup"
                type="number"
                min={0}
                step={1}
                value={warmupBars}
                title="Finalized bars before agent runs — exact value, no strategy floor"
                onChange={(e) => {
                  const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
                  setWarmupBars(v);
                  void pushTradeControls({ warmupBars: v });
                }}
              />
              <span className="muted" style={{ fontSize: "0.68rem" }}>
                Candles needed before it decides. The day's pre-market candles count, so it usually starts at the open.
              </span>
            </div>
          </div>


          <label className="field rowish">
            <input
              type="checkbox"
              checked={allowPartial}
              onChange={(e) => setAllowPartial(e.target.checked)}
            />
            Allow partial
          </label>
          <div className="row">
            <button type="button" className="long" onClick={() => void fire("long")}>
              Manual Long
            </button>
            <button type="button" className="short" onClick={() => void fire("short")}>
              Manual Short
            </button>
          </div>
          <div className="flattenZone">
            <button type="button" className="flatten" onClick={() => void onFlatten()}>
              Flatten
            </button>
          </div>
          <div className="status-line">{status}</div>
          {notice ? <div className="notice">{notice}</div> : null}
        </aside>
      </div>

      <div
        className="ledgerResize"
        onPointerDown={onResizeStart}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        title="Drag to resize bottom panel"
      />

      <div className="ledger" style={{ height: ledgerH }}>
        <div className="bottomTabs" role="tablist" aria-label="Bottom panel">
          <button
            type="button"
            role="tab"
            aria-selected={bottomTab === "ledger"}
            className={`bottomTab ${bottomTab === "ledger" ? "isActive" : ""}`}
            onClick={() => setBottomTab("ledger")}
          >
            Ledger
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={bottomTab === "agent"}
            className={`bottomTab ${bottomTab === "agent" ? "isActive" : ""}`}
            onClick={() => setBottomTab("agent")}
          >
            Agent Log
            {agentEvents.length > 0 ? (
              <span className="bottomTab__count">{agentEvents.length}</span>
            ) : null}
          </button>
        </div>

        {bottomTab === "ledger" ? (
          <>
            <div className="ledgerSummary">
              <span>
                Open <strong>{summary.openCount}</strong>
              </span>
              <span>
                Closed <strong>{summary.closedCount}</strong>
              </span>
              <span>
                W/L <strong>{summary.wins}/{summary.losses}</strong>
                {summary.wins > 0 ? (
                  <span className="plWin" title="Sum of winning closed P/L">
                    {" "}
                    {fmtPl(summary.winUsd)}
                  </span>
                ) : null}
                {summary.losses > 0 ? (
                  <span className="plLoss" title="Sum of losing closed P/L">
                    {" "}
                    {fmtPl(summary.lossUsd)}
                  </span>
                ) : null}
              </span>
              <span className={summary.net >= 0 ? "plWin" : "plLoss"} title="Net realized P/L (USD)">
                Net {fmtPl(summary.net)}
              </span>
              <span
                className={summary.unrealized >= 0 ? "plWin" : "plLoss"}
                title="Unrealized open P/L (USD)"
              >
                uP/L {fmtPl(summary.unrealized)}
              </span>
              <span className="ledgerActions">
                <button type="button" className="btnTiny" onClick={() => void onClearLedger()}>
                  Clear ledger
                </button>
                <button type="button" className="btnTiny" onClick={() => exportLedgerCsv(ledger)}>
                  Export ledger
                </button>
              </span>
            </div>
            <div className="ledgerScroll">
              <table>
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Side</th>
                    <th>Qty</th>
                    <th>Entry</th>
                    <th>Entry time</th>
                    <th>Exit</th>
                    <th>Exit time</th>
                    <th>P/L ($)</th>
                    <th>quoteSource</th>
                    <th>spread</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="muted">
                        No ledger rows yet
                      </td>
                    </tr>
                  ) : (
                    ledger.map((r) => (
                      <tr key={r.id}>
                        <td>{r.status}</td>
                        <td>{r.side}</td>
                        <td>{r.qty}</td>
                        <td>{r.entryAvg.toFixed(2)}</td>
                        <td title={new Date(r.openedAtMs).toISOString()}>
                          {formatLedgerTimeEt(r.openedAtMs)}
                        </td>
                        <td>{r.exitAvg?.toFixed(2) ?? "—"}</td>
                        <td
                          title={
                            r.closedAtMs != null
                              ? new Date(r.closedAtMs).toISOString()
                              : undefined
                          }
                        >
                          {r.closedAtMs != null ? formatLedgerTimeEt(r.closedAtMs) : "—"}
                        </td>
                        <td className={(r.realizedPl ?? 0) >= 0 ? "plWin" : "plLoss"}>
                          {r.realizedPl != null ? fmtPl(r.realizedPl) : "—"}
                        </td>
                        <td>{r.quoteSource ?? "—"}</td>
                        <td>{r.spread != null ? r.spread.toFixed(4) : "—"}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <>
            <div className="ledgerSummary">
              <span>
                Triggers <strong>{agentEvents.length}</strong>
              </span>
              <span>
                Trades{" "}
                <strong>
                  {
                    agentEvents.filter((e) =>
                      e.feedback.verdict.startsWith("enter") ||
                      e.feedback.verdict.startsWith("flatten"),
                    ).length
                  }
                </strong>
              </span>
              <span className="muted">{strategyId}</span>
              <span className="ledgerActions">
                <button
                  type="button"
                  className="btnTiny"
                  onClick={() => setAgentEvents([])}
                >
                  Clear agent log
                </button>
              </span>
            </div>
            <div className="ledgerScroll agentLogScroll" aria-live="polite">
              {agentEvents.length === 0 ? (
                <div className="muted agentLogEmpty">
                  Load a session and Play — every finalized bar writes a row here. Prefer
                  always-in strategies (Price×EMA5 / Scalp 5/8 / EMA 9/21) to see the agent trade.
                </div>
              ) : (
                <table className="agentLogTable">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Verdict</th>
                      <th>Pos</th>
                      <th>Close</th>
                      <th title="EMA fast / BB upper / RSI / MACD">Fast/Up</th>
                      <th title="EMA slow / BB lower / signal">Slow/Lo</th>
                      <th title="Separation / hist / % stretch">Sep</th>
                      <th>Stack</th>
                      <th>Intent</th>
                      <th>Risk</th>
                      <th>Why</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agentEvents.map((e, idx) => {
                      const ind = e.feedback.indicators;
                      const intent = e.intents[0];
                      const decision = e.decisions[0];
                      const riskLabel = !intent
                        ? "—"
                        : decision
                          ? decision.ok
                            ? "OK"
                            : "REJ"
                          : "?";
                      const riskDetail = decision?.reason ?? "";
                      const intentLabel = intent
                        ? `${intent.action}/${intent.side}×${intent.qty}`
                        : "—";
                      const why = e.feedback.summary;
                      const tip = [
                        ...e.feedback.detailLines,
                        riskDetail ? `Risk: ${riskDetail}` : "",
                      ]
                        .filter(Boolean)
                        .join("\n");
                      return (
                        <tr
                          key={`${e.barTime}-${e.atMs}-${idx}`}
                          className={`agentRow agentRow--${e.feedback.verdict}`}
                          title={tip}
                        >
                          <td className="nowrap" title={`unix ${e.barTime}`}>
                            {formatBarTimeEt(e.barTime)}
                          </td>
                          <td>
                            <span className={`agentVerdict agentVerdict--${e.feedback.verdict}`}>
                              {e.feedback.verdict}
                            </span>
                          </td>
                          <td>{e.positionQty}</td>
                          <td>{fmtNum(e.bar.close, 2)}</td>
                          <td>{ind.emaFast != null ? fmtNum(ind.emaFast) : "—"}</td>
                          <td>{ind.emaSlow != null ? fmtNum(ind.emaSlow) : "—"}</td>
                          <td>{ind.separation != null ? fmtNum(ind.separation) : "—"}</td>
                          <td className="agentStack">
                            {ind.stack != null ? String(ind.stack) : "—"}
                          </td>
                          <td className={intent ? "agentIntent" : "muted"}>{intentLabel}</td>
                          <td
                            className={
                              riskLabel === "OK"
                                ? "agentEntry__intentOk"
                                : riskLabel === "REJ"
                                  ? "agentEntry__intentRej"
                                  : "muted"
                            }
                            title={riskDetail || undefined}
                          >
                            {riskLabel === "REJ" && riskDetail
                              ? `REJ ${riskDetail.length > 42 ? `${riskDetail.slice(0, 40)}…` : riskDetail}`
                              : riskLabel}
                          </td>
                          <td className="agentWhy">{why}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
      {editing ? (
        <Guard
          what="The strategy editor"
          again={editing}
          about={() => JSON.stringify(draft.current ?? editing.spec, null, 1)}
          ways={[
            { label: "Open it again with your work", go: () => setEditing({ ...editing, spec: draft.current ?? editing.spec, changed: true }) },
            { label: "Close it", go: () => setEditing(null) },
          ]}
        >
        <StrategyEditor
          onDraft={(s) => (draft.current = s)}
          key={JSON.stringify(editing).length + (editing.id ?? editing.origin)}
          start={editing}
          symbol={symbol.trim().toUpperCase() || "RGTI"}
          onClose={() => {
            setEditing(null);
            // A test made in the editor belongs to the strategy: the coach is told of the latest one.
            if (isOwn) void window.ta.strategies.get(catalogId).then((x) => setStrategyLast(x.last), () => undefined);
          }}
          onSaved={(x) => void window.ta.agent.listStrategies().then(async (l) => {
            setStrategies(l);
            await chooseStrategy(x.id);
          })}
        />
        </Guard>
      ) : null}
    </div>
  );
}
