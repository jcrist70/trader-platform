/**
 * The coach in the strategy editor (0.31.0): describe what you want and tune it. The same coach as in the Coach tab,
 * as a strip above the rules; what it writes goes to the editor, which decides what to do with it.
 */
import { useState } from "react";
import type { StrategySpec } from "@tp/contracts";
import { useCoachFrame } from "../../../tutor/src/renderer/src/CoachPanel";

export function EditorCoach({ chat, screen, onRules, onWork }: { onWork: (w: { looks?: unknown; sketch?: unknown }) => Promise<{ text: string; seen: string[]; reply: boolean }>; chat?: string | undefined; screen: () => string; onRules: (spec: StrategySpec, asked: boolean) => void }) {
  const [said, setSaid] = useState(false);
  const { community, frame, src } = useCoachFrame({ tool: "agent", open: true, screen, onStrategy: (spec, m) => onRules(spec, m.asked), onTalk: setSaid, onWork });
  // The address stays the one it opened with: another would start the page, and its chat, again.
  const [first] = useState(chat);
  return (
    <section className={`se-coach ${said ? "said" : ""}`} aria-label="Describe it to the coach">
      {community === undefined ? (
        <p className="se-none">Opening the coach…</p>
      ) : community === null ? (
        <p className="se-none">The community is not running, so the coach is not either. Start the platform with pnpm dev.</p>
      ) : (
        <iframe ref={frame} title="Coach in the editor" src={`${src}&place=editor${first ? `&chat=${encodeURIComponent(first)}` : ""}`} />
      )}
    </section>
  );
}
