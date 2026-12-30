/**
 * One strategy behind every way of working on it (0.37.0, ADR-0031): what the script is, whatever the strategy is kept
 * as, and what the strategy is after the script or the drawing was changed. The page only shows what comes out of here.
 */
import { StrategyRules, type StrategyMark, type StrategySketch, type StrategySpec } from "@tp/contracts";
import type { ChartBar } from "@ta/shared";
import { drawBook, scriptAfter } from "../../../packages/strategies/src/playbook/draw.js";
import { type Match, parsePlaybook } from "../../../packages/strategies/src/playbook/lang.js";
import { withMatch, writeSketch } from "../../../packages/strategies/src/playbook/read.js";
import { playbookOf, toRules } from "../../../packages/strategies/src/playbook/same.js";
import { rulesFor } from "../../../packages/strategies/src/templates.js";

export type Body = StrategySpec["body"];
export const BLANK: StrategyRules = { indicators: [], long: [], short: [], exitLong: [], exitShort: [], onOpposite: "ignore" };
const nothing = (r: StrategyRules) => ![r.long, r.short, r.exitLong, r.exitShort, r.steps ?? []].some((x) => x.length);

/** Its playbook; or why there is none: a built-in only its own code can say, or rules somebody is still putting together. */
export function saying(b: Body): { text: string } | { not: "builtin" | "unfinished" } {
  if (b.kind === "builtin") return { not: "builtin" };
  if (b.kind === "rules" && nothing(b.rules)) return { text: "" };
  if (b.kind === "rules" && !StrategyRules.safeParse(b.rules).success) return { not: "unfinished" };
  return { text: playbookOf(b)! };
}
export const textOf = (b: Body): string | undefined => {
  const s = saying(b);
  return "text" in s ? s.text : undefined;
};
export const sketchOf = (b: Body): StrategySketch | undefined => (b.kind === "builtin" ? undefined : b.sketch);

/** Its rules; or why it cannot be said as rules. */
export function rulesOf(b: Body): { rules: StrategyRules } | { why: string } | undefined {
  if (b.kind === "rules") return { rules: b.rules };
  if (b.kind === "builtin") return undefined;
  if (!b.text.trim()) return { rules: BLANK };
  const { book, problems } = parsePlaybook(b.text);
  return problems.length ? { why: `line ${problems[0]!.line} of it is not finished: ${problems[0]!.message}` } : toRules(book);
}
/** A built-in with a tolerance, said without it. */
export function plainOf(b: Body): Body | undefined {
  if (b.kind !== "builtin") return undefined;
  const rules = rulesFor(b.base, { ...b.params, boundaryTolUsd: 0 } as Parameters<typeof rulesFor>[1]);
  return rules && { kind: "rules", rules };
}

const book = (text: string, sketch: StrategySketch | undefined): Body => ({ kind: "playbook", text, ...(sketch ? { sketch } : {}) });
export const withSketch = (b: Body, sketch: StrategySketch): Body => (b.kind === "builtin" ? b : { ...b, sketch });
/** With other rules: the drawing stays, and follows them. */
export const withRules = (b: Body, rules: StrategyRules): Body => ({ kind: "rules", rules, ...(sketchOf(b) ? { sketch: sketchOf(b)! } : {}) });
/** With another script. The same one, said again, changes nothing: rules stay rules. */
export const withText = (b: Body, text: string): Body => (textOf(b) === text ? b : book(text, sketchOf(b)));
export function withLooseness(b: Body, match: Match): Body {
  const text = textOf(b) ?? "";
  const sketch = sketchOf(b);
  // Rules are exact: saying so changes nothing for them.
  if (b.kind === "rules" && text.trim() && match === "exactly") return b;
  return book(text.trim() ? withMatch(text, match) : text, sketch && { ...sketch, match });
}
const written = (text: string, sketch: StrategySketch | undefined, old = false): string => {
  if (!sketch?.marks.some((k) => k.line)) return "";
  const { bands } = parsePlaybook(text).book;
  return writeSketch(sketch.marks, { bands: `bands ${bands.period} ${bands.mult}`, match: sketch.match, old });
};
/**
 * With another drawing. While the script is only what was drawn, it is written from the drawing as a whole. Once there
 * is more in it, by hand, from rules or from the coach, a mark changes its own line and no other.
 */
export function withDrawing(b: Body, sketch: StrategySketch, bars: ChartBar[]): Body {
  const text = textOf(b) ?? "";
  const was = sketchOf(b);
  const here = was && was.day === sketch.day && was.symbol === sketch.symbol ? was : undefined;
  const follows = !text.trim() || (!!here && (text === written(text, here) || text === written(text, here, true)));
  const next = follows ? written(text, sketch) : scriptAfter(text, here?.marks ?? [], sketch.marks);
  return withPlaces(next === text && b.kind === "rules" ? { ...b, sketch } : book(next, sketch), bars);
}
/**
 * The same strategy, with its drawing where the script does it on that day; nothing of the script changes here.
 * `more`: marks drawn earlier for lines that were gone, in case a line is there again.
 */
export function withPlaces(b: Body, bars: ChartBar[], more: readonly StrategyMark[] = []): Body {
  const sketch = sketchOf(b);
  if (!sketch) return b;
  const text = textOf(b);
  if (text === undefined) return b;
  const marks = text.trim() ? drawBook(text, bars, [...sketch.marks, ...more])?.marks : sketch.marks.filter((k) => !k.auto);
  if (!marks || JSON.stringify(marks) === JSON.stringify(sketch.marks)) return b;
  return withSketch(b, { ...sketch, marks });
}
/** Marks a person drew whose lines are not in the script any more. */
export const setAside = (was: readonly StrategyMark[], now: readonly StrategyMark[]): StrategyMark[] => was.filter((k) => !k.auto && k.line && !/^repeat /.test(k.line) && !now.some((x) => x.id === k.id));

/** What a person made of it: marks the platform put there are no work of theirs, and no change to save. */
export function asMade(s: StrategySpec): StrategySpec {
  const sketch = sketchOf(s.body);
  if (!sketch) return s;
  const marks = sketch.marks.filter((k) => !k.auto || k.note || k.labels || k.color || k.width || k.style).map(({ of: _of, ...k }) => k).sort((a, b) => (a.id < b.id ? -1 : 1));
  const { sketch: _s, ...body } = s.body as Exclude<Body, { kind: "builtin" }>;
  return { ...s, body: (marks.length ? { ...body, sketch: { ...sketch, from: 0, to: 0, marks } } : body) as Body };
}
/** One string for what a person made of a strategy: the same however it was put together. */
export const madeOf = (b: Body): string =>
  JSON.stringify(b, (k, v: unknown) => {
    if (k === "sketch") return ((v as StrategySketch).marks ?? []).filter((m) => !m.auto).map(({ of: _of, ...m }) => m).sort((x, y) => (x.id < y.id ? -1 : 1));
    return v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v;
  });
