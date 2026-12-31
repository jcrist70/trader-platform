import {
  FILL_DELAY_MAX_OPTIONS,
  TIMEFRAME_MS,
  formatLedgerCsv,
  type ChartBar,
  type FootprintBar,
  type LedgerRow,
  type LedgerTagPatch,
  type LrLoadMeta,
  type LrMinuteBar,
  type Notification,
  type OrderStateEvent,
  type ProtectiveLevels,
  type Quote,
  type ReplayStatePayload,
} from "@tt/shared";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CandleChart } from "./CandleChart";
import { hotStore, quoteRef } from "./hotStore";
import {
  isEnabled,
  loadIndicatorConfig,
  saveIndicatorConfig,
  type IndicatorConfig,
} from "./indicatorConfig";
import { IndicatorPanel } from "./IndicatorPanel";
import { CoachPanel } from "./CoachPanel";
import { StrategyFrame } from "../../platform/StrategyFrame";
import type { EditorOpen, TradeSeen } from "../../../../agent/src/platform/editorLink";
import { candlesText, ledgerText, newsWindow, replayTime } from "../../platform/coachScreen";
import { rthOpenSecForUnixSec } from "./indicators";
import { SessionAssistHud } from "./SessionAssistHud";
import { Ema9CloseStateHud } from "./Ema9CloseStateHud";
import { evaluateEma9CloseState } from "./ema9CloseState";
import { evaluateSessionAssist } from "./sessionAssist";
import {
  formatExitPrice,
  nextExitPriceOnFill,
  shouldClearPendingOnFlat,
} from "./exitPriceDraft";
import { aggregateOpenPos, unrealizedPlAllOpens } from "./openPositionMath";
import { entryLinesFromLedger } from "./entryLines";
import { LedgerRowTagSelects } from "./LedgerRowTagSelects";
import { ProtectiveLegsPanel, useProtectiveLegs } from "./ProtectiveLegs";
import { playStopLossChime, unlockStopLossChime } from "./stopLossChime";
import { unlockBarClockChime } from "./barClockChime";
import { BarClockAlertControls, useBarClockAlerts } from "./BarClockAlertPanel";

/** The platform's version, set when the master builds this page (apps/tutor/build.ts). */
declare const __TP_VERSION__: string;

/** RTH-only bars from dual-series session (warmup excluded). */
function rthBarsFromSession(sessionBars: ChartBar[]): ChartBar[] {
  if (!sessionBars.length) return [];
  const openSec = rthOpenSecForUnixSec(sessionBars[sessionBars.length - 1]!.time);
  return sessionBars.filter((b) => b.time >= openSec);
}

/** Prefer containing 1m bar; else nearest (ATVC Select Bar). */
function pickBarAtTime(pool: ChartBar[], timeSec: number, intervalSec = 60): ChartBar | null {
  if (!pool.length) return null;
  for (const b of pool) {
    if (b.time <= timeSec && timeSec < b.time + intervalSec) return b;
  }
  let best = pool[0]!;
  let bestDist = Math.abs(best.time - timeSec);
  for (const b of pool) {
    const d = Math.abs(b.time - timeSec);
    if (d < bestDist) {
      best = b;
      bestDist = d;
    }
  }
  return best;
}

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

function fmtPl(n: number): string {
  const sign = n >= 0 ? "+" : "-";
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}

function postFillExitHint(
  side: "long" | "short" | undefined,
  price: number,
  bid: number | undefined,
  ask: number | undefined,
): string | null {
  if (side == null || !(price > 0) || bid == null || ask == null || !(bid > 0) || !(ask > 0)) {
    return null;
  }
  if (side === "long") {
    return price <= bid + 1e-9
      ? `Stop — flatten if bid ≤ ${price.toFixed(2)}`
      : `Target — flatten if bid ≥ ${price.toFixed(2)}`;
  }
  return price >= ask - 1e-9
    ? `Stop — flatten if ask ≥ ${price.toFixed(2)}`
    : `Target — flatten if ask ≤ ${price.toFixed(2)}`;
}

function exportLedgerCsv(rows: LedgerRow[]): void {
  const blob = new Blob([formatLedgerCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `tradetutor-ledger-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const LEDGER_TABLE_COLUMNS = [
  "Status",
  "Side",
  "Symbol",
  "urgency",
  "against",
  "lockout",
  "Qty",
  "Entry",
  "Exit",
  "P/L ($)",
  "sessionDate",
  "speed",
  "mode",
  "entryBarTimeMs",
  "exitBarTimeMs",
  "quoteSource",
  "spread",
] as const;

function dash(value: string | number | undefined | null): string {
  if (value == null || value === "") return "—";
  return String(value);
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
const hmEt = (sec: number) => new Date(sec * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });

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
  /** Platform (0.16.6): practice trades recorded or not; null until known. */
  const [recording, setRecording] = useState<boolean | null>(null);
  useEffect(() => {
    void window.tt.recording?.get().then(setRecording).catch(() => setRecording(null));
  }, []);
  const [status, setStatus] = useState("Load a session, then Play.");
  const [notice, setNotice] = useState<string | null>(null);
  const [qty, setQty] = useState(1000);
  const [tol, setTol] = useState(0.01);
  const [allowPartial, setAllowPartial] = useState(true);
  const { stopLoss, setStopLoss, takeProfit, setTakeProfit, protectiveActive } =
    useProtectiveLegs();
  const [busy, setBusy] = useState(false);
  const [simNowMs, setSimNowMs] = useState<number | null>(null);
  const [countdownSec, setCountdownSec] = useState(0);
  const [ledgerH, setLedgerH] = useState(160);
  /** Chart-owned bar state — do not rely on hotStore snapshot for series paint */
  const [chartLiveBar, setChartLiveBar] = useState<ChartBar | null>(null);
  const [barRecvCount, setBarRecvCount] = useState(0);
  const [chartPaint, setChartPaint] = useState("none");
  const [indPanelOpen, setIndPanelOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [indicatorConfig, setIndicatorConfig] = useState<IndicatorConfig>(() => loadIndicatorConfig());
  /** SIP tick-rule buy/sell by bar time — never invent when absent */
  const [footprints, setFootprints] = useState(() => new Map<number, FootprintBar>());
  const [liveFootprint, setLiveFootprint] = useState<FootprintBar | null>(null);
  const [lrMinutes, setLrMinutes] = useState<LrMinuteBar[]>([]);
  const [lrMeta, setLrMeta] = useState<LrLoadMeta | null>(null);
  /** Revealed RTH history for Select Bar pool (ATVC: bars.length ? bars : session) */
  const [revealedBars, setRevealedBars] = useState<ChartBar[]>([]);
  const [selectBarMode, setSelectBarMode] = useState(false);
  /** Platform 0.39.0 (ADR-0032): the strategy editor, opened from here; two candles picked for one; the person's own. */
  const [strategy, setStrategy] = useState<EditorOpen | null>(null);
  const [picking, setPicking] = useState<{ first?: number } | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [mine, setMine] = useState<{ id: string; name: string }[]>([]);
  const loadMine = useCallback(() => void window.tt.strategies?.().then(setMine, () => setMine([])), []);
  useEffect(loadMine, [loadMine]);
  const [protectiveLevels, setProtectiveLevels] = useState<ProtectiveLevels | null>(null);
  const [exitPrice, setExitPrice] = useState("");
  const exitPriceInputRef = useRef<HTMLInputElement | null>(null);
  const exitPriceRef = useRef(exitPrice);
  const prevOpenCountRef = useRef(0);
  const seededFillRowRef = useRef<string | null>(null);
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);
  exitPriceRef.current = exitPrice;

  const storeVersion = useSyncExternalStore(hotStore.subscribe, hotStore.getSnapshot, () => 0);
  const quote = hotStore.quote;
  void storeVersion;

  const playing = replay?.playing === true;
  const hasStarted =
    playing || forming || (replay?.index ?? 0) > 0 || !!chartLiveBar?.partial;
  const isPaused = sessionReady && !playing && hasStarted;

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

  /** Thin chart lines at each open leg's fill: LONG light blue, SHORT orange. */
  const entryLines = useMemo(
    () => entryLinesFromLedger(ledger, symbol),
    [ledger, symbol],
  );

  useEffect(() => {
    console.log("[tt-entry-lines] open legs for chart", {
      symbol: symbol.trim().toUpperCase(),
      count: entryLines.length,
      legs: entryLines.map((l) => ({
        rowId: l.id,
        side: l.side,
        price: l.price,
        qty: l.qty,
      })),
    });
  }, [entryLines, symbol]);

  useEffect(() => {
    const n = summary.openCount;
    if (shouldClearPendingOnFlat(prevOpenCountRef.current, n)) {
      console.log("[tt-exit] position flat — clearing pending Exit $", {
        prevOpen: prevOpenCountRef.current,
        nextOpen: n,
        was: exitPriceRef.current,
      });
      setExitPrice("");
    }
    prevOpenCountRef.current = n;
  }, [summary.openCount]);

  useEffect(() => {
    const opens = ledger.filter((r) => r.status === "open");
    if (opens.length === 0) {
      seededFillRowRef.current = null;
      return;
    }
    const row = opens[0]!;
    if (seededFillRowRef.current === row.id) return;
    seededFillRowRef.current = row.id;
    const kept = exitPriceRef.current;
    const next = nextExitPriceOnFill(kept, row.entryAvg);
    if (next === kept || next === "") {
      console.log("[tt-exit] fill — kept existing Exit $ draft", {
        rowId: row.id,
        fill: row.entryAvg,
        exitPrice: kept,
      });
      return;
    }
    console.log("[tt-exit] fill — default Exit $ to fill price", {
      rowId: row.id,
      fill: row.entryAvg,
      from: kept,
      to: next,
    });
    setExitPrice(next);
  }, [ledger]);

  useEffect(() => {
    const offBar = window.tt.onBar(({ bar, partial, footprint }) => {
      const next = { ...bar, partial: !!partial };
      hotStore.writeLiveBar(next);
      setChartLiveBar(next);
      setBarRecvCount((n) => n + 1);
      setForming(!!partial);
      if (!partial) {
        setRevealedBars((prev) => {
          const without = prev.filter((b) => b.time !== next.time);
          return [...without, { ...next, partial: false }];
        });
      }
      if (footprint) {
        if (partial) {
          setLiveFootprint(footprint);
        } else {
          setFootprints((prev) => {
            const m = new Map(prev);
            m.set(footprint.time, footprint);
            return m;
          });
          setLiveFootprint(null);
        }
      } else if (partial) {
        setLiveFootprint(null);
      }
    });
    const offQuote = window.tt.onQuote((q: Quote) => {
      quoteRef.current = q;
      hotStore.writeQuote(q);
    });
    const offOrder = window.tt.onOrderState((e: OrderStateEvent) => {
      setStatus(`${e.state.toUpperCase()} ${e.side} ${e.symbol}${e.message ? ` — ${e.message}` : ""}`);
      if (e.state === "filled" && e.protectiveKind === "stop") {
        playStopLossChime();
      }
    });
    const offLedger = window.tt.onLedger((rows) => setLedger(rows));
    const offNotify = window.tt.onNotify((n: Notification) => {
      setStatus(n.message);
      if (n.kind === "error") setNotice(n.message);
    });
    const offReplay = window.tt.onReplayState((s) => {
      setReplay(s);
      setCountdownSec(s.countdownSec);
    });
    const offSim = window.tt.onSimNow(({ simNowMs: ms, countdownSec: cd }) => {
      setSimNowMs(ms);
      setCountdownSec(cd);
    });
    const offReveal = window.tt.onRevealReset(({ bars, footprints: fps }) => {
      hotStore.writeLiveBar(null);
      setChartLiveBar(null);
      setLiveFootprint(null);
      setBarRecvCount(0);
      setChartPaint("cleared");
      const m = new Map<number, FootprintBar>();
      for (const fp of fps ?? []) m.set(fp.time, fp);
      setFootprints(m);
      setRevealedBars(bars);
      setResetBars(bars);
      setResetSeq((n) => n + 1);
      setForming(false);
    });
    const offLevels = window.tt.onProtectiveLevels((levels) => {
      setProtectiveLevels(levels);
    });
    void window.tt.ledger.list().then(setLedger);
    return () => {
      offBar();
      offQuote();
      offOrder();
      offLedger();
      offNotify();
      offReplay();
      offSim();
      offReveal();
      offLevels();
    };
  }, []);

  const onLoad = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    setSessionReady(false);
    hotStore.writeLiveBar(null);
    setChartLiveBar(null);
    setLiveFootprint(null);
    setFootprints(new Map());
    setLrMinutes([]);
    setLrMeta(null);
    setRevealedBars([]);
    setSelectBarMode(false);
    setProtectiveLevels(null);
    setBarRecvCount(0);
    setChartPaint("none");
    setSessionBars([]);
    const res = await window.tt.replay.load({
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
    setLrMinutes(res.lrMinutes ?? []);
    setLrMeta(res.lrMeta ?? null);
    setSessionReady(true);
    const lrNote = res.lrMeta?.error
      ? ` · LR unavailable (${res.lrMeta.error})`
      : ` · LR quotes ${res.lrMeta?.quotes ?? 0}${res.lrMeta?.truncated ? " truncated" : ""}`;
    setStatus(
      `Loaded ${res.barCount} bars · warmup ${res.warmupCount ?? 0} · ${res.symbol} · ${res.date} · SIP trades${lrNote} — chart cleared; Play to reveal`,
    );
  }, [symbol, date]);

  async function onPlay() {
    unlockBarClockChime();
    const res = await window.tt.replay.play();
    if (!res.ok) setNotice(res.error ?? "Play failed");
    else setStatus("PLAYING — revealing candles");
  }

  async function onPause() {
    const res = await window.tt.replay.pause();
    if (res && !res.ok) setNotice(res.error ?? "Pause failed");
  }

  async function onReset() {
    setSelectBarMode(false);
    const res = await window.tt.replay.reset();
    if (!res.ok) setNotice(res.error ?? "Reset failed");
    else setStatus("Reset to bar 0 — chart cleared");
  }

  async function onRevealAll() {
    if (!sessionReady) return;
    setSelectBarMode(false);
    setBusy(true);
    setNotice(null);
    hotStore.writeLiveBar(null);
    setChartLiveBar(null);
    try {
      console.info(
        `[tt-replay] reveal_all start index=${replay?.index ?? 0} total=${replay?.total ?? 0}`,
      );
      const res = await window.tt.replay.revealAll();
      if (!res.ok) {
        setNotice(res.error ?? "Reveal all failed");
        return;
      }
      setStatus(
        `Revealed all candles (paused). Reset to rewind; Play continues from end only after Reset.`,
      );
      setNotice(`Revealed all candles (paused). Reset to rewind.`);
      console.info(`[tt-replay] reveal_all done`);
    } finally {
      setBusy(false);
    }
  }

  async function onSelectBarToggle() {
    if (!sessionReady) return;
    const next = !selectBarMode;
    setSelectBarMode(next);
    if (next) {
      setNotice("Select Bar: click a candle to jump the playhead (Esc cancels).");
      setStatus("Select Bar — click a candle (Esc cancels)");
      if (playing) {
        await window.tt.replay.pause();
      }
    } else {
      setNotice(null);
    }
  }

  const onSelectBarAtTime = useCallback(
    async (timeSec: number) => {
      const rth = rthBarsFromSession(sessionBars);
      const pool = revealedBars.length ? revealedBars : rth;
      if (!pool.length) {
        setNotice("No candles on chart — Play or Reveal All first.");
        return;
      }
      const best = pickBarAtTime(pool, timeSec);
      if (!best) {
        setNotice("Could not resolve clicked bar.");
        return;
      }
      const idx = rth.findIndex((b) => b.time === best.time);
      if (idx < 0) {
        setNotice("Selected bar is outside RTH session.");
        return;
      }
      // ATVC: index = selected + 1 so the clicked bar is finalized/revealed
      const seekTo = idx + 1;
      setBusy(true);
      setNotice(null);
      try {
        const res = await window.tt.replay.seek(seekTo);
        if (!res.ok) {
          setNotice(res.error ?? "Seek failed");
          return;
        }
        hotStore.writeLiveBar(null);
        setChartLiveBar(null);
        setSelectBarMode(false);
        const et = new Date(best.time * 1000).toLocaleString("en-US", {
          timeZone: "America/New_York",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
        setStatus(`Seeked to ${et} ET · revealed through bar ${seekTo}. Press Play to continue.`);
        setNotice(`Seeked to ${et} ET · press Play to continue.`);
        console.info(
          JSON.stringify({
            event: "tt_select_bar_seek",
            timeSec: best.time,
            seekTo,
            revealedTarget: seekTo,
          }),
        );
      } finally {
        setBusy(false);
      }
    },
    [sessionBars, revealedBars],
  );

  /** Opens the editor over the Tutor; the replay waits, and the day is shown there only as far as it has been played. */
  const openStrategy = (what: DistributiveOmit<EditorOpen, "tool" | "symbol" | "until">) => {
    if (playing) void window.tt.replay.pause();
    setPicking(null);
    const sym = symbol.trim().toUpperCase();
    const over = !sessionReady || (replay != null && replay.total > 0 && replay.index >= replay.total - 1);
    // Not begun: the clock is the open.
    const at = simNowMs ?? (sessionBars.length ? rthOpenSecForUnixSec(sessionBars[sessionBars.length - 1]!.time) * 1000 : 0);
    setStrategy({ ...what, tool: "Tutor", symbol: sym, ...(over || !at ? {} : { until: { symbol: sym, day: date, ms: at } }) } as EditorOpen);
  };
  const tradeSeen = (r: LedgerRow): TradeSeen => ({ symbol: r.symbol, side: r.side, qty: r.qty, inAt: r.entryBarTimeMs!, inPrice: r.entryAvg, ...(r.exitBarTimeMs != null ? { outAt: r.exitBarTimeMs } : {}), ...(r.exitAvg != null ? { outPrice: r.exitAvg } : {}), ...(r.realizedPl != null ? { pl: r.realizedPl } : {}) });
  const strategyOfRow = (r: LedgerRow) => {
    if (r.entryBarTimeMs == null) return setNotice("This trade has no replay time, so its candle is not known.");
    openStrategy({ open: "trade", trade: tradeSeen(r) });
  };
  /** The trades a strategy is made of (0.40.0): the ticked ones, else every closed one that has its place in the day. */
  const usable = ledger.filter((r) => r.status === "closed" && r.entryBarTimeMs != null);
  const chosen = usable.some((r) => ticked.has(r.id)) ? usable.filter((r) => ticked.has(r.id)) : usable;
  const chosenSaid = chosen.length === 1 ? "this trade" : chosen.length === usable.length ? `these ${chosen.length} trades` : `the ${chosen.length} ticked trades`;
  const strategyOfAll = (addTo?: string) => openStrategy({ open: "trades", trades: [...chosen].sort((a, b) => a.entryBarTimeMs! - b.entryBarTimeMs!).slice(-200).map(tradeSeen), ...(addTo ? { addTo } : {}) });
  const onPick = (timeSec: number) => {
    const shown = (revealedBars.length ? revealedBars : rthBarsFromSession(sessionBars)).filter((b) => simNowMs == null || b.time * 1000 <= simNowMs);
    const b = pickBarAtTime(shown, timeSec);
    if (!b) return setNotice("Click a candle of the regular session.");
    if (picking?.first === undefined) {
      setPicking({ first: b.time });
      return setNotice(`In at ${hmEt(b.time)}. Now click the candle where you would get out (Esc cancels).`);
    }
    const [x, y] = [picking.first, b.time].sort((p, q) => p - q) as [number, number];
    if (x === y) return setNotice("Pick another candle to get out on.");
    const [i, o] = [shown.find((z) => z.time === x)!, shown.find((z) => z.time === y)!];
    setNotice(null);
    // Which way it went says which way it was meant.
    openStrategy({ open: "trade", trade: { symbol: symbol.trim().toUpperCase(), side: o.close >= i.close ? "long" : "short", qty, inAt: x * 1000, inPrice: i.close, outAt: y * 1000, outPrice: o.close, picked: true } });
  };
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setPicking(null);
      setNotice(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);

  useEffect(() => {
    if (!selectBarMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectBarMode(false);
        setNotice(null);
        setStatus("Select Bar cancelled");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectBarMode]);

  const sessionAssist = useMemo(() => {
    if (!isEnabled(indicatorConfig, "sessionAssist") || !sessionReady) return null;
    return evaluateSessionAssist({
      sessionBars,
      revealedRth: revealedBars,
      lrMinutes,
      lrMeta,
      tickFootprints: footprints,
      symbol,
    });
  }, [
    indicatorConfig,
    sessionReady,
    sessionBars,
    revealedBars,
    lrMinutes,
    lrMeta,
    footprints,
    symbol,
  ]);

  const liveBarTime = chartLiveBar?.time ?? null;
  const liveBarPartial = chartLiveBar?.partial === true;
  const ema9CloseState = useMemo(() => {
    if (!isEnabled(indicatorConfig, "ema9CloseState") || !sessionReady) return null;
    return evaluateEma9CloseState({
      sessionBars,
      revealedRth: revealedBars,
      liveBar:
        liveBarTime == null ? null : { time: liveBarTime, partial: liveBarPartial },
      settings: indicatorConfig.ema9CloseState,
    });
  }, [indicatorConfig, sessionReady, sessionBars, revealedBars, liveBarTime, liveBarPartial]);

  useEffect(() => {
    if (!sessionAssist) return;
    console.log("[tt-assist] snapshot", {
      signature: sessionAssist.signature,
      ready: sessionAssist.ready,
      reason: sessionAssist.reason,
      dir: sessionAssist.dir,
      rthOpen: sessionAssist.rthOpen,
      ovnVwap: sessionAssist.ovnVwap,
      ema100: sessionAssist.ema100,
      etMinutes: sessionAssist.etMinutes,
      openRetired: sessionAssist.openRetired,
      liveMagnet: sessionAssist.liveMagnet,
      levels: sessionAssist.levels.map((lv) => ({
        id: lv.id,
        price: lv.price,
        failCount: lv.failCount,
        nextFailPct: lv.odds.nextFailPct,
        deltaPp: lv.odds.deltaPp,
        neverRetestPct: lv.odds.neverRetestPct,
        lastExtreme: lv.lastExtreme,
        retired: lv.retired,
      })),
      lastFailedReclaim: sessionAssist.lastFailedReclaim,
      pullbackFails: sessionAssist.pullbackFails,
      otf: sessionAssist.otf,
      remaining: sessionAssist.remaining,
      dualVol: sessionAssist.dualVol,
      invalidation: sessionAssist.invalidation,
      invalidationState: sessionAssist.invalidationState,
      invalidationWhy: sessionAssist.invalidationWhy,
      priorLabel: sessionAssist.priorLabel,
      revealedBars: revealedBars.length,
    });
  }, [sessionAssist?.signature]);

  useEffect(() => {
    if (!ema9CloseState) return;
    console.log("[tt-ema9-close-state] snapshot", {
      signature: ema9CloseState.signature,
      ready: ema9CloseState.ready,
      reason: ema9CloseState.reason,
      longCondition: ema9CloseState.longCondition,
      shortCondition: ema9CloseState.shortCondition,
      ema9Slope: ema9CloseState.ema9Slope,
      ema20Slope: ema9CloseState.ema20Slope,
      parallel: ema9CloseState.parallel,
      slopeTone: ema9CloseState.slopeTone,
      ema20SlopeTone: ema9CloseState.ema20SlopeTone,
      signalClose: ema9CloseState.signalClose,
      signalEma9: ema9CloseState.signalEma9,
      signalEma20: ema9CloseState.signalEma20,
      signalTime: ema9CloseState.signalTime,
      usedClosedBar: ema9CloseState.usedClosedBar,
      closedBarCount: ema9CloseState.closedBarCount,
      warmupCount: ema9CloseState.warmupCount,
      settings: ema9CloseState.settings,
      livePartial: chartLiveBar?.partial === true,
      liveTime: chartLiveBar?.time ?? null,
      revealedBars: revealedBars.length,
    });
  }, [ema9CloseState?.signature]);

  async function onFillDelayChange(sec: number) {
    setFillDelayMax(sec);
    await window.tt.orders.setFillDelayMaxSec(sec);
  }

  async function fire(side: "long" | "short") {
    unlockStopLossChime();
    unlockBarClockChime();
    setNotice(null);
    if (!quoteRef.current) {
      setNotice("No quote — Load and Play first");
      return;
    }
    if (protectiveActive) {
      if (stopLoss.enabled && (!(stopLoss.value > 0) || !Number.isFinite(stopLoss.value))) {
        setNotice("Stop loss enabled — enter a positive target");
        return;
      }
      if (
        takeProfit.enabled &&
        (!(takeProfit.value > 0) || !Number.isFinite(takeProfit.value))
      ) {
        setNotice("Take profit enabled — enter a positive target");
        return;
      }
    }
    const req = {
      symbol: symbol.trim().toUpperCase(),
      qty,
      tol,
      allowPartialFill: protectiveActive ? true : allowPartial,
    };
    const res = protectiveActive
      ? side === "long"
        ? await window.tt.orders.placeBracketLong({
            ...req,
            stopLoss,
            takeProfit,
          })
        : await window.tt.orders.placeBracketShort({
            ...req,
            stopLoss,
            takeProfit,
          })
      : side === "long"
        ? await window.tt.orders.placeLong(req)
        : await window.tt.orders.placeShort(req);
    if (!res.ok) setNotice(res.error ?? "Order failed");
  }

  async function onFlatten() {
    const hadOpen = summary.openCount > 0;
    const res = await window.tt.orders.flatten();
    if (res.ok || !hadOpen) {
      console.log("[tt-exit] flatten action — clearing pending Exit $", {
        ok: res.ok,
        hadOpen,
        was: exitPriceRef.current,
      });
      setExitPrice("");
    }
    if (!res.ok) setNotice(res.error ?? "Flatten failed");
  }

  async function onArmOpen() {
    unlockStopLossChime();
    setNotice(null);
    const price = Number(exitPrice);
    if (!(price > 0) || !Number.isFinite(price)) {
      setNotice("Enter an exit price");
      return;
    }
    const opens = ledger.filter(
      (r) => r.status === "open" && r.symbol.toUpperCase() === symbol.trim().toUpperCase(),
    );
    if (opens.length === 0) {
      setNotice("No open position — FIRE first, then Arm");
      return;
    }
    if (opens.length > 1) {
      setNotice(`Multiple open ${symbol.trim().toUpperCase()} rows — flatten extras, then arm`);
      return;
    }
    const res = await window.tt.orders.attachProtective({
      rowId: opens[0]!.id,
      price,
    });
    if (!res.ok) setNotice(res.error ?? "Arm exit failed");
  }

  function onStampExitPrice(price: number) {
    const text = formatExitPrice(price);
    if (!text) return;
    setExitPrice(text);
    setNotice(
      summary.openCount === 0
        ? `Stamped $${text} — draft until fill. Adjust, then Arm after FIRE.`
        : `Stamped $${text} — adjust if needed, then Arm exit`,
    );
    requestAnimationFrame(() => {
      const el = exitPriceInputRef.current;
      if (!el || el.disabled) return;
      el.focus();
      el.select();
    });
  }

  async function onClearLedger() {
    const closed = ledger.filter((r) => r.status === "closed").length;
    if (!closed) {
      setStatus("Nothing to clear: no closed trades");
      return;
    }
    if (
      !window.confirm(
        `Clear ${closed} closed trade${closed === 1 ? "" : "s"} from the practice ledger? Open positions stay.` +
          (recording ? " They stay in the platform's record (recording is on)." : ""),
      )
    )
      return;
    const res = await window.tt.ledger.clear();
    if (!res.ok) setNotice(res.error ?? "Clear failed");
    else setStatus(`Ledger cleared: ${res.cleared ?? closed} closed trade${(res.cleared ?? closed) === 1 ? "" : "s"}`);
  }

  async function onToggleRecording() {
    if (!window.tt.recording || recording === null) return;
    const res = await window.tt.recording.set(!recording);
    if (!res.ok) setNotice(res.error ?? "Could not change recording");
    else {
      setRecording(res.recording ?? !recording);
      setStatus(res.recording ? "Recording on: practice trades go to the platform's record" : "Recording off: practice trades are not recorded");
    }
  }

  async function onLedgerPatchTags(rowId: string, patch: LedgerTagPatch) {
    const res = await window.tt.ledger.patchTags(rowId, patch);
    if (!res.ok) {
      setNotice(res.error ?? "Tag update failed");
    }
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

  const posLabel = summary.posLabel;
  const intervalSec = Math.max(
    1,
    Math.floor((TIMEFRAME_MS[replay?.timeframe ?? "1Min"] ?? 60_000) / 1000),
  );
  const barAlerts = useBarClockAlerts({
    sessionReady,
    countdownSec,
    intervalSec,
    simNowMs,
  });
  const barAlertClass = [
    barAlerts.hold ? `barAlert-hold-${barAlerts.hold}` : "",
    barAlerts.flash ? `barAlert-flash-${barAlerts.flash}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={`app${barAlertClass ? ` ${barAlertClass}` : ""}`}>
      <header className="topbar">
        <span className="brand">Tutor {__TP_VERSION__}</span>
        <span className="badge">Historic</span>
        <span className="badge disabled">Paper (next)</span>
        <div
          className={`countdown${barAlerts.hold ? ` countdown--${barAlerts.hold}` : ""}`}
          title="Sim time remaining until bar close"
        >
          <span className="countdown__label">BAR</span>
          <span className="countdown__val">{formatCountdown(countdownSec)}</span>
        </div>
        <BarClockAlertControls
          alerts={barAlerts.alerts}
          intervalSec={intervalSec}
          onPatch={barAlerts.patch}
        />
        <span className="sr-only" aria-live="assertive">
          {barAlerts.flash
            ? `${barAlerts.flash} bar alert at ${barAlerts.elapsedSec}s into bar`
            : ""}
        </span>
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
        <button
          type="button"
          className="btn"
          onClick={() => void onRevealAll()}
          disabled={
            !sessionReady ||
            busy ||
            (replay != null && replay.total > 0 && replay.index >= replay.total)
          }
          title="Reveal all candles in the loaded session (pause)"
        >
          Reveal All
        </button>
        <button
          type="button"
          className={`btn btnSelectBar ${selectBarMode ? "isActive" : ""}`}
          onClick={() => void onSelectBarToggle()}
          disabled={!sessionReady || busy}
          aria-pressed={selectBarMode}
          title="Select Bar: click a candle to jump the playhead (like TradingView Replay)"
        >
          <span className="btnSelectBar__icon" aria-hidden="true">
            ▌◀
          </span>
          Select Bar
        </button>
        <select
          className={`btn btnStrategy ${picking ? "isActive" : ""}`}
          aria-label="Strategies"
          title="Make a strategy of what you see here, or open one of yours"
          value=""
          disabled={busy}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "pick") {
              setSelectBarMode(false);
              setPicking({});
              setNotice("Click the candle where you would get in (Esc cancels).");
              if (playing) void window.tt.replay.pause();
            } else if (v === "day") openStrategy({ open: "day", day: date });
            else if (v === "trades") strategyOfAll();
            else if (v.startsWith("add ")) strategyOfAll(v.slice(4));
            else if (v) openStrategy({ open: "mine", id: v });
          }}
        >
          <option value="">{picking ? "Picking…" : "Strategy"}</option>
          <optgroup label="Make one">
            <option value="trades" disabled={!chosen.length}>
              {chosen.length ? `From ${chosenSaid}` : "From your trades (none closed yet)"}
            </option>
            <option value="pick" disabled={!sessionReady}>
              From two candles: in, and out
            </option>
            <option value="day" disabled={!sessionReady}>
              Draw it on this day
            </option>
          </optgroup>
          {mine.length > 0 && chosen.length > 0 && (
            <optgroup label={`Add ${chosenSaid} to`}>
              {mine.map((s) => (
                <option key={s.id} value={`add ${s.id}`}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          )}
          {mine.length > 0 && (
            <optgroup label="Open one of yours">
              {mine.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>

        <label className="field rowish">
          <span className="muted">Speed</span>
          <select
            value={String(replay?.speed ?? 1)}
            onChange={(e) => void window.tt.replay.setSpeed(Number(e.target.value))}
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

      <div className="main">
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
          <div
            style={{
              flex: 1,
              minHeight: 0,
              /* min-width:0 + clip so the px-sized chart canvas can never widen
                 the grid column and push the rail off-screen */
              minWidth: 0,
              overflow: "hidden",
              position: "relative",
            }}
          >
            {!coachOpen ? (
            <IndicatorPanel
              open={indPanelOpen}
              onOpenChange={(o) => {
                setIndPanelOpen(o);
                if (o) setCoachOpen(false);
              }}
              config={indicatorConfig}
              onConfigChange={(cfg) => {
                setIndicatorConfig(cfg);
                saveIndicatorConfig(cfg);
              }}
            />
            ) : null}
            {!indPanelOpen ? (
              <CoachPanel
                open={coachOpen}
                onOpenChange={setCoachOpen}
                onStrategy={(spec, forId, chat) => openStrategy({ open: "draft", spec, ...(forId ? { forId } : {}), ...(chat ? { chat } : {}) })}
                news={() => newsWindow(symbol, simNowMs)}
                screen={() =>
                  // What the coach may see of the Tutor (platform 0.19.0): only the replay up to its current time.
                  [
                    `Tutor: ${symbol} on ${date} (a recorded day replayed), ${replayTime(simNowMs)}. Orders: ${qty} shares.`,
                    ledgerText(ledger, date),
                    candlesText(sessionBars, chartLiveBar, simNowMs),
                  ].filter(Boolean).join("\n\n")
                }
              />
            ) : null}
            <CandleChart
              sessionBars={sessionBars}
              resetBars={resetBars}
              resetSeq={resetSeq}
              liveBar={chartLiveBar}
              indicatorConfig={indicatorConfig}
              footprints={footprints}
              liveFootprint={liveFootprint}
              protectiveLevels={protectiveLevels}
              entryLines={entryLines}
              selectBarMode={selectBarMode || picking !== null}
              onSelectBarAtTime={(t) => (picking ? onPick(t) : void onSelectBarAtTime(t))}
              onStampExitPrice={onStampExitPrice}
              pendingExitPrice={
                Number(exitPrice) > 0 && Number.isFinite(Number(exitPrice))
                  ? Number(exitPrice)
                  : null
              }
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
              sessionAssist={sessionAssist}
            />
            <SessionAssistHud
              assist={sessionAssist}
              visible={isEnabled(indicatorConfig, "sessionAssist") && sessionReady}
            />
            <Ema9CloseStateHud
              view={ema9CloseState}
              visible={isEnabled(indicatorConfig, "ema9CloseState") && sessionReady}
            />
          </div>
        </div>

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

          <div className="fieldPair">
            {/* Platform 0.16.7: fill delay removed (owner); the simulator fills on arrival (ADR-0023). */}
            <div className="field">
              <label htmlFor="tol">Tol ($)</label>
              <input
                id="tol"
                type="number"
                step={0.01}
                value={tol}
                onChange={(e) => setTol(Number(e.target.value) || 0)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="qty">Qty</label>
            <input
              id="qty"
              type="number"
              min={1}
              value={qty}
              onChange={(e) => setQty(Number(e.target.value) || 1)}
            />
          </div>
          <label className="field rowish">
            <input
              type="checkbox"
              checked={protectiveActive ? true : allowPartial}
              disabled={protectiveActive}
              title={
                protectiveActive
                  ? "Historic bracket/OTO requires day TIF — Full only (FOK) unavailable while SL/TP enabled"
                  : undefined
              }
              onChange={(e) => setAllowPartial(e.target.checked)}
            />
            Allow partial
          </label>
          <div className="row">
            <button
              type="button"
              className="long"
              title={
                protectiveActive
                  ? "Protective ON · historic bracket/OTO path (day TIF)"
                  : undefined
              }
              onClick={() => void fire("long")}
            >
              FIRE Long
            </button>
            <button
              type="button"
              className="short"
              title={
                protectiveActive
                  ? "Protective ON · historic bracket/OTO path (day TIF)"
                  : undefined
              }
              onClick={() => void fire("short")}
            >
              FIRE Short
            </button>
          </div>
          <div className="flattenZone">
            <button type="button" className="flatten" onClick={() => void onFlatten()}>
              Flatten
            </button>
          </div>
          {/* Platform 0.16.7: Exit $ / Arm exit and Stop loss / Take profit shelved (owner); apps/tutor/REVIEW.md items 4–5. */}
          <div className="status-line">{status}</div>
          {notice ? <div className="notice">{notice}</div> : null}
        </aside>
      </div>

      <div
        className="ledgerResize"
        onPointerDown={onResizeStart}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        title="Drag to resize ledger"
      />

      <div className="ledger" style={{ height: ledgerH }}>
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
          {chosen.length > 0 && (
            <span className="ledgerMake">
              <button type="button" className="btnTiny btnMake" title={`One strategy out of ${chosen.length === usable.length ? "all closed trades" : "the ticked trades"}: winners as yes, the others as no (you can change that), and a script from what the winners share`} onClick={() => strategyOfAll()}>
                → Strategy from {chosenSaid}
              </button>
              {mine.length > 0 && (
                <select className="btnTiny" aria-label="Add these trades to a strategy" title="Add these trades to one of your strategies, as examples" value="" onChange={(e) => e.target.value && strategyOfAll(e.target.value)}>
                  <option value="">or add to…</option>
                  {mine.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
            </span>
          )}
          <span className="ledgerActions">
            {recording !== null ? (
              <button
                type="button"
                className={`btnTiny recToggle ${recording ? "recOn" : "recOff"}`}
                aria-pressed={recording}
                title={
                  recording
                    ? "Practice trades are written to the platform's record. Click to stop recording (for experiments)."
                    : "Practice trades are not recorded. Click to record them again."
                }
                onClick={() => void onToggleRecording()}
              >
                {recording ? "● Recording" : "○ Not recording"}
              </button>
            ) : null}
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
                <th aria-label="Strategy" />
                {LEDGER_TABLE_COLUMNS.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ledger.length === 0 ? (
                <tr>
                  <td colSpan={LEDGER_TABLE_COLUMNS.length + 1} className="muted">
                    No ledger rows yet
                  </td>
                </tr>
              ) : (
                ledger.map((r) => (
                  <tr key={r.id}>
                    <td className="ledgerPick">
                      <input type="checkbox" aria-label={`Use the ${r.side} at ${r.entryAvg.toFixed(2)}`} title="Tick the trades a strategy is made of; none ticked: all of them" disabled={r.status !== "closed" || r.entryBarTimeMs == null} checked={ticked.has(r.id)} onChange={(e) => setTicked((t) => { const n = new Set(t); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />
                      <button type="button" className="btnTiny" title="Make a strategy of this trade alone: its candles become the marks, and what was true there the script" onClick={() => strategyOfRow(r)}>
                        → Strategy
                      </button>
                    </td>
                    <td>{r.status}</td>
                    <td>{r.side}</td>
                    <td>{r.symbol}</td>
                    <LedgerRowTagSelects
                      row={r}
                      onPatch={(id, patch) => void onLedgerPatchTags(id, patch)}
                    />
                    <td>{r.qty}</td>
                    <td>{r.entryAvg.toFixed(2)}</td>
                    <td>{r.exitAvg?.toFixed(2) ?? "—"}</td>
                    <td className={(r.realizedPl ?? 0) >= 0 ? "plWin" : "plLoss"}>
                      {r.realizedPl != null ? fmtPl(r.realizedPl) : "—"}
                    </td>
                    <td>{dash(r.sessionDate)}</td>
                    <td>{dash(r.speed)}</td>
                    <td>{dash(r.mode)}</td>
                    <td
                      className="ledgerMs"
                      title={
                        r.entryBarTimeMs != null
                          ? new Date(r.entryBarTimeMs).toISOString()
                          : "missing — pre-schema or no replay clock"
                      }
                    >
                      {dash(r.entryBarTimeMs)}
                    </td>
                    <td
                      className="ledgerMs"
                      title={
                        r.exitBarTimeMs != null
                          ? new Date(r.exitBarTimeMs).toISOString()
                          : r.status === "open"
                            ? "open"
                            : "missing — pre-schema or no replay clock"
                      }
                    >
                      {dash(r.exitBarTimeMs)}
                    </td>
                    <td>{r.quoteSource ?? "—"}</td>
                    <td>{r.spread != null ? r.spread.toFixed(4) : "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      {strategy && (
        <StrategyFrame
          what={strategy}
          onClose={() => setStrategy(null)}
          onSaved={(s) => {
            loadMine();
            setStatus(`Saved "${s.name}" as version ${s.version}. Trade Agent runs it.`);
          }}
        />
      )}
    </div>
  );
}
