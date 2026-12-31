/**
 * How a strategy did on stored days (0.28.0, ADR-0029): shown the same way in Trade Agent and where strategies are
 * shared. Every day is on the chart, the examples are chosen by rule, and what the numbers rest on is said beside them.
 */
import { useState } from "react";
import type { StrategyResult, StrategyTrade } from "@tp/contracts";
import { fillsOf } from "../../packages/strategies/src/fills.js";
import "./result.css";

export const usd = (x: number, d = 0) => `${x < 0 ? "−" : x > 0 ? "+" : ""}$${Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const tone = (x: number) => (x > 0 ? "up" : x < 0 ? "down" : "");
const short = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Profit and loss a day: one bar each, above or below zero. */
function Days({ daily }: { daily: StrategyResult["daily"] }) {
  const [on, setOn] = useState<number | null>(null);
  const W = 640;
  const H = 120;
  const L = 52;
  const max = Math.max(0, ...daily.map((d) => d.pl));
  const min = Math.min(0, ...daily.map((d) => d.pl));
  const y = (v: number) => 8 + ((max - v) / (max - min || 1)) * (H - 28);
  const step = (W - L - 4) / daily.length;
  const w = Math.max(1, Math.min(28, step - 2));
  const d = on === null ? undefined : daily[on];
  return (
    <figure className="sr-days">
      <figcaption>
        <span>Profit and loss a day</span>
        <span className="sr-tip" aria-live="polite">
          {d ? `${short(d.day)} · ${usd(d.pl)} · ${d.trades} trade${d.trades === 1 ? "" : "s"}` : ""}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Profit and loss on ${daily.length} days`} onMouseLeave={() => setOn(null)}>
        <text x={L - 6} y={y(max) + 4} textAnchor="end">
          {usd(max)}
        </text>
        {min < 0 && (
          <text x={L - 6} y={y(min) + 4} textAnchor="end">
            {usd(min)}
          </text>
        )}
        {daily.map((x, i) => {
          const cx = L + i * step + step / 2;
          return (
            <g key={x.day} onMouseEnter={() => setOn(i)}>
              <rect x={L + i * step} y={0} width={step} height={H - 16} fill="transparent" />
              <rect className={`sr-bar ${tone(x.pl)} ${on === i ? "on" : ""}`} x={cx - w / 2} width={w} y={Math.min(y(0), y(x.pl))} height={Math.max(x.trades ? 1.5 : 0, Math.abs(y(x.pl) - y(0)))} rx={Math.min(3, w / 3)} />
            </g>
          );
        })}
        <line x1={L} x2={W} y1={y(0)} y2={y(0)} className="sr-zero" />
        <text x={L} y={H - 3}>
          {short(daily[0]!.day)}
        </text>
        {daily.length > 1 && (
          <text x={W} y={H - 3} textAnchor="end">
            {short(daily.at(-1)!.day)}
          </text>
        )}
      </svg>
    </figure>
  );
}

function Trades({ rows }: { rows: { label?: string; t: StrategyTrade }[] }) {
  return (
    <div className="sr-scroll">
      <table className="sr-table">
        <thead>
          <tr>
            {rows[0]?.label ? <th /> : null}
            <th>Day</th>
            <th>Side</th>
            <th>In</th>
            <th>Out</th>
            <th className="num">P/L</th>
            <th>Why in → why out</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, t }, i) => (
            <tr key={i}>
              {label ? <td>{label}</td> : null}
              <td className="nowrap">{short(t.day)}</td>
              <td>{t.side}</td>
              <td className="nowrap">
                {t.in} @ {t.entry.toFixed(2)}
              </td>
              <td className="nowrap">
                {t.out} @ {t.exit.toFixed(2)}
              </td>
              <td className={`num ${tone(t.pl)}`}>{usd(t.pl)}</td>
              <td className="sr-why">
                {t.why} → {t.exitWhy}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResultView({ r, savedWord = "saved" }: { r: StrategyResult; savedWord?: string }) {
  const cols = [{ name: `All ${r.all.days} days`, s: r.all }, ...(r.after ? [{ name: `The ${r.after.days} after it was ${savedWord}`, s: r.after }] : [])];
  const rows: [string, (s: StrategyResult["all"]) => string, ((s: StrategyResult["all"]) => string)?][] = [
    ["Net", (s) => usd(s.net), (s) => tone(s.net)],
    ...(r.noSpread !== undefined ? [["Without the spread", (s: StrategyResult["all"]) => (s === r.all ? usd(r.noSpread!) : "")] as [string, (s: StrategyResult["all"]) => string]] : []),
    ["Trades", (s) => String(s.trades)],
    ["Won", (s) => (s.trades ? `${s.wins} (${Math.round((100 * s.wins) / s.trades)}%)` : "—")],
    ["Average trade", (s) => (s.trades ? `${usd(s.perTrade, 2)} (${(s.perShare * 100).toFixed(1)}¢ a share)` : "—")],
    ["Won ÷ lost dollars", (s) => (s.profitFactor === null ? "—" : s.profitFactor.toFixed(2))],
    ["Deepest fall", (s) => (s.maxDrawdown ? usd(-s.maxDrawdown) : "$0")],
    ["Held on average", (s) => (s.trades ? `${s.avgHeldMin} min` : "—")],
    ["Days up", (s) => `${s.daysUp} of ${s.days}`],
    ["Average day, 95% range", (s) => (s.dayRange ? `${usd(s.dayRange[0])} to ${usd(s.dayRange[1])}` : "needs 5 days")],
  ];
  const unsure = r.all.dayRange && r.all.dayRange[0] <= 0 && r.all.dayRange[1] >= 0;
  return (
    <div className="sres">
      {r.daily.length > 0 && <Days daily={r.daily} />}
      <table className="sr-table sr-stats">
        <thead>
          <tr>
            <th>{r.symbol}</th>
            {cols.map((c) => (
              <th key={c.name} className="num">
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, f, cls]) => (
            <tr key={name}>
              <td>{name}</td>
              {cols.map((c) => (
                <td key={c.name} className={`num ${cls?.(c.s) ?? ""}`}>
                  {f(c.s)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {unsure && <p className="sr-note">The range of the average day includes zero: on these days it cannot be told from no edge.</p>}
      {r.examples.length > 0 && (
        <>
          <h4>Examples, chosen by rule</h4>
          <Trades rows={r.examples.map((e) => ({ label: e.label.replace(" trade", ""), t: e.trade }))} />
        </>
      )}
      {r.trades && r.trades.length > 0 && (
        <details>
          <summary>All {r.trades.length} trades</summary>
          <Trades rows={r.trades.map((t) => ({ t }))} />
        </details>
      )}
      <details>
        <summary>Every day</summary>
        <div className="sr-scroll">
          <table className="sr-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Feed</th>
                <th className="num">Trades</th>
                <th className="num">P/L</th>
              </tr>
            </thead>
            <tbody>
              {r.daily.map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td>
                  <td>{d.feed.toUpperCase()}</td>
                  <td className="num">{d.trades}</td>
                  <td className={`num ${tone(d.pl)}`}>{usd(d.pl)}</td>
                </tr>
              ))}
              {r.skipped.map((d) => (
                <tr key={d.day}>
                  <td>{d.day}</td>
                  <td colSpan={3}>{d.why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="sr-note">
        {r.cold === undefined ? "Tested before 0.29.0, when every day began without the pre-market candles: test it again. " : r.cold ? `${r.cold} of ${r.all.days} days have no pre-market candles stored, so it warmed up after the open there. ` : ""}
        {r.left ? `${r.left} trade${r.left === 1 ? " is" : "s are"} left out: the recording has a hole while ${r.left === 1 ? "it was" : "they were"} on. ` : ""}
        Recorded days, decided on finished candles, {fillsOf(r)}. The first price on each side is taken as good for the whole size. The day's end closes what is open. This is what would have happened on those days; it says nothing certain about others
        {r.after ? "" : `, and less than it seems when the rules were written with these days in view`}.
      </p>
    </div>
  );
}
