/**
 * The coach in the strategy editor (0.31.0): describe what you want and tune it. The same coach as in the Coach tab,
 * as a strip above the rules; what it writes goes to the editor, which decides what to do with it.
 */
import { useState } from "react";
import type { StrategySpec } from "@tp/contracts";
import { useCoachFrame } from "../../../tutor/src/renderer/src/CoachPanel";

export function EditorCoach({ chat, about, name, asks, screen, onRules, onWork }: { about?: string | undefined; name: string; asks?: string | undefined; onWork: (w: { looks?: unknown; sketch?: unknown }) => Promise<{ text: string; seen: string[]; reply: boolean }>; chat?: string | undefined; screen: () => string; onRules: (spec: StrategySpec, asked: boolean) => void }) {
  const [said, setSaid] = useState(false);
  const { community, frame, src } = useCoachFrame({ tool: "agent", open: true, screen, onStrategy: (spec, m) => onRules(spec, m.asked), onTalk: setSaid, onWork, about });
  // The address stays the one it opened with: another would start the page, and its chat, again.
  // A saved strategy opens with the chat it was last talked about in (0.38.0); the name finds chats from before that.
  const [first] = useState(() => `${chat ? `&chat=${encodeURIComponent(chat)}` : ""}${about ? `&strategy=${encodeURIComponent(about)}&name=${encodeURIComponent(name)}` : ""}${asks ? `&asks=${asks}` : ""}`);
  return (
    <section className={`se-coach ${said ? "said" : ""}`} aria-label="Describe it to the coach">
      {community === undefined ? (
        <p className="se-none">Opening the coach…</p>
      ) : community === null ? (
        <p className="se-none">The community is not running, so the coach is not either. Start the platform with pnpm dev.</p>
      ) : (
        <iframe ref={frame} title="Coach in the editor" src={`${src}&place=editor${first}`} />
      )}
    </section>
  );
}
