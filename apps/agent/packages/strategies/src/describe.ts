/** A strategy that is data, in plain words (0.28.0): the same words in the editor, the log, the coach's drafts and what is shared. */
import type { StrategyCompare, StrategyCondition, StrategyIndicator, StrategyOperand, StrategyRules, StrategySpec, StrategyStep, StrategyWhen } from "@tp/contracts";

export function indicatorText(i: StrategyIndicator): string {
  switch (i.type) {
    case "bb":
      return `BB(${i.period}, ${i.mult})`;
    case "macd":
      return `MACD(${i.fast}, ${i.slow}, ${i.signal})`;
    case "vwap":
      return "VWAP";
    case "range":
      return `the last ${i.period} candles`;
    case "volavg":
      return `average volume (${i.period})`;
    default:
      return `${i.type.toUpperCase()}(${i.period})`;
  }
}
export function operandText(o: StrategyOperand, byId: Map<string, StrategyIndicator>): string {
  if (o.k === "num") return String(o.value);
  const ago = o.ago ? ` ${o.ago} candle${o.ago > 1 ? "s" : ""} ago` : "";
  if (o.k === "price") return `${o.field}${ago}`;
  const i = byId.get(o.id);
  if (!i) return `${o.id}?`;
  const t = indicatorText(i);
  const out = o.out ?? (i.type === "bb" ? "upper" : i.type === "macd" ? "macd" : i.type === "range" ? "high" : "value");
  if (i.type === "range") return `${out} of ${t}${ago}`;
  if (i.type === "bb") return `${t} ${out}${ago}`;
  if (i.type === "macd") return `${t}${out === "hist" ? " histogram" : out === "signal" ? " signal" : ""}${ago}`;
  return `${t}${ago}`;
}
export const OP_TEXT: Record<StrategyCompare["op"], string> = { ">": "above", ">=": "at or above", "<": "below", "<=": "at or below", crossesAbove: "crosses above", crossesBelow: "crosses below", within: "within" };
export const stepText = (s: StrategyStep): string => `“${s.name ?? s.id}”`;
export function conditionText(c: StrategyCondition, byId: Map<string, StrategyIndicator>, steps: StrategyStep[] = []): string {
  // Types only from the contracts: this is also in the community's pages, which do without the checking library.
  if ("k" in c) {
    if (c.k === "holding") return c.side === "nothing" ? (c.is ? "holding nothing" : "holding a position") : `${c.is ? "" : "not "}holding a ${c.side}`;
    if (c.k === "last") return `the last trade was ${c.is ? "" : "not "}a ${c.side}`;
    const s = steps.find((x) => x.id === c.id);
    return `${s ? stepText(s) : `“${c.id}”`} ${c.for ? `has been on for ${c.for} candles or more` : c.before ? `was ${c.is ? "on" : "off"} before this candle` : `is ${c.is ? "on" : "off"}`}`;
  }
  const [a, b] = [operandText(c.a, byId), operandText(c.b, byId)];
  return c.op === "within" ? `${a} within ${c.tol ?? 0} of ${b}` : `${a} ${OP_TEXT[c.op]} ${b}`;
}
export const distanceText = (d: { unit: "usd" | "pct"; value: number }): string => (d.unit === "usd" ? `$${d.value}` : `${d.value}%`);

export function describeRules(r: StrategyRules): string[] {
  const byId = new Map(r.indicators.map((i) => [i.id, i]));
  const when = (w: StrategyWhen) => w.map((g) => g.map((c) => conditionText(c, byId, r.steps)).join(" and ")).join("; or ");
  const out: string[] = [];
  for (const s of r.steps ?? []) out.push(`${stepText(s)} goes on when ${when(s.on)}${s.off.length ? `, and off when ${when(s.off)}` : ""}${s.lasts ? `${s.off.length ? ", or" : ", and off"} ${s.lasts} candle${s.lasts > 1 ? "s" : ""} later` : ""}.`);
  if (r.long.length) out.push(`Go long when ${when(r.long)}.`);
  if (r.short.length) out.push(`Go short when ${when(r.short)}.`);
  if (r.exitLong.length) out.push(`Sell the long when ${when(r.exitLong)}.`);
  if (r.exitShort.length) out.push(`Cover the short when ${when(r.exitShort)}.`);
  if (r.long.length && r.short.length) out.push(r.onOpposite === "flip" ? "A signal the other way turns the position round." : "A signal the other way is ignored while holding.");
  if (r.stop) out.push(`Stop ${distanceText(r.stop)} from the entry.`);
  if (r.target) out.push(`Target ${distanceText(r.target)} from the entry.`);
  if (r.stop || r.target) out.push(`${r.stop && r.target ? "Both are" : r.stop ? "The stop is" : "The target is"} checked on each finished candle's high and low; the order goes then.`);
  if (r.from || r.to) out.push(`Entries${r.from ? ` from ${r.from}` : ""}${r.to ? ` until ${r.to}` : ""} ET.`);
  if (r.flatAt) out.push(`Flat at ${r.flatAt} ET.`);
  if (r.maxTrades) out.push(`At most ${r.maxTrades} trade${r.maxTrades > 1 ? "s" : ""} a day.`);
  if (r.waitAfterLossMin) out.push(`After a loss, waits ${r.waitAfterLossMin} minutes.`);
  return out;
}
export function describeSpec(s: StrategySpec): string[] {
  if (s.body.kind === "playbook") return s.body.text.split("\n").map((l) => l.replace(/#.*$/, "").trim()).filter(Boolean);
  if (s.body.kind === "rules") return describeRules(s.body.rules);
  return [`The built-in ${s.body.base} with these settings: ${Object.entries(s.body.params).map(([k, v]) => `${k} ${String(v)}`).join(", ")}.`];
}
