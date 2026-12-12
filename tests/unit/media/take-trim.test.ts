// The recorder's trim on the wire and its cap rule (board row TK; the TK design's D1, D2 and D4, and its section 8,
// item 1): complete takes { startMs, endMs } beside its reports, whole milliseconds of the take with endMs null for
// "to the end of the take", and the server keeps one span of it, held to the cap as an edit render is. take-trim.ts
// may import neither a profile nor the editor, so the profile's clip margin and the editor's half-second gap are
// pinned here to their own numbers, and the spans the rule gives are handed to the lecture-v1 job builder, which
// throws a TypeError naming kept for a span past either of the cap's two bounds.
import { join } from "node:path";
import { CLIP_FRAMES_PER_SECOND, keptFrameCount, readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { buildLectureV1Job, LECTURE_V1_CLIP_MARGIN_SECONDS, type LectureV1Input } from "@/lib/media/profiles/lecture-v1";
import { MAX_DURATION_SECONDS } from "@/lib/media/rules";
import {
  isWholeTake, readTakeEdit, readTakeTrim, TAKE_TRIM_GAP_MS, takeEdit, takeEndLimitMs, takeKeptSpan, type TakeTrim,
} from "@/lib/media/take-trim";
import { TRIM_GAP_SECONDS } from "@/lib/video/edit-cuts";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { LECTURE_V1_INPUT } from "./fixtures/lecture-v1-expected";
import { loadsFrom, SRC } from "./fixtures/module-graph";

const trim = (startMs: number, endMs: number | null): TakeTrim => ({ startMs, endMs });
const span = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });
/** clips.ts's bound: every time stays under 100 hours. */
const HUNDRED_HOURS_MS = 100 * 3600 * 1000;
/** The caps the property runs at: the shortest, the test settings' and the longest the settings take. */
const CAPS: readonly number[] = [1, 1800, MAX_DURATION_SECONDS];
/** One frame at the clips' rate, rounded up: 34 ms. */
const ONE_FRAME_MS = Math.ceil(1000 / CLIP_FRAMES_PER_SECOND);

/** The lecture-v1 job of an edit render that keeps the one span under the cap, as the route would build it. */
const jobKeeping = (kept: KeptSpan, cap: number): unknown => buildLectureV1Job(
  { ...TEST_MEDIA_CONFIG, maxDurationSeconds: MAX_DURATION_SECONDS },
  loose<LectureV1Input>({ ...LECTURE_V1_INPUT, maxDurationSeconds: cap, kept: [kept] }),
);
/** True when the job builder refuses the span with its TypeError naming kept. */
const builderRefuses = (kept: KeptSpan, cap: number): boolean => isRefusalOf(thrownBy(() => jobKeeping(kept, cap)), "kept");

describe("readTakeTrim", () => {
  it("takes exactly { startMs, endMs } in whole milliseconds, endMs null or at least half a second after startMs, as a frozen copy", () => {
    const good: readonly TakeTrim[] = [
      trim(0, null), trim(4000, null), trim(4000, 751_000), trim(0, 500), trim(4000, 4500), trim(1, 501),
      trim(HUNDRED_HOURS_MS - 501, HUNDRED_HOURS_MS - 1), trim(HUNDRED_HOURS_MS - 1, null),
    ];
    const read = good.map((each) => readTakeTrim(each));
    expect(read).toEqual(good);
    expect(read.map((each) => [Object.isFrozen(each), good.includes(each as TakeTrim)])).toEqual(good.map(() => [true, false]));
  });

  it("takes a body's trim as JSON.parse gives it, in either key order, and keeps no prototype key", () => {
    expect(readTakeTrim(JSON.parse('{"startMs":4000,"endMs":null}'))).toEqual(trim(4000, null));
    expect(readTakeTrim(JSON.parse('{"endMs":751000,"startMs":4000}'))).toEqual(trim(4000, 751_000));
    // An object with no prototype is still an object of exactly the two keys.
    expect(readTakeTrim(Object.assign(Object.create(null) as object, { startMs: 4000, endMs: null }))).toEqual(trim(4000, null));
  });

  it("the gap is the editor's own, half a second", () => {
    expect([TAKE_TRIM_GAP_MS, TRIM_GAP_SECONDS * 1000]).toEqual([500, 500]);
  });

  const extraSymbol = { startMs: 0, endMs: null, [Symbol("extra")]: 1 };
  const extraHidden = Object.defineProperty({ startMs: 0, endMs: null }, "extra", { value: 1, enumerable: false });
  const arrayWithKeys = Object.assign([] as unknown[], { startMs: 0, endMs: null });

  it.each<readonly [string, unknown]>([
    ["an extra key", { startMs: 0, endMs: null, extra: 1 }],
    ["an own __proto__ key, as JSON.parse writes one", JSON.parse('{"startMs":0,"endMs":null,"__proto__":{}}')],
    ["the two keys under an own __proto__ key", JSON.parse('{"__proto__":{"startMs":0,"endMs":null}}')],
    ["the two keys on the prototype only", Object.create({ startMs: 0, endMs: null }) as unknown],
    ["an extra symbol key", extraSymbol],
    ["an extra key that isn't enumerable", extraHidden],
    ["no endMs", { startMs: 0 }],
    ["no startMs", { endMs: null }],
    ["no keys", {}],
    ["endMs undefined", { startMs: 0, endMs: undefined }],
    ["startMs as a string", { startMs: "4000", endMs: null }],
    ["endMs as a string", { startMs: 0, endMs: "751000" }],
    ["startMs with a fraction", { startMs: 4000.5, endMs: null }],
    ["endMs with a fraction", { startMs: 0, endMs: 751_000.5 }],
    ["a negative startMs", { startMs: -1, endMs: null }],
    ["a negative endMs", { startMs: 0, endMs: -1 }],
    ["startMs null", { startMs: null, endMs: null }],
    ["startMs from JSON 1e400, which parses to Infinity", JSON.parse('{"startMs":1e400,"endMs":null}')],
    ["endMs from JSON 1e400", JSON.parse('{"startMs":0,"endMs":1e400}')],
    ["startMs NaN", { startMs: Number.NaN, endMs: null }],
    ["startMs past the safe integers", { startMs: 2 ** 53, endMs: null }],
    ["an end 1 ms under start + 500", { startMs: 4000, endMs: 4499 }],
    ["an end at the start", { startMs: 4000, endMs: 4000 }],
    ["an end before the start", { startMs: 4000, endMs: 3000 }],
    ["a start at 100 hours", { startMs: HUNDRED_HOURS_MS, endMs: null }],
    ["an end at 100 hours", { startMs: 0, endMs: HUNDRED_HOURS_MS }],
    ["null", null],
    ["undefined", undefined],
    ["a string", '{"startMs":0,"endMs":null}'],
    ["a number", 4000],
    ["an array", [0, null]],
    ["an array with the two keys", arrayWithKeys],
  ])("refuses %s", (_label, value) => {
    expect(readTakeTrim(value)).toBeNull();
  });
});

describe("isWholeTake", () => {
  it("is true only from 0 to the end of the take", () => {
    const trims = [trim(0, null), trim(1, null), trim(0, 500), trim(0, 761_000), trim(4000, null)];
    expect(trims.map(isWholeTake)).toEqual([true, false, false, false, false]);
  });
});

describe("takeEndLimitMs", () => {
  it("is one frame short of the cap's length from the start, and never past the cap plus the profile's clip margin", () => {
    expect(takeEndLimitMs(0, 1800)).toBe(1_800_000 - ONE_FRAME_MS);
    expect(takeEndLimitMs(1000, 1800)).toBe(1_801_000 - ONE_FRAME_MS);
    expect(takeEndLimitMs(1034, 1800)).toBe(1_801_000);
    expect(takeEndLimitMs(4000, 1800)).toBe(1_801_000);
    expect(takeEndLimitMs(0, 1)).toBe(1000 - ONE_FRAME_MS);
    expect(ONE_FRAME_MS).toBe(34);
  });

  it("holds the end to the profile's own clip margin past the cap", () => {
    // The core can't import a profile, so take-trim.ts writes the margin itself. A start a second or more in shows it:
    // from there the cap's length less a frame reaches past the margin's end, which then holds the end.
    const lateStart = (cap: number): number => (cap + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000;
    expect(CAPS.map((cap) => takeEndLimitMs(lateStart(cap), cap))).toEqual(CAPS.map(lateStart));
  });
});

describe("takeKeptSpan", () => {
  it("resolves a null end to takeEndLimitMs, within both of the cap's bounds, for every start from 0 to 2,000 ms", () => {
    const wrong: string[] = [];
    const nulls = CAPS.map((cap) => {
      let refused = 0;
      for (let startMs = 0; startMs <= 2000; startMs += 1) {
        const kept = takeKeptSpan(trim(startMs, null), cap);
        const limit = takeEndLimitMs(startMs, cap);
        if (kept === null) {
          refused += 1;
          if (limit - startMs >= TAKE_TRIM_GAP_MS) wrong.push(`cap ${cap}, start ${startMs}: refused`);
        } else if (
          kept.startMs !== startMs || kept.endMs !== limit || keptFrameCount([kept]) > cap * CLIP_FRAMES_PER_SECOND
          || kept.endMs > (cap + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000 || readKeptSpans([kept]) === null
        ) {
          wrong.push(`cap ${cap}, start ${startMs}: ${JSON.stringify(kept)}`);
        }
      }
      return refused;
    });
    expect(wrong).toEqual([]);
    // Under a cap of 1 s a start after 1,500 ms leaves under half a second before the margin's end, 2,000 ms.
    expect(nulls).toEqual([500, 0, 0]);
  });

  it("gives spans the lecture-v1 job builder takes, at each cap", () => {
    const starts = [0, 1, 17, 33, 34, 999, 1000, 1033, 1034, 1500];
    const refused = CAPS.flatMap((cap) => starts.flatMap((startMs) => {
      const kept = takeKeptSpan(trim(startMs, null), cap);
      return kept !== null && builderRefuses(kept, cap) ? [`cap ${cap}, ${JSON.stringify(kept)}`] : [];
    }));
    expect(refused).toEqual([]);
    // The check can fail: one millisecond more than either bound and the builder refuses.
    expect([builderRefuses(span(0, 1_800_001), 1800), builderRefuses(span(10_000, 1_801_001), 1800)]).toEqual([true, true]);
  });

  it("keeps an explicit end as it is, within both bounds", () => {
    expect(takeKeptSpan(trim(4000, 751_000), 1800)).toEqual(span(4000, 751_000));
    expect(takeKeptSpan(trim(0, 500), 1800)).toEqual(span(0, 500));
    // Exactly the cap's frames, and an end exactly at the margin.
    expect(takeKeptSpan(trim(0, 1_800_000), 1800)).toEqual(span(0, 1_800_000));
    expect(takeKeptSpan(trim(10_000, 1_801_000), 1800)).toEqual(span(10_000, 1_801_000));
    expect(takeKeptSpan(trim(0, 1000), 1)).toEqual(span(0, 1000));
    for (const kept of [span(0, 1_800_000), span(10_000, 1_801_000)]) expect(builderRefuses(kept, 1800)).toBe(false);
  });

  it.each<readonly [string, TakeTrim, number]>([
    ["an end 1 ms past the cap plus the margin, though its frames fit", trim(10_000, 1_801_001), 1800],
    ["one frame more than the cap holds", trim(0, 1_800_001), 1800],
    ["the cap's milliseconds that round out to one frame more", trim(17, 1_800_017), 1800],
    ["one frame more than a 1 s cap holds", trim(0, 1001), 1],
    ["an end far past the cap", trim(0, 3_600_000), 1800],
  ])("refuses an explicit end past either bound: %s", (_label, given, cap) => {
    expect(takeKeptSpan(given, cap)).toBeNull();
  });

  it("refuses a null end that resolves to under half a second, and takes one that resolves to exactly that", () => {
    expect(takeKeptSpan(trim(1501, null), 1)).toBeNull();
    expect(takeKeptSpan(trim(1500, null), 1)).toEqual(span(1500, 2000));
    expect(takeKeptSpan(trim(1_800_501, null), 1800)).toBeNull();
    expect(takeKeptSpan(trim(1_800_500, null), 1800)).toEqual(span(1_800_500, 1_801_000));
  });

  it("refuses a trim readTakeTrim refuses, and a cap that is not a whole number from 1", () => {
    const badTrims = [{ startMs: -1, endMs: null }, { startMs: 0, endMs: 499 }, { startMs: 0, endMs: null, extra: 1 }, null];
    expect(badTrims.map((given) => takeKeptSpan(loose<TakeTrim>(given), 1800))).toEqual(badTrims.map(() => null));
    const badCaps = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    expect(badCaps.map((cap) => takeKeptSpan(trim(0, 1000), cap))).toEqual(badCaps.map(() => null));
  });

  it("gives a frozen span", () => {
    const kept = takeKeptSpan(trim(4000, null), 1800);
    expect([kept, Object.isFrozen(kept)]).toEqual([span(4000, 1_801_000), true]);
  });
});

describe("takeEdit and readTakeEdit", () => {
  it("takeEdit stores the span marked as the take's own, frozen throughout, and readTakeEdit reads it back from JSON", () => {
    const edit = takeEdit(span(4000, 751_000));
    expect(edit).toEqual({ kept: [span(4000, 751_000)], origin: "take" });
    expect([Object.isFrozen(edit), Object.isFrozen(edit.kept), Object.isFrozen(edit.kept[0])]).toEqual([true, true, true]);
    const stored: unknown = JSON.parse(JSON.stringify(edit));
    const read = readTakeEdit(stored);
    expect([read, Object.isFrozen(read)]).toEqual([span(4000, 751_000), true]);
    // As Postgres's JSONB hands it back, keys in its own order.
    expect(readTakeEdit(JSON.parse('{"origin":"take","kept":[{"endMs":751000,"startMs":4000}]}'))).toEqual(span(4000, 751_000));
  });

  it("takeEdit refuses a span readKeptSpans refuses, with a TypeError naming span", () => {
    for (const bad of [span(0, 100), span(-1, 1000), span(1000, 500), loose<KeptSpan>({ startMs: 0, endMs: 1000, extra: 1 })]) {
      expect(isRefusalOf(thrownBy(() => takeEdit(bad)), "span")).toBe(true);
    }
  });

  const good = span(4000, 751_000);
  it.each<readonly [string, unknown]>([
    ["no origin", { kept: [good] }],
    ["another origin", { kept: [good], origin: "editor" }],
    ["the origin in capitals", { kept: [good], origin: "TAKE" }],
    ["a null origin", { kept: [good], origin: null }],
    ["two spans", { kept: [good, span(800_000, 900_000)], origin: "take" }],
    ["no spans", { kept: [], origin: "take" }],
    ["a span under 200 ms", { kept: [span(0, 100)], origin: "take" }],
    ["a span with a string time", { kept: [{ startMs: "4000", endMs: 751_000 }], origin: "take" }],
    ["a span with an extra key", { kept: [{ startMs: 4000, endMs: 751_000, extra: 1 }], origin: "take" }],
    ["kept as one span, not a list", { kept: good, origin: "take" }],
    ["no kept", { origin: "take" }],
    ["an editor's state beside them", { kept: [good], origin: "take", editor: {} }],
    ["an own __proto__ key beside them", JSON.parse('{"kept":[{"startMs":4000,"endMs":751000}],"origin":"take","__proto__":{}}')],
    ["null", null],
    ["a string", "take"],
    ["an array", [good]],
  ])("readTakeEdit refuses %s", (_label, value) => {
    expect(readTakeEdit(value)).toBeNull();
  });
});

describe("take-trim.ts", () => {
  it("loads clips.ts and nothing else: no package and no builtin", () => {
    const media = join(SRC, "lib", "media");
    const { files, packages } = loadsFrom(join(media, "take-trim.ts"));
    expect(packages).toEqual([]);
    expect(files).toEqual([join(media, "take-trim.ts"), join(media, "clips.ts")]);
  });
});
