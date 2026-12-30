/**
 * Drawing a strategy (0.33.0, ADR-0030): a stored day's chart to draw numbered arrows on, as one would on a screenshot,
 * except that the candles under them are real. The chart is the TradingView chart of the other pages, and scrolls and
 * zooms as it does there (0.34.0); the marks are a layer over it, to pick up, move, stretch, restyle and delete. Drag for
 * a move, click for a point; then say where to trade, where to get out and what should follow. Each mark is read into the playbook's words from what the candles did there, and the
 * words are run on that same day, to see whether they find the drawing.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { StrategyMark, StrategySketch } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { Market, startsAt } from "../../../packages/strategies/src/playbook/market.js";
import { checkSketch, indexAt, readMark, viewOf } from "../../../packages/strategies/src/playbook/read.js";
import { sessionOpen } from "../../../packages/strategies/src/playbook/run.js";
import { moved, type Part, reread } from "./marks";
import { makePlot, type Plot } from "./plot";

type Tool = "pointer" | "draw" | "long" | "short" | "out" | "expect";
const TOOLS: [Tool, string, string][] = [
  ["pointer", "✥ Move", "Drag the chart to scroll, the wheel or a pinch zooms; click a mark to change it, drag it to move it (Esc)"],
  ["draw", "✎ Draw moves", "Drag an arrow over a move; click a candle for a touch, a bounce or a break"],
  ["long", "▲ Buy here", "Click the candle where you would get in long"],
  ["short", "▼ Short here", "Click the candle where you would get in short"],
  ["out", "✕ Out here", "Click where you would get out"],
  ["expect", "◎ Expect", "Click where you expect it to go"],
];
/** A pattern found on some day, to look at. */
export interface Viewing {
  day: string;
  steps: { stage: number; time: string; t: number }[];
  hit: boolean | null;
}
/** Trader's widths, and colors that read on the dark chart. */
const WIDTHS = [1, 2, 3, 4] as const;
const COLORS = ["#fde3b0", "#5ec8e5", "#4ade80", "#f87171", "#c4b5fd", "#f59e0b", "#e5edf7"];
const KINDS: Record<StrategyMark["kind"], string> = { move: "Arrow", point: "Candle", in: "In", out: "Out", expect: "Expect" };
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
  return o.slice(0, o.findIndex((k) => k.id === id)).filter((k) => (k.kind === "move" || k.kind === "point") && k.line && !/^repeat/.test(k.line)).map((k) => k.line!);
};

export function Sketch({ sketch, symbol, bands, text, viewing, onView, onChange }: { sketch: StrategySketch | undefined; symbol: string; bands: { period: number; mult: number }; text: string; viewing: Viewing | null; onView: (v: Viewing | null) => void; onChange: (s: StrategySketch) => void }) {
  const [day, setDay] = useState<{ symbol: string; day: string; days: string[]; bars: ChartBar[] } | null>(null);
  const [err, setErr] = useState("");
  const [tool, setTool] = useState<Tool>("pointer");
  const [keepOn, setKeepOn] = useState(kept);
  const [hover, setHover] = useState<number | null>(null);
  const [on, setOn] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState<Plot | null>(null);
  const painted = useRef<() => void>(() => {});
  /** What was drawn before, and what was undone, on this day. */
  const past = useRef<{ was: StrategySketch[]; undone: StrategySketch[]; tag: string; at: number }>({ was: [], undone: [], tag: "", at: 0 });
  const asked = useRef(0);
  const want = viewing?.day ?? sketch?.day;
  const sym = sketch?.symbol ?? symbol;

  const load = (s: string, d?: string) => {
    // Only the latest day asked for is shown, however the answers come in.
    const n = ++asked.current;
    setErr("");
    window.ta.strategies.day(s, d).then((x) => n === asked.current && setDay(x), (e: Error) => n === asked.current && setErr(e.message));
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
  // Where to look when a day opens: at the drawing, at the pattern, or at the session.
  useEffect(() => {
    if (!plot || !any) return;
    if (viewing && viewing.day === day?.day) {
      const [a, b] = [indexAt(bars, viewing.steps[0]!.t), indexAt(bars, viewing.steps.at(-1)!.t)];
      const n = Math.max(80, (b - a) * 2);
      const from = Math.max(0, Math.round((a + b) / 2 - n / 2));
      plot.show(from, Math.min(bars.length, from + n));
    } else plot.show(...viewOf(bars, market.open, sketch?.day === day?.day ? sketch : undefined));
  }, [plot, day, viewing]);
  useEffect(() => plot?.drawing(tool !== "pointer" && !viewing), [plot, tool, viewing]);
  useEffect(() => {
    past.current = { was: [], undone: [], tag: "", at: 0 };
    setOn("");
  }, [day]);
  const marks = useMemo(() => (viewing || sketch?.day !== day?.day ? [] : (sketch?.marks ?? [])), [viewing, sketch, day]);
  const order = markOrder(marks);
  const check = useMemo(() => (marks.length && text.trim() ? checkSketch(text, bars, marks) : null), [marks, text, bars]);
  // Measured once a drawing, not at every move of the pointer.
  const readings = useMemo(() => new Map(bars.length ? marks.map((m) => [m.id, readMark(market, m, linesBefore(marks, m.id))]) : []), [marks, market]);
  const base = (): StrategySketch => (sketch && sketch.day === day!.day && sketch.symbol === day!.symbol ? sketch : { symbol: day!.symbol, day: day!.day, from: 0, to: 0, marks: [] });
  /** `tag`: changes with the same one, in quick succession, are undone as one. */
  const put = (next: StrategyMark[], tag = "") => {
    const h = past.current;
    if (!tag || tag !== h.tag || Date.now() - h.at > 1000) h.was = [...h.was.slice(-99), base()];
    Object.assign(h, { undone: [], tag, at: Date.now() });
    const [a, b] = plot!.range();
    onChange({ ...base(), from: bars[a]!.time, to: bars[b - 1]!.time, marks: next });
  };
  const back = (undo: boolean) => {
    const h = past.current;
    const s = (undo ? h.was : h.undone).pop();
    if (!s) return;
    (undo ? h.undone : h.was).push(base());
    h.tag = "";
    onChange(s);
  };
  const change = (id: string, over: Partial<StrategyMark>, tag = "") => put(marks.map((z) => (z.id === id ? { ...z, ...over } : z)), tag && `${tag} ${id}`);
  /** A mark was moved: read again where it now is. */
  const place = (m: StrategyMark, tag = "") => {
    const all = marks.map((z) => (z.id === m.id ? m : z));
    const now = reread(market, m, linesBefore(all, m.id));
    put(all.map((z) => (z.id === m.id ? now : z)), tag && `${tag} ${m.id}`);
  };
  const drop = (id: string) => (put(marks.filter((z) => z.id !== id)), setOn(""));
  const add = (kind: StrategyMark["kind"], i1: number, p1: number, i2: number, p2: number, side?: "long" | "short") => {
    const m: StrategyMark = { id: Math.random().toString(36).slice(2, 8), kind, ...(side ? { side } : {}), t1: bars[i1]!.time, p1: Number(p1.toFixed(4)), t2: bars[i2]!.time, p2: Number(p2.toFixed(4)) };
    // One way in, one expectation: a new one takes the old one's place.
    const rest = base().marks.filter((k) => !((kind === "in" && k.kind === "in") || (kind === "expect" && k.kind === "expect")));
    const all = [...rest, m];
    const first = readMark(market, m, linesBefore(all, m.id))[0];
    put(all.map((k) => (k.id === m.id && first ? { ...m, line: first.line } : k)));
    setOn(m.id);
    setTool(keepOn ? "draw" : "pointer");
    box.current?.focus({ preventScroll: true });
  };
  /** Drawn from one place to another; a click is both at once. */
  const drew = (d: Drawn) => {
    if (tool === "draw") {
      if (Math.abs(d.i2 - d.i) >= 2 && d.far) add("move", d.i, d.p, d.i2, d.p2);
      else add("point", d.i, d.p, d.i, d.p);
    } else if (tool === "long" || tool === "short") add("in", d.i, d.p, d.i, d.p, tool);
    else {
      const side = marks.find((k) => k.kind === "in")?.side ?? "short";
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
          </>
        )}
        {viewing && (
          <>
            <b>
              {viewing.day} {viewing.steps.at(-1)!.time}
            </b>
            <span>{viewing.hit === null ? "the day ended before it could tell" : viewing.hit ? "✓ did what you expect" : "✗ did not"}</span>
            <button type="button" className="btnTiny" onClick={() => onView(null)}>
              Back to the drawing
            </button>
          </>
        )}
        <span className="pb-gap" />
        <select
          aria-label="Day to draw on"
          value={want ?? day?.day ?? ""}
          disabled={!!viewing}
          onChange={(e) => {
            if (sketch?.marks.length && !confirm("Draw on another day? The marks on this one are cleared (Undo brings them back).")) return;
            onChange({ symbol: sym, day: e.target.value, from: 0, to: 0, marks: [] });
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
      </div>
      {err && <p className="se-err">{err}</p>}
      {!err && !bars.length && <p className="se-none">{day && (!want || day.day === want) ? "No candles are stored for this day. Choose another." : "Opening the day…"}</p>}
      {any && (
        <div ref={box} className={`pb-chart ${tool === "pointer" || viewing ? "" : "pb-draws"}`} tabIndex={0} role="group" aria-label={`${sym} on ${day!.day}, one-minute candles to draw on`} onKeyDown={key}>
          <div ref={holder} className="pb-plot" />
          {plot && (
            <Layer plot={plot} painted={painted} bars={bars} marks={viewing ? [] : order} on={on} draws={!viewing && tool !== "pointer" ? tool : null} steps={viewing?.steps ?? []} onPick={(id) => (setOn(id), box.current?.focus({ preventScroll: true }))} onPlace={place} onDraw={drew} onHover={setHover} />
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
              <input
                className="pb-note"
                aria-label="Note"
                placeholder="note"
                maxLength={300}
                value={picked.note ?? ""}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onChange={(e) => change(picked.id, { note: e.target.value || undefined }, "note")}
              />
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
          {!order.length && <p className="se-none">Choose ✎ Draw moves and draw it the way you see it: drag an arrow over each move, click a candle for a touch or a bounce, then mark where you would trade and what you expect. With ✥ Move, drag the chart to scroll, and click a mark to change it.</p>}
          {numbers.map(([id, no]) => {
            const m = marks.find((z) => z.id === id)!;
            const reads = readings.get(id) ?? [];
            const ok = check?.stages.find((s) => s.id === id)?.ok;
            const what = m.kind === "in" ? (m.side === "long" ? "Buy when" : "Short when") : m.kind === "out" ? "Out if" : m.kind === "expect" ? "Expect" : "";
            return (
              <div key={id} className={`pb-row ${on === id ? "on" : ""}`} onClick={() => setOn(id)}>
                <b className="pb-no">{no}</b>
                {what && <span className="pb-what">{what}</span>}
                <select aria-label={`How mark ${no} is read`} value={m.line ?? ""} onChange={(e) => change(id, { line: e.target.value })}>
                  {!m.line && <option value="">no words fit here: write it in the script</option>}
                  {m.line && !reads.some((r) => r.line === m.line) && <option value={m.line}>{m.line}</option>}
                  {reads.map((r) => (
                    <option key={r.line} value={r.line}>
                      {r.line}
                    </option>
                  ))}
                </select>
                <span className="pb-why">{reads.find((r) => r.line === m.line)?.why ?? ""}</span>
                {ok !== undefined && <span className={ok ? "pb-ok" : "pb-no-fit"}>{ok ? "✓ found here" : "✗ not found here"}</span>}
                <button type="button" className="se-x" aria-label={`Remove mark ${no}`} onClick={(e) => (e.stopPropagation(), drop(id))}>
                  ✕
                </button>
              </div>
            );
          })}
          {check && (check.ok ? <p className="pb-ok">✓ The script finds what you drew, on the day you drew it.</p> : order.some((z) => ["move", "point", "in"].includes(z.kind)) && <p className="pb-no-fit">The script does not find the whole of your drawing yet. Try another reading where it says ✗.</p>)}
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
function Layer({ plot, painted, bars, marks, on, draws, steps, onPick, onPlace, onDraw, onHover }: { plot: Plot; painted: React.RefObject<() => void>; bars: ChartBar[]; marks: StrategyMark[]; on: string; draws: Tool | null; steps: Viewing["steps"]; onPick: (id: string) => void; onPlace: (m: StrategyMark) => void; onDraw: (d: Drawn) => void; onHover: (i: number | null) => void }) {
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
  return (
    <svg ref={svg} width={w} height={h} className={`pb-layer ${draws ? "pb-pen" : ""}`}>
      {/* The one chosen last, over the others: where arrows meet, its ends are the ones to take hold of. */}
      {[...marks.entries()].sort((a, b) => Number(a[1].id === on) - Number(b[1].id === on)).map(([i, was]) => {
        const m = live?.id === was.id ? live : was;
        const [x1, x2] = [plot.x(indexAt(bars, m.t1)), plot.x(indexAt(bars, m.t2))];
        const [y1, y2] = [plot.y(m.p1), plot.y(m.p2)];
        const now = on === m.id;
        const move = m.kind === "move";
        const size = m.width ?? 2;
        // A point is an arrow to the candle, from the side with more room.
        const under = y1 < h / 2;
        const long = 34 + size * 6;
        const [ax, ay, bx, by] = move ? [x1, y1, x2, y2] : [x1, y1 + (under ? long : -long), x1, y1 + (under ? 6 : -6)];
        // Its number and note on the side the arrow leaves free: above it, to the left of one that rises.
        const falls = move && (by - ay) * (bx - ax) > 0;
        const [lx, ly] = move ? [(ax + bx) / 2 + (falls ? 4 + size : -4 - size), (ay + by) / 2 - 4 - size] : [ax - 5 - size, ay + (under ? 12 : -2)];
        return (
          <g key={m.id} className={`pb-mark ${now ? "on" : ""}`} data-mark={i + 1} onPointerDown={(e) => grab(e, m, "body")}>
            {now && <line x1={ax} y1={ay} x2={bx} y2={by} stroke={colorOf(m)} strokeWidth={size + 8} strokeLinecap="round" opacity="0.18" />}
            <line x1={ax} y1={ay} x2={bx} y2={by} stroke="transparent" strokeWidth="16" />
            <Arrow at={[ax, ay, bx, by]} color={colorOf(m)} size={size} style={styleOf(m)} />
            <text x={lx} y={ly} className="pb-num" textAnchor={falls ? "start" : "end"} style={{ fontSize: 16 + size * 3 }} fill={m.kind === "move" || m.kind === "point" ? (m.color ?? "#5ec8e5") : colorOf(m)}>
              {i + 1}
              {m.note && (
                <tspan className="pb-said" dx="6">
                  {m.note.length > 40 ? `${m.note.slice(0, 39)}…` : m.note}
                </tspan>
              )}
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
      {drawn && draws === "draw" && drawn.far && Math.abs(drawn.i2 - drawn.i) >= 2 && <Arrow at={[plot.x(drawn.i), plot.y(drawn.p), plot.x(drawn.i2), plot.y(drawn.p2)]} color="#fde3b0" size={2} style="solid" />}
    </svg>
  );
}
function Arrow({ at: [x1, y1, x2, y2], color, size, style }: { at: [number, number, number, number]; color: string; size: number; style: "solid" | "dashed" | "dotted" }) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const tip = (d: number) => `${(x2 - (7 + size * 2.5) * Math.cos(a + d)).toFixed(1)} ${(y2 - (7 + size * 2.5) * Math.sin(a + d)).toFixed(1)}`;
  return (
    <g fill="none" stroke={color} strokeWidth={size} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none">
      <line x1={x1} y1={y1} x2={x2} y2={y2} strokeDasharray={style === "dashed" ? `${size * 3} ${size * 3}` : style === "dotted" ? `0.1 ${size * 2.5}` : undefined} />
      <path d={`M${tip(0.5)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${tip(-0.5)}`} />
    </g>
  );
}
