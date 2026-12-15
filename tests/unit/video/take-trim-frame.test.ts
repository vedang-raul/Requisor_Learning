// What the recorder's trim reads for a take (board row TK; the trim mock of 11 Dec, Open Design project
// requisor-feedback-1211, recorder-trim.html, R1 at :377 and R2 at :396; the owner took every default that day): the
// take's timeline, its ruler and label, the trim's two ends, the length line once trimmed, Reset, and what complete is
// sent. The mock draws a take of 12:41 (761 s), with the playhead at 3:05 in R1, and trimmed to 0:04 and 12:31 with
// the playhead at 6:20 in R2: these tests take its numbers as drawn. Every trim the moves make must be one that
// complete takes (take-trim.ts), for takes up to the most the recorder lets upload, the cap plus half a second.
import { readTakeTrim, takeEndLimitMs, takeKeptSpan, type TakeTrim } from "@/lib/media/take-trim";
import { openEdit, type Edit } from "@/lib/video/edit-cuts";
import { editorFrame } from "@/lib/video/editor-frame";
import { openTakeTrim, takeTrimFrame, trimTouched, wireTrim } from "@/lib/video/take-trim-frame";
import { moveTrim, nudgeTrim, trimKey, type HandleKey, type TrimSide, type TrimStep } from "@/lib/video/trim-input";

/** The mock's take: 12:41. */
const TAKE_SECONDS = 761;
/** Any cap above the take will do: the frames draw nothing that depends on it. */
const CAP = 1800;
/** R1's playhead, 3:05, and R2's, 6:20. */
const R1_PLAYHEAD = 185;
const R2_PLAYHEAD = 380;
const SIDES: readonly TrimSide[] = ["start", "end"];
const STEPS: readonly TrimStep[] = [-0.1, 0.1, -1, 1];
const key = (name: string): HandleKey => ({ key: name, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
const KEYS: readonly HandleKey[] = [key("Home"), key("End")];

function opened(seconds: number = TAKE_SECONDS, cap: number = CAP): Edit {
  const edit = openTakeTrim(seconds, cap);
  if (edit === null) throw new Error(`no trim for a take of ${seconds} s`);
  return edit;
}
/** R2's moment: the handles moved to 0:04 and 12:31. */
const r2 = (): Edit => moveTrim(moveTrim(opened(), "start", 4), "end", 751);
const wire = (startMs: number, endMs: number | null): TakeTrim => ({ startMs, endMs });

describe("openTakeTrim", () => {
  it("opens a take of a second or more whole, on its length from the recorder's clock, under the cap", () => {
    expect(opened()).toEqual(openEdit({ originalMs: 761_000, kept: null }, CAP));
    expect([opened().trimStart, opened().trimEnd, opened(1).trimEnd, opened(1800.5).originalMs]).toEqual([0, 761, 1, 1_800_500]);
  });

  it("gives null for a take under a second, a length that isn't a finite number, and a cap that isn't a whole number from 1", () => {
    const takes = [0, 0.999, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e300];
    expect(takes.map((seconds) => openTakeTrim(seconds, CAP))).toEqual(takes.map(() => null));
    const caps = [0, -1, 1.5, Number.NaN];
    expect(caps.map((cap) => openTakeTrim(TAKE_SECONDS, cap))).toEqual(caps.map(() => null));
  });
});

describe("takeTrimFrame on the mock's frames", () => {
  it("the ruler: 0:00, 3:00, 6:00, 9:00 and 12:41, the editor's own", () => {
    expect(takeTrimFrame(opened(), R1_PLAYHEAD).ruler).toEqual([
      { text: "0:00", left: 0 }, { text: "3:00", left: 23.65 }, { text: "6:00", left: 47.31 }, { text: "9:00", left: 70.96 }, { text: "12:41", left: 100 },
    ]);
  });

  it("R1: the whole take, the handles at the two ends, no length line and Reset off", () => {
    const frame = takeTrimFrame(opened(), R1_PLAYHEAD);
    expect(frame.label).toBe("Timeline, 12:41 in all: playhead at 3:05. Edited length 12:41.");
    expect([frame.trim.start.left, frame.trim.end.left, frame.playhead]).toEqual([0, 100, 24.31]);
    expect([frame.trim.max, frame.trim.start.value, frame.trim.end.value]).toEqual([761, 0, 761]);
    expect(frame.kept).toEqual({ kind: "kept", left: 0, width: 100 });
    expect([frame.lengthLine, frame.canReset]).toEqual([null, false]);
    expect(frame.keptSpans).toEqual([{ start: 0, end: 761 }]);
  });

  it("R2: trimmed to 0:04 and 12:31, the kept piece between the handles, the length line and Reset on", () => {
    const frame = takeTrimFrame(r2(), R2_PLAYHEAD);
    expect([frame.trim.start.left, frame.trim.end.left, frame.playhead]).toEqual([0.53, 98.69, 49.93]);
    expect(frame.kept).toEqual({ kind: "kept", left: 0.53, width: 98.16 });
    expect(frame.label).toBe("Timeline, 12:41 in all: playhead at 6:20. Edited length 12:27.");
    expect(frame.lengthLine).toBe("Edit runs 12:27 of the original 12:41");
    expect(frame.canReset).toBe(true);
    // Play the edit plays these; each handle's bounds are the editor's, half a second from the other end.
    expect(frame.keptSpans).toEqual([{ start: 4, end: 751 }]);
    expect([frame.trim.start.min, frame.trim.start.max, frame.trim.end.min, frame.trim.end.max]).toEqual([0, 750.5, 4.5, 761]);
  });

  it("the trim, the ruler and the playhead are the editor's own pieces", () => {
    for (const [edit, position] of [[opened(), R1_PLAYHEAD], [r2(), R2_PLAYHEAD]] as const) {
      const mine = takeTrimFrame(edit, position);
      const lesson = editorFrame(edit, [], position);
      expect([mine.trim, mine.ruler, mine.playhead]).toEqual([lesson.trim, lesson.ruler, lesson.playhead]);
    }
  });

  it("holds a playhead outside the take to it, and reads one that isn't a number as 0", () => {
    const at = (position: number): readonly unknown[] => {
      const frame = takeTrimFrame(r2(), position);
      return [frame.playhead, frame.label];
    };
    expect([at(-5), at(1000), at(Number.NaN)]).toEqual([
      [0, "Timeline, 12:41 in all: playhead at 0:00. Edited length 12:27."],
      [100, "Timeline, 12:41 in all: playhead at 12:41. Edited length 12:27."],
      [0, "Timeline, 12:41 in all: playhead at 0:00. Edited length 12:27."],
    ]);
  });

  it("draws no kept piece when the trim keeps nothing under the cap: a start at the cap on a take half a second over it", () => {
    const frame = takeTrimFrame(moveTrim(opened(1800.5), "start", 1800), 0);
    expect([frame.kept, frame.keptSpans, frame.canReset]).toEqual([null, [], true]);
    expect(frame.lengthLine).toBe("Edit runs 0:00 of the original 30:01");
  });

  // The D9 fix of 14 Dec (board row TK-L7): R1's length line's row holds this room from before the first trim
  // (take-review-views.tsx), so a first trim whose line wraps, under Larger text at phone widths, adds no height. The
  // kept length is never longer than the take, so the line with both times the take's length is the widest it can be.
  it("lengthRoom: the length line with both times the take's length, the same whole and trimmed", () => {
    const room = "Edit runs 12:41 of the original 12:41";
    expect(takeTrimFrame(opened(), R1_PLAYHEAD)).toHaveProperty("lengthRoom", room);
    expect(takeTrimFrame(r2(), R2_PLAYHEAD)).toHaveProperty("lengthRoom", room);
    // A take under ten minutes, one over an hour, and one half a second over the cap, whose length reads a second up.
    expect(takeTrimFrame(opened(12), 0)).toHaveProperty("lengthRoom", "Edit runs 0:12 of the original 0:12");
    expect(takeTrimFrame(opened(3761, 14_400), 0)).toHaveProperty("lengthRoom", "Edit runs 1:02:41 of the original 1:02:41");
    expect(takeTrimFrame(moveTrim(opened(1800.5), "start", 1800), 0)).toHaveProperty("lengthRoom", "Edit runs 30:01 of the original 30:01");
  });
});

describe("trimTouched", () => {
  it("compares the trim's values, never the edit's identity", () => {
    const back = moveTrim(moveTrim(r2(), "start", 0), "end", TAKE_SECONDS);
    expect(back).not.toBe(opened());
    expect([opened(), r2(), back, moveTrim(opened(), "start", 4), moveTrim(opened(), "end", 751)].map(trimTouched))
      .toEqual([false, true, false, true, true]);
  });
});

describe("wireTrim", () => {
  it("is null while untouched, the start alone with the end left at the take's end, and both ends once both moved", () => {
    expect(wireTrim(opened(), CAP)).toBeNull();
    expect(wireTrim(moveTrim(opened(), "start", 4), CAP)).toEqual(wire(4000, null));
    expect(wireTrim(r2(), CAP)).toEqual(wire(4000, 751_000));
    expect(wireTrim(moveTrim(opened(), "end", 751), CAP)).toEqual(wire(0, 751_000));
  });

  it("an end dragged back to the take's end goes back to null, and Reset makes the whole wire null again", () => {
    expect(wireTrim(moveTrim(r2(), "end", TAKE_SECONDS), CAP)).toEqual(wire(4000, null));
    // Reset puts both handles back at the ends (the mock's R1 notes): a trim opened again, or moved back by hand.
    expect(wireTrim(opened(), CAP)).toBeNull();
    expect(wireTrim(moveTrim(moveTrim(r2(), "start", 0), "end", TAKE_SECONDS), CAP)).toBeNull();
  });

  it("holds an explicit end to takeEndLimitMs, so a trim near the cap stays within it", () => {
    // A take half a second over the cap, which the recorder still lets upload: an end at 30:00.4 keeps one frame too
    // many from 0, so it is held to the limit; from 0:10 on, the cap plus the margin holds it instead.
    const take = opened(1800.5);
    expect(wireTrim(moveTrim(take, "end", 1800.4), CAP)).toEqual(wire(0, takeEndLimitMs(0, CAP)));
    expect(takeEndLimitMs(0, CAP)).toBe(1_799_966);
    expect(wireTrim(moveTrim(moveTrim(take, "start", 10), "end", 1800.4), CAP)).toEqual(wire(10_000, 1_800_400));
  });

  it("gives a frozen wire in whole milliseconds", () => {
    const typed = moveTrim(moveTrim(opened(), "start", 4.031), "end", 750.0005);
    const sent = wireTrim(typed, CAP);
    expect([sent, Object.isFrozen(sent)]).toEqual([wire(4031, 750_001), true]);
  });
});

describe("every trim the moves make is one complete takes", () => {
  // Each end moved to each time in both orders, then each nudge and each of a handle's Home and End from there.
  function trimsMade(seconds: number, cap: number): readonly Edit[] {
    const whole = opened(seconds, cap);
    const times = [...new Set([
      0, 0.1, 0.25, 0.5, 0.501, 1, seconds / 3, seconds / 2, seconds - 1, seconds - 0.6, seconds - 0.5, seconds - 0.4, seconds - 0.1,
      seconds - 0.001, seconds, seconds + 1, cap - 0.5, cap, cap + 0.25,
    ])];
    const moved = times.flatMap((start) => times.flatMap((end) => [
      moveTrim(moveTrim(whole, "start", start), "end", end), moveTrim(moveTrim(whole, "end", end), "start", start),
    ]));
    const stepped = moved.flatMap((edit) => SIDES.flatMap((side) => [
      ...STEPS.map((step) => nudgeTrim(edit, side, step)), ...KEYS.map((pressed) => trimKey(edit, side, pressed) ?? edit),
    ]));
    return [...moved, ...stepped];
  }

  it.each([1800, 14_400])("under a cap of %i s, for takes of 1, 60 and 761 s and the cap plus half a second", (cap) => {
    const wrong: string[] = [];
    let sent = 0;
    for (const seconds of [1, 60, 761, cap + 0.5]) {
      for (const edit of trimsMade(seconds, cap)) {
        const trim = wireTrim(edit, cap);
        const shown = `${seconds} s, trim ${edit.trimStart} to ${edit.trimEnd}: ${JSON.stringify(trim)}`;
        if ((trim === null) === trimTouched(edit)) wrong.push(`${shown}, touched ${trimTouched(edit)}`);
        if (trim === null) continue;
        sent += 1;
        if (JSON.stringify(readTakeTrim(trim)) !== JSON.stringify(trim)) wrong.push(`${shown}, refused by readTakeTrim`);
        if (takeKeptSpan(trim, cap) === null) wrong.push(`${shown}, refused by takeKeptSpan`);
      }
    }
    expect(wrong).toEqual([]);
    // The property can't pass on nothing: most of the moves trim.
    expect(sent).toBeGreaterThan(10_000);
  });
});
