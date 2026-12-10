// The editor's own state, stored beside a version's kept parts (plan task PTa, decisions 5 to 9): its
// exact shape, a reader that refuses anything else and never throws, its two bounds pinned to
// clips.ts's own, and the largest state measured against the renders route's and the stored edit's
// 64 KiB. Every case below starts from a JSON copy of GOOD and changes one thing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { MAX_KEPT_SPANS, readKeptSpans } from "@/lib/media/clips";
import { EDITOR_STATE_MAX_SPANS, EDITOR_STATE_VERSION, PAUSE_LEVEL_MAX, readEditorState } from "@/lib/media/editor-state";
import { consoleUses, nodesOf, parse, throwsWithoutFixedMessage } from "../player/fixtures/scan-rules";
import { E1_STATE } from "../video/fixtures/editor-frames";
import { loadsFrom, SRC } from "./fixtures/module-graph";

type SpanJson = { startMs: number; endMs: number };
type StateJson = { v: number; trim: SpanJson; cuts: SpanJson[]; pauses: { on: boolean; level: number; spans: SpanJson[] } };
type Case = readonly [string, unknown];

const GOOD: StateJson = {
  v: 1,
  trim: { startMs: 4000, endMs: 751000 },
  cuts: [{ startMs: 192000, endMs: 245000 }],
  pauses: { on: true, level: 10, spans: [{ startMs: 46421, endMs: 54031 }, { startMs: 94364, endMs: 100452 }] },
};

const copy = (): StateJson => JSON.parse(JSON.stringify(GOOD)) as StateJson;
const without = (key: string): unknown => Object.fromEntries(Object.entries(copy()).filter(([name]) => name !== key));
const withPauses = (change: Readonly<Record<string, unknown>>): unknown => {
  const state = copy();
  return { ...state, pauses: { ...state.pauses, ...change } };
};
const withSpans = (spans: unknown): unknown => withPauses({ spans });
const span = (startMs: number, endMs: number): SpanJson => ({ startMs, endMs });
// count spans of 5 ms, one every 10 ms from the given start: in order and apart.
const spanList = (count: number, from = 0): SpanJson[] => Array.from({ length: count }, (_, i) => span(from + 10 * i, from + 10 * i + 5));
// A list whose first item is a hole, which map and every would skip.
const holed = (): unknown[] => {
  const list: unknown[] = new Array(2);
  list[1] = span(0, 1000);
  return list;
};

// The places a span sits: the trim, the first cut and the first pause span, the rest kept.
const PLACES: ReadonlyArray<readonly [string, (value: unknown) => unknown]> = [
  ["trim", (value) => ({ ...copy(), trim: value })],
  ["cuts[0]", (value) => ({ ...copy(), cuts: [value] })],
  ["pauses.spans[0]", (value) => withSpans([value, ...copy().pauses.spans.slice(1)])],
];

const NOT_STATES: readonly Case[] = [
  ["null", null], ["undefined", undefined], ["7", 7], ['"x"', "x"], ["true", true], ["[]", []], ["[GOOD]", [copy()]],
  ["v 2", { ...copy(), v: 2 }], ["v 0", { ...copy(), v: 0 }], ['v "1"', { ...copy(), v: "1" }], ["v missing", without("v")],
  ["an extra key", { ...copy(), extra: true }],
  ['"cut" for "cuts"', { ...(without("cuts") as object), cut: copy().cuts }],
  ["an own __proto__", JSON.parse(`{"__proto__":{},${JSON.stringify(GOOD).slice(1)}`) as unknown],
];

const BAD_SPANS: readonly Case[] = [
  ["endMs missing", { startMs: 0 }], ["a third key", { startMs: 0, endMs: 1000, extra: 1 }],
  ["startMs -1", span(-1, 1000)], ["startMs 1.5", span(1.5, 1000)], ['startMs "0"', { startMs: "0", endMs: 1000 }],
  ["startMs null", { startMs: null, endMs: 1000 }],
  ["endMs equal to startMs", span(1000, 1000)], ["endMs below startMs", span(1000, 999)], ["endMs 360,000,000", span(0, 360_000_000)],
  ["startMs NaN", span(NaN, 1000)], ["endMs Infinity", span(0, Infinity)],
  ["the span null", null], ["the span [0, 1000]", [0, 1000]],
];

const BAD_PLACED: readonly Case[] = PLACES.flatMap(([place, put]) => BAD_SPANS.map(([what, value]): Case => [`${what} at ${place}`, put(value)]));

const BAD_ORDER: readonly Case[] = [
  ["cuts out of order by start", { ...copy(), cuts: [span(5000, 6000), span(4000, 7000)] }],
  ["pause spans that overlap", withSpans([span(0, 1000), span(999, 2000)])],
  ["pause spans out of order", withSpans([span(2000, 3000), span(0, 1000)])],
  ["cuts {}", { ...copy(), cuts: {} }], ["cuts null", { ...copy(), cuts: null }], ['cuts "x"', { ...copy(), cuts: "x" }],
  ["spans {}", withSpans({})], ["spans null", withSpans(null)], ['spans "x"', withSpans("x")],
  ["cuts with a hole", { ...copy(), cuts: holed() }], ["spans with a hole", withSpans(holed())],
];

const BAD_PAUSES: readonly Case[] = [
  ["pauses null", { ...copy(), pauses: null }], ["pauses missing", without("pauses")], ["pauses with an extra key", withPauses({ extra: 1 })],
  ['on "true"', withPauses({ on: "true" })], ["on 1", withPauses({ on: 1 })], ["on null", withPauses({ on: null })],
  ["level -1", withPauses({ level: -1 })], ["level 21", withPauses({ level: 21 })], ["level 2.5", withPauses({ level: 2.5 })],
  ['level "10"', withPauses({ level: "10" })], ["level NaN", withPauses({ level: NaN })], ["level null", withPauses({ level: null })],
];

const TOO_MANY: readonly Case[] = [
  ["1000 cuts and 1 span", { ...copy(), cuts: spanList(1000), pauses: { on: true, level: 10, spans: spanList(1) } }],
  ["1 cut and 1000 spans", { ...copy(), cuts: spanList(1), pauses: { on: true, level: 10, spans: spanList(1000) } }],
  ["1001 cuts", { ...copy(), cuts: spanList(1001), pauses: { on: false, level: 10, spans: [] } }],
];

const THOUSAND: unknown = { ...copy(), cuts: spanList(600), pauses: { on: true, level: 10, spans: spanList(400) } };

const isFrozenThrough = (state: StateJson): boolean =>
  [state, state.trim, state.cuts, ...state.cuts, state.pauses, state.pauses.spans, ...state.pauses.spans].every((part) => Object.isFrozen(part));

describe("readEditorState", () => {
  it("takes the exact shape and gives a frozen copy that shares nothing with what it read", () => {
    const input = copy();
    const read = readEditorState(input) as unknown as StateJson;
    expect(read).toEqual(GOOD);
    expect(isFrozenThrough(read)).toBe(true);
    const pairs: ReadonlyArray<readonly [unknown, unknown]> = [
      [read, input], [read.trim, input.trim], [read.cuts, input.cuts], [read.cuts[0], input.cuts[0]], [read.pauses, input.pauses],
      [read.pauses.spans, input.pauses.spans], [read.pauses.spans[0], input.pauses.spans[0]], [read.pauses.spans[1], input.pauses.spans[1]],
    ];
    expect(pairs.map(([mine, theirs]) => mine === theirs)).toEqual(pairs.map(() => false));
    expect(Object.keys(read).sort()).toEqual(["cuts", "pauses", "trim", "v"]);
    expect(readEditorState(E1_STATE)).toEqual(E1_STATE);
  });

  it("takes everything the editor can store", () => {
    const taken: readonly Case[] = [
      ["cuts []", { ...copy(), cuts: [] }],
      ["cuts that overlap", { ...copy(), cuts: [span(0, 10000), span(5000, 20000)] }],
      ["two cuts with one start", { ...copy(), cuts: [span(0, 1000), span(0, 2000)] }],
      ["pause spans that touch", withSpans([span(0, 1000), span(1000, 2000)])],
      ["on false with spans []", withPauses({ on: false, spans: [] })],
      ["level 0", withPauses({ level: 0 })], ["level 20", withPauses({ level: 20 })],
      ...PLACES.map(([place, put]): Case => [`a span of 1 ms at ${place}`, put(span(0, 1))]),
      ["a trim ending at 359,999,999", { ...copy(), trim: span(4000, 359_999_999) }],
      ["600 cuts and 400 spans", THOUSAND],
    ];
    expect(taken.map(([what, value]) => [what, readEditorState(value)])).toEqual(taken.map(([what, value]) => [what, value]));
  });

  it("refuses a value that is not an object of exactly v, trim, cuts and pauses", () => {
    expect(NOT_STATES.map(([what, value]) => [what, readEditorState(value)])).toEqual(NOT_STATES.map(([what]) => [what, null]));
  });

  it("refuses a span that is not exactly whole milliseconds from 0 to under 100 hours with its end after its start", () => {
    // Each place takes a good span, so each refusal below is the bad span's own.
    expect(PLACES.map(([place, put]) => [place, readEditorState(put(span(0, 1000))) === null])).toEqual(PLACES.map(([place]) => [place, false]));
    expect(BAD_PLACED.map(([what, value]) => [what, readEditorState(value)])).toEqual(BAD_PLACED.map(([what]) => [what, null]));
  });

  it("refuses cuts out of order by start, and pause spans that overlap or are out of order", () => {
    expect(BAD_ORDER.map(([what, value]) => [what, readEditorState(value)])).toEqual(BAD_ORDER.map(([what]) => [what, null]));
  });

  it("refuses pauses that are not exactly on, level and spans", () => {
    expect(BAD_PAUSES.map(([what, value]) => [what, readEditorState(value)])).toEqual(BAD_PAUSES.map(([what]) => [what, null]));
  });

  it("holds the cuts and the pause spans together to 1000", () => {
    expect(TOO_MANY.map(([what, value]) => [what, readEditorState(value)])).toEqual(TOO_MANY.map(([what]) => [what, null]));
    expect(readEditorState(THOUSAND)).toEqual(THOUSAND);
  });

  it("never throws", () => {
    const throwingTrim = Object.defineProperty(without("trim") as object, "trim", {
      enumerable: true,
      get: (): never => {
        throw new Error("a getter that throws");
      },
    });
    const throwingKeys = new Proxy(copy(), {
      ownKeys: (): never => {
        throw new Error("an ownKeys trap that throws");
      },
    });
    const values = [...NOT_STATES, ...BAD_PLACED, ...BAD_ORDER, ...BAD_PAUSES, ...TOO_MANY].map(([, value]) => value);
    for (const value of [...values, throwingTrim, throwingKeys]) {
      expect(() => readEditorState(value)).not.toThrow();
      expect(readEditorState(value)).toBeNull();
    }
  });

  it("its bounds are clips.ts's own", () => {
    expect(EDITOR_STATE_MAX_SPANS).toBe(MAX_KEPT_SPANS);
    for (const endMs of [359_999_999, 360_000_000]) {
      const takes = readEditorState({ ...copy(), trim: span(0, endMs) }) !== null;
      expect([endMs, takes]).toEqual([endMs, readKeptSpans([span(0, endMs)]) !== null]);
    }
    expect([EDITOR_STATE_VERSION, PAUSE_LEVEL_MAX]).toEqual([1, 20]);
  });

  it("the largest state, with the largest body, fits the renders route's 64 KiB and the stored edit's 64 KiB", () => {
    const state = {
      v: 1,
      trim: span(300_000_000, 359_999_999),
      cuts: Array.from({ length: 900 }, (_, i) => span(300_000_000 + 50 * i, 300_000_000 + 50 * i + 10)),
      pauses: { on: true, level: 20, spans: Array.from({ length: 100 }, (_, i) => span(350_000_000 + 100 * i, 350_000_000 + 100 * i + 50)) },
    };
    expect(readEditorState(state)).not.toBeNull();
    const kept = Array.from({ length: 100 }, (_, i) => span(300_000_000 + 500_000 * i, 300_000_000 + 500_000 * i + 250_000));
    const length = JSON.stringify({ kept, editor: state }).length;
    // renders/route.ts's BODY_MAX_BYTES and repository.ts's EDIT_MAX_CHARS, both 64 KiB; JSON of numbers is ASCII.
    expect(length).toBeLessThan(65_536);
    expect(length).toBe(44_125);
  });
});

describe("editor-state.ts", () => {
  const file = join(SRC, "lib", "media", "editor-state.ts");

  it("it loads nothing when it runs, uses no console and holds no throw, so the player folder may load it", () => {
    expect(loadsFrom(file)).toEqual({ files: [file], packages: [] });
    const source = parse(file, readFileSync(file, "utf8"));
    expect(consoleUses(source)).toEqual([]);
    expect(throwsWithoutFixedMessage(source)).toEqual([]);
    expect(nodesOf(source).filter(ts.isThrowStatement)).toEqual([]);
  });
});
