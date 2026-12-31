/** Trade Agent's strategy editor over the Tutor (0.39.0, ADR-0032): its page, framed, told what to open. */
import { useEffect, useRef, useState } from "react";
import type { EditorMessage, EditorOpen } from "../../../agent/src/platform/editorLink";

export function StrategyFrame({ what, onClose, onSaved }: { what: EditorOpen; onClose: () => void; onSaved: (s: { id: string; version: number; name: string }) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const now = useRef({ what, onClose, onSaved });
  now.current = { what, onClose, onSaved };
  const [there, setThere] = useState(false);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== frame.current?.contentWindow) return;
      const m = e.data as EditorMessage;
      if (m?.type === "tp-editor-ready") {
        setThere(true);
        frame.current?.contentWindow?.postMessage({ type: "tp-editor-open", what: now.current.what } satisfies EditorMessage, location.origin);
        frame.current?.focus();
      } else if (m?.type === "tp-editor-saved") now.current.onSaved(m);
      else if (m?.type === "tp-editor-closed") now.current.onClose();
    };
    addEventListener("message", on);
    return () => removeEventListener("message", on);
  }, []);
  // The page does not come: closed again, rather than a cover over the Tutor.
  useEffect(() => {
    if (there) return;
    const t = setTimeout(() => (alert("The strategy editor did not open. Reload the Tutor and try again."), now.current.onClose()), 20_000);
    return () => clearTimeout(t);
  }, [there]);
  return (
    <div className="strategyFrame">
      {!there && <p role="status">Opening the strategy editor…</p>}
      <iframe ref={frame} title="Strategy editor" src="/agent/editor" />
    </div>
  );
}
