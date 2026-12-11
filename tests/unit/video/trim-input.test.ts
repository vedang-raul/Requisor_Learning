// The trim's inputs (the save mock of 11 Dec, Open Design project requisor-feedback-1211, editor-save.html, frame S3,
// "A better trim", lines 818-935; the owner took every default that day): a time written and read in tenths, the
// moves a typed time, a nudge, a handle's keys, Set start here, Set end here and a dragged handle make, and a point
// on the timeline read as a time. The holding is edit-cuts.ts's own (the video, and TRIM_GAP_SECONDS between the
// start and the end), so these tests check that every input reaches it, not the rule again. S3's video runs 2:26;
// here it runs 146.37 s, a length that isn't a whole tenth, so the end's own time is tested where it differs from
// its tenth. The minus sign and the full-width five are built from their codes, so this file stays ASCII.
import { markStart, openEdit, setTrimEnd, setTrimStart, toWholeMs, TRIM_GAP_SECONDS, type Edit } from "@/lib/video/edit-cuts";
import { editorFrame } from "@/lib/video/editor-frame";
import { editorClock } from "@/lib/video/editor-words";
import {
  canNudgeTrim, formatTenths, handleMove, moveTrim, nudgeTrim, parseTime, pointerTime, trimAt, trimBounds, trimKey, typedTime, typeTrim,
  type HandleKey, type TrimSide, type TrimStep,
} from "@/lib/video/trim-input";
import { CAP_SECONDS, LIVE_KEPT, ORIGINAL_MS } from "./fixtures/editor-frames";

const MINUS = String.fromCharCode(0x2212);
const FULL_WIDTH_FIVE = String.fromCharCode(0xff15);
/** S3's video, 2:26, with a length that isn't a whole tenth: its end shows 2:26.4. */
const S3_MS = 146_370;
const S3_END = 146.37;
/** The timeline's box on the page: 500 px wide from 100 px. */
const BOX = { left: 100, width: 500 };
const RIGHT = BOX.left + BOX.width;
const STEPS: readonly TrimStep[] = [-0.1, 0.1, -1, 1];
const SIDES: readonly TrimSide[] = ["start", "end"];

const video = (originalMs: number = S3_MS): Edit => openEdit({ originalMs, kept: null }, CAP_SECONDS);
/** S3's moment: the handles dragged to 0:05 and 2:20. */
const trimmed = (): Edit => setTrimEnd(setTrimStart(video(), 5), 140);
/** The live version frame E2 of the editor mock re-edits: 0:04 to 12:31, with Cut 1. */
const reopened = (): Edit => openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS);
const sides = (edit: Edit): readonly number[] => [edit.trimStart, edit.trimEnd];
const saveOn = (edit: Edit): boolean => editorFrame(edit, [], 0).canMake;
const press = (key: string, held: Partial<Omit<HandleKey, "key">> = {}): HandleKey =>
  ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...held });

/** The time a point on BOX stands for, which every test here expects to read. */
function at(x: number, duration: number): number {
  const time = pointerTime(x, BOX, duration);
  if (time === null) throw new Error(`no time at ${x}`);
  return time;
}

describe("formatTenths", () => {
  it("writes minutes, seconds and tenths, as S3 does", () => {
    expect([5, 140, 62, 146, 0].map(formatTenths)).toEqual(["0:05.0", "2:20.0", "1:02.0", "2:26.0", "0:00.0"]);
  });

  it("rounds to the nearest tenth, a half up, from the time's whole milliseconds", () => {
    const times = [0.04, 0.05, 5.3, 59.94, 59.95, 146.37, 146.35, 146.349, 754.2];
    expect(times.map((seconds) => [seconds, formatTenths(seconds)])).toEqual([
      [0.04, "0:00.0"], [0.05, "0:00.1"], [5.3, "0:05.3"], [59.94, "0:59.9"], [59.95, "1:00.0"], [146.37, "2:26.4"], [146.35, "2:26.4"],
      [146.349, "2:26.3"], [754.2, "12:34.2"],
    ]);
  });

  it("writes the hours first from an hour on, as the shown time reaches it", () => {
    const times = [3761, 3599.94, 3599.95, 3600, 36000.5, 7322.25];
    expect(times.map((seconds) => [seconds, formatTenths(seconds)])).toEqual([
      [3761, "1:02:41.0"], [3599.94, "59:59.9"], [3599.95, "1:00:00.0"], [3600, "1:00:00.0"], [36000.5, "10:00:00.5"], [7322.25, "2:02:02.3"],
    ]);
  });

  it("a time below 0, or not a finite number, reads 0:00.0, as the clock reads 0:00", () => {
    expect([-3, -0.04, NaN, Infinity, -Infinity].map(formatTenths)).toEqual(["0:00.0", "0:00.0", "0:00.0", "0:00.0", "0:00.0"]);
  });

  it("every tenth shows, where today's whole seconds hide the first few presses (S3's notes)", () => {
    expect([editorClock(5), editorClock(5.1)]).toEqual(["0:05", "0:05"]);
    expect([formatTenths(5), formatTenths(5.1)]).toEqual(["0:05.0", "0:05.1"]);
    expect(new Set(Array.from({ length: 1000 }, (_, tenth) => formatTenths(tenth / 10))).size).toBe(1000);
    // From a time off the tenths, as Set start here leaves one, each tenth further shows too.
    expect(new Set(Array.from({ length: 30 }, (_, tenth) => formatTenths(toWholeMs(4.031 + tenth / 10)))).size).toBe(30);
  });
});

describe("parseTime", () => {
  it("reads what a person types, to the nearest tenth", () => {
    const typed: ReadonlyArray<readonly [string, number]> = [
      ["0:05.0", 5], ["5", 5], ["5.3", 5.3], ["1:05", 65], ["01:05.25", 65.3], ["1:02:41.0", 3761], ["  2:20.0  ", 140], ["0", 0],
      ["0:00.0", 0], ["2:26.4", 146.4], ["1:05.24", 65.2], ["0:59.95", 60], ["1:59.99", 120], ["0:00.05", 0.1], ["0:00.049", 0],
      ["5.", 5], [".5", 0.5],
    ];
    expect(typed.map(([text]) => [text, parseTime(text)])).toEqual(typed);
  });

  it("the first field may be any size; each field after a colon is under 60 and may be one digit", () => {
    const typed: ReadonlyArray<readonly [string, number]> = [["75", 75], ["90:00", 5400], ["100:00:00", 360000], ["1:2:3", 3723], ["1:5", 65]];
    expect(typed.map(([text]) => [text, parseTime(text)])).toEqual(typed);
  });

  it("anything it can't read is null", () => {
    const unread = [
      "", "   ", "abc", "5s", "1:0a", "-5", `${MINUS}5`, "+5", "1:75", "1:60", "1:60:00", "1:2:3:4", "NaN", "Infinity", "-Infinity", "1e3",
      "0x10", "1:", ":05", "1::05", "1: 05", "1 05", "5,3", "1.5:00", ".", "5.3.2", FULL_WIDTH_FIVE, "9".repeat(400),
    ];
    expect(unread.map((text) => [text, parseTime(text)])).toEqual(unread.map((text) => [text, null]));
  });
});

describe("typedTime", () => {
  it("a time past the video's end is refused, and the end's own shown time stands for the exact end", () => {
    const typed = ["2:26.4", "2:26.38", "2:26.35", "2:26.3", "1:02", "0", "2:26.5", "2:27", "1:00:00", "abc"];
    expect(typed.map((text) => [text, typedTime(text, S3_END)])).toEqual([
      ["2:26.4", S3_END], ["2:26.38", S3_END], ["2:26.35", S3_END], ["2:26.3", 146.3], ["1:02", 62], ["0", 0],
      ["2:26.5", null], ["2:27", null], ["1:00:00", null], ["abc", null],
    ]);
  });

  it("on a whole length the end is its own time, and on one whose tenth rounds down that tenth is the end", () => {
    expect([typedTime("2:26", 146), typedTime("2:26.0", 146), typedTime("2:26.1", 146)]).toEqual([146, 146, null]);
    // 146.34 s shows 2:26.3, so 2:26.3 is its exact end and 2:26.4 lies past it.
    expect([typedTime("2:26.3", 146.34), typedTime("2:26.4", 146.34), typedTime("2:26.2", 146.34)]).toEqual([146.34, null, 146.2]);
  });
});

describe("moving the start and the end", () => {
  it("trimAt reads a side", () => {
    expect([trimAt(trimmed(), "start"), trimAt(trimmed(), "end")]).toEqual([5, 140]);
  });

  it("moveTrim is edit-cuts.ts's own setTrimStart and setTrimEnd, the very same edit included", () => {
    const times = [-3, 0, 5, 62.4371, 139.9, 145.9, S3_END, 200, NaN, Infinity];
    for (const edit of [video(), trimmed(), reopened()]) {
      expect(times.map((seconds) => moveTrim(edit, "start", seconds))).toEqual(times.map((seconds) => setTrimStart(edit, seconds)));
      expect(times.map((seconds) => moveTrim(edit, "end", seconds))).toEqual(times.map((seconds) => setTrimEnd(edit, seconds)));
      expect(times.map((seconds) => moveTrim(edit, "start", seconds) === edit)).toEqual(times.map((seconds) => setTrimStart(edit, seconds) === edit));
      expect(times.map((seconds) => moveTrim(edit, "end", seconds) === edit)).toEqual(times.map((seconds) => setTrimEnd(edit, seconds) === edit));
    }
  });

  it("Set start here and Set end here take where the video stands in whole milliseconds, as Mark start does", () => {
    expect([moveTrim(trimmed(), "start", 62.4371).trimStart, markStart(trimmed(), 62.4371).startMark]).toEqual([62.437, 62.437]);
    expect(moveTrim(trimmed(), "end", 100.0006).trimEnd).toBe(100.001);
  });

  it("a nudge moves exactly a tenth or a second from where the side stands, on the tenths or off them", () => {
    expect(STEPS.map((step) => nudgeTrim(trimmed(), "start", step).trimStart)).toEqual([4.9, 5.1, 4, 6]);
    expect(STEPS.map((step) => nudgeTrim(trimmed(), "end", step).trimEnd)).toEqual([139.9, 140.1, 139, 141]);
    const off = moveTrim(trimmed(), "start", 4.031);
    expect(STEPS.map((step) => nudgeTrim(off, "start", step).trimStart)).toEqual([3.931, 4.131, 3.031, 5.031]);
    // Ten presses of a tenth make a whole second, with no drift.
    expect(Array.from({ length: 10 }).reduce<Edit>((edit) => nudgeTrim(edit, "start", 0.1), trimmed()).trimStart).toBe(6);
  });

  it("a nudge is held as the moves hold it, and canNudgeTrim says whether it moves at all", () => {
    const whole = video();
    expect(STEPS.map((step) => canNudgeTrim(whole, "start", step))).toEqual([false, true, false, true]);
    expect(STEPS.map((step) => canNudgeTrim(whole, "end", step))).toEqual([true, false, true, false]);
    expect([nudgeTrim(whole, "start", -0.1), nudgeTrim(whole, "end", 0.1)]).toEqual([whole, whole]);
    expect([nudgeTrim(whole, "start", -0.1) === whole, nudgeTrim(whole, "end", 1) === whole]).toEqual([true, true]);
    // Back a tenth from the end, and forward again: the exact end, not a tenth past it; a second forward is held there.
    const back = nudgeTrim(whole, "end", -0.1);
    expect([back.trimEnd, nudgeTrim(back, "end", 0.1).trimEnd, nudgeTrim(back, "end", 1).trimEnd]).toEqual([146.27, S3_END, S3_END]);
    // Half a second apart, neither side moves toward the other.
    const close = moveTrim(trimmed(), "start", 139.5);
    expect(STEPS.map((step) => canNudgeTrim(close, "start", step))).toEqual([true, false, true, false]);
    expect(STEPS.map((step) => canNudgeTrim(close, "end", step))).toEqual([false, true, false, true]);
    // A second forward from 0.8 s short of the end is held half a second before it, and still moves.
    const near = moveTrim(trimmed(), "start", 139.2);
    expect([canNudgeTrim(near, "start", 1), nudgeTrim(near, "start", 1).trimStart]).toEqual([true, 139.5]);
  });

  it("a typed time moves the side; one that can't be read or lies past the video's end changes nothing", () => {
    const edit = trimmed();
    expect([typeTrim(edit, "start", "0:07.5").trimStart, typeTrim(edit, "end", "2:00").trimEnd, typeTrim(edit, "end", " 2:26.4 ").trimEnd])
      .toEqual([7.5, 120, S3_END]);
    const refused = ["", "abc", "-5", `${MINUS}5`, "2:26.5", "3:00", "1:75", "1:2:3:4"];
    for (const side of SIDES) expect(refused.map((text) => typeTrim(edit, side, text) === edit)).toEqual(refused.map(() => true));
  });

  it("a typed time that shows as the side already does changes nothing, so an exact time is never rounded away", () => {
    const off = moveTrim(trimmed(), "start", 4.031);
    expect(["0:04.0", "4", "0:04.04"].map((text) => typeTrim(off, "start", text) === off)).toEqual([true, true, true]);
    expect(typeTrim(off, "start", "0:04.1").trimStart).toBe(4.1);
  });
});

describe("a handle's keys (the ARIA slider pattern)", () => {
  it("the arrows step a tenth, or a second with Shift; Home and End go as far as they can", () => {
    const keys: ReadonlyArray<readonly [string, boolean, ReturnType<typeof handleMove>]> = [
      ["ArrowLeft", false, -0.1], ["ArrowDown", false, -0.1], ["ArrowRight", false, 0.1], ["ArrowUp", false, 0.1],
      ["ArrowLeft", true, -1], ["ArrowDown", true, -1], ["ArrowRight", true, 1], ["ArrowUp", true, 1],
      ["Home", false, "earliest"], ["End", false, "latest"], ["Home", true, "earliest"], ["End", true, "latest"],
    ];
    expect(keys.map(([key, shiftKey]) => [key, shiftKey, handleMove(press(key, { shiftKey }))])).toEqual(keys);
  });

  it("every other key, and any key with Ctrl, Alt or Meta, is left alone", () => {
    const others = ["a", "Tab", "Enter", " ", "Escape", "PageUp", "PageDown", "Backspace", "Left", "Right"].map((key) => press(key));
    const held = [press("ArrowLeft", { ctrlKey: true }), press("ArrowRight", { altKey: true }), press("Home", { metaKey: true }), press("End", { ctrlKey: true })];
    expect([...others, ...held].map(handleMove)).toEqual([...others, ...held].map(() => null));
    expect([...others, ...held].map((key) => trimKey(trimmed(), "start", key))).toEqual([...others, ...held].map(() => null));
  });

  it("moves each handle as its nudges and the moves do", () => {
    const edit = trimmed();
    const start = [press("ArrowLeft"), press("ArrowUp", { shiftKey: true }), press("Home"), press("End")];
    expect(start.map((key) => trimKey(edit, "start", key)?.trimStart)).toEqual([4.9, 6, 0, 140 - TRIM_GAP_SECONDS]);
    const end = [press("ArrowDown"), press("ArrowRight", { shiftKey: true }), press("Home"), press("End")];
    expect(end.map((key) => trimKey(edit, "end", key)?.trimEnd)).toEqual([139.9, 141, 5 + TRIM_GAP_SECONDS, S3_END]);
  });

  it("a key the holding leaves no room for gives the very same edit, not null, so the view still takes it", () => {
    const whole = video();
    expect([trimKey(whole, "start", press("ArrowLeft")), trimKey(whole, "start", press("Home")), trimKey(whole, "end", press("End"))])
      .toEqual([whole, whole, whole]);
    expect(trimKey(whole, "end", press("ArrowUp")) === whole).toBe(true);
  });
});

describe("trimBounds (the review of 11 Dec)", () => {
  it("each side's bounds follow the other side, as the ARIA multi-thumb slider has them, in whole milliseconds", () => {
    // S3's moment: the start from 0 to half a second before the end, the end from half a second after the start to the
    // video's end. The handles told screen readers 0 and the length on both until then.
    expect(SIDES.map((side) => trimBounds(trimmed(), side))).toEqual([{ min: 0, max: 139.5 }, { min: 5.5, max: S3_END }]);
    // A length that isn't a whole tenth, and a start off the tenths, with no floating error.
    expect(SIDES.map((side) => trimBounds(video(), side))).toEqual([{ min: 0, max: 145.87 }, { min: 0.5, max: S3_END }]);
    expect(trimBounds(moveTrim(trimmed(), "start", 4.031), "end")).toEqual({ min: 4.531, max: S3_END });
  });

  it("each bound is where Home or End takes that side's handle, so the slider's ends are the ends its keys reach", () => {
    for (const edit of [video(), trimmed(), reopened(), moveTrim(trimmed(), "start", 4.031)]) {
      for (const side of SIDES) {
        const reached = [press("Home"), press("End")].map((key) => trimAt(trimKey(edit, side, key) ?? edit, side));
        expect(reached).toEqual([trimBounds(edit, side).min, trimBounds(edit, side).max]);
      }
    }
  });

  it("a trim opened closer than half a second, as a stored version's can be, still stands inside its bounds", () => {
    const close = openEdit({ originalMs: S3_MS, kept: [{ startMs: 1000, endMs: 1300 }] }, CAP_SECONDS);
    expect([sides(close), trimBounds(close, "start"), trimBounds(close, "end")]).toEqual([[1, 1.3], { min: 0, max: 1 }, { min: 1.3, max: S3_END }]);
    // A video of no length: every bound is 0.
    expect(SIDES.map((side) => trimBounds(video(0), side))).toEqual([{ min: 0, max: 0 }, { min: 0, max: 0 }]);
  });
});

describe("pointerTime", () => {
  it("reads a point on the timeline as a time in tenths, rounded first and then held to the video", () => {
    const xs = [BOX.left, RIGHT, RIGHT - 0.01, 350, 0, 900];
    expect(xs.map((x) => [x, pointerTime(x, BOX, S3_END)])).toEqual([[BOX.left, 0], [RIGHT, S3_END], [RIGHT - 0.01, S3_END], [350, 73.2], [0, 0], [900, S3_END]]);
    // S3's click at 42.74% of a 2:26 video, which moved the video to 1:02.
    expect(pointerTime(BOX.left + BOX.width * 0.4274, BOX, 146)).toBe(62.4);
  });

  it("on a length whose tenth rounds down, the far right still reads the exact end, as a typed time's end does", () => {
    // 146.34 s shows 2:26.3: the end handle dragged to the right must not trim 0.04 s off a whole video (the views'
    // drag, S3), as 761.234 s, which the sliders' steps once cut short (the shell's L21), must not lose 0.034 s.
    for (const end of [146.34, 761.234]) {
      expect([RIGHT, RIGHT - 0.01, 900].map((x) => pointerTime(x, BOX, end))).toEqual([end, end, end]);
      expect(pointerTime(RIGHT, BOX, end)).toBe(typedTime(formatTenths(end), end));
    }
    // A tenth short of the end's shown tenth is a time like any other.
    expect(pointerTime(BOX.left + BOX.width * (146.2 / 146.34), BOX, 146.34)).toBe(146.2);
  });

  it("a timeline with no width, a reading that isn't a finite number, or a length below 0 gives no time; a length of 0 gives 0", () => {
    const boxes = [{ left: 100, width: 0 }, { left: 100, width: -5 }, { left: 100, width: NaN }, { left: NaN, width: 500 }];
    expect(boxes.map((box) => pointerTime(300, box, S3_END))).toEqual([null, null, null, null]);
    const readings = [pointerTime(NaN, BOX, S3_END), pointerTime(300, BOX, NaN), pointerTime(300, BOX, Infinity), pointerTime(300, BOX, -1), pointerTime(300, BOX, 0)];
    expect(readings).toEqual([null, null, null, null, 0]);
  });
});

describe("the pins S3 needs", () => {
  it("an untouched trim stays exactly the original, so rounding alone never turns Save on", () => {
    // 146.34 s, whose tenth rounds down, joined on 11 Dec with the views: its far right once read 146.3.
    for (const whole of [video(), video(146_000), video(146_340)]) {
      const inputs = [
        typeTrim(whole, "start", formatTenths(whole.trimStart)), typeTrim(whole, "end", formatTenths(whole.trimEnd)),
        nudgeTrim(whole, "start", -0.1), nudgeTrim(whole, "start", -1), nudgeTrim(whole, "end", 0.1), nudgeTrim(whole, "end", 1),
        trimKey(whole, "start", press("Home")), trimKey(whole, "start", press("ArrowDown", { shiftKey: true })),
        trimKey(whole, "end", press("End")), trimKey(whole, "end", press("ArrowUp")),
        moveTrim(whole, "start", at(BOX.left, whole.duration)), moveTrim(whole, "end", at(RIGHT, whole.duration)),
        moveTrim(whole, "end", at(RIGHT - 0.01, whole.duration)), moveTrim(whole, "start", 0), moveTrim(whole, "end", whole.duration),
      ];
      expect(inputs.map((input) => input === whole)).toEqual(inputs.map(() => true));
      expect([saveOn(whole), sides(whole)]).toEqual([false, [0, whole.duration]]);
    }
    expect(formatTenths(S3_END)).toBe("2:26.4");
  });

  it("the times a reopened version shows, typed back, leave it as it was, on the tenths or off them", () => {
    const offTenths = openEdit({ originalMs: ORIGINAL_MS, kept: [{ startMs: 4031, endMs: 750_987 }] }, CAP_SECONDS);
    for (const edit of [reopened(), offTenths]) {
      const typed = [typeTrim(edit, "start", formatTenths(edit.trimStart)), typeTrim(edit, "end", formatTenths(edit.trimEnd))];
      expect(typed.map((each) => each === edit)).toEqual([true, true]);
      expect(saveOn(edit)).toBe(false);
    }
    expect([formatTenths(offTenths.trimStart), formatTenths(offTenths.trimEnd)]).toEqual(["0:04.0", "12:31.0"]);
  });

  it("the start stays half a second before the end, from every kind of input", () => {
    expect(TRIM_GAP_SECONDS).toBe(0.5);
    const edit = trimmed();
    const starts = [
      typeTrim(edit, "start", "2:25"), nudgeTrim(moveTrim(edit, "start", 139.2), "start", 1), trimKey(edit, "start", press("End")),
      moveTrim(edit, "start", at(RIGHT, S3_END)), moveTrim(edit, "start", 145),
    ];
    expect(starts.map((each) => (each === null ? null : sides(each)))).toEqual(starts.map(() => [139.5, 140]));
    const ends = [
      typeTrim(edit, "end", "0:01"), nudgeTrim(moveTrim(edit, "end", 5.8), "end", -1), trimKey(edit, "end", press("Home")),
      moveTrim(edit, "end", at(BOX.left, S3_END)), moveTrim(edit, "end", 2),
    ];
    expect(ends.map((each) => (each === null ? null : sides(each)))).toEqual(ends.map(() => [5, 5.5]));
  });

  it("a lecture of an hour or more reads and moves in hours", () => {
    const lecture = video(7_200_000);
    const typed = typeTrim(lecture, "start", "1:02:41.0");
    expect([typed.trimStart, formatTenths(typed.trimStart)]).toEqual([3761, "1:02:41.0"]);
    const nudged = nudgeTrim(moveTrim(lecture, "start", 3599.95), "start", 0.1);
    expect([nudged.trimStart, formatTenths(nudged.trimStart)]).toEqual([3600.05, "1:00:00.1"]);
    const early = typeTrim(lecture, "end", "1:59:59.9");
    expect([early.trimEnd, typeTrim(early, "end", "2:00:00.0").trimEnd, typeTrim(early, "end", "2:00:00.1") === early]).toEqual([7199.9, 7200, true]);
    expect(formatTenths(trimKey(lecture, "start", press("End"))?.trimStart ?? NaN)).toBe("1:59:59.5");
  });

  it("no move writes to the edit it was given, and every edit it gives is frozen", () => {
    const edit = trimmed();
    const before = JSON.parse(JSON.stringify(edit)) as unknown;
    const moved = [
      moveTrim(edit, "start", 10), moveTrim(edit, "end", 100), nudgeTrim(edit, "start", 0.1), nudgeTrim(edit, "end", -1),
      typeTrim(edit, "start", "0:07.5"), typeTrim(edit, "end", "2:00"), trimKey(edit, "start", press("Home")), trimKey(edit, "end", press("End")),
    ];
    expect(moved.map((each) => each !== null && each !== edit && Object.isFrozen(each))).toEqual(moved.map(() => true));
    expect(edit).toEqual(before);
  });
});
