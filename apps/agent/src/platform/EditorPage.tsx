/** The strategy editor as a page of its own, framed by the other tools (0.39.0, ADR-0032): see editorLink.ts. */
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { StrategySpec } from "@tp/contracts";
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
  const t = w.trade;
  const day = et(t.inAt).day;
  const got = await window.ta.strategies.day(t.symbol, day);
  const bars = got.bars.filter((b) => !w.until || w.until.day !== day || w.until.symbol !== t.symbol || (b.time + 60) * 1000 <= w.until.ms);
  const c = captureTrade(bars, { side: t.side, in: Math.floor(t.inAt / 1000), ...(t.outAt !== undefined ? { out: Math.floor(t.outAt / 1000) } : {}) });
  if (!c) throw new Error("This trade is outside the regular session (09:30 to 16:00), or its candles are not stored: strategies decide on the session's candles only.");
  const said = inWords(t, w.tool);
  const sketch = { symbol: t.symbol, day, from: 0, to: 0, marks: c.marks, match: "closely" as const };
  return {
    spec: blank(t.qty, `${t.side === "long" ? "Long" : "Short"} ${t.symbol} ${hm(t.inAt)}`, `Made of ${said}, on ${day}.`, { kind: "playbook", text: c.text, sketch }),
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
          ) : what?.open === "trade" ? (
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
