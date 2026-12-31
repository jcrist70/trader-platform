/**
 * The playbook as a form (0.33.0): every line of the text is a row with lists to choose from. A row changes its own line
 * and no other, so remarks and what the form has no lists for stay as they are written.
 */
import { EVENTS, eventText } from "../../../packages/strategies/src/playbook/events.js";
import { renumber, atomText, type Atom, condition, condText, type Cond, type Level, levelText, lineKind, type LineKind } from "../../../packages/strategies/src/playbook/lang.js";

const LEVELS: [string, Level][] = [
  ["upper band", { k: "upper" }], ["middle", { k: "middle" }], ["lower band", { k: "lower" }], ["ema 9", { k: "ema", n: 9 }], ["ema 20", { k: "ema", n: 20 }], ["ema 100", { k: "ema", n: 100 }], ["vwap", { k: "vwap" }],
  ["high of day", { k: "dayhigh" }], ["low of day", { k: "daylow" }], ["premarket high", { k: "prehigh" }], ["premarket low", { k: "prelow" }], ["opening 15 high", { k: "orhigh", n: 15 }], ["opening 15 low", { k: "orlow", n: 15 }], ["opening price", { k: "sopen" }], ["swing high", { k: "swinghigh" }], ["swing low", { k: "swinglow" }], ["round number", { k: "round" }], ["pullback high", { k: "pullhigh" }], ["pullback low", { k: "pulllow" }], ["pattern high", { k: "pathigh" }], ["pattern low", { k: "patlow" }],
];
const SERIES: [string, Level][] = [["close", { k: "close" }], ["high", { k: "high" }], ["low", { k: "low" }], ["rsi 14", { k: "rsi", n: 14 }], ["macd", { k: "macd" }], ...LEVELS.slice(0, 9)];
const mid: Level = { k: "middle" };
const atr = (v: number) => ({ v, unit: "atr" as const });
const MAKE: [string, string, () => Atom][] = [
  ["touch", "touches", () => ({ w: "touch", at: { k: "upper" } })],
  ["near", "comes near", () => ({ w: "near", at: mid, by: atr(0.3) })],
  ["bounce", "bounces at", () => ({ w: "bounce", at: mid, by: atr(0.3), from: "above" })],
  ["turn", "turns at", () => ({ w: "turn", at: mid, from: "below" })],
  ["walk", "walks", () => ({ w: "walk", at: { k: "upper" }, n: 3 })],
  ["hold", "holds", () => ({ w: "hold", side: "above", at: { k: "ema", n: 9 }, n: 3 })],
  ["stay", "holds at", () => ({ w: "stay", at: mid, n: 5, by: atr(0.5) })],
  ["drift", "drifts, slowly", () => ({ w: "drift", up: false, n: 8 })],
  ["retrace", "gives back part of the move", () => ({ w: "retrace", up: true, min: 50 })],
  ["retest", "retests", () => ({ w: "retest", at: { k: "vwap" }, from: "above" })],
  ["reclaim", "reclaims or loses", () => ({ w: "reclaim", at: { k: "vwap" }, up: true })],
  ["fail", "fails to break", () => ({ w: "fail", at: { k: "dayhigh" }, up: true })],
  ["row", "candles in a row", () => ({ w: "row", up: true, n: 3 })],
  ["event", "a thing by its name", () => ({ w: "event", id: "hammer", up: true })],
  ["plateau", "goes flat", () => ({ w: "plateau", n: 6, by: atr(1) })],
  ["move", "rises or falls", () => ({ w: "move", up: true, by: atr(2), n: 10 })],
  ["extreme", "new high or low", () => ({ w: "extreme", high: true, n: 20 })],
  ["compare", "compare", () => ({ w: "compare", a: { k: "close" }, op: "<", b: { k: "ema", n: 9 } })],
  ["normal", "against normal", () => ({ w: "compare", a: { k: "volume" }, op: ">", b: { k: "num", n: 1.5 }, normal: true })],
  ["trend", "is rising or falling", () => ({ w: "trend", a: { k: "ema", n: 20 }, up: true, n: 5 })],
  ["candle", "candle colour", () => ({ w: "candle", up: false })],
  ["last", "last trade", () => ({ w: "last", side: "long", is: false })],
  ["held", "held for", () => ({ w: "held", n: 20 })],
  ["holding", "is holding", () => ({ w: "holding", side: "nothing", is: true })],
  ["lasting", "so many candles in a row", () => ({ w: "lasting", a: { w: "touch", at: { k: "upper" } }, n: 4 })],
  ["apart", "is within so much of", () => ({ w: "apart", a: { k: "close" }, b: { k: "upper" }, tol: 0.05 })],
];
const kindOf = (a: Atom) => (a.w === "compare" && a.normal ? "normal" : a.w);
const plain = (l: Level) => !l.add && !l.change;

function Pick({ label, value, from, onChange }: { label: string; value: Level; from: [string, Level][]; onChange: (l: Level) => void }) {
  const now = levelText(value);
  return (
    <select aria-label={label} value={now} onChange={(e) => onChange(from.find(([n]) => n === e.target.value)![1])}>
      {!from.some(([n]) => n === now) && <option value={now}>{now}</option>}
      {from.map(([n]) => (
        <option key={n}>{n}</option>
      ))}
    </select>
  );
}
function Count({ label, value, min = 1, step = 1, onChange }: { label: string; value: number; min?: number; step?: number; onChange: (n: number) => void }) {
  return <input type="number" aria-label={label} min={min} step={step} value={value} onChange={(e) => Number(e.target.value) >= min && onChange(Number(e.target.value))} />;
}
const Choice = <T extends string>({ label, value, of, onChange }: { label: string; value: T; of: [T, string][]; onChange: (v: T) => void }) => (
  <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
    {of.map(([v, t]) => (
      <option key={v} value={v}>
        {t}
      </option>
    ))}
  </select>
);

function AtomRow({ a, onChange }: { a: Atom; onChange: (a: Atom) => void }) {
  const candles = "n" in a && a.w !== "past" ? <Count label="candles" value={(a as { n: number }).n} onChange={(n) => onChange({ ...a, n: Math.round(n) } as Atom)} /> : null;
  const by = "by" in a ? (
    <>
      <span>within</span>
      <Count label="how close" min={0} step={0.1} value={a.by.v} onChange={(v) => onChange({ ...a, by: { ...a.by, v } } as Atom)} />
      <Choice label="unit" value={a.by.unit} of={[["atr", "ATR"], ["usd", "$"]]} onChange={(unit) => onChange({ ...a, by: { ...a.by, unit } } as Atom)} />
    </>
  ) : null;
  if (a.w === "lasting")
    return (
      <>
        <AtomRow a={a.a} onChange={(x) => onChange(["touch", "compare", "apart", "candle"].includes(x.w) && !(x.w === "compare" && x.normal) ? { ...a, a: x } : x)} />
        <span>for</span>
        <Count label="candles in a row" value={a.n} onChange={(n) => onChange(n < 2 ? a.a : { ...a, n: Math.round(n) })} />
        <span>candles in a row</span>
      </>
    );
  const known = MAKE.some(([k]) => k === kindOf(a));
  if (!known || (a.w === "compare" && (a.a.k === "time" || !plain(a.a) || !plain(a.b) || (a.b.k === "atr" && !a.normal)))) return <span className="pb-as-text">{atomText(a)}</span>;
  return (
    <>
      <select aria-label="What happens" value={kindOf(a)} onChange={(e) => onChange(MAKE.find(([k]) => k === e.target.value)![2]())}>
        {MAKE.map(([k, label]) => (
          <option key={k} value={k}>
            {label}
          </option>
        ))}
      </select>
      {a.w === "hold" && <Choice label="side" value={a.side} of={[["above", "above"], ["below", "below"]]} onChange={(side) => onChange({ ...a, side })} />}
      {"at" in a && <Pick label="which line" value={a.at} from={LEVELS} onChange={(at) => onChange({ ...a, at } as Atom)} />}
      {a.w === "event" && (
        <select aria-label="Which" value={eventText(a.id, a.up)} onChange={(e) => {
          const x = EVENTS.find((k) => k.up === e.target.value || k.down === e.target.value)!;
          onChange({ ...a, id: x.id, up: x.up === e.target.value });
        }}>
          {[...new Set(EVENTS.map((x) => x.group))].map((g) => (
            <optgroup key={g} label={g}>
              {EVENTS.filter((x) => x.group === g).flatMap((x) => (x.down ? [x.up, x.down] : [x.up])).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
      {a.w === "drift" && <Choice label="direction" value={a.up ? "up" : "down"} of={[["up", "up"], ["down", "down"]]} onChange={(v) => onChange({ ...a, up: v === "up" })} />}
      {a.w === "row" && <Choice label="colour" value={a.up ? "green" : "red"} of={[["green", "green"], ["red", "red"]]} onChange={(v) => onChange({ ...a, up: v === "green" })} />}
      {a.w === "reclaim" && <Choice label="which way" value={a.up ? "up" : "down"} of={[["up", "reclaims it"], ["down", "loses it"]]} onChange={(v) => onChange({ ...a, up: v === "up" })} />}
      {a.w === "fail" && <Choice label="which way" value={a.up ? "up" : "down"} of={[["up", "above it"], ["down", "below it"]]} onChange={(v) => onChange({ ...a, up: v === "up" })} />}
      {a.w === "retrace" && (
        <>
          <Choice label="of what" value={a.up ? "up" : "down"} of={[["up", "of a rise"], ["down", "of a fall"]]} onChange={(v) => onChange({ ...a, up: v === "up" })} />
          <Count label="at least, percent" value={a.min} step={5} onChange={(min) => onChange({ ...a, min: Math.round(min) })} />
          <span>% or more</span>
        </>
      )}
      {(a.w === "bounce" || a.w === "turn" || a.w === "retest") && <Choice label="from" value={a.from ?? "above"} of={[["above", "from above"], ["below", "from below"]]} onChange={(from) => onChange({ ...a, from })} />}
      {a.w === "move" && <Choice label="direction" value={a.up ? "up" : "down"} of={[["up", "rises"], ["down", "falls"]]} onChange={(v) => onChange({ ...a, up: v === "up" })} />}
      {a.w === "extreme" && <Choice label="high or low" value={a.high ? "high" : "low"} of={[["high", "new high of"], ["low", "new low of"]]} onChange={(v) => onChange({ ...a, high: v === "high" })} />}
      {a.w === "candle" && <Choice label="colour" value={a.up ? "green" : "red"} of={[["green", "green"], ["red", "red"]]} onChange={(v) => onChange({ ...a, up: v === "green" })} />}
      {a.w === "held" && (
        <>
          <Count label="candles held" value={a.n} onChange={(n) => onChange({ ...a, n: Math.max(1, Math.round(n)) })} />
          <span>candles (a way out)</span>
        </>
      )}
      {a.w === "holding" && (
        <>
          <Choice label="is or is not" value={a.is ? "is" : "not"} of={[["is", "is holding"], ["not", "is not holding"]]} onChange={(v) => onChange({ ...a, is: v === "is" })} />
          <Choice label="side" value={a.side} of={[["nothing", "nothing"], ["long", "a long"], ["short", "a short"]]} onChange={(side) => onChange({ ...a, side })} />
        </>
      )}
      {a.w === "apart" && plain(a.a) && plain(a.b) && (
        <>
          <Pick label="what" value={a.a} from={SERIES} onChange={(x) => onChange({ ...a, a: x })} />
          <span>within $</span>
          <Count label="how close, in dollars" min={0} step={0.01} value={a.tol} onChange={(tol) => onChange({ ...a, tol })} />
          <span>of</span>
          <Pick label="which line" value={a.b} from={LEVELS} onChange={(b) => onChange({ ...a, b })} />
        </>
      )}
      {a.w === "last" && (
        <>
          <Choice label="was or was not" value={a.is ? "was" : "not"} of={[["was", "was"], ["not", "was not"]]} onChange={(v) => onChange({ ...a, is: v === "was" })} />
          <Choice label="side" value={a.side} of={[["long", "a long"], ["short", "a short"]]} onChange={(side) => onChange({ ...a, side })} />
        </>
      )}
      {a.w === "trend" && (
        <>
          <Pick label="what" value={a.a} from={SERIES} onChange={(x) => onChange({ ...a, a: x })} />
          <Choice label="direction" value={a.up ? "up" : "down"} of={[["up", "rising"], ["down", "falling"]]} onChange={(v) => onChange({ ...a, up: v === "up" })} />
        </>
      )}
      {a.w === "compare" && (
        <>
          <Pick label="what" value={a.a} from={a.normal ? [["volume", { k: "volume" }], ["band width", { k: "width" }], ["atr", { k: "atr" }]] : SERIES} onChange={(x) => onChange({ ...a, a: x })} />
          <Choice label="comparison" value={a.op} of={a.normal ? [[">", "above"], ["<", "below"]] : [[">", "above"], [">=", "at or above"], ["<", "below"], ["<=", "at or below"], ["crossesAbove", "crosses above"], ["crossesBelow", "crosses below"]]} onChange={(op) => onChange({ ...a, op })} />
          {a.normal || a.b.k === "num" ? <input type="number" step="any" aria-label={a.normal ? "times normal" : "number"} value={a.b.n} onChange={(e) => e.target.value !== "" && onChange({ ...a, b: { k: "num", n: Number(e.target.value) } })} /> : <Pick label="which line" value={a.b} from={LEVELS} onChange={(b) => onChange({ ...a, b })} />}
          {a.normal ? <span>× normal</span> : <button type="button" className="se-more pb-num-or" onClick={() => onChange({ ...a, b: a.b.k === "num" ? { k: "ema", n: 9 } : { k: "num", n: a.a.k === "rsi" ? 50 : 0 } })}>{a.b.k === "num" ? "a line" : "a number"}</button>}
        </>
      )}
      {candles && (
        <>
          {a.w === "walk" || a.w === "hold" || a.w === "stay" || a.w === "drift" || a.w === "plateau" || a.w === "trend" ? <span>for</span> : a.w === "move" ? <span>in</span> : null}
          {candles}
          <span>candles</span>
        </>
      )}
      {by}
    </>
  );
}

const TITLES: Partial<Record<LineKind, string>> = { bands: "Bands", match: "Look for it", entries: "Entries", flat: "Flat at", most: "At most", wait: "Wait", turn: "Turn round", mirrored: "And the other way round", stop: "Stop", target: "Target", repeat: "Repeat stages", remember: "Remember", warm: "Warm up" };
const COND: Partial<Record<LineKind, string>> = { over: "Start over if", back: "Back to", only: "Only if", exit: "Out if", expect: "Expect" };
/** Lines that take a condition: what stands before it and after it in the text. */
function split(kind: LineKind, s: string): { head: string; cond: string; tail: string } {
  if (kind === "stage" || kind === "expect") {
    const m = /^((?:(?:exactly|closely|loosely|very loosely) )?)(.*?)((?:,? within \d+ candles?)?)$/.exec(s)!;
    return { head: m[1]!, cond: m[2]!, tail: m[3]! };
  }
  if (kind === "back") {
    const m = /^(\d+ if )(.+)$/.exec(s);
    return m ? { head: m[1]!, cond: m[2]!, tail: "" } : { head: "", cond: s, tail: "" };
  }
  if (kind === "over") {
    const m = /^(.*?)((?:,? before stage \d+)?)$/.exec(s)!;
    return { head: "", cond: m[1]!, tail: m[2]! };
  }
  return { head: "", cond: s, tail: "" };
}
const START: Record<string, string> = { over: "start over if ", back: "back to ", only: "only if ", exit: "exit if ", expect: "expect " };

export function Form({ text, onChange }: { text: string; onChange: (t: string) => void }) {
  const lines = text.split("\n");
  const kinds = lines.map((l): LineKind | "bad" => {
    try {
      return lineKind(l)[0];
    } catch {
      return "bad";
    }
  });
  const put = (i: number, l: string | null) => onChange(renumber((l === null ? lines.filter((_x, k) => k !== i) : lines.map((x, k) => (k === i ? l : x))).join("\n")));
  const swap = (i: number, by: number) => {
    let j = i + by;
    while (kinds[j] && kinds[j] !== "stage" && kinds[j] !== "setup") j += by;
    if (kinds[j] !== "stage") return;
    const next = [...lines];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(renumber(next.join("\n")));
  };
  /** After the last line of its kind in this setup, or after its stages. */
  const add = (setup: number, l: string, stage: boolean) => {
    let end = setup;
    while (end + 1 < lines.length && kinds[end + 1] !== "setup") end++;
    while (end > setup && kinds[end] === "blank") end--;
    let at = end;
    if (stage) {
      at = setup;
      for (let k = setup + 1; k <= end; k++) if (kinds[k] === "stage" || kinds[k] === "repeat") at = k;
    }
    onChange(renumber([...lines.slice(0, at + 1), `  ${l}`, ...lines.slice(at + 1)].join("\n")));
  };
  let setup = -1;
  const setups = kinds.map((k, i) => (k === "setup" ? i : -1)).filter((i) => i >= 0);
  if (!setups.length) return <p className="se-none">There is no setup yet. Start from one in Playbook, or draw one in Sketch.</p>;
  return (
    <section className="pb-form">
      {lines.map((raw, i) => {
        const kind = kinds[i]!;
        if (kind === "blank") return null;
        const [lead] = /^\s*/.exec(raw)!;
        const note = /#.*$/.exec(raw)?.[0] ?? "";
        const tail = note ? ` ${note}` : "";
        const remove = (
          <button type="button" className="se-x" aria-label={`Remove line ${i + 1}`} onClick={() => put(i, null)}>
            ✕
          </button>
        );
        const asText = (title: string) => (
          <div key={i} className="pb-frow">
            <span className="pb-flabel">{title}</span>
            <input className="pb-ftext" aria-label={`Line ${i + 1}`} value={raw.trim()} onChange={(e) => put(i, `${lead}${e.target.value}`)} />
            {remove}
          </div>
        );
        if (kind === "bad") return asText("Not understood");
        const s = lineKind(raw)[1];
        if (kind === "setup") {
          setup = i;
          const here = i;
          const m = /^(.*?),? ?(long|short)?$/.exec(s)!;
          const mirrored = kinds.slice(i + 1).findIndex((k) => k === "setup");
          const until = mirrored < 0 ? lines.length : i + 1 + mirrored;
          return (
            <div key={i} className={`pb-fsetup ${m[2] === "long" ? "se-long" : m[2] === "short" ? "se-short" : ""}`}>
              <input className="pb-ftext" aria-label="Name of the setup" value={m[1]} onChange={(e) => put(i, `setup ${e.target.value.replace(/[,#]/g, "")}${m[2] ? `, ${m[2]}` : ""}`)} />
              <Choice label="Trade" value={(m[2] ?? "watch") as "long"} of={[["short", "go short"], ["long", "go long"], ["watch" as "long", "only look for it"]]} onChange={(v) => put(i, `setup ${m[1]}${(v as string) === "watch" ? "" : `, ${v}`}`)} />
              <label className="se-inline">
                <input
                  type="checkbox"
                  checked={kinds.slice(i + 1, until).includes("mirrored")}
                  onChange={(e) => {
                    if (e.target.checked) add(here, "mirrored", false);
                    else put(i + 1 + kinds.slice(i + 1, until).indexOf("mirrored"), null);
                  }}
                />
                and the other way round
              </label>
              <span className="pb-gap" />
              <select aria-label="Add to this setup" value="" onChange={(e) => e.target.value && add(here, e.target.value, /^\d/.test(e.target.value))}>
                <option value="">+ add…</option>
                <option value="9 touch middle">a stage</option>
                <option value="repeat 1 to 2, at least 2 times">stages that repeat</option>
                <option value="only if rsi 14 above 50">only if</option>
                <option value="start over if close below middle">start over if</option>
                <option value="back to 1 if close below middle">back to a stage if</option>
                <option value="exit if touch middle">a way out</option>
                <option value="stop 1 atr">a stop</option>
                <option value="target 2 x risk">a target</option>
                <option value="expect touch middle within 30 candles">what you expect</option>
              </select>
            </div>
          );
        }
        if (kind === "mirrored") return null;
        if (kind !== "stage" && !COND[kind]) return asText(TITLES[kind] ?? kind);
        const { head, cond, tail: after } = split(kind, s);
        let c: Cond;
        try {
          c = condition(cond);
        } catch {
          return asText(kind === "stage" ? "Stage" : COND[kind]!);
        }
        const no = /^\s*(\d+)/.exec(raw)?.[1] ?? "then";
        const say = (x: Cond, h = head, a = after) => put(i, `${lead}${kind === "stage" ? `${no} ` : START[kind]!}${h}${condText(x)}${a}${tail}`);
        const within = /(\d+)/.exec(after)?.[1];
        return (
          <div key={i} className={`pb-frow ${kind === "stage" ? "pb-fstage" : ""}`}>
            {kind === "stage" ? <b className="pb-no">{no}</b> : <span className="pb-flabel">{COND[kind]}{kind === "back" ? <Count label="stage to go back to" value={Number(head.split(" ")[0])} onChange={(n) => say(c, `${n} if `)} /> : null}</span>}
            <div className="pb-fcond">
              {c.map((g, gi) =>
                g.map((t, ti) => (
                  <div key={`${gi}.${ti}`} className="pb-fatom">
                    {(gi > 0 || ti > 0) && <span className="se-and">{ti > 0 ? "and" : "or"}</span>}
                    {t.not && <span className="se-and">not</span>}
                    <AtomRow a={t.atom} onChange={(atom) => say(c.map((x, k) => (k === gi ? x.map((y, q) => (q === ti ? { ...y, atom } : y)) : x)))} />
                    {(c.length > 1 || g.length > 1) && (
                      <button type="button" className="se-x" aria-label="Remove this part" onClick={() => say(c.map((x, k) => (k === gi ? x.filter((_y, q) => q !== ti) : x)).filter((x) => x.length))}>
                        ✕
                      </button>
                    )}
                  </div>
                )),
              )}
              <div className="pb-fmore">
                <button type="button" className="se-more" onClick={() => say(c.map((g, k) => (k === c.length - 1 ? [...g, { atom: MAKE.find(([k2]) => k2 === "compare")![2]() }] : g)))}>
                  + and
                </button>
                {(kind === "stage" || kind === "expect") && (
                  <span className="se-inline">
                    within
                    <input type="number" min={1} aria-label="within so many candles" placeholder="any" value={within ?? ""} onChange={(e) => say(c, head, e.target.value ? `${kind === "stage" ? "," : ""} within ${Math.max(1, Math.round(Number(e.target.value)))} candles` : "")} />
                    candles
                  </span>
                )}
                {kind === "over" && (
                  <span className="se-inline">
                    before stage
                    <input type="number" min={2} aria-label="only before stage" placeholder="any" value={within ?? ""} onChange={(e) => say(c, head, e.target.value ? `, before stage ${Math.round(Number(e.target.value))}` : "")} />
                  </span>
                )}
              </div>
            </div>
            {kind === "stage" && (
              <>
                <button type="button" className="se-x" aria-label={`Move stage ${no} up`} onClick={() => swap(i, -1)}>
                  ↑
                </button>
                <button type="button" className="se-x" aria-label={`Move stage ${no} down`} onClick={() => swap(i, 1)}>
                  ↓
                </button>
              </>
            )}
            {remove}
          </div>
        );
      })}
    </section>
  );
}
