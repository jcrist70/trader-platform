/** The playbook as text (0.33.0): what is wrong stands at its line, and its words are at hand. */
import { useMemo, useRef, useState } from "react";
import { EXAMPLES } from "../../../packages/strategies/src/playbook/examples.js";
import { WORDS } from "../../../packages/strategies/src/playbook/guide.js";
import { parsePlaybook } from "../../../packages/strategies/src/playbook/lang.js";

export function Script({ text, onChange, rows = 22, words = true }: { text: string; onChange: (t: string) => void; rows?: number; words?: boolean }) {
  const problems = useMemo(() => (text.trim() ? parsePlaybook(text).problems : []), [text]);
  const area = useRef<HTMLTextAreaElement>(null);
  const nums = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const lines = text.split("\n");
  /** A word goes in at the cursor, on a line of its own. */
  const insert = (w: string) => {
    const el = area.current!;
    const at = el.selectionStart;
    const start = text.lastIndexOf("\n", at - 1) + 1;
    const end = text.indexOf("\n", at) < 0 ? text.length : text.indexOf("\n", at);
    const blank = !text.slice(start, end).trim();
    onChange(blank ? `${text.slice(0, start)}  ${w}${text.slice(end)}` : `${text.slice(0, end)}\n  ${w}${text.slice(end)}`);
    el.focus();
  };
  return (
    <section>
      {!text.trim() && (
        <p className="se-inline pb-start">
          Start from:
          {EXAMPLES.map((e) => (
            <button key={e.id} type="button" className="btnTiny" onClick={() => onChange(e.text)}>
              {e.label}
            </button>
          ))}
        </p>
      )}
      <div className="pb-script">
        <div className="pb-lines" ref={nums} aria-hidden>
          {lines.map((_l, i) => (
            <span key={i} className={problems.some((p) => p.line === i + 1) ? "bad" : ""}>
              {i + 1}
            </span>
          ))}
        </div>
        <textarea ref={area} aria-label="The playbook" spellCheck={false} wrap="off" rows={rows} value={text} onScroll={(e) => nums.current && (nums.current.scrollTop = e.currentTarget.scrollTop)} onChange={(e) => onChange(e.target.value)} />
      </div>
      {problems.length > 0 && (
        <ul className="pb-problems">
          {problems.slice(0, 5).map((p) => (
            <li key={`${p.line}${p.message}`}>
              Line {p.line}: {p.message}.
            </li>
          ))}
        </ul>
      )}
      {words && (
        <>
          <button type="button" className="se-more pb-words" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide the words" : "The words it knows"}
          </button>
          {open &&
            WORDS.map((g) => (
              <div key={g.group} className="pb-group">
                <h4>{g.group}</h4>
                {g.lines.map(([w, what]) => (
                  <p key={w}>
                    <button type="button" className="se-more" onClick={() => insert(/^(repeat|start|back|only|stop|target|exit|expect|mirrored|bands|entries|flat at|at most|wait|turn round)/.test(w) ? w : `1 ${w}`)}>
                      {w}
                    </button>
                    {what && <span> {what}</span>}
                  </p>
                ))}
              </div>
            ))}
        </>
      )}
    </section>
  );
}
