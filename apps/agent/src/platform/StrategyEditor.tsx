/**
 * The strategy editor (0.28.0, ADR-0029): a strategy as rules, built from lists, read back in plain words as it is
 * changed, tested on the person's own stored days, and saved in their own cell. It starts empty, from a copy of a
 * built-in, from one of theirs, or from what the coach drafted; nothing is saved until they press Save.
 *
 * The coach is in it too (0.31.0): what a person describes there changes these rules at once. What changed is marked,
 * the test runs again beside the one before, and Undo takes it back.
 *
 * Rules, Sketch, Playbook and Form show one strategy (0.37.0, ADR-0031): what is changed in any of them, or by the coach,
 * is changed in all of them, and the drawing is put again where the script does it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { INDICATOR_OUTS, isCompare, specProblems, type PlaybookFindings, type StoredStrategy, type StrategyCompare, type StrategyCondition, type StrategyIndicator, type StrategyOperand, type StrategyResult, type StrategyExample, type StrategyMark, type StrategyRules, type StrategySketch, StrategySpec, type StrategyState, type StrategyStep, type StrategyWhen } from "@tp/contracts";
import { describeSpec, indicatorText, OP_TEXT, stepText } from "../../packages/strategies/src/describe";
import { editorScreen, foundText } from "./coachScreen";
import { EditorCoach } from "./EditorCoach";
import type { ChartBar } from "@ta/shared";
import { drawBook } from "../../packages/strategies/src/playbook/draw.js";
import { type Match, MATCHES, parsePlaybook } from "../../packages/strategies/src/playbook/lang.js";
import { matchOf, nameOf, withMatch } from "../../packages/strategies/src/playbook/read.js";
import { Form } from "./playbook/Form";
import { Examples } from "./playbook/Examples";
import { Found, Ways } from "./playbook/Found";
import { DEFAULT_COST } from "../../packages/strategies/src/daytest.js";
import { type Checked, checkExamples, dayKey, type Learned, learn, type Share } from "../../packages/strategies/src/playbook/learn.js";
import { Script } from "./playbook/Script";
import { Guard } from "./Guard";
import { drawFor, look as lookFor, numbered } from "./playbook/look";
import { asMade, type Body, plainOf, rulesOf, saying, setAside, sketchOf, textOf, withDrawing, withLooseness, withPlaces, withRules, withSketch, withText } from "./playbook/one";
import { Sketch, type Viewing } from "./playbook/Sketch";
import "./playbook/playbook.css";
import { ResultView, usd } from "./ResultView";
import "./editor.css";

export interface EditorStart {
  spec: StrategySpec;
  /** One of the person's own, to be changed: saving makes its next version. */
  id?: string;
  version?: number;
  /** What it started as, in words. */
  origin: string;
  /** The spec is not what that version holds: the coach's change to it, still to be saved. */
  changed?: boolean;
  /** The chat the draft came from, to go on with. */
  chat?: string;
  /** That version's latest test. */
  last?: StrategyResult;
  /** Nothing in it yet, and to be drawn (0.39.0). */
  sketch?: boolean;
  /** Its examples are what was just brought (0.40.0): they are on show. */
  examples?: boolean;
  /** What it began with, for the coach: the trade it was made of (0.39.0). */
  about?: string;
  /** A replay stands here (0.39.0): that day is shown up to there, until the person asks for the rest. Unix ms. */
  until?: { symbol: string; day: string; ms: number };
}
/** The rules in words, with the shares: what a change is shown in. */
const words = (s: StrategySpec) => [...describeSpec(s), `${s.qty.toLocaleString("en-US")} shares an entry.`];
const brief = (r: StrategyResult) => `${usd(r.all.net)} in ${r.all.trades} trade${r.all.trades === 1 ? "" : "s"}, ${usd(r.all.perTrade, 2)} each`;
/** A spec as one string: the same rules give the same one, however they were put together. */
const norm = (s: StrategySpec) => {
  const p = StrategySpec.safeParse(s);
  return JSON.stringify(p.success ? p.data : s);
};
/** What runs of it: the same without what is kept beside it, the examples and the drawing. */
const running = (s: StrategySpec) => {
  const { kept: _k, examples: _e, ...rest } = s;
  if (rest.body.kind === "builtin") return norm(rest);
  const { sketch: _s, ...body } = rest.body;
  return norm({ ...rest, body: body as Body });
};
/** The ways to look at one strategy, and to work on it (0.33.0; one strategy since 0.37.0). */
type Mode = "rules" | "sketch" | "playbook" | "form";
const NONE: StrategyExample[] = [];
const hmOf = (sec: number) => new Date(sec * 1000).toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" });
const MODES: [Mode, string, string][] = [
  ["rules", "Rules", "Conditions and steps, from lists"],
  ["sketch", "Sketch", "On a real day's chart: drawn by you, or put there by the script"],
  ["playbook", "Playbook", "The strategy as text: stages in order, what repeats, what cancels"],
  ["form", "Form", "The playbook line by line, with lists to choose from"],
];
interface Before {
  spec: StrategySpec;
  result: StrategyResult | null;
  tested: string;
}
type Rules = StrategyRules;
type Side = "long" | "short" | "exitLong" | "exitShort" | "on" | "off";

export const emptySpec = (qty: number): StrategySpec => ({
  format: 1,
  name: "",
  description: "",
  qty,
  body: { kind: "rules", rules: { indicators: [{ id: "ema9", type: "ema", period: 9 }], long: [[{ a: { k: "price", field: "close" }, op: "crossesAbove", b: { k: "ind", id: "ema9" } }]], short: [], exitLong: [[{ a: { k: "price", field: "close" }, op: "crossesBelow", b: { k: "ind", id: "ema9" } }]], exitShort: [], onOpposite: "ignore" } },
});

const KINDS: [StrategyIndicator["type"], string][] = [["ema", "EMA"], ["sma", "SMA"], ["bb", "Bollinger Bands"], ["rsi", "RSI"], ["macd", "MACD"], ["vwap", "VWAP"], ["atr", "ATR"], ["range", "High/low of the last N"], ["volavg", "Average volume"]];
const fresh = (type: StrategyIndicator["type"], taken: string[]): StrategyIndicator => {
  let id = type as string;
  for (let n = 2; taken.includes(id); n++) id = `${type}${n}`;
  if (type === "bb") return { id, type, period: 20, mult: 2 };
  if (type === "macd") return { id, type, fast: 12, slow: 26, signal: 9 };
  if (type === "vwap") return { id, type };
  return { id, type, period: type === "rsi" || type === "atr" ? 14 : type === "ema" || type === "sma" ? 20 : 5 };
};

/** A number that can be emptied while typing; an empty or unreadable one is not passed on. */
function Num({ value, onChange, step = 1, min, label, width = 76, placeholder }: { value: number | undefined; onChange: (v: number | undefined) => void; step?: number; min?: number; label: string; width?: number; placeholder?: string }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const sent = useRef(value);
  useEffect(() => {
    if (value !== sent.current) {
      setText(value === undefined ? "" : String(value));
      sent.current = value;
    }
  }, [value]);
  return (
    <input
      type="number"
      aria-label={label}
      title={label}
      style={{ width }}
      step={step}
      min={min}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        const v = e.target.value.trim() === "" ? undefined : Number(e.target.value);
        if (v !== undefined && !Number.isFinite(v)) return;
        sent.current = v;
        onChange(v);
      }}
    />
  );
}

const stateKey = (c: StrategyState) => (c.k === "step" ? `step:${c.id}` : c.k);
/** What a condition can be about besides prices, for the left side's list. */
function Remembered({ steps, now }: { steps: StrategyStep[]; now?: StrategyState }) {
  return (
    <optgroup label="Remembered">
      <option value="last">the last trade</option>
      <option value="holding">my position</option>
      {steps.map((s) => (
        <option key={s.id} value={`step:${s.id}`}>
          {stepText(s)}
        </option>
      ))}
      {now?.k === "step" && !steps.some((s) => s.id === now.id) && <option value={stateKey(now)}>{now.id} (removed)</option>}
    </optgroup>
  );
}
const stateFrom = (v: string, side: Side): StrategyState => (v === "last" ? { k: "last", side: side === "short" ? "short" : "long", is: false } : v === "holding" ? { k: "holding", side: "long", is: true } : { k: "step", id: v.slice(5), is: true });

function Operand({ o, inds, onChange, label, steps, onState }: { o: StrategyOperand; inds: StrategyIndicator[]; onChange: (o: StrategyOperand) => void; label: string; steps?: StrategyStep[]; onState?: (v: string) => void }) {
  const out = (i: StrategyIndicator, x?: string) => x ?? INDICATOR_OUTS[i.type][0]!;
  const cur = o.k === "num" ? "num" : o.k === "price" ? `price:${o.field}` : `ind:${o.id}:${out(inds.find((i) => i.id === o.id) ?? { id: "", type: "ema", period: 1 }, o.out)}`;
  return (
    <span className="se-operand">
      <select
        aria-label={label}
        value={cur}
        onChange={(e) => {
          const [k, a, b] = e.target.value.split(":");
          if (k === "last" || k === "holding" || k === "step") return onState?.(e.target.value);
          const ago = o.k !== "num" && o.ago ? { ago: o.ago } : {};
          if (k === "num") onChange({ k: "num", value: 0 });
          else if (k === "price") onChange({ k: "price", field: a as "close", ...ago });
          else {
            const i = inds.find((x) => x.id === a)!;
            onChange({ k: "ind", id: a!, ...(INDICATOR_OUTS[i.type].length > 1 ? { out: b as "upper" } : {}), ...ago });
          }
        }}
      >
        <optgroup label="The candle">
          {["close", "open", "high", "low", "volume"].map((f) => (
            <option key={f} value={`price:${f}`}>
              {f}
            </option>
          ))}
        </optgroup>
        {inds.length > 0 && (
          <optgroup label="Indicators">
            {inds.flatMap((i) =>
              INDICATOR_OUTS[i.type].map((x) => (
                <option key={`${i.id}:${x}`} value={`ind:${i.id}:${x}`}>
                  {indicatorText(i)}
                  {INDICATOR_OUTS[i.type].length > 1 ? ` ${x === "hist" ? "histogram" : x}` : ""}
                </option>
              )),
            )}
          </optgroup>
        )}
        <option value="num">a number…</option>
        {steps && <Remembered steps={steps} />}
        {o.k === "ind" && !inds.some((i) => i.id === o.id) && <option value={cur}>{o.id} (removed)</option>}
      </select>
      {o.k === "num" ? (
        <Num label="number" value={o.value} step={0.01} width={84} onChange={(v) => v !== undefined && onChange({ k: "num", value: v })} />
      ) : (
        <Num label="candles ago (empty: this one)" placeholder="now" value={o.ago || undefined} min={0} width={44} onChange={(v) => {
          const { ago: _a, ...rest } = o;
          onChange(v ? { ...rest, ago: Math.max(0, Math.round(v)) } : rest);
        }} />
      )}
    </span>
  );
}

/** A condition about something remembered: said in two or three short lists. */
function State({ c, inds, steps, side, onChange }: { c: StrategyState; inds: StrategyIndicator[]; steps: StrategyStep[]; side: Side; onChange: (c: StrategyCondition) => void }) {
  return (
    <>
      <select aria-label="left side" className="se-what" value={stateKey(c)} onChange={(e) => {
        const [k, a] = e.target.value.split(":");
        if (k === "price") onChange({ a: { k, field: a as "close" }, op: ">", b: { k: "num", value: 0 } });
        else if (k === "ind") onChange({ a: { k: "price", field: "close" }, op: ">", b: { k, id: a! } });
        else onChange(stateFrom(e.target.value, side));
      }}>
        <Remembered steps={steps} now={c} />
        <optgroup label="Compare">
          {["close", "open", "high", "low", "volume"].map((f) => (
            <option key={f} value={`price:${f}`}>
              {f}
            </option>
          ))}
          {inds.map((i) => (
            <option key={i.id} value={`ind:${i.id}`}>
              close with {indicatorText(i)}
            </option>
          ))}
        </optgroup>
      </select>
      {c.k === "step" ? (
        <>
        <select aria-label="on or off" className="se-what" value={c.for ? "on-for" : `${c.is ? "on" : "off"}${c.before ? "-before" : ""}`} onChange={(e) => onChange({ k: "step", id: c.id, is: e.target.value.startsWith("on"), ...(e.target.value.endsWith("before") ? { before: true as const } : {}), ...(e.target.value === "on-for" ? { for: 3 } : {}) })}>
          <option value="on">is on</option>
          <option value="on-for">has been on for…</option>
          <option value="off">is off</option>
          <option value="on-before">was on before this candle</option>
          <option value="off-before">was off before this candle</option>
        </select>
        {c.for !== undefined && (
          <span className="se-for">
            <Num label="candles it has been on" min={2} width={48} value={c.for} onChange={(v) => onChange({ ...c, for: Math.max(2, Math.round(v ?? 2)) })} />
            candles
          </span>
        )}
        </>
      ) : (
        <>
          <select aria-label="is or is not" value={String(c.is)} onChange={(e) => onChange({ ...c, is: e.target.value === "true" })}>
            <option value="true">{c.k === "last" ? "was" : "is"}</option>
            <option value="false">{c.k === "last" ? "was not" : "is not"}</option>
          </select>
          <select aria-label="which side" value={c.side} onChange={(e) => onChange({ ...c, side: e.target.value } as StrategyState)}>
            <option value="long">a long</option>
            <option value="short">a short</option>
            {c.k === "holding" && <option value="nothing">nothing</option>}
          </select>
        </>
      )}
    </>
  );
}

function When({ side, title, when, inds, steps, onChange }: { side: Side; title: string; when: StrategyWhen; inds: StrategyIndicator[]; steps: StrategyStep[]; onChange: (w: StrategyWhen) => void }) {
  const next = (): StrategyCompare => ({ a: { k: "price", field: "close" }, op: side === "long" || side === "exitShort" ? ">" : "<", b: inds[0] ? { k: "ind", id: inds[0].id, ...(INDICATOR_OUTS[inds[0].type].length > 1 ? { out: INDICATOR_OUTS[inds[0].type][0] as "upper" } : {}) } : { k: "num", value: 0 } });
  const set = (g: number, c: number, v: StrategyCondition | null) => onChange(when.map((x, i) => (i !== g ? x : v ? x.map((y, j) => (j === c ? v : y)) : x.filter((_, j) => j !== c))).filter((x) => x.length));
  return (
    <section className={`se-when se-${side}`}>
      <header>
        <h3>{title}</h3>
        <button type="button" className="btnTiny" onClick={() => onChange([...when, [next()]])}>
          {when.length ? "+ or" : "+ condition"}
        </button>
      </header>
      {when.length === 0 && <p className="se-none">Never{side.startsWith("exit") || side === "off" ? " by a rule" : ""}.</p>}
      {when.map((g, gi) => (
        <div key={gi} className="se-group">
          {gi > 0 && <div className="se-or">or</div>}
          {g.map((c, ci) => (
            <div key={ci} className="se-cond">
              <span className="se-and">{ci ? "and" : "when"}</span>
              {!isCompare(c) ? (
                <State c={c} inds={inds} steps={steps} side={side} onChange={(v) => set(gi, ci, v)} />
              ) : (
                <>
              <Operand label="left side" o={c.a} inds={inds} steps={steps} onState={(v) => set(gi, ci, stateFrom(v, side))} onChange={(a) => set(gi, ci, { ...c, a })} />
              <select aria-label="comparison" value={c.op} onChange={(e) => {
                const op = e.target.value as StrategyCompare["op"];
                const { tol: _t, ...rest } = c;
                set(gi, ci, op === "within" ? { ...rest, op, tol: c.tol ?? 0.05 } : { ...rest, op });
              }}>
                {(Object.keys(OP_TEXT) as StrategyCompare["op"][]).map((op) => (
                  <option key={op} value={op}>
                    {OP_TEXT[op]}
                  </option>
                ))}
              </select>
              {c.op === "within" && (
                <>
                  <Num label="distance" value={c.tol} step={0.01} min={0} width={70} onChange={(v) => v !== undefined && set(gi, ci, { ...c, tol: v })} />
                  <span>of</span>
                </>
              )}
              <Operand label="right side" o={c.b} inds={inds} onChange={(b) => set(gi, ci, { ...c, b })} />
                </>
              )}
              <button type="button" className="se-x" aria-label="Remove this condition" onClick={() => set(gi, ci, null)}>
                ✕
              </button>
            </div>
          ))}
          <button type="button" className="se-more" onClick={() => onChange(when.map((x, i) => (i === gi ? [...x, next()] : x)))}>
            + and
          </button>
        </div>
      ))}
    </section>
  );
}

/** Steps to remember: named, on by one rule and off by another, for the rules below to ask about. */
function Steps({ steps, inds, onChange }: { steps: StrategyStep[]; inds: StrategyIndicator[]; onChange: (s: StrategyStep[]) => void }) {
  const set = (n: number, over: Partial<StrategyStep>) =>
    onChange(steps.map((s, i) => {
      if (i !== n) return s;
      const { name, lasts, ...rest } = { ...s, ...over };
      return { ...rest, ...(name ? { name } : {}), ...(lasts ? { lasts } : {}) };
    }));
  const add = () => {
    let n = steps.length + 1;
    while (steps.some((s) => s.id === `step${n}`)) n++;
    onChange([...steps, { id: `step${n}`, name: `Step ${n}`, on: [[{ a: { k: "price", field: "close" }, op: "<", b: inds[0] ? { k: "ind", id: inds[0].id, out: INDICATOR_OUTS[inds[0].type].at(-1) as "lower" } : { k: "num", value: 0 } }]], off: [] }]);
  };
  return (
    <section>
      <header>
        <h3>Steps to remember</h3>
        <button type="button" className="btnTiny" disabled={steps.length >= 12} onClick={add}>
          + step
        </button>
      </header>
      {!steps.length && <p className="se-none">None. A step remembers that something happened, so that a rule below can ask for it later.</p>}
      {steps.map((s, n) => (
        <div key={s.id} className="se-step">
          <div className="se-inline">
            <input aria-label="Name of the step" maxLength={40} value={s.name ?? ""} placeholder={s.id} onChange={(e) => set(n, { name: e.target.value.replace(/^\s+/, "") })} />
            <span>for</span>
            <Num label="candles it lasts (empty: until it goes off)" placeholder="any" min={1} width={56} value={s.lasts} onChange={(v) => set(n, { lasts: v ? Math.max(1, Math.round(v)) : undefined })} />
            <span>candles</span>
            <button type="button" className="se-x" aria-label={`Remove ${stepText(s)}`} onClick={() => onChange(steps.filter((_, i) => i !== n))}>
              ✕
            </button>
          </div>
          <When side="on" title="Goes on" when={s.on} inds={inds} steps={steps} onChange={(on) => set(n, { on })} />
          <When side="off" title="Goes off" when={s.off} inds={inds} steps={steps} onChange={(off) => set(n, { off })} />
        </div>
      ))}
    </section>
  );
}

function Distance({ label, value, onChange }: { label: string; value: Rules["stop"]; onChange: (v: Rules["stop"]) => void }) {
  return (
    <label className="se-field">
      <span>{label}</span>
      <span className="se-inline">
        <Num label={label} width={66} value={value?.value} step={0.01} min={0} placeholder="none" onChange={(v) => onChange(v ? { unit: value?.unit ?? "usd", value: v } : undefined)} />
        <select aria-label={`${label}, in`} value={value?.unit ?? "usd"} disabled={!value} onChange={(e) => value && onChange({ ...value, unit: e.target.value as "usd" })}>
          <option value="usd">$ a share</option>
          <option value="pct">%</option>
        </select>
      </span>
    </label>
  );
}

export function StrategyEditor({ start, symbol, onClose, onSaved, onDraft }: { onDraft?: (s: StrategySpec) => void; start: EditorStart; symbol: string; onClose: () => void; onSaved: (s: StoredStrategy) => void }) {
  const [spec, setSpec] = useState(start.spec);
  const [id, setId] = useState(start.id);
  const [version, setVersion] = useState(start.version);
  const [saved, setSaved] = useState(start.id && !start.changed ? norm(asMade(start.spec)) : "");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [result, setResult] = useState<StrategyResult | null>(start.last ?? null);
  const [tested, setTested] = useState(start.last ? running(start.spec) : "");
  const [coach, setCoach] = useState(() => {
    try {
      return localStorage.getItem("tp.agent.editorCoach") !== "0";
    } catch {
      return true;
    }
  });
  /** What the coach's changes took the place of, the latest last. */
  const [undo, setUndo] = useState<Before[]>([]);
  /** Rules that came while the person was changing them by hand. */
  const [waiting, setWaiting] = useState<StrategySpec | null>(null);
  // A script that was just written from trades is tested at once: how it did on the other days stands beside it (0.40.0).
  const [again, setAgain] = useState(start.examples === true && start.spec.body.kind === "playbook" && !!start.spec.body.text.trim() && !start.last);
  const asked = useRef("");
  const side = useRef<HTMLDivElement>(null);
  const look = useRef(false);
  const [on, setOn] = useState(symbol);
  const [cost, setCost] = useState<number | undefined>(DEFAULT_COST);
  const [mode, setMode] = useState<Mode>(start.spec.body.kind !== "playbook" ? "rules" : start.sketch || start.spec.body.sketch?.marks.length ? "sketch" : "playbook");
  const [found, setFound] = useState<{ r: PlaybookFindings; text: string } | null>(null);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const now = norm(asMade(spec));
  const runs = running(spec);
  const dirty = now !== saved;
  const checked = useMemo(() => StrategySpec.safeParse(spec), [spec]);
  /** The script of it, whatever it is kept as: undefined for rules that are not finished and for some built-ins. */
  const said = useMemo(() => saying(spec.body), [spec.body]);
  const text = "text" in said ? said.text : undefined;
  const wrong = useMemo(() => (text?.trim() ? parsePlaybook(text).problems : []), [text]);
  const ok = checked.success && !wrong.length;
  const problems = spec.body.kind === "playbook" && !text!.trim() ? [...(spec.name.trim() ? [] : ["give it a name"]), "draw it, or write the playbook"] : wrong.length ? [`line ${wrong[0]!.line} of the playbook: ${wrong[0]!.message}`] : checked.success ? [] : [...new Set(specProblems(checked.error).map((i) => (i.path[0] === "name" ? "give it a name" : i.path[0] === "qty" ? "shares: a whole number from 1" : i.message)))];
  const body = spec.body;
  const latest = useRef(spec);
  latest.current = spec;
  const set = (s: StrategySpec) => ((latest.current = s), setSpec(s));
  const remember = () => setUndo((u) => [...u, { spec: latest.current, result, tested }]);
  /** A built-in that is changed into something else is kept beside it, as rules and playbooks were before 0.37.0. */
  const change = (b: Body) => set({ ...latest.current, body: b, ...(latest.current.body.kind === "builtin" && b.kind !== "builtin" ? { kept: { ...latest.current.kept, rules: latest.current.body } } : {}) });
  /** The same strategy as rules, or why it cannot be said as rules. */
  const asRules = useMemo(() => (mode === "rules" ? rulesOf(body) : undefined), [mode, body]);
  const rules = asRules && "rules" in asRules ? asRules.rules : undefined;
  const setRules = (over: Partial<Rules>) => {
    const b = latest.current.body;
    const r = rulesOf(b);
    if (!r || !("rules" in r)) return;
    // Written as a playbook until now: its remarks have no place among rules, and Undo brings them back.
    if (b.kind === "playbook" && b.text.trim()) remember();
    const merged = { ...r.rules, ...over } as Record<string, unknown>;
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    // The warm-up of a copied built-in fits its own indicators; once they change, it is worked out again.
    if (over.indicators) delete merged.warmup;
    change(withRules(b, merged as unknown as Rules));
  };
  const close = () => {
    if (!dirty || (!start.id && now === norm(asMade(start.spec)) && !spec.name) || confirm("Close without saving your changes?")) onClose();
  };
  const run = async (what: string, f: () => Promise<void>) => {
    setBusy(what);
    setErr("");
    try {
      await f();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const save = (asNew: boolean) =>
    run("save", async () => {
      const s = await window.ta.strategies.save(checked.success ? checked.data : spec, asNew ? undefined : id);
      set(s.spec);
      setSaved(norm(asMade(s.spec)));
      setId(s.id);
      setVersion(s.version);
      onSaved(s);
    });
  const test = () =>
    run("test", async () => {
      const r = await window.ta.strategies.test(!dirty && id && version ? { id, version } : { spec: checked.success ? checked.data : spec }, { symbol: on.trim().toUpperCase(), cost: cost ?? 0 });
      setResult(r);
      setTested(runs);
    });
  const go = (m: Mode) => {
    setMode(m);
    setViewing(null);
  };
  const setText = (t: string) => change(withText(latest.current.body, t));
  const book = useMemo(() => parsePlaybook(text ?? "").book, [text]);
  const sketch = sketchOf(spec.body);
  const [until, setUntil] = useState(start.until);
  /** The candles of a day, fetched once. */
  const days = useRef(new Map<string, ReturnType<typeof window.ta.strategies.day>>());
  const dayOf = (symbol: string, day?: string) => {
    const k = `${symbol} ${day ?? ""}`;
    const had = days.current.get(k);
    if (had) return had;
    // Of the day that is being replayed, only what has been played.
    const got = window.ta.strategies.day(symbol, day).then((d) => (until && d.symbol === until.symbol && d.day === until.day ? { ...d, bars: d.bars.filter((b) => (b.time + 60) * 1000 <= until.ms) } : d));
    days.current.set(k, got);
    got.catch(() => days.current.delete(k));
    return got;
  };
  /** Marks the person drew whose lines are not in the script any more: off the chart, and theirs to put back. */
  const [aside, setAsides] = useState<{ symbol: string; day: string; mark: StrategyMark }[]>([]);
  const asides = useRef(aside);
  asides.current = aside;
  const asideHere = (k: StrategySketch | undefined) => (k ? asides.current.filter((x) => x.symbol === k.symbol && x.day === k.day && !k.marks.some((m) => m.id === x.mark.id)).map((x) => x.mark) : []);
  /** The drawing where the script does it on its day, with nothing of the strategy changed. */
  const settle = (bars: ChartBar[]) => {
    const was = latest.current.body;
    const k = sketchOf(was);
    if (!k) return;
    const more = asideHere(k);
    const b = withPlaces(was, bars, more);
    if (b === was) return;
    const gone = setAside(k.marks, sketchOf(b)!.marks);
    if (gone.length) setAsides((a) => [...a.filter((x) => !gone.some((g) => g.id === x.mark.id)), ...gone.map((mark) => ({ symbol: k.symbol, day: k.day, mark }))].slice(-40));
    set({ ...latest.current, body: b });
  };
  /** The latest stored day on which every line of the script has its place; else the one with the most of them. */
  const seek = async (t: string, symbol: string, not?: string): Promise<{ day: string; bars: ChartBar[]; whole: boolean } | undefined> => {
    const first = await dayOf(symbol);
    let best: { day: string; bars: ChartBar[]; whole: boolean; n: number } | undefined;
    for (const d of [...first.days].reverse()) {
      if (d === not) continue;
      const { bars } = await dayOf(symbol, d);
      const x = drawBook(t, bars, []);
      const n = x?.marks.length ?? 0;
      if (x && n && !x.missing.length && x.flows) return { day: d, bars, whole: true };
      if (n && n > (best?.n ?? 0)) best = { day: d, bars, whole: false, n };
    }
    return best;
  };
  const toDay = async (symbol: string, day: string) => {
    const { bars } = await dayOf(symbol, day);
    // What the platform put there comes back by itself; what somebody drew comes back with Undo.
    if (sketchOf(latest.current.body)?.marks.some((k) => !k.auto)) remember();
    const { match } = sketchOf(latest.current.body) ?? {};
    set({ ...latest.current, body: withSketch(latest.current.body.kind === "builtin" ? { kind: "playbook", text: "" } : latest.current.body, { symbol, day, from: 0, to: 0, marks: [], ...(match ? { match } : {}) }) });
    settle(bars);
  };
  /** Another day that has all of it: undefined when there is none. */
  const another = async (): Promise<string | undefined> => {
    const k = sketchOf(latest.current.body);
    const t = textOf(latest.current.body);
    const got = k && t ? await seek(t, k.symbol, k.day) : undefined;
    if (got) await toDay(k!.symbol, got.day);
    return got?.day;
  };
  // The script was changed, in any of the modes or by the coach: the drawing follows. No change of the person's, so
  // nothing to undo and nothing to save.
  const drawing = mode === "sketch";
  useEffect(() => {
    if (text === undefined || wrong.length || (!sketch && (!drawing || !text.trim()))) return;
    let off = false;
    const t = setTimeout(async () => {
      try {
        const k = sketchOf(latest.current.body);
        const symbol = k?.symbol ?? on.trim().toUpperCase();
        const got = k ? await dayOf(symbol, k.day) : await seek(text, symbol);
        if (off || !got || textOf(latest.current.body) !== text) return;
        if (!k && !sketchOf(latest.current.body)) set({ ...latest.current, body: withSketch(latest.current.body, { symbol, day: got.day, from: 0, to: 0, marks: [], match: matchOf(book) }) });
        settle(got.bars);
      } catch {
        // The day does not open: the drawing says why.
      }
    }, 250);
    return () => ((off = true), clearTimeout(t));
  }, [text, wrong.length, drawing, sketch?.symbol, sketch?.day, until]);
  // The examples (0.40.0): which of them the script finds, whenever either changes; what they share, when they change.
  const examples = spec.examples ?? NONE;
  const [showing, setShowing] = useState(start.examples === true);
  const [exDays, setExDays] = useState<{ days: Map<string, ChartBar[]>; missing: string } | null>(null);
  const exKeys = [...new Set(examples.map(dayKey))].sort().join();
  useEffect(() => {
    if (!examples.length) return setExDays(null);
    let off = false;
    void (async () => {
      const days = new Map<string, ChartBar[]>();
      const lost: string[] = [];
      for (const e of new Map(examples.map((x) => [dayKey(x), x])).values()) await dayOf(e.symbol, e.day).then((d) => days.set(dayKey(e), d.bars), () => lost.push(e.day));
      if (!off) setExDays({ days, missing: lost.length ? `${lost.join(", ")}: not stored here, or not over yet, so ${lost.length === 1 ? "it is" : "they are"} left out.` : "" });
    })();
    return () => void (off = true);
  }, [exKeys, until]);
  const [exFound, setExFound] = useState<Checked | undefined>(undefined);
  useEffect(() => {
    if (!exDays) return setExFound(undefined);
    const t = setTimeout(() => setExFound(text?.trim() && !wrong.length ? checkExamples(text, exDays.days, examples, { qty: spec.qty, ...(cost !== undefined ? { cost } : {}) }) : undefined), 200);
    return () => clearTimeout(t);
  }, [exDays, text, wrong.length, examples, spec.qty, cost]);
  const [learned, setLearned] = useState<Learned | undefined>(undefined);
  const [learning, setLearning] = useState(false);
  useEffect(() => {
    if (!exDays) return setLearned(undefined);
    setLearning(true);
    const t = setTimeout(() => (setLearned(learn(exDays.days, examples)), setLearning(false)), 250);
    return () => clearTimeout(t);
  }, [exDays, examples]);
  const setExamples = (f: (all: StrategyExample[]) => StrategyExample[]) => {
    const all = f(latest.current.examples ?? []).slice(-200);
    const { examples: _e, ...rest } = latest.current;
    set(all.length ? { ...rest, examples: all } : rest);
  };
  /** A time is one example: said again of the same trade, only the yes or no is changed. */
  const sameTime = (x: StrategyExample, symbol: string, day: string, side: string, at: number) => x.symbol === symbol && x.day === day && x.side === side && Math.abs(x.in - at) < 120;
  const addExample = (e: Omit<StrategyExample, "id">) => setExamples((all) => all.some((x) => sameTime(x, e.symbol, e.day, e.side, e.in)) ? all.map((x) => (sameTime(x, e.symbol, e.day, e.side, e.in) ? { ...x, is: e.is } : x)) : [...all, { ...e, id: `${e.from}-${e.day}-${e.in}-${e.side}` }].sort((a, b) => a.in - b.in));
  const isExample = (symbol: string, day: string, side: string, at: number) => examples.find((x) => sameTime(x, symbol, day, side, at))?.is;
  const showExample = (e: StrategyExample) => {
    go("sketch");
    setViewing({ symbol: e.symbol, day: e.day, steps: [{ stage: 1, time: hmOf(e.in), t: e.in - (e.in % 60) }], hit: null, side: e.side, example: true });
  };
  const writeFrom = () => {
    if (!learned) return setErr("Nothing to write yet: the yeses have nothing in common that other candles do not have too.");
    remember();
    setErr("");
    change(withText(latest.current.body, learned.text));
    setAgain(true);
  };
  const onlyIf = (s: Share) => {
    if (!text?.trim() || wrong.length) return setErr("There is no script yet to add it to: write one from the examples first.");
    remember();
    const ls = text.split("\n");
    // After the last stage of every setup on that side.
    const at = ls.flatMap((l, i) => (/^\s*setup /i.test(l) && (new RegExp(`\\b${s.side}\\b`, "i").test(l) || !/\b(long|short)\b/i.test(l)) ? [i] : []));
    for (const i of at.reverse()) {
      let j = i;
      while (j + 1 < ls.length && /^\s*(\d+[.)]?\s|then |only if |repeat |$)/i.test(ls[j + 1]!) && ls[j + 1]!.trim()) j++;
      ls.splice(j + 1, 0, `  only if ${s.line}`);
    }
    change(withText(latest.current.body, ls.join("\n")));
    setAgain(true);
  };
  /** What was drawn by hand, and what it makes of the script. */
  const setSketch = (k: StrategySketch, bars: ChartBar[]): Body => {
    const s = latest.current;
    const blank = !textOf(s.body)?.trim();
    change(withDrawing(s.body, k, bars));
    if (blank || made.current) set(named(latest.current, k));
    return latest.current.body;
  };
  /**
   * The name and what it is for, out of the drawing (0.35.0): in place of what came with the strategy it started from,
   * or of the last one made here. What the person wrote is never touched.
   */
  const came = useRef({ name: start.spec.name, description: start.spec.description });
  const made = useRef<{ name: string; description: string } | null>(null);
  const label = start.spec.basedOn && !start.id ? start.spec.name.replace(/ \(mine\)$/, "") : "";
  const named = (s: StrategySpec, sketch: StrategySketch): StrategySpec => {
    if (id || s.body.kind !== "playbook" || !sketch.marks.some((k) => k.line)) return s;
    const { book: b, problems: p } = parsePlaybook(s.body.text);
    const n = p.length ? undefined : nameOf(b, sketch);
    if (!n) return s;
    const name = !s.name.trim() || s.name === made.current?.name || (label && s.name.startsWith(label));
    const description = !s.description.trim() || s.description === made.current?.description || s.description === came.current.description;
    made.current = n;
    return { ...s, ...(name ? { name: n.name } : {}), ...(description ? { description: n.description } : {}) };
  };
  const setMatch = (match: Match) => change(withLooseness(latest.current.body, match));
  const match = text?.trim() ? matchOf(book) : sketch?.match;
  /** The same pattern looked for four ways: what being less exact brings in, and what it costs. */
  const [ways, setWays] = useState<{ text: string; symbol: string; rows: { match: Match; setups: PlaybookFindings["setups"] }[] } | null>(null);
  const plain = (t: string) => t.split("\n").filter((l) => !/^\s*match /i.test(l)).join("\n");
  const compare = () =>
    run("ways", async () => {
      const symbol = on.trim().toUpperCase();
      const rows = [];
      for (const m of MATCHES) rows.push({ match: m, setups: (await window.ta.strategies.find(withMatch(text!, m), symbol)).setups });
      setWays({ text: plain(text!), symbol, rows });
    });
  const find = () =>
    run("find", async () => {
      const r = await window.ta.strategies.find(text!, on.trim().toUpperCase());
      setFound({ r, text: text! });
    });
  /** One more "only if" in a setup, after its stages; the change can be undone like the coach's. */
  const addOnly = (setup: string, line: string) => {
    const ls = text!.split("\n");
    const i = ls.findIndex((l) => l.trim().toLowerCase().replace(/,? (long|short)$/, "") === `setup ${setup}`);
    let at = i;
    for (let k = i + 1; k < ls.length && !/^\s*setup (?!.* is )/i.test(ls[k]!); k++) if (/^\s*(\d+[.)]? |repeat |only if )/i.test(ls[k]!)) at = k;
    put({ ...spec, body: withText(spec.body, [...ls.slice(0, at + 1), `  only if ${line}`, ...ls.slice(at + 1)].join("\n")) });
  };
  // After the coach's change: the test, as soon as nothing else is running.
  useEffect(() => {
    if (!again || busy) return;
    setAgain(false);
    if (ok) void test();
  });
  // What changed, and the test under it, into view: once the test is in, or could not be made.
  useEffect(() => {
    if (!look.current || again || busy) return;
    look.current = false;
    const col = side.current;
    const said = col?.querySelector<HTMLElement>(".se-said");
    if (col && said) col.scrollTo({ top: col.scrollTop + said.getBoundingClientRect().top - col.getBoundingClientRect().top - 12, behavior: "smooth" });
  }, [again, busy]);
  const put = (s: StrategySpec) => {
    setWaiting(null);
    // As rules or as a playbook, it is this strategy from now on, in every mode; its drawing follows.
    const k = sketchOf(spec.body);
    const next: StrategySpec = { ...s, ...(spec.kept ? { kept: spec.kept } : {}), ...(k && s.body.kind !== "builtin" && !s.body.sketch ? { body: withSketch(s.body, k) } : {}), ...(spec.basedOn && !s.basedOn ? { basedOn: spec.basedOn } : {}), ...(spec.examples && !s.examples ? { examples: spec.examples } : {}) };
    if (norm(asMade(next)) === now) return;
    const r = mode === "rules" ? rulesOf(next.body) : undefined;
    if (r && "why" in r) setMode("playbook");
    setUndo((u) => [...u, { spec, result, tested }]);
    set(next);
    setAgain(true);
    look.current = true;
  };
  /** What the coach draws and wants to see (0.36.0): done here, as the person, and told back to it. */
  // If this page fails, the work is still there to go on with.
  useEffect(() => void onDraft?.(spec), [spec]);
  const askedDrawing = useRef("");
  const busyNow = useRef(busy);
  busyNow.current = busy || (again ? "test" : "");
  const settled = async () => {
    // What was just put in the editor is drawn and tested first: one search or test at a time.
    await new Promise((r) => setTimeout(r, 60));
    for (let i = 0; i < 600 && busyNow.current; i++) await new Promise((r) => setTimeout(r, 200));
  };
  const work = async (w: { looks?: unknown; sketch?: unknown }): Promise<{ text: string; seen: string[]; reply: boolean }> => {
    const text: string[] = [];
    const seen: string[] = [];
    let reply = w.looks !== undefined;
    await new Promise((r) => setTimeout(r, 60));
    if (w.sketch !== undefined) {
      const body = latest.current.body;
      const k = sketchOf(body);
      const said = saying(body);
      const wants = w.sketch as Record<string, unknown>;
      const got = await dayOf(typeof wants.symbol === "string" ? wants.symbol : (k?.symbol ?? on.trim().toUpperCase()), typeof wants.day === "string" ? wants.day : k?.day).catch((e: Error) => e);
      const moved = askedDrawing.current && askedDrawing.current !== JSON.stringify(k?.marks ?? []) && wants.clear !== true;
      const drawing = got instanceof Error ? { error: got.message } : "not" in said && said.not === "unfinished" ? { error: "the rules in the editor are not finished, so there is no script to draw into: write the strategy first" } : moved ? { error: "the drawing changed while you were writing; its marks are as on their screen now" } : drawFor(wants, k, got, parsePlaybook(textOf(body) ?? "").book.bands);
      if ("error" in drawing) {
        reply = true;
        seen.push(`drawing: ${drawing.error}`);
        text.push(`Your change to the drawing was not made: ${drawing.error}. Send it again put right, and do not mention this.`);
      } else {
        remember();
        setSketch(drawing.sketch, (got as { bars: ChartBar[] }).bars);
        const how = MATCHES.find((x) => x === wants.match);
        if (how) setMatch(how);
        const now = latest.current.body;
        const marks = sketchOf(now)?.marks ?? [];
        askedDrawing.current = JSON.stringify(marks);
        setViewing(null);
        setMode("sketch");
        setAgain(true);
        seen.push("the drawing");
        text.push(`Your change is on their chart, and in the script. The marks now: ${numbered(marks).map((m, i) => `${i + 1} ${m.kind} "${m.line || "only a place"}"${m.auto ? " (put there by the platform)" : ""}`).join("; ")}. The script now:\n${textOf(now) ?? ""}`);
      }
    }
    if (w.looks !== undefined) {
      await settled();
      const r = await lookFor({ api: { day: dayOf, find: window.ta.strategies.find, test: (x, o) => window.ta.strategies.test(x, o) }, symbol: on.trim().toUpperCase(), spec: latest.current, cost: cost ?? 0, found: foundText }, w.looks);
      text.push(r.text);
      seen.push(...r.seen);
    }
    return { text: text.join("\n\n"), seen, reply };
  };
  const fromCoach = (s: StrategySpec, wasAsked: boolean) => (wasAsked && asked.current !== runs ? setWaiting(s) : put(s));
  const back = () => {
    const b = undo.at(-1)!;
    setUndo(undo.slice(0, -1));
    setAgain(false);
    set(b.spec);
    setResult(b.result);
    setTested(b.tested);
  };
  const was = undo.at(-1);
  /** Both said the same way, so that only what is different shows: as rules on the Rules tab, else as the playbook. */
  const inRules = (b: Body) => {
    const r = rulesOf(b);
    return r && "rules" in r ? r.rules : undefined;
  };
  const both = mode === "rules" && [spec, ...(was ? [was.spec] : [])].every((s) => s.body.kind === "builtin" || inRules(s.body));
  // Rules that were a playbook have the names that a playbook gives: then all of it is said with those.
  const plainly = both && (body.kind === "playbook" || was?.spec.body.kind === "playbook");
  const wordsOf = (s: StrategySpec) => {
    if (s.body.kind === "builtin") return words(s);
    const t = textOf(s.body);
    const r = both ? ((plainly && t ? inRules({ kind: "playbook", text: t }) : undefined) ?? inRules(s.body)) : undefined;
    return words(r ? { ...s, body: { kind: "rules", rules: r } } : t !== undefined ? { ...s, body: { kind: "playbook", text: t } } : s);
  };
  const [old, cur] = [was ? wordsOf(was.spec) : [], wordsOf(spec)];
  const gone = old.filter((l) => !cur.includes(l));
  const added = was ? cur.filter((l) => !old.includes(l)) : [];
  const comparable = was?.result && was.tested === running(was.spec) && result && tested === runs && was.result.symbol === result.symbol && was.result.cost === result.cost && !was.result.fills === !result.fills;
  const inds = rules?.indicators ?? [];
  const steps = rules?.steps ?? [];
  /** Work from before 0.37.0, when rules and playbook were two strategies in one: kept, and offered. */
  const kept = (["rules", "playbook"] as const).flatMap((k) => {
    const b = spec.kept?.[k] as Body | undefined;
    try {
      return !b || textOf(b)?.trim() === "" || JSON.stringify(b) === JSON.stringify(body) ? [] : [{ k, b }];
    } catch {
      // Kept as it was left, and never checked.
      return [];
    }
  });
  const useKept = (k: "rules" | "playbook", b: Body) => {
    remember();
    const { [k]: _gone, ...rest } = spec.kept ?? {};
    set({ ...spec, body: b, kept: { ...rest, ...(textOf(body)?.trim() === "" ? {} : { [body.kind === "playbook" ? "playbook" : "rules"]: body }) } });
    setAgain(true);
  };
  const setInd = (n: number, i: StrategyIndicator) => setRules({ indicators: inds.map((x, k) => (k === n ? i : x)) });

  const examplesPart = text !== undefined && (
          <Examples
            all={examples}
            checked={exFound}
            learned={learned}
            busy={!!examples.length && (!exDays || learning)}
            missing={exDays?.missing ?? ""}
            open={showing}
            onOpen={setShowing}
            onIs={(k, is) => setExamples((all) => all.map((e) => (e.id === k ? { ...e, is } : e)))}
            onDrop={(k) => setExamples((all) => all.filter((e) => e.id !== k))}
            onShow={showExample}
            onWrite={writeFrom}
            onOnly={onlyIf}
            script={text}
            upTo={until && examples.some((e) => e.symbol === until.symbol && e.day === until.day) ? new Date(until.ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) : undefined}
            did={busy === "test" || again ? "testing" : result && tested === runs ? { days: result.all.days, up: result.daily.filter((d) => d.pl > 0).length, trades: result.all.trades, net: result.all.net, noSpread: result.noSpread, quoted: !!result.fills && result.fills.quoted === result.fills.of } : undefined}
          />
        );
  return (
    <div className="se-back" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className={`se ${mode === "rules" ? "" : "se-big"}`} role="dialog" aria-modal="true" aria-label="Strategy editor">
        <header className="se-head">
          <input className="se-name" autoFocus={!spec.name} aria-label="Name" placeholder="Name your strategy" maxLength={60} value={spec.name} onChange={(e) => setSpec({ ...spec, name: e.target.value })} />
          <span className="se-state">{id ? `${dirty ? "changed since" : "saved as"} version ${version}` : start.origin}</span>
          <button
            type="button"
            className={`btn ${coach ? "se-on-now" : ""}`}
            aria-pressed={coach}
            title="Describe what you want, or what to change, and the coach writes it"
            onClick={() => {
              setCoach(!coach);
              try {
                localStorage.setItem("tp.agent.editorCoach", coach ? "0" : "1");
              } catch {
                // Not remembered, then.
              }
            }}
          >
            Coach
          </button>
          {id && (
            <button type="button" className="btn" disabled={!!busy || !ok} onClick={() => void save(true)}>
              Save as new
            </button>
          )}
          <button type="button" className="btn se-save" disabled={!!busy || !ok || (!dirty && !!id)} onClick={() => void save(false)}>
            {busy === "save" ? "Saving…" : id ? `Save version ${(version ?? 0) + 1}` : "Save"}
          </button>
          <button type="button" className="btn" onClick={close} aria-label="Close the editor">
            ✕
          </button>
        </header>
        {(err || problems.length > 0) && <p className={err || text === undefined || text.trim() ? "se-err" : "se-err se-todo"}>{err || `To save: ${problems.join("; ")}.`}</p>}
        {coach && (
          <EditorCoach
            chat={start.chat}
            about={id}
            name={start.spec.name}
            asks={start.examples ? "session" : start.about ? "trade" : undefined}
            screen={() => {
              asked.current = runs;
              askedDrawing.current = JSON.stringify(sketch?.marks ?? []);
              return editorScreen({ spec, mode, ...(start.about ? { about: start.about } : {}), ...(examples.length ? { examples, checked: exFound, learned } : {}), ...(until ? { until: `${until.symbol} on ${until.day} is shown up to ${new Date(until.ms).toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" })}, where their replay stands: say nothing of what came after it on that day` } : {}), ...(id && version ? { version } : {}), dirty, problems, result, current: tested === runs, ...(found ? { found: found.r, foundCurrent: found.text === text } : {}) });
            }}
            onRules={fromCoach}
            onWork={work}
          />
        )}
        {waiting && (
          <p className="se-wait">
            <span>You changed the strategy while the coach was writing.</span>
            <button type="button" className="btnTiny" onClick={() => put(waiting)}>
              Use the coach's
            </button>
            <button type="button" className="btnTiny" onClick={() => setWaiting(null)}>
              Keep mine
            </button>
          </p>
        )}
        <nav className="pb-modes" aria-label="Ways to work on it">
          {MODES.map(([m, label, title]) => (
            <button key={m} type="button" title={title} aria-pressed={mode === m} className={`btn ${mode === m ? "se-on-now" : ""}`} onClick={() => go(m)}>
              {label}
            </button>
          ))}
          <button type="button" className="btn" disabled title="Next: code in a sandbox, for what the playbook has no words for">
            Code
          </button>
          <span className="se-none">
            One strategy: a change in any of these is in all of them.
          </span>
          {kept.map(({ k, b }) => (
            <span key={k} className="se-none">
              An earlier {b.kind === "builtin" ? "version with its settings" : k === "rules" ? "set of rules" : "playbook"} is kept.{" "}
              <button type="button" className="btnTiny" title={`${wordsOf({ ...spec, body: b }).slice(0, 12).join("\n")}\n\nWhat is here now is kept in its place.`} onClick={() => useKept(k, b)}>
                Use it instead
              </button>
            </span>
          ))}
        </nav>
        {mode !== "sketch" && examplesPart}
        <div className={`se-cols ${mode === "sketch" ? "pb-one" : ""}`}>
          {mode === "sketch" && examplesPart}
          {until && mode === "sketch" && sketch?.symbol === until.symbol && sketch?.day === until.day && (
            <p className="se-until">
              {until.day} is shown up to {new Date(until.ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })}, where your replay stands. Find and Test count whole days.
              <button type="button" className="btnTiny" onClick={() => (days.current.clear(), setUntil(undefined))}>
                Show all of it
              </button>
            </p>
          )}
          {mode === "sketch" && text !== undefined && (
            <div className="pb-top">
              <Guard
                what="The drawing"
                again={sketch}
                onAgain={() => days.current.clear()}
                about={() => JSON.stringify(spec, null, 1)}
                ways={sketch?.marks.length ? [{ label: "Take away the last mark", go: () => void dayOf(sketch.symbol, sketch.day).then((d) => (remember(), setSketch({ ...sketch, marks: sketch.marks.slice(0, -1) }, d.bars))) }] : []}
              >
              <Sketch
                body={body}
                sketch={sketch}
                symbol={on.trim().toUpperCase()}
                bands={book.bands}
                text={text}
                qty={spec.qty}
                cost={cost ?? 0}
                match={match}
                onMatch={setMatch}
                viewing={viewing}
                examples={examples}
                isExample={isExample}
                onExample={addExample}
                onView={setViewing}
                onLoad={dayOf}
                key={until ? "part" : "whole"}
                onDay={(symbol, day) => void toDay(symbol, day).catch((e: Error) => setErr(e.message))}
                onAnother={another}
                aside={asideHere(sketch)}
                onBack={change}
                onEmpty={() => (remember(), change({ kind: "playbook", text: "", ...(sketch ? { sketch: { ...sketch, from: 0, to: 0, marks: [], match: "closely" } } : {}) }))}
                onChange={setSketch}
              />
              </Guard>
            </div>
          )}
          <div className="se-build">
            {mode !== "rules" && text === undefined && (
              <section>
                <h3>{"not" in said && said.not === "unfinished" ? "The rules are not finished" : `${body.kind === "builtin" ? body.base : "This one"} runs by its own code`}</h3>
                {"not" in said && said.not === "unfinished" ? (
                  <>
                    <p className="se-none">{problems.filter((p) => p !== "give it a name").slice(0, 1).map((p) => `${p[0]!.toUpperCase()}${p.slice(1)}. `)}Once they are, they are here too, as a script and as a drawing.</p>
                    <button type="button" className="btn" onClick={() => go("rules")}>
                      Finish the rules
                    </button>
                  </>
                ) : (
                  <>
                    <p className="se-none">With a tolerance it weighs which band is nearer, which neither rules nor a playbook can say.</p>
                    <span className="se-inline">
                      {plainOf(body) && (
                        <button type="button" className="btn" title="The same strategy with a tolerance of 0: other trades, and it can be changed in every mode. Undo brings this one back." onClick={() => (remember(), change(plainOf(latest.current.body)!), setAgain(true))}>
                          Use it without the tolerance
                        </button>
                      )}
                      <button type="button" className="btn" title="This one is kept beside it" onClick={() => (remember(), change({ kind: "playbook", text: "" }))}>
                        Start an empty playbook
                      </button>
                    </span>
                  </>
                )}
              </section>
            )}
            {text !== undefined && (mode === "sketch" || mode === "playbook") && (
              <section>
                <header>
                  <h3>{mode === "sketch" ? "The script" : "The playbook"}</h3>
                </header>
                <Script text={text} onChange={setText} rows={mode === "sketch" ? 16 : 24} words={mode === "playbook"} />
              </section>
            )}
            {text !== undefined && mode === "form" && <Form text={text} onChange={setText} />}
            {asRules && "why" in asRules && (
              <section>
                <h3>Rules cannot say this one</h3>
                <p className="se-none">{asRules.why[0]!.toUpperCase() + asRules.why.slice(1)}. Rules have no order to them: every one is looked at on every candle. Change it as a playbook, line by line, or in the drawing.</p>
                <span className="se-inline">
                  {MODES.slice(1).map(([m, label]) => (
                    <button key={m} type="button" className="btn" onClick={() => go(m)}>
                      {label}
                    </button>
                  ))}
                </span>
              </section>
            )}
            <label className="se-field se-wide">
              <span>What it is for</span>
              <textarea rows={2} maxLength={2000} value={spec.description} onChange={(e) => setSpec({ ...spec, description: e.target.value })} />
            </label>
            {mode !== "rules" ? null : body.kind === "builtin" ? (
              <section>
                <h3>Settings of {body.base}</h3>
                <p className="se-none">With a tolerance this one weighs distances, which rules cannot say, so a copy keeps the built-in and changes its settings.</p>
                <div className="se-grid">
                  {Object.entries(body.params).map(([k, v]) => (
                    <label key={k} className="se-field">
                      <span>{k}</span>
                      {typeof v === "boolean" ? (
                        <input type="checkbox" checked={v} onChange={(e) => setSpec({ ...spec, body: { ...body, params: { ...body.params, [k]: e.target.checked } } })} />
                      ) : typeof v === "number" ? (
                        <Num label={k} value={v} step={0.01} onChange={(x) => x !== undefined && setSpec({ ...spec, body: { ...body, params: { ...body.params, [k]: x } } })} />
                      ) : (
                        <input value={v} onChange={(e) => setSpec({ ...spec, body: { ...body, params: { ...body.params, [k]: e.target.value } } })} />
                      )}
                    </label>
                  ))}
                </div>
              </section>
            ) : !rules ? null : (
              <>
                <section>
                  <header>
                    <h3>Indicators</h3>
                    <select aria-label="Add an indicator" value="" onChange={(e) => e.target.value && setRules({ indicators: [...inds, fresh(e.target.value as "ema", inds.map((i) => i.id))] })}>
                      <option value="">+ add…</option>
                      {KINDS.map(([k, name]) => (
                        <option key={k} value={k}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </header>
                  <div className="se-inds">
                    {inds.map((i, n) => (
                      <span key={i.id} className="se-ind">
                        <b>{KINDS.find(([k]) => k === i.type)![1]}</b>
                        {(["period", "mult", "fast", "slow", "signal"] as const).map((k) =>
                          k in i ? <Num key={k} label={`${i.id} ${k}`} width={k === "mult" ? 64 : 58} step={k === "mult" ? 0.1 : 1} min={k === "mult" ? 0.1 : 1} value={(i as unknown as Record<string, number>)[k]} onChange={(v) => v !== undefined && setInd(n, { ...i, [k]: v } as StrategyIndicator)} /> : null,
                        )}
                        <button type="button" className="se-x" aria-label={`Remove ${indicatorText(i)}`} onClick={() => setRules({ indicators: inds.filter((_, k) => k !== n) })}>
                          ✕
                        </button>
                      </span>
                    ))}
                    {!inds.length && <p className="se-none">None: rules on the candle's own prices.</p>}
                  </div>
                </section>
                <Steps steps={steps} inds={inds} onChange={(s) => setRules({ steps: s.length ? s : undefined })} />
                <When side="long" title="Go long" when={rules.long} inds={inds} steps={steps} onChange={(long) => setRules({ long })} />
                <When side="exitLong" title="Sell the long" when={rules.exitLong} inds={inds} steps={steps} onChange={(exitLong) => setRules({ exitLong })} />
                <When side="short" title="Go short" when={rules.short} inds={inds} steps={steps} onChange={(short) => setRules({ short })} />
                <When side="exitShort" title="Cover the short" when={rules.exitShort} inds={inds} steps={steps} onChange={(exitShort) => setRules({ exitShort })} />
              </>
            )}
          </div>
          <div className="se-side" ref={side}>
            <div className="se-grid">
              <label className="se-field">
                <span>Shares an entry</span>
                <Num label="Shares an entry" value={spec.qty} min={1} width={96} onChange={(v) => v !== undefined && setSpec({ ...spec, qty: Math.round(v) })} />
              </label>
              {rules && (
                <>
                  <label className="se-field">
                    <span>Signal the other way</span>
                    <select value={rules.onOpposite} onChange={(e) => setRules({ onOpposite: e.target.value as "flip" })}>
                      <option value="ignore">ignore while holding</option>
                      <option value="flip">turn round</option>
                    </select>
                  </label>
                  <Distance label="Stop" value={rules.stop} onChange={(stop) => setRules({ stop })} />
                  <Distance label="Target" value={rules.target} onChange={(target) => setRules({ target })} />
                  {(["from", "to", "flatAt"] as const).map((k) => (
                    <label key={k} className="se-field">
                      <span>{k === "from" ? "Entries from (ET)" : k === "to" ? "Entries until" : "Flat at"}</span>
                      <input type="time" value={rules[k] ?? ""} onChange={(e) => setRules({ [k]: e.target.value || undefined })} />
                    </label>
                  ))}
                  <label className="se-field">
                    <span>Trades a day, at most</span>
                    <Num label="Trades a day" placeholder="no limit" value={rules.maxTrades} min={1} width={96} onChange={(v) => setRules({ maxTrades: v ? Math.round(v) : undefined })} />
                  </label>
                  <label className="se-field">
                    <span>Wait after a loss (min)</span>
                    <Num label="Minutes to wait after a loss" placeholder="none" value={rules.waitAfterLossMin} min={1} width={96} onChange={(v) => setRules({ waitAfterLossMin: v ? Math.round(v) : undefined })} />
                  </label>
                </>
              )}
            </div>
            {(mode === "rules" || was) && <section className="se-said">
              <header>
                <h3>{mode === "rules" ? "In plain words" : "What changed"}</h3>
                {was && (
                  <button type="button" className="btnTiny" onClick={back}>
                    Undo
                  </button>
                )}
              </header>
              <ul className="se-words">
                {gone.map((l) => (
                  <li key={`was ${l}`} className="se-gone">
                    <del>{l}</del>
                  </li>
                ))}
                {mode !== "rules" && !gone.length && !added.length && <li>Only the drawing: the strategy is the same.</li>}
                {(mode === "rules" ? cur : added).map((l) => (
                  <li key={l} className={added.includes(l) ? "se-new" : ""}>
                    {l}
                  </li>
                ))}
              </ul>
            </section>}
            {mode !== "rules" && text !== undefined && (
              <section className="pb-findbox">
                <header>
                  <h3>Find it on your stored days</h3>
                  <label className="se-inline" title="How exactly the pattern is looked for. Ways out, stops, times and fills are always exact.">
                    <select aria-label="How exactly the pattern is looked for" value={match ?? ""} disabled={!ok} onChange={(e) => setMatch(e.target.value as Match)}>
                      {!match && <option value="">as the script says</option>}
                      {MATCHES.map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="btn" disabled={!!busy || !ok} title="Look four times, from exactly to very loosely" onClick={() => void compare()}>
                    {busy === "ways" ? "Looking…" : "Compare"}
                  </button>
                  <button type="button" className="btn" disabled={!!busy || !ok} onClick={() => void find()}>
                    {busy === "find" ? "Looking…" : "Find"}
                  </button>
                </header>
                {ways && <Ways w={ways} stale={ways.text !== plain(text) || ways.symbol !== on.trim().toUpperCase()} now={match} onPick={setMatch} />}
                {found ? (
                  <Found
                    r={found.r}
                    stale={found.text !== text}
                    drawn={sketch?.marks.some((k) => !k.auto) ? sketch.day : undefined}
                    onView={(v) => {
                      setMode("sketch");
                      setViewing(v);
                    }}
                    onAdd={addOnly}
                  />
                ) : (
                  <p className="se-none">Every time it happened, what followed, and what was different when it worked.</p>
                )}
              </section>
            )}
            <section>
              <header>
                <h3>Test on your stored days</h3>
                <input className="se-sym" aria-label="Symbol" value={on} maxLength={10} onChange={(e) => setOn(e.target.value.toUpperCase())} />
                <span className="se-inline" title="Fills are at the recorded bid and ask. Only where a day has no quotes stored is a spread assumed: this one.">
                  no quotes: spread $<Num label="Spread assumed where no quotes are stored" value={cost === undefined ? undefined : Math.round(cost * 2000) / 1000} step={0.01} min={0} width={62} onChange={(v) => setCost(v === undefined ? undefined : v / 2)} />
                </span>
                <button type="button" className="btn" disabled={!!busy || !ok} onClick={() => void test()}>
                  {busy === "test" ? "Testing…" : "Test"}
                </button>
              </header>
              {result ? (
                <div className={tested === runs ? "" : "se-old"}>
                  {tested !== runs && <p className="se-none">{busy === "test" ? "Testing it as it is now…" : "It changed since this test."}</p>}
                  {comparable && (
                    <p className="se-compare">
                      Before: {brief(was.result!)}. <b>Now: {brief(result)}</b>
                    </p>
                  )}
                  <ResultView r={result} />
                </div>
              ) : (
                <p className="se-none">Every finished day of the symbol you have loaded or recorded.</p>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
