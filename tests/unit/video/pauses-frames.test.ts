// The approved frames are the acceptance test of the pause rules (plan task PTa): frame E1's version,
// opened with the state it stored, reads as one cut and 14 pauses, draws frame E1's pieces and
// numbers with the lesson's words, and with Cut 2 made draws frame E2's; Save new version stays
// off until something changes, and the save bar then reads the save mock's S2 for frame E2's edit.
// The middle dot is built from its code, so this file stays ASCII.
import { readEditorState, type EditorState } from "@/lib/media/editor-state";
import { cutMarked, markEnd, markStart, OFF_PAUSES, type Edit } from "@/lib/video/edit-cuts";
import { pausedSeconds, pausesCut, pausesView, reopenEdit, storedStateOf, withPauses } from "@/lib/video/edit-pauses";
import { editorFrame, type EditorFrame } from "@/lib/video/editor-frame";
import { EDITOR_WORDS } from "@/lib/video/editor-words";
import type { Span } from "@/lib/video/video-editing";
import {
  CAP_SECONDS, E1_KEPT, E1_PIECES, E1_STATE, E2_KEPT, E2_PIECES, LIVE_KEPT, ORIGINAL_MS, PAUSES, PAUSES_MS,
} from "./fixtures/editor-frames";

const D = ` ${String.fromCharCode(0x00b7)} `;
const FRAME_E2_LENGTH = `New version runs 9:37 of the original 12:41${D}14 pauses cut${D}2 sections cut`; // 442
const FRAME_E2_LABEL = "Timeline, 12:41 in all: Cut 1 from 3:12 to 4:05, Cut 2 from 8:40 to 9:05, playhead at 5:58. New version length 9:37."; // 415
// 47% of 12:41, where frame E2's playhead stands and which its video names as 5:58.
const FRAME_E2_POSITION = 357.67;
// Frame E1's numbers in the lesson's words: frame E1 itself reads "Edit runs" (editor.html:332), a take's line.
const E1_LENGTH = `New version runs 10:02 of the original 12:41${D}14 pauses cut${D}1 section cut`;

const reopened = reopenEdit({ originalMs: ORIGINAL_MS, kept: E1_KEPT }, CAP_SECONDS, E1_STATE);
const e1 = markEnd(markStart(reopened, 520), 545);
const e2 = cutMarked(e1);

const frameOf = (edit: Edit, position: number): EditorFrame => editorFrame(edit, pausesCut(edit), position);
const foundOf = (edit: Edit): readonly Span[] => edit.pauses.found as readonly Span[];
const reopenFrom = (state: EditorState | null, kept = E1_KEPT): Edit => reopenEdit({ originalMs: ORIGINAL_MS, kept }, CAP_SECONDS, state);

describe("the pause rules on the approved frames", () => {
  it("frame E1's version with its stored state reopens as 1 cut and 14 pauses", () => {
    expect(reopened.cuts).toEqual([{ id: 1, start: 192, end: 245, earlier: true }]);
    expect(reopened.pauses).toEqual({ on: true, level: 10, found: PAUSES });
    expect(pausesCut(reopened)).toEqual(PAUSES);
    expect(pausedSeconds(reopened)).toBe(92.081);
    // editor.html:369, :483. All 14 could be cut, and the trim with Cut 1 leaves room for 98, so no line goes under it.
    expect(pausesView(reopened)).toEqual({ on: true, level: 10, line: "14 pauses found, 1:32 in all.", note: null, candidates: 14, long: false });
  });

  it("reopened, it reads unchanged: Save new version off, with the save bar's reason (S1), Go back to the original on", () => {
    const frame = frameOf(reopened, 0);
    expect([frame.canMake, frame.canGoBack, frame.saveLine]).toEqual([false, true, EDITOR_WORDS.saveWhy]);
    expect(frame.lengthLine).toBe(E1_LENGTH);
    expect(frame.rows.map(({ text, linkText }) => [text, linkText])).toEqual([[`Cut 1${D}3:12 to 4:05${D}53 s`, "Bring back"]]);
  });

  it("frame E1's pieces and numbers, with the lesson's words", () => {
    const frame = frameOf(e1, 545);
    expect(frame.pieces).toEqual(E1_PIECES);
    expect(frame.tags).toEqual([{ text: "Cut 1", left: 28.71, selected: false }, { text: "Selected", left: 69.98, selected: true }]);
    expect([frame.lengthLine, frame.canCut]).toEqual([E1_LENGTH, true]);
  });

  it("frame E2's pieces, line and label", () => {
    const frame = frameOf(e2, FRAME_E2_POSITION);
    expect(frame.pieces).toEqual(E2_PIECES);
    expect(frame.tags.map(({ text, left }) => [text, left])).toEqual([["Cut 1", 28.71], ["Cut 2", 69.98]]);
    expect([frame.lengthLine, frame.label]).toEqual([FRAME_E2_LENGTH, FRAME_E2_LABEL]);
    expect(frame.canMake).toBe(true);
    // The save mock's S2 notes: "Frame E2's edit would read" this, from its reopened pauses and its two cuts.
    expect(frame.saveLine).toBe(`Start 0:04${D}End 12:31${D}14 pauses cut${D}2 sections cut${D}New length 9:37`);
    expect(frame.rows.map(({ linkLabel }) => linkLabel)).toEqual(["Bring back cut 1", "Undo cut 2"]);
    // Cut 2 lies between two of the 14 pauses and takes none of their time, and the trim with two cuts leaves room for 97.
    expect(pausesView(e2)).toEqual({ on: true, level: 10, line: "14 pauses found, 1:32 in all.", note: null, candidates: 14, long: false });
  });

  it("frame E2's version stores its state and reopens as it was stored", () => {
    const stored = storedStateOf(e2);
    expect(stored).toEqual({
      v: 1, trim: { startMs: 4000, endMs: 751000 }, cuts: [{ startMs: 192000, endMs: 245000 }, { startMs: 520000, endMs: 545000 }],
      pauses: { on: true, level: 10, spans: PAUSES_MS },
    });
    expect(storedStateOf(reopened)).toEqual(E1_STATE);
    const again = reopenFrom(stored, E2_KEPT);
    expect([again.cuts.map(({ earlier }) => earlier), foundOf(again).length]).toEqual([[true, true], 14]);
    const frame = frameOf(again, FRAME_E2_POSITION);
    expect([frame.pieces, frame.lengthLine]).toEqual([E2_PIECES, FRAME_E2_LENGTH]);
    expect(frame.rows.map(({ linkLabel }) => linkLabel)).toEqual(["Bring back cut 1", "Bring back cut 2"]);
    expect(frame.canMake).toBe(false);
  });

  it("a state one millisecond off, or one the live version does not have, falls back to today's rule", () => {
    const offByOne: readonly EditorState[] = [
      { ...E1_STATE, trim: { startMs: 4001, endMs: 751_000 } },
      { ...E1_STATE, pauses: { ...E1_STATE.pauses, spans: [{ startMs: 46421, endMs: 54032 }, ...E1_STATE.pauses.spans.slice(1)] } },
    ];
    // Both read, so each falls back on the body check alone.
    expect(offByOne.map((state) => readEditorState(state) !== null)).toEqual([true, true]);
    expect(offByOne.map((state) => {
      const edit = reopenFrom(state);
      return [edit.cuts.length, edit.cuts.every(({ earlier }) => earlier), edit.pauses === OFF_PAUSES];
    })).toEqual([[15, true, true], [15, true, true]]);
    const elsewhere = reopenFrom(E1_STATE, LIVE_KEPT);
    expect([elsewhere.cuts.length, elsewhere.pauses === OFF_PAUSES]).toEqual([1, true]);
    const none = reopenFrom(null);
    const frame = frameOf(none, 0);
    expect([none.cuts.length, frame.lengthLine, frame.canMake]).toEqual([15, `New version runs 10:02 of the original 12:41${D}15 sections cut`, false]);
  });

  it("with the box off the stored pauses wait, and ticking it cuts them", () => {
    const waiting = reopenFrom({ ...E1_STATE, pauses: { ...E1_STATE.pauses, on: false } }, LIVE_KEPT);
    expect([waiting.cuts.length, waiting.pauses.on, foundOf(waiting).length]).toEqual([1, false, 14]);
    // Off, the view counts none of the 14 stored and draws no line.
    const offView = { on: false, level: 10, line: null, note: null, candidates: 0, long: false };
    expect([frameOf(waiting, 0).canMake, pausesView(waiting)]).toEqual([false, offView]);
    const ticked = frameOf(withPauses(waiting, { ...waiting.pauses, on: true }), 0);
    expect([ticked.canMake, ticked.lengthLine]).toEqual([true, E1_LENGTH]);
  });
});
