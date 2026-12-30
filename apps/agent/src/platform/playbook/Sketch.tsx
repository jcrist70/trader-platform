/**
 * Drawing a strategy (0.33.0, ADR-0030): a stored day's chart to draw numbered arrows on, as one would on a screenshot,
 * except that the candles under them are real. Drag for a move, click for a point; then say where to trade, where to
 * get out and what should follow. Each mark is read into the playbook's words from what the candles did there, and the
 * words are run on that same day, to see whether they find the drawing.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { StrategyMark, StrategySketch } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { Market, startsAt } from "../../../packages/strategies/src/playbook/market.js";
import { checkSketch, indexAt, readMark, viewOf } from "../../../packages/strategies/src/playbook/read.js";
import { sessionOpen } from "../../../packages/strategies/src/playbook/run.js";

type Tool = "draw" | "long" | "short" | "out" | "expect";
const TOOLS: [Tool, string, string][] = [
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
const W = 1120;
const H = 330;
const R = 52;
const VOL = 34;

export const markOrder = (marks: readonly StrategyMark[]) => [...marks].sort((a, b) => Math.min(a.t1, a.t2) - Math.min(b.t1, b.t2));
/** The lines before a mark: what "again" can refer to. */
export const linesBefore = (marks: readonly StrategyMark[], id: string) => {
  const o = markOrder(marks);
  return o.slice(0, o.findIndex((k) => k.id === id)).filter((k) => (k.kind === "move" || k.kind === "point") && k.line && !/^repeat/.test(k.line)).map((k) => k.line!);
};

export function Sketch({ sketch, symbol, bands, text, viewing, onView, onChange }: { sketch: StrategySketch | undefined; symbol: string; bands: { period: number; mult: number }; text: string; viewing: Viewing | null; onView: (v: Viewing | null) => void; onChange: (s: StrategySketch) => void }) {
  const [day, setDay] = useState<{ symbol: string; day: string; days: string[]; bars: ChartBar[] } | null>(null);
  const [err, setErr] = useState("");
  const [tool, setTool] = useState<Tool>("draw");
  const [win, setWin] = useState<[number, number]>([0, 120]);
  const [drag, setDrag] = useState<{ i: number; p: number; i2: number; p2: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [on, setOn] = useState("");
  const svg = useRef<SVGSVGElement>(null);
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
  // Where to look when a day opens: at the drawing, at the pattern, or at the open.
  useEffect(() => {
    if (!bars.length) return;
    if (viewing && viewing.day === day?.day) {
      const [a, b] = [indexAt(bars, viewing.steps[0]!.t), indexAt(bars, viewing.steps.at(-1)!.t)];
      const n = Math.max(80, (b - a) * 2);
      const from = Math.max(0, Math.round((a + b) / 2 - n / 2));
      setWin([from, Math.min(bars.length, from + n)]);
    } else setWin(viewOf(bars, market.open, sketch?.day === day?.day ? sketch : undefined));
  }, [day, viewing]);

  const [a, b] = win;
  const shown = bars.slice(a, b);
  const n = Math.max(1, b - a);
  const step = (W - R) / n;
  const x = (i: number) => (i - a + 0.5) * step;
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
  let lo = Math.min(...shown.map((k) => k.low));
  let hi = Math.max(...shown.map((k) => k.high));
  for (const l of lines.slice(0, 5)) for (const v of l.v.slice(a, b)) if (Number.isFinite(v)) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  const pad = (hi - lo) * 0.09 || 0.05;
  [lo, hi] = [lo - pad, hi + pad];
  const top = 6;
  const floor = H - VOL - 18;
  const y = (p: number) => top + ((hi - p) / (hi - lo)) * (floor - top);
  const price = (py: number) => hi - ((py - top) / (floor - top)) * (hi - lo);
  const vmax = Math.max(1, ...shown.map((k) => k.volume));
  const at = (e: { clientX: number; clientY: number }): { i: number; p: number } => {
    const r = svg.current!.getBoundingClientRect();
    return { i: Math.max(a, Math.min(b - 1, a + Math.floor((((e.clientX - r.left) / r.width) * W) / step))), p: price(((e.clientY - r.top) / r.height) * H) };
  };
  const marks = useMemo(() => (viewing || sketch?.day !== day?.day ? [] : (sketch?.marks ?? [])), [viewing, sketch, day]);
  const order = markOrder(marks);
  const check = useMemo(() => (marks.length && text.trim() ? checkSketch(text, bars, marks) : null), [marks, text, bars]);
  // Measured once a drawing, not at every move of the pointer.
  const readings = useMemo(() => new Map(bars.length ? marks.map((m) => [m.id, readMark(market, m, linesBefore(marks, m.id))]) : []), [marks, market]);
  const base = (): StrategySketch => (sketch && sketch.day === day!.day && sketch.symbol === day!.symbol ? sketch : { symbol: day!.symbol, day: day!.day, from: 0, to: 0, marks: [] });
  const put = (next: StrategyMark[], over: Partial<StrategySketch> = {}) => onChange({ ...base(), from: bars[a]!.time, to: bars[b - 1]!.time, marks: next, ...over });
  const add = (kind: StrategyMark["kind"], i1: number, p1: number, i2: number, p2: number, side?: "long" | "short") => {
    const m: StrategyMark = { id: Math.random().toString(36).slice(2, 8), kind, ...(side ? { side } : {}), t1: bars[i1]!.time, p1: Number(p1.toFixed(4)), t2: bars[i2]!.time, p2: Number(p2.toFixed(4)) };
    // One way in, one expectation: a new one takes the old one's place.
    const rest = base().marks.filter((k) => !((kind === "in" && k.kind === "in") || (kind === "expect" && k.kind === "expect")));
    const all = [...rest, m];
    const first = readMark(market, m, linesBefore(all, m.id))[0];
    put(all.map((k) => (k.id === m.id && first ? { ...m, line: first.line } : k)));
    setOn(m.id);
    setTool("draw");
  };
  const up = (e: React.PointerEvent) => {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    if (viewing) return;
    const end = at(e);
    if (tool === "draw") {
      if (Math.abs(end.i - d.i) >= 2) add("move", d.i, d.p, end.i, end.p);
      else add("point", d.i, d.p, d.i, d.p);
    } else if (tool === "long" || tool === "short") add("in", d.i, d.p, d.i, d.p, tool);
    else {
      const side = marks.find((k) => k.kind === "in")?.side ?? "short";
      add(tool === "out" ? "out" : "expect", d.i, d.p, d.i, d.p, side);
    }
  };
  const pan = (by: number) => {
    const s = Math.max(0, Math.min(bars.length - n, a + Math.round(by * n)));
    setWin([s, s + n]);
  };
  const zoom = (f: number) => {
    const m = Math.max(30, Math.min(bars.length, Math.round(n * f)));
    const s = Math.max(0, Math.min(bars.length - m, Math.round((a + b) / 2 - m / 2)));
    setWin([s, s + m]);
  };
  const numbers = order.map((k, i) => [k.id, i + 1] as const);
  const k = hover !== null ? bars[hover] : undefined;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((i + 0.5) / 5) * (hi - lo));

  return (
    <section className="pb-sketch">
      <div className="pb-tools">
        {!viewing &&
          TOOLS.map(([t, label, title]) => (
            <button key={t} type="button" title={title} aria-pressed={tool === t} className={`btnTiny ${tool === t ? "se-on-now" : ""}`} onClick={() => setTool(t)}>
              {label}
            </button>
          ))}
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
      </div>
      {err && <p className="se-err">{err}</p>}
      {!err && !bars.length && <p className="se-none">{day && (!want || day.day === want) ? "No candles are stored for this day. Choose another." : "Opening the day…"}</p>}
      {!!bars.length && (
        <svg
          ref={svg}
          viewBox={`0 0 ${W} ${H}`}
          className={`pb-chart ${viewing ? "" : "pb-draws"}`}
          role="img"
          aria-label={`${sym} on ${day!.day}, one-minute candles to draw on`}
          onPointerDown={(e) => {
            if (e.button) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const s = at(e);
            setDrag({ ...s, i2: s.i, p2: s.p });
          }}
          onPointerMove={(e) => {
            const s = at(e);
            setHover(s.i);
            if (drag) setDrag({ ...drag, i2: s.i, p2: s.p });
          }}
          onPointerUp={up}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <marker id="pb-tip" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="15" markerHeight="15" orient="auto-start-reverse">
              <path d="M1 1 L9 5 L1 9" fill="none" stroke="#fde3b0" strokeWidth="1.8" />
            </marker>
          </defs>
          {ticks.map((p) => (
            <g key={p}>
              <line x1={0} x2={W - R} y1={y(p)} y2={y(p)} stroke="#1b2733" />
              <text x={W - R + 6} y={y(p) + 4} className="pb-tick">
                {p.toFixed(2)}
              </text>
            </g>
          ))}
          {shown.map((c, i) => {
            const j = a + i;
            const hm = startsAt(c.time);
            const every = n > 240 ? 60 : n > 100 ? 30 : 15;
            const m = Number(hm.slice(3)) + Number(hm.slice(0, 2)) * 60;
            const green = c.close >= c.open;
            const color = green ? "#26a69a" : "#ef5350";
            const w = Math.max(1, step * 0.66);
            return (
              <g key={c.time}>
                {m % every === 0 && (
                  <text x={x(j)} y={H - 4} textAnchor="middle" className="pb-tick">
                    {hm}
                  </text>
                )}
                <rect x={x(j) - w / 2} y={H - 18 - (c.volume / vmax) * VOL} width={w} height={(c.volume / vmax) * VOL} fill={color} opacity="0.28" />
                <line x1={x(j)} x2={x(j)} y1={y(c.high)} y2={y(c.low)} stroke={color} />
                <rect x={x(j) - w / 2} y={y(Math.max(c.open, c.close))} width={w} height={Math.max(1, Math.abs(y(c.open) - y(c.close)))} fill={color} />
              </g>
            );
          })}
          {lines.map((l) => {
            let d = "";
            for (let j = a; j < b; j++) {
              const v = l.v[j]!;
              if (Number.isFinite(v) && v >= lo && v <= hi) d += `${d && Number.isFinite(l.v[j - 1]!) && l.v[j - 1]! >= lo && l.v[j - 1]! <= hi && j > a ? "L" : "M"}${x(j).toFixed(1)} ${y(v).toFixed(1)}`;
            }
            return <path key={l.name} d={d} fill="none" stroke={l.color} strokeWidth="1.4" strokeDasharray={l.dash} opacity="0.9" pointerEvents="none" />;
          })}
          {order.map((m, i) => {
            const [i1, i2] = [indexAt(bars, m.t1), indexAt(bars, m.t2)];
            if (Math.max(i1, i2) < a || Math.min(i1, i2) >= b) return null;
            const cls = `pb-mark ${on === m.id ? "on" : ""}`;
            const color = m.kind === "in" ? (m.side === "long" ? "#4ade80" : "#f87171") : m.kind === "out" ? "#e5edf7" : m.kind === "expect" ? "#c4b5fd" : "#fde3b0";
            // A point is an arrow to the candle, from the side with more room.
            const under = y(m.p1) < (floor + top) / 2;
            const [x1, y1, x2, y2] = m.kind === "move" ? [x(i1), y(m.p1), x(i2), y(m.p2)] : [x(i1), y(m.p1) + (under ? 46 : -46), x(i1), y(m.p1) + (under ? 6 : -6)];
            const [lx, ly] = m.kind === "move" ? [(x1 + x2) / 2 - 10, (y1 + y2) / 2 - 12] : [x1 - 14, y1 + (under ? 12 : -2)];
            return (
              <g key={m.id} className={cls} onPointerDown={(e) => (e.stopPropagation(), setOn(m.id))}>
                <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth="14" />
                <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={on === m.id ? 3 : 2} markerEnd="url(#pb-tip)" strokeDasharray={m.kind === "expect" ? "5 4" : ""} />
                <text x={lx} y={ly} className="pb-num" fill={m.kind === "move" || m.kind === "point" ? "#5ec8e5" : color}>
                  {i + 1}
                </text>
              </g>
            );
          })}
          {viewing &&
            viewing.steps.map((s, i) => {
              const j = indexAt(bars, s.t);
              if (j < a || j >= b) return null;
              return (
                <g key={i}>
                  <line x1={x(j)} x2={x(j)} y1={top} y2={floor} stroke="#fde3b0" strokeDasharray="2 4" opacity="0.7" />
                  <text x={x(j)} y={top + 14 + (i % 3) * 16} textAnchor="middle" className="pb-num" fill="#5ec8e5">
                    {s.stage}
                  </text>
                </g>
              );
            })}
          {drag && tool === "draw" && !viewing && Math.abs(drag.i2 - drag.i) >= 2 && <line x1={x(drag.i)} y1={y(drag.p)} x2={x(drag.i2)} y2={y(drag.p2)} stroke="#fde3b0" strokeWidth="2" markerEnd="url(#pb-tip)" />}
          {k && (
            <text x={6} y={16} className="pb-tick" fill="#cbd5e1">
              {startsAt(k.time)} O {k.open.toFixed(2)} H {k.high.toFixed(2)} L {k.low.toFixed(2)} C {k.close.toFixed(2)} V {k.volume.toLocaleString("en-US")}
            </text>
          )}
          <text x={W - R - 6} y={16} textAnchor="end" className="pb-tick">
            <tspan fill="#8b7bd8">bands {bands.period} {bands.mult}</tspan> <tspan fill="#7dd3fc">middle</tspan> <tspan fill="#facc15">ema 9</tspan> <tspan fill="#4ade80">ema 20</tspan> <tspan fill="#3b82f6">vwap</tspan>
          </text>
        </svg>
      )}
      {!viewing && !!bars.length && (
        <div className="pb-marks">
          {!order.length && <p className="se-none">Draw it the way you see it: drag an arrow over each move, click a candle for a touch or a bounce, then mark where you would trade and what you expect. Zoom with + and −.</p>}
          {numbers.map(([id, no]) => {
            const m = marks.find((z) => z.id === id)!;
            const reads = readings.get(id) ?? [];
            const ok = check?.stages.find((s) => s.id === id)?.ok;
            const what = m.kind === "in" ? (m.side === "long" ? "Buy when" : "Short when") : m.kind === "out" ? "Out if" : m.kind === "expect" ? "Expect" : "";
            return (
              <div key={id} className={`pb-row ${on === id ? "on" : ""}`} onClick={() => setOn(id)}>
                <b className="pb-no">{no}</b>
                {what && <span className="pb-what">{what}</span>}
                <select aria-label={`How mark ${no} is read`} value={m.line ?? ""} onChange={(e) => put(marks.map((z) => (z.id === id ? { ...z, line: e.target.value } : z)))}>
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
                <button type="button" className="se-x" aria-label={`Remove mark ${no}`} onClick={() => put(marks.filter((z) => z.id !== id))}>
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
