// The pause rules of the video editor (plan task PTa, decisions 1 to 6 and 10 to 13): what each of
// the 21 sensitivity steps finds, which found pauses are cut (clipped to the trim, none inside a
// section cut, at most as many as fit in 100 parts), the "found" line and the line under it (PTd-w,
// O4 and O5), the state a version stores and reopening an editor from it. Found and cut spans are
// compared in whole milliseconds, since 0.05 x n + 0.18 is not exact in floating point.
import { MAX_INPUT_CLIPPINGS, type KeptSpan } from "@/lib/media/clips";
import { editBody, editSpans, sameKept, type EditBody } from "@/lib/media/edit-request";
import { readEditorState, type EditorState } from "@/lib/media/editor-state";
import {
  bringBack, cutMarked, DEFAULT_PAUSE_LEVEL, keptOf, markEnd, markStart, OFF_PAUSES, openEdit, sectionParts, setTrimEnd, setTrimStart, undoCut,
  type Edit,
} from "@/lib/video/edit-cuts";
import {
  foundPauses, LONG_VIDEO_MS, MIN_PAUSE_CUT_SECONDS, PAUSE_STEP_SECONDS, pausedSeconds, pausesCut, pausesView, reopenEdit, sensitivityOf,
  storedStateOf, withPauses,
} from "@/lib/video/edit-pauses";
import { editorFrame } from "@/lib/video/editor-frame";
import { DOT, PAUSE_WORDS } from "@/lib/video/editor-words";
import { findPauses, keptSegments, type Span } from "@/lib/video/video-editing";
import { CAP_SECONDS, LIVE_KEPT, ORIGINAL_MS } from "./fixtures/editor-frames";

/** A loudness envelope in 50 ms steps: [seconds, level] runs. */
const env = (...runs: Array<[number, number]>): number[] =>
  runs.flatMap(([seconds, level]) => Array<number>(Math.round(seconds / 0.05)).fill(level));
const ms = (spans: readonly Span[]): number[][] => spans.map(({ start, end }) => [Math.round(start * 1000), Math.round(end * 1000)]);
const cut = (edit: Edit, start: number, end: number): Edit => cutMarked(markEnd(markStart(edit, start), end));
const span = (start: number, end: number): Span => ({ start, end });
const kept = (startMs: number, endMs: number): KeptSpan => ({ startMs, endMs });
const foundOf = (edit: Edit): readonly Span[] => edit.pauses.found as readonly Span[];
// A time in seconds that is a whole number of milliseconds.
const onMs = (seconds: number): boolean => seconds === Math.round(seconds * 1000) / 1000;
// The list a body is made from before the server's 100-span hold.
const beforeHold = (edit: Edit, pauses: readonly Span[]): readonly KeptSpan[] =>
  editSpans(
    keptSegments(edit.trimStart, Math.max(edit.trimStart, edit.trimEnd), [...edit.cuts.map(({ start, end }) => span(start, end)), ...pauses]),
    edit.originalMs, edit.capSeconds,
  );
const frozenThrough = (edit: Edit): boolean => {
  const found = edit.pauses.found === null ? [] : [edit.pauses.found, ...edit.pauses.found];
  return [edit, edit.cuts, ...edit.cuts, edit.pauses, ...found].every((part) => Object.isFrozen(part));
};

const TAKE = env([2, 1], [2, 0], [2, 1], [1.2, 0], [2, 1], [0.65, 0], [2, 1], [0.5, 0], [2, 1]);
const SOFT = env([2, 1], [2, 0.1], [2, 1]);
const LIVE = openEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS);

// E7: a 100 s video trimmed to 10 to 90, with a cut from 40 to 50 and nine pauses found.
const E7_BASE = cut(setTrimEnd(setTrimStart(openEdit({ originalMs: 100_000, kept: null }, 1800), 10), 90), 40, 50);
const E7_FOUND = [[5, 8], [9, 12], [9.9, 10.2], [42, 45], [49, 52], [49.9, 50.2], [60, 60.3], [88, 95], [91, 93]].map(([start, end]) => span(start, end));
const E7 = withPauses(E7_BASE, { on: true, level: 10, found: E7_FOUND });

// A 25-minute video never edited, and 150 pauses: pause i from 10i + 2, removing 500 + 10 x (i mod 50) ms.
const V = openEdit({ originalMs: 1_500_000, kept: null }, 14_400);
const FOUND_150 = Array.from({ length: 150 }, (_, i) => span(10 * i + 2, 10 * i + 2 + 0.5 + (i % 50) * 0.01));
// All 150 lie inside the trim and remove at least a quarter second, so all 150 could be cut; the one
// part V has leaves room for 99, which take away 82.17 s (O5).
const LINE_150_99 = "150 pauses found. The 99 longest are cut, 1:22 in all.";

// LIVE trimmed to 700.2345, cut from 520.4567 to 545.1, and four pauses found at level 7.
const R_EDIT = withPauses(cut(setTrimEnd(LIVE, 700.2345), 520.4567, 545.1), {
  on: true, level: 7, found: [span(46.421, 54.031), span(266.35, 272.438), span(600, 601), span(699.5, 720)],
});

// A 40-minute video with 60 one-second cuts from 1902 s, and 950 pauses of half a second before them.
const BIG = Array.from({ length: 60 }, (_, j) => j)
  .reduce((edit, j) => cut(edit, 1902 + 5 * j, 1903 + 5 * j), openEdit({ originalMs: 2_400_000, kept: null }, 14_400));
const FOUND_950 = Array.from({ length: 950 }, (_, i) => span(2 * i + 0.5, 2 * i + 1));

/** 121 stored parts, which only a damaged row can hold: opened, its gaps are 120 cuts, cut i from 5i + 2 to 5i + 2.6 seconds. */
const KEPT_121: readonly KeptSpan[] = [
  kept(0, 2000),
  ...Array.from({ length: 119 }, (_, k) => kept(Math.round((5 * k + 2.6) * 1000), (5 * (k + 1) + 2) * 1000)),
  kept(597_600, 761_000),
];

describe("finding pauses", () => {
  it("a level is a whole step from 0 to 20", () => {
    expect([0, 10, 20, 7, -3, 25, 9.6, NaN].map((level) => sensitivityOf(level))).toEqual([0, 0.5, 1, 0.35, 0, 1, 0.5, 0.5]);
    expect([PAUSE_STEP_SECONDS, MIN_PAUSE_CUT_SECONDS, DEFAULT_PAUSE_LEVEL]).toEqual([0.05, 0.25, 10]);
  });

  it("foundPauses is findPauses on 50 ms steps at the level's sensitivity", () => {
    expect(ms(foundPauses(TAKE, 0))).toEqual([[2180, 3820]]);
    expect(ms(foundPauses(TAKE, 10))).toEqual([[2180, 3820], [6180, 7020]]);
    expect(ms(foundPauses(TAKE, 10))).toEqual(ms(findPauses(TAKE, 0.05, 0.5)));
    expect(ms(foundPauses(TAKE, 20))).toEqual([[2180, 3820], [6180, 7020], [9380, 9670]]);
  });

  it("a pause that would remove under a quarter second is not found", () => {
    expect(ms(findPauses(TAKE, 0.05, 1))).toEqual([[2180, 3820], [6180, 7020], [9380, 9670], [12030, 12170]]);
    expect(ms(foundPauses(TAKE, 20))).toEqual([[2180, 3820], [6180, 7020], [9380, 9670]]);
  });

  it("quiet is judged against the speaker, so the threshold steps with the level", () => {
    expect(ms(foundPauses(SOFT, 5))).toEqual([]);
    expect(ms(foundPauses(SOFT, 6))).toEqual([[2180, 3820]]);
  });

  it("a level outside 0 to 20 is held to it", () => {
    expect(foundPauses(TAKE, 25)).toEqual(foundPauses(TAKE, 20));
    expect(foundPauses(TAKE, -1)).toEqual(foundPauses(TAKE, 0));
    expect(foundPauses(TAKE, NaN)).toEqual(foundPauses(TAKE, 10));
    const found = foundPauses(TAKE, 10);
    expect([Object.isFrozen(found), found.every((each) => Object.isFrozen(each))]).toEqual([true, true]);
    expect(foundPauses([], 10)).toEqual([]);
  });

  it("found pauses are held to whole milliseconds, the precision a stored state keeps (review S1)", () => {
    expect(findPauses(TAKE, 0.05, 0.5).some(({ start, end }) => !onMs(start) || !onMs(end))).toBe(true);
    expect(foundPauses(TAKE, 10).every(({ start, end }) => onMs(start) && onMs(end))).toBe(true);
  });
});

describe("withPauses", () => {
  it("withPauses sets the pauses, and gives back the same edit when nothing changes", () => {
    expect([withPauses(LIVE, LIVE.pauses), withPauses(LIVE, { ...LIVE.pauses })].map((each) => each === LIVE)).toEqual([true, true]);
    expect(withPauses(LIVE, { ...LIVE.pauses, on: "yes" as unknown as boolean })).toBe(LIVE);
    expect(withPauses(LIVE, { ...LIVE.pauses, level: NaN })).toBe(LIVE);
    const twelve = withPauses(LIVE, { ...LIVE.pauses, level: 12 });
    expect(twelve.pauses).toEqual({ on: false, level: 12, found: null });
    expect(withPauses(twelve, { ...twelve.pauses, level: 12.4 })).toBe(twelve);
    expect(withPauses(LIVE, { ...LIVE.pauses, level: 30 }).pauses.level).toBe(20);
    const given = Object.freeze([span(NaN, 3), span(5, 4), span(20, 21), span(10, 11), span(30, 30)].map((each) => Object.freeze(each)));
    const copy = given.map((each) => ({ ...each }));
    const set = withPauses(LIVE, { on: true, level: 10, found: given });
    expect(set.pauses.found).toEqual([span(10, 11), span(20, 21)]);
    expect([set.pauses.found === given, frozenThrough(set)]).toEqual([false, true]);
    expect(given).toEqual(copy);
    // The same list, by reference, is kept as it is.
    expect(withPauses(set, { ...set.pauses, level: 11 }).pauses.found).toBe(set.pauses.found);
  });

  it("withPauses holds what it is given to whole milliseconds, and drops a pause the rounding leaves empty (review S1)", () => {
    const set = withPauses(LIVE, { on: true, level: 10, found: [span(30.0004, 31.0006), span(10.0001, 10.0004), span(20.2, 21)] });
    expect(set.pauses.found).toEqual([span(20.2, 21), span(30, 31.001)]);
  });
});

describe("the pauses cut", () => {
  it("pausesCut clips each pause to the trim and keeps one only if it removes a quarter second outside the cuts", () => {
    expect(ms(pausesCut(E7))).toEqual([[10000, 12000], [49000, 52000], [60000, 60300], [88000, 90000]]);
    expect(ms(keptOf(E7, pausesCut(E7)))).toEqual([[12000, 40000], [52000, 60000], [60300, 88000]]);
    expect(pausedSeconds(E7)).toBe(6.3);
    // The four that remove a quarter second are all the candidates: E7's two parts leave room for 98.
    expect(pausesView(E7)).toEqual({ on: true, level: 10, line: "4 pauses found, 0:06 in all.", note: null, candidates: 4, long: false });
  });

  it("off, or not read yet, cuts no pause and shows no line", () => {
    const off = withPauses(E7, { ...E7.pauses, on: false });
    expect([pausesCut(off), pausedSeconds(off), pausesView(off).line, off.pauses.found === E7.pauses.found]).toEqual([[], 0, null, true]);
    const unread = withPauses(E7_BASE, { on: true, level: 10, found: null });
    expect([pausesCut(unread), pausedSeconds(unread), pausesView(unread).line]).toEqual([[], 0, null]);
  });

  it("the budget keeps the longest pauses within 100 parts, and never undoes a section cut", () => {
    const edit = withPauses(V, { on: true, level: 10, found: FOUND_150 });
    const cutList = pausesCut(edit);
    expect(cutList).toHaveLength(99);
    expect(Math.min(...cutList.map(({ start, end }) => Math.round((end - start) * 1000)))).toBe(670);
    const cutStarts = cutList.map(({ start }) => start);
    const cameBack = FOUND_150.map((_, i) => i).filter((i) => !cutStarts.includes(FOUND_150[i].start));
    expect(cameBack).toEqual(FOUND_150.map((_, i) => i).filter((i) => i % 50 <= 16));
    expect(editSpans(keptOf(edit, cutList), 1_500_000, 14_400)).toHaveLength(100);
    const raw = beforeHold(edit, cutList);
    const body = editBody(keptOf(edit, cutList), 1_500_000, 14_400) as EditBody;
    // The list before the hold already has 100 spans, so the server merges nothing.
    expect([raw.length, body.kept.length, sameKept(raw, body.kept)]).toEqual([100, 100, true]);
    expect(pausedSeconds(edit)).toBe(82.17);
    expect(pausesView(edit).line).toBe(LINE_150_99);
  });

  it("on a tie the earliest comes back", () => {
    const edit = withPauses(cut(V, 995, 1000), { on: true, level: 10, found: FOUND_150 });
    const cutList = pausesCut(edit);
    expect(cutList).toHaveLength(98);
    const isCut = (i: number): boolean => cutList.some(({ start }) => start === FOUND_150[i].start);
    // 17, 67 and 117 each remove 670 ms.
    expect([17, 67, 117, 16, 18].map(isCut)).toEqual([false, true, true, false, true]);
    expect(beforeHold(edit, cutList)).toHaveLength(100);
    expect(pausedSeconds(edit)).toBe(81.5);
    // The cut from 995 to 1000 takes no pause's time, so all 150 could still be cut; its second part leaves room for 98.
    expect(pausesView(edit)).toEqual({
      on: true, level: 10, line: "150 pauses found. The 98 longest are cut, 1:22 in all.", note: PAUSE_WORDS.shortestStay, candidates: 150, long: false,
    });
  });

  it("a pause counts only the time it takes away", () => {
    const edit = withPauses(E7_BASE, { on: true, level: 10, found: [span(45, 52)] });
    expect(ms(pausesCut(edit))).toEqual([[45000, 52000]]);
    expect(pausedSeconds(edit)).toBe(2);
  });

  it("an edit opened past 100 parts has no room for a pause", () => {
    // 121 parts leave a budget of none, not of -21, which would cut all but the last 21 pauses. The 30
    // lie in its last part, so all 30 could be cut, and the line says none can be (O5).
    const damaged = openEdit({ originalMs: ORIGINAL_MS, kept: KEPT_121 }, CAP_SECONDS);
    const found = Array.from({ length: 30 }, (_, k) => span(610 + 2 * k, 611 + 2 * k));
    const edit = withPauses(damaged, { on: true, level: 10, found });
    expect(pausesCut(edit)).toEqual([]);
    expect(pausesView(edit)).toEqual({ on: true, level: 10, line: "30 pauses found.", note: PAUSE_WORDS.noRoom, candidates: 30, long: false });
  });
});

describe("the Pauses group's view (PTd-w)", () => {
  it("0 and 1 pause (O4)", () => {
    // Found, but one before the trim and one inside the cut, so none could be cut; and found with none.
    const none = [[span(5, 8), span(42, 45)], []].map((found) => withPauses(E7_BASE, { on: true, level: 10, found }));
    expect(none.map((edit) => pausesView(edit))).toEqual(none.map(() => ({
      on: true, level: 10, line: PAUSE_WORDS.noneFound, note: null, candidates: 0, long: false,
    })));
    // 45 to 52 takes away the 2 s outside the cut from 40 to 50.
    const one = pausesView(withPauses(E7_BASE, { on: true, level: 10, found: [span(45, 52)] }));
    expect(one).toEqual({ on: true, level: 10, line: "1 pause found, 0:02 in all.", note: null, candidates: 1, long: false });
    expect([...none.map((edit) => pausesView(edit)), one].every((view) => Object.isFrozen(view))).toBe(true);
  });

  it("the budget keeps some back (O5)", () => {
    const edit = withPauses(V, { on: true, level: 10, found: FOUND_150 });
    const view = pausesView(edit);
    expect(view).toEqual({ on: true, level: 10, line: LINE_150_99, note: PAUSE_WORDS.shortestStay, candidates: 150, long: false });
    expect(Object.isFrozen(view)).toBe(true);
    // The frame's length line still counts the pauses cut: 1500 s less 82.17 s runs 23:38.
    expect(editorFrame(edit, pausesCut(edit), 0).lengthLine).toBe(`New version runs 23:38 of the original 25:00${DOT}99 pauses cut`);
  });

  it("the zero room case", () => {
    // 99 section cuts of 0.6 s, cut i from 5i + 2, fill the 100 parts; the three pauses lie after them.
    const full = Array.from({ length: 99 }, (_, i) => i)
      .reduce((edit, i) => cut(edit, 5 * i + 2, 5 * i + 2.6), openEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS));
    expect([full.cuts.length, sectionParts(full)]).toEqual([99, MAX_INPUT_CLIPPINGS]);
    const edit = withPauses(full, { on: true, level: 10, found: [span(600, 601), span(650, 651), span(700, 701)] });
    expect(pausesCut(edit)).toEqual([]);
    expect(pausesView(edit)).toEqual({ on: true, level: 10, line: "3 pauses found.", note: PAUSE_WORDS.noRoom, candidates: 3, long: false });
  });

  it("long from the length alone", () => {
    expect(LONG_VIDEO_MS).toBe(3_600_000);
    const longs = (originalMs: number): boolean[] => {
      const edit = openEdit({ originalMs, kept: null }, 14_400);
      // The box off, then on before the sound is read, then on with nothing found.
      const boxes = [edit, withPauses(edit, { on: true, level: 10, found: null }), withPauses(edit, { on: true, level: 10, found: [] })];
      return boxes.map((each) => pausesView(each).long);
    };
    expect([longs(3_600_000), longs(3_599_999)]).toEqual([[true, true, true], [false, false, false]]);
    // Trimmed to half an hour it is still an hour's video: the hint goes by the original's length (O2).
    expect(pausesView(setTrimEnd(openEdit({ originalMs: 3_600_000, kept: null }, 14_400), 1800)).long).toBe(true);
  });

  it("off or unread", () => {
    const off = withPauses(E7, { ...E7.pauses, on: false });
    const unread = withPauses(E7_BASE, { on: true, level: 10, found: null });
    const longOff = openEdit({ originalMs: 3_600_000, kept: null }, 14_400);
    const views = [off, unread, longOff].map((edit) => pausesView(edit));
    expect(views).toEqual([
      { on: false, level: 10, line: null, note: null, candidates: 0, long: false },
      { on: true, level: 10, line: null, note: null, candidates: 0, long: false },
      { on: false, level: 10, line: null, note: null, candidates: 0, long: true },
    ]);
    expect(views.every((view) => Object.isFrozen(view))).toBe(true);
  });
});

describe("the stored state", () => {
  it("storedStateOf keeps the trim, the cuts and every pause found, in whole milliseconds", () => {
    const stored = storedStateOf(R_EDIT) as EditorState;
    expect(stored).toEqual({
      v: 1, trim: kept(4000, 700235), cuts: [kept(192000, 245000), kept(520457, 545100)],
      pauses: { on: true, level: 7, spans: [kept(46421, 54031), kept(266350, 272438), kept(600000, 601000), kept(699500, 720000)] },
    });
    expect([stored, stored.trim, stored.cuts, ...stored.cuts, stored.pauses, stored.pauses.spans, ...stored.pauses.spans].every((part) => Object.isFrozen(part)))
      .toBe(true);
    expect(readEditorState(stored)).toEqual(stored);
    const past: Edit = Object.freeze({ ...LIVE, cuts: Object.freeze([...LIVE.cuts, Object.freeze({ id: 2, start: 750, end: 770, earlier: false })]) });
    expect((storedStateOf(past) as EditorState).cuts[1]).toEqual(kept(750000, 761000));
    // The box ticked before the audio was read: nothing was read, so it is stored off, and reopens not read.
    const unread = storedStateOf(withPauses(LIVE, { on: true, level: 10, found: null })) as EditorState;
    expect(unread.pauses).toEqual({ on: false, level: 10, spans: [] });
    expect(reopenEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS, unread).pauses).toEqual({ on: false, level: 10, found: null });
    // withPauses sorts what it is given but takes overlapping pauses; the reader refuses them, so the version goes without a state.
    expect(storedStateOf(withPauses(LIVE, { on: true, level: 10, found: [span(10, 12), span(11, 13)] }))).toBeNull();
  });

  it("a state reopens as it was stored when it rebuilds the live version's parts", () => {
    const live = (editBody(keptOf(R_EDIT, pausesCut(R_EDIT)), 761_000, 1800) as EditBody).kept;
    expect(live).toEqual([
      kept(4000, 46421), kept(54031, 192000), kept(245000, 266350), kept(272438, 520457), kept(545100, 600000), kept(601000, 699500),
    ]);
    const back = reopenEdit({ originalMs: 761_000, kept: live }, 1800, readEditorState(JSON.parse(JSON.stringify(storedStateOf(R_EDIT)))));
    expect([back.trimStart, back.trimEnd]).toEqual([4, 700.235]);
    expect(back.cuts).toEqual([{ id: 1, start: 192, end: 245, earlier: true }, { id: 2, start: 520.457, end: 545.1, earlier: true }]);
    expect(back.pauses).toEqual({ on: true, level: 7, found: [span(46.421, 54.031), span(266.35, 272.438), span(600, 601), span(699.5, 720)] });
    expect([back.startMark, back.endMark, back.nextId, back.live === live]).toEqual([null, null, 3, true]);
    expect(keptOf(back, pausesCut(back))).toEqual(keptOf(R_EDIT, pausesCut(R_EDIT)));
    expect(editorFrame(back, pausesCut(back), 0).canMake).toBe(false);
    expect(storedStateOf(back)).toEqual(storedStateOf(R_EDIT));
  });

  it("a pause a sliver from a cut reopens as a pause, since every time enters the edit in whole milliseconds (review S1)", () => {
    // Marked at 343.7199, the cut stores as 343.72. Held to the playhead's own time, the 0.1999 s left between the
    // pause and the cut, which the version drops, came back as 0.2 s, which a reopen keeps: the bodies differed
    // and the state was lost, the pause shown merged into the cut.
    const edit = withPauses(cut(openEdit({ originalMs: 761_000, kept: null }, 1800), 343.7199, 345), {
      on: true, level: 10, found: [span(342, 343.52)],
    });
    const live = (editBody(keptOf(edit, pausesCut(edit)), 761_000, 1800) as EditBody).kept;
    const back = reopenEdit({ originalMs: 761_000, kept: live }, 1800, storedStateOf(edit));
    expect(back.cuts).toEqual([{ id: 1, start: 343.72, end: 345, earlier: true }]);
    expect(back.pauses).toEqual({ on: true, level: 10, found: [span(342, 343.52)] });
    expect(editorFrame(back, pausesCut(back), 0).canMake).toBe(false);
  });

  it("what reopenEdit restores is frozen through", () => {
    const live = (editBody(keptOf(R_EDIT, pausesCut(R_EDIT)), 761_000, 1800) as EditBody).kept;
    const back = reopenEdit({ originalMs: 761_000, kept: live }, 1800, storedStateOf(R_EDIT));
    expect([back.cuts.length, foundOf(back).length, frozenThrough(back)]).toEqual([2, 4, true]);
  });

  it("past 1000 spans the state keeps only the pauses cut, and past 1000 cuts there is none", () => {
    const big = withPauses(BIG, { on: true, level: 10, found: FOUND_950 });
    const state = storedStateOf(big) as EditorState;
    expect([state.cuts.length, state.pauses.spans.length]).toEqual([60, 39]);
    expect([state.pauses.spans[0], state.pauses.spans[38]]).toEqual([kept(1822500, 1823000), kept(1898500, 1899000)]);
    const fits = storedStateOf(withPauses(BIG, { on: true, level: 10, found: FOUND_950.slice(0, 940) })) as EditorState;
    expect([fits.cuts.length, fits.pauses.spans.length]).toEqual([60, 940]);
    const live = (editBody(keptOf(big, pausesCut(big)), 2_400_000, 14_400) as EditBody).kept;
    const back = reopenEdit({ originalMs: 2_400_000, kept: live }, 14_400, state);
    expect([back.cuts.length, foundOf(back).length]).toEqual([60, 39]);
    // The 39 stored are all the candidates, and its 61 parts leave room for 39, so all are cut and no line goes under it.
    expect(pausesView(back)).toEqual({ on: true, level: 10, line: "39 pauses found, 0:20 in all.", note: null, candidates: 39, long: false });
    expect(storedStateOf(back)).toEqual(state);
    // Only the pauses cut were stored, so taking out a cut there cuts no more of them: the others need a fresh read of the audio (PTd).
    expect([pausesCut(undoCut(big, 1)).length, pausesCut(bringBack(back, 1)).length]).toEqual([40, 39]);
    const sameCuts = (count: number): Edit =>
      Object.freeze({ ...BIG, cuts: Object.freeze(Array.from({ length: count }, (_, k) => Object.freeze({ id: k + 1, start: 10, end: 20, earlier: false }))) });
    expect(storedStateOf(sameCuts(1001))).toBeNull();
    const withOne = withPauses(sameCuts(1000), { on: true, level: 10, found: [span(30, 31)] });
    expect(pausesCut(withOne)).toHaveLength(1);
    expect(storedStateOf(withOne)).toBeNull();
  });
});

describe("reopenEdit", () => {
  it("a state reopens only when it reads, the live version has kept parts, it stays within 100 parts and it rebuilds the fallback's body", () => {
    // 1. A video never edited opens whole, even with a state that rebuilds the whole video.
    const whole = readEditorState({ v: 1, trim: kept(0, 761_000), cuts: [], pauses: { on: false, level: 4, spans: [kept(10000, 11000)] } });
    expect(whole).not.toBeNull();
    const never = reopenEdit({ originalMs: ORIGINAL_MS, kept: null }, CAP_SECONDS, whole);
    expect([never.trimStart, never.trimEnd, never.cuts]).toEqual([0, 761, []]);
    expect(never.pauses).toBe(OFF_PAUSES);
    // 2. A state the reader refuses.
    const refused = reopenEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS, { v: 2 } as unknown as EditorState);
    expect(refused.cuts).toHaveLength(1);
    expect(refused.pauses).toBe(OFF_PAUSES);
    // 3. An end stored 800 ms past the original.
    const past = reopenEdit(
      { originalMs: 100_000, kept: [kept(0, 40000), kept(50000, 100800)] }, 1800,
      readEditorState({ v: 1, trim: kept(0, 100800), cuts: [kept(40000, 50000)], pauses: { on: false, level: 6, spans: [kept(10000, 11000)] } }),
    );
    expect([past.trimEnd, past.cuts.length, past.pauses]).toEqual([100, 1, { on: false, level: 6, found: [span(10, 11)] }]);
    // 4. A state whose trim and cuts alone make 121 parts, though its body is the live version's 100.
    const live100 = (editBody(keptOf(openEdit({ originalMs: ORIGINAL_MS, kept: KEPT_121 }, CAP_SECONDS)), 761_000, 1800) as EditBody).kept;
    expect(live100).toHaveLength(100);
    const gaps = KEPT_121.slice(1).map((part, index) => kept(KEPT_121[index].endMs, part.startMs));
    const many = readEditorState({ v: 1, trim: kept(0, 761_000), cuts: gaps, pauses: { on: false, level: 10, spans: [] } });
    expect(many).not.toBeNull();
    const opened = reopenEdit({ originalMs: ORIGINAL_MS, kept: live100 }, CAP_SECONDS, many);
    expect(opened.cuts).toHaveLength(99);
    expect(opened.pauses).toBe(OFF_PAUSES);
    // 5 to 7. A trim the hold to the original leaves empty, a state that keeps nothing, and a live
    // version whose own body is empty at today's cap: each state reads, and each falls back.
    const states = [
      { v: 1, trim: kept(761_000, 762_000), cuts: [], pauses: { on: false, level: 4, spans: [] } },
      { v: 1, trim: kept(4000, 751000), cuts: [kept(4000, 751000)], pauses: { on: false, level: 4, spans: [] } },
    ].map((state) => readEditorState(state));
    expect(states.map((state) => state !== null)).toEqual([true, true]);
    expect(states.map((state) => {
      const edit = reopenEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS, state);
      return [edit.cuts.length, edit.pauses === OFF_PAUSES];
    })).toEqual([[1, true], [1, true]]);
    const lowCap = reopenEdit(
      { originalMs: ORIGINAL_MS, kept: [kept(700_000, 761_000)] }, 600,
      readEditorState({ v: 1, trim: kept(0, 10_000), cuts: [], pauses: { on: false, level: 4, spans: [] } }),
    );
    expect([lowCap.trimStart, lowCap.trimEnd, lowCap.pauses === OFF_PAUSES]).toEqual([700, 761, true]);
  });

  it("pauses reopen as found when stored, and as not read when the box was off with none", () => {
    const reopen = (pauses: EditorState["pauses"]): Edit =>
      reopenEdit({ originalMs: ORIGINAL_MS, kept: LIVE_KEPT }, CAP_SECONDS, { v: 1, trim: kept(4000, 751000), cuts: [kept(192000, 245000)], pauses });
    expect(reopen({ on: false, level: 10, spans: [] }).pauses).toEqual({ on: false, level: 10, found: null });
    expect(reopen({ on: true, level: 4, spans: [] }).pauses).toEqual({ on: true, level: 4, found: [] });
  });

  it("a stored cut past the original's end is dropped, and the ids run 1 to n with nextId n + 1", () => {
    const state = readEditorState({
      v: 1, trim: kept(4000, 751000), cuts: [kept(100000, 101000), kept(192000, 245000), kept(761200, 761900), kept(762000, 763000)],
      pauses: { on: false, level: 4, spans: [] },
    });
    expect(state).not.toBeNull();
    const back = reopenEdit({ originalMs: ORIGINAL_MS, kept: [kept(4000, 100000), kept(101000, 192000), kept(245000, 751000)] }, CAP_SECONDS, state);
    // Level 4, not the default: the state was restored, not the fallback.
    expect(back.pauses.level).toBe(4);
    expect(back.cuts).toEqual([{ id: 1, start: 100, end: 101, earlier: true }, { id: 2, start: 192, end: 245, earlier: true }]);
    expect(back.nextId).toBe(3);
  });
});

describe("every rule", () => {
  it("nothing it is given is changed", () => {
    const state = storedStateOf(R_EDIT) as EditorState;
    const live = (editBody(keptOf(R_EDIT, pausesCut(R_EDIT)), 761_000, 1800) as EditBody).kept;
    const given = Object.freeze({ on: true, level: 9, found: Object.freeze([Object.freeze(span(1, 2))]) });
    const inputs = [R_EDIT, state, live, given];
    const before = JSON.parse(JSON.stringify(inputs)) as unknown;
    expect([frozenThrough(R_EDIT), Object.isFrozen(state.pauses.spans), live.every((each) => Object.isFrozen(each))]).toEqual([true, true, true]);
    withPauses(R_EDIT, given);
    pausesCut(R_EDIT);
    pausedSeconds(R_EDIT);
    pausesView(R_EDIT);
    storedStateOf(R_EDIT);
    reopenEdit({ originalMs: 761_000, kept: live }, 1800, state);
    expect(inputs).toEqual(before);
  });
});
