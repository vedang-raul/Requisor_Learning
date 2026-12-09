import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript";
import {
  captionVtt,
  checkCaptionCues,
  MAX_CAPTION_BYTES,
  MAX_CAPTION_CUES,
  MAX_CUE_CHARACTERS,
  type CaptionCue,
  type CueCheck,
} from "@/lib/media/caption-cues";
import {
  checkTypedCue,
  listProblemOf,
  MAX_TYPED_SECONDS,
  NEW_CUE_SECONDS,
  newCueAt,
  overlaps,
  readTypedTime,
  showsAt,
  timeOrder,
  timeText,
  typedCue,
  type ListProblem,
  type Span,
  type TypedCheck,
  type TypedCue,
  type TypedTimeProblem,
} from "@/lib/media/caption-edits";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { loadsFrom, ROOT, SRC } from "./fixtures/module-graph";
import { moduleReferences } from "./fixtures/module-references";

// A caption as a person types it, for the caption editor (plan task 5.2b): a typed time read and
// written, one typed caption checked against the video's length, case by case as the core's own
// check would, the caption Add makes at the playhead, when a caption shows, whether two overlap,
// and what is wrong with a whole list. Times are seconds, so a time read from "5:49.800" equals the
// literal 349.8. Every non-ASCII character is built with String.fromCodePoint, so the file stays
// plain ASCII.

/** The mock's video: 42:18.347. */
const LENGTH = 2_538_347;

const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
const EMOJI = cp(0x1f600);

const typed = (start: string, end: string, text: string): TypedCue => ({ start, end, text });
const cue = (start: number, end: number, text: string): CaptionCue => ({ start, end, text });
const span = (start: number, end: number): Span => ({ start, end });

/** What one call returns, and how long it took in milliseconds. */
function timed<T>(call: () => T): { readonly result: T; readonly ms: number } {
  const started = performance.now();
  const result = call();
  return { result, ms: performance.now() - started };
}

/** The texts of a check that must pass. Throws otherwise, so no later assertion can pass on an empty list. */
function textsOf(check: CueCheck): readonly string[] {
  if (!check.ok) throw new Error(`expected clean cues, got ${JSON.stringify(check.problems)}`);
  return check.cues.map(({ text }) => text);
}

describe("readTypedTime", () => {
  it("reads the three forms the mock names as one time: 5:58.2, 5:58,200 and 0:05:58.200", () => {
    expect(["5:58.2", "5:58,200", "0:05:58.200"].map((text) => readTypedTime(text))).toEqual([358.2, 358.2, 358.2]);
  });

  it("reads hours when they are given, a fraction of 1 to 3 digits or none, and spaces around the time", () => {
    expect(readTypedTime("1:02:03.500")).toBe(3723.5);
    expect(readTypedTime("00:05:58.200")).toBe(358.2);
    expect(readTypedTime("05:58.200")).toBe(358.2);
    expect(readTypedTime("5:58")).toBe(358);
    expect(readTypedTime("5:58.25")).toBe(358.25);
    expect(readTypedTime(" 5:58.2 ")).toBe(358.2);
    expect(readTypedTime("\t5:58.2\n")).toBe(358.2);
    expect(Object.is(readTypedTime("0:00.000"), 0)).toBe(true);
    expect(readTypedTime("99:59:59.999")).toBe(359999.999);
  });

  // A typo gets its line rather than being read as another time: a bare number could be seconds or
  // a mistyped minute, and minutes or seconds of 60 or more are not a time anyone types on purpose.
  it.each([
    "", " ", "2:58.2o", "358", "58.2", "5:8.2", "5:58.", "5:58.2000", "-5:58.2", "+5:58.2", "5:60.000", "60:00.000",
    "1:60:00.000", "1:2:03.500", "100:00:00.000", "5:58.2 --> 6:00.000", "5:58.2x", "x5:58.2", "5 :58.2", "5:58 .2",
    "1e1:00.000", `${cp(0x665)}:${cp(0x665, 0x668)}.${cp(0x662)}`,
  ])("reads %p as no time", (text) => {
    expect(readTypedTime(text)).toBeNull();
  });

  // A pasted run of digits must not hang the row's check, which runs on every keystroke.
  it("refuses a long run of digits at once", () => {
    for (const text of ["9".repeat(100_000), "1:".repeat(50_000)]) {
      const { result, ms } = timed(() => readTypedTime(text));
      expect(result).toBeNull();
      expect(ms).toBeLessThan(250);
    }
  });

  it("refuses anything but text, naming text", () => {
    for (const value of [1, null, undefined, {}, ["5:58"]]) {
      expect(isRefusalOf(thrownBy(() => readTypedTime(loose<string>(value))), "text")).toBe(true);
    }
  });
});

describe("timeText", () => {
  it("writes minutes, seconds and thousandths, and hours only from one hour on", () => {
    const cases: ReadonlyArray<readonly [number, string]> = [
      [358.2, "5:58.200"], [349.8, "5:49.800"], [2533.5, "42:13.500"], [5, "0:05.000"], [0, "0:00.000"],
      [3723.5, "1:02:03.500"], [14401.5, "4:00:01.500"], [36000, "10:00:00.000"], [2538.347, "42:18.347"],
      [359999.999, "99:59:59.999"],
    ];
    expect(cases.map(([seconds]) => timeText(seconds))).toEqual(cases.map(([, text]) => text));
  });

  it("rounds to whole milliseconds first, so a carry reaches the minute and the hour", () => {
    expect(timeText(59.9996)).toBe("1:00.000");
    expect(timeText(3599.9996)).toBe("1:00:00.000");
    expect(timeText(0.0004)).toBe("0:00.000");
    expect(timeText(-0.0004)).toBe("0:00.000");
  });

  // 359999.9996 rounds to 100 hours, which no typed time can say, so the bound is on the rounded time.
  it("refuses a time that is not from 0 to under 100 hours, naming seconds", () => {
    expect(MAX_TYPED_SECONDS).toBe(360_000);
    for (const value of [NaN, Infinity, -1, -0.0006, 360000, 359999.9996, 2 ** 53, "5", null]) {
      expect(isRefusalOf(thrownBy(() => timeText(loose<number>(value))), "seconds")).toBe(true);
    }
  });

  it("reads back every time it writes", () => {
    const fixed = [0, 1, 999, 1000, 59_999, 60_000, 3_599_999, 3_600_000, 14_401_500, 359_999_999];
    const stepped = Array.from({ length: Math.floor(14_401_500 / 997) + 1 }, (_, index) => index * 997);
    const misses = [...fixed, ...stepped].filter((ms) => readTypedTime(timeText(ms / 1000)) !== ms / 1000);
    expect(misses).toEqual([]);
  });
});

describe("typedCue", () => {
  it("writes a caption as a person would type it, in a new object, and refuses anything but a caption, naming cue", () => {
    const words = "Most stock sits between the steps, not inside them.";
    expect(typedCue(Object.freeze(cue(349.8, 353.1, words)))).toStrictEqual({ start: "5:49.800", end: "5:53.100", text: words });
    // Each field in turn, so a shape check that forgets one throws some other error and fails here.
    const notCaptions = [
      null,
      { start: "1", end: 353.1, text: words },
      { start: 349.8, end: "353.1", text: words },
      { start: 349.8, end: 353.1, text: 5 },
    ];
    for (const value of notCaptions) {
      expect(isRefusalOf(thrownBy(() => typedCue(loose<CaptionCue>(value))), "cue")).toBe(true);
    }
    expect(isRefusalOf(thrownBy(() => typedCue(cue(360000, 360001, words))), "seconds")).toBe(true);
  });
});

/** A check whose one problem is a time, of a row whose words are "a". */
const timeProblem = (start: number | null, end: number | null, spanOf: Span | null, time: TypedTimeProblem): TypedCheck =>
  ({ start, end, span: spanOf, words: "a", characters: 1, time, text: null, cue: null });

describe("checkTypedCue", () => {
  it("passes a caption with nothing wrong and gives its clean cue", () => {
    const words = "so every step keeps a little stock, just in case.";
    expect(checkTypedCue(typed("5:56.4", "6:00,900", "  so every step\nkeeps a little stock,  just in case. "), LENGTH)).toStrictEqual({
      start: 356.4,
      end: 360.9,
      span: { start: 356.4, end: 360.9 },
      words,
      characters: 49,
      time: null,
      text: null,
      cue: { start: 356.4, end: 360.9, text: words },
    });
  });

  it.each<readonly [string, string, string, TypedCheck]>([
    ["a start it can't read", "2:58.2o", "3:01.000", timeProblem(null, 181, null, "unreadable_start")],
    ["the start before the end when neither reads", "2:58.2o", "x", timeProblem(null, null, null, "unreadable_start")],
    ["an end it can't read", "2:58.200", "3:01.0o0", timeProblem(178.2, null, null, "unreadable_end")],
    ["an end before the start", "6:04.200", "6:03.900", timeProblem(364.2, 363.9, null, "end_first")],
    ["an end at the start", "6:04.200", "6:04.200", timeProblem(364.2, 364.2, null, "end_first")],
    ["an end after the video's end", "42:13.500", "42:21.000", timeProblem(2533.5, 2541, span(2533.5, 2541), "past_the_end")],
    ["a start after the video's end", "42:19.000", "42:22.000", timeProblem(2539, 2542, span(2539, 2542), "past_the_end")],
  ])("names one time problem: %s", (_label, start, end, expected) => {
    expect(checkTypedCue(typed(start, end, "a"), LENGTH)).toStrictEqual(expected);
  });

  it("an end at the video's length passes, and one millisecond past it does not", () => {
    expect(checkTypedCue(typed("42:13.500", "42:18.347", "a"), LENGTH).time).toBeNull();
    expect(checkTypedCue(typed("42:13.500", "42:18.348", "a"), LENGTH).time).toBe("past_the_end");
    // In doubles 4096.002 * 1000 is a hair over 4,096,002, so an end compared in seconds times 1000
    // would be past this video's end. The check compares whole milliseconds, so it passes.
    expect(checkTypedCue(typed("1:08:13.000", "1:08:16.002", "a"), 4_096_002).time).toBeNull();
    expect(checkTypedCue(typed("1:08:13.000", "1:08:16.003", "a"), 4_096_002).time).toBe("past_the_end");
  });

  it("names one words problem: no words once cleaned, or more than 500 characters as the cap counts them", () => {
    const wordsOf = (text: string): readonly unknown[] => {
      const check = checkTypedCue(typed("0:01.000", "0:02.000", text), LENGTH);
      return [check.text, check.characters];
    };
    expect(MAX_CUE_CHARACTERS).toBe(500);
    expect(["", "  \n \r\n\t ", cp(0x01)].map(wordsOf)).toEqual([["empty_text", 0], ["empty_text", 0], ["empty_text", 0]]);
    expect(wordsOf("a".repeat(500))).toEqual([null, 500]);
    expect(wordsOf("a".repeat(501))).toEqual(["long_text", 501]);
    // An emoji is one character to the cap, though two UTF-16 units.
    expect(wordsOf(EMOJI.repeat(500))).toEqual([null, 500]);
    expect(wordsOf(EMOJI.repeat(501))).toEqual(["long_text", 501]);
    expect(wordsOf("a".repeat(512))).toEqual(["long_text", 512]);
  });

  it("gives a time problem and a words problem together, and then no cue", () => {
    const check = checkTypedCue(typed("6:04.200", "6:03.900", ""), LENGTH);
    expect([check.time, check.text, check.cue]).toEqual(["end_first", "empty_text", null]);
  });

  // The row check is worked out from the cue module's pieces, not by calling its check, so this holds
  // the two together: the same cue, or the same codes, with the core's bad_end read as end_first.
  it("says what the core's check says for every caption whose times read", () => {
    const table: readonly CaptionCue[] = [
      cue(1, 2, "a"), cue(2, 2, "a"), cue(3, 2, "a"), cue(2533.5, 2538.347, "a"), cue(2533.5, 2538.348, "a"),
      cue(2539, 2542, "a"), cue(1, 2, "  "), cue(1, 2, "a".repeat(500)), cue(1, 2, "a".repeat(501)),
      cue(1, 2, EMOJI.repeat(500)), cue(1, 2, EMOJI.repeat(501)), cue(3, 2, ""), cue(1, 2, "<b>x</b>"), cue(1, 2, "a\n\nb"),
      cue(0, 0.001, "x"), cue(2539, 2538, ""),
      // An end before its start that is also past the video's end: end_first comes first, as bad_end does.
      cue(2545, 2540, "a"),
    ];
    const mine = (one: CaptionCue): unknown => {
      const check = checkTypedCue(typedCue(one), LENGTH);
      return check.cue === null ? { codes: [check.time, check.text].filter((code) => code !== null) } : { cue: check.cue };
    };
    const theirs = (one: CaptionCue): unknown => {
      const check = checkCaptionCues([one], LENGTH);
      return check.ok ? { cue: check.cues[0] } : { codes: check.problems.map(({ code }) => (code === "bad_end" ? "end_first" : code)) };
    };
    expect(table.map(mine)).toEqual(table.map(theirs));
  });

  it("refuses a caption whose fields are not text, naming typed, and a length that is not a positive whole number of milliseconds, naming lengthMs", () => {
    // Each field in turn, so a shape check that forgets one throws some other error and fails here.
    const notText = [
      null,
      { start: 1, end: "0:01.000", text: "a" },
      { start: "0:01.000", end: 5, text: "a" },
      { start: "0:01.000", end: "0:02.000", text: 5 },
    ];
    for (const value of notText) {
      expect(isRefusalOf(thrownBy(() => checkTypedCue(loose<TypedCue>(value), LENGTH)), "typed")).toBe(true);
    }
    for (const length of [0, -1, 1.5, NaN, Infinity, "1000", 2 ** 53]) {
      const call = (): unknown => checkTypedCue(typed("0:01.000", "0:02.000", "a"), loose<number>(length));
      expect(isRefusalOf(thrownBy(call), "lengthMs")).toBe(true);
    }
  });

  it("never changes what it is given", () => {
    const given = Object.freeze(typed(" 5:56.4 ", "6:00,900", " so every step\nkeeps "));
    const copy = { ...given };
    expect(() => checkTypedCue(given, LENGTH)).not.toThrow();
    expect(given).toEqual(copy);
  });
});

describe("newCueAt", () => {
  it("starts at the playhead in whole milliseconds, lasts 3 seconds and has no words", () => {
    expect(NEW_CUE_SECONDS).toBe(3);
    expect(newCueAt(368, LENGTH)).toStrictEqual({ start: 368, end: 371, text: "" });
    expect(newCueAt(368.4267, LENGTH)).toStrictEqual({ start: 368.427, end: 371.427, text: "" });
    // A playhead a hair below 0 rounds to -0, and the caption starts at 0, as the cue module's times do.
    expect(Object.is(newCueAt(-0.0004, LENGTH)?.start, 0)).toBe(true);
  });

  it("is cut at the video's end", () => {
    expect(newCueAt(2536, LENGTH)?.end).toBe(2538.347);
    expect(newCueAt(2538.346, LENGTH)).toStrictEqual({ start: 2538.346, end: 2538.347, text: "" });
  });

  it("gives no caption when no length is left: at the video's end or after it", () => {
    expect([2538.347, 2538.3474, 3000].map((seconds) => newCueAt(seconds, LENGTH))).toEqual([null, null, null]);
  });

  it("refuses a playhead that is not a time of 0 or more, naming seconds, and a bad length, naming lengthMs", () => {
    for (const value of [NaN, -1, Infinity, "5"]) {
      expect(isRefusalOf(thrownBy(() => newCueAt(loose<number>(value), LENGTH)), "seconds")).toBe(true);
    }
    for (const length of [0, 1.5]) {
      expect(isRefusalOf(thrownBy(() => newCueAt(368, length)), "lengthMs")).toBe(true);
    }
  });
});

describe("showsAt, overlaps and timeOrder", () => {
  it("a caption shows from its start until just before its end", () => {
    const shown = span(356.4, 360.9);
    expect([356.4, 360.899, 356.399, 360.9].map((seconds) => showsAt(shown, seconds))).toEqual([true, true, false, false]);
  });

  it("two captions overlap only when each starts before the other ends", () => {
    const above = span(356.4, 360.9);
    expect(overlaps(above, span(360.5, 363.8))).toBe(true);
    expect(overlaps(above, span(360.9, 363.8))).toBe(false);
    expect(overlaps(span(10, 20), span(5, 8))).toBe(false);
    expect(overlaps(above, span(357, 358))).toBe(true);
    expect(overlaps(above, span(356.4, 360.9))).toBe(true);
  });

  it("orders by start, then end, as the core's check sorts", () => {
    expect(timeOrder(span(1, 2), span(1, 3))).toBeLessThan(0);
    expect(timeOrder(span(1, 9), span(2, 3))).toBeLessThan(0);
    expect(timeOrder(span(1, 3), span(1, 2))).toBeGreaterThan(0);
    expect(timeOrder(span(2, 3), span(1, 9))).toBeGreaterThan(0);
    expect(timeOrder(span(1, 2), span(1, 2))).toBe(0);
    const list = [cue(5, 6, "b"), cue(1.0004, 2.0006, "a"), cue(5, 5.5, "c"), cue(5, 5.5, "d"), cue(0, 9, "e")];
    expect(textsOf(checkCaptionCues(list, 10_000))).toEqual(["e", "a", "c", "d", "b"]);
    // The editor sorts the spans a check made, which are held to whole milliseconds.
    const held = list.map(({ start, end, text }) => cue(Math.round(start * 1000) / 1000, Math.round(end * 1000) / 1000, text));
    expect([...held].sort(timeOrder).map(({ text }) => text)).toEqual(["e", "a", "c", "d", "b"]);
  });
});

/** count captions one second long, each at its index, with the words text gives for that index. */
const oneSecond = (count: number, text: (index: number) => string): readonly CaptionCue[] =>
  Array.from({ length: count }, (_, index) => cue(index, index + 1, text(index)));
const A500 = "a".repeat(500);
// 1,954 captions of 500 letters and one of 341 write exactly 1 MiB: the header, then per caption its
// number, its fixed-width timing line, its words and four line ends.
const AT_CAP = oneSecond(1955, (index) => (index < 1954 ? A500 : "a".repeat(341)));
const OVER_CAP = oneSecond(1955, (index) => (index < 1954 ? A500 : "a".repeat(342)));
// Each e-acute is two bytes in UTF-8 and one UTF-16 unit, so this file is over the cap only in UTF-8.
const WIDE = oneSecond(1100, () => cp(0xe9).repeat(500));
const EDGES: ReadonlyArray<readonly [label: string, list: readonly CaptionCue[], problem: ListProblem | null]> = [
  ["no caption", [], "no_cues"],
  ["20,000 captions", oneSecond(MAX_CAPTION_CUES, () => "a"), null],
  ["20,001 captions", oneSecond(MAX_CAPTION_CUES + 1, () => "a"), "too_many"],
  ["a file of exactly 1 MiB", AT_CAP, null],
  ["a file one byte over 1 MiB", OVER_CAP, "too_large"],
  ["a file over 1 MiB in UTF-8 and under it in UTF-16 units", WIDE, "too_large"],
  ["20,001 captions of 500 letters", oneSecond(MAX_CAPTION_CUES + 1, () => A500), "too_many"],
];
const utf8Length = (cues: readonly CaptionCue[]): number => new TextEncoder().encode(captionVtt(cues)).length;

describe("listProblemOf", () => {
  it("names what is wrong with a whole list: none, more than 20,000, then more than 1 MiB of written file in UTF-8", () => {
    expect([utf8Length(AT_CAP), utf8Length(OVER_CAP)]).toEqual([MAX_CAPTION_BYTES, MAX_CAPTION_BYTES + 1]);
    expect(utf8Length(WIDE)).toBeGreaterThan(MAX_CAPTION_BYTES);
    expect(captionVtt(WIDE).length).toBeLessThan(MAX_CAPTION_BYTES);
    expect(EDGES.map(([label, list]) => [label, listProblemOf(list)])).toEqual(EDGES.map(([label, , problem]) => [label, problem]));
  });

  it("says what the core's check says at each of those edges, and refuses anything but a list, naming cues", () => {
    const theirs = (list: readonly CaptionCue[]): unknown => {
      const check = checkCaptionCues(list, 36_000_000);
      return check.ok ? null : check.problems;
    };
    const mine = (list: readonly CaptionCue[]): unknown => {
      const problem = listProblemOf(list);
      return problem === null ? null : [{ index: -1, code: problem }];
    };
    expect(EDGES.map(([label, list]) => [label, mine(list)])).toEqual(EDGES.map(([label, list]) => [label, theirs(list)]));
    for (const value of [null, "x", {}]) {
      expect(isRefusalOf(thrownBy(() => listProblemOf(loose<readonly CaptionCue[]>(value))), "cues")).toBe(true);
    }
  });
});

describe("what caption-edits.ts loads", () => {
  it("loads only caption-cues.ts and rules.ts, and no package, so the browser can load it", () => {
    const core = join(SRC, "lib", "media");
    const file = join(core, "caption-edits.ts");
    const named = (files: readonly string[]): readonly string[] => files.map((one) => relative(ROOT, one)).sort();
    const { files, packages } = loadsFrom(file);
    expect(named(files)).toEqual(named([file, join(core, "caption-cues.ts"), join(core, "rules.ts")]));
    expect(packages).toEqual([]);
    // Its one import is the cue module: a direct import of any other core file, even one the cue
    // module loads anyway, would be a new tie that the files above can't show.
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    expect(moduleReferences(source)).toEqual(["./caption-cues"]);
  });
});
