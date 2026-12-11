// The edit as data (plan task E2c, decisions 5 to 10): the trim, the sections cut and the two marks,
// each step a new frozen value, and the parts a new version keeps, read back from the body the
// server would take. Frame E2's moment comes from fixtures/editor-frames.ts. Since plan task PTa
// the edit also holds the Pauses group, and no step takes the trim and the cuts past 100 parts.
import type { KeptSpan } from "@/lib/media/clips";
import {
  bringBack, canCut, cutHeldAtLimit, cutHeldTooShort, cutMarked, keptOf, markEnd, markStart, MIN_CUT_SECONDS, OFF_PAUSES, openEdit, sectionParts,
  setTrimEnd, setTrimStart, undoCut, type Edit, type SectionCut,
} from "@/lib/video/edit-cuts";
import type { Span } from "@/lib/video/video-editing";
import { CAP_SECONDS, E1_KEPT, E2_KEPT, LIVE_KEPT, ORIGINAL_MS, PAUSES } from "./fixtures/editor-frames";

const inSeconds = (spans: readonly KeptSpan[]): readonly Span[] => spans.map(({ startMs, endMs }) => ({ start: startMs / 1000, end: endMs / 1000 }));
const opened = (): Edit => openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS);
const marked = (edit: Edit, start: number, end: number): Edit => markEnd(markStart(edit, start), end);
const cut = (edit: Edit, start: number, end: number): Edit => cutMarked(marked(edit, start, end));
const neverEdited = (): Edit => openEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS);
const span = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });

/** count cuts of 0.6 s, cut i from from + 5i + 2 to from + 5i + 2.6 seconds, each made by marking and cutting. */
const cuts = (edit: Edit, from: number, count: number): Edit =>
  Array.from({ length: count }, (_, i) => i).reduce((each, i) => cut(each, from + 5 * i + 2, from + 5 * i + 2.6), edit);

/** 121 stored parts, which only a damaged row can hold: opened, its gaps are 120 cuts, cut i from 5i + 2 to 5i + 2.6 seconds. */
const KEPT_121: readonly KeptSpan[] = [
  span(0, 2000),
  ...Array.from({ length: 119 }, (_, k) => span(Math.round((5 * k + 2.6) * 1000), (5 * (k + 1) + 2) * 1000)),
  span(597_600, 761_000),
];

const frozenThrough = (edit: Edit): boolean => Object.isFrozen(edit) && Object.isFrozen(edit.cuts) && edit.cuts.every((each) => Object.isFrozen(each));

describe("openEdit", () => {
  it("a re-edit opens with the trim and the earlier cuts the live version's kept parts imply", () => {
    expect(opened()).toEqual({
      originalMs: 761_000, duration: 761, capSeconds: 1800, live: LIVE_KEPT, trimStart: 4, trimEnd: 751,
      cuts: [{ id: 1, start: 192, end: 245, earlier: true }], startMark: null, endMark: null, nextId: 2,
      pauses: { on: false, level: 10, found: null },
    });
    expect(opened().pauses).toBe(OFF_PAUSES);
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

  it("every time enters the edit in whole milliseconds, the precision a version's stored state keeps (PTa review S1)", () => {
    const trimmed = setTrimEnd(setTrimStart(opened(), 4.0006), 700.2341);
    expect([trimmed.trimStart, trimmed.trimEnd]).toEqual([4.001, 700.234]);
    const both = marked(opened(), 343.7199, 345.0004);
    expect([both.startMark, both.endMark]).toEqual([343.72, 345]);
    // A move that rounds to where the trim already is changes nothing.
    expect(setTrimStart(trimmed, 4.0009)).toBe(trimmed);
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

  it("cutHeldTooShort says the marks are too close exactly when that alone keeps Cut this part off (the save mock's S5)", () => {
    const edit = opened();
    // S5's case: the preview opens paused at 0:00, so Mark start then Mark end without playing marks 0:00 twice.
    const short = [marked(neverEdited(), 0, 0), marked(edit, 520, 520), marked(edit, 520, 520 + MIN_CUT_SECONDS - 0.001), marked(edit, 545, 520)];
    expect(short.map((each) => [cutHeldTooShort(each), canCut(each)])).toEqual([[true, false], [true, false], [true, false], [true, false]]);
    // No mark, one mark (the help line says what to do then), exactly half a second, and a part that cuts.
    const others = [edit, markStart(edit, 520), markEnd(edit, 545), marked(edit, 520, 520 + MIN_CUT_SECONDS), marked(edit, 520, 545)];
    expect(others.map((each) => [cutHeldTooShort(each), canCut(each)]))
      .toEqual([[false, false], [false, false], [false, false], [false, true], [false, true]]);
    // The rule is MIN_CUT_SECONDS's, which the line says and nothing changes: half a second.
    expect(MIN_CUT_SECONDS).toBe(0.5);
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
    // The server's merge still shows, now for a list only a damaged row can hold.
    const many = keptOf(openEdit({ originalMs: ORIGINAL_MS, kept: KEPT_121 }, CAP_SECONDS));
    expect(many).toHaveLength(100);
    expect(many[0]).toEqual({ start: 0, end: 107 });
  });
});

describe("the 100-part limit", () => {
  it("Cut this part turns off when the cut would take the trim and the cuts past 100 parts", () => {
    const attempts = cuts(neverEdited(), 0, 120);
    expect([attempts.cuts.length, sectionParts(attempts)]).toEqual([99, 100]);
    // The last attempt's marks stay.
    expect([attempts.startMark, attempts.endMark, canCut(attempts)]).toEqual([597, 597.6, false]);
    const marks = [[600, 601], [2.1, 2.8], [700, 761], [2.5, 7.1]];
    expect(marks.map(([start, end]) => canCut(marked(attempts, start, end)))).toEqual([false, true, true, true]);
    // 2.5 to 7.1 joins two parts.
    expect(sectionParts(cutMarked(marked(attempts, 2.5, 7.1)))).toBe(99);
  });

  it("cutHeldAtLimit is true only for a marked cut that withinLimit refuses", () => {
    // 99 cuts fill the 100 parts, and the last one made cleared the marks.
    const full = cuts(neverEdited(), 0, 99);
    expect([full.cuts.length, sectionParts(full), full.startMark, full.endMark]).toEqual([99, 100, null, null]);
    const refused = [marked(full, 600, 601), marked(full, 600, 600 + MIN_CUT_SECONDS)];
    expect(refused.map((edit) => [cutHeldAtLimit(edit), canCut(edit)])).toEqual([[true, false], [true, false]]);
    const below = marked(cuts(neverEdited(), 0, 98), 600, 601);
    expect([cutHeldAtLimit(below), canCut(below)]).toEqual([false, true]);
    // No marks, one mark, marks under MIN_CUT_SECONDS apart, and a cut that fits, over Cut 1, at the limit.
    const others = [full, markStart(full, 600), markEnd(full, 601), marked(full, 600, 600 + MIN_CUT_SECONDS - 0.001), marked(full, 2.1, 2.8)];
    expect(others.map((edit) => [cutHeldAtLimit(edit), canCut(edit)]))
      .toEqual([[false, false], [false, false], [false, false], [false, false], [false, true]]);
    // The two reasons never meet: at the limit, marks too close say they are too close, and a refused cut is the limit's alone.
    expect([...refused, ...others].map((edit) => cutHeldTooShort(edit))).toEqual([false, false, false, false, false, true, false]);
  });

  it("the trim never takes the cuts past 100 parts", () => {
    const late = cuts(setTrimStart(cuts(neverEdited(), 0, 60), 300), 300, 60);
    expect([late.cuts.length, sectionParts(late)]).toEqual([120, 61]);
    expect([setTrimStart(late, 0) === late, setTrimStart(late, 100) === late]).toEqual([true, true]);
    // 102.3 crosses one cut.
    expect([150, 102.3].map((seconds) => sectionParts(setTrimStart(late, seconds)))).toEqual([91, 100]);
    const early = cuts(setTrimEnd(cuts(neverEdited(), 400, 60), 400), 0, 60);
    expect([early.cuts.length, sectionParts(early)]).toEqual([120, 61]);
    expect(setTrimEnd(early, 761) === early).toBe(true);
    expect(sectionParts(setTrimEnd(early, 550))).toBe(91);
  });

  it("Bring back and Undo never take the cuts past 100 parts", () => {
    const inside = (edit: Edit): Edit => Array.from({ length: 49 }, (_, k) => k).reduce((each, k) => cut(each, 101 + 2 * k, 101.6 + 2 * k), edit);
    const after = (edit: Edit): Edit => Array.from({ length: 98 }, (_, j) => j).reduce((each, j) => cut(each, 300 + 4 * j, 300.6 + 4 * j), edit);
    const idAt = (edit: Edit, start: number): number => (edit.cuts.find((each) => each.start === start) as SectionCut).id;
    const made = after(inside(cut(neverEdited(), 100, 200)));
    expect([made.cuts.length, sectionParts(made)]).toEqual([148, 100]);
    expect(undoCut(made, idAt(made, 100)) === made).toBe(true);
    expect(sectionParts(undoCut(made, idAt(made, 300)))).toBe(99);
    const earlier = after(inside(openEdit({ originalMs: ORIGINAL_MS, kept: [span(0, 100000), span(200000, 761000)] }, CAP_SECONDS)));
    expect([earlier.cuts.length, sectionParts(earlier)]).toEqual([148, 100]);
    expect(bringBack(earlier, 1) === earlier).toBe(true);
  });

  it("an edit opened past 100 parts can still be trimmed in and cut down, never further", () => {
    const damaged = openEdit({ originalMs: ORIGINAL_MS, kept: KEPT_121 }, CAP_SECONDS);
    expect([damaged.cuts.length, sectionParts(damaged)]).toEqual([120, 121]);
    const trimmed = setTrimStart(damaged, 100);
    expect([trimmed.trimStart, sectionParts(trimmed)]).toEqual([100, 101]);
    const broughtBack = bringBack(damaged, 1);
    expect([broughtBack.cuts.length, sectionParts(broughtBack)]).toEqual([119, 120]);
    // A step that keeps the count is taken: marks exactly over Cut 1 make a cut that splits nothing.
    const over = marked(damaged, 2, 2.6);
    expect([canCut(over), sectionParts(cutMarked(over))]).toEqual([true, 121]);
    expect(canCut(marked(damaged, 650, 651))).toBe(false);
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

  it("every step keeps the pauses as they are", () => {
    const pauses = Object.freeze({ on: true, level: 12, found: Object.freeze([Object.freeze({ start: 46.421, end: 54.031 })]) });
    const edit: Edit = Object.freeze({ ...opened(), pauses });
    const withCut = cutMarked(marked(edit, 520, 545));
    const steps = [
      setTrimStart(edit, 10), setTrimEnd(edit, 700), markStart(edit, 520), markEnd(edit, 545), withCut, bringBack(edit, 1), undoCut(withCut, 2),
    ];
    expect(steps.map((each) => each === edit)).toEqual(steps.map(() => false));
    expect(steps.map((each) => each.pauses === pauses)).toEqual(steps.map(() => true));
  });
});
