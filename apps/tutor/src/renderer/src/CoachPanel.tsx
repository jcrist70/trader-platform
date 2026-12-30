/**
 * The Coach tab (platform 0.19.0), next to the Ind tab: the community's coach inside the Tutor. The chat itself is
 * the community's page (/embed/coach), framed here; you are signed in there as yourself. When you send a
 * question, the coach page asks this page what is on the Tutor's screen (symbol, day, the replay's time, your
 * ledger, the candles so far), and this page answers only that page, at the community's own address.
 * Trade Agent shows the same panel (0.26.0): one coach and one conversation across both.
 */
import { useEffect, useRef, useState } from "react";

import type { StrategySpec } from "@tp/contracts";

export type CoachPanelProps = {
  /** Trade Agent: a strategy the coach drafted, to open in the editor (0.28.0); `forId`: the one of theirs it changes. */
  onStrategy?: (spec: StrategySpec, forId?: string) => void;
  /** Which screen this is (0.26.0): the coach is told, and keeps one conversation across them. */
  tool?: "tutor" | "agent";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is on the screen now, as plain text, built when the coach asks for it. */
  screen: () => string;
  /** The headlines window (platform 0.20.4): the replayed symbol, from that day's start to the replay's time. */
  news?: () => { symbol: string; start: string; end: string } | undefined;
};

export function CoachPanel({ tool = "tutor", open, onOpenChange, screen, news, onStrategy }: CoachPanelProps) {
  const onStrategyRef = useRef(onStrategy);
  onStrategyRef.current = onStrategy;
  const newsRef = useRef(news);
  newsRef.current = news;
  const [community, setCommunity] = useState<string | null | undefined>(undefined);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!open || community !== undefined) return;
    const t = sessionStorage.getItem(`tp.${tool}.t`);
    // Behind the gateway (platform 0.20.0) the community is this very address.
    if (!t) {
      fetch("/c/me").then((r) => setCommunity(r.ok ? `${location.origin}/` : null), () => setCommunity(null));
      return;
    }
    fetch("/v1/links", { headers: { authorization: `Bearer ${t}` } })
      .then((r) => (r.ok ? r.json() : { community: null }))
      .then((j: { community: string | null }) => setCommunity(j.community), () => setCommunity(null));
  }, [open, community, tool]);

  // Answer the coach page's question for the screen, and only that page.
  useEffect(() => {
    if (!community) return;
    const origin = new URL(community).origin;
    const on = (e: MessageEvent) => {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow) return;
      if (e.data && e.data.type === "tp-coach-need-screen") frame.current?.contentWindow?.postMessage({ type: "tp-coach-screen", screen: screenRef.current(), news: newsRef.current?.() }, origin);
      // Checked by the community before it was shown, and by the editor again before it can be saved.
      if (e.data && e.data.type === "tp-coach-strategy" && e.data.spec) onStrategyRef.current?.(e.data.spec as StrategySpec, typeof e.data.for === "string" ? e.data.for : undefined);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [community]);

  return (
    <div className={`coachPanel ${open ? "isOpen" : "isClosed"}`}>
      <button
        type="button"
        className="indPanel__toggle coachPanel__toggle"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-controls="tt-coach-panel"
        title={open ? "Close the coach" : "Talk with the coach"}
      >
        <span className="indPanel__chevron" aria-hidden>
          {open ? "‹" : "›"}
        </span>
        {!open ? <span className="indPanel__tabLabel">Coach</span> : null}
      </button>
      {open ? (
        <aside id="tt-coach-panel" className="coachPanel__body" aria-label="Coach">
          {community === undefined ? (
            <p className="coachPanel__note">Opening the coach…</p>
          ) : community === null ? (
            <p className="coachPanel__note">The community is not running, so the coach is not either. Start the platform with pnpm dev.</p>
          ) : (
            <iframe
              ref={frame}
              title="Coach"
              className="coachPanel__frame"
              src={`${community}embed/coach?tool=${tool}&parent=${encodeURIComponent(location.origin)}`}
            />
          )}
        </aside>
      ) : null}
    </div>
  );
}
