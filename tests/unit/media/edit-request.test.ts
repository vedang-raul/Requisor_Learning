// The renders route's edit body, built from an editor's kept parts (plan task E2c, decision 4). A
// 400 from that route has no approved words, so the body must pass its every check: these tests
// hold it to readKeptSpans, normalizeKeptSpans and the route's two length checks, written with the
// core's own exports, and to frame E2's 17 parts.
import { join } from "node:path";
import {
  CLIP_FRAMES_PER_SECOND, keptFrameCount, keptMsOf, normalizeKeptSpans, readKeptSpans, type KeptSpan,
} from "@/lib/media/clips";
import { editBody, editSpans, keptSecondsOf, sameKept, wholeBody, type EditBody, type KeptSeconds } from "@/lib/media/edit-request";
import { LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import { CAP_SECONDS, E2_KEPT, ORIGINAL_MS } from "../video/fixtures/editor-frames";
import { loadsFrom, SRC } from "./fixtures/module-graph";

const part = (start: number, end: number): KeptSeconds => ({ start, end });
const span = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });
const inSeconds = (spans: readonly KeptSpan[]): readonly KeptSeconds[] => spans.map(({ startMs, endMs }) => part(startMs / 1000, endMs / 1000));
const keptOf = (body: EditBody | null): readonly KeptSpan[] | undefined => body?.kept;

// B1's 150 parts: part i from 10i to 10i + 9 seconds, so 149 gaps of one second.
const MANY_PARTS: readonly KeptSeconds[] = Array.from({ length: 150 }, (_, i) => part(10 * i, 10 * i + 9));
const MANY_BODY = editBody(MANY_PARTS, 1_500_000, 14_400);
const E2_BODY = editBody(inSeconds(E2_KEPT), ORIGINAL_MS, CAP_SECONDS);

describe("editBody", () => {
  it("the body passes readKeptSpans and holds at most 100 spans", () => {
    const kept = keptOf(MANY_BODY) as readonly KeptSpan[];
    expect(kept).toHaveLength(100);
    // The 50 earliest one-second gaps are closed: the server merges the smallest gaps, the earliest on a tie.
    expect(kept[0]).toEqual({ startMs: 0, endMs: 509_000 });
    expect(keptMsOf(kept)).toBe(1_400_000);
    expect(readKeptSpans(kept)).not.toBeNull();
    expect(normalizeKeptSpans(kept)).toHaveLength(kept.length);
  });

  it("the whole original is one span clamped to the cap", () => {
    expect(wholeBody(761_000, 1800)).toEqual({ kept: [{ startMs: 0, endMs: 761_000 }] });
    expect(wholeBody(1_800_400, 1800)).toEqual({ kept: [{ startMs: 0, endMs: 1_800_000 }] });
    expect(wholeBody(761_000, 600)).toEqual({ kept: [{ startMs: 0, endMs: 600_000 }] });
  });

  it("seconds become whole milliseconds, rounded to the nearest", () => {
    expect(editBody([part(4.0004, 191.9996)], ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(4000, 192000)] });
    expect(editBody([part(0.0005, 1.0005)], ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(1, 1001)] });
  });

  it("a part is held to the original and to the cap, and one wholly past either is left out", () => {
    expect(editBody([part(0, 100), part(200, 761)], 761_000, 600)).toEqual({ kept: [span(0, 100000), span(200000, 600000)] });
    expect(editBody([part(650, 761)], 761_000, 600)).toBeNull();
    expect(editBody([part(700, 999)], 761_000, 1800)).toEqual({ kept: [span(700000, 761000)] });
    expect(editBody([part(-5, 10)], 761_000, 1800)).toEqual({ kept: [span(0, 10000)] });
  });

  it("parts are sorted, and parts that touch or overlap become one before the short ones are dropped", () => {
    expect(editBody([part(5, 10), part(0, 6), part(10, 12)], ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(0, 12000)] });
    // Two parts of 150 ms that touch are one part of 300 ms, which is kept.
    expect(editBody([part(10, 10.15), part(10.15, 10.3)], ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(10000, 10300)] });
    // A part wholly inside another keeps the outer one's end.
    expect(editBody([part(0, 10), part(2, 5)], ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(0, 10000)] });
  });

  it("a part under 200 ms is dropped, also one the rounding or the clamp left that short", () => {
    expect(editBody([part(10, 10.199)], ORIGINAL_MS, CAP_SECONDS)).toBeNull();
    expect(editBody([part(10, 10.2)], ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(10000, 10200)] });
    expect(editBody([part(760.801, 900)], 761_000, CAP_SECONDS)).toBeNull();
    expect(editBody([part(760.8, 900)], 761_000, CAP_SECONDS)).toEqual({ kept: [span(760800, 761000)] });
    expect(editBody([part(4.0004, 191.9996), part(192.1, 192.2994), part(300, 300.2)], ORIGINAL_MS, CAP_SECONDS))
      .toEqual({ kept: [span(4000, 192000), span(300000, 300200)] });
  });

  it("nothing kept gives null, and so do bounds that are not whole numbers from 1", () => {
    expect(editBody([], ORIGINAL_MS, CAP_SECONDS)).toBeNull();
    // Each bad bound comes with a part that good bounds would keep.
    const kept = [part(0, 10)];
    expect(editBody(kept, ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(0, 10000)] });
    const originals = [0, -1, 1.5, NaN, Infinity];
    expect(originals.map((originalMs) => [originalMs, editBody(kept, originalMs, CAP_SECONDS)])).toEqual(originals.map((originalMs) => [originalMs, null]));
    const caps = [0, 1.5, NaN];
    expect(caps.map((capSeconds) => [capSeconds, editBody(kept, ORIGINAL_MS, capSeconds)])).toEqual(caps.map((capSeconds) => [capSeconds, null]));
    expect(wholeBody(100, 1800)).toBeNull();
  });

  it("the route's own length checks pass: no more than the cap's frames, and no end past the cap", () => {
    const originalMs = 1_800_500;
    const cap = 1800;
    const everyEighteen = Array.from({ length: 100 }, (_, i) => part(18 * i, 18 * i + 17.966));
    const bodies = [wholeBody(originalMs, cap), editBody([part(0.1, 1800.5)], originalMs, cap), editBody(everyEighteen, originalMs, cap)];
    const lists = bodies.map((body) => keptOf(body) as readonly KeptSpan[]);
    expect(lists.map((kept) => [kept.length, keptFrameCount(kept)])).toEqual([[1, 54_000], [1, 53_997], [100, 53_900]]);
    expect(lists[1]).toEqual([span(100, 1_800_000)]);
    for (const kept of lists) {
      const lastEnd = kept[kept.length - 1].endMs;
      // renders/route.ts:93-94 and render-edit.ts:122.
      expect(keptFrameCount(kept)).toBeLessThanOrEqual(cap * CLIP_FRAMES_PER_SECOND);
      expect(lastEnd).toBeLessThanOrEqual((cap + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000);
      expect(lastEnd).toBeLessThanOrEqual(originalMs);
    }
  });

  it("a part whose start or end is not a finite number is left out", () => {
    expect(editBody([part(NaN, 3), part(0, Infinity), part(5, 10)], ORIGINAL_MS, CAP_SECONDS)).toEqual({ kept: [span(5000, 10000)] });
  });

  it("frame E2's 17 parts go in and the same 17 come out in whole milliseconds", () => {
    expect(E2_BODY).toEqual({ kept: E2_KEPT });
    expect(keptMsOf(keptOf(E2_BODY) as readonly KeptSpan[])).toBe(576_919);
  });

  it("a body's own parts, sent again, give the same body", () => {
    expect(editBody(keptSecondsOf(MANY_BODY), 1_500_000, 14_400)).toEqual(MANY_BODY);
    expect(editBody(keptSecondsOf(E2_BODY), ORIGINAL_MS, CAP_SECONDS)).toEqual(E2_BODY);
  });

  it("the body, its list and its spans are frozen, and the parts handed in are left as they were", () => {
    const given = Object.freeze([Object.freeze(part(5, 10)), Object.freeze(part(0, 6)), Object.freeze(part(20, 30))]);
    const copy = given.map((each) => ({ ...each }));
    const body = editBody(given, ORIGINAL_MS, CAP_SECONDS) as EditBody;
    expect(given).toEqual(copy);
    expect([Object.isFrozen(body), Object.isFrozen(body.kept), body.kept.every((each) => Object.isFrozen(each))]).toEqual([true, true, true]);
    const whole = wholeBody(ORIGINAL_MS, CAP_SECONDS) as EditBody;
    expect([Object.isFrozen(whole), Object.isFrozen(whole.kept), Object.isFrozen(whole.kept[0])]).toEqual([true, true, true]);
  });

  it("a cap or an original of 100 hours or more still gives spans clips.ts takes", () => {
    const body = editBody([part(0, 400_000)], 400_000_000, 400_000) as EditBody;
    expect(body.kept).toEqual([span(0, 359_999_999)]);
    expect(readKeptSpans(body.kept)).not.toBeNull();
  });
});

describe("editSpans", () => {
  it("editSpans gives the clamped, merged list before the 100-span hold", () => {
    const spans = editSpans(MANY_PARTS, 1_500_000, 14_400);
    expect(spans).toHaveLength(150);
    expect([spans[0], spans[spans.length - 1]]).toEqual([span(0, 9000), span(1_490_000, 1_499_000)]);
    // The 100 ms part is dropped after the merge.
    expect(editSpans([part(5, 10), part(0, 6), part(10, 12), part(20, 20.1)], ORIGINAL_MS, CAP_SECONDS)).toEqual([span(0, 12000)]);
  });

  it("editBody is normalizeKeptSpans of editSpans, and null exactly when editSpans is empty", () => {
    const inputs: ReadonlyArray<readonly [readonly KeptSeconds[], number, number]> = [
      [MANY_PARTS, 1_500_000, 14_400],
      [inSeconds(E2_KEPT), ORIGINAL_MS, CAP_SECONDS],
      [[part(4.0004, 191.9996)], ORIGINAL_MS, CAP_SECONDS],
      [[part(0, 100), part(200, 761)], 761_000, 600],
      [[part(650, 761)], 761_000, 600],
      [[part(10, 10.199)], ORIGINAL_MS, CAP_SECONDS],
      [[], ORIGINAL_MS, CAP_SECONDS],
      [[part(0, 10)], 0, CAP_SECONDS],
      [[part(0, 10)], 1.5, CAP_SECONDS],
      [[part(0, 10)], NaN, CAP_SECONDS],
    ];
    const expected = inputs.map(([parts, originalMs, capSeconds]) => {
      const spans = editSpans(parts, originalMs, capSeconds);
      return spans.length === 0 ? null : { kept: normalizeKeptSpans(spans) };
    });
    expect(inputs.map(([parts, originalMs, capSeconds]) => editBody(parts, originalMs, capSeconds))).toEqual(expected);
    // Both kinds of answer are among them.
    expect(expected.filter((body) => body === null)).toHaveLength(6);
  });

  it("editSpans is frozen, refuses the bounds editBody refuses, and leaves the parts as they were", () => {
    // Each bad bound comes with a part that good bounds would keep.
    const kept = [part(0, 10)];
    expect(editSpans(kept, ORIGINAL_MS, CAP_SECONDS)).toEqual([span(0, 10000)]);
    const refused = [
      ...[0, -1, 1.5, NaN, Infinity].map((originalMs) => editSpans(kept, originalMs, CAP_SECONDS)),
      ...[0, 1.5, NaN].map((capSeconds) => editSpans(kept, ORIGINAL_MS, capSeconds)),
    ];
    expect(refused.map((spans) => [spans.length, Object.isFrozen(spans)])).toEqual(refused.map(() => [0, true]));
    const spans = editSpans(MANY_PARTS, 1_500_000, 14_400);
    expect([Object.isFrozen(spans), spans.every((each) => Object.isFrozen(each))]).toEqual([true, true]);
    const given = Object.freeze([Object.freeze(part(5, 10)), Object.freeze(part(0, 6)), Object.freeze(part(20, 30))]);
    const copy = given.map((each) => ({ ...each }));
    editSpans(given, ORIGINAL_MS, CAP_SECONDS);
    expect(given).toEqual(copy);
  });
});

describe("sameKept", () => {
  it("sameKept compares every start and end, in order", () => {
    const one = [span(0, 1000), span(2000, 3000)];
    expect(sameKept(one, [span(0, 1000), span(2000, 3000)])).toBe(true);
    expect(sameKept(one, [span(0, 1000), span(2001, 3000)])).toBe(false);
    expect(sameKept(one, [span(0, 1000), span(2000, 3001)])).toBe(false);
    expect(sameKept(one, [...one, span(4000, 5000)])).toBe(false);
    expect(sameKept([], [])).toBe(true);
  });
});

describe("keptSecondsOf", () => {
  it("keptSecondsOf gives a body's parts in seconds, and none for null", () => {
    expect(keptSecondsOf({ kept: [span(4000, 192000), span(245000, 751500)] })).toEqual([part(4, 192), part(245, 751.5)]);
    const none = keptSecondsOf(null);
    expect(none).toEqual([]);
    const some = keptSecondsOf({ kept: [span(0, 1000)] });
    expect([Object.isFrozen(none), Object.isFrozen(some), Object.isFrozen(some[0])]).toEqual([true, true, true]);
  });
});

describe("edit-request.ts", () => {
  it("loads clips.ts and nothing else: no package and no builtin", () => {
    const media = join(SRC, "lib", "media");
    const { files, packages } = loadsFrom(join(media, "edit-request.ts"));
    expect(packages).toEqual([]);
    expect(files).toEqual([join(media, "edit-request.ts"), join(media, "clips.ts")]);
  });
});
