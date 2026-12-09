import { isDeepStrictEqual } from "node:util";
import {
  editorReducer,
  editorView,
  rowView,
  type BarView,
  type EditorAction,
  type EditorRequest,
  type EditorState,
  type EditorView,
  type ListView,
  type RowEntry,
  type RowField,
} from "@/lib/captions/caption-editor";
import {
  discardQuestion,
  leaveQuestion,
  LOAD_CARDS,
  SAVE_CARDS,
  type LoadFailure,
  type SaveFailure,
} from "@/lib/captions/caption-editor-words";
import { captionVtt, readCaptionCues, type CaptionCue } from "@/lib/media/caption-cues";
import { checkTypedCue } from "@/lib/media/caption-edits";
import { loose } from "../media/fixtures/errors";
import {
  at,
  deepFreeze,
  loaded,
  MOCK_CUES,
  MOCK_VTT,
  NAMES,
  NEXT_REVISION,
  opened,
  REVISION,
  rowsOf,
  step,
  viewOf,
} from "./fixtures/caption-editor";

// Saving in the caption editor (plan task 5.2b): Save with a problem left, C7 k's lines, the file a
// save sends, each answer to a save, Discard, Reload captions and the two questions (frames C7 a to
// o of the approved captions mock). The rows as they are typed are in caption-editor.test.ts. Row n
// is the row numbered n on screen, found by that number, never by a guessed id, except where an id
// is the point. Every step goes through the fixture's step, which freezes the state and the action.
// The ellipsis is built from its code point, so this file is ASCII.

const ELLIPSIS = String.fromCharCode(0x2026);
const AT = at(10, 42);
const SAVE_FAILURES: readonly SaveFailure[] = [
  "stale", "not_allowed", "lesson_gone", "video_changed", "captions_off", "limited", "signed_out", "failed",
];

const edit = (row: number, field: RowField, value: string): EditorAction => ({ type: "edit", row, field, value });
const settle = (row: number): EditorAction => ({ type: "settle", row });
const add = (playhead: number | null): EditorAction => ({ type: "add", at: playhead });
const remove = (row: number): EditorAction => ({ type: "delete", row });
const answer = (request: number, text: string = MOCK_VTT, revision: string = REVISION): EditorAction => ({ type: "loaded", request, text, revision });
const loadFailed = (request: number, why: LoadFailure): EditorAction => ({ type: "loadFailed", request, why });
const saved = (request: number, revision: string = NEXT_REVISION): EditorAction => ({ type: "saved", request, revision, at: AT });
const saveFailed = (request: number, why: SaveFailure): EditorAction => ({ type: "saveFailed", request, why });
const SAVE: EditorAction = { type: "save" };
const DISCARD: EditorAction = { type: "discard" };
const RELOAD: EditorAction = { type: "reload" };
const RETRY_LOAD: EditorAction = { type: "retryLoad" };

/** C6 e's bar, which C7 b's reload shows too: the counts with both buttons off. */
const LOADING_BAR = {
  kind: "counts", card: null, problems: [], changes: null, needFixing: null, note: null, discardDisabled: true,
  save: { label: "Save captions", disabled: true, busy: false },
};
const NO_CAPTIONS_LINE = "There must be at least one caption. To take them all away, close the editor and use Remove."; // 1355

/** The seven captions changed() sends, in time order and cleaned (V7). */
const SENT_CUES: readonly CaptionCue[] = [
  { start: 353.1, end: 356.4, text: "Each step keeps a buffer of its own," },
  { start: 356.4, end: 360.9, text: "so every step keeps a little stock, just in case!" },
  { start: 360.5, end: 363.8, text: "and those buffers add up." },
  { start: 364.2, end: 367.9, text: "Across a whole chain, that's weeks of stock." },
  { start: 368, end: 371, text: "A new line." },
  { start: 371.4, end: 374.2, text: "Nobody planned it. It just grew." },
  { start: 380, end: 382.5, text: "Most stock sits between the steps, not inside them." },
];

/** The entry numbered n on screen. Throws when there is none, so no later assertion can pass on a row that isn't there. */
function entryOf(state: EditorState, number: number): RowEntry {
  const entry = rowsOf(viewOf(state)).find((one) => one.number === number);
  if (entry === undefined) throw new Error(`no row is numbered ${number}`);
  return entry;
}

const idOf = (state: EditorState, number: number): number => entryOf(state, number).row.id;

/** The id of the row Add made, while its mark lasts. */
function newIdOf(state: EditorState): number {
  const entry = rowsOf(viewOf(state)).find(({ isNew }) => isNew);
  if (entry === undefined) throw new Error("no row is new");
  return entry.row.id;
}

const typed = (state: EditorState, number: number, field: RowField, value: string): EditorState =>
  step(state, edit(idOf(state, number), field, value));

type Counts = Extract<BarView, { readonly kind: "counts" }>;
type RowsList = Extract<ListView, { readonly kind: "rows" }>;
type SaveRequest = Extract<EditorRequest, { readonly kind: "save" }>;

/** The save bar's counts. Throws for a bar that is a card or none, so no later assertion can pass on counts that aren't there. */
function countsOf(view: EditorView): Counts {
  if (view.bar === null || view.bar.kind !== "counts") throw new Error("expected the save bar's counts");
  return view.bar;
}

function rowsListOf(view: EditorView): RowsList {
  if (view.list.kind !== "rows") throw new Error(`expected the rows, got the list's ${view.list.kind}`);
  return view.list;
}

/** The save that is out. Throws when there is none. */
function saveOf(state: EditorState): SaveRequest {
  if (state.request === null || state.request.kind !== "save") throw new Error("expected a save out");
  return state.request;
}

/** loaded() after the five actions of C7's list: three changes and no problem. */
function changed(): EditorState {
  const state = loaded();
  const first = idOf(state, 1);
  const edited = step(
    state,
    edit(idOf(state, 3), "text", "  so every step\nkeeps a little stock,  just in case! "),
    edit(first, "start", "6:20"),
    edit(first, "end", "6:22,5"),
    add(368),
  );
  return step(edited, edit(newIdOf(edited), "text", "A new line."));
}

/** Every row deleted. */
const emptied = (state: EditorState): EditorState => step(state, ...state.rows.map(({ id }) => remove(id)));

/** n one-second captions of "a", or of the words given for that index. */
const oneSecond = (count: number, text: (index: number) => string): readonly CaptionCue[] =>
  Array.from({ length: count }, (_, index) => ({ start: index, end: index + 1, text: text(index) }));

/** 20,000 loaded captions and one added with a word in it, Save pressed: C7 k's line for 20,000 (V5). */
function overTheCount(): EditorState {
  const many = Array.from({ length: 20_000 }, (_, index) => ({ start: index / 10, end: index / 10 + 0.05, text: "a" }));
  const added = step(loaded(captionVtt(many)), add(2100));
  return step(added, edit(newIdOf(added), "text", "a"), SAVE);
}

/** True for a string, a number, a boolean, null, or a list or plain record of those, at any depth. */
function isPlainData(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(isPlainData);
  if (typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && Object.values(value).every(isPlainData);
}

describe("the caption editor: Save and the whole list", () => {
  it("Save is off until something changed, and pressing it then does nothing", () => {
    const state = loaded();
    expect(countsOf(viewOf(state)).save.disabled).toBe(true);
    expect(step(state, SAVE)).toBe(state);
  });

  it.each<readonly [string, ReadonlyArray<readonly [RowField, string]>, RowField]>([
    ["a start that can't be read", [["start", "x"]], "start"],
    ["an end that can't be read", [["end", "x"]], "end"],
    ["an end before the start", [["end", "0:01.000"]], "end"],
    ["an end after the video", [["end", "42:21.000"]], "end"],
    ["no words", [["text", ""]], "text"],
    ["512 characters", [["text", "a".repeat(512)]], "text"],
    ["a start that can't be read and no words", [["start", "x"], ["text", ""]], "start"],
  ])("Save with a problem left sends nothing and asks for the first problem's field: %s", (_label, edits, field) => {
    const state = loaded();
    const second = idOf(state, 2);
    const fifth = idOf(state, 5);
    const bad = step(state, ...[second, fifth].flatMap((row) => edits.map(([which, value]) => edit(row, which, value))));
    const pressed = step(bad, SAVE);
    expect(pressed.goTo).toStrictEqual({ row: second, field });
    expect([pressed.request, pressed.phase]).toEqual([null, "editing"]);
  });

  // The rows are checked before the whole list, so a list whose every row has a problem is shown its
  // first problem, not C7 k's first line.
  it("asks for a problem row before it checks the whole list, even when no row is clean", () => {
    const one = loaded("WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nOnly line.\n");
    const pressed = step(typed(one, 1, "text", ""), SAVE);
    expect(pressed.goTo).toStrictEqual({ row: idOf(one, 1), field: "text" });
    expect([pressed.listProblem, countsOf(viewOf(pressed)).problems]).toEqual([null, []]);
  });

  it("pressing Save again on the same problem asks again", () => {
    const first = step(typed(loaded(), 2, "text", ""), SAVE);
    const second = step(first, SAVE);
    expect(second.goTo).toEqual(first.goTo);
    expect(second.goTo).not.toBe(first.goTo);
  });

  it("a list with no captions left shows C7 k's first line in place of the counts", () => {
    const empty = emptied(loaded());
    const view = viewOf(empty);
    expect(rowsListOf(view).count).toBe("0 captions");
    expect(countsOf(view).changes).toBe("6 changes not saved");
    // Every empty list is the one frozen list.
    expect(empty.rows).toBe(opened().rows);
    const pressed = step(empty, SAVE);
    expect(pressed.request).toBeNull();
    const bar = countsOf(viewOf(pressed));
    expect(bar.problems).toEqual([NO_CAPTIONS_LINE]);
    expect([bar.changes, bar.needFixing, bar.note, bar.discardDisabled, bar.save.disabled]).toEqual([null, null, null, false, false]);
    // Pressing Save again on the same line changes nothing, so it gives back the very same state.
    expect(step(pressed, SAVE)).toBe(pressed);
  });

  it("more than 20,000 captions, or more than 1 MB of them, show C7 k's other lines", () => {
    const many = overTheCount();
    expect(countsOf(viewOf(many)).problems).toEqual(["There are more than 20,000 captions, the most a video can have. Delete some to save."]); // 1356
    expect(many.request).toBeNull();
    // 1,954 captions of 500 letters and one of 341 write exactly 1 MiB (caption-edits.test.ts).
    const full = loaded(captionVtt(oneSecond(1955, (index) => "a".repeat(index < 1954 ? 500 : 341))));
    const large = step(typed(full, 1955, "text", "a".repeat(342)), SAVE);
    expect(countsOf(viewOf(large)).problems).toEqual(["These captions come to more than 1 MB, the most a video can have. Delete some to save."]); // 1357
    expect(large.request).toBeNull();
  });

  it("any change to the rows takes the whole-list line away", () => {
    const empty = step(emptied(loaded()), SAVE);
    const bar = countsOf(viewOf(step(empty, add(368))));
    expect([bar.problems, bar.changes]).toEqual([[], "7 changes not saved"]);
    const many = overTheCount();
    for (const action of [remove(idOf(many, 1)), edit(idOf(many, 1), "text", "b")]) {
      expect(countsOf(viewOf(step(many, action))).problems).toEqual([]);
    }
  });

  it("Save sends the whole list as WebVTT, in time order and cleaned, with the revision it was loaded with, and shows C7 c", () => {
    const saving = step(changed(), SAVE);
    expect(saving.phase).toBe("saving");
    expect(saving.request).toStrictEqual({ id: 2, kind: "save", vtt: captionVtt(SENT_CUES), revision: REVISION });
    const view = viewOf(saving);
    expect(view.bar).toStrictEqual({
      kind: "counts", card: null, problems: [], changes: "3 changes not saved", needFixing: null, note: null, discardDisabled: true,
      save: { label: `Saving${ELLIPSIS}`, disabled: true, busy: true }, // 1296
    });
    expect(rowsListOf(view).frozen).toBe(true);
    expect(view.add.disabled).toBe(true);
  });

  it("while a save is out the rows are frozen: typing, leaving a field, Add, Delete, Discard and a second Save change nothing", () => {
    const saving = step(changed(), SAVE);
    // Row 1 holds "6:20" as typed, so leaving it would write 6:20.000 if the rows were open.
    const id = idOf(saving, 1);
    for (const action of [edit(id, "text", "x"), settle(id), add(10), remove(id), DISCARD, SAVE]) {
      expect(step(saving, action)).toBe(saving);
    }
  });

  it("a warning never stops a save (Q4)", () => {
    const state = loaded();
    expect(entryOf(state, 4).overlaps).toBe(true);
    const saving = step(typed(state, 6, "text", "Nobody planned it. It just grew. Really."), SAVE);
    expect(readCaptionCues(saveOf(saving).vtt).slice(2, 4)).toEqual([MOCK_CUES[2], MOCK_CUES[3]]);
  });

  it("a caption that holds markup stays text: raw in its field, escaped in the file that is sent", () => {
    const written = "&lt;img src=x onerror=alert(1)&gt; &amp; more";
    const state = loaded(`WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n${written}\n`);
    const entry = entryOf(state, 1);
    expect(entry.row.text).toBe("<img src=x onerror=alert(1)> & more");
    expect(isPlainData(rowView(entry, state))).toBe(true);
    expect(isPlainData(viewOf(state))).toBe(true);
    const vtt = saveOf(step(typed(state, 1, "end", "0:05.000"), SAVE)).vtt;
    expect(vtt).toContain(written);
    expect(vtt).not.toContain("<img");
  });
});

describe("the caption editor: the answers to a save", () => {
  it("a saved answer puts the rows in time order as saved, keeps their ids, takes the new revision and says when (C7 d)", () => {
    const done = step(changed(), SAVE, saved(2));
    expect([done.phase, done.request, done.revision]).toEqual(["editing", null, NEXT_REVISION]);
    expect(done.rows.map(({ id }) => id)).toEqual([2, 3, 4, 5, 7, 6, 1]);
    expect(entryOf(done, 7).row).toMatchObject({ id: 1, start: "6:20.000", end: "6:22.500" });
    expect(entryOf(done, 2).row).toMatchObject({ id: 3, text: "so every step keeps a little stock, just in case!" });
    expect(done.rows.map((row) => row.saved)).toEqual(SENT_CUES);
    expect(done.rows.map((row) => row.saved)).toEqual(done.rows.map((row) => row.check.cue));
    expect(done.rows).toBe(done.saved);
    expect(viewOf(done).bar).toStrictEqual({
      kind: "counts", card: null, problems: [], changes: null, needFixing: null, note: "All changes saved at 10:42 am.", discardDisabled: true,
      save: { label: "Save captions", disabled: true, busy: false },
    });
    expect(saveOf(step(typed(done, 1, "text", "Changed."), SAVE))).toMatchObject({ id: 3, revision: NEXT_REVISION });
    // A save after a delete: the count of deleted captions starts again, so nothing is left unsaved.
    const base = loaded();
    const afterDelete = step(base, remove(idOf(base, 2)), SAVE, saved(2));
    expect(afterDelete.deleted).toBe(0);
    const bar = countsOf(viewOf(afterDelete));
    expect([bar.changes, bar.discardDisabled, bar.save.disabled]).toEqual([null, true, true]);
    expect(afterDelete.rows).toHaveLength(5);
  });

  it.each<readonly [string, unknown, unknown]>([
    ["a revision of \"\"", "", AT],
    ["a revision in capitals", "0123456789ABCDEF", AT],
    ["a revision that isn't text", 5, AT],
    ["a time of NaN", NEXT_REVISION, NaN],
    ["a time that isn't a number", NEXT_REVISION, "10:42"],
    // A finite time no Date can hold would show as "NaN:NaN pm" in the saved line.
    ["a time no Date can hold", NEXT_REVISION, 1e300],
    ["a time one millisecond past the latest a Date can hold", NEXT_REVISION, 8.64e15 + 1],
  ])("counts a saved answer with %s as a failed save (C7 j)", (_label, revision, when) => {
    const before = changed();
    const failed = step(before, SAVE, { type: "saved", request: 2, revision: loose<string>(revision), at: loose<number>(when) });
    expect(failed.phase).toBe("editing");
    expect(failed.rows).toBe(before.rows);
    expect(failed.revision).toBe(REVISION);
    const bar = countsOf(viewOf(failed));
    expect(bar.card).toBe(SAVE_CARDS.failed);
    expect(bar.changes).toBe("3 changes not saved");
  });

  it("the saved line gives way to the counts once something changes, and comes back when the change is undone by hand", () => {
    const done = step(changed(), SAVE, saved(2));
    const words = entryOf(done, 1).row.text;
    const touched = typed(done, 1, "text", `${words}x`);
    const bar = countsOf(viewOf(touched));
    expect([bar.note, bar.changes]).toEqual([null, "1 change not saved"]);
    expect(countsOf(viewOf(typed(touched, 1, "text", words))).note).toBe("All changes saved at 10:42 am.");
  });

  it.each<SaveFailure>(["not_allowed", "lesson_gone", "video_changed", "captions_off", "limited", "signed_out", "failed"])(
    "a save answered %s keeps every change, shows its card beside the counts, and can be sent again",
    (kind) => {
      const before = changed();
      const saving = step(before, SAVE);
      const refused = step(saving, saveFailed(2, kind));
      expect([refused.phase, refused.request]).toEqual(["editing", null]);
      expect(refused.rows).toBe(before.rows);
      const view = viewOf(refused);
      const bar = countsOf(view);
      expect(bar.card).toBe(SAVE_CARDS[kind]);
      expect([bar.changes, bar.discardDisabled, bar.save.disabled]).toEqual(["3 changes not saved", false, false]);
      expect(rowsListOf(view).frozen).toBe(false);
      expect(saveOf(step(refused, SAVE))).toStrictEqual({ ...saveOf(saving), id: 3 });
    },
  );

  it("a save answered with a kind the editor doesn't know shows the failed card", () => {
    for (const why of ["nope", "constructor", "__proto__"]) {
      const refused = step(changed(), SAVE, saveFailed(2, loose<SaveFailure>(why)));
      expect(countsOf(viewOf(refused)).card).toBe(SAVE_CARDS.failed);
    }
  });

  // Decision 21: a card stays until a save goes out, a discard or a reload.
  it("a refused save's card stays while the rows are edited, left, added to or deleted from, until a save goes out (decision 21)", () => {
    const refused = step(changed(), SAVE, saveFailed(2, "limited"));
    const id = idOf(refused, 1);
    for (const action of [edit(id, "text", "Changed."), settle(id), add(100), remove(idOf(refused, 2))]) {
      const next = step(refused, action);
      expect(next).not.toBe(refused);
      expect(countsOf(viewOf(next)).card).toBe(SAVE_CARDS.limited);
    }
  });

  // Decision 21 as amended on 9 Dec (round finding R1): a card about this one save goes once nothing
  // is left unsaved, since its Try again could send nothing. A card that says why no save can land
  // here stays, as closing the editor is still the way on.
  const typedBack = (why: SaveFailure): EditorState => {
    const state = loaded();
    const id = idOf(state, 1);
    return step(state, edit(id, "text", "Changed."), SAVE, saved(2), edit(id, "text", "Changed again."), SAVE, saveFailed(3, why), edit(id, "text", "Changed."));
  };

  it.each<SaveFailure>(["failed", "signed_out", "limited", "captions_off"])("a %s card goes once every change is typed back, beside the saved line (decision 21)", (why) => {
    const back = typedBack(why);
    expect(back.card).toBeNull();
    const bar = countsOf(viewOf(back));
    expect([bar.card, bar.changes, bar.note, bar.save.disabled, bar.discardDisabled]).toEqual([null, null, "All changes saved at 10:42 am.", true, true]);
  });

  it.each<SaveFailure>(["not_allowed", "lesson_gone", "video_changed"])("a %s card stays when every change is typed back (decision 21)", (why) => {
    expect(countsOf(viewOf(typedBack(why))).card).toBe(SAVE_CARDS[why]);
  });

  it("a failed card goes when the only change, an added row, is deleted (decision 21)", () => {
    const added = step(loaded(), add(368));
    const id = newIdOf(added);
    const refused = step(added, edit(id, "text", "A word."), SAVE, saveFailed(2, "failed"));
    expect(refused.card).toBe("failed");
    const bar = countsOf(viewOf(step(refused, remove(id))));
    expect([bar.card, bar.changes, bar.save.disabled, bar.discardDisabled]).toEqual([null, null, true, true]);
  });

  // No frame draws this state: a refusal's card, then C7 k's line once every row is gone.
  it("keeps a refused save's card beside C7 k's line when Save then finds no caption left", () => {
    const empty = step(emptied(step(changed(), SAVE, saveFailed(2, "limited"))), SAVE);
    expect(empty.request).toBeNull();
    const bar = countsOf(viewOf(empty));
    expect(bar.card).toBe(SAVE_CARDS.limited);
    expect(bar.problems).toEqual([NO_CAPTIONS_LINE]);
    expect([bar.changes, bar.needFixing, bar.note]).toEqual([null, null, null]);
  });

  it("a stale save leaves the bar its card alone and freezes the rows (C7 a)", () => {
    const stale = step(changed(), SAVE, saveFailed(2, "stale"));
    const view = viewOf(stale);
    expect(view.bar).toStrictEqual({ kind: "card", card: SAVE_CARDS.stale });
    const list = rowsListOf(view);
    expect([list.frozen, list.rows.length]).toEqual([true, 7]);
    expect(view.add.disabled).toBe(true);
    const id = idOf(stale, 1);
    for (const action of [edit(id, "text", "x"), settle(id), add(10), remove(id), SAVE, DISCARD]) {
      expect(step(stale, action)).toBe(stale);
    }
    expect(view.leaveQuestion).toStrictEqual(leaveQuestion(3, "English"));
    expect(view.discardQuestion).toBeNull();
  });

  it("Reload captions loads the latest: the loading line, then the new rows under new ids and the reloaded line (C7 b)", () => {
    const reloading = step(changed(), SAVE, saveFailed(2, "stale"), RELOAD);
    expect([reloading.phase, reloading.request, reloading.rows]).toEqual(["loading", { id: 3, kind: "load" }, []]);
    const view = viewOf(reloading);
    expect(view.list).toStrictEqual({ kind: "loading", line: `Loading the English captions${ELLIPSIS}` });
    expect(view.bar).toStrictEqual(LOADING_BAR);
    expect([view.leaveQuestion, view.discardQuestion]).toEqual([null, null]);
    const latest = step(reloading, answer(3, MOCK_VTT, NEXT_REVISION));
    expect(latest.rows.map(({ id }) => id)).toEqual([8, 9, 10, 11, 12, 13]);
    expect(latest.revision).toBe(NEXT_REVISION);
    const bar = countsOf(viewOf(latest));
    expect([bar.note, bar.discardDisabled, bar.save.disabled]).toEqual(["Reloaded. These are the latest captions.", true, true]); // 1287
  });

  it("a reload that fails shows C6 f, Try again after it still ends on the reloaded line, and a reload that finds nothing shows C7 o", () => {
    const reloading = step(changed(), SAVE, saveFailed(2, "stale"), RELOAD);
    const failed = viewOf(step(reloading, loadFailed(3, "failed")));
    expect([failed.list, failed.bar]).toEqual([{ kind: "card", card: LOAD_CARDS.failed }, null]);
    const again = step(reloading, loadFailed(3, "failed"), RETRY_LOAD, answer(4));
    expect(countsOf(viewOf(again)).note).toBe("Reloaded. These are the latest captions.");
    expect(viewOf(step(reloading, loadFailed(3, "gone"))).list).toStrictEqual({ kind: "card", card: LOAD_CARDS.gone });
  });

  it("sending a save again takes the last card away, and so does a discard", () => {
    const again = step(changed(), SAVE, saveFailed(2, "failed"), SAVE);
    expect(again.card).toBeNull();
    expect(countsOf(viewOf(again)).card).toBeNull();
    const discarded = step(changed(), SAVE, saveFailed(2, "limited"), DISCARD);
    expect(countsOf(viewOf(discarded)).card).toBeNull();
  });

  it("an answer that isn't for the save that is out changes nothing", () => {
    const saving = step(changed(), SAVE);
    const others = [saved(1), saved(3), saveFailed(1, "failed"), saveFailed(3, "failed"), answer(2), loadFailed(2, "failed")];
    for (const action of others) expect(step(saving, action)).toBe(saving);
    const editing = changed();
    expect(step(editing, saved(2))).toBe(editing);
  });
});

describe("the caption editor: Discard, the questions and the count of changes", () => {
  it("Discard puts every row back as last saved: edits, added rows and deleted rows (C7 n)", () => {
    const base = changed();
    const discarded = step(base, remove(idOf(base, 2)), DISCARD);
    expect(discarded.rows).toBe(discarded.saved);
    expect(discarded.rows).toEqual(loaded().rows);
    expect(discarded.deleted).toBe(0);
    const bar = countsOf(viewOf(discarded));
    expect([bar.changes, bar.discardDisabled, bar.save.disabled]).toEqual([null, true, true]);
    const done = step(changed(), SAVE, saved(2));
    expect(countsOf(viewOf(step(typed(done, 1, "text", "x"), DISCARD))).note).toBe("All changes saved at 10:42 am.");
  });

  it("Discard is off with nothing to discard, while a save is out and after a stale save", () => {
    const state = loaded();
    const saving = step(changed(), SAVE);
    const stale = step(saving, saveFailed(2, "stale"));
    expect(countsOf(viewOf(state)).discardDisabled).toBe(true);
    expect(countsOf(viewOf(saving)).discardDisabled).toBe(true);
    expect(viewOf(stale).bar).toStrictEqual({ kind: "card", card: SAVE_CARDS.stale });
    for (const one of [state, saving, stale]) {
      expect(viewOf(one).discardQuestion).toBeNull();
      expect(step(one, DISCARD)).toBe(one);
    }
  });

  it("asks before leaving only while something would be lost (C7 l), a save that is out included", () => {
    const quiet = [
      opened(), loaded(), step(changed(), SAVE, saved(2)), step(opened(), loadFailed(1, "failed")), step(opened(), loadFailed(1, "gone")),
    ];
    expect(quiet.map((state) => viewOf(state).leaveQuestion)).toEqual([null, null, null, null, null]);
    const saving = step(changed(), SAVE);
    for (const state of [changed(), saving, ...SAVE_FAILURES.map((kind) => step(saving, saveFailed(2, kind)))]) {
      expect(viewOf(state).leaveQuestion).toStrictEqual(leaveQuestion(3, "English"));
    }
  });

  it("asks before discarding with the count (C7 n)", () => {
    expect(viewOf(changed()).discardQuestion).toStrictEqual(discardQuestion(3, "English"));
    expect(viewOf(typed(loaded(), 1, "text", "x")).discardQuestion?.title).toBe("Discard your 1 change?");
  });

  it("counts each deleted caption in both questions, leave and discard (C7 l and n)", () => {
    const state = loaded();
    const view = viewOf(step(state, remove(idOf(state, 2)), remove(idOf(state, 5))));
    expect(view.leaveQuestion).toStrictEqual(leaveQuestion(2, "English"));
    expect(view.discardQuestion).toStrictEqual(discardQuestion(2, "English"));
  });

  it("counts one change for each caption added, deleted or edited", () => {
    const state = loaded();
    const first = idOf(state, 1);
    const words = entryOf(state, 1).row.text;
    const edited = step(state, edit(first, "text", "x"), edit(first, "text", "xy"), remove(idOf(state, 2)), add(368));
    const three = step(edited, edit(newIdOf(edited), "text", "A"));
    expect(countsOf(viewOf(three)).changes).toBe("3 changes not saved");
    const addedAgain = step(three, add(100));
    const stillThree = step(addedAgain, remove(newIdOf(addedAgain)));
    expect(countsOf(viewOf(stillThree)).changes).toBe("3 changes not saved");
    expect(countsOf(viewOf(step(stillThree, edit(first, "text", words)))).changes).toBe("2 changes not saved");
  });
});

describe("the caption editor: every step", () => {
  type Step = { readonly state: EditorState; readonly action: EditorAction; readonly next: EditorState; readonly before: unknown };

  const copy = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

  /** States the editor passes through, each reached by real actions. */
  function sampleStates(): readonly EditorState[] {
    const saving = step(changed(), SAVE);
    const one = loaded();
    return [
      opened(),
      one,
      typed(one, 2, "end", "x"),
      step(one, add(368)),
      step(one, remove(idOf(one, 2))),
      changed(),
      saving,
      step(saving, saved(2)),
      ...SAVE_FAILURES.map((kind) => step(saving, saveFailed(2, kind))),
      step(opened(), loadFailed(1, "failed")),
      step(opened(), loadFailed(1, "limited")),
      step(opened(), loadFailed(1, "gone")),
      step(saving, saveFailed(2, "stale"), RELOAD),
    ];
  }

  /** Every type of action: answers to the request out and to another, a row that exists and one that doesn't, and each kind. */
  function sampleActions(state: EditorState): readonly EditorAction[] {
    const requests = [state.request === null ? 1 : state.request.id, state.nextRequest];
    const rows = [state.rows.length > 0 ? state.rows[0].id : 1, state.nextRow];
    const loadKinds = ["failed", "limited", "gone", "nope", "__proto__"];
    const saveKinds = [...SAVE_FAILURES, "nope", "constructor", "__proto__"];
    return [
      ...requests.flatMap((request): EditorAction[] => [
        answer(request, MOCK_VTT, NEXT_REVISION),
        answer(request, "", NEXT_REVISION),
        ...loadKinds.map((why) => loadFailed(request, loose<LoadFailure>(why))),
        saved(request),
        saved(request, ""),
        ...saveKinds.map((why) => saveFailed(request, loose<SaveFailure>(why))),
      ]),
      RETRY_LOAD, RELOAD, SAVE, DISCARD, loose<EditorAction>({ type: "close" }),
      ...rows.flatMap((row): EditorAction[] => [
        edit(row, "start", "x"), edit(row, "end", "0:01.000"), edit(row, "text", ""), edit(row, "text", "Changed."),
        edit(row, loose<RowField>("check"), "x"), edit(row, loose<RowField>("__proto__"), "x"), settle(row), remove(row),
      ]),
      add(368), add(null), add(NaN), add(3000),
    ];
  }

  function everyStep(): readonly Step[] {
    return sampleStates().flatMap((sample) => {
      const state = deepFreeze(sample);
      return sampleActions(state).map((sampled): Step => {
        const action = deepFreeze(sampled);
        const before = copy([state, action]);
        return { state, action, next: editorReducer(state, action), before };
      });
    });
  }

  /** Whether every field of the next state is the old state's own value. */
  const changesNothing = ({ state, next }: Step): boolean => {
    const keys = Object.keys(next) as (keyof EditorState)[];
    return keys.length === Object.keys(state).length && keys.every((key) => Object.is(next[key], state[key]));
  };

  const viewsThrowNothing = ({ next }: Step): boolean => {
    try {
      const view = editorView(next, NAMES, 360.7);
      if (view.list.kind === "rows") view.list.rows.forEach((entry) => rowView(entry, next));
      return true;
    } catch {
      return false;
    }
  };

  const ids = (state: EditorState): readonly number[] => state.rows.map(({ id }) => id);

  const RULES: ReadonlyArray<readonly [string, (one: Step) => boolean]> = [
    ["nothing given is changed", ({ state, action, before }) => isDeepStrictEqual(copy([state, action]), before)],
    ["a step that changes nothing gives back the very same state", (one) => !changesNothing(one) || one.next === one.state],
    ["a load is out exactly while loading, and a save exactly while saving", ({ next }) =>
      (next.phase === "loading") === (next.request?.kind === "load") && (next.phase === "saving") === (next.request?.kind === "save")],
    ["no rows while loading or after a failed load", ({ next }) =>
      next.phase === "editing" || next.phase === "saving" || (next.rows.length === 0 && next.saved.length === 0)],
    ["nothing sent outside a save", ({ next }) => next.phase === "saving" || next.sent.length === 0],
    ["no card outside editing", ({ next }) => next.phase === "editing" || next.card === null],
    ["each row's check is its fields' own", ({ next }) => next.rows.every((row) => isDeepStrictEqual(row.check, checkTypedCue(row, next.lengthMs)))],
    ["row ids are all different and all under nextRow", ({ next }) =>
      new Set(ids(next)).size === next.rows.length && ids(next).every((id) => id < next.nextRow)],
    ["the new row is on screen", ({ next }) => next.newRow === null || ids(next).includes(next.newRow)],
    ["the views throw nothing", viewsThrowNothing],
  ];

  // Security read of 9 Dec (LOW 1): only a cast can send an action no case knows, such as a card
  // button's "close" dispatched as it is. It changes nothing, loading, editing or saving.
  it("an action no case knows gives back the very same state", () => {
    const unknown = loose<EditorAction>({ type: "close" });
    for (const state of [opened(), loaded(), step(changed(), SAVE)]) expect(editorReducer(state, unknown)).toBe(state);
  });

  it("every action from every sample state: nothing given is changed, a step that changes nothing gives back the very same state, and the state stays whole", () => {
    const steps = everyStep();
    expect(steps.length).toBeGreaterThan(1000);
    // A failing step is shown by the rule, the phase it started in and its action, not the whole state.
    const broken = RULES.flatMap(([rule, holds]) => steps.filter((one) => !holds(one)).map(({ state, action }) => [rule, state.phase, action]));
    expect(broken).toEqual([]);
  });
});
