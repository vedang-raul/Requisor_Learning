// Kept spans and the InputClippings they become (E1, decisions 2 and 3). A span is whole
// milliseconds of the original, start included and end excluded. Frames are counted at a fixed
// 30 per second: a start rounds down to its frame, an end rounds up to the first frame not kept,
// and EndTimecode is the frame before it, since MediaConvert includes both ends of a clip.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import {
  CLIP_FRAMES_PER_SECOND,
  MAX_INPUT_CLIPPINGS,
  MAX_KEPT_SPANS,
  MIN_KEPT_SPAN_MS,
  frameTimecode,
  inputClippingsOf,
  keptClipWindows,
  keptFrameCount,
  keptMsOf,
  normalizeKeptSpans,
  readKeptSpans,
  type KeptSpan,
} from "@/lib/media/clips";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { moduleReferences } from "./fixtures/module-references";

type Named = readonly [label: string, spans: readonly KeptSpan[]];

const span = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });

/** What a merge keeps: the first span's start and the last one's end, the tutor's own numbers. */
const joined = (first: KeptSpan, last: KeptSpan): KeptSpan => span(first.startMs, last.endMs);

/** count spans of 500 ms, 500 ms apart: in order, and too far apart for any merge but the smallest-gap one. */
const spaced = (count: number): readonly KeptSpan[] =>
  Array.from({ length: count }, (_, index) => span(index * 1000, index * 1000 + 500));

// Spans of 1,003 ms from 7 ms on, with the given gaps between them, so most starts and ends fall
// between frames, where a frame-rounded number would show. Every gap is over two frames (67 ms),
// so only the smallest-gap rule can close one.
const LENGTH_MS = 1003;
function withGaps(gaps: readonly number[]): readonly KeptSpan[] {
  const starts = gaps.reduce<readonly number[]>((list, gap) => [...list, list[list.length - 1] + LENGTH_MS + gap], [7]);
  return starts.map((startMs) => span(startMs, startMs + LENGTH_MS));
}

const C3_INPUTS: readonly Named[] = [
  ["touching spans", [span(0, 1000), span(1000, 2000)]],
  ["spans 20 ms apart, in touching frames", [span(0, 1000), span(1020, 2000)]],
  ["spans 10 ms apart, sharing frame 30", [span(0, 1010), span(1020, 2000)]],
  // The end falls inside frame 30, so frame 31 is the first not kept: the next span starts there.
  ["a mid-frame end and a start in the next frame", [span(0, 1010), span(1040, 2000)]],
  ["spans with a one-frame gap", [span(0, 1000), span(1034, 2000)]],
];

// 101 spans whose two smallest gaps, 150 ms after spans 20 and 60, are equal.
const TIE_101 = withGaps(Array.from({ length: 100 }, (_, index) => (index === 20 || index === 60 ? 150 : 997)));

// 150 spans: the gaps after spans 1, 3, ..., 99 are the 50 smallest (199 down to 101 ms), and the
// other 99 are a second or more, each a different size.
const SPANS_150 = withGaps(Array.from({ length: 149 }, (_, index) => (index % 2 === 1 && index < 100 ? 200 - index : 1000 + index)));
// So spans 1 and 2, 3 and 4, ..., 99 and 100 merge: span 0, 50 pairs, then spans 101 to 149.
const HAND_BUILT_100: readonly KeptSpan[] = [
  SPANS_150[0],
  ...Array.from({ length: 50 }, (_, pair) => joined(SPANS_150[2 * pair + 1], SPANS_150[2 * pair + 2])),
  ...SPANS_150.slice(101),
];

// 1,500 spans in 100 groups of 15: the 99 gaps between groups are 5 seconds or more, and the 1,400
// inside them 100 to 140 ms.
const SPANS_1500 = withGaps(Array.from({ length: 1499 }, (_, index) => (index % 15 === 14 ? 5000 + index : 100 + (index % 5) * 10)));
const GROUPS_OF_15: readonly KeptSpan[] = Array.from({ length: 100 }, (_, group) =>
  joined(SPANS_1500[15 * group], SPANS_1500[15 * group + 14]));

// The head's spans, then spans of 1,000 ms 5 seconds apart, up to 101 in all: one merge to make,
// and every filler gap far larger than the head's, however a gap might be measured.
function withFillers(head: readonly KeptSpan[]): readonly KeptSpan[] {
  const from = head[head.length - 1].endMs + 5000;
  return [...head, ...Array.from({ length: 101 - head.length }, (_, index) => span(from + index * 6000, from + index * 6000 + 1000))];
}

// A 100 ms gap before a 10-second span, and a 150 ms gap before a 300 ms span.
const UNEQUAL = withFillers([span(0, 1000), span(1100, 11_100), span(16_100, 17_100), span(17_250, 17_550)]);
// A 100 ms gap over three frames (30 to 32), and a 110 ms gap over two (61 and 62): 2,001 ms ends
// inside frame 60, and 2,111 ms starts in frame 63.
const MS_NOT_FRAMES = withFillers([span(0, 1000), span(1100, 2001), span(2111, 3000)]);
// A 60 ms gap whose frames touch (1,001 ms ends inside frame 30, and 1,061 ms starts in frame 31),
// and a 40 ms gap whose frames don't (frame 60 is cut).
const TOUCHING_FIRST = withFillers([span(0, 1001), span(1061, 2000), span(2040, 3000)]);

/** A timecode's frame, counted from 0: HH:MM:SS:FF at 30 frames a second. */
const frameOf = (code: string): number => {
  const [hours, minutes, seconds, frames] = code.split(":").map(Number);
  return ((hours * 60 + minutes) * 60 + seconds) * 30 + frames;
};

// The lists the merge tests use, and 1,001 spans, which only the exports below take.
const WINDOW_LISTS: readonly Named[] = [
  ...C3_INPUTS,
  ["101 spans with a tie", TIE_101],
  ["150 spans", SPANS_150],
  ["1,500 spans", SPANS_1500],
  ["spans of unequal lengths", UNEQUAL],
  ["gaps whose milliseconds and frames disagree", MS_NOT_FRAMES],
  ["a gap whose frames touch and a smaller one whose frames don't", TOUCHING_FIRST],
  ["1,001 spans", spaced(1001)],
];

it("frame timecodes at 30 fps: a start rounds down, an end rounds up and is included", () => {
  expect(CLIP_FRAMES_PER_SECOND).toBe(30);
  expect([[span(1050, 2000)], [span(0, 200)], [span(1, 201)]].map((spans) => inputClippingsOf(spans))).toEqual([
    [{ StartTimecode: "00:00:01:01", EndTimecode: "00:00:01:29" }],
    [{ StartTimecode: "00:00:00:00", EndTimecode: "00:00:00:05" }],
    [{ StartTimecode: "00:00:00:00", EndTimecode: "00:00:00:06" }],
  ]);
});

it("frameTimecode writes two digits each", () => {
  expect([0, 29, 30, 1800, 108_000, 432_030].map((frame) => frameTimecode(frame))).toEqual([
    "00:00:00:00", "00:00:00:29", "00:00:01:00", "00:01:00:00", "01:00:00:00", "04:00:01:00",
  ]);
  const hundredHours = 100 * 3600 * 30;
  expect(frameTimecode(hundredHours - 1)).toBe("99:59:59:29");
  const refused = [-1, 1.5, Number.NaN, hundredHours].map((frame) => [frame, isRefusalOf(thrownBy(() => frameTimecode(frame)), "frame")]);
  expect(refused).toEqual([[-1, true], [1.5, true], [Number.NaN, true], [hundredHours, true]]);
});

it("merges spans whose frames touch or overlap, and keeps a one-frame gap", () => {
  expect(C3_INPUTS.map(([label, spans]) => [label, normalizeKeptSpans(spans)])).toEqual([
    ["touching spans", [span(0, 2000)]],
    ["spans 20 ms apart, in touching frames", [span(0, 2000)]],
    ["spans 10 ms apart, sharing frame 30", [span(0, 2000)]],
    ["a mid-frame end and a start in the next frame", [span(0, 2000)]],
    ["spans with a one-frame gap", [span(0, 1000), span(1034, 2000)]],
  ]);
});

describe("merges the smallest gaps first, the earliest on a tie, until 100 spans remain", () => {
  it("101 spans with two equal smallest gaps merge the earlier one", () => {
    expect(MAX_INPUT_CLIPPINGS).toBe(100);
    expect(normalizeKeptSpans(TIE_101)).toEqual([...TIE_101.slice(0, 20), joined(TIE_101[20], TIE_101[21]), ...TIE_101.slice(22)]);
  });

  it("150 spans give a hand-built 100-span list", () => {
    expect(normalizeKeptSpans(SPANS_150)).toEqual(HAND_BUILT_100);
  });

  // Only readKeptSpans holds a request to 1,000 spans, so the client can normalize a longer list.
  it("1,500 in-order spans go in and exactly 100 come out, with the smallest gaps merged", () => {
    expect(normalizeKeptSpans(SPANS_1500)).toEqual(GROUPS_OF_15);
  });

  it.each<readonly [string, readonly KeptSpan[], readonly KeptSpan[]]>([
    ["measures a gap from one span's end to the next one's start, whatever the spans' lengths", UNEQUAL, [span(0, 11_100), ...UNEQUAL.slice(2)]],
    ["measures a gap in milliseconds, not frames", MS_NOT_FRAMES, [span(0, 2001), ...MS_NOT_FRAMES.slice(2)]],
    ["merges touching frames first, so a smaller gap whose frames don't touch stays", TOUCHING_FIRST, [span(0, 2000), ...TOUCHING_FIRST.slice(2)]],
  ])("%s", (_label, spans, expected) => {
    expect(normalizeKeptSpans(spans)).toEqual(expected);
  });
});

describe("normalizing twice changes nothing and keeps the tutor's own milliseconds", () => {
  it.each<Named>([
    ...C3_INPUTS,
    ["101 spans with a tie", TIE_101],
    ["150 spans", SPANS_150],
    ["1,500 spans", SPANS_1500],
    ["spans of unequal lengths", UNEQUAL],
    ["gaps whose milliseconds and frames disagree", MS_NOT_FRAMES],
    ["a gap whose frames touch and a smaller one whose frames don't", TOUCHING_FIRST],
  ])(
    "for %s",
    (_label, spans) => {
      const once = normalizeKeptSpans(spans);
      expect(normalizeKeptSpans(once)).toEqual(once);
      const starts = new Set(spans.map((each) => each.startMs));
      const ends = new Set(spans.map((each) => each.endMs));
      expect(once.filter((each) => !starts.has(each.startMs) || !ends.has(each.endMs))).toEqual([]);
      // So every stored span still passes Decision 2's rules.
      expect(readKeptSpans(once)).toEqual(once);
    },
  );
});

describe("readKeptSpans takes only 1 to 1,000 in-order spans of whole milliseconds, each 200 ms or longer", () => {
  it("counts from the shared limits", () => {
    expect([MAX_KEPT_SPANS, MIN_KEPT_SPAN_MS]).toEqual([1000, 200]);
  });

  it.each<readonly [string, unknown]>([
    ["not an array", { startMs: 0, endMs: 1000 }],
    ["an empty list", []],
    ["1,001 spans", spaced(1001)],
    // Keys are checked in sorted order, so an extra key goes before endMs, between the two, or after startMs.
    ["a span with an extra key before endMs", [{ a: 1, startMs: 0, endMs: 1000 }]],
    ["a span with an extra key between endMs and startMs", [{ startMs: 0, endMs: 1000, label: "intro" }]],
    ["a span with an extra key after startMs", [{ startMs: 0, endMs: 1000, type: "keep" }]],
    ["a span with a missing key", [{ startMs: 0 }]],
    ["a start of 1.5", [span(1.5, 1000)]],
    ["an end of 1000.5", [span(0, 1000.5)]],
    ["a start of -1", [span(-1, 1000)]],
    ["a start equal to its end", [span(1000, 1000)]],
    ["a span of 199 ms", [span(0, 199)]],
    ["spans that overlap by 1 ms", [span(0, 1000), span(999, 2000)]],
    ["a string for a start", [{ startMs: "0", endMs: 1000 }]],
    ["a string for an end", [{ startMs: 0, endMs: "1000" }]],
    ["null for a time", [{ startMs: 0, endMs: null }]],
    ["a string", "0-1000"],
    ["null", null],
    ["null for a span", [null]],
    ["a number for a span", [1000]],
    ["an end at 100 hours, past the timecodes' two hour digits", [span(0, 360_000_000)]],
  ])("refuses %s", (_label, value) => {
    expect(readKeptSpans(value)).toBeNull();
  });

  it.each<Named>([
    ["touching spans, as they are", [span(0, 1000), span(1000, 2000)]],
    ["a span of exactly 200 ms", [span(0, 200)]],
    ["exactly 1,000 spans", spaced(1000)],
    ["an end 1 ms under 100 hours", [span(0, 359_999_999)]],
  ])("takes %s, as a frozen copy", (_label, spans) => {
    const read = readKeptSpans(spans);
    expect(read).toEqual(spans);
    expect(read).not.toBe(spans);
    expect([Object.isFrozen(read), read?.every((each) => Object.isFrozen(each))]).toEqual([true, true]);
  });
});

it("counts kept frames and milliseconds", () => {
  const two = [span(0, 1000), span(2000, 2500)];
  const sliver = [span(1, 201)];
  expect([keptFrameCount(two), keptMsOf(two)]).toEqual([45, 1500]);
  expect([keptFrameCount(sliver), keptMsOf(sliver)]).toEqual([7, 200]);
});

// Task 5.3c re-times an edit's captions to these windows, so they must be the job's own clips.
it("keptClipWindows rounds as inputClippingsOf does: a start down to its frame, an end up to the first frame not kept", () => {
  expect([[span(1050, 2000)], [span(0, 200)], [span(1, 201)]].map((spans) => keptClipWindows(spans))).toEqual([
    [{ start: 31 / 30, end: 60 / 30 }],
    [{ start: 0, end: 6 / 30 }],
    [{ start: 0, end: 7 / 30 }],
  ]);
});

it("keptClipWindows matches inputClippingsOf frame for frame", () => {
  for (const [label, given] of WINDOW_LISTS) {
    for (const spans of [given, normalizeKeptSpans(given)]) {
      const windows = keptClipWindows(spans).map(({ start, end }) => [start, end]);
      const clips = inputClippingsOf(spans).map((clip) => [frameOf(clip.StartTimecode) / 30, (frameOf(clip.EndTimecode) + 1) / 30]);
      expect([label, windows]).toEqual([label, clips]);
    }
  }
});

it("a normalized list's windows are in order, share no frame and hold keptFrameCount's frames", () => {
  for (const [label, given] of WINDOW_LISTS) {
    const spans = normalizeKeptSpans(given);
    const windows = keptClipWindows(spans);
    const touching = windows.slice(1).filter((next, index) => !(windows[index].end < next.start));
    const frames = windows.reduce((total, { start, end }) => total + Math.round((end - start) * 30), 0);
    expect([label, touching, frames]).toEqual([label, [], keptFrameCount(spans)]);
  }
});

// These take spans of any number, held to every rule of readKeptSpans but the count.
describe("normalizeKeptSpans, keptFrameCount, keptMsOf, inputClippingsOf and keptClipWindows", () => {
  const CALLS = [
    ["normalizeKeptSpans", normalizeKeptSpans],
    ["keptFrameCount", keptFrameCount],
    ["keptMsOf", keptMsOf],
    ["inputClippingsOf", inputClippingsOf],
    ["keptClipWindows", keptClipWindows],
  ] as const;

  // By the rule's own words: V8's "spans is not iterable" starts with the name too.
  const refusesSpans = (call: () => unknown): boolean => {
    const error = thrownBy(call);
    return error instanceof TypeError && error.message.startsWith("spans must ");
  };

  it.each(CALLS)("%s refuses spans out of order, a sliver or no list, with a TypeError naming spans", (_name, call) => {
    const bad = [[span(1000, 2000), span(0, 500)], [span(0, 199)], null];
    expect(bad.map((spans) => refusesSpans(() => call(loose<readonly KeptSpan[]>(spans))))).toEqual([true, true, true]);
  });

  it("take an empty list, or more than 1,000 spans", () => {
    expect([normalizeKeptSpans([]), keptFrameCount([]), keptMsOf([]), inputClippingsOf([]), keptClipWindows([])]).toEqual([[], 0, 0, [], []]);
    // 1,001 spans of 500 ms, each 15 frames: normalizeKeptSpans's longer list is C4's 1,500 row.
    expect([keptFrameCount(spaced(1001)), keptMsOf(spaced(1001))]).toEqual([15_015, 500_500]);
    expect(inputClippingsOf(spaced(1001))).toHaveLength(1001);
    expect(keptClipWindows(spaced(1001))).toHaveLength(1001);
  });

  it("give frozen lists and leave their argument as it was", () => {
    const spans = [span(0, 1000), span(1000, 2000)];
    const normalized = normalizeKeptSpans(spans);
    const clips = inputClippingsOf(spans);
    const windows = keptClipWindows(spans);
    const frozen = [normalized, ...normalized, clips, ...clips, windows, ...windows].map((value) => Object.isFrozen(value));
    expect(frozen).toEqual([true, true, true, true, true, true, true, true]);
    expect(spans).toEqual([span(0, 1000), span(1000, 2000)]);
  });
});

// core-boundary.test.ts lets the core use node:crypto, node:buffer and the AWS SDK. clips.ts uses
// none of them, so the browser, and the server modules inside repository-boundary.test.ts's rule,
// can load it too.
it("names no module at all, not even one the core may use", () => {
  const file = join(__dirname, "..", "..", "..", "src", "lib", "media", "clips.ts");
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  expect(source.statements.length).toBeGreaterThan(0);
  expect(moduleReferences(source)).toEqual([]);
});
