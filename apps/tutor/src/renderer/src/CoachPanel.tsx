/**
 * The Coach tab (platform 0.19.0), next to the Ind tab: the community's coach inside the Tutor. The chat itself is
 * the community's page (/embed/coach), framed here; you are signed in there as yourself. When you send a
 * question, the coach page asks this page what is on the Tutor's screen (symbol, day, the replay's time, your
 * ledger, the candles so far), and this page answers only that page, at the community's own address.
 * Trade Agent shows the same panel (0.26.0): one coach and one conversation across both.
 */
import { useEffect, useRef, useState, type RefObject } from "react";

import type { StrategySpec } from "@tp/contracts";

export type CoachPanelProps = {
  /** Trade Agent: a strategy the coach drafted, to open in the editor (0.28.0); `forId`: the one of theirs it changes. */
  onStrategy?: (spec: StrategySpec, forId?: string, chat?: string) => void;
  /** Which screen this is (0.26.0): the coach is told, and keeps one conversation across them. */
  tool?: "tutor" | "agent";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is on the screen now, as plain text, built when the coach asks for it. */
  screen: () => string;
  /** The headlines window (platform 0.20.4): the replayed symbol, from that day's start to the replay's time. */
  news?: () => { symbol: string; start: string; end: string } | undefined;
};

type CoachFrame = Pick<CoachPanelProps, "screen" | "news"> & {
  tool: "tutor" | "agent";
  open: boolean;
  /** `asked` (0.31.0): the answer to a question just sent from this frame, not a draft picked by hand. */
  onStrategy?: (spec: StrategySpec, more: { forId?: string; chat?: string; asked: boolean }) => void;
  /** The editor looks and draws for the coach (0.36.0). `reply`: the coach waits for what came of it. */
  onWork?: (w: { looks?: unknown; sketch?: unknown }) => Promise<{ text: string; seen: string[]; reply: boolean }>;
  /** The strategy editor's strip (0.31.0): whether anything has been said in it yet. */
  onTalk?: (said: boolean) => void;
  /** The saved strategy that is talked about (0.38.0): its chat is found again by it. */
  about?: string | undefined;
};
/** Where the coach's page is, and the talk between it and this page. */
export function useCoachFrame({ tool, open, screen, news, onStrategy, onTalk, onWork, about }: CoachFrame): { community: string | null | undefined; frame: RefObject<HTMLIFrameElement | null>; src: string } {
  const onStrategyRef = useRef(onStrategy);
  onStrategyRef.current = onStrategy;
  const onWorkRef = useRef(onWork);
  onWorkRef.current = onWork;
  const onTalkRef = useRef(onTalk);
  onTalkRef.current = onTalk;
  const newsRef = useRef(news);
  newsRef.current = news;
  const [community, setCommunity] = useState<string | null | undefined>(undefined);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const frame = useRef<HTMLIFrameElement>(null);
  // Not there now is not the same as never there (0.33.0): one failed answer used to hide the coach until a reload.
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!open || community !== null) return;
    const t = setTimeout(() => setTries((n) => n + 1), Math.min(15_000, 1500 * (tries + 1)));
    return () => clearTimeout(t);
  }, [open, community, tries]);

  useEffect(() => {
    if (!open || (community !== undefined && community !== null)) return;
    const t = sessionStorage.getItem(`tp.${tool}.t`);
    // Behind the gateway (platform 0.20.0) the community is this very address.
    if (!t) {
      fetch("/c/me").then((r) => setCommunity(r.ok ? `${location.origin}/` : null), () => setCommunity(null));
      return;
    }
    fetch("/v1/links", { headers: { authorization: `Bearer ${t}` } })
      .then((r) => (r.ok ? r.json() : { community: null }))
      .then((j: { community: string | null }) => setCommunity(j.community), () => setCommunity(null));
    // Asked again only by the timer above; an answer of "no" does not ask by itself.
  }, [open, tries, tool]);

  // Saved for the first time, or as a new one, while the chat is open: the chat goes with it.
  const told = useRef(about);
  useEffect(() => {
    if (!community || !about || told.current === about) return;
    told.current = about;
    frame.current?.contentWindow?.postMessage({ type: "tp-coach-about", strategy: about }, new URL(community).origin);
  }, [community, about]);

  // Answer the coach page's question for the screen, and only that page.
  useEffect(() => {
    if (!community) return;
    const origin = new URL(community).origin;
    const on = (e: MessageEvent) => {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow) return;
      if (e.data && e.data.type === "tp-coach-need-screen") frame.current?.contentWindow?.postMessage({ type: "tp-coach-screen", screen: screenRef.current(), news: newsRef.current?.() }, origin);
      // Checked by the community before it was shown, and by the editor again before it can be saved.
      if (e.data && e.data.type === "tp-coach-strategy" && e.data.spec) onStrategyRef.current?.(e.data.spec as StrategySpec, { asked: e.data.asked === true, ...(typeof e.data.for === "string" ? { forId: e.data.for } : {}), ...(typeof e.data.chat === "string" ? { chat: e.data.chat } : {}) });
      if (e.data && e.data.type === "tp-coach-work") {
        const back = (r: { text: string; seen: string[]; reply: boolean }) => frame.current?.contentWindow?.postMessage({ type: "tp-coach-worked", n: e.data.n, ...r }, origin);
        const none = { text: "There is nothing here to look with: this works in the strategy editor.", seen: ["not available here"], reply: true };
        void (onWorkRef.current?.({ looks: e.data.looks, sketch: e.data.sketch }) ?? Promise.resolve(none)).then(back, (x: Error) => back({ text: `It failed: ${x.message}`, seen: [x.message], reply: true }));
      }
      if (e.data && e.data.type === "tp-coach-talk") onTalkRef.current?.(e.data.said === true);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [community]);

  return { community, frame, src: community ? `${community}embed/coach?tool=${tool}&parent=${encodeURIComponent(location.origin)}` : "" };
}

export function CoachPanel({ tool = "tutor", open, onOpenChange, screen, news, onStrategy }: CoachPanelProps) {
  const { community, frame, src } = useCoachFrame({ tool, open, screen, ...(news ? { news } : {}), onStrategy: (spec, m) => onStrategy?.(spec, m.forId, m.chat) });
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
              src={src}
            />
          )}
        </aside>
      ) : null}
    </div>
  );
}
