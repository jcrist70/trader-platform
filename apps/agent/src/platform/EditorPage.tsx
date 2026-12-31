/** The strategy editor as a page of its own, framed by the other tools (0.39.0, ADR-0032): see editorLink.ts. */
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { StrategyExample, StrategySpec } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { dayKey, learn } from "../../packages/strategies/src/playbook/learn.js";
import { et } from "../../../tutor/src/platform/coachScreen";
import { captureTrade } from "../../packages/strategies/src/playbook/capture.js";
import { type EditorStart, StrategyEditor } from "./StrategyEditor";
import type { EditorMessage, EditorOpen, TradeSeen } from "./editorLink";
import { Guard } from "./Guard";
import "../renderer/src/styles.css";
import "./editor.css";

const hm = (ms: number) => et(ms).hm;
const money = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** What a trade was, in one line: under the strategy's name, and for the coach. */
const inWords = (t: TradeSeen, tool: string) =>
  `${t.picked ? `two candles picked in the ${tool}` : `a trade in the ${tool}`}: ${t.side} ${t.symbol}, in ${hm(t.inAt)} at ${t.inPrice.toFixed(2)}${t.outAt !== undefined ? `, out ${hm(t.outAt)}${t.outPrice !== undefined ? ` at ${t.outPrice.toFixed(2)}` : ""}` : ", still open"}${t.pl !== undefined ? `, ${money(t.pl)}` : ""}`;

/** A trade as an example: what made money is taken for what was meant, until the person says otherwise. */
const exampleOf = (t: TradeSeen, tool: string, is?: "yes" | "no"): StrategyExample => {
  const day = et(t.inAt).day;
  const sec = Math.floor(t.inAt / 1000);
  const from = tool === "Tutor" ? "tutor" : tool === "Live Trader" ? "trader" : tool === "Stats" ? "stats" : "agent";
  return { id: `${from}-${t.inAt}-${t.side}`, symbol: t.symbol, day, side: t.side, in: sec, ...(t.outAt !== undefined ? { out: Math.floor(t.outAt / 1000) } : {}), inPrice: t.inPrice, ...(t.outPrice !== undefined ? { outPrice: t.outPrice } : {}), ...(t.pl !== undefined ? { pl: t.pl } : {}), from: t.picked ? "chart" : from, is: is ?? (t.pl === undefined || t.pl > 0 ? "yes" : "no") };
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function startOf(w: EditorOpen): Promise<EditorStart> {
  const until = w.until ? { until: w.until } : {};
  if (w.open === "mine") {
    const s = await window.ta.strategies.get(w.id);
    return { spec: s.spec, id: s.id, version: s.version, origin: "", ...(s.last ? { last: s.last } : {}), ...until };
  }
  if (w.open === "draft") {
    const mine = w.forId ? await window.ta.strategies.get(w.forId).catch(() => undefined) : undefined;
    const from = { ...(w.chat ? { chat: w.chat } : {}), ...until };
    return mine ? { spec: w.spec, id: mine.id, version: mine.version, origin: "", changed: true, ...from } : { spec: w.spec, origin: "drafted with the coach, not saved yet", ...from };
  }
  const blank = (qty: number, name: string, description: string, body: StrategySpec["body"]): StrategySpec => ({ format: 1, name, description, qty, body });
  if (w.open === "day") {
    await window.ta.strategies.day(w.symbol, w.day);
    return { spec: blank(100, "", "", { kind: "playbook", text: "", sketch: { symbol: w.symbol, day: w.day, from: 0, to: 0, marks: [], match: "closely" } }), origin: `drawn on ${w.symbol}, ${w.day}; not saved yet`, sketch: true, ...until };
  }
  if (w.open === "trades") {
    const now = w.trades.map((t) => exampleOf(t, w.tool));
    const [yes, no] = [now.filter((e) => e.is === "yes"), now.filter((e) => e.is === "no")];
    const said = `${plural(w.trades.length, "trade")} in the ${w.tool} (${plural(yes.length, "winner")} as yes, ${plural(no.length, "other")} as no)`;
    if (w.addTo) {
      const s = await window.ta.strategies.get(w.addTo);
      // What is there already keeps the yes or no it was given.
      const had = s.spec.examples ?? [];
      const fresh = now.filter((e) => !had.some((h) => h.id === e.id));
      return { spec: { ...s.spec, examples: [...had, ...fresh].slice(-200) }, id: s.id, version: s.version, origin: "", changed: true, examples: true, about: `They have just added ${said} to its examples. The script was not changed by that: see which of them it finds, and what they say about it.`, ...(s.last ? { last: s.last } : {}), ...until };
    }
    const days = new Map<string, ChartBar[]>();
    let why = "";
    for (const e of new Map(now.map((x) => [dayKey(x), x])).values()) {
      const cut = w.until && w.until.day === e.day && w.until.symbol === e.symbol ? w.until.ms : Infinity;
      await window.ta.strategies.day(e.symbol, e.day).then((d) => days.set(dayKey(e), d.bars.filter((b) => (b.time + 60) * 1000 <= cut)), (x: Error) => (why = x.message));
    }
    if (!days.size) throw new Error(why || "The candles of these trades are not stored.");
    const l = learn(days, now);
    const last = [...yes, ...no].sort((a, b) => a.in - b.in).filter((e) => days.has(dayKey(e))).at(-1)!;
    const sides = [...new Set(yes.map((e) => e.side))];
    const on = [...new Set(now.map((e) => e.day))];
    const found = l ? yes.filter((e) => l.checked.each.find((x) => x.id === e.id)?.found).length : 0;
    return {
      spec: { ...blank(w.trades[0]!.qty, `${last.symbol} ${sides.length === 1 ? `${sides[0]}s` : "trades"} ${on.length === 1 ? on[0]!.slice(5) : plural(on.length, "day")}`, `Made of ${said}, on ${on.join(", ")}.`.slice(0, 1900), { kind: "playbook", text: l?.text ?? "", sketch: { symbol: last.symbol, day: last.day, from: 0, to: 0, marks: [] } }), examples: now },
      origin: `from ${plural(w.trades.length, "trade")} in the ${w.tool}; not saved yet`,
      sketch: true,
      examples: true,
      about: `It began with ${said}, on ${on.join(", ")}: they want a strategy out of what worked for them. ${l ? `The platform wrote the script from what the yeses share and other candles do not: it finds ${found} of the ${yes.length}.` : "The yeses have nothing in common that other candles do not have too, so there is no script yet."} Winners were taken for yes and the others for no only because of how they ended: a good trade can lose. What they saw is theirs to say, so ask about it, and about any of these that was something else.`,
      ...until,
    };
  }
  const t = w.trade;
  const day = et(t.inAt).day;
  const got = await window.ta.strategies.day(t.symbol, day);
  const bars = got.bars.filter((b) => !w.until || w.until.day !== day || w.until.symbol !== t.symbol || (b.time + 60) * 1000 <= w.until.ms);
  const c = captureTrade(bars, { side: t.side, in: Math.floor(t.inAt / 1000), ...(t.outAt !== undefined ? { out: Math.floor(t.outAt / 1000) } : {}) });
  if (!c) throw new Error("This trade is outside the regular session (09:30 to 16:00), or its candles are not stored: strategies decide on the session's candles only.");
  const said = inWords(t, w.tool);
  const sketch = { symbol: t.symbol, day, from: 0, to: 0, marks: c.marks, match: "closely" as const };
  return {
    spec: { ...blank(t.qty, `${t.side === "long" ? "Long" : "Short"} ${t.symbol} ${hm(t.inAt)}`, `Made of ${said}, on ${day}.`, { kind: "playbook", text: c.text, sketch }), examples: [exampleOf(t, w.tool, "yes")] },
    origin: `from ${said}; not saved yet`,
    about: `It began with ${said}, on ${day}. The marks are where they got in and out, and what led there; the platform chose the words, by what was true there and seldom so that day. ${c.finds ? `As it stands the script gets in within a candle of them, and makes ${c.trades} trade${c.trades === 1 ? "" : "s"} on that day.` : "As it stands the script does not get in where they did."} It is one example: what it was that they saw is theirs to say, so ask when it matters.`,
    ...until,
  };
}

function EditorPage() {
  const [what, setWhat] = useState<EditorOpen | null>(null);
  const [start, setStart] = useState<EditorStart | null>(null);
  const [err, setErr] = useState("");
  const draft = useRef<StrategySpec | null>(null);
  const tell = (m: EditorMessage) => window.parent.postMessage(m, location.origin);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== window.parent) return;
      const m = e.data as EditorMessage;
      if (m?.type !== "tp-editor-open") return;
      setWhat(m.what);
      startOf(m.what).then(setStart, (x: Error) => setErr(x.message));
    };
    addEventListener("message", on);
    tell({ type: "tp-editor-ready" });
    return () => removeEventListener("message", on);
  }, []);
  const close = () => tell({ type: "tp-editor-closed" });
  if (!start || !what)
    return (
      <div className="se-back">
        <div className="se-opening" role="status">
          {err ? (
            <>
              <span>{err}</span>
              <button type="button" className="btn" autoFocus onClick={close}>
                Close
              </button>
            </>
          ) : what?.open === "trade" || what?.open === "trades" ? (
            "Reading what was there…"
          ) : (
            "Opening the editor…"
          )}
        </div>
      </div>
    );
  return (
    <Guard
      what="The strategy editor"
      again={start}
      about={() => JSON.stringify(draft.current ?? start.spec, null, 1)}
      ways={[
        { label: "Open it again with your work", go: () => setStart({ ...start, spec: draft.current ?? start.spec, changed: true }) },
        { label: "Close it", go: close },
      ]}
    >
      <StrategyEditor start={start} symbol={what.symbol} onDraft={(s) => (draft.current = s)} onClose={close} onSaved={(s) => tell({ type: "tp-editor-saved", id: s.id, version: s.version, name: s.spec.name })} />
    </Guard>
  );
}

document.documentElement.classList.add("se-page");
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Guard what="The strategy editor">
      <EditorPage />
    </Guard>
  </StrictMode>,
);
