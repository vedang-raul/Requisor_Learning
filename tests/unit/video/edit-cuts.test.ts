// The edit as data (plan task E2c, decisions 5 to 10): the trim, the sections cut and the two marks,
// each step a new frozen value, and the parts a new version keeps, read back from the body the
// server would take. Frame E2's moment comes from fixtures/editor-frames.ts.
import type { KeptSpan } from "@/lib/media/clips";
import {
  bringBack, canCut, cutMarked, keptOf, markEnd, markStart, openEdit, setTrimEnd, setTrimStart, undoCut, type Edit,
} from "@/lib/video/edit-cuts";
import type { Span } from "@/lib/video/video-editing";
import { CAP_SECONDS, E1_KEPT, E2_KEPT, LIVE_KEPT, ORIGINAL_MS, PAUSES } from "./fixtures/editor-frames";

const inSeconds = (spans: readonly KeptSpan[]): readonly Span[] => spans.map(({ startMs, endMs }) => ({ start: startMs / 1000, end: endMs / 1000 }));
const opened = (): Edit => openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS);
const marked = (edit: Edit, start: number, end: number): Edit => markEnd(markStart(edit, start), end);
const cut = (edit: Edit, start: number, end: number): Edit => cutMarked(marked(edit, start, end));
const neverEdited = (): Edit => openEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS);
const span = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });

/** C10's 120 cuts on a video never edited: cut i from 5i + 2 to 5i + 2.6 seconds. */
const hundredTwentyCuts = (): Edit =>
  Array.from({ length: 120 }, (_, i) => i).reduce((edit, i) => cut(edit, 5 * i + 2, 5 * i + 2.6), neverEdited());

const frozenThrough = (edit: Edit): boolean => Object.isFrozen(edit) && Object.isFrozen(edit.cuts) && edit.cuts.every((each) => Object.isFrozen(each));

describe("openEdit", () => {
  it("a re-edit opens with the trim and the earlier cuts the live version's kept parts imply", () => {
    expect(opened()).toEqual({
      originalMs: 761_000, duration: 761, capSeconds: 1800, live: LIVE_KEPT, trimStart: 4, trimEnd: 751,
      cuts: [{ id: 1, start: 192, end: 245, earlier: true }], startMark: null, endMark: null, nextId: 2,
    });
    const three = openEdit({ originalMs: ORIGINAL_MS, kept: [span(4000, 192000), span(245000, 520000), span(545000, 751000)] }, CAP_SECONDS);
    expect([three.trimStart, three.trimEnd, three.cuts, three.nextId]).toEqual([4, 751, [
      { id: 1, start: 192, end: 245, earlier: true }, { id: 2, start: 520, end: 545, earlier: true },
    ], 3]);
    // Two stored parts that touch imply no cut between them.
    const touching = openEdit({ originalMs: ORIGINAL_MS, kept: [span(0, 100000), span(100000, 200000)] }, CAP_SECONDS);
    expect([touching.trimStart, touching.trimEnd, touching.cuts, touching.nextId]).toEqual([0, 200, [], 1]);
  });

  it("a video never edited opens whole, with no cuts and no marks", () => {
    const edit = neverEdited();
    expect([edit.trimStart, edit.trimEnd, edit.cuts, edit.nextId, edit.live, edit.startMark, edit.endMark]).toEqual([0, 761, [], 1, null, null, null]);
  });

  it("a stored part past the original's end is held to it or left out, and a length that is not a whole number from 1 opens an empty edit", () => {
    expect(openEdit({ originalMs: ORIGINAL_MS, kept: [span(0, 761800)] }, CAP_SECONDS).trimEnd).toBe(761);
    const outside = openEdit({ originalMs: ORIGINAL_MS, kept: [span(0, 100000), span(761200, 761900)] }, CAP_SECONDS);
    expect([outside.trimEnd, outside.cuts]).toEqual([100, []]);
    const lengths = [0, -5, 1.5, NaN];
    expect(lengths.map((originalMs) => {
      const edit = openEdit({ originalMs, kept: LIVE_KEPT }, CAP_SECONDS);
      return [originalMs, edit.duration, edit.trimStart, edit.trimEnd, edit.cuts];
    })).toEqual(lengths.map((originalMs) => [originalMs, 0, 0, 0, []]));
  });
});

describe("the trim and the marks", () => {
  it("the trim's two ends stay half a second apart and inside the video", () => {
    const edit = opened();
    expect(setTrimStart(edit, 750.9).trimStart).toBe(750.5);
    expect(setTrimStart(edit, -3).trimStart).toBe(0);
    expect(setTrimEnd(edit, 2).trimEnd).toBe(4.5);
    expect(setTrimEnd(edit, 9999).trimEnd).toBe(761);
    const short = openEdit({ originalMs: 300, kept: null }, CAP_SECONDS);
    expect([setTrimStart(short, 0.1) === short, setTrimEnd(short, 0.1) === short]).toEqual([true, true]);
  });

  it("each mark is set on its own and stays inside the video", () => {
    const start = markStart(opened(), 520);
    expect([start.startMark, start.endMark]).toEqual([520, null]);
    const both = markEnd(start, 545);
    expect([both.startMark, both.endMark]).toEqual([520, 545]);
    expect([markStart(opened(), -1).startMark, markEnd(opened(), 9999).endMark]).toEqual([0, 761]);
    expect([markEnd(opened(), -1).endMark, markStart(opened(), 9999).startMark]).toEqual([0, 761]);
    const moved = markStart(both, 600);
    expect([moved.startMark, moved.endMark]).toEqual([600, 545]);
  });

  it("Cut this part is off until both marks are set and the end comes after the start", () => {
    const edit = opened();
    const offs = [edit, markStart(edit, 520), markEnd(edit, 545), marked(edit, 545, 520), marked(edit, 520, 520)];
    expect(offs.map(canCut)).toEqual([false, false, false, false, false]);
    expect(offs.map((each) => cutMarked(each) === each)).toEqual([true, true, true, true, true]);
    expect(canCut(marked(edit, 520, 545))).toBe(true);
  });

  it("a marked part shorter than half a second leaves Cut this part off", () => {
    expect(canCut(marked(opened(), 520, 520.4))).toBe(false);
    expect(canCut(marked(opened(), 520, 520.5))).toBe(true);
  });
});

describe("cutting and bringing back", () => {
  it("cutting adds the marked part as a new cut in time order and clears both marks", () => {
    const e2 = cut(opened(), 520, 545);
    expect([e2.cuts, e2.startMark, e2.endMark, e2.nextId]).toEqual([
      [{ id: 1, start: 192, end: 245, earlier: true }, { id: 2, start: 520, end: 545, earlier: false }], null, null, 3,
    ]);
    const further = cut(e2, 60, 90);
    expect(further.cuts).toEqual([
      { id: 3, start: 60, end: 90, earlier: false }, { id: 1, start: 192, end: 245, earlier: true }, { id: 2, start: 520, end: 545, earlier: false },
    ]);
    // A cut that starts where another does comes after it, by id.
    expect(cut(e2, 192, 200).cuts.map(({ id }) => id)).toEqual([1, 3, 2]);
  });

  it("Bring back takes out an earlier cut, Undo a new one, and each leaves the rest", () => {
    const edit = markStart(cut(opened(), 520, 545), 600);
    expect(bringBack(edit, 1).cuts).toEqual([{ id: 2, start: 520, end: 545, earlier: false }]);
    expect(undoCut(edit, 2).cuts).toEqual([{ id: 1, start: 192, end: 245, earlier: true }]);
    expect([bringBack(edit, 2), undoCut(edit, 1), bringBack(edit, 7), undoCut(edit, 7)].map((each) => each === edit)).toEqual([true, true, true, true]);
    expect([bringBack(edit, 1).startMark, undoCut(edit, 2).startMark]).toEqual([600, 600]);
  });

  it("ids are never used twice", () => {
    const first = cut(opened(), 520, 545);
    const again = cut(undoCut(first, 2), 520, 545);
    expect([first.cuts[1].id, again.cuts[1].id]).toEqual([2, 3]);
  });
});

describe("keptOf", () => {
  it("what is kept is the trim with the cuts and the pauses taken out, as the server will keep it", () => {
    const e2 = cut(opened(), 520, 545);
    expect(keptOf(e2, PAUSES)).toEqual(inSeconds(E2_KEPT));
    expect(keptOf(e2, PAUSES)).toHaveLength(17);
    const e1 = opened();
    expect(keptOf(e1, PAUSES)).toEqual(inSeconds(E1_KEPT));
    expect(keptOf(e1, PAUSES)).toHaveLength(16);
    expect(keptOf(e2)).toEqual([{ start: 4, end: 192 }, { start: 245, end: 520 }, { start: 545, end: 751 }]);
    const many = keptOf(hundredTwentyCuts());
    expect(many).toHaveLength(100);
    expect(many[0]).toEqual({ start: 0, end: 107 });
  });
});

describe("every step", () => {
  it("a step that changes nothing gives back the very same edit, and no step writes to the edit it was given", () => {
    const first = marked(opened(), 520, 545);
    const before = JSON.parse(JSON.stringify(first)) as unknown;
    const unchanged = [
      setTrimStart(first, 4), setTrimEnd(first, 751), markStart(first, 520), markEnd(first, 545),
      setTrimStart(first, NaN), setTrimEnd(first, NaN), markStart(first, NaN), markEnd(first, NaN),
      setTrimStart(first, Infinity), markEnd(first, -Infinity),
    ];
    expect(unchanged.map((each) => each === first)).toEqual(unchanged.map(() => true));
    const changed = [
      setTrimStart(first, 10), setTrimEnd(first, 700), markStart(first, 500), markEnd(first, 560), cutMarked(first),
      bringBack(first, 1), undoCut(cutMarked(first), 2), openEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS),
    ];
    expect([first, ...changed].map(frozenThrough)).toEqual([first, ...changed].map(() => true));
    expect(changed.map((each) => each === first)).toEqual(changed.map(() => false));
    expect(first).toEqual(before);
  });
});
