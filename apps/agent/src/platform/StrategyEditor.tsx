/**
 * The strategy editor (0.28.0, ADR-0029): a strategy as rules, built from lists, read back in plain words as it is
 * changed, tested on the person's own stored days, and saved in their own cell. It starts empty, from a copy of a
 * built-in, from one of theirs, or from what the coach drafted; nothing is saved until they press Save.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { INDICATOR_OUTS, type StoredStrategy, type StrategyCondition, type StrategyIndicator, type StrategyOperand, type StrategyResult, type StrategyRules, StrategySpec, type StrategyWhen } from "@tp/contracts";
import { describeSpec, indicatorText, OP_TEXT } from "../../packages/strategies/src/describe";
import { ResultView } from "./ResultView";
import "./editor.css";

export interface EditorStart {
  spec: StrategySpec;
  /** One of the person's own, to be changed: saving makes its next version. */
  id?: string;
  version?: number;
  /** What it started as, in words. */
  origin: string;
}
type Rules = StrategyRules;
type Side = "long" | "short" | "exitLong" | "exitShort";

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

function Operand({ o, inds, onChange, label }: { o: StrategyOperand; inds: StrategyIndicator[]; onChange: (o: StrategyOperand) => void; label: string }) {
  const out = (i: StrategyIndicator, x?: string) => x ?? INDICATOR_OUTS[i.type][0]!;
  const cur = o.k === "num" ? "num" : o.k === "price" ? `price:${o.field}` : `ind:${o.id}:${out(inds.find((i) => i.id === o.id) ?? { id: "", type: "ema", period: 1 }, o.out)}`;
  return (
    <span className="se-operand">
      <select
        aria-label={label}
        value={cur}
        onChange={(e) => {
          const [k, a, b] = e.target.value.split(":");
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
        {o.k === "ind" && !inds.some((i) => i.id === o.id) && <option value={cur}>{o.id} (removed)</option>}
      </select>
      {o.k === "num" ? (
        <Num label="number" value={o.value} step={0.01} width={84} onChange={(v) => v !== undefined && onChange({ k: "num", value: v })} />
      ) : (
        <Num label="candles ago (empty: this one)" placeholder="now" value={o.ago || undefined} min={0} width={50} onChange={(v) => {
          const { ago: _a, ...rest } = o;
          onChange(v ? { ...rest, ago: Math.max(0, Math.round(v)) } : rest);
        }} />
      )}
    </span>
  );
}

function When({ side, title, when, inds, onChange }: { side: Side; title: string; when: StrategyWhen; inds: StrategyIndicator[]; onChange: (w: StrategyWhen) => void }) {
  const next = (): StrategyCondition => ({ a: { k: "price", field: "close" }, op: side === "long" || side === "exitShort" ? ">" : "<", b: inds[0] ? { k: "ind", id: inds[0].id, ...(INDICATOR_OUTS[inds[0].type].length > 1 ? { out: INDICATOR_OUTS[inds[0].type][0] as "upper" } : {}) } : { k: "num", value: 0 } });
  const set = (g: number, c: number, v: StrategyCondition | null) => onChange(when.map((x, i) => (i !== g ? x : v ? x.map((y, j) => (j === c ? v : y)) : x.filter((_, j) => j !== c))).filter((x) => x.length));
  return (
    <section className={`se-when se-${side}`}>
      <header>
        <h3>{title}</h3>
        <button type="button" className="btnTiny" onClick={() => onChange([...when, [next()]])}>
          {when.length ? "+ or" : "+ condition"}
        </button>
      </header>
      {when.length === 0 && <p className="se-none">Never{side.startsWith("exit") ? " by a rule" : ""}.</p>}
      {when.map((g, gi) => (
        <div key={gi} className="se-group">
          {gi > 0 && <div className="se-or">or</div>}
          {g.map((c, ci) => (
            <div key={ci} className="se-cond">
              <span className="se-and">{ci ? "and" : "when"}</span>
              <Operand label="left side" o={c.a} inds={inds} onChange={(a) => set(gi, ci, { ...c, a })} />
              <select aria-label="comparison" value={c.op} onChange={(e) => {
                const op = e.target.value as StrategyCondition["op"];
                const { tol: _t, ...rest } = c;
                set(gi, ci, op === "within" ? { ...rest, op, tol: c.tol ?? 0.05 } : { ...rest, op });
              }}>
                {(Object.keys(OP_TEXT) as StrategyCondition["op"][]).map((op) => (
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

function Distance({ label, value, onChange }: { label: string; value: Rules["stop"]; onChange: (v: Rules["stop"]) => void }) {
  return (
    <label className="se-field">
      <span>{label}</span>
      <span className="se-inline">
        <Num label={label} value={value?.value} step={0.01} min={0} placeholder="none" onChange={(v) => onChange(v ? { unit: value?.unit ?? "usd", value: v } : undefined)} />
        <select aria-label={`${label}, in`} value={value?.unit ?? "usd"} disabled={!value} onChange={(e) => value && onChange({ ...value, unit: e.target.value as "usd" })}>
          <option value="usd">$ a share</option>
          <option value="pct">%</option>
        </select>
      </span>
    </label>
  );
}

export function StrategyEditor({ start, symbol, onClose, onSaved }: { start: EditorStart; symbol: string; onClose: () => void; onSaved: (s: StoredStrategy) => void }) {
  const [spec, setSpec] = useState(start.spec);
  const [id, setId] = useState(start.id);
  const [version, setVersion] = useState(start.version);
  const [saved, setSaved] = useState(start.id ? JSON.stringify(start.spec) : "");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [result, setResult] = useState<StrategyResult | null>(null);
  const [tested, setTested] = useState("");
  const [on, setOn] = useState(symbol);
  const [cost, setCost] = useState<number | undefined>(0.01);
  const now = JSON.stringify(spec);
  const dirty = now !== saved;
  const checked = useMemo(() => StrategySpec.safeParse(spec), [spec]);
  const problems = checked.success ? [] : [...new Set(checked.error.issues.map((i) => (i.path[0] === "name" ? "give it a name" : i.path[0] === "qty" ? "shares: a whole number from 1" : i.message)))];
  const body = spec.body;
  const rules = body.kind === "rules" ? body.rules : undefined;
  const setRules = (over: Partial<Rules>) =>
    setSpec((s) => {
      if (s.body.kind !== "rules") return s;
      const merged = { ...s.body.rules, ...over } as Record<string, unknown>;
      for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
      // The warm-up of a copied built-in fits its own indicators; once they change, it is worked out again.
      if (over.indicators) delete merged.warmup;
      return { ...s, body: { kind: "rules", rules: merged as unknown as Rules } };
    });
  const close = () => {
    if (!dirty || (!start.id && now === JSON.stringify(start.spec) && !spec.name) || confirm("Close without saving your changes?")) onClose();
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
      setSpec(s.spec);
      setSaved(JSON.stringify(s.spec));
      setId(s.id);
      setVersion(s.version);
      onSaved(s);
    });
  const test = () =>
    run("test", async () => {
      const r = await window.ta.strategies.test(!dirty && id && version ? { id, version } : { spec: checked.success ? checked.data : spec }, { symbol: on.trim().toUpperCase(), cost: cost ?? 0 });
      setResult(r);
      setTested(now);
    });
  const inds = rules?.indicators ?? [];
  const setInd = (n: number, i: StrategyIndicator) => setRules({ indicators: inds.map((x, k) => (k === n ? i : x)) });

  return (
    <div className="se-back" onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="se" role="dialog" aria-modal="true" aria-label="Strategy editor">
        <header className="se-head">
          <input className="se-name" autoFocus={!spec.name} aria-label="Name" placeholder="Name your strategy" maxLength={60} value={spec.name} onChange={(e) => setSpec({ ...spec, name: e.target.value })} />
          <span className="se-state">{id ? `${dirty ? "changed since" : "saved as"} version ${version}` : start.origin}</span>
          {id && (
            <button type="button" className="btn" disabled={!!busy || !checked.success} onClick={() => void save(true)}>
              Save as new
            </button>
          )}
          <button type="button" className="btn se-save" disabled={!!busy || !checked.success || (!dirty && !!id)} onClick={() => void save(false)}>
            {busy === "save" ? "Saving…" : id ? `Save version ${(version ?? 0) + 1}` : "Save"}
          </button>
          <button type="button" className="btn" onClick={close} aria-label="Close the editor">
            ✕
          </button>
        </header>
        {(err || problems.length > 0) && <p className="se-err">{err || `To save: ${problems.join("; ")}.`}</p>}
        <div className="se-cols">
          <div className="se-build">
            <label className="se-field se-wide">
              <span>What it is for</span>
              <textarea rows={2} maxLength={2000} value={spec.description} onChange={(e) => setSpec({ ...spec, description: e.target.value })} />
            </label>
            {body.kind === "builtin" ? (
              <section>
                <h3>Settings of {body.base}</h3>
                <p className="se-none">This one has steps that rules cannot say yet, so a copy keeps the built-in and changes its settings.</p>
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
            ) : (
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
                <When side="long" title="Go long" when={rules!.long} inds={inds} onChange={(long) => setRules({ long })} />
                <When side="exitLong" title="Sell the long" when={rules!.exitLong} inds={inds} onChange={(exitLong) => setRules({ exitLong })} />
                <When side="short" title="Go short" when={rules!.short} inds={inds} onChange={(short) => setRules({ short })} />
                <When side="exitShort" title="Cover the short" when={rules!.exitShort} inds={inds} onChange={(exitShort) => setRules({ exitShort })} />
              </>
            )}
          </div>
          <div className="se-side">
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
            <section>
              <h3>In plain words</h3>
              <ul className="se-words">
                {describeSpec(spec).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </section>
            <section>
              <header>
                <h3>Test on your stored days</h3>
                <input className="se-sym" aria-label="Symbol" value={on} maxLength={10} onChange={(e) => setOn(e.target.value.toUpperCase())} />
                <span className="se-inline">
                  $<Num label="Cost a share, each way" value={cost} step={0.005} min={0} width={70} onChange={setCost} /> a share
                </span>
                <button type="button" className="btn" disabled={!!busy || !checked.success} onClick={() => void test()}>
                  {busy === "test" ? "Testing…" : "Test"}
                </button>
              </header>
              {result ? (
                <div className={tested === now ? "" : "se-old"}>
                  {tested !== now && <p className="se-none">You changed it since this test.</p>}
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
