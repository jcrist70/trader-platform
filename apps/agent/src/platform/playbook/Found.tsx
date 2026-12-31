/**
 * What Find found (0.33.0): how far each setup got, what followed against what follows anyway, what was different when
 * it worked, and every time it happened, to look at. The numbers that keep one honest stand beside the ones that please.
 */
import { useState } from "react";
import type { PlaybookFindings } from "@tp/contracts";
import type { Match } from "../../../packages/strategies/src/playbook/lang.js";
import type { Viewing } from "./Sketch";

const pct = (h: number, of: number) => (of ? `${Math.round((100 * h) / of)}%` : "—");
type Setup = PlaybookFindings["setups"][number];

const FEW = 10;
function Expect({ s, drawn }: { s: Setup; drawn: string | undefined }) {
  const e = s.expect!;
  const [lo, hi] = e.range;
  const any = e.base.of ? e.base.hits / e.base.of : 0;
  const says = !e.of ? "" : e.of < FEW ? `${e.of === 1 ? "Once is" : `${e.of} times are`} too few to say anything: store more days, or loosen a stage.` : lo > any ? "More often than from any candle there." : hi < any ? "Less often than from any candle there." : "That does not show that the pattern adds anything: the range holds what happens anyway.";
  const bar = (label: string, h: number, of: number, range?: [number, number]) => (
    <div className="pb-bar" title={`${h} of ${of}`}>
      <span>{label}</span>
      <i>
        <b style={{ width: `${of ? (100 * h) / of : 0}%` }} />
        {range && <u style={{ left: `${range[0] * 100}%`, width: `${(range[1] - range[0]) * 100}%` }} />}
      </i>
      <em>{pct(h, of)}</em>
    </div>
  );
  return (
    <div>
      <p>
        <b>{e.line.replace(/^expect /, "").replace(/^./, (c) => c.toUpperCase())}</b>: {e.hits} of {e.of} times{e.of ? ` (likely between ${Math.round(lo * 100)}% and ${Math.round(hi * 100)}%)` : ""}.
      </p>
      {bar("After this pattern", e.hits, e.of, e.of ? e.range : undefined)}
      {bar(`From any candle ${e.base.side} the middle`, e.base.hits, e.base.of)}
      <p className="se-none">
        {says}
        {drawn && s.times.some((t) => t.day === drawn) ? ` The day you drew it on (${drawn}) is among them.` : ""}
      </p>
    </div>
  );
}

export function Found({ r, stale, drawn, onView, onAdd }: { r: PlaybookFindings; stale: boolean; /** The day of the drawing. */ drawn: string | undefined; onView: (v: Viewing) => void; onAdd: (setup: string, line: string) => void }) {
  const [only, setOnly] = useState<"all" | "yes" | "no">("all");
  const [more, setMore] = useState(false);
  return (
    <div className={stale ? "se-old" : ""}>
      {stale && <p className="se-none">The script changed since this search.</p>}
      {r.setups.map((s) => {
        const most = Math.max(1, ...s.funnel.map((f) => f.reached));
        const times = s.times.filter((t) => only === "all" || (only === "yes" ? t.hit : t.hit === false));
        const shown = more ? times : times.slice(-24);
        const g = s.goesWith;
        return (
          <div key={`${s.name}${s.side ?? ""}`} className="pb-found">
            <h4>
              {s.name}
              {s.side ? ` (${s.side})` : ""}: found {s.found} time{s.found === 1 ? "" : "s"} on {r.days} day{r.days === 1 ? "" : "s"} of {r.symbol}
            </h4>
            <div className="pb-funnel" aria-label="How far it got">
              {s.funnel.map((f, i) => (
                <div key={i} className="pb-bar" title={`Reached ${f.reached} times`}>
                  <span>{f.line}</span>
                  <i>
                    <b style={{ width: `${(100 * f.reached) / most}%` }} />
                  </i>
                  <em>{f.reached}</em>
                </div>
              ))}
            </div>
            {s.expect && <Expect s={s} drawn={drawn} />}
            <h4>What went with it</h4>
            {g.why && <p className="se-none">{g.why}</p>}
            {g.items.length > 0 && (
              <>
                <p className="se-none">
                  {g.looked} things were looked at, on the earlier days. The best of so many reaches {g.luck!.toFixed(2)} by luck alone; {g.items.some((i) => i.score > g.luck!) ? "★ marks what is above that." : "nothing here is above that, so none of it means much yet."} The later days are the check.
                </p>
                <table className="pb-with">
                  <thead>
                    <tr>
                      <th>Only if</th>
                      <th>Score</th>
                      <th>Earlier days: with / without</th>
                      <th>Later days: with / without</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {g.items.map((i) => (
                      <tr key={i.label}>
                        <td title={i.label}>{i.line}</td>
                        <td>
                          {i.score > g.luck! ? "★ " : ""}
                          {i.score.toFixed(2)}
                        </td>
                        <td>
                          {pct(i.early.with.hits, i.early.with.of)} of {i.early.with.of} / {pct(i.early.without.hits, i.early.without.of)} of {i.early.without.of}
                        </td>
                        <td>
                          {pct(i.later.with.hits, i.later.with.of)} of {i.later.with.of} / {pct(i.later.without.hits, i.later.without.of)} of {i.later.without.of}
                        </td>
                        <td>
                          <button type="button" className="btnTiny" onClick={() => onAdd(s.name, i.line)}>
                            Add
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {s.times.length > 0 && (
              <>
                <h4 className="pb-timeshead">
                  Look at each one
                  {s.expect &&
                    (["all", "yes", "no"] as const).map((k) => (
                      <button key={k} type="button" aria-pressed={only === k} className={`btnTiny ${only === k ? "se-on-now" : ""}`} onClick={() => setOnly(k)}>
                        {k === "all" ? "all" : k === "yes" ? "✓ did" : "✗ did not"}
                      </button>
                    ))}
                </h4>
                <div className="pb-times">
                  {!more && times.length > 24 && (
                    <button type="button" className="btnTiny" onClick={() => setMore(true)}>
                      {times.length - 24} earlier…
                    </button>
                  )}
                  {shown.map((t) => (
                    <button key={`${t.day}${t.steps.at(-1)!.t}`} type="button" className={`btnTiny ${t.hit ? "pb-ok" : t.hit === false ? "pb-no-fit" : ""}`} title={t.best !== null ? `Best ${t.best} ATR, worst ${t.worst} ATR in the time given` : undefined} onClick={() => onView({ symbol: r.symbol, day: t.day, steps: t.steps, hit: t.hit, ...(s.side ? { side: s.side } : {}) })}>
                      {t.day.slice(5)} {t.steps.at(-1)!.time} {t.hit ? "✓" : t.hit === false ? "✗" : ""}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The same pattern, from exactly to very loosely (0.35.0): how often it comes up, and whether what is expected still follows. */
export function Ways({ w, stale, now, onPick }: { w: { rows: { match: Match; setups: Setup[] }[] }; stale: boolean; now: Match | undefined; onPick: (m: Match) => void }) {
  const names = w.rows[0]!.setups;
  return (
    <div className={stale ? "se-old" : ""}>
      {stale && <p className="se-none">The script changed since this comparison.</p>}
      {names.map((n, i) => (
        <table key={i} className="pb-exact">
          <thead>
            <tr>
              <th>
                {n.name}
                {n.side ? ` (${n.side})` : ""}
              </th>
              <th>found</th>
              <th>did what you expect</th>
              <th>any candle there</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {w.rows.map((r) => {
              const s = r.setups[i]!;
              const e = s.expect;
              return (
                <tr key={r.match} className={now === r.match ? "on" : ""}>
                  <td>{r.match}</td>
                  <td>{s.found}×</td>
                  <td>{!e ? "—" : e.of < FEW ? `${e.hits} of ${e.of}: too few` : `${pct(e.hits, e.of)} (${Math.round(e.range[0] * 100)}–${Math.round(e.range[1] * 100)}%), ${e.hits} of ${e.of}`}</td>
                  <td>{e ? pct(e.base.hits, e.base.of) : "—"}</td>
                  <td>{now === r.match ? "in use" : <button type="button" className="se-more" onClick={() => onPick(r.match)}>use</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
      <p className="se-none">Looser finds more, not better: pick one for what you mean by the pattern, not for the best line here.</p>
    </div>
  );
}
