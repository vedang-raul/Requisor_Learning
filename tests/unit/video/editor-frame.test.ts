// What frame E2 reads for an edit (plan task E2c, decisions 7, 8, 13 to 15): the timeline's pieces in
// percent, its tags, ruler and label, the length line, the trim's two ends (the sliders until the save
// mock's S3, the handles and typed times since), the mark buttons, the cut list
// and which buttons are on. The two approved frames are the acceptance test: fed frame E2's moment,
// the frame gives every number and word frame E2 draws, and fed frame E1's, its numbers. The middle
// dot is built from its code, so this file stays ASCII.
import type { KeptSpan } from "@/lib/media/clips";
import {
  bringBack, cutHeldAtLimit, cutHeldTooShort, cutMarked, markEnd, markStart, openEdit, setTrimEnd, setTrimStart, undoCut, type Edit,
  type EditPauses,
} from "@/lib/video/edit-cuts";
import { pausesCut, withPauses } from "@/lib/video/edit-pauses";
import { editorFrame, type EditorFrame } from "@/lib/video/editor-frame";
import { EDITOR_WORDS, PAUSE_WORDS } from "@/lib/video/editor-words";
import { canNudgeTrim, trimBounds } from "@/lib/video/trim-input";
import { CAP_SECONDS, E1_PIECES, E2_PIECES, LIVE_KEPT, ORIGINAL_MS, PAUSES, RULER } from "./fixtures/editor-frames";

const D = ` ${String.fromCharCode(0x00b7)} `;
const FRAME_E2_LENGTH = `New version runs 9:37 of the original 12:41${D}14 pauses cut${D}2 sections cut`; // 442
const FRAME_E2_LABEL = "Timeline, 12:41 in all: Cut 1 from 3:12 to 4:05, Cut 2 from 8:40 to 9:05, playhead at 5:58. New version length 9:37."; // 415
// 47% of 12:41, where frame E2's playhead stands and which its video names as 5:58.
const FRAME_E2_POSITION = 357.67;

const opened = openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS);
const e1 = markEnd(markStart(opened, 520), 545);
const e2 = cutMarked(e1);

const cut = (edit: Edit, start: number, end: number): Edit => cutMarked(markEnd(markStart(edit, start), end));
const neverEdited = (originalMs: number = ORIGINAL_MS): Edit => openEdit({ originalMs, kept: null }, CAP_SECONDS);
const frameOf = (edit: Edit, position = 0): EditorFrame => editorFrame(edit, [], position);
const kinds = (frame: EditorFrame, kind: string): number => frame.pieces.filter((piece) => piece.kind === kind).length;
const span = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });

/** 121 stored parts, which only a damaged row can hold: opened, its gaps are 120 cuts, cut i from 5i + 2 to 5i + 2.6 seconds. */
const KEPT_121: readonly KeptSpan[] = [
  span(0, 2000),
  ...Array.from({ length: 119 }, (_, k) => span(Math.round((5 * k + 2.6) * 1000), (5 * (k + 1) + 2) * 1000)),
  span(597_600, 761_000),
];

describe("editorFrame on the approved frames", () => {
  it("frame E2's numbers: 12:41 with the trim, 14 pauses and two cuts runs 9:37, with Cut 1 at 25.23% for 6.96%", () => {
    const frame = editorFrame(e2, PAUSES, FRAME_E2_POSITION);
    expect(frame.pieces).toEqual(E2_PIECES);
    expect(frame.tags).toEqual([{ text: "Cut 1", left: 28.71, selected: false }, { text: "Cut 2", left: 69.98, selected: false }]);
    expect(frame.ruler).toEqual(RULER);
    expect(frame.playhead).toBe(47);
    expect(frame.lengthLine).toBe(FRAME_E2_LENGTH);
    expect(frame.label).toBe(FRAME_E2_LABEL);
  });

  it("frame E1's numbers: one cut and a marked part run 10:02, with the selection at 68.33% for 3.29% and its tag at 69.98%", () => {
    const frame = editorFrame(e1, PAUSES, 545);
    expect(frame.pieces).toEqual(E1_PIECES);
    expect(frame.tags).toEqual([{ text: "Cut 1", left: 28.71, selected: false }, { text: "Selected", left: 69.98, selected: true }]);
    expect(frame.playhead).toBe(71.62);
    expect(frame.lengthLine).toBe(`New version runs 10:02 of the original 12:41${D}14 pauses cut${D}1 section cut`);
    expect([frame.markStart, frame.markEnd, frame.canCut]).toEqual([`Mark start${D}8:40`, `Mark end${D}9:05`, true]);
  });

  it("frame E2's controls, whole", () => {
    const frame = editorFrame(e2, PAUSES, FRAME_E2_POSITION);
    // The save mock's S3 changed this on purpose: the sliders' labels went with the sliders, and each end carries its
    // handle's place on the timeline's own scale and whether each of its nudges moves it. The review of 11 Dec added
    // each end's bounds, as far as it can go with the other where it stands.
    expect(frame.trim).toEqual({
      max: 761,
      start: { value: 4, min: 0, max: 750.5, left: 0.53, earlier: true, later: true },
      end: { value: 751, min: 4.5, max: 761, left: 98.69, earlier: true, later: true },
    });
    expect([frame.markStart, frame.markEnd, frame.canCut]).toEqual(["Mark start", "Mark end", false]);
    expect(frame.rows).toEqual([
      { id: 1, text: `Cut 1${D}3:12 to 4:05${D}53 s`, isNew: false, link: "bringBack", linkText: "Bring back", linkLabel: "Bring back cut 1" },
      { id: 2, text: `Cut 2${D}8:40 to 9:05${D}25 s`, isNew: true, link: "undo", linkText: "Undo", linkLabel: "Undo cut 2" },
    ]);
    expect([frame.keepsAnything, frame.canMake, frame.canGoBack, frame.makeHeld, frame.cutAtLimit, frame.cutTooShort]).toEqual([true, true, true, false, false, false]);
    // The save mock added two on purpose: the save bar's line (S1, S2) and Cut this part's reason for marks too close (S5).
    expect(Object.keys(frame).sort()).toEqual([
      "canCut", "canGoBack", "canMake", "cutAtLimit", "cutTooShort", "keepsAnything", "label", "lengthLine", "makeHeld", "markEnd", "markStart",
      "pieces", "playhead", "rows", "ruler", "saveLine", "tags", "trim",
    ]);
  });
});

describe("the save bar's line (the save mock's S1, S2 and S1's notes)", () => {
  it("opened with nothing changed, it says what turns Save on (S1)", () => {
    expect([frameOf(opened).saveLine, frameOf(neverEdited()).saveLine]).toEqual([EDITOR_WORDS.saveWhy, EDITOR_WORDS.saveWhy]);
  });

  it("after a trim, S2's summary: where the new version starts and ends, and how long it runs", () => {
    // S2's lesson: a 2:26 video never edited, trimmed with the two sliders to 0:05 and 2:20.
    const trimmed = setTrimEnd(setTrimStart(neverEdited(146_000), 5), 140);
    const frame = frameOf(trimmed);
    expect([frame.canMake, frame.saveLine]).toEqual([true, `Start 0:05${D}End 2:20${D}New length 2:15`]);
    // The same numbers as the length line under the timeline, and S3's handles for them (editor-save.html:861, :862).
    // The sliders' labels, "Start at 0:05" and "End at 2:20", went with the sliders (S3): the typed times show tenths.
    expect([frame.trim.start.value, frame.trim.end.value, frame.lengthLine]).toEqual([5, 140, "New version runs 2:15 of the original 2:26"]);
    expect([frame.trim.start.left, frame.trim.end.left, frame.pieces]).toEqual([3.42, 95.89, [{ kind: "kept", left: 3.42, width: 92.47 }]]);
  });

  it("frame E2's edit reads S2's longer form, with its pauses and its sections counted as the length line counts them", () => {
    expect(editorFrame(e2, PAUSES, FRAME_E2_POSITION).saveLine).toBe(`Start 0:04${D}End 12:31${D}14 pauses cut${D}2 sections cut${D}New length 9:37`);
    // With no pause cut, its count is left out with its dot: 188 + 275 + 206 = 669 s kept.
    expect(frameOf(e2).saveLine).toBe(`Start 0:04${D}End 12:31${D}2 sections cut${D}New length 11:09`);
  });

  it("an edit that keeps nothing says so, not what turns Save on (S1's notes)", () => {
    const nothing = frameOf(cut(opened, 4, 751));
    expect([nothing.keepsAnything, nothing.canMake, nothing.saveLine]).toEqual([false, false, EDITOR_WORDS.keepsNothing]);
    expect(frameOf(neverEdited(0)).saveLine).toBe(EDITOR_WORDS.keepsNothing);
  });

  it("while Save waits for the pauses, today's line for that (O1); on an unchanged edit nothing waits", () => {
    const held = withPauses(setTrimStart(opened, 10), { on: true, level: 10, found: null });
    const frame = editorFrame(held, pausesCut(held), 0);
    expect([frame.makeHeld, frame.canMake, frame.saveLine]).toEqual([true, false, PAUSE_WORDS.makeHeld]);
    const unchanged = withPauses(opened, { on: true, level: 10, found: null });
    expect(editorFrame(unchanged, pausesCut(unchanged), 0).saveLine).toBe(EDITOR_WORDS.saveWhy);
  });

  it("the line is a summary exactly when Save is on, and a reason exactly when it is off", () => {
    const edits = [opened, e1, e2, undoCut(e2, 2), cut(opened, 4, 751), setTrimStart(opened, 10), neverEdited(), neverEdited(0)];
    const reasons: readonly string[] = [EDITOR_WORDS.saveWhy, EDITOR_WORDS.keepsNothing, PAUSE_WORDS.makeHeld];
    expect(edits.map((edit) => frameOf(edit)).map(({ canMake, saveLine }) => [canMake, saveLine.startsWith("Start "), reasons.includes(saveLine)]))
      .toEqual(edits.map((edit) => (frameOf(edit).canMake ? [true, true, false] : [false, false, true])));
    expect(edits.map((edit) => frameOf(edit).canMake)).toEqual([false, false, true, false, false, true, false, false]);
  });
});

describe("the trim's two ends (the save mock's S3)", () => {
  it("each end's handle sits on the timeline's scale, and its nudges are on exactly when they move it", () => {
    const whole = neverEdited(146_000);
    // With its bounds since the review of 11 Dec: the start up to half a second before the end, the end down to half a
    // second after the start.
    expect(frameOf(whole).trim).toEqual({
      max: 146,
      start: { value: 0, min: 0, max: 145.5, left: 0, earlier: false, later: true },
      end: { value: 146, min: 0.5, max: 146, left: 100, earlier: true, later: false },
    });
    // Half a second apart, neither end's nudge toward the other moves it; the ones away from it still do.
    const close = frameOf(setTrimStart(setTrimEnd(whole, 140), 139.5)).trim;
    expect([close.start.earlier, close.start.later, close.end.earlier, close.end.later]).toEqual([true, false, false, true]);
    // The flags are canNudgeTrim's own, the 100-part limit included (a damaged row past it), so the rule is written
    // once; the bounds are trimBounds' own.
    const damaged = openEdit({ originalMs: ORIGINAL_MS, kept: KEPT_121 }, CAP_SECONDS);
    for (const edit of [whole, opened, e2, setTrimStart(opened, 139.5), damaged, neverEdited(0)]) {
      const { start, end } = frameOf(edit).trim;
      expect([start.earlier, start.later, end.earlier, end.later]).toEqual([
        canNudgeTrim(edit, "start", -0.1), canNudgeTrim(edit, "start", 0.1), canNudgeTrim(edit, "end", -0.1), canNudgeTrim(edit, "end", 0.1),
      ]);
      expect([start.value, end.value]).toEqual([edit.trimStart, edit.trimEnd]);
      expect([{ min: start.min, max: start.max }, { min: end.min, max: end.max }]).toEqual([trimBounds(edit, "start"), trimBounds(edit, "end")]);
    }
  });
});

describe("which of the box's buttons are on", () => {
  it("Save new version is off until the edit differs from the live version, and when nothing is kept", () => {
    expect(frameOf(opened).canMake).toBe(false);
    expect(frameOf(e2).canMake).toBe(true);
    expect(frameOf(undoCut(e2, 2)).canMake).toBe(false);
    // The same parts are kept, so nothing would change.
    expect(frameOf(cut(bringBack(opened, 1), 192, 245)).canMake).toBe(false);
    const nothing = frameOf(cut(opened, 4, 751));
    expect([nothing.keepsAnything, nothing.canMake]).toEqual([false, false]);
    expect(nothing.lengthLine.startsWith("New version runs 0:00")).toBe(true);
  });

  it("Make waits while the box is ticked with nothing found (O1)", () => {
    // A trim change, so Make would be on.
    const trimmed = setTrimStart(opened, 10);
    const buttons = (pauses: EditPauses): readonly boolean[] => {
      const edit = withPauses(trimmed, pauses);
      const frame = editorFrame(edit, pausesCut(edit), 0);
      return [frame.makeHeld, frame.canMake];
    };
    expect(buttons({ on: true, level: 10, found: null })).toEqual([true, false]);
    // Found with none, found with the frames' 14, and the box off: nothing waits.
    const others: readonly EditPauses[] = [
      { on: true, level: 10, found: [] }, { on: true, level: 10, found: PAUSES }, { on: false, level: 10, found: null },
    ];
    expect(others.map((pauses) => buttons(pauses))).toEqual([[false, true], [false, true], [false, true]]);
  });

  it("Make waits only when it would be on: ticked with nothing found on an unchanged edit, nothing waits (O1)", () => {
    // The live version's own edit and a video never edited: unticking would not turn Make on, so no line may say it
    // would (review S1 of PTd-w). Make stays off either way.
    const held = (edit: Edit): readonly boolean[] => {
      const ticked = withPauses(edit, { on: true, level: 10, found: null });
      const frame = editorFrame(ticked, pausesCut(ticked), 0);
      return [frame.makeHeld, frame.canMake];
    };
    expect([held(opened), held(neverEdited())]).toEqual([[false, false], [false, false]]);
  });

  it("Go back to the original is off while the live version is the whole original", () => {
    expect(frameOf(neverEdited()).canGoBack).toBe(false);
    expect(frameOf(opened).canGoBack).toBe(true);
    expect(frameOf(openEdit({ originalMs: ORIGINAL_MS, kept: [{ startMs: 0, endMs: 761_000 }] }, CAP_SECONDS)).canGoBack).toBe(false);
    // An original a little over the cap: its whole is one span clamped to the cap, as its live version is.
    expect(frameOf(openEdit({ originalMs: 1_800_400, kept: [{ startMs: 0, endMs: 1_800_000 }] }, 1800)).canGoBack).toBe(false);
  });
});

describe("editorFrame on other edits", () => {
  it("the first opening of a video never edited", () => {
    const frame = editorFrame(neverEdited(), [], 0);
    expect(frame.pieces).toEqual([{ kind: "kept", left: 0, width: 100 }]);
    expect([frame.tags, frame.rows, frame.playhead]).toEqual([[], [], 0]);
    expect(frame.lengthLine).toBe("New version runs 12:41 of the original 12:41");
    expect(frame.label).toBe("Timeline, 12:41 in all: playhead at 0:00. New version length 12:41.");
    expect([frame.keepsAnything, frame.canMake, frame.canGoBack, frame.canCut]).toEqual([true, false, false, false]);
  });

  it("an edit of length 0 draws nothing and keeps nothing", () => {
    const frame = editorFrame(neverEdited(0), [], 0);
    expect([frame.pieces, frame.tags, frame.rows, frame.playhead]).toEqual([[], [], [], 0]);
    expect(frame.ruler).toEqual([{ text: "0:00", left: 0 }, { text: "0:00", left: 100 }]);
    expect([frame.keepsAnything, frame.canMake, frame.canGoBack]).toEqual([false, false, false]);
  });

  it("past 100 parts Cut this part stops, and an edit opened past 100 parts shows what the server will make", () => {
    const attempts = Array.from({ length: 120 }, (_, i) => i).reduce((edit, i) => cut(edit, 5 * i + 2, 5 * i + 2.6), neverEdited());
    const stopped = frameOf(attempts);
    // The last attempt's marks stay, so its part shows as selected.
    expect([kinds(stopped, "kept"), kinds(stopped, "cut"), kinds(stopped, "selected"), stopped.rows.length, stopped.canCut])
      .toEqual([100, 99, 1, 99, false]);
    expect(stopped.lengthLine).toBe(`New version runs 11:42 of the original 12:41${D}99 sections cut`);
    const damaged = frameOf(openEdit({ originalMs: ORIGINAL_MS, kept: KEPT_121 }, CAP_SECONDS));
    expect([kinds(damaged, "kept"), kinds(damaged, "cut"), damaged.rows.length]).toEqual([100, 120, 120]);
    // 701.6 s kept, not keptSegments' own 689.
    expect(damaged.lengthLine).toBe(`New version runs 11:42 of the original 12:41${D}120 sections cut`);
  });

  it("cutAtLimit follows cutHeldAtLimit", () => {
    // 99 cuts fill the 100 parts: marks that would split a part are refused; marks too close, or over Cut 1, are not.
    const full = Array.from({ length: 99 }, (_, i) => i).reduce((edit, i) => cut(edit, 5 * i + 2, 5 * i + 2.6), neverEdited());
    const marked = (edit: Edit, start: number, end: number): Edit => markEnd(markStart(edit, start), end);
    const edits = [marked(full, 600, 601), full, marked(full, 600, 600.4), marked(full, 2.1, 2.8), e1, opened];
    expect(edits.map((edit) => frameOf(edit).cutAtLimit)).toEqual([true, false, false, false, false, false]);
    expect(edits.map((edit) => frameOf(edit).cutAtLimit)).toEqual(edits.map((edit) => cutHeldAtLimit(edit)));
  });

  it("cutTooShort follows cutHeldTooShort: S5's two marks at 0:00, a part under half a second, and one backwards", () => {
    // S5: the preview opens paused at 0:00, so Mark start then Mark end without playing marks 0:00 twice.
    const atZero = markEnd(markStart(neverEdited(146_000), 0), 0);
    const frame = frameOf(atZero);
    expect([frame.markStart, frame.markEnd, frame.canCut, frame.cutTooShort, frame.cutAtLimit]).toEqual([`Mark start${D}0:00`, `Mark end${D}0:00`, false, true, false]);
    const edits = [atZero, markEnd(markStart(opened, 520), 520.4), markEnd(markStart(opened, 545), 520), e1, opened, markStart(opened, 520), e2];
    expect(edits.map((edit) => frameOf(edit).cutTooShort)).toEqual([true, true, true, false, false, false, false]);
    expect(edits.map((edit) => frameOf(edit).cutTooShort)).toEqual(edits.map((edit) => cutHeldTooShort(edit)));
  });

  it("the kept length is summed in whole milliseconds, so 186,500 ms rounds up to 3:07", () => {
    // Summed in seconds, these eight parts come to 186.49999999999997, which would round down to 3:06.
    const kept = [
      [4896, 22290], [23710, 26096], [27436, 34175], [36871, 37506], [40380, 66880], [68340, 115459], [116837, 158934], [162180, 205810],
    ].map(([startMs, endMs]) => ({ startMs, endMs }));
    const frame = frameOf(openEdit({ originalMs: ORIGINAL_MS, kept }, CAP_SECONDS));
    expect(frame.lengthLine).toBe(`New version runs 3:07 of the original 12:41${D}7 sections cut`);
    expect(frame.label.endsWith(". New version length 3:07.")).toBe(true);
  });

  it("a cut the trim has swallowed keeps its row and draws nothing, and one the trim crosses is drawn up to the trim", () => {
    const swallowed = frameOf(setTrimStart(e2, 300));
    expect(swallowed.rows.map(({ id, text }) => [id, text])).toEqual([[1, `Cut 1${D}3:12 to 4:05${D}53 s`], [2, `Cut 2${D}8:40 to 9:05${D}25 s`]]);
    expect(swallowed.pieces.filter(({ kind }) => kind === "cut")).toEqual([{ kind: "cut", left: 68.33, width: 3.29 }]);
    expect(swallowed.tags).toEqual([{ text: "Cut 2", left: 69.98, selected: false }]);
    // The label names it by its marked times.
    expect(swallowed.label).toContain("Cut 1 from 3:12 to 4:05, Cut 2 from 8:40 to 9:05,");
    const crossed = frameOf(setTrimStart(e2, 200));
    expect(crossed.pieces.filter(({ kind }) => kind === "cut")[0]).toEqual({ kind: "cut", left: 26.28, width: 5.91 });
    expect(crossed.tags[0]).toEqual({ text: "Cut 1", left: 29.24, selected: false });
  });

  it.each([
    [761, ["3:00", "6:00", "9:00"], "12:41"],
    [720, ["3:00", "6:00", "9:00"], "12:00"],
    [2538, ["10:00", "20:00", "30:00"], "42:18"],
    [10_800, ["1:00:00", "2:00:00"], "3:00:00"],
    [14_400, ["1:00:00", "2:00:00", "3:00:00"], "4:00:00"],
    [50, ["0:10", "0:20", "0:30", "0:40"], "0:50"],
    [3, ["0:01", "0:02"], "0:03"],
    // Past ten hours no step leaves four marks or fewer, so the last step, two hours, serves.
    [36_001, ["2:00:00", "4:00:00", "6:00:00", "8:00:00"], "10:00:01"],
  ])("the ruler leaves at most four marks and drops one within half a step of the end (%d s)", (seconds, marks, end) => {
    const { ruler } = frameOf(neverEdited(seconds * 1000));
    expect(ruler.map(({ text }) => text)).toEqual(["0:00", ...marks, end]);
    expect([ruler[0].left, ruler[ruler.length - 1].left]).toEqual([0, 100]);
    expect(ruler.slice(1, -1).every(({ left }) => left > 0 && left < 100)).toBe(true);
  });

  it("one mark shows its time on its own button and draws no selection", () => {
    const one = frameOf(markStart(opened, 520));
    expect([one.markStart, one.markEnd, kinds(one, "selected"), one.canCut]).toEqual([`Mark start${D}8:40`, "Mark end", 0, false]);
    const backwards = frameOf(markEnd(markStart(opened, 545), 520));
    expect([kinds(backwards, "selected"), backwards.tags.some(({ selected }) => selected)]).toEqual([0, false]);
    expect(backwards.label).not.toContain("selection");
  });

  it("cuts are numbered by their place, so the rows and the tags close up after one is taken out", () => {
    const frame = frameOf(bringBack(e2, 1));
    expect(frame.rows).toEqual([
      { id: 2, text: `Cut 1${D}8:40 to 9:05${D}25 s`, isNew: true, link: "undo", linkText: "Undo", linkLabel: "Undo cut 1" },
    ]);
    expect(frame.tags).toEqual([{ text: "Cut 1", left: 69.98, selected: false }]);
  });

  it("the playhead stays inside the bar", () => {
    const at = (position: number): EditorFrame => frameOf(e2, position);
    expect([at(-5).playhead, at(9999).playhead, at(NaN).playhead]).toEqual([0, 100, 0]);
    // The label's own time is held too: 9999 reads the end, 12:41, not 2:46:39.
    expect([at(-5).label, at(9999).label, at(NaN).label].map((label) => label.slice(label.indexOf("playhead"), label.indexOf("."))))
      .toEqual(["playhead at 0:00", "playhead at 12:41", "playhead at 0:00"]);
  });

  it("the frame leaves the edit and the pauses as they were", () => {
    const pausesBefore = JSON.parse(JSON.stringify(PAUSES)) as unknown;
    const editBefore = JSON.parse(JSON.stringify(e2)) as unknown;
    expect([Object.isFrozen(e2), Object.isFrozen(e2.cuts), Object.isFrozen(PAUSES), PAUSES.every((pause) => Object.isFrozen(pause))])
      .toEqual([true, true, true, true]);
    editorFrame(e2, PAUSES, FRAME_E2_POSITION);
    expect([e2, PAUSES]).toEqual([editBefore, pausesBefore]);
  });
});
