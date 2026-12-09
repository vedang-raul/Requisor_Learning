import { join, relative, sep } from "node:path";
import {
  editorView,
  initialEditorState,
  rowView,
  type BarView,
  type EditorAction,
  type EditorNames,
  type EditorState,
  type EditorView,
  type ListView,
  type RowEntry,
  type RowField,
  type RowView,
  type VideoLength,
} from "@/lib/captions/caption-editor";
import { LOAD_CARDS, type CardWords, type LoadFailure } from "@/lib/captions/caption-editor-words";
import { captionVersion } from "@/lib/server/media/playback-links";
import { CAPTION_FILE, OLD_CAPTION_FILE } from "../media/fixtures/captions";
import { isRefusalOf, loose, thrownBy } from "../media/fixtures/errors";
import { loadsFrom, ROOT, SRC } from "../media/fixtures/module-graph";
import { at, LENGTH, loaded, MOCK_VTT, NEXT_REVISION, opened, REVISION, rowsOf, step, viewOf } from "./fixtures/caption-editor";

// The caption editor's state and view (plan task 5.2b): opening and loading, the rows as they are
// typed, Add, Delete, the rows showing now and the rows that overlap, and each row's lines (frames
// C6 and C7 of the approved captions mock). Saving and its answers are in
// caption-editor-save.test.ts. Row n is the row numbered n on screen, found by that number, never by
// a guessed id, except where an id is the point. Every step goes through the fixture's step, which
// freezes the state and the action, so a reducer that wrote into either would throw. The middle dot
// and the ellipsis are built from their code points, so this file is ASCII.

const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);

const edit = (row: number, field: RowField, value: string): EditorAction => ({ type: "edit", row, field, value });
const settle = (row: number): EditorAction => ({ type: "settle", row });
const add = (playhead: number | null): EditorAction => ({ type: "add", at: playhead });
const remove = (row: number): EditorAction => ({ type: "delete", row });
const answer = (request: number, text: string = MOCK_VTT, revision: string = REVISION): EditorAction => ({ type: "loaded", request, text, revision });
const loadFailed = (request: number, why: LoadFailure): EditorAction => ({ type: "loadFailed", request, why });
const RETRY_LOAD: EditorAction = { type: "retryLoad" };
const RELOAD: EditorAction = { type: "reload" };
const SAVE: EditorAction = { type: "save" };

/** A caption file written by hand: the header, then a block of a timing line and words for each cue. */
const fileOf = (...cues: ReadonlyArray<readonly [timing: string, words: string]>): string =>
  `${["WEBVTT", ...cues.map(([timing, words]) => `${timing}\n${words}`)].join("\n\n")}\n`;

/** The entry numbered n on screen. Throws when there is none, so no later assertion can pass on a row that isn't there. */
function entryOf(state: EditorState, number: number, playhead: number | null = 0): RowEntry {
  const entry = rowsOf(viewOf(state, playhead)).find((one) => one.number === number);
  if (entry === undefined) throw new Error(`no row is numbered ${number}`);
  return entry;
}

const idOf = (state: EditorState, number: number): number => entryOf(state, number).row.id;

/** The state with one field of the row numbered n typed. */
const typed = (state: EditorState, number: number, field: RowField, value: string): EditorState =>
  step(state, edit(idOf(state, number), field, value));

/** The row view of the row numbered n, with the state's length. */
const rowViewOf = (state: EditorState, number: number, playhead: number | null = 0): RowView => rowView(entryOf(state, number, playhead), state);

type Counts = Extract<BarView, { readonly kind: "counts" }>;
type RowsList = Extract<ListView, { readonly kind: "rows" }>;

/** The save bar's counts. Throws for a bar that is a card or none, so no later assertion can pass on counts that aren't there. */
function countsOf(view: EditorView): Counts {
  if (view.bar === null || view.bar.kind !== "counts") throw new Error("expected the save bar's counts");
  return view.bar;
}

function rowsListOf(view: EditorView): RowsList {
  if (view.list.kind !== "rows") throw new Error(`expected the rows, got the list's ${view.list.kind}`);
  return view.list;
}

describe("the caption editor: opening and loading", () => {
  it("starts by loading: one load request out, no rows, and the save bar's buttons off (C6 e)", () => {
    const state = opened();
    expect(state.phase).toBe("loading");
    expect(state.request).toStrictEqual({ id: 1, kind: "load" });
    expect(state.rows).toEqual([]);
    const view = viewOf(state);
    expect(view.list).toStrictEqual({ kind: "loading", line: `Loading the English captions${ELLIPSIS}` }); // 1221
    expect(view.bar).toStrictEqual({
      kind: "counts", card: null, problems: [], changes: null, needFixing: null, note: null, discardDisabled: true,
      save: { label: "Save captions", disabled: true, busy: false },
    });
    expect(view.add.disabled).toBe(true);
    expect([view.leaveQuestion, view.discardQuestion]).toEqual([null, null]);
  });

  it("refuses a length that is not a positive whole number of milliseconds under 100 hours, naming lengthMs, and a lengthKnown that is not true or false", () => {
    for (const lengthMs of [0, -1, 1.5, NaN, 360_000_000, null]) {
      const call = (): unknown => initialEditorState(loose<VideoLength>({ lengthMs, lengthKnown: true }));
      expect(isRefusalOf(thrownBy(call), "lengthMs")).toBe(true);
    }
    const call = (): unknown => initialEditorState(loose<VideoLength>({ lengthMs: LENGTH, lengthKnown: "yes" }));
    expect(isRefusalOf(thrownBy(call), "lengthKnown")).toBe(true);
    // The longest length under 100 hours opens, so the bound sits exactly where typed times end.
    expect(initialEditorState({ lengthMs: 359_999_999, lengthKnown: true }).lengthMs).toBe(359_999_999);
  });

  it("a loaded file becomes rows in time order, numbered from 1, as a person would type them, with nothing to save", () => {
    const state = loaded();
    expect([state.phase, state.request, state.revision]).toEqual(["editing", null, REVISION]);
    expect(state.rows.map(({ id, start, end, text }) => ({ id, start, end, text }))).toEqual([
      { id: 1, start: "5:49.800", end: "5:53.100", text: "Most stock sits between the steps, not inside them." },
      { id: 2, start: "5:53.100", end: "5:56.400", text: "Each step keeps a buffer of its own," },
      { id: 3, start: "5:56.400", end: "6:00.900", text: "so every step keeps a little stock, just in case." },
      { id: 4, start: "6:00.500", end: "6:03.800", text: "and those buffers add up." },
      { id: 5, start: "6:04.200", end: "6:07.900", text: "Across a whole chain, that's weeks of stock." },
      { id: 6, start: "6:11.400", end: "6:14.200", text: "Nobody planned it. It just grew." },
    ]);
    const view = viewOf(state);
    const list = rowsListOf(view);
    expect([list.count, list.frozen]).toEqual(["6 captions", false]);
    expect(list.rows.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5, 6]);
    const bar = countsOf(view);
    expect([bar.changes, bar.needFixing, bar.note, bar.discardDisabled, bar.save.disabled]).toEqual([null, null, null, true, true]);
    expect([view.leaveQuestion, view.discardQuestion]).toEqual([null, null]);
    expect(state.rows).toBe(state.saved);
  });

  it("puts a file that came out of order in time order, by start then end", () => {
    const file = fileOf(
      ["00:00:05.000 --> 00:00:06.000", "a"],
      ["00:00:01.000 --> 00:00:02.000", "b"],
      ["00:00:05.000 --> 00:00:05.500", "c"],
      ["00:00:00.000 --> 00:00:09.000", "d"],
    );
    expect(loaded(file).rows.map(({ start, end }) => [start, end])).toEqual([
      ["0:00.000", "0:09.000"], ["0:01.000", "0:02.000"], ["0:05.000", "0:05.500"], ["0:05.000", "0:06.000"],
    ]);
  });

  it("only the answer to the load that is out counts", () => {
    const state = opened();
    expect(step(state, answer(2))).toBe(state);
    expect(step(state, { type: "saved", request: 1, revision: NEXT_REVISION, at: at(10, 42) })).toBe(state);
    const first = loaded();
    expect(step(first, answer(1))).toBe(first);
  });

  // A stored file always holds 1 to 20,000 captions under the video's length, so a 200 that can't
  // be used is a fault, and C6 f says to try again.
  it.each<readonly [string, unknown, unknown]>([
    ["a text of \"\"", "", REVISION],
    ["a header and a line end alone", "WEBVTT\n", REVISION],
    ["a text that isn't text", 5, REVISION],
    ["one caption timed 100:00:00.000 to 100:00:01.000", fileOf(["100:00:00.000 --> 100:00:01.000", "a"]), REVISION],
    // Only its end is at 100 hours, which no row can be written with.
    ["one caption timed 99:59:59.000 to 100:00:01.000", fileOf(["99:59:59.000 --> 100:00:01.000", "a"]), REVISION],
    ["a revision of \"\"", MOCK_VTT, ""],
    ["a revision in capitals", MOCK_VTT, "0123456789ABCDEF"],
    ["a revision one character short", MOCK_VTT, "0123456789abcde"],
    ["a revision one character long", MOCK_VTT, "0123456789abcdef0"],
    ["a revision that isn't hex", MOCK_VTT, "0123456789abcdeg"],
    ["a revision that isn't text", MOCK_VTT, 5],
  ])("counts %s as a failed load (C6 f)", (_label, text, revision) => {
    const state = loaded(loose<string>(text), loose<string>(revision));
    expect([state.phase, state.rows, state.request]).toEqual(["failed", [], null]);
    const view = viewOf(state);
    expect(view.list).toStrictEqual({ kind: "card", card: LOAD_CARDS.failed });
    expect(view.bar).toBeNull();
  });

  // The editor's own copy of the revision's form must take every revision the server writes.
  it("takes a revision in the form the server writes it, captionVersion's own, from a load and from a save", () => {
    const renders = ["2b3c4d5e-6f70-4a81-9b2c-3d4e5f607182", "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f"];
    const revisions = [CAPTION_FILE, OLD_CAPTION_FILE].flatMap((file) => renders.map((render) => captionVersion(file, render)));
    expect(new Set(revisions).size).toBe(4);
    for (const revision of revisions) {
      const state = loaded(MOCK_VTT, revision);
      expect([state.phase, state.revision]).toEqual(["editing", revision]);
      const done = step(typed(state, 1, "text", "Changed."), SAVE, { type: "saved", request: 2, revision, at: at(10, 42) });
      expect([done.phase, done.card, done.revision]).toEqual(["editing", null, revision]);
    }
  });

  it("a failed load shows C6 f, with the read limit's own second line, and Try again loads again", () => {
    const cases: ReadonlyArray<readonly [why: string, phase: LoadFailure, card: CardWords]> = [
      ["failed", "failed", LOAD_CARDS.failed],
      ["limited", "limited", LOAD_CARDS.limited],
      ["nope", "failed", LOAD_CARDS.failed],
      ["constructor", "failed", LOAD_CARDS.failed],
      ["__proto__", "failed", LOAD_CARDS.failed],
    ];
    for (const [why, phase, card] of cases) {
      const failed = step(opened(), loadFailed(1, loose<LoadFailure>(why)));
      expect(failed.phase).toBe(phase);
      expect(viewOf(failed).list).toStrictEqual({ kind: "card", card });
      // C6 f draws no save bar, the read limit's form included (decision 20).
      expect(viewOf(failed).bar).toBeNull();
      const again = step(failed, RETRY_LOAD);
      expect([again.phase, again.request]).toEqual(["loading", { id: 2, kind: "load" }]);
      const view = viewOf(step(again, answer(2)));
      expect(rowsOf(view)).toHaveLength(6);
      expect(countsOf(view).note).toBeNull();
    }
  });

  it("a load that finds the captions gone shows C7 o, with Close alone, and nothing loads again", () => {
    const gone = step(opened(), loadFailed(1, "gone"));
    expect(gone.phase).toBe("gone");
    const view = viewOf(gone);
    expect(view.list).toStrictEqual({ kind: "card", card: LOAD_CARDS.gone });
    expect(view.bar).toBeNull();
    expect(step(gone, RETRY_LOAD)).toBe(gone);
    expect(step(gone, RELOAD)).toBe(gone);
  });

  it("Try again and Reload captions do nothing where their buttons don't show", () => {
    const loading = opened();
    const editing = loaded();
    const failed = step(opened(), loadFailed(1, "failed"));
    const pairs: ReadonlyArray<readonly [EditorState, EditorAction]> = [
      [loading, RETRY_LOAD], [editing, RETRY_LOAD], [loading, RELOAD], [editing, RELOAD], [failed, RELOAD],
    ];
    for (const [state, action] of pairs) expect(step(state, action)).toBe(state);
  });
});

describe("the caption editor: the rows as they are typed", () => {
  it("typing in a field changes that row alone, checks it again, and counts one change however often the row is edited", () => {
    const before = loaded();
    const id = idOf(before, 3);
    const after = step(before, edit(id, "text", "so every step"), edit(id, "text", "so every step keeps"));
    expect(after.rows).not.toBe(before.rows);
    expect(after.rows.map((row, index) => row === before.rows[index])).toEqual([true, true, false, true, true, true]);
    const row = entryOf(after, 3).row;
    expect([row.id, row.text, row.check.words]).toEqual([id, "so every step keeps", "so every step keeps"]);
    expect(row.check).not.toBe(before.rows[2].check);
    expect(row.saved).toBe(before.rows[2].saved);
    const bar = countsOf(viewOf(after));
    expect([bar.changes, bar.save.disabled, bar.discardDisabled]).toEqual(["1 change not saved", false, false]);
  });

  it("typing the saved value back is no change, in whatever form it is typed", () => {
    const state = loaded();
    const words = entryOf(state, 3).row.text;
    const backs = [typed(state, 1, "start", "5:49.8"), typed(state, 1, "start", "0:05:49,800"), typed(state, 3, "text", ` ${words}\n`)];
    for (const back of backs) {
      // The edit was taken: the field holds what was typed.
      expect(back).not.toBe(state);
      const bar = countsOf(viewOf(back));
      expect([bar.changes, bar.save.disabled]).toEqual([null, true]);
    }
  });

  it("an edit of a row that isn't there, a field that isn't one, or a value that isn't text changes nothing", () => {
    const state = loaded();
    const id = idOf(state, 1);
    const nothing: readonly EditorAction[] = [
      edit(state.nextRow, "text", "x"),
      // Keys a row has that are no field: "check" with a text value would replace the row's check.
      ...["id", "check", "saved", "constructor"].map((field) => edit(id, loose<RowField>(field), "x")),
      ...[5, null, undefined].map((value) => edit(id, "text", loose<string>(value))),
      edit(id, "start", "5:49.800"),
    ];
    for (const action of nothing) expect(step(state, action)).toBe(state);
  });

  it("leaving a time field writes each time it can read as 5:58.200, and leaves one it can't read as typed", () => {
    const state = loaded();
    const id = idOf(state, 1);
    const settled = step(state, edit(id, "start", "5:49,8"), edit(id, "end", "x"), settle(id));
    const row = entryOf(settled, 1).row;
    expect([row.start, row.end]).toEqual(["5:49.800", "x"]);
    // The other way round: a start it can't read stays as typed, and an end it can read is written out.
    const mirrored = entryOf(step(state, edit(id, "start", "x"), edit(id, "end", "5:53,1"), settle(id)), 1).row;
    expect([mirrored.start, mirrored.end]).toEqual(["x", "5:53.100"]);
    expect(step(settled, settle(id))).toBe(settled);
    expect(step(state, settle(idOf(state, 2)))).toBe(state);
    expect(step(state, settle(state.nextRow))).toBe(state);
  });
});

describe("the caption editor: Add and Delete", () => {
  it("Add a caption puts a 3-second row at the playhead, after the last row that starts by then, with no words, and asks for its words field (C6 c)", () => {
    const state = step(loaded(), add(368));
    expect(state.rows.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5, 7, 6]);
    const added = entryOf(state, 6, 368);
    expect(added.row).toMatchObject({ start: "6:08.000", end: "6:11.000", text: "", saved: null });
    expect(entryOf(state, 7).row.id).toBe(6);
    expect(state.goTo).toStrictEqual({ row: 7, field: "text" });
    const bar = countsOf(viewOf(state));
    expect([bar.changes, bar.needFixing]).toEqual(["1 change not saved", null]);
    expect([added.isNew, added.now]).toEqual([true, false]);
    const view = rowView(added, state);
    expect(view.textBad).toBe(false);
    expect(view.lines).toStrictEqual([{ tone: "new", text: "New caption, starting at the playhead." }]); // 1177
    // The delete button names the row by its number on screen, not by its id.
    expect(view.deleteLabel).toBe("Delete caption 6");
  });

  it("a new row lands beside its neighbour in time even when an earlier row was moved later and still sits in its old place", () => {
    const base = loaded();
    const first = idOf(base, 1);
    const moved = step(base, edit(first, "start", "6:20"), edit(first, "end", "6:22,5"));
    expect(idOf(moved, 1)).toBe(first);
    expect(step(moved, add(368)).rows.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5, 7, 6]);
    expect(entryOf(step(base, add(100)), 1).row.saved).toBeNull();
    // A tie on the start goes by the end: after row 6, whose end comes first; before row 5, whose end comes later.
    expect(step(base, add(371.4)).rows.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(step(base, add(364.2)).rows.map(({ id }) => id)).toEqual([1, 2, 3, 4, 7, 5, 6]);
  });

  it("a new row is cut at the video's end, and Add is off when no length is left", () => {
    const state = loaded();
    expect(entryOf(step(state, add(2536)), 7).row.end).toBe("42:18.347");
    expect(viewOf(state, 2538.346).add.disabled).toBe(false);
    for (const playhead of [2538.347, 3000]) {
      expect(viewOf(state, playhead).add.disabled).toBe(true);
      expect(step(state, add(playhead))).toBe(state);
    }
  });

  it("a new row with no words is quiet until Save is pressed, and then needs fixing like any other", () => {
    const added = step(loaded(), add(368));
    const id = idOf(added, 6);
    expect(countsOf(viewOf(added)).needFixing).toBeNull();
    const pressed = step(added, SAVE);
    expect(pressed.goTo).toStrictEqual({ row: id, field: "text" });
    expect([pressed.request, pressed.newRow]).toEqual([null, null]);
    expect(countsOf(viewOf(pressed)).needFixing).toBe("1 caption needs fixing");
    const view = rowViewOf(pressed, 6);
    expect(view.textBad).toBe(true);
    expect(view.lines).toStrictEqual([{ tone: "bad", text: "Type the caption, or delete it." }]);
  });

  it("typing in the new row ends its mark, and a second Add moves the mark", () => {
    const added = step(loaded(), add(368));
    const typedIn = typed(added, 6, "text", "A");
    const entry = entryOf(typedIn, 6);
    expect(entry.isNew).toBe(false);
    expect(rowView(entry, typedIn).lines).toEqual([]);
    const twice = step(added, add(100));
    expect(rowsOf(viewOf(twice)).filter(({ isNew }) => isNew).map(({ row }) => row.start)).toEqual(["1:40.000"]);
    expect(countsOf(viewOf(twice)).needFixing).toBe("1 caption needs fixing");
  });

  it("Delete removes a row at once: a saved row counts as one change, and a row added since counts none", () => {
    const state = loaded();
    const deleted = step(state, remove(idOf(state, 2)));
    const view = viewOf(deleted);
    expect(rowsOf(view).map(({ number }) => number)).toEqual([1, 2, 3, 4, 5]);
    expect(deleted.rows.map(({ start }) => start)).not.toContain("5:53.100");
    expect(countsOf(view).changes).toBe("1 change not saved");
    const added = step(state, add(368));
    const back = step(added, remove(idOf(added, 6)));
    expect([countsOf(viewOf(back)).changes, back.newRow]).toEqual([null, null]);
    expect(step(state, remove(state.nextRow))).toBe(state);
  });

  it("a playhead that is not a time of 0 or more counts as 0", () => {
    const state = loaded();
    for (const playhead of [NaN, -1, Infinity, null]) {
      const view = viewOf(state, playhead);
      expect(view.add.label).toBe("Add a caption at 0:00");
      expect(rowsOf(view).filter(({ now }) => now)).toEqual([]);
    }
    const far = viewOf(state, 1e300);
    expect([far.add.label, far.add.disabled]).toEqual(["Add a caption at 100:00:00", true]);
    for (const playhead of [NaN, null]) expect(entryOf(step(state, add(playhead)), 1).row.start).toBe("0:00.000");
    expect(step(state, add(1e300))).toBe(state);
  });

  // The playhead is capped at 100 hours for the label, a time no row can be written with, so no view
  // may hand it on to be written as a row's time.
  it("a playhead past the video's end or past 100 hours, or one that isn't a time, gives a view and an add that throw nothing and a label with no NaN", () => {
    const state = loaded();
    for (const playhead of [NaN, Infinity, -1, 2600, 1e9]) {
      expect(viewOf(state, playhead).add.label).not.toContain("NaN");
      expect(() => step(state, add(playhead))).not.toThrow();
    }
    expect([viewOf(state, 2600).add, viewOf(state, 1e9).add]).toEqual([
      { label: "Add a caption at 43:20", disabled: true },
      { label: "Add a caption at 100:00:00", disabled: true },
    ]);
    expect(step(state, add(2600))).toBe(state);
    expect(step(state, add(1e9))).toBe(state);
  });
});

describe("the caption editor: showing now, overlaps and each row's lines", () => {
  it("marks each row showing now, from its start until just before its end, and follows the first", () => {
    const state = loaded();
    const nowAt = (playhead: number): readonly number[] => rowsOf(viewOf(state, playhead)).filter(({ now }) => now).map(({ number }) => number);
    const followAt = (playhead: number): number | null => rowsListOf(viewOf(state, playhead)).followId;
    expect(nowAt(358)).toEqual([3]);
    expect(followAt(358)).toBe(idOf(state, 3));
    expect(rowViewOf(state, 3, 358).lines).toStrictEqual([{ tone: "now", text: "Showing now" }]); // 1142
    expect(nowAt(360.7)).toEqual([3, 4]);
    expect(followAt(360.7)).toBe(idOf(state, 3));
    expect(nowAt(360.9)).toEqual([4]);
    expect(followAt(360.9)).toBe(idOf(state, 4));
    expect(nowAt(368)).toEqual([]);
    expect(followAt(368)).toBeNull();
  });

  it("a row with no words, or with times that don't read, is never showing now, and one whose only problem is its length still is", () => {
    const state = loaded();
    expect(entryOf(typed(state, 3, "text", ""), 3, 358).now).toBe(false);
    expect(entryOf(typed(state, 3, "end", "x"), 3, 358).now).toBe(false);
    const long = typed(state, 3, "text", "a".repeat(501));
    expect(entryOf(long, 3, 358).now).toBe(true);
    expect(rowViewOf(long, 3, 358).lines).toStrictEqual([
      { tone: "now", text: "Showing now" },
      { tone: "bad", text: "Captions can be up to 500 characters. This one has 501." },
    ]);
  });

  it("warns when a row starts before the row above ends, and counts no warning (Q4)", () => {
    const state = loaded();
    const view = viewOf(state);
    expect(rowsOf(view).map(({ overlaps }) => overlaps)).toEqual([false, false, false, true, false, false]);
    const fourth = rowViewOf(state, 4);
    expect([fourth.startBad, fourth.endBad, fourth.textBad]).toEqual([false, false, false]);
    expect(fourth.lines).toStrictEqual([{ tone: "warn", text: "Starts before the caption above ends, so both show at once." }]); // 1143
    expect(countsOf(view).needFixing).toBeNull();
  });

  it("gives no warning for a row that ends before the row above starts, or beside a row whose times can't be read", () => {
    const state = loaded();
    const id = idOf(state, 4);
    expect(entryOf(step(state, edit(id, "start", "5:00.000"), edit(id, "end", "5:01.000")), 4).overlaps).toBe(false);
    expect(entryOf(typed(state, 3, "end", "x"), 4).overlaps).toBe(false);
  });

  // Decision 10: "the caption above". The third caption shows at once with the first, not with the second.
  it("warns only against the row directly above, so an overlap with a caption further up is not marked (decision 10)", () => {
    const state = loaded(fileOf(["00:00:00.000 --> 00:00:10.000", "a"], ["00:00:01.000 --> 00:00:02.000", "b"], ["00:00:05.000 --> 00:00:06.000", "c"]));
    expect(rowsOf(viewOf(state)).map(({ overlaps }) => overlaps)).toEqual([false, true, false]);
  });

  // Decision 10 as amended on 9 Dec (round finding R3): a row with no words never shows (decision 11),
  // so it shows at once with no other row, and the warning waits until both rows have words.
  it("marks no overlap against Add's new row until it has words (decision 10)", () => {
    const added = step(loaded(), add(370));
    const overlapsOf = (state: EditorState): readonly boolean[] => rowsOf(viewOf(state)).map(({ overlaps }) => overlaps);
    expect(overlapsOf(added)).toEqual([false, false, false, true, false, false, false]);
    expect(overlapsOf(step(added, edit(idOf(added, 6), "text", "A word.")))).toEqual([false, false, false, true, false, false, true]);
  });

  it("a row whose words are emptied shows only its own line, and the row under one gets no warning (decision 10)", () => {
    const fourth = typed(loaded(), 4, "text", "");
    expect(entryOf(fourth, 4).overlaps).toBe(false);
    expect(rowViewOf(fourth, 4).lines).toStrictEqual([{ tone: "bad", text: "Type the caption, or delete it." }]);
    expect(entryOf(typed(loaded(), 3, "text", ""), 4).overlaps).toBe(false);
  });

  // Security read of 9 Dec (LOW 2): rowView takes the length as its own argument, so a length the
  // editor would refuse to open with reads as unknown, and no row asks timeText for a time it can't write.
  it("reads a length the editor would refuse to open with as unknown, so a row past the end shows the other line and never throws", () => {
    const entry = entryOf(typed(loaded(), 3, "end", "42:21.000"), 3);
    const unknown = [{ tone: "bad", text: "This caption ends after the video." }];
    for (const lengthMs of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 1.5, 360_000_000]) {
      expect(rowView(entry, { lengthMs, lengthKnown: true }).lines).toStrictEqual(unknown);
    }
    expect(rowView(entry, loose<VideoLength>({ lengthMs: LENGTH, lengthKnown: "yes" })).lines).toStrictEqual(unknown);
    expect(rowView(entry, { lengthMs: 359_999_999, lengthKnown: true }).lines).toStrictEqual([
      { tone: "bad", text: "The video ends at 99:59:59.999. End this caption by then." },
    ]);
  });

  it.each<readonly [string, RowField, string, readonly [startBad: boolean, endBad: boolean, textBad: boolean], string, readonly [number | null, string]]>([
    ["a start that can't be read", "start", "2:58.2o", [true, false, false], "Use a time like 2:58.200.", [null, "Play from 2:58.2o"]],
    ["an end that can't be read", "end", "6:00.9o0", [false, true, false], "Use a time like 2:58.200.", [356.4, "Play from 5:56.400"]],
    ["an end before the start", "end", "5:50.000", [false, true, false], "The end must be after the start.", [356.4, "Play from 5:56.400"]],
    ["an end after the video's end", "end", "42:21.000", [false, true, false], "The video ends at 42:18.347. End this caption by then.", [356.4, "Play from 5:56.400"]],
    ["no words", "text", "", [false, false, true], "Type the caption, or delete it.", [356.4, "Play from 5:56.400"]],
    ["512 characters", "text", "a".repeat(512), [false, false, true], "Captions can be up to 500 characters. This one has 512.", [356.4, "Play from 5:56.400"]],
  ])("shows C6 b's line for %s and marks its field", (_label, field, value, marks, line, [playFrom, playLabel]) => {
    const state = typed(loaded(), 3, field, value);
    const view = rowViewOf(state, 3);
    expect([view.startBad, view.endBad, view.textBad]).toEqual(marks);
    expect(view.lines).toStrictEqual([{ tone: "bad", text: line }]);
    expect([view.playFrom, view.playLabel]).toEqual([playFrom, playLabel]);
    expect(countsOf(viewOf(state)).needFixing).toBe("1 caption needs fixing");
  });

  it("shows a time line and a words line together on one row, and counts the row once", () => {
    const state = loaded();
    const fifth = idOf(state, 5);
    const both = step(state, edit(fifth, "end", "6:00.000"), edit(fifth, "text", ""));
    expect(rowViewOf(both, 5).lines).toStrictEqual([
      { tone: "bad", text: "The end must be after the start." },
      { tone: "bad", text: "Type the caption, or delete it." },
    ]);
    expect(countsOf(viewOf(both)).needFixing).toBe("1 caption needs fixing");
    expect(countsOf(viewOf(typed(both, 1, "text", ""))).needFixing).toBe("2 captions need fixing");
    const second = idOf(state, 2);
    const neither = rowViewOf(step(state, edit(second, "start", "x"), edit(second, "end", "y")), 2);
    expect([neither.startBad, neither.endBad, neither.lines]).toEqual([true, true, [{ tone: "bad", text: "Use a time like 2:58.200." }]]);
  });

  it("leaves the time out of the end check when the video's length isn't known", () => {
    const state = typed(step(initialEditorState({ lengthMs: 14_401_500, lengthKnown: false }), answer(1)), 1, "end", "4:00:02.000");
    expect(rowViewOf(state, 1).lines).toStrictEqual([{ tone: "bad", text: "This caption ends after the video." }]);
  });

  it("a row that didn't change keeps its object, so the screen can skip it", () => {
    const state = loaded();
    const before = rowsOf(viewOf(state));
    const after = typed(state, 3, "text", "so every step keeps");
    const entries = rowsOf(viewOf(after));
    expect(entries.map((entry, index) => entry.row === before[index].row)).toEqual([true, true, false, true, true, true]);
    expect(entries.every((entry, index) => entry.row === after.rows[index])).toBe(true);
  });

  it("writes the title's second part from the names it is given", () => {
    expect(viewOf(loaded()).subtitle).toBe(`English ${DOT} Supply chains basics`); // 1119
    expect(editorView(loaded(), { languageName: "English", lessonTitle: "" }, 0).subtitle).toBe("English");
  });

  // The names are 5.2c's to resolve, but a wrong value must not take the editor down with unsaved changes.
  it("shows a name that isn't text as an empty name, and throws nothing", () => {
    const empty: EditorNames = { languageName: "", lessonTitle: "" };
    const states = [opened(), typed(loaded(), 1, "text", "Changed.")];
    for (const value of [null, 42, undefined]) {
      const names = loose<EditorNames>({ languageName: value, lessonTitle: value });
      for (const state of states) expect(editorView(state, names, 0)).toStrictEqual(editorView(state, empty, 0));
    }
  });

  it("loads no package, and nothing from the server or the components", () => {
    const { files, packages } = loadsFrom(join(SRC, "lib", "captions", "caption-editor.ts"));
    const shown = files.map((file) => relative(ROOT, file));
    expect(packages).toEqual([]);
    // What it must load, so a module of types alone can't pass: the core's rules and the words.
    expect(shown).toEqual(expect.arrayContaining([
      join("src", "lib", "media", "caption-edits.ts"),
      join("src", "lib", "captions", "caption-editor-words.ts"),
      join("src", "lib", "media", "caption-cues.ts"),
    ]));
    const outside = [join("src", "lib", "server"), join("src", "components"), join("src", "app")].map((folder) => folder + sep);
    expect(shown.filter((file) => outside.some((folder) => file.startsWith(folder)))).toEqual([]);
  });
});
