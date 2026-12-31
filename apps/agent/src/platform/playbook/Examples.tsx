/**
 * The strategy's examples (0.40.0, ADR-0034): times that are it and times that are not, from any tool; which of them the
 * script finds, what the yeses share that other candles do not, and a script written from them.
 */
import type { StrategyExample } from "@tp/contracts";
import type { Checked, Learned, Share } from "../../../packages/strategies/src/playbook/learn.js";
import { startsAt } from "../../../packages/strategies/src/playbook/market.js";

const FROM: Record<StrategyExample["from"], string> = { tutor: "Tutor", trader: "Live Trader", agent: "Trade Agent", stats: "Stats", find: "Find", chart: "chart" };
const cash = (n: number) => `${n < 0 ? "−" : "+"}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
/** In a row, to the dollar. */
const short = (n: number) => `${n < 0 ? "−" : "+"}$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Examples({ all, checked, learned, busy, missing, open, onOpen, onIs, onDrop, onShow, onWrite, onOnly, script, did, upTo }: { /** Where a replay stands on one of those days: nothing after it is counted. */ upTo: string | undefined; /** What it did on the stored days, once tested as it stands. */ did: { days: number; up: number; trades: number; net: number; noSpread: number | undefined; quoted: boolean } | "testing" | undefined; /** To know what is in it already. */ script: string; all: StrategyExample[]; checked: Checked | undefined; learned: Learned | undefined; busy: boolean; /** Days that are not stored here, with why. */ missing: string; open: boolean; onOpen: (o: boolean) => void; onIs: (id: string, is: "yes" | "no") => void; onDrop: (id: string) => void; onShow: (e: StrategyExample) => void; onWrite: () => void; onOnly: (s: Share) => void }) {
  const [yes, no] = [all.filter((e) => e.is === "yes"), all.filter((e) => e.is === "no")];
  const found = (l: StrategyExample[]) => l.filter((e) => checked?.each.find((x) => x.id === e.id)?.found).length;
  const days = new Set(all.map((e) => e.day)).size;
  // Said in each row only when they are not all from one place.
  const tools = new Set(all.map((e) => e.from)).size;
  const each = new Map((checked?.each ?? []).map((x) => [x.id, x]));
  // What the script made where they were in, against what they made.
  const met = [...new Map(yes.flatMap((e) => { const t = each.get(e.id)?.trade; return t ? [[`${e.symbol} ${t.in} ${e.side}`, t.pl] as const] : []; })).values()];
  const theirs = yes.filter((e) => e.pl !== undefined);
  const hours = /^entries (\d\d:\d\d) to (\d\d:\d\d)/m.exec(script);
  const quick = yes.filter((e) => e.out !== undefined && Math.floor(e.out / 60) === Math.floor(e.in / 60)).length;
  return (
    <details className="se-examples" open={open} onToggle={(e: { currentTarget: HTMLDetailsElement }) => e.currentTarget.open !== open && onOpen(e.currentTarget.open)}>
      <summary>
        <b>Examples</b>
        {!all.length ? (
          <span className="se-none">None yet. Mark a time as yes or no in Find or under the chart, or send trades from the Tutor&rsquo;s ledger.</span>
        ) : (
          <span>
            {yes.length} yes, {no.length} no
            {busy ? " · looking…" : checked ? (
              <>
                {" "}· the script finds <b className={found(yes) === yes.length ? "pb-ok" : ""}>{found(yes)} of {yes.length} yes</b>
                {no.length > 0 && <>, <b className={found(no) ? "pb-no-fit" : "pb-ok"}>{found(no)} of {no.length} no</b></>}, and {count(checked.others, "other time")} on {checked.days === 1 ? "that day" : `those ${checked.days} days`}{upTo ? ` up to ${upTo}, where your replay stands` : ""}
              </>
            ) : ""}
          </span>
        )}
      </summary>
      {all.length > 0 && (
        <div className="se-exbody">
          <div>
            {all.map((e) => {
              const c = checked?.each.find((x) => x.id === e.id);
              return (
                <div key={e.id} className="se-ex">
                  <span className="se-yn" role="group" aria-label={`Is ${e.day} ${startsAt(e.in)} an example?`}>
                    {(["yes", "no"] as const).map((x) => (
                      <button key={x} type="button" aria-pressed={e.is === x} className={`btnTiny ${e.is === x ? (x === "yes" ? "se-isyes" : "se-isno") : ""}`} onClick={() => onIs(e.id, x)}>
                        {x === "yes" ? "Yes" : "No"}
                      </button>
                    ))}
                  </span>
                  <span>
                    {e.day.slice(5)} {startsAt(e.in)} {e.side}
                    {e.inPrice !== undefined && ` ${e.inPrice.toFixed(2)}`}
                    {e.out !== undefined && ` → ${startsAt(e.out)}${e.outPrice !== undefined ? ` ${e.outPrice.toFixed(2)}` : ""}`}
                  </span>
                  {e.pl !== undefined && <span className={e.pl > 0 ? "pb-win" : "pb-lose"}>{short(e.pl)}</span>}
                  {tools > 1 && <span className="se-none">{FROM[e.from]}</span>}
                  <span className={c ? (c.found === (e.is === "yes") ? "pb-ok" : "pb-no-fit") : "se-none"}>{c ? (c.found ? (e.is === "yes" ? c.trade ? "✓ found, script" : "✓ found, but in a trade already" : "✗ found, and should not be") : e.is === "yes" ? "✗ missed" : "✓ left alone") : busy ? "…" : "not checked"}</span>
                  {c?.trade && e.is === "yes" && (
                    <span className={c.trade.pl > 0 ? "pb-win" : "pb-lose"} title={`The script: in ${startsAt(c.trade.in)} at ${c.trade.entry.toFixed(2)}, out ${startsAt(c.trade.out)} at ${c.trade.exit.toFixed(2)}`}>
                      {short(c.trade.pl)}
                    </span>
                  )}
                  <button type="button" className="btnTiny" onClick={() => onShow(e)}>
                    Show
                  </button>
                  <button type="button" className="se-x" aria-label="Take this example away" onClick={() => onDrop(e.id)}>
                    ✕
                  </button>
                </div>
              );
            })}
            {missing && <p className="pb-no-fit">{missing}</p>}
            {met.length > 0 && theirs.length > 0 && (
              <p className="se-exdid">
                In these places you made <b className={sum(theirs.map((e) => e.pl!)) > 0 ? "pb-win" : "pb-lose"}>{cash(sum(theirs.map((e) => e.pl!)))}</b> and the script <b className={sum(met) > 0 ? "pb-win" : "pb-lose"}>{cash(sum(met))}</b> in {count(met.length, "trade")}.
                {quick > 0 && ` ${quick === 1 ? "One of yours was" : `${quick} of yours were`} in and out within one candle: a script decides once a candle, so it cannot make ${quick === 1 ? "that trade" : "those"}.`}
              </p>
            )}
            {checked?.later && (
              <p className="se-exdid">
                Your own {checked.later.n === yes.length ? "trades" : `trades (${checked.later.n} of ${yes.length})`}, each in and out one candle later at the recorded bid and ask: <b className={checked.later.pl > 0 ? "pb-win" : "pb-lose"}>{cash(checked.later.pl)}</b>.
                {checked.later.pl > Math.max(0, 2 * sum(met)) ? " So waiting for the candle to finish is not what hurts: the script does not know yet when." : checked.later.pl <= 0 ? " So what you made was within the candle: a script that decides once a candle cannot have it." : ""}
              </p>
            )}
            {did && (
              <p className="se-exdid">
                {did === "testing" ? "Testing it on your stored days…" : (
                  <>
                    On all {count(did.days, "stored day")}{did.quoted ? ", at the recorded bid and ask," : ""} this script makes {count(did.trades, "trade")}: <b className={did.net > 0 ? "pb-win" : "pb-lose"}>{cash(did.net)}</b>, up on {count(did.up, "day")}.
                    {did.noSpread !== undefined && ` Without the spread, ${cash(did.noSpread)}.`}
                    {hours && ` It gets in only from ${hours[1]} to ${hours[2]}: that is the entries line in the script, yours to widen.`}
                  </>
                )}
              </p>
            )}
            <p className="se-exdo">
              <button type="button" className="btn" disabled={busy || !yes.length} title="The script is written anew from what the yeses share and the noes do not. Undo brings back what is there now." onClick={onWrite}>
                Write the script from these
              </button>
              <span className="se-none">
                {yes.length + no.length < 10 || days < 3 ? `${count(all.length, "example")} from ${count(days, "day")}: enough to begin with, too few to trust. Test and Find say what happened on your other days.` : "Test and Find say what happened on the days that are not among these."}
              </span>
            </p>
          </div>
          {learned && learned.shares.length > 0 && (
            <div>
              <h4>What the yeses share</h4>
              <table className="pb-with">
                <thead>
                  <tr>
                    <th />
                    <th>yes</th>
                    {no.length > 0 && <th>no</th>}
                    <th title="Any candle around your examples, given the same three candles to be true on">any candle</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {learned.shares.slice(0, 7).map((s) => {
                    const of = (l: StrategyExample[]) => l.filter((e) => e.side === s.side).length;
                    return (
                      <tr key={s.side + s.line}>
                        <td>
                          {s.beyondLuck ? "★ " : ""}
                          {s.line}
                          {yes.some((e) => e.side !== s.side) ? <span className="se-none"> ({s.side})</span> : null}
                        </td>
                        <td>
                          {s.yes} of {of(yes)}
                        </td>
                        {no.length > 0 && (
                          <td>
                            {of(no) ? `${s.no} of ${of(no)}` : "—"}
                          </td>
                        )}
                        <td>{Math.round(s.any * 100)}%</td>
                        <td>
                          {script.includes(s.line) ? (
                            <span className="se-none">in it</span>
                          ) : (
                            <button type="button" className="btnTiny" title="Only get in if this is so too" onClick={() => onOnly(s)}>
                              Only if
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="se-none">
                {learned.looked} things were looked at, and with so many some look good by luck. {learned.shares.some((s) => s.beyondLuck) ? "★ marks what goes beyond that." : `Nothing here goes beyond that yet${yes.length < 8 ? ": more examples would tell" : ""}.`}
                {learned.why ? ` ${learned.why[0]!.toUpperCase()}${learned.why.slice(1)}.` : ""}
              </p>
            </div>
          )}
        </div>
      )}
    </details>
  );
}
