import { captionVtt, readCaptionCues, type CaptionCue } from "@/lib/media/caption-cues";
import {
  checkTypedCue,
  listProblemOf,
  MAX_TYPED_SECONDS,
  newCueAt,
  overlaps,
  showsAt,
  timeOrder,
  timeText,
  typedCue,
  type ListProblem,
  type TypedCheck,
} from "@/lib/media/caption-edits";
import {
  addLabel,
  changesLine,
  countLine,
  deleteLabel,
  discardQuestion,
  EDITOR_WORDS,
  fixingLine,
  leaveQuestion,
  LIST_PROBLEMS,
  LOAD_CARDS,
  loadingLine,
  playLabel,
  ROW_WORDS,
  SAVE_CARDS,
  savedLine,
  subtitleOf,
  textProblemLine,
  timeProblemLine,
  type CardWords,
  type LoadFailure,
  type Question,
  type SaveFailure,
} from "./caption-editor-words";

// The caption editor's state machine and its view (plan task 5.2b): one pure reducer, plus
// editorView and rowView, which turn the state into what the screen shows (frames C6 and C7 of the
// approved captions mock). Nothing here keeps time, fetches or touches the page. The state names
// the one request that is out, a load or a save; the screen's effect makes it and hands the answer
// back with the request's id, and an answer for any other request changes nothing, as the player's
// reducer does (player-state.ts: update, onSessionAnswer, playerReducer, viewOf). A saved answer
// brings its own time. It runs in the browser, Safari 15 included: no lookbehind, no regex v flag,
// and none of .at, findLast, findLastIndex, toSorted, Object.hasOwn or isWellFormed.
//
// A row holds what was typed, three texts and their check, because a field can hold a typo such as
// 2:58.2o, which no number can. Each row is checked as it is typed, and the whole list at Save. A
// row keeps its place while it is edited, since a row that jumped away would take the caret with
// it; the list is in time order when it loads and after each save, and the file a save sends always is.
//
// The reducer and the views throw nothing on what a person or a server can send: text that isn't
// text, a time of 100 hours, a kind they don't know, a row that isn't there, a playhead that isn't
// a number. A throw inside useReducer would take the editor down with every unsaved change. Only a
// wrong call from code throws: initialEditorState with a length no status read gives.
//
// The kinds are the words module's. 5.2c maps 5.1e's outcomes onto them: a load's 404 is gone, its
// 429 limited, any other answer failed; a save's 409 stale is stale, a changed or edited video
// video_changed, a 403 caption_not_uploader not_allowed, a 404 or a 403 with no caption code
// lesson_gone (5.1e reads a bare 403 so), captions_off, 429 limited, 401 signed_out, any other
// answer failed.
//
// Two type names are also used by the captions area, each with another shape: RowView here is the
// editor's row, and captions-area-view.ts has a RowView of its own; the CardWords that ListView and
// BarView carry is the words module's card, and caption-words.ts has a CardWords of its own. No
// file imports both of either pair.

/**
 * The length an end is checked against: the status read's captionLengthMs, and whether that is the
 * video's own length. 5.2c works that out as the live video's durationMs equal to captionLengthMs,
 * since the server falls back for a length it doesn't know, 0 included. When it isn't, a row's line
 * leaves the time out, as the fallback is no time to tell a tutor.
 */
export type VideoLength = { readonly lengthMs: number; readonly lengthKnown: boolean };
export type RowField = "start" | "end" | "text";
export type EditorRow = {
  /** Never reused while one editor is open. */
  readonly id: number;
  /** The three fields as typed. */
  readonly start: string;
  readonly end: string;
  readonly text: string;
  /** The check of those fields against the video's length. check.cue is the caption a save writes. */
  readonly check: TypedCheck;
  /** The caption this row held when it was last loaded or saved, or null for one added since. */
  readonly saved: CaptionCue | null;
};
/** A load out, the rows open, a save out, or how a load ended without captions: "failed", "limited" or "gone". */
export type EditorPhase = "loading" | "editing" | "saving" | LoadFailure;
export type EditorRequest =
  | { readonly id: number; readonly kind: "load" }
  | { readonly id: number; readonly kind: "save"; readonly vtt: string; readonly revision: string };
export type EditorState = VideoLength & {
  readonly phase: EditorPhase;
  readonly rows: readonly EditorRow[];
  /** The rows as last loaded or saved: what Discard puts back. */
  readonly saved: readonly EditorRow[];
  /** The rows as they will be once the save that is out is answered 200; empty otherwise. */
  readonly sent: readonly EditorRow[];
  /** How many saved rows were deleted since the last load or save. */
  readonly deleted: number;
  /** The revision of the file the rows came from; "" before the first load and while one is out. */
  readonly revision: string;
  readonly request: EditorRequest | null;
  readonly nextRequest: number;
  readonly nextRow: number;
  /** The row Add made, while its mark lasts. */
  readonly newRow: number | null;
  readonly listProblem: ListProblem | null;
  /** The last save's refusal, set only while the phase is editing. */
  readonly card: SaveFailure | null;
  readonly note: { readonly kind: "saved"; readonly at: number } | { readonly kind: "reloaded" } | null;
  /** Whether the load that is out, or that failed, came from Reload captions. */
  readonly reloading: boolean;
  /** The field the screen should move to. A new object each time, so an effect keyed on it runs again. */
  readonly goTo: { readonly row: number; readonly field: RowField } | null;
};
/**
 * What the screen dispatches: an answer with the id of the request it answers (a saved answer with
 * the time it came, Date.now()), or what the tutor did. Close never comes here: the screen asks
 * view.leaveQuestion first and closes itself.
 */
export type EditorAction =
  | { readonly type: "loaded"; readonly request: number; readonly text: string; readonly revision: string }
  | { readonly type: "loadFailed"; readonly request: number; readonly why: LoadFailure }
  | { readonly type: "retryLoad" | "reload" | "save" | "discard" }
  | { readonly type: "edit"; readonly row: number; readonly field: RowField; readonly value: string }
  | { readonly type: "settle"; readonly row: number }
  | { readonly type: "add"; readonly at: number | null }
  | { readonly type: "delete"; readonly row: number }
  | { readonly type: "saved"; readonly request: number; readonly revision: string; readonly at: number }
  | { readonly type: "saveFailed"; readonly request: number; readonly why: SaveFailure };
export type EditorNames = { readonly languageName: string; readonly lessonTitle: string };
export type RowEntry = { readonly row: EditorRow; readonly number: number; readonly now: boolean; readonly overlaps: boolean; readonly isNew: boolean };
export type RowLine = { readonly tone: "now" | "bad" | "warn" | "new"; readonly text: string };
export type RowView = {
  readonly startBad: boolean;
  readonly endBad: boolean;
  readonly textBad: boolean;
  readonly lines: readonly RowLine[];
  readonly playLabel: string;
  /** Where the row's play button plays from, in seconds, or null when the start can't be read. */
  readonly playFrom: number | null;
  readonly deleteLabel: string;
};
export type ListView =
  | { readonly kind: "loading"; readonly line: string }
  | { readonly kind: "card"; readonly card: CardWords }
  | { readonly kind: "rows"; readonly count: string; readonly rows: readonly RowEntry[]; readonly frozen: boolean; readonly followId: number | null };
export type BarView =
  | { readonly kind: "card"; readonly card: CardWords }
  | {
      readonly kind: "counts";
      readonly card: CardWords | null;
      readonly problems: readonly string[];
      readonly changes: string | null;
      readonly needFixing: string | null;
      readonly note: string | null;
      readonly discardDisabled: boolean;
      readonly save: { readonly label: string; readonly disabled: boolean; readonly busy: boolean };
    };
export type EditorView = {
  readonly subtitle: string;
  readonly add: { readonly label: string; readonly disabled: boolean };
  readonly list: ListView;
  /** null after C6 f and C7 o, whose frames draw no bar. */
  readonly bar: BarView | null;
  readonly leaveQuestion: Question | null;
  readonly discardQuestion: Question | null;
};

type Changes = Partial<EditorState>;
type ActionOf<T extends EditorAction["type"]> = Extract<EditorAction, { readonly type: T }>;
type Fields = Pick<EditorRow, RowField>;
type Counts = Extract<BarView, { readonly kind: "counts" }>;
/** A row whose caption is clean, as a save sends it. */
type Clean = { readonly id: number; readonly cue: CaptionCue };

// One frozen empty list for every empty rows, saved and sent, so an empty list is always the same
// object and a step that empties nothing again gives back the very same state.
const NO_ROWS: readonly EditorRow[] = Object.freeze([]);
const NO_LINES: readonly string[] = Object.freeze([]);
// A revision as captionVersion writes it (playback-links.ts): the start of a SHA-256 hex digest, in lowercase.
const REVISION = /^[0-9a-f]{16}$/;
// The furthest from 1970 a Date can hold, either way (ECMAScript's time range): a saved answer's time
// past it would show as NaN in the saved line.
const LATEST_DATE_MS = 8.64e15;
const RELOADED = Object.freeze({ kind: "reloaded" as const });
// C6 e: the counts with both buttons off while the captions load.
const LOADING_BAR: Counts = Object.freeze({
  kind: "counts",
  card: null,
  problems: NO_LINES,
  changes: null,
  needFixing: null,
  note: null,
  discardDisabled: true,
  save: Object.freeze({ label: EDITOR_WORDS.save, disabled: true, busy: false }),
});
// C7 c: the save button takes its saving label, off and busy, while the save is out.
const SAVING = Object.freeze({ label: EDITOR_WORDS.saving, disabled: true, busy: true });

/** The state with the changes made, or the very same state when they change nothing, so React skips the render. */
function update(state: EditorState, changes: Changes): EditorState {
  const keys = Object.keys(changes) as (keyof EditorState)[];
  return keys.every((key) => Object.is(changes[key], state[key])) ? state : { ...state, ...changes };
}

/** A row for a caption: its times written as the editor shows them, checked against the length. */
function rowOf(id: number, cue: CaptionCue, lengthMs: number, saved: CaptionCue | null): EditorRow {
  const typed = typedCue(cue);
  return { id, ...typed, check: checkTypedCue(typed, lengthMs), saved };
}

/** The row with its three fields as given, checked again, its id and its saved caption kept. */
const retyped = (row: EditorRow, fields: Fields, lengthMs: number): EditorRow =>
  ({ id: row.id, ...fields, check: checkTypedCue(fields, lengthMs), saved: row.saved });

// Rows are compared by value, the times in whole milliseconds and the words cleaned, so 5:49.8 typed
// over 5:49.800 is no change, and a row typed back to what it was counts none.
const isChanged = (row: EditorRow): boolean =>
  row.saved === null || row.check.start !== row.saved.start || row.check.end !== row.saved.end || row.check.words !== row.saved.text;

/** One for each caption added, deleted or edited since the last load or save. */
const changesOf = (state: EditorState): number => state.deleted + state.rows.filter(isChanged).length;

// Decision 21 as amended on 9 Dec: a refusal about this one save goes once nothing is left unsaved,
// as its Try again could send nothing. One that says why no save can land here (not allowed, the
// lesson gone, the video changed) stays, since closing the editor is still the way on.
const ABOUT_ONE_SAVE: ReadonlySet<SaveFailure> = new Set<SaveFailure>(["failed", "signed_out", "limited", "captions_off"]);

/** The state after an edit or a delete, the only two actions that can leave nothing unsaved. */
const cardChecked = (next: EditorState): EditorState =>
  next.card !== null && ABOUT_ONE_SAVE.has(next.card) && changesOf(next) === 0 ? update(next, { card: null }) : next;

/** Whether the rows take typing. A stale save freezes them, readable and copyable, until Reload captions. */
const isOpen = (state: EditorState): boolean => state.phase === "editing" && state.card !== "stale";

/** The playhead in seconds when it is a finite number over 0, held to 100 hours so a clock can write it; else 0. */
const playheadOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(value, MAX_TYPED_SECONDS) : 0;

const readsAsRevision = (value: unknown): value is string => typeof value === "string" && REVISION.test(value);

// The three fields alone: "check", "saved", "id" or "constructor" with a text value would break the row.
const isField = (value: unknown): value is RowField => value === "start" || value === "end" || value === "text";

const loadOut = (state: EditorState, id: unknown): boolean => state.request !== null && state.request.kind === "load" && state.request.id === id;
const saveOut = (state: EditorState, id: unknown): boolean => state.request !== null && state.request.kind === "save" && state.request.id === id;

const rowWithId = (state: EditorState, id: unknown): EditorRow | undefined => state.rows.find((row) => row.id === id);

/** The rows with one row object swapped, every other row object kept, so the screen can skip it. */
const swapped = (rows: readonly EditorRow[], old: EditorRow, row: EditorRow): readonly EditorRow[] =>
  rows.map((one) => (one === old ? row : one));

/** The changes that send a load under the next id. */
const askLoad = (state: EditorState): Changes => ({ phase: "loading", request: { id: state.nextRequest, kind: "load" }, nextRequest: state.nextRequest + 1 });

/** A length the editor opens with: a positive whole number of milliseconds under 100 hours. */
const readsAsLength = (lengthMs: unknown): boolean =>
  typeof lengthMs === "number" && Number.isSafeInteger(lengthMs) && lengthMs > 0 && lengthMs < MAX_TYPED_SECONDS * 1000;

/**
 * The editor as it opens: its first load out. Throws a TypeError for a length that is not a positive
 * whole number of milliseconds under 100 hours, which a status read never gives, so that every end a
 * row can show is a time the words can write.
 */
export function initialEditorState(length: VideoLength): EditorState {
  const { lengthMs, lengthKnown } = length;
  if (!readsAsLength(lengthMs)) {
    throw new TypeError("lengthMs must be a positive whole number of milliseconds under 100 hours");
  }
  if (typeof lengthKnown !== "boolean") throw new TypeError("lengthKnown must be true or false");
  return {
    lengthMs, lengthKnown, phase: "loading", rows: NO_ROWS, saved: NO_ROWS, sent: NO_ROWS, deleted: 0, revision: "",
    request: { id: 1, kind: "load" }, nextRequest: 2, nextRow: 1, newRow: null, listProblem: null, card: null, note: null,
    reloading: false, goTo: null,
  };
}

// The phase holds the kind, so no state can be a failed load without one. A kind the editor doesn't
// know, "constructor" included, is a failed load like any other.
const loadFailureOf = (why: unknown): LoadFailure => (why === "gone" || why === "limited" ? why : "failed");

function failedLoad(state: EditorState, why: unknown): EditorState {
  return update(state, { phase: loadFailureOf(why), request: null, rows: NO_ROWS, saved: NO_ROWS, deleted: 0 });
}

/**
 * The cues of a loaded answer, or null for one that can't be used: text that isn't text, no revision
 * that reads, no caption, or a time of 100 hours or more, which no row can be written with. A stored
 * file always holds 1 to 20,000 captions under the video's length, so each is a fault to try again.
 */
function usableCues(text: unknown, revision: unknown): readonly CaptionCue[] | null {
  if (typeof text !== "string" || !readsAsRevision(revision)) return null;
  const cues = readCaptionCues(text);
  const fits = cues.length > 0 && cues.every(({ start, end }) => start < MAX_TYPED_SECONDS && end < MAX_TYPED_SECONDS);
  return fits ? cues : null;
}

function onLoaded(state: EditorState, action: ActionOf<"loaded">): EditorState {
  if (!loadOut(state, action.request)) return state;
  const cues = usableCues(action.text, action.revision);
  if (cues === null) return failedLoad(state, "failed");
  // A stable sort of a new list, so captions that tie keep the file's order, as the cue module sorts.
  const rows = [...cues].sort(timeOrder).map((cue, index) => rowOf(state.nextRow + index, cue, state.lengthMs, cue));
  return update(state, {
    phase: "editing", rows, saved: rows, deleted: 0, revision: action.revision, request: null, nextRow: state.nextRow + rows.length,
    newRow: null, listProblem: null, card: null, goTo: null, note: state.reloading ? RELOADED : null, reloading: false,
  });
}

/** C6 f's Try again: only after a load that failed or met the limit. */
function onRetryLoad(state: EditorState): EditorState {
  return state.phase === "failed" || state.phase === "limited" ? update(state, askLoad(state)) : state;
}

/** C7 a's Reload captions, the only way on after a stale save: the changes made here are lost. */
function onReload(state: EditorState): EditorState {
  if (state.phase !== "editing" || state.card !== "stale") return state;
  return update(state, {
    ...askLoad(state), rows: NO_ROWS, saved: NO_ROWS, deleted: 0, revision: "", card: null, note: null, listProblem: null,
    newRow: null, goTo: null, reloading: true,
  });
}

/** Typing in a field checks that row alone, so a keystroke costs one row's check however long the list is. */
function onEdit(state: EditorState, action: ActionOf<"edit">): EditorState {
  const { field, value } = action;
  if (!isOpen(state) || typeof value !== "string" || !isField(field)) return state;
  const row = rowWithId(state, action.row);
  if (row === undefined || row[field] === value) return state;
  const fields: Fields = { start: row.start, end: row.end, text: row.text, [field]: value };
  return cardChecked(update(state, {
    rows: swapped(state.rows, row, retyped(row, fields, state.lengthMs)),
    listProblem: null,
    newRow: state.newRow === row.id ? null : state.newRow,
  }));
}

/** Leaving a time field writes a time that reads as the editor shows it. One that doesn't stays as typed, for its line. */
function onSettle(state: EditorState, action: ActionOf<"settle">): EditorState {
  const row = isOpen(state) ? rowWithId(state, action.row) : undefined;
  if (row === undefined) return state;
  const start = row.check.start === null ? row.start : timeText(row.check.start);
  const end = row.check.end === null ? row.end : timeText(row.check.end);
  if (start === row.start && end === row.end) return state;
  return update(state, { rows: swapped(state.rows, row, retyped(row, { start, end, text: row.text }, state.lengthMs)) });
}

/**
 * Add a caption: NEW_CUE_SECONDS at the playhead, cut at the video's end, nothing with no length
 * left. It goes one past the last row that starts by then, by start and then end, so a row moved
 * later and not yet saved, which still sits in its old place, can't push it away from its neighbour.
 */
function onAdd(state: EditorState, action: ActionOf<"add">): EditorState {
  const cue = isOpen(state) ? newCueAt(playheadOf(action.at), state.lengthMs) : null;
  if (cue === null) return state;
  const row = rowOf(state.nextRow, cue, state.lengthMs, null);
  // A reduce, as findLastIndex is not in Safari 15.
  const place = state.rows.reduce((after, one, index) => (one.check.span !== null && timeOrder(one.check.span, cue) <= 0 ? index + 1 : after), 0);
  return update(state, {
    rows: [...state.rows.slice(0, place), row, ...state.rows.slice(place)],
    nextRow: state.nextRow + 1,
    newRow: row.id,
    goTo: { row: row.id, field: "text" },
    listProblem: null,
  });
}

function onDelete(state: EditorState, action: ActionOf<"delete">): EditorState {
  const row = isOpen(state) ? rowWithId(state, action.row) : undefined;
  if (row === undefined) return state;
  const rows = state.rows.filter((one) => one !== row);
  return cardChecked(update(state, {
    rows: rows.length === 0 ? NO_ROWS : rows,
    // A row added since the last load or save was never saved, so deleting it only undoes its own change.
    deleted: row.saved === null ? state.deleted : state.deleted + 1,
    newRow: state.newRow === row.id ? null : state.newRow,
    listProblem: null,
  }));
}

/** C7 n confirmed: every row back as last saved. The note stays, since it is true again. */
function onDiscard(state: EditorState): EditorState {
  if (!isOpen(state) || changesOf(state) === 0) return state;
  return update(state, { rows: state.saved, deleted: 0, newRow: null, listProblem: null, card: null, goTo: null });
}

/** The field Save moves to for a row's problem: the start when it can't be read, the end for any other time problem, else the words. */
function fieldOf(check: TypedCheck): RowField {
  if (check.time === "unreadable_start") return "start";
  return check.time === null ? "text" : "end";
}

/**
 * Save captions: with a problem left it moves to the first one, top to bottom, and sends nothing;
 * then the whole list is checked; then one save goes out with the whole list in time order, cleaned,
 * and the revision the rows came from.
 */
function onSave(state: EditorState): EditorState {
  if (!isOpen(state) || changesOf(state) === 0) return state;
  // Both before the gate, so each arm runs in a test and the compiler needs no assertion that a row has a cue.
  const clean = state.rows.flatMap((row): Clean[] => (row.check.cue === null ? [] : [{ id: row.id, cue: row.check.cue }]));
  const bad = state.rows.find((row) => row.check.cue === null);
  // A new goTo each time, so pressing Save again on the same problem moves there again.
  if (bad !== undefined) return update(state, { goTo: { row: bad.id, field: fieldOf(bad.check) }, newRow: null });
  // A stable sort: the server sorts the same way, and captions that tie keep the rows' order.
  const ordered = [...clean].sort((a, b) => timeOrder(a.cue, b.cue));
  const cues = ordered.map(({ cue }) => cue);
  const problem = listProblemOf(cues);
  if (problem !== null) return update(state, { listProblem: problem, newRow: null });
  return update(state, {
    phase: "saving",
    request: { id: state.nextRequest, kind: "save", vtt: captionVtt(cues), revision: state.revision },
    nextRequest: state.nextRequest + 1,
    sent: ordered.map(({ id, cue }) => rowOf(id, cue, state.lengthMs, cue)),
    card: null,
    listProblem: null,
    newRow: null,
  });
}

// An own key only, so "constructor" is no kind; a kind the editor doesn't know is a failed save.
const isSaveFailure = (why: unknown): why is SaveFailure =>
  typeof why === "string" && Object.prototype.hasOwnProperty.call(SAVE_CARDS, why);

/** A refused save keeps every row and change, and the note; the card says why. */
function failedSave(state: EditorState, why: unknown): EditorState {
  return update(state, { phase: "editing", request: null, sent: NO_ROWS, card: isSaveFailure(why) ? why : "failed" });
}

function onSaved(state: EditorState, action: ActionOf<"saved">): EditorState {
  if (!saveOut(state, action.request)) return state;
  // Without a revision that reads, the editor could send no safe save after this one; without a time
  // a Date can hold, the saved line could not say when.
  if (!readsAsRevision(action.revision) || !Number.isFinite(action.at) || Math.abs(action.at) > LATEST_DATE_MS) return failedSave(state, "failed");
  return update(state, {
    phase: "editing", rows: state.sent, saved: state.sent, sent: NO_ROWS, deleted: 0, revision: action.revision, request: null,
    note: { kind: "saved", at: action.at }, card: null, listProblem: null, newRow: null, goTo: null,
  });
}

/**
 * The reducer's default: an action no case knows, which only a cast can send (a card button's "close"
 * dispatched as it is), changes nothing. Typed never, so a new action without a case is still a type error.
 */
const unknownAction = (_action: never, state: EditorState): EditorState => state;

/** The editor's next state, for useReducer. A step that changes nothing gives back the very same state. */
export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "loaded":
      return onLoaded(state, action);
    case "loadFailed":
      return loadOut(state, action.request) ? failedLoad(state, action.why) : state;
    case "retryLoad":
      return onRetryLoad(state);
    case "reload":
      return onReload(state);
    case "edit":
      return onEdit(state, action);
    case "settle":
      return onSettle(state, action);
    case "add":
      return onAdd(state, action);
    case "delete":
      return onDelete(state, action);
    case "discard":
      return onDiscard(state);
    case "save":
      return onSave(state);
    case "saved":
      return onSaved(state, action);
    case "saveFailed":
      return saveOut(state, action.request) ? failedSave(state, action.why) : state;
    default:
      return unknownAction(action, state);
  }
}

// A name that isn't text shows as an empty one, so a wrong value from the screen can't take the
// editor down with every unsaved change: the words functions only ever get strings.
const nameOf = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * Each row with its number, whether it shows now (times that read, words, and the playhead inside,
 * as a browser shows a cue), whether it overlaps the row directly above with words in both (a row
 * with none never shows, so it shows at once with nothing), and whether Add made it.
 * entry.row is the state's own row object, so a row that didn't change can be skipped.
 */
function entriesOf(state: EditorState, t: number): readonly RowEntry[] {
  return state.rows.map((row, index, rows) => {
    const { span, words } = row.check;
    const above = index === 0 ? null : rows[index - 1].check;
    return {
      row,
      number: index + 1,
      now: span !== null && words !== "" && showsAt(span, t),
      overlaps: above !== null && above.span !== null && above.words !== "" && span !== null && words !== "" && overlaps(above.span, span),
      isNew: row.id === state.newRow,
    };
  });
}

function listOf(state: EditorState, languageName: string, t: number): ListView {
  if (state.phase === "loading") return { kind: "loading", line: loadingLine(languageName) };
  if (state.phase === "editing" || state.phase === "saving") {
    const rows = entriesOf(state, t);
    // With an overlap two rows show at once, and the list follows the first.
    const first = rows.find(({ now }) => now);
    return { kind: "rows", count: countLine(rows.length), rows, frozen: !isOpen(state), followId: first === undefined ? null : first.row.id };
  }
  return { kind: "card", card: LOAD_CARDS[state.phase] };
}

/** The green line, shown only while nothing is unsaved: true again when a change is undone by hand. */
function noteLine(note: EditorState["note"]): string | null {
  if (note === null) return null;
  return note.kind === "saved" ? savedLine(note.at) : EDITOR_WORDS.reloaded;
}

/** The bar while the rows are open: the counts, or C7 k's line in their place, beside a refusal's card when there is one. */
function editingBar(state: EditorState, n: number): Counts {
  const shared = {
    kind: "counts" as const,
    card: state.card === null ? null : SAVE_CARDS[state.card],
    discardDisabled: n === 0,
    save: { label: EDITOR_WORDS.save, disabled: n === 0, busy: false },
  };
  if (state.listProblem !== null) return { ...shared, problems: [LIST_PROBLEMS[state.listProblem]], changes: null, needFixing: null, note: null };
  // The new row is not counted while its mark lasts: C6 c draws only its green line. A warning never counts.
  const fixing = state.rows.filter((row) => row.check.cue === null && row.id !== state.newRow).length;
  return {
    ...shared,
    problems: NO_LINES,
    changes: n > 0 ? changesLine(n) : null,
    needFixing: fixing > 0 ? fixingLine(fixing) : null,
    note: n === 0 ? noteLine(state.note) : null,
  };
}

function barOf(state: EditorState, n: number): BarView | null {
  switch (state.phase) {
    case "loading":
      return LOADING_BAR;
    case "saving":
      return { ...LOADING_BAR, changes: changesLine(n), save: SAVING };
    case "editing":
      return state.card === "stale" ? { kind: "card", card: SAVE_CARDS.stale } : editingBar(state, n);
    case "failed":
    case "limited":
    case "gone":
      return null;
  }
}

/**
 * What the editor shows for the state, the names and the playhead in seconds (null while it isn't
 * known). The two questions are set when the screen must ask before Close or Discard: leave whenever
 * something is unsaved, a save that is out included, and discard whenever Discard is on.
 */
export function editorView(state: EditorState, names: EditorNames, playhead: number | null): EditorView {
  const languageName = nameOf(names.languageName);
  const t = playheadOf(playhead);
  const n = changesOf(state);
  const open = isOpen(state);
  return {
    subtitle: subtitleOf(languageName, nameOf(names.lessonTitle)),
    add: { label: addLabel(t), disabled: !open || Math.round(t * 1000) >= state.lengthMs },
    list: listOf(state, languageName, t),
    bar: barOf(state, n),
    leaveQuestion: n > 0 ? leaveQuestion(n, languageName) : null,
    discardQuestion: open && n > 0 ? discardQuestion(n, languageName) : null,
  };
}

/**
 * One row's marks and lines, in the order showing now, time, words, warning, new: each approved line
 * where it applies, since no frame draws two on one row. The new row's empty words are no problem
 * yet: the tutor is about to type them.
 */
export function rowView(entry: RowEntry, length: VideoLength): RowView {
  const { check } = entry.row;
  // The length is rowView's own argument: one the editor would refuse to open with reads as unknown,
  // so the line never asks timeText for a time it can't write.
  const lengthKnown = length.lengthKnown === true && readsAsLength(length.lengthMs);
  const timeLine = check.time === null ? null : timeProblemLine(check.time, length.lengthMs, lengthKnown);
  const textLine = check.text === null || entry.isNew ? null : textProblemLine(check.text, check.characters);
  const lines: readonly (RowLine | null)[] = [
    entry.now ? { tone: "now", text: ROW_WORDS.showingNow } : null,
    timeLine === null ? null : { tone: "bad", text: timeLine },
    textLine === null ? null : { tone: "bad", text: textLine },
    entry.overlaps ? { tone: "warn", text: ROW_WORDS.overlaps } : null,
    entry.isNew ? { tone: "new", text: ROW_WORDS.newCaption } : null,
  ];
  return {
    startBad: check.start === null,
    endBad: check.end === null || check.time === "end_first" || check.time === "past_the_end",
    textBad: textLine !== null,
    lines: lines.filter((line): line is RowLine => line !== null),
    playLabel: playLabel(entry.row.start),
    playFrom: check.start,
    deleteLabel: deleteLabel(entry.number),
  };
}
