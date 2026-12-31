/**
 * Drawing a strategy (0.33.0, ADR-0030): a stored day's chart to draw numbered arrows on, as one would on a screenshot,
 * except that the candles under them are real. The chart is the TradingView chart of the other pages, and scrolls and
 * zooms as it does there (0.34.0); the marks are a layer over it, to pick up, move, stretch, restyle and delete. Drag for
 * a move, click for a point; then say where to trade, where to get out and what should follow. Each mark is read into the playbook's words from what the candles did there, and the
 * words are run on that same day, to see whether they find the drawing.
 *
 * It is one of four views of one strategy (0.37.0, ADR-0031): every line of the script that happens on the day has its
 * mark, wherever it was written, and a mark that is changed, added or taken away changes its line.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { StrategyExample, StrategyMark, StrategySketch } from "@tp/contracts";
import { LABELS } from "../../../packages/strategies/src/playbook/events.js";
import { lineKind, MATCHES, type Match, parsePlaybook } from "../../../packages/strategies/src/playbook/lang.js";
import type { ChartBar } from "@ta/shared";
import { Market, startsAt } from "../../../packages/strategies/src/playbook/market.js";
import { checkMarks, drawBook } from "../../../packages/strategies/src/playbook/draw.js";
import { allReadings, indexAt, readMark, viewOf } from "../../../packages/strategies/src/playbook/read.js";
import { sessionOpen } from "../../../packages/strategies/src/playbook/run.js";
import { type DrawnTrade, tradesOn } from "../../../packages/strategies/src/playbook/trade.js";
import { isArrow, moved, type Part, reread } from "./marks";
import { type Body, madeOf, textOf } from "./one";
import { makePlot, type Plot } from "./plot";

type Tool = "pointer" | "draw" | "area" | "long" | "short" | "out" | "expect";
const TOOLS: [Tool, string, string][] = [
  ["pointer", "✥ Move", "Drag the chart to scroll, the wheel or a pinch zooms; click a mark to change it, drag it to move it (Esc)"],
  ["draw", "✎ Draw moves", "Drag an arrow over a move; click a candle for a touch, a bounce or a break"],
  ["area", "◯ Area", "Drag an oval around candles that belong together: a plateau, a level that holds, a slow stretch"],
  ["long", "▲ Buy here", "Click the candle where you would get in long, or drag over the candles that make it so, such as a walk"],
  ["short", "▼ Short here", "Click the candle where you would get in short, or drag over the candles that make it so, such as a walk"],
  ["out", "✕ Out here", "Click where you would get out"],
  ["expect", "◎ Expect", "Click where you expect it to go"],
];
/** A pattern found on some day, to look at. */
export interface Viewing {
  symbol?: string;
  /** The way it would have got in, to be said yes or no to (0.40.0). */
  side?: "long" | "short";
  /** One of the strategy's examples: its candle is the fill's. */
  example?: boolean;
  day: string;
  steps: { stage: number; time: string; t: number }[];
  hit: boolean | null;
}
/** Trader's widths, and colors that read on the dark chart. */
const WIDTHS = [1, 2, 3, 4] as const;
const COLORS = ["#fde3b0", "#5ec8e5", "#4ade80", "#f87171", "#c4b5fd", "#f59e0b", "#e5edf7"];
const KINDS: Record<StrategyMark["kind"], string> = { move: "Arrow", point: "Candle", area: "Area", in: "In", out: "Out", expect: "Expect" };
const colorOf = (m: StrategyMark) => m.color ?? (m.kind === "in" ? (m.side === "long" ? "#4ade80" : "#f87171") : m.kind === "out" ? "#e5edf7" : m.kind === "expect" ? "#c4b5fd" : "#fde3b0");
const styleOf = (m: StrategyMark) => m.style ?? (m.kind === "expect" ? "dashed" : "solid");
const KEEP = "tp-sketch-keep-drawing";
const kept = () => {
  try {
    return localStorage.getItem(KEEP) === "1";
  } catch {
    return false;
  }
};

export const markOrder = (marks: readonly StrategyMark[]) => [...marks].sort((a, b) => Math.min(a.t1, a.t2) - Math.min(b.t1, b.t2));
/** The lines before a mark: what "again" can refer to. */
export const linesBefore = (marks: readonly StrategyMark[], id: string) => {
  const o = markOrder(marks);
  return o.slice(0, o.findIndex((k) => k.id === id)).filter((k) => (k.kind === "move" || k.kind === "point" || k.kind === "area") && k.line && !/^repeat/.test(k.line)).map((k) => k.line!);
};

const cents = (x: number) => `${(Math.abs(x) * 100).toFixed(Math.abs(x) < 0.1 ? 1 : 0).replace(/\.0$/, "")}¢`;
const money = (x: number) => `${x < 0 ? "−" : "+"}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

/** What of the script has no place on a chart: stops, times, how many trades. */
const besides = (text: string): string[] =>
  text.split("\n").flatMap((l) => {
    try {
      const [k] = lineKind(l);
      return ["blank", "bands", "match", "setup", "stage", "exit", "expect", "mirrored", "warm"].includes(k) ? [] : [l.replace(/#.*$/, "").trim()];
    } catch {
      return [];
    }
  });
type Loaded = { symbol: string; day: string; days: string[]; bars: ChartBar[] };
interface Props {
  /** The strategy that the drawing is of: what ↶ goes back to. */
  body: Body;
  sketch: StrategySketch | undefined;
  symbol: string;
  bands: { period: number; mult: number };
  text: string;
  qty: number;
  cost: number;
  match: Match | undefined;
  onMatch: (m: Match) => void;
  viewing: Viewing | null;
  examples: StrategyExample[];
  isExample: (symbol: string, day: string, side: string, at: number) => "yes" | "no" | undefined;
  onExample: (e: Omit<StrategyExample, "id">) => void;
  onView: (v: Viewing | null) => void;
  onLoad: (symbol: string, day?: string) => Promise<Loaded>;
  onDay: (symbol: string, day: string) => void;
  /** To another day that has all of the script; undefined when no stored day has. */
  onAnother: () => Promise<string | undefined>;
  /** Drawn earlier, for lines that are not in the script any more. */
  aside: StrategyMark[];
  onBack: (b: Body) => void;
  onEmpty: () => void;
  /** What the strategy is with this drawing. */
  onChange: (s: StrategySketch, bars: ChartBar[]) => Body;
}

export function Sketch({ body, sketch, symbol, bands, text, qty, cost, match, onMatch, viewing, examples, isExample, onExample, onView, onLoad, onDay, onAnother, aside, onBack, onEmpty, onChange }: Props) {
  const [day, setDay] = useState<Loaded | null>(null);
  const [err, setErr] = useState("");
  const [tool, setTool] = useState<Tool>("pointer");
  const [keepOn, setKeepOn] = useState(kept);
  const [hover, setHover] = useState<number | null>(null);
  const [on, setOn] = useState("");
  const [trading, setTrading] = useState(true);
  const [open, setOpen] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState<Plot | null>(null);
  const painted = useRef<() => void>(() => {});
  /** What was drawn before, and what was undone, on this day. */
  const past = useRef<{ was: Body[]; undone: Body[]; tag: string; at: number }>({ was: [], undone: [], tag: "", at: 0 });
  const asked = useRef(0);
  const want = viewing?.day ?? sketch?.day;
  const sym = viewing?.symbol ?? sketch?.symbol ?? symbol;

  const load = (s: string, d?: string) => {
    // Only the latest day asked for is shown, however the answers come in.
    const n = ++asked.current;
    setErr("");
    onLoad(s, d).then((x) => n === asked.current && setDay(x), (e: Error) => n === asked.current && setErr(e.message));
  };
  useEffect(() => {
    if (day && day.symbol === sym && (!want || day.day === want)) return;
    load(sym, want);
    // The day on show follows the sketch, or the pattern being looked at.
  }, [sym, want]);
  const bars = day?.bars ?? [];
  const market = useMemo(() => new Market(bands).see(bars, sessionOpen(bars)), [bars, bands.period, bands.mult]);
  const lines = useMemo(
    () =>
      ([
        ["upper", "#8b7bd8", "6 5", (j: number) => market.band(j).upper],
        ["middle", "#7dd3fc", "6 5", (j: number) => market.band(j).middle],
        ["lower", "#8b7bd8", "6 5", (j: number) => market.band(j).lower],
        ["ema 9", "#facc15", "", (j: number) => market.value({ k: "ema", n: 9 }, j)],
        ["ema 20", "#4ade80", "", (j: number) => market.value({ k: "ema", n: 20 }, j)],
        ["vwap", "#3b82f6", "", (j: number) => market.value({ k: "vwap" }, j)],
      ] as [string, string, string, (j: number) => number][]).map(([name, color, dash, f]) => ({ name, color, dash, v: bars.map((_b, j) => f(j)) })),
    [market, bars],
  );
  const any = bars.length > 0;
  useEffect(() => {
    if (!any || !holder.current) return;
    const made = makePlot(holder.current, { onPaint: () => painted.current(), onHover: setHover });
    setPlot(made);
    return () => (made.remove(), setPlot(null));
  }, [any]);
  const showing = useRef<ChartBar[]>([]);
  useEffect(() => {
    if (!plot || !any) return;
    // Other bands on the same day: the same candles stay in view.
    const at = showing.current === bars ? plot.range() : null;
    plot.data(bars, lines);
    showing.current = bars;
    if (at) plot.show(...at);
  }, [plot, bars, lines]);
  const around = (of: StrategyMark[], width: number): [number, number] => {
    const [x, y] = [indexAt(bars, Math.min(...of.map((k) => Math.min(k.t1, k.t2)))), indexAt(bars, Math.max(...of.map((k) => Math.max(k.t1, k.t2))))];
    const n = Math.min(bars.length, Math.max(width, y - x + 20));
    const from = Math.max(0, Math.min(bars.length - n, Math.round((x + y) / 2 - n / 2)));
    return [from, from + n];
  };
  // Where to look when a day opens: at the drawing, at the pattern, or at the session.
  useEffect(() => {
    if (!plot || !any) return;
    if (viewing && viewing.day === day?.day) {
      const [a, b] = [indexAt(bars, viewing.steps[0]!.t), indexAt(bars, viewing.steps.at(-1)!.t)];
      const n = Math.max(80, (b - a) * 2);
      const from = Math.max(0, Math.round((a + b) / 2 - n / 2));
      plot.show(from, Math.min(bars.length, from + n));
    } else {
      const here = sketch?.day === day?.day ? sketch : undefined;
      // Put there by the script and never looked at by anybody: close enough to read.
      plot.show(...(here?.marks.length && !here.to ? around(here.marks, 90) : viewOf(bars, market.open, here)));
    }
  }, [plot, day, viewing]);
  // Asked to be shown, it is brought into sight: the examples and the lists stand above and below the chart.
  useEffect(() => {
    if (viewing && viewing.day === day?.day) box.current?.scrollIntoView({ block: "nearest" });
  }, [viewing, day]);
  useEffect(() => plot?.drawing(tool !== "pointer" && !viewing), [plot, tool, viewing]);
  useEffect(() => {
    past.current = { was: [], undone: [], tag: "", at: 0 };
    setOn("");
  }, [day]);
  const marks = useMemo(() => (viewing || sketch?.day !== day?.day ? [] : (sketch?.marks ?? [])), [viewing, sketch, day]);
  const order = markOrder(marks);
  const check = useMemo(() => (marks.length && text.trim() ? checkMarks(text, bars, marks) : null), [marks, text, bars]);
  // What of the script has no mark here: it does not happen on this day, or has no place on any chart.
  const placed = useMemo(() => (text.trim() && bars.length && sketch?.day === day?.day ? drawBook(text, bars, marks) : undefined), [text, bars, marks, sketch?.day, day]);
  const broken = useMemo(() => !!text.trim() && parsePlaybook(text).problems.length > 0, [text]);
  const others = useMemo(() => besides(text), [text]);
  const [seeking, setSeeking] = useState("");
  useEffect(() => setSeeking(""), [text, day]);
  // What the script would have done that day, by the same rules as the test.
  const trades = useMemo(() => (trading && bars.length ? tradesOn(text, qty, bars, cost) : []), [trading, text, qty, cost, bars]);
  const wanted = marks.find((k) => k.kind === "in" && k.id === on) ?? order.find((k) => k.kind === "in");
  const inAt = wanted ? indexAt(bars, Math.max(wanted.t1, wanted.t2)) : -1;
  // The one that was drawn, or chosen: entered within five candles of where it says so.
  const mine = wanted ? trades.filter((t) => t.side === wanted.side && Math.abs(t.in - inAt) <= 5).sort((a, b) => Math.abs(a.in - inAt) - Math.abs(b.in - inAt))[0] : undefined;
  // Measured once a drawing, not at every move of the pointer.
  const readings = useMemo(() => new Map(bars.length ? marks.map((m) => [m.id, readMark(market, m, linesBefore(marks, m.id))]) : []), [marks, market]);
  const base = (): StrategySketch => (sketch && sketch.day === day!.day && sketch.symbol === day!.symbol ? (sketch.marks.length || sketch.match ? sketch : { ...sketch, match: match ?? "closely" }) : { symbol: day!.symbol, day: day!.day, from: 0, to: 0, marks: [], match: sketch?.match ?? match ?? "closely" });
  // Changed from outside, in the script, by the coach or by how exactly it is looked for: ↶ takes that back first. Marks
  // the platform put somewhere else are no change of anybody's.
  const last = useRef(body);
  const made = (b: Body) => madeOf(b.kind === "builtin" || b.sketch ? b : { ...b, sketch: { symbol: "", day: "", from: 0, to: 0, marks: [] } });
  const written = useRef(text);
  useEffect(() => {
    const was = last.current;
    last.current = body;
    if (was === body || made(was) === made(body)) return;
    const h = past.current;
    // Typing is one change, not one a letter.
    if (h.tag !== "outside" || Date.now() - h.at > 1500) h.was = [...h.was.slice(-99), was];
    Object.assign(h, { undone: [], tag: "outside", at: Date.now() });
    setBump((n) => n + 1);
  }, [body]);
  const [, setBump] = useState(0);
  // The script says something else now, and its marks are somewhere else on the day: they come into view.
  useEffect(() => {
    if (!plot || !any || viewing || !order.length || written.current === text) return;
    written.current = text;
    const [a, b] = plot.range();
    const [x, y] = [indexAt(bars, Math.min(...order.map((k) => Math.min(k.t1, k.t2)))), indexAt(bars, Math.max(...order.map((k) => Math.max(k.t1, k.t2))))];
    if (x < a || y >= b) plot.show(...around(order, b - a));
  }, [plot, marks, text]);
  const pass = (s: StrategySketch) => {
    last.current = onChange(s, bars);
    written.current = textOf(last.current) ?? "";
  };
  /** `tag`: changes with the same one, in quick succession, are undone as one. */
  const put = (next: StrategyMark[], tag = "") => {
    const h = past.current;
    if (!tag || tag !== h.tag || Date.now() - h.at > 1000) h.was = [...h.was.slice(-99), body];
    Object.assign(h, { undone: [], tag, at: Date.now() });
    const [a, b] = plot!.range();
    pass({ ...base(), from: bars[a]!.time, to: bars[b - 1]!.time, marks: next });
  };
  const back = (undo: boolean) => {
    const h = past.current;
    const s = (undo ? h.was : h.undone).pop();
    if (!s) return;
    (undo ? h.undone : h.was).push(body);
    h.tag = "";
    last.current = s;
    written.current = textOf(s) ?? "";
    onBack(s);
  };
  const change = (id: string, over: Partial<StrategyMark>, tag = "") =>
    put(
      marks.map((z) => {
        if (z.id !== id) return z;
        const { auto, ...k } = { ...z, ...over };
        // Made only a place by the person: it stays where it is, without its line.
        return auto && over.line !== "" ? { ...k, auto } : k;
      }),
      tag && `${tag} ${id}`,
    );
  /** A mark was moved: read again where it now is. */
  const place = (m: StrategyMark, tag = "") => {
    const all = marks.map((z) => (z.id === m.id ? m : z));
    const now = reread(market, m, linesBefore(all, m.id));
    put(all.map((z) => (z.id === m.id ? now : z)), tag && `${tag} ${m.id}`);
  };
  const drop = (id: string) => (put(marks.filter((z) => z.id !== id)), setOn(""));
  const add = (kind: StrategyMark["kind"], i1: number, p1: number, i2: number, p2: number, side?: "long" | "short") => {
    const m: StrategyMark = { id: Math.random().toString(36).slice(2, 8), kind, ...(side ? { side } : {}), t1: bars[i1]!.time, p1: Number(p1.toFixed(4)), t2: bars[i2]!.time, p2: Number(p2.toFixed(4)) };
    // One way in and one expectation a side: a new one takes the old one's place. Buying and shorting stand side by side.
    const own = base().marks;
    const same = own.filter((k) => k.kind === kind && k.side === m.side);
    const rest = (kind === "in" || kind === "expect") && same.length === 1 ? own.filter((k) => k !== same[0]) : own;
    const all = [...rest, m];
    const first = readMark(market, m, linesBefore(all, m.id))[0];
    put(all.map((k) => (k.id === m.id && first ? { ...m, line: first.line } : k)));
    setOn(m.id);
    setTool(keepOn ? "draw" : "pointer");
    box.current?.focus({ preventScroll: true });
  };
  /** Drawn from one place to another; a click is both at once. */
  const drew = (d: Drawn) => {
    if (tool === "area") {
      if (Math.abs(d.i2 - d.i) >= 2 && d.far) add("area", Math.min(d.i, d.i2), Math.max(d.p, d.p2), Math.max(d.i, d.i2), Math.min(d.p, d.p2));
    } else if (tool === "draw") {
      if (Math.abs(d.i2 - d.i) >= 2 && d.far) add("move", d.i, d.p, d.i2, d.p2);
      else add("point", d.i, d.p, d.i, d.p);
    } else if (tool === "long" || tool === "short") {
      const over = Math.abs(d.i2 - d.i) >= 2 && d.far;
      add("in", d.i, d.p, over ? d.i2 : d.i, over ? d.p2 : d.p, tool);
    } else {
      // Of the way in that comes before it.
      const ins = order.filter((k) => k.kind === "in");
      const side = (ins.filter((k) => Math.max(k.t1, k.t2) <= bars[d.i]!.time).at(-1) ?? ins[0])?.side ?? "short";
      add(tool === "out" ? "out" : "expect", d.i, d.p, d.i, d.p, side);
    }
  };
  const pan = (by: number) => {
    const [a, b] = plot!.range();
    const n = b - a;
    const s = Math.max(0, Math.min(bars.length - n, a + Math.round(by * n)));
    plot!.show(s, s + n);
  };
  const zoom = (f: number) => {
    const [a, b] = plot!.range();
    const m = Math.max(10, Math.min(bars.length, Math.round((b - a) * f)));
    const s = Math.max(0, Math.min(bars.length - m, Math.round((a + b) / 2 - m / 2)));
    plot!.show(s, s + m);
  };
  const picked = viewing ? undefined : marks.find((m) => m.id === on);
  const key = (e: React.KeyboardEvent) => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
    const done = () => (e.preventDefault(), e.stopPropagation());
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") return done(), back(!e.shiftKey);
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape" && (tool !== "pointer" || picked)) return done(), tool !== "pointer" ? setTool("pointer") : setOn("");
    if (!picked) return;
    if (e.key === "Delete" || e.key === "Backspace") return done(), drop(picked.id);
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 0.01], ArrowDown: [0, -0.01] }[e.key];
    if (!by) return;
    done();
    const times = e.shiftKey ? 10 : 1;
    place(moved(picked, "body", by[0]! * times, by[1]! * times, bars), "nudge");
  };
  const numbers = order.map((k, i) => [k.id, i + 1] as const);
  const k = bars[hover ?? bars.length - 1];

  return (
    <section className="pb-sketch">
      <div className="pb-tools">
        {!viewing &&
          TOOLS.map(([t, label, title]) => (
            <button key={t} type="button" title={title} aria-pressed={tool === t} className={`btnTiny ${tool === t ? "se-on-now" : ""}`} onClick={() => setTool(t)}>
              {label}
            </button>
          ))}
        {!viewing && (
          <>
            <label className="pb-keep" title="Go on drawing after each mark, instead of returning to ✥ Move">
              <input
                type="checkbox"
                checked={keepOn}
                onChange={(e) => {
                  setKeepOn(e.target.checked);
                  try {
                    localStorage.setItem(KEEP, e.target.checked ? "1" : "0");
                  } catch {
                    // Remembered for this page only.
                  }
                }}
              />
              keep drawing
            </label>
            <button type="button" className="btnTiny" aria-label="Undo in the drawing" title="Undo (⌘Z)" disabled={!past.current.was.length} onClick={() => back(true)}>
              ↶
            </button>
            <button type="button" className="btnTiny" aria-label="Redo in the drawing" title="Redo (⇧⌘Z)" disabled={!past.current.undone.length} onClick={() => back(false)}>
              ↷
            </button>
            {(!!text.trim() || !!marks.length) && (
              <button type="button" className="btnTiny" title="Draw another idea from nothing: the script and its marks go. ↶ and Undo bring them back." onClick={onEmpty}>
                Start empty
              </button>
            )}
          </>
        )}
        {viewing && (
          <>
            <b>
              {viewing.day} {viewing.steps.at(-1)!.time}
            </b>
            <span>{viewing.example ? "one of the examples" : viewing.hit === null ? "" : viewing.hit ? "✓ did what you expect" : "✗ did not"}</span>
            {viewing.side && !viewing.example && viewing.day === day?.day && (
              <YesNo
                now={isExample(sym, viewing.day, viewing.side, viewing.steps.at(-1)!.t + 60)}
                onSay={(is) => {
                  const next = bars[indexAt(bars, viewing.steps.at(-1)!.t) + 1];
                  if (next) onExample({ symbol: sym, day: viewing.day, side: viewing.side!, in: next.time, from: "find", is });
                }}
              />
            )}
            <button type="button" className="btnTiny" onClick={() => onView(null)}>
              Back to the drawing
            </button>
          </>
        )}
        <span className="pb-gap" />
        <label className="pb-keep" title="How exactly the pattern is looked for. Ways out, stops, times and fills are always exact.">
          look for it
          <select aria-label="How exactly to look for it" value={match ?? ""} onChange={(e) => onMatch(e.target.value as Match)}>
            {!match && <option value="">as the script says</option>}
            {MATCHES.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="pb-keep" title="What the script would have done on this day: entry, stop, where it meant to get, and where it got out">
          <input type="checkbox" checked={trading} onChange={(e) => setTrading(e.target.checked)} />
          trades
        </label>
        <span className="pb-view">
        <select
          aria-label="Day to draw on"
          value={want ?? day?.day ?? ""}
          disabled={!!viewing}
          onChange={(e) => {
            // The script is put on the other day; what was drawn by hand belongs to this one.
            if (sketch?.marks.some((k) => !k.auto) && !confirm("Show it on another day? The marks you drew on this one are cleared (Undo brings them back); the script stays.")) return;
            onDay(sym, e.target.value);
          }}
        >
          {[...(day?.days ?? [])].reverse().map((d) => (
            <option key={d} value={d}>
              {sym} {d}
            </option>
          ))}
        </select>
        <button type="button" className="btnTiny" aria-label="Earlier" onClick={() => pan(-0.4)}>
          ◀
        </button>
        <button type="button" className="btnTiny" aria-label="Later" onClick={() => pan(0.4)}>
          ▶
        </button>
        <button type="button" className="btnTiny" aria-label="Closer" onClick={() => zoom(0.7)}>
          +
        </button>
        <button type="button" className="btnTiny" aria-label="Wider" onClick={() => zoom(1.4)}>
          −
        </button>
        <button type="button" className="btnTiny" title="09:30 to 16:00" disabled={!any} onClick={() => plot!.show(...viewOf(bars, market.open, undefined))}>
          Session
        </button>
        <button type="button" className="btnTiny" title="Everything stored for the day, before and after hours too" disabled={!any} onClick={() => plot!.show(0, bars.length)}>
          All day
        </button>
        </span>
      </div>
      {err && <p className="se-err">{err}</p>}
      {!err && !bars.length && <p className="se-none">{day && (!want || day.day === want) ? "No candles are stored for this day. Choose another." : "Opening the day…"}</p>}
      {any && (
        <div ref={box} className={`pb-chart ${tool === "pointer" || viewing ? "" : "pb-draws"}`} tabIndex={0} role="group" aria-label={`${sym} on ${day!.day}, one-minute candles to draw on`} onKeyDown={key}>
          <div ref={holder} className="pb-plot" />
          {plot && (
            <Layer plot={plot} painted={painted} bars={bars} marks={viewing ? [] : order} on={on} draws={!viewing && tool !== "pointer" ? tool : null} steps={viewing?.steps ?? []} examples={examples.filter((e) => e.symbol === sym && e.day === day!.day)} trades={trades} mine={mine} onPick={(id) => (setOn(id), box.current?.focus({ preventScroll: true }))} onPlace={place} onDraw={drew} onHover={setHover} />
          )}
          {k && (
            <div className="pb-legend">
              <span>
                {startsAt(k.time)} O {k.open.toFixed(2)} H {k.high.toFixed(2)} L {k.low.toFixed(2)} C {k.close.toFixed(2)} V {k.volume.toLocaleString("en-US")}
              </span>
              <span>
                <i style={{ color: "#8b7bd8" }}>
                  bands {bands.period} {bands.mult}
                </i>{" "}
                <i style={{ color: "#7dd3fc" }}>middle</i> <i style={{ color: "#facc15" }}>ema 9</i> <i style={{ color: "#4ade80" }}>ema 20</i> <i style={{ color: "#3b82f6" }}>vwap</i>
              </span>
            </div>
          )}
          {picked && (
            <div className="pb-edit" role="toolbar" aria-label={`Mark ${order.indexOf(picked) + 1}`}>
              <b>
                {order.indexOf(picked) + 1} {KINDS[picked.kind]}
              </b>
              {COLORS.map((c) => (
                <button key={c} type="button" className="pb-swatch" style={{ background: c }} aria-label={`Color ${c}`} aria-pressed={colorOf(picked) === c} onClick={() => change(picked.id, { color: c })} />
              ))}
              <input type="color" aria-label="Any color" title="Any color" value={colorOf(picked)} onChange={(e) => change(picked.id, { color: e.target.value }, "color")} />
              <select aria-label="Size" title="Size" value={picked.width ?? 2} onChange={(e) => change(picked.id, { width: Number(e.target.value) })}>
                {WIDTHS.map((w) => (
                  <option key={w} value={w}>
                    {w}px
                  </option>
                ))}
              </select>
              <select aria-label="Line" title="Line" value={styleOf(picked)} onChange={(e) => change(picked.id, { style: e.target.value as StrategyMark["style"] })}>
                <option value="solid">Solid</option>
                <option value="dashed">Dashed</option>
                <option value="dotted">Dotted</option>
              </select>
              <select aria-label="How exactly to look for this one" title="How exactly to look for this one" value={picked.match ?? ""} onChange={(e) => change(picked.id, { match: (e.target.value || undefined) as Match | undefined })}>
                <option value="">as exactly as the rest</option>
                {MATCHES.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              <input
                className="pb-note"
                aria-label="Note"
                placeholder="note"
                maxLength={300}
                value={picked.note ?? ""}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onChange={(e) => change(picked.id, { note: e.target.value || undefined }, "note")}
              />
              {(picked.labels ?? []).map((l) => (
                <button key={l} type="button" className="btnTiny pb-label" title="Take this label off" onClick={() => change(picked.id, { labels: picked.labels!.filter((x) => x !== l) })}>
                  {l} ✕
                </button>
              ))}
              {(picked.labels?.length ?? 0) < 8 && <Labels key={`${picked.id}${picked.labels?.length ?? 0}`} onAdd={(l) => !picked.labels?.includes(l) && change(picked.id, { labels: [...(picked.labels ?? []), l] })} />}
              <button type="button" className="btnTiny" title="Delete (⌫)" onClick={() => drop(picked.id)}>
                Delete
              </button>
              <button type="button" className="se-x" aria-label="Done with this mark" onClick={() => setOn("")}>
                ✕
              </button>
            </div>
          )}
        </div>
      )}
      {!viewing && !!bars.length && (
        <div className="pb-marks">
          {!order.length && !text.trim() && <p className="se-none">Choose ✎ Draw moves and draw it the way you see it: drag an arrow over each move, click a candle for a touch or a bounce, then mark where you would trade and what you expect. With ✥ Move, drag the chart to scroll, and click a mark to change it.</p>}
          {numbers.map(([id, no]) => {
            const m = marks.find((z) => z.id === id)!;
            const reads = readings.get(id) ?? [];
            const ok = check?.stages.find((s) => s.id === id)?.ok;
            const both = placed?.turns.includes(id);
            const what = m.kind === "in" ? (m.side === "long" ? (both ? "Cover and buy when" : "Buy when") : both ? "Sell and short when" : "Short when") : m.kind === "out" ? "Out if" : m.kind === "expect" ? "Expect" : "";
            return (
              <div key={id} className={`pb-row ${on === id ? "on" : ""}`} onClick={() => setOn(id)}>
                <b className="pb-no" title={m.auto ? "Put there by the script; move it to make the place yours" : "Drawn by you"}>
                  {no}
                </b>
                {what && <span className="pb-what">{what}</span>}
                <select aria-label={`How mark ${no} is read`} title={m.line} value={m.line ?? ""} onFocus={() => setOpen(id)} onPointerDown={() => setOpen(id)} onChange={(e) => change(id, { line: e.target.value })}>
                  <option value="">{m.line === undefined ? "no words fit here: write it in the script" : "only a place: not part of the script"}</option>
                  {m.line && !reads.some((r) => r.line === m.line) && <option value={m.line}>{m.line}</option>}
                  {reads.map((r) => (
                    <option key={r.line} value={r.line}>
                      {r.line}
                    </option>
                  ))}
                  {open === id &&
                    allReadings(market, m).map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.items
                          .filter((i) => !reads.some((r) => r.line === i.line) && i.line !== m.line)
                          .map((i) => (
                            <option key={i.line} value={i.line}>
                              {i.line}
                              {i.here ? " ✓" : ""}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                </select>
                <span className="pb-why">{reads.find((r) => r.line === m.line)?.why ?? ""}</span>
                {m.line && m.kind !== "out" && m.kind !== "expect" && Math.max(m.t1, m.t2) < (bars[market.open]?.time ?? 0) && <span className="pb-no-fit" title="Scripts decide from the 09:30 candle on. The pre-market still counts for the lines, and as premarket high and low.">before 09:30: scripts only look from the open</span>}
                {ok !== undefined && <span className={ok ? "pb-ok" : "pb-no-fit"}>{ok ? "✓ found here" : "✗ not found here"}</span>}
                <button type="button" className="se-x" aria-label={`Remove mark ${no}`} onClick={(e) => (e.stopPropagation(), drop(id))}>
                  ✕
                </button>
              </div>
            );
          })}
          {placed?.missing.map((x) => (
            <div key={`${x.setup} ${x.kind} ${x.line}`} className="pb-row">
              <b className="pb-no">·</b>
              <span className="pb-what">{x.kind === "in" ? "In" : x.kind === "out" ? "Out if" : x.kind === "expect" ? "Expect" : "Stage"}</span>
              <span>{x.line}</span>
              <span className="pb-why">in the script ({x.setup}); {marks.some((k) => !k.auto && k.of?.setup === x.setup) ? "it does not happen with what you drew" : "not on this day"}</span>
            </div>
          ))}
          {placed && !placed.flows && !placed.missing.length && !!order.length && <p className="pb-why">On this day none of these trades turns into the next one.</p>}
          {placed && (!!placed.missing.length || !placed.flows) && !marks.some((k) => !k.auto) && (
            <p className="pb-tradeline">
              <button type="button" className="btnTiny" disabled={seeking === "…"} onClick={() => (setSeeking("…"), void onAnother().then((d) => setSeeking(d ? "" : "none"), (e: Error) => setErr(e.message)))}>
                {seeking === "…" ? "Looking…" : "Show another day that has it"}
              </button>{" "}
              {seeking === "none" && <span className="pb-no-fit">No other stored day has it.</span>}
            </p>
          )}
          {!!others.length && !!order.length && <p className="pb-why">Also in the script: {others.join(" · ")}</p>}
          {broken && <p className="pb-no-fit">The script has a line that cannot be read, so the drawing is as it was before.</p>}
          {!!aside.length && (
            <details className="pb-aside">
              <summary>
                {aside.length} mark{aside.length === 1 ? "" : "s"} you drew {aside.length === 1 ? "is" : "are"} not in the script any more
              </summary>
              {aside.map((k) => (
                <div key={k.id} className="pb-row">
                  <span>{k.line}</span>
                  <button type="button" className="btnTiny" title="Its line is added to the script again" onClick={() => put([...base().marks, k])}>
                    Put it back
                  </button>
                </div>
              ))}
            </details>
          )}
          {check && !!check.stages.length && !broken && (check.ok ? <p className="pb-ok">✓ Every stage is there, on this day. Whether it is worth trading is what Find and Test say.</p> : order.some((z) => ["move", "point", "area", "in"].includes(z.kind)) && <p className="pb-no-fit">The script does not find the whole of your drawing yet. Try another reading where it says ✗, or look for it more loosely.</p>)}
          {trading && wanted?.line && text.trim() && !broken && (mine ? <Trade t={mine} bars={bars} more={trades.length - 1} qty={qty} said={isExample(sym, day!.day, mine.side, bars[mine.in]!.time)} onSay={(is) => onExample({ symbol: sym, day: day!.day, side: mine.side, in: bars[mine.in]!.time, out: bars[mine.out]!.time, from: "chart", is })} /> : <p className="pb-why">The script does not enter within five candles of your mark{trades.length ? `; it makes ${trades.length} trade${trades.length === 1 ? "" : "s"} elsewhere that day` : ""}.</p>)}
        </div>
      )}
    </section>
  );
}

interface Drawn {
  i: number;
  p: number;
  i2: number;
  p2: number;
  /** Farther than a hand shakes in a click. */
  far: boolean;
}
/** The marks over the chart, placed again whenever the chart paints. */
function Layer({ plot, painted, bars, marks, on, draws, steps, examples, trades, mine, onPick, onPlace, onDraw, onHover }: { plot: Plot; painted: React.RefObject<() => void>; bars: ChartBar[]; marks: StrategyMark[]; on: string; draws: Tool | null; steps: Viewing["steps"]; examples: StrategyExample[]; trades: DrawnTrade[]; mine: DrawnTrade | undefined; onPick: (id: string) => void; onPlace: (m: StrategyMark) => void; onDraw: (d: Drawn) => void; onHover: (i: number | null) => void }) {
  const [, tick] = useState(0);
  const [live, setLive] = useState<StrategyMark | null>(null);
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const stop = useRef<() => void>(() => {});
  useEffect(() => {
    let due = false;
    let here = true;
    // In the same frame as the candles, so the marks do not trail behind them.
    painted.current = () => {
      if (due) return;
      due = true;
      queueMicrotask(() => {
        due = false;
        if (here) flushSync(() => tick((n) => n + 1));
      });
    };
    painted.current();
    return () => {
      here = false;
      painted.current = () => {};
      stop.current();
    };
  }, [plot]);
  // The wheel over a mark zooms like anywhere else.
  useEffect(() => {
    const el = svg.current!;
    const wheel = (e: WheelEvent) => (e.preventDefault(), plot.wheel(e));
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [plot]);
  const at = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    const [px, py] = [Math.max(0, Math.min(r.width, e.clientX - r.left)), Math.max(0, Math.min(r.height, e.clientY - r.top))];
    return { px, py, i: plot.i(px), p: plot.p(py) };
  };
  /** Follow the pointer until it is let go, wherever it goes; Escape gives up. */
  const follow = (id: number, move: (e: PointerEvent) => void, up: (e: PointerEvent) => void, off: () => void) => {
    stop.current();
    const m = (e: PointerEvent) => e.pointerId === id && move(e);
    const u = (e: PointerEvent) => e.pointerId === id && (end(), up(e));
    const c = (e: PointerEvent) => e.pointerId === id && end();
    const k = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), end());
    const end = () => {
      stop.current = () => {};
      window.removeEventListener("pointermove", m);
      window.removeEventListener("pointerup", u);
      window.removeEventListener("pointercancel", c);
      window.removeEventListener("keydown", k, true);
      off();
    };
    window.addEventListener("pointermove", m);
    window.addEventListener("pointerup", u);
    window.addEventListener("pointercancel", c);
    window.addEventListener("keydown", k, true);
    stop.current = end;
  };
  // Drawing starts on the chart itself, so its crosshair and its wheel go on as they are.
  const draw = (e: PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    if (e.button || e.clientX > r.right || e.clientY > r.bottom) return;
    const s = at(e);
    const to = (x: PointerEvent): Drawn => {
      const z = at(x);
      return { i: s.i, p: s.p, i2: z.i, p2: z.p, far: Math.hypot(z.px - s.px, z.py - s.py) >= 10 };
    };
    follow(e.pointerId, (x) => setDrawn(to(x)), (x) => onDraw(to(x)), () => setDrawn(null));
  };
  const pen = useRef(draw);
  pen.current = draw;
  useEffect(() => {
    const el = draws ? svg.current!.parentElement!.querySelector<HTMLElement>(".pb-plot")! : null;
    const down = (e: PointerEvent) => pen.current(e);
    el?.addEventListener("pointerdown", down);
    return () => el?.removeEventListener("pointerdown", down);
  }, [draws]);
  const grab = (e: React.PointerEvent, m: StrategyMark, part: Part) => {
    if (e.button) return;
    e.preventDefault();
    e.stopPropagation();
    onPick(m.id);
    const s = at(e);
    const to = (x: PointerEvent) => {
      const z = at(x);
      onHover(z.i);
      return Math.hypot(z.px - s.px, z.py - s.py) < 3 ? m : moved(m, part, z.i - s.i, z.p - s.p, bars);
    };
    follow(
      e.pointerId,
      (x) => setLive(to(x)),
      (x) => {
        const n = to(x);
        if (n.t1 !== m.t1 || n.t2 !== m.t2 || n.p1 !== m.p1 || n.p2 !== m.p2) onPlace(n);
      },
      () => setLive(null),
    );
  };
  const { w, h } = plot.size();
  const row: number[] = [];
  return (
    <svg ref={svg} width={w} height={h} className={`pb-layer ${draws ? "pb-pen" : ""}`}>
      {examples.map((e, i) => {
        // Close together, their words stand on lines of their own.
        const near = examples.slice(0, i).reduce((n, x, k) => { const d = plot.x(indexAt(bars, e.in)) - plot.x(indexAt(bars, examples[k]!.in)); return Math.abs(d) < 84 && row[k] === n ? n + 1 : n; }, 0);
        row[i] = near;
        const [a, b] = [plot.x(indexAt(bars, e.in)), plot.x(indexAt(bars, e.out ?? e.in))];
        const color = e.is === "yes" ? "#4ade80" : "#f87171";
        return (
          <g key={e.id} pointerEvents="none" data-example={e.is}>
            <rect x={a - 3} width={Math.max(6, b - a + 6)} y={0} height={h} fill={color} opacity="0.07" />
            <line x1={a} x2={a} y1={0} y2={h} stroke={color} strokeDasharray="3 4" opacity="0.55" />
            <text x={a + 4} y={38 + near * 14} className="pb-said" fill={color}>
              {e.is === "yes" ? "yes" : "no"}
              {e.pl !== undefined ? ` ${money(e.pl)}` : ""}
            </text>
          </g>
        );
      })}
      {trades.map((t) => (
        <TradeShape key={`${t.in}${t.side}`} t={t} main={t === mine} x={plot.x} y={plot.y} w={w} />
      ))}
      {/* The one chosen last, over the others: where arrows meet, its ends are the ones to take hold of. */}
      {[...marks.entries()].sort((a, b) => Number(a[1].id === on) - Number(b[1].id === on)).map(([i, was]) => {
        const m = live?.id === was.id ? live : was;
        const [x1, x2] = [plot.x(indexAt(bars, m.t1)), plot.x(indexAt(bars, m.t2))];
        const [y1, y2] = [plot.y(m.p1), plot.y(m.p2)];
        const now = on === m.id;
        const move = isArrow(m);
        const size = m.width ?? 2;
        const beside = [m.note, m.labels?.join(", ")].filter(Boolean).join(" · ");
        const said = beside && (
          <tspan className="pb-said" dx="6">
            {beside.length > 48 ? `${beside.slice(0, 47)}…` : beside}
          </tspan>
        );
        if (m.kind === "area") {
          const [cx, cy, rx, ry] = [(x1 + x2) / 2, (y1 + y2) / 2, Math.max(6, Math.abs(x2 - x1) / 2), Math.max(6, Math.abs(y2 - y1) / 2)];
          const sides: [Part, number, number][] = [["left", cx - rx, cy], ["right", cx + rx, cy], ["top", cx, cy - ry], ["bottom", cx, cy + ry]];
          return (
            <g key={m.id} className={`pb-mark ${now ? "on" : ""}`} data-mark={i + 1} onPointerDown={(e) => grab(e, m, "body")}>
              {/* Taken by its edge or its number: the chart under it can still be dragged. */}
              <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="none" stroke="transparent" strokeWidth="14" pointerEvents="stroke" />
              <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={colorOf(m)} fillOpacity={now ? 0.12 : 0.06} stroke={colorOf(m)} strokeWidth={size} strokeDasharray={dashOf(styleOf(m), size)} pointerEvents="none" />
              <text x={Math.max(4, cx - rx * 0.7)} y={cy - ry - 7} className="pb-num pb-grab" style={{ fontSize: 16 + size * 3 }} fill={m.color ?? "#5ec8e5"}>
                {i + 1}
                {said}
              </text>
              {now && !draws && sides.map(([part, hx, hy]) => <circle key={part} className="pb-end" data-end={part} cx={hx} cy={hy} r="6" stroke={colorOf(m)} onPointerDown={(e) => grab(e, m, part)} />)}
            </g>
          );
        }
        // A point is an arrow to the candle, from the side with more room.
        const under = y1 < h / 2;
        const long = 34 + size * 6;
        const [ax, ay, bx, by] = move ? [x1, y1, x2, y2] : [x1, y1 + (under ? long : -long), x1, y1 + (under ? 6 : -6)];
        // Its number and note on the side the arrow leaves free: above it, to the left of one that rises.
        const falls = move && (by - ay) * (bx - ax) > 0;
        const [lx, ly] = move ? [(ax + bx) / 2 + (falls ? 4 + size : -4 - size), (ay + by) / 2 - 4 - size] : [ax - 5 - size, ay + (under ? 12 : -2)];
        // At the left edge there is no room to end there: it begins at the arrow instead.
        const cut = !falls && lx < 24 + Math.min(48, beside.length) * 6.2;
        return (
          <g key={m.id} className={`pb-mark ${now ? "on" : ""}`} data-mark={i + 1} onPointerDown={(e) => grab(e, m, "body")}>
            {now && <line x1={ax} y1={ay} x2={bx} y2={by} stroke={colorOf(m)} strokeWidth={size + 8} strokeLinecap="round" opacity="0.18" />}
            <line x1={ax} y1={ay} x2={bx} y2={by} stroke="transparent" strokeWidth="16" />
            <Arrow at={[ax, ay, bx, by]} color={colorOf(m)} size={size} style={styleOf(m)} />
            <text x={cut ? Math.max(4, ax + 8) : lx} y={cut ? ay + (move ? 16 : 0) : ly} className="pb-num" textAnchor={falls || cut ? "start" : "end"} style={{ fontSize: 16 + size * 3 }} fill={m.kind === "move" || m.kind === "point" ? (m.color ?? "#5ec8e5") : colorOf(m)}>
              {i + 1}
              {said}
            </text>
            {now && !draws && move && ([["from", ax, ay], ["to", bx, by]] as const).map(([part, cx, cy]) => <circle key={part} className="pb-end" data-end={part} cx={cx} cy={cy} r="6" stroke={colorOf(m)} onPointerDown={(e) => grab(e, m, part)} />)}
          </g>
        );
      })}
      {steps.map((s, i) => {
        const cx = plot.x(indexAt(bars, s.t));
        return (
          <g key={i}>
            <line x1={cx} x2={cx} y1={6} y2={h} stroke="#fde3b0" strokeDasharray="2 4" opacity="0.7" />
            <text x={cx} y={44 + (i % 3) * 16} textAnchor="middle" className="pb-num" fill="#5ec8e5">
              {s.stage}
            </text>
          </g>
        );
      })}
      {drawn && draws === "area" && drawn.far && <ellipse cx={(plot.x(drawn.i) + plot.x(drawn.i2)) / 2} cy={(plot.y(drawn.p) + plot.y(drawn.p2)) / 2} rx={Math.abs(plot.x(drawn.i2) - plot.x(drawn.i)) / 2} ry={Math.abs(plot.y(drawn.p2) - plot.y(drawn.p)) / 2} fill="none" stroke="#fde3b0" strokeWidth="2" />}
      {drawn && draws === "draw" && drawn.far && Math.abs(drawn.i2 - drawn.i) >= 2 && <Arrow at={[plot.x(drawn.i), plot.y(drawn.p), plot.x(drawn.i2), plot.y(drawn.p2)]} color="#fde3b0" size={2} style="solid" />}
    </svg>
  );
}
const dashOf = (style: "solid" | "dashed" | "dotted", size: number) => (style === "dashed" ? `${size * 3} ${size * 3}` : style === "dotted" ? `0.1 ${size * 2.5}` : undefined);
/** A trade as it would be drawn by hand: what is at risk in red, what there is to gain in green, from the fill to the way out. */
function TradeShape({ t, main, x, y, w }: { t: DrawnTrade; main: boolean; x: (i: number) => number; y: (p: number) => number; w: number }) {
  const [x1, x2] = [x(t.in), Math.max(x(t.in) + 4, x(t.out))];
  if (x2 < 0 || x1 > w) return null;
  const up = t.side === "long";
  const [ye, yx] = [y(t.entry), y(t.exit)];
  const box = (p: number, color: string) => <rect x={x1} y={Math.min(ye, y(p))} width={x2 - x1} height={Math.max(1, Math.abs(y(p) - ye))} fill={color} opacity={main ? 0.2 : 0.09} />;
  const tip = (cx: number, cy: number, d: number) => `M${cx - 5} ${cy + 9 * d}L${cx} ${cy}L${cx + 5} ${cy + 9 * d}Z`;
  return (
    <g className="pb-trade" data-trade={main ? "main" : "other"} pointerEvents="none">
      {t.aim !== undefined && box(t.aim, "#26a69a")}
      {t.stop !== undefined && box(t.stop, "#ef5350")}
      <line x1={x1} y1={ye} x2={x2} y2={yx} stroke={t.pl > 0 ? "#6ee7b7" : "#fca5a5"} strokeWidth={main ? 1.5 : 1} strokeDasharray="3 3" />
      <path d={tip(x1, ye, up ? 1 : -1)} fill={up ? "#4ade80" : "#f87171"} opacity={main ? 1 : 0.6} />
      <circle cx={x2} cy={yx} r={main ? 4 : 3} fill="#0f1419" stroke={t.pl > 0 ? "#6ee7b7" : "#fca5a5"} strokeWidth="1.5" />
      {main && (
        <text x={x2 + 8} y={ye} className="pb-rr">
          {t.stop !== undefined && (
            <tspan x={x2 + 8} y={y(t.stop) + 4} fill="#fca5a5">
              stop {t.stop.toFixed(2)}, {cents(t.risk!)}
            </tspan>
          )}
          {t.aim !== undefined && (
            <tspan x={x2 + 8} y={y(t.aim) + 4} fill="#6ee7b7">
              {t.aimAt} {t.aim.toFixed(2)}, {cents(t.reward!)}
            </tspan>
          )}
        </text>
      )}
    </g>
  );
}
/** Is this what is meant? Said of a time, it is an example (0.40.0). */
function YesNo({ now, onSay }: { now: "yes" | "no" | undefined; onSay: (is: "yes" | "no") => void }) {
  return (
    <span className="se-yn">
      Is this it?
      {(["yes", "no"] as const).map((x) => (
        <button key={x} type="button" aria-pressed={now === x} title={x === "yes" ? "An example of what you mean" : "An example of what you do not mean"} className={`btnTiny ${now === x ? (x === "yes" ? "se-isyes" : "se-isno") : ""}`} onClick={() => onSay(x)}>
          {x === "yes" ? "Yes" : "No"}
        </button>
      ))}
    </span>
  );
}
function Trade({ t, bars, more, qty, said, onSay }: { t: DrawnTrade; bars: ChartBar[]; more: number; qty: number; said: "yes" | "no" | undefined; onSay: (is: "yes" | "no") => void }) {
  const ratio = t.risk && t.risk > 0 && t.reward !== undefined ? t.reward / t.risk : undefined;
  return (
    <p className="pb-tradeline">
      <b>{t.side === "long" ? "Buys" : "Shorts"}</b> at {t.entry.toFixed(2)}, {bars[t.in]!.ask === undefined ? `the open of ${startsAt(bars[t.in]!.time)}` : `the ${t.side === "long" ? "ask" : "bid"} when ${startsAt(bars[t.in]!.time)} opened`}, decided when {startsAt(bars[t.decided]!.time)} closed.{" "}
      {t.risk !== undefined && (
        <>
          Risks <span className="pb-lose">{cents(t.risk)}</span>
          {t.reward !== undefined && (
            <>
              {" "}
              to make <span className="pb-win">{cents(t.reward)}</span>
              {ratio !== undefined && <> (1 to {ratio.toFixed(1)})</>}
            </>
          )}
          .{" "}
        </>
      )}
      {t.side === "long" ? "Sells" : "Covers"} at {t.exit.toFixed(2)}, {bars[t.out]!.ask === undefined ? `the open of ${startsAt(bars[t.out]!.time)}` : `the ${t.side === "long" ? "bid" : "ask"} when ${startsAt(bars[t.out]!.time)} opened`}: <span className={t.pl > 0 ? "pb-win" : "pb-lose"}>{money(t.pl)}</span> on {qty.toLocaleString("en-US")} shares ({t.exitWhy}).
      {ratio !== undefined && ratio < 1 && <span className="pb-why"> It risks more than it can make.</span>}
      {more > 0 && <span className="pb-why"> {more} more trade{more === 1 ? "" : "s"} that day.</span>} <YesNo now={said} onSay={onSay} />
    </p>
  );
}
/** A label of the list, or one's own. */
function Labels({ onAdd }: { onAdd: (l: string) => void }) {
  const all = LABELS.flatMap((g) => g.items);
  const add = (s: string) => s.trim() && onAdd(s.trim().slice(0, 40));
  return (
    <>
      <input className="pb-note pb-newlabel" list="pb-labels" aria-label="Add a label" placeholder="+ label" maxLength={40} onChange={(e) => all.includes(e.target.value) && add(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add(e.currentTarget.value)} />
      <datalist id="pb-labels">
        {LABELS.flatMap((g) => g.items.map((i) => <option key={i} value={i} label={g.group} />))}
      </datalist>
    </>
  );
}
function Arrow({ at: [x1, y1, x2, y2], color, size, style }: { at: [number, number, number, number]; color: string; size: number; style: "solid" | "dashed" | "dotted" }) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const tip = (d: number) => `${(x2 - (7 + size * 2.5) * Math.cos(a + d)).toFixed(1)} ${(y2 - (7 + size * 2.5) * Math.sin(a + d)).toFixed(1)}`;
  return (
    <g fill="none" stroke={color} strokeWidth={size} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
      <line x1={x1} y1={y1} x2={x2} y2={y2} strokeDasharray={dashOf(style, size)} />
      <path d={`M${tip(0.5)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${tip(-0.5)}`} />
    </g>
  );
}
