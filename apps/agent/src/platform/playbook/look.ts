/**
 * What the coach asks to see, and what it draws (0.36.0). The coach's service never reaches the market data: it asks,
 * this page looks, as the person, and what is found goes back as text. What it draws is put on the person's own chart
 * by the same rules as a mark drawn by hand, and said to be wrong when it does not fit there.
 */
import type { PlaybookFindings, StrategyMark, StrategyResult, StrategySketch, StrategySpec } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { fillsOf } from "../../../packages/strategies/src/fills.js";
import { EVENTS, eventText } from "../../../packages/strategies/src/playbook/events.js";
import { condition, MATCHES, type Match, parsePlaybook } from "../../../packages/strategies/src/playbook/lang.js";
import { Market, startsAt } from "../../../packages/strategies/src/playbook/market.js";
import { allReadings, indexAt, readMark, withMatch } from "../../../packages/strategies/src/playbook/read.js";
import { sessionOpen } from "../../../packages/strategies/src/playbook/run.js";
import { playbookOf as oneText } from "../../../packages/strategies/src/playbook/same.js";
import { tradesOn } from "../../../packages/strategies/src/playbook/trade.js";

/** The strategy as a playbook, whatever it is kept as. */
const playbook = (b: StrategySpec["body"]) => oneText(b) ?? "";
export interface Api {
  day(symbol: string, day?: string): Promise<{ symbol: string; day: string; days: string[]; bars: ChartBar[] }>;
  find(text: string, symbol: string): Promise<PlaybookFindings>;
  test(what: { spec: StrategySpec }, o: { symbol: string; cost: number; from?: string; to?: string }): Promise<StrategyResult>;
}
export interface Desk {
  api: Api;
  symbol: string;
  spec: StrategySpec;
  cost: number;
  found: (f: PlaybookFindings) => string;
}
type Ask = Record<string, unknown>;
export const SEES = ["days", "day", "find", "test", "compare", "trades", "readings"] as const;
const r2 = (x: number) => (Number.isFinite(x) ? String(Math.round(x * 100) / 100) : "-");
const HM = /^\d{2}:\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const str = (x: unknown) => (typeof x === "string" ? x : undefined);

/** The order the marks are numbered in, on the chart and for the coach. */
export const numbered = (marks: readonly StrategyMark[]) => [...marks].sort((a, b) => Math.min(a.t1, a.t2) - Math.min(b.t1, b.t2));
const textOf = (d: Desk, a: Ask) => {
  const t = str(a.text) ?? playbook(d.spec.body);
  if (!t?.trim()) throw new Error("there is no playbook in the editor: send one as \"text\"");
  const [p] = parsePlaybook(t).problems;
  if (p) throw new Error(`line ${p.line} of the playbook: ${p.message}`);
  return t;
};
const specOf = (d: Desk, a: Ask): StrategySpec => (str(a.text) || d.spec.body.kind !== "builtin" ? { ...d.spec, name: d.spec.name.trim() || "Tried", kept: undefined, body: { kind: "playbook", text: textOf(d, a) } } : { ...d.spec, kept: undefined, name: d.spec.name.trim() || "Tried" }) as StrategySpec;
const result = (r: StrategyResult) => `${JSON.stringify(r.all)}. Day by day: ${r.daily.map((x) => `${x.day} ${x.trades} trades $${x.pl}`).join("; ")}.`;

async function see(d: Desk, a: Ask): Promise<string> {
  const symbol = str(a.symbol) ?? d.symbol;
  const day = str(a.day);
  if (day !== undefined && !DAY.test(day)) throw new Error('"day" is written 2026-12-09');
  switch (a.see) {
    case "days": {
      const { days } = await d.api.day(symbol);
      const out: string[] = [];
      for (const x of days) {
        const { bars } = await d.api.day(symbol, x);
        const s = bars.slice(sessionOpen(bars)).filter((b) => startsAt(b.time) >= "09:30");
        if (!s.length) continue;
        const [hi, lo] = [Math.max(...s.map((b) => b.high)), Math.min(...s.map((b) => b.low))];
        const at = (v: number, k: "high" | "low") => startsAt(s.find((b) => b[k] === v)!.time);
        const way = s.slice(1).reduce((n, b, i) => n + Math.abs(b.close - s[i]!.close), 0);
        out.push(`${x}: open ${r2(s[0]!.open)}, close ${r2(s.at(-1)!.close)}, high ${r2(hi)} at ${at(hi, "high")}, low ${r2(lo)} at ${at(lo, "low")}, volume ${Math.round(s.reduce((n, b) => n + b.volume, 0) / 1000)}k, ${r2((100 * Math.abs(s.at(-1)!.close - s[0]!.open)) / (way || 1))}% of its back and forth was way made, ${s.length} candles${s[0] !== bars[0] ? ` and ${bars.length - s.length} before the open` : ", none before the open"}`);
      }
      return `The stored days of ${symbol}:\n${out.join("\n")}`;
    }
    case "day": {
      const got = await d.api.day(symbol, day);
      const { bars } = got;
      const { book } = parsePlaybook(playbook(d.spec.body));
      const open = sessionOpen(bars);
      const m = new Market(book.bands).see(bars, open);
      const from = HM.test(str(a.from) ?? "") ? str(a.from)! : "09:30";
      const to = HM.test(str(a.to) ?? "") ? str(a.to)! : "16:00";
      const rows = bars.flatMap((b, j) => {
        const t = startsAt(b.time);
        if (t < from || t > to) return [];
        const names = j > 0 ? EVENTS.filter((e) => e.group !== "State").flatMap((e) => (e.down ? [true, false] : [true]).filter((up) => e.is(m, j, up, 0) && (e.group !== "Structure" || !e.is(m, j - 1, up, 0))).map((up) => eventText(e.id, up))) : [];
        const x = m.band(j);
        return [`${t} ${[b.open, b.high, b.low, b.close].map(r2).join(" ")} ${b.volume} | ${[x.upper, x.middle, x.lower, m.value({ k: "ema", n: 9 }, j), m.value({ k: "ema", n: 20 }, j), m.value({ k: "vwap" }, j), m.atr(j)].map(r2).join(" ")}${names.length ? ` | ${names.join(", ")}` : ""}`];
      });
      if (!rows.length) throw new Error(`${got.day} has no candles from ${from} to ${to}`);
      return `${symbol}, ${got.day}, ${from} to ${to}. Each line: time, open high low close, volume | upper band, middle, lower band (${book.bands.period}, ${book.bands.mult}), ema 9, ema 20, vwap, atr | what has a name there (structure when it begins):\n${rows.join("\n")}`;
    }
    case "find":
      return d.found(await d.api.find(textOf(d, a), symbol));
    case "test": {
      const range = { ...(DAY.test(str(a.from) ?? "") ? { from: str(a.from)! } : {}), ...(DAY.test(str(a.to) ?? "") ? { to: str(a.to)! } : {}) };
      const r = await d.api.test({ spec: specOf(d, a) }, { symbol, cost: d.cost, ...range });
      return `Test on ${r.all.days} stored days of ${symbol}${range.from ? ` from ${range.from}` : ""}${range.to ? ` to ${range.to}` : ""}, ${d.spec.qty} shares, ${fillsOf(r)}: ${result(r)}`;
    }
    case "compare": {
      const t = textOf(d, a);
      const out = [];
      for (const m of MATCHES) {
        const f = await d.api.find(withMatch(t, m), symbol);
        out.push(...f.setups.map((s) => `${m}: "${s.name}"${s.side ? ` (${s.side})` : ""} found ${s.found} times on ${f.days} days${s.expect ? `, ${s.expect.hits} of ${s.expect.of} did what is expected (95% range ${s.expect.range.join(" to ")}); from any candle there ${s.expect.base.hits} of ${s.expect.base.of}` : ""}`));
      }
      return `The same playbook, looked for four ways:\n${out.join("\n")}`;
    }
    case "trades": {
      const got = await d.api.day(symbol, day);
      const spec = specOf(d, a);
      if (spec.body.kind !== "playbook") throw new Error("trades are shown for playbooks");
      const t = tradesOn(spec.body.text, spec.qty, got.bars, d.cost);
      const px = (x: number | undefined) => (x === undefined ? "none" : r2(x));
      return `Its trades on ${symbol}, ${got.day}: ${t.length ? "" : "none."}\n${t.map((x) => `${x.side}: decided when ${startsAt(got.bars[x.decided]!.time)} closed, in at ${r2(x.entry)} (as ${startsAt(got.bars[x.in]!.time)} opened), stop ${px(x.stop)}, meant to get to ${px(x.aim)}${x.aimAt ? ` (${x.aimAt})` : ""}, out at ${r2(x.exit)} (as ${startsAt(got.bars[x.out]!.time)} opened, ${x.exitWhy}), $${r2(x.pl)}`).join("\n")}`;
    }
    case "readings": {
      const sketch = d.spec.body.kind === "builtin" ? undefined : d.spec.body.sketch;
      const k = numbered(sketch?.marks ?? [])[Number(a.mark) - 1];
      if (!sketch || !k) throw new Error(`there is no mark ${String(a.mark)} on the chart`);
      const { bars } = await d.api.day(sketch.symbol, sketch.day);
      const { book } = parsePlaybook(playbook(d.spec.body));
      const m = new Market(book.bands).see(bars, sessionOpen(bars));
      return `Mark ${String(a.mark)} can be read as, the closest first: ${readMark(m, k).map((r) => `"${r.line}" (${r.why})`).join("; ")}.\nAlso true there: ${allReadings(m, k).flatMap((g) => g.items.filter((i) => i.here).map((i) => i.line)).join("; ")}.`;
    }
    default:
      throw new Error(`"see" is one of ${SEES.join(", ")}`);
  }
}
/** Everything it asked for, in order; what cannot be shown says why, and does not stop the rest. */
export async function look(d: Desk, asks: unknown): Promise<{ text: string; seen: string[]; failed: number }> {
  const list = (Array.isArray(asks) ? asks : [asks]) as Ask[];
  const out: string[] = [];
  const seen: string[] = [];
  let failed = 0;
  for (const a of list) {
    const what = `${String(a?.see)}${str(a?.day) ? ` ${str(a.day)}` : ""}${a?.mark ? ` ${String(a.mark)}` : ""}`;
    try {
      out.push(await see(d, a ?? {}));
      seen.push(what);
    } catch (e) {
      failed++;
      seen.push(`${what}: ${(e as Error).message}`);
      out.push(`"${what}" could not be shown: ${(e as Error).message}.`);
    }
  }
  return { text: out.join("\n\n"), seen, failed };
}

const KINDS = ["move", "point", "area", "in", "out", "expect"] as const;
const STYLES = ["solid", "dashed", "dotted"] as const;
/**
 * The coach's changes to a drawing. `marks` are new ones, or, with "no", changes to that one; `remove`: numbers; `clear`:
 * everything first. Times are HH:MM of the day, prices dollars, and a price left out is the candle's close.
 */
export function drawFor(edit: Ask, was: StrategySketch | undefined, got: { symbol: string; day: string; bars: ChartBar[] }, bands: { period: number; mult: number }): { sketch: StrategySketch } | { error: string } {
  const { bars } = got;
  if (!bars.length) return { error: `${got.day} has no candles` };
  const m = new Market(bands).see(bars, sessionOpen(bars));
  const here = was && was.day === got.day && was.symbol === got.symbol && edit.clear !== true ? was : undefined;
  const old = numbered(here?.marks ?? []);
  const errors: string[] = [];
  const at = (x: unknown, what: string): number | undefined => {
    const s = str(x);
    if (!s || !HM.test(s)) return void errors.push(`${what} is a time such as "09:35"`);
    const i = bars.findIndex((b) => startsAt(b.time) === s);
    // Nothing traded in that minute: the nearest candle there is.
    if (i >= 0) return i;
    const near = bars.findIndex((b) => startsAt(b.time) > s);
    return near < 0 ? bars.length - 1 : near;
  };
  const gone = new Set((Array.isArray(edit.remove) ? edit.remove : []).map(Number));
  for (const n of gone) if (!old[n - 1]) errors.push(`there is no mark ${n} to remove`);
  const marks = new Map(old.map((k, i) => [i + 1, k]));
  for (const n of gone) marks.delete(n);
  const fresh: StrategyMark[] = [];
  (Array.isArray(edit.marks) ? (edit.marks as Ask[]) : []).forEach((x, i) => {
    const no = x.no === undefined ? undefined : Number(x.no);
    const prev = no === undefined ? undefined : marks.get(no);
    const what = no === undefined ? `new mark ${i + 1}` : `mark ${no}`;
    if (no !== undefined && !prev) return void errors.push(`there is no mark ${no}`);
    const kind = KINDS.find((k) => k === (x.kind ?? prev?.kind));
    if (!kind) return void errors.push(`${what}: "kind" is one of ${KINDS.join(", ")}`);
    const n0 = errors.length;
    const i1 = x.from === undefined && prev ? indexAt(bars, prev.t1) : at(x.from, `${what}: "from"`);
    const single = kind !== "move" && kind !== "area" && !(kind === "in" && (x.to !== undefined || (prev?.kind === "in" && prev.t1 !== prev.t2)));
    const i2 = single ? i1 : x.to === undefined && prev ? indexAt(bars, prev.t2) : at(x.to, `${what}: "to"`);
    if (errors.length > n0 || i1 === undefined || i2 === undefined) return;
    if (!single && Math.abs(i2 - i1) < 2) return void errors.push(`${what}: an arrow or an oval spans three candles or more`);
    const price = (v: unknown, before: number | undefined, moved: boolean, c: number) => (typeof v === "number" && Number.isFinite(v) ? v : before !== undefined && !moved ? before : c);
    const w = bars.slice(Math.min(i1, i2), Math.max(i1, i2) + 1);
    // An oval without prices goes round what traded there.
    const [c1, c2] = kind === "area" ? [Math.max(...w.map((b) => b.high)), Math.min(...w.map((b) => b.low))] : [bars[i1]!.close, bars[i2]!.close];
    const p1 = price(x.at, prev?.p1, x.from !== undefined || x.to !== undefined, c1);
    const p2 = single ? p1 : price(x.toAt, prev?.p2, x.from !== undefined || x.to !== undefined, c2);
    const side = x.side === "long" || x.side === "short" ? x.side : (prev?.side ?? (kind === "in" || kind === "out" || kind === "expect" ? "long" : undefined));
    const base = { kind, ...(side && (kind === "in" || kind === "out" || kind === "expect") ? { side } : {}), t1: bars[i1]!.time, p1: Number(p1.toFixed(4)), t2: bars[i2]!.time, p2: Number(p2.toFixed(4)) };
    let line = x.line === null ? "" : (str(x.line)?.trim() ?? (prev && x.from === undefined && x.to === undefined && x.kind === undefined ? prev.line : undefined));
    if (line && !/^repeat /.test(line)) {
      try {
        condition(line);
      } catch (e) {
        return void errors.push(`${what}: "${line}": ${(e as Error).message}`);
      }
    }
    line ??= readMark(m, base)[0]?.line;
    const labels = Array.isArray(x.labels) ? x.labels.map(String).map((l) => l.trim().slice(0, 40)).filter(Boolean).slice(0, 8) : prev?.labels;
    const note = x.note === null ? undefined : (str(x.note)?.slice(0, 300) ?? prev?.note);
    const color = /^#[0-9a-f]{6}$/i.test(str(x.color) ?? "") ? str(x.color)!.toLowerCase() : prev?.color;
    const width = [1, 2, 3, 4].includes(Number(x.width)) ? Number(x.width) : prev?.width;
    const style = STYLES.find((s) => s === x.style) ?? prev?.style;
    const match = MATCHES.find((s) => s === x.match) ?? prev?.match;
    const k: StrategyMark = { id: prev?.id ?? Math.random().toString(36).slice(2, 8), ...base, ...(line !== undefined ? { line } : {}), ...(note ? { note } : {}), ...(labels?.length ? { labels } : {}), ...(color ? { color } : {}), ...(width ? { width } : {}), ...(style ? { style } : {}), ...(match ? { match } : {}), ...(prev?.of ? { of: prev.of } : {}), ...(prev?.auto && x.from === undefined && x.to === undefined && x.at === undefined ? { auto: true as const } : {}) };
    if (no !== undefined) marks.set(no, k);
    else {
      // One way in a side: a new one takes the old one's place, as when drawn by hand.
      if (kind === "in" || kind === "expect") {
        const same = [...marks].filter(([, o]) => o.kind === kind && o.side === k.side);
        if (same.length === 1) marks.delete(same[0]![0]);
        for (let q = fresh.length - 1; q >= 0; q--) if (fresh[q]!.kind === kind && fresh[q]!.side === k.side) fresh.splice(q, 1);
      }
      fresh.push(k);
    }
  });
  if (errors.length) return { error: errors.slice(0, 6).join("; ") };
  const all = [...marks.values(), ...fresh];
  if (all.length > 40) return { error: "a drawing has 40 marks at most" };
  const match = MATCHES.find((x) => x === edit.match) ?? here?.match ?? was?.match ?? ("closely" as Match);
  const ends = all.flatMap((k) => [indexAt(bars, k.t1), indexAt(bars, k.t2)]);
  // What it drew has to be in view.
  const [a, b] = here && here.to > here.from ? [indexAt(bars, here.from), indexAt(bars, here.to)] : [Math.min(...ends) - 20, Math.max(...ends) + 40];
  const [lo, hi] = ends.length ? [Math.max(0, Math.min(a, Math.min(...ends) - 5)), Math.min(bars.length - 1, Math.max(b, Math.max(...ends) + 5))] : [0, 0];
  return { sketch: { symbol: got.symbol, day: got.day, from: ends.length ? bars[lo]!.time : 0, to: ends.length ? bars[hi]!.time : 0, marks: all, match } };
}
