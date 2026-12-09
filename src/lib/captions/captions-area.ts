// What the tutor's Captions area shows and does, picked from the last status read and the area's
// own state, with no screen (plan task 5.1e; the approved captions mock, frames C1 to C5). Jest
// renders no page, so the rules live here and the screen only draws captionsAreaView's answer. A
// step never calls the server: it hands back the one call to make, and the screen makes it and
// steps again with the answer. Not an effect keyed on the state, which would run again when a
// component mounts again: a save sent twice is two saves. No step changes what it was given.
import { CAPTION_LANGUAGES_MAX, languageChoices, languageName, startLanguage } from "@/lib/captions/caption-languages";
import { CAPTION_NAME_MAX, captionNameLength, captionNameProblem, cleanCaptionName } from "@/lib/captions/caption-name";
import {
  CAPTION_BODY_MAX_BYTES, bodyBytes, captionBody, type RemoveOutcome, type RemoveRefusal, type SaveOutcome, type SaveRefusal,
} from "@/lib/captions/caption-requests";
import {
  CAPTIONS_AREA, CAPTION_FORM, captionCard, captionCountText, captionSizeText, languagesText, nameCountText, nameTooLongText, optionLabel,
  removeQuestion, removedText, replaceHeading, replacesAllText, rowLabels, savedLines, sentenceName, updatedText,
  type CaptionCardKey, type CardAction, type CardTone, type RemoveQuestion,
} from "@/lib/captions/caption-words";

/** One caption file as the lesson's status lists it. */
export type CaptionRow = { readonly language: string; readonly label: string; readonly cueCount: number; readonly updatedAt: string };

/** What a status read says of the lesson's live video. sentAt is when the read was sent. */
export type AreaRead = {
  readonly assetId: string | null;
  readonly captions: readonly CaptionRow[] | null;
  readonly canChangeCaptions: boolean | null;
  readonly captionLengthMs: number | null;
  readonly durationMs: number | null;
  readonly sentAt: number;
};

export type ChosenFile = { readonly name: string; readonly sizeBytes: number; readonly text: string };
export type PickTarget = { readonly mode: "add" } | { readonly mode: "replace"; readonly language: string };

export type AreaEvent =
  | { readonly type: "read"; readonly read: AreaRead }
  | { readonly type: "picked"; readonly target: PickTarget; readonly file: ChosenFile; readonly browserLanguage: string | null }
  | { readonly type: "pick_refused"; readonly target: PickTarget; readonly reason: "too_big" | "unreadable" }
  | { readonly type: "language"; readonly code: string }
  | { readonly type: "name"; readonly value: string }
  | { readonly type: "submit" }
  | { readonly type: "cancel" }
  | { readonly type: "remove"; readonly language: string }
  | { readonly type: "save_answered"; readonly id: number; readonly outcome: SaveOutcome; readonly at: number }
  | { readonly type: "remove_answered"; readonly id: number; readonly outcome: RemoveOutcome; readonly at: number };

/** The one call a step asks the screen to make. A save's body is the string whose bytes were checked. */
export type CaptionCall =
  | { readonly id: number; readonly kind: "save"; readonly language: string; readonly body: string }
  | { readonly id: number; readonly kind: "remove"; readonly language: string };

export type AreaStep = { readonly state: AreaState; readonly call: CaptionCall | null };

/** The last list a read gave, with its lock flag and the length captions are cut at; that length is null while an edit is live. */
type Listed = { readonly rows: readonly CaptionRow[]; readonly canChange: boolean; readonly captionLengthMs: number | null };
/** A row saved or removed by a call's answer, shown until a read sent after the answer lists the captions. */
type Change =
  | { readonly kind: "saved"; readonly row: CaptionRow; readonly at: number }
  | { readonly kind: "removed"; readonly language: string; readonly at: number };
/**
 * An Add form's fields. browserCode is what the browser's language gave, for the hint. sentFor is
 * the language this form's own save last went out for: a save the time limit gave up on may still
 * have been saved, so that language stays chosen even once a read lists it, and Try again
 * overwrites the tutor's own file on purpose. Choosing another language forgets it, and so does an
 * answer that says the save wrote nothing: the form then claims no row, like one that never sent.
 */
type AddFields = {
  readonly mode: "add"; readonly language: string | null; readonly browserCode: string | null; readonly name: string; readonly nameTouched: boolean;
  readonly sentFor: string | null;
};
/** A Replace form's fields: the row's language, and its name and count as they were when the form opened. */
type ReplaceFields = { readonly mode: "replace"; readonly language: string; readonly rowName: string; readonly cueCount: number; readonly name: string };
type Fields = AddFields | ReplaceFields;
type Form = { readonly fields: Fields; readonly file: ChosenFile; readonly nameAsked: boolean; readonly nameRefused: boolean; readonly focus: number };
type Notice =
  | { readonly kind: "card"; readonly card: CaptionCardKey; readonly target: PickTarget | null; readonly again: Fields | null }
  | { readonly kind: "saved"; readonly name: string; readonly cueCount: number; readonly afterEnd: number; readonly noLength: number }
  | { readonly kind: "removed"; readonly name: string };
type Out =
  | { readonly id: number; readonly kind: "save"; readonly language: string }
  | { readonly id: number; readonly kind: "remove"; readonly language: string; readonly name: string };

export type AreaState = {
  readonly assetId: string | null;
  readonly listed: Listed | null;
  readonly durationMs: number | null;
  readonly sentAt: number | null;
  readonly changes: readonly Change[];
  readonly form: Form | null;
  readonly notice: Notice | null;
  readonly out: Out | null;
  readonly nextId: number;
};

export type CardView = {
  readonly tone: CardTone; readonly lock: boolean; readonly lines: readonly string[];
  readonly actions: readonly CardAction[]; readonly target: PickTarget | null;
};
export type NoticeView =
  | { readonly kind: "card"; readonly card: CardView }
  | { readonly kind: "saved"; readonly lines: readonly string[] }
  | { readonly kind: "removed"; readonly line: string };
export type RowView = {
  readonly language: string;
  /** The name learners see, drawn bold. */
  readonly name: string;
  readonly count: string;
  readonly updated: string | null;
  readonly labels: { readonly edit: string; readonly replace: string; readonly remove: string };
  /** The Edit button's word and its accessible name, for the caption editor's entry (5.2c); null on a locked row. */
  readonly edit: { readonly label: string; readonly name: string } | null;
  /** C5 a's question for this row, ready for the confirm box. */
  readonly question: RemoveQuestion;
};
export type LanguageOption = { readonly code: string; readonly label: string; readonly disabled: boolean };
export type FormView = {
  readonly mode: "add" | "replace";
  readonly heading: string;
  readonly target: PickTarget;
  readonly fileName: string;
  readonly sizeText: string;
  readonly sending: boolean;
  readonly fileHint: string | null;
  readonly language:
    | { readonly kind: "choice"; readonly value: string; readonly options: readonly LanguageOption[]; readonly hint: string | null }
    | { readonly kind: "fixed"; readonly name: string; readonly code: string };
  readonly name: {
    readonly value: string; readonly count: string | null; readonly over: boolean; readonly error: string | null;
    readonly hint: string | null; readonly focus: number;
  };
  readonly note: string | null;
  readonly submit: { readonly label: string; readonly disabled: boolean };
  readonly status: string | null;
};
export type AreaView =
  | { readonly kind: "none" }
  | { readonly kind: "empty"; readonly card: CardView | null; readonly busy: boolean }
  | { readonly kind: "list"; readonly notice: NoticeView | null; readonly rows: readonly RowView[]; readonly canAdd: boolean; readonly countLine: string; readonly busy: boolean }
  | { readonly kind: "locked"; readonly rows: readonly RowView[] }
  | { readonly kind: "form"; readonly card: CardView | null; readonly form: FormView };

const EMPTY: AreaState = Object.freeze({
  assetId: null, listed: null, durationMs: null, sentAt: null, changes: Object.freeze([]), form: null, notice: null, out: null, nextId: 1,
});
const NONE: AreaView = Object.freeze({ kind: "none" });
const ADD: PickTarget = Object.freeze({ mode: "add" });

/** The area before any read: nothing listed, nothing open, nothing out. */
export function emptyCaptionsArea(): AreaState {
  return EMPTY;
}

const languageOf = (change: Change): string => (change.kind === "saved" ? change.row.language : change.language);

/** The changes without any for the language: one change a language, so a newer answer takes an older one's place. */
const withoutChange = (changes: readonly Change[], language: string): readonly Change[] => changes.filter((change) => languageOf(change) !== language);

/**
 * The listed rows with each answered change applied. A saved row takes its language's place: it
 * goes before the first other row whose code is greater, by plain comparison, or last. Nothing is
 * sorted, so the other rows keep the server's order. A removed row goes.
 */
function shownRows(listed: Listed, changes: readonly Change[]): readonly CaptionRow[] {
  return changes.reduce<readonly CaptionRow[]>((rows, change) => {
    const others = rows.filter((row) => row.language !== languageOf(change));
    if (change.kind === "removed") return others;
    const at = others.findIndex((row) => row.language > change.row.language);
    return at === -1 ? [...others, change.row] : [...others.slice(0, at), change.row, ...others.slice(at)];
  }, listed.rows);
}

/**
 * The shown rows when the area may act, else null: there is a list, this person may change it, the
 * video takes captions (no edit is live) and no call is out. The lock flag only hides buttons;
 * the server refuses either way.
 */
function actable(state: AreaState): readonly CaptionRow[] | null {
  const { listed } = state;
  if (listed === null || !listed.canChange || listed.captionLengthMs === null || state.out !== null) return null;
  return shownRows(listed, state.changes);
}

const targetOf = (fields: Fields): PickTarget => (fields.mode === "add" ? ADD : { mode: "replace", language: fields.language });
const sameTarget = (one: PickTarget, other: PickTarget): boolean =>
  one.mode === "add" ? other.mode === "add" : other.mode === "replace" && other.language === one.language;

/**
 * The language a form would send for. An Add form's choice is dropped once a row has it, since
 * another tab added it and the route can't tell an add from a replace: sending would overwrite
 * that file with no line like Replace's. Its own save's language (sentFor) stays.
 */
function chosenLanguage(fields: Fields, rows: readonly CaptionRow[]): string | null {
  if (fields.mode === "replace") return fields.language;
  const { language, sentFor } = fields;
  const taken = language !== sentFor && rows.some((row) => row.language === language);
  return taken ? null : language;
}

/** The fields to open a form with for the target: the open form's own, else those a card kept for the next file, else null. */
function keptFields(state: AreaState, target: PickTarget): Fields | null {
  const { form, notice } = state;
  if (form !== null && sameTarget(targetOf(form.fields), target)) return form.fields;
  const again = notice !== null && notice.kind === "card" ? notice.again : null;
  return again !== null && sameTarget(targetOf(again), target) ? again : null;
}

/** New fields for the target, or null for a Replace whose row isn't there. An Add starts on the browser's language, named after it. */
function newFields(target: PickTarget, rows: readonly CaptionRow[], browserLanguage: string | null): Fields | null {
  if (target.mode === "add") {
    const code = startLanguage(browserLanguage, rows.map((row) => row.language));
    const name = (code === null ? null : languageName(code)) ?? "";
    return { mode: "add", language: code, browserCode: code, name, nameTouched: false, sentFor: null };
  }
  const row = rows.find((one) => one.language === target.language);
  if (row === undefined) return null;
  return { mode: "replace", language: row.language, rowName: sentenceName(row.language, row.label), cueCount: row.cueCount, name: row.label };
}

const cardNotice = (card: CaptionCardKey, target: PickTarget | null = null, again: Fields | null = null): Notice => ({ kind: "card", card, target, again });

/**
 * Where an answer leaves the form (the mock's note on C4): "name" shows C2 e's line and no card;
 * "retry" is card m above the form, with the form's target for its buttons; stays is a card above
 * the form; again is a card where the form stood, keeping its fields for the next file; closes is
 * a card with the form gone for good.
 */
type Place = "name" | "retry" | { readonly stays: CaptionCardKey } | { readonly again: CaptionCardKey } | { readonly closes: CaptionCardKey };

// A record over every reason, so the compiler insists that each is placed.
const SAVE_PLACES: Readonly<Record<SaveRefusal, Place>> = {
  caption_bad_name: "name",
  // Only the caption editor sends a revision, so stale can't come here; if it ever did, it would show card m, as a save that failed does.
  stale: "retry",
  signed_out: { stays: "signed_out" },
  caption_no_cues: { again: "caption_no_cues" },
  caption_not_utf8: { again: "caption_not_utf8" },
  caption_too_large: { again: "caption_too_large" },
  file_too_big: { again: "file_too_big" },
  caption_too_many_cues: { again: "caption_too_many_cues" },
  caption_long_text: { again: "caption_long_text" },
  caption_none_inside: { again: "caption_none_inside" },
  caption_too_many_languages: { closes: "caption_too_many_languages" },
  captions_off: { closes: "captions_off" },
  caption_not_uploader: { closes: "caption_not_uploader" },
  lesson_gone: { closes: "lesson_gone" },
  wrong_state: { closes: "wrong_state" },
  // An edit went live in between: card k is the stopgap until that state has a frame.
  caption_edited_video: { closes: "wrong_state" },
};

// A refused Remove's card; null for a video that changed, which the next status read shows as it is.
const REMOVE_CARDS: Readonly<Record<RemoveRefusal, CaptionCardKey | null>> = {
  signed_out: "remove_signed_out",
  caption_not_uploader: "remove_not_uploader",
  lesson_gone: "remove_lesson_gone",
  captions_off: "remove_off",
  wrong_state: null,
};

/** The form once an answer has said that its save wrote nothing: it no longer claims a row in its language. */
const unclaimed = (form: Form): Form => (form.fields.mode === "add" ? { ...form, fields: { ...form.fields, sentFor: null } } : form);

/** The state with the form placed. The form given is the one kept or closed, which an answer may have changed first: the state's own is never kept. */
function placed(state: AreaState, form: Form, place: Place): AreaState {
  if (place === "name") return { ...state, form: { ...form, nameRefused: true, focus: form.focus + 1 } };
  if (place === "retry") return { ...state, form, notice: cardNotice("failed", targetOf(form.fields)) };
  if ("stays" in place) return { ...state, form, notice: cardNotice(place.stays) };
  if ("again" in place) return { ...state, form: null, notice: cardNotice(place.again, targetOf(form.fields), form.fields) };
  return { ...state, form: null, notice: cardNotice(place.closes) };
}

const listedOf = (rows: readonly CaptionRow[], read: AreaRead): Listed =>
  // A list that comes without the flag is locked: the browser fails closed.
  ({ rows, canChange: read.canChangeCaptions === true, captionLengthMs: read.captionLengthMs });

/**
 * A status read. Captions stay with their video, so another video, or none, starts afresh. A read
 * no newer than the last one applied changes nothing. A read that can't list the captions keeps
 * the last list. A read that lists them drops each answered change it was sent after: strictly
 * after, since a read sent in the answer's own millisecond may have left before the server committed.
 */
function afterRead(state: AreaState, read: AreaRead): AreaState {
  const { assetId, captions, durationMs, sentAt } = read;
  if (assetId === null) return state.assetId === null ? state : { ...EMPTY, nextId: state.nextId };
  const listed = captions === null ? null : listedOf(captions, read);
  if (assetId !== state.assetId) return { ...EMPTY, nextId: state.nextId, assetId, durationMs, sentAt, listed };
  if (state.sentAt !== null && sentAt <= state.sentAt) return state;
  if (listed === null) return { ...state, durationMs, sentAt };
  return { ...state, durationMs, sentAt, listed, changes: state.changes.filter((change) => change.at >= sentAt) };
}

/** A chosen file opens the form, or swaps the open form's file. Any notice goes. */
function afterPick(state: AreaState, { target, file, browserLanguage }: Extract<AreaEvent, { readonly type: "picked" }>): AreaState {
  const rows = actable(state);
  if (rows === null) return state;
  const kept = keptFields(state, target);
  // A row the kept form would save over takes none of the ten places: it is that form's own file,
  // saved again, and the server too counts only the other languages.
  const held = kept === null ? null : chosenLanguage(kept, rows);
  if (target.mode === "add" && rows.filter((row) => row.language !== held).length >= CAPTION_LANGUAGES_MAX) return state;
  const fields = kept ?? newFields(target, rows, browserLanguage);
  if (fields === null) return state;
  // Choose another file on the open form keeps the whole form, its line under the name included.
  const open = state.form !== null && sameTarget(targetOf(state.form.fields), target) ? state.form : null;
  return { ...state, form: open === null ? { fields, file, nameAsked: false, nameRefused: false, focus: 0 } : { ...open, file }, notice: null };
}

/** A file refused as it was chosen: its card where the form stood. An unreadable file shows C4 a until its own frame is drawn. */
function afterRefusedPick(state: AreaState, { target, reason }: Extract<AreaEvent, { readonly type: "pick_refused" }>): AreaState {
  if (actable(state) === null) return state;
  return { ...state, form: null, notice: cardNotice(reason === "too_big" ? "file_too_big" : "caption_no_cues", target, keptFields(state, target)) };
}

/** Another language in the Add form's field. The name follows it until the tutor has typed one. */
function withLanguage(state: AreaState, code: string): AreaState {
  const { form, listed } = state;
  // A form is only ever open over a list, so the list is there.
  if (form === null || listed === null || state.out !== null) return state;
  const { fields } = form;
  const listName = languageName(code);
  if (fields.mode !== "add" || listName === null || code === fields.language) return state;
  if (shownRows(listed, state.changes).some((row) => row.language === code)) return state;
  const name = fields.nameTouched ? fields.name : listName;
  return { ...state, form: { ...form, fields: { ...fields, language: code, name, sentFor: null }, nameRefused: form.nameRefused && name === fields.name } };
}

/** The name as typed. The server's own refusal of the last name goes with it. */
function withName(state: AreaState, value: string): AreaState {
  const { form } = state;
  if (form === null || state.out !== null) return state;
  const { fields } = form;
  const typed: Fields = fields.mode === "add" ? { ...fields, name: value, nameTouched: true } : { ...fields, name: value };
  return { ...state, form: { ...form, fields: typed, nameRefused: false } };
}

const cancelled = (state: AreaState): AreaState => (state.form === null || state.out !== null ? state : { ...state, form: null, notice: null });

/**
 * Upload captions, Replace captions, or card m's Try again. A name that can't be used sends
 * nothing and asks for the field. The 2 MB check is made on the very string that would be sent,
 * its JSON included, before anything is sent.
 */
function submitted(state: AreaState): AreaStep {
  const { form } = state;
  const rows = actable(state);
  const language = form === null || rows === null ? null : chosenLanguage(form.fields, rows);
  if (form === null || language === null) return { state, call: null };
  const { fields } = form;
  if (captionNameProblem(fields.name) !== null) return { state: { ...state, form: { ...form, nameAsked: true, focus: form.focus + 1 } }, call: null };
  const body = captionBody(cleanCaptionName(fields.name), form.file.text);
  if (bodyBytes(body) > CAPTION_BODY_MAX_BYTES) return { state: placed(state, form, { again: "file_too_big" }), call: null };
  const id = state.nextId;
  const sent: Form = { ...form, fields: fields.mode === "add" ? { ...fields, sentFor: language } : fields };
  return { state: { ...state, form: sent, notice: null, out: { id, kind: "save", language }, nextId: id + 1 }, call: { id, kind: "save", language, body } };
}

/** Remove captions, once the tutor has said yes: the DELETE goes at once, since captions save on their own. */
function removeAsked(state: AreaState, language: string): AreaStep {
  const rows = state.form === null ? actable(state) : null;
  const row = rows === null ? undefined : rows.find((one) => one.language === language);
  if (row === undefined) return { state, call: null };
  const id = state.nextId;
  const out: Out = { id, kind: "remove", language: row.language, name: sentenceName(row.language, row.label) };
  return { state: { ...state, notice: null, out, nextId: id + 1 }, call: { id, kind: "remove", language: row.language } };
}

/** A save's answer. One for a call that is no longer out changes nothing. */
function afterSave(state: AreaState, { id, outcome, at }: Extract<AreaEvent, { readonly type: "save_answered" }>): AreaState {
  const { out, form } = state;
  if (out === null || out.kind !== "save" || out.id !== id) return state;
  const cleared: AreaState = { ...state, out: null };
  // A save is out only while its form is open: every event that would close the form is ignored
  // while a call is out, and another video clears the call with the form. Were the form ever
  // gone, the answer would only clear the call.
  if (form === null) return cleared;
  switch (outcome.kind) {
    case "saved": {
      // The 200 carries no time, so the row's "Updated" is the browser's clock at the answer.
      const row: CaptionRow = { language: out.language, label: outcome.label, cueCount: outcome.cueCount, updatedAt: new Date(at).toISOString() };
      const name = sentenceName(out.language, outcome.label);
      return {
        ...cleared, form: null, changes: [...withoutChange(state.changes, out.language), { kind: "saved", row, at }],
        notice: { kind: "saved", name, cueCount: outcome.cueCount, afterEnd: outcome.leftOutAfterEnd, noLength: outcome.leftOutNoLength },
      };
    }
    case "aborted":
      return cleared;
    // The limit and every refusal say this save wrote nothing: the route answers each before it
    // stores the file, or once it has taken the file off again. So the form gives up its claim to
    // a row in that language. A lost answer says nothing either way, and keeps it.
    case "limited":
      return placed(cleared, unclaimed(form), { stays: "limited" });
    case "failed":
      return placed(cleared, form, "retry");
    case "refused":
      return placed(cleared, unclaimed(form), SAVE_PLACES[outcome.reason]);
  }
}

/** A removal's answer. The row goes from the answer; a refusal shows its card above the list. */
function afterRemoval(state: AreaState, { id, outcome, at }: Extract<AreaEvent, { readonly type: "remove_answered" }>): AreaState {
  const { out } = state;
  if (out === null || out.kind !== "remove" || out.id !== id) return state;
  const cleared: AreaState = { ...state, out: null };
  switch (outcome.kind) {
    case "removed":
      return {
        ...cleared, changes: [...withoutChange(state.changes, out.language), { kind: "removed", language: out.language, at }],
        notice: { kind: "removed", name: out.name },
      };
    case "aborted":
      return cleared;
    case "limited":
      return { ...cleared, notice: cardNotice("limited") };
    case "failed":
      return { ...cleared, notice: cardNotice("remove_failed") };
    case "refused": {
      const card = REMOVE_CARDS[outcome.reason];
      return card === null ? cleared : { ...cleared, notice: cardNotice(card) };
    }
  }
}

function changed(state: AreaState, event: Exclude<AreaEvent, { readonly type: "submit" | "remove" }>): AreaState {
  switch (event.type) {
    case "read":
      return afterRead(state, event.read);
    case "picked":
      return afterPick(state, event);
    case "pick_refused":
      return afterRefusedPick(state, event);
    case "language":
      return withLanguage(state, event.code);
    case "name":
      return withName(state, event.value);
    case "cancel":
      return cancelled(state);
    case "save_answered":
      return afterSave(state, event);
    case "remove_answered":
      return afterRemoval(state, event);
  }
}

/**
 * The next state for an event and, when the event starts one, the one call to make. An event that
 * changes nothing hands back the very state it was given, so the screen may step with the current
 * read on every render. Only submit and remove ever hand back a call, and only one call is out at
 * a time: each has an id, and an answer whose id is not the one that is out changes nothing.
 */
export function stepCaptionsArea(state: AreaState, event: AreaEvent): AreaStep {
  if (event.type === "submit") return submitted(state);
  if (event.type === "remove") return removeAsked(state, event.language);
  return { state: changed(state, event), call: null };
}

function noticeView(notice: Notice | null, durationMs: number | null, mode: "add" | "replace"): NoticeView | null {
  if (notice === null) return null;
  if (notice.kind === "saved") return { kind: "saved", lines: savedLines(notice.name, notice.cueCount, notice.afterEnd, notice.noLength) };
  if (notice.kind === "removed") return { kind: "removed", line: removedText(notice.name) };
  return { kind: "card", card: { ...captionCard(notice.card, { durationMs, mode }), target: notice.target } };
}

function rowView(row: CaptionRow, now: number, locked: boolean): RowView {
  // The bold name is the one learners see; sentences and labels name the language by the list's name.
  const sentence = sentenceName(row.language, row.label);
  const labels = rowLabels(sentence);
  return {
    language: row.language, name: row.label, count: captionCountText(row.cueCount), updated: updatedText(row.updatedAt, now), labels,
    edit: locked ? null : { label: CAPTIONS_AREA.edit, name: labels.edit }, question: removeQuestion(sentence),
  };
}

/** What differs between the Add form (C2 a) and the Replace form (C2 d). */
type FormParts = Pick<FormView, "heading" | "fileHint" | "language" | "note" | "submit"> & { readonly nameHint: string | null };

function addParts(fields: AddFields, rows: readonly CaptionRow[], sending: boolean): FormParts {
  const value = chosenLanguage(fields, rows) ?? "";
  // The form's own save's language is not another row's: it stays offered, not marked added.
  const taken = rows.map((row) => row.language).filter((code) => code !== fields.sentFor);
  const options = languageChoices(taken).map(({ code, name, added }) => ({ code, label: optionLabel(name, code, added), disabled: added }));
  // The hint is true only while the field holds what the browser's language gave.
  const hint = !sending && value === fields.browserCode ? CAPTION_FORM.languageHint : null;
  return {
    heading: CAPTION_FORM.add, fileHint: sending ? null : CAPTION_FORM.fileHint, language: { kind: "choice", value, options, hint },
    nameHint: sending ? null : CAPTION_FORM.nameHint, note: null, submit: { label: CAPTION_FORM.upload, disabled: value === "" },
  };
}

function replaceParts(fields: ReplaceFields, sending: boolean): FormParts {
  return {
    heading: replaceHeading(fields.rowName), fileHint: null, language: { kind: "fixed", name: fields.rowName, code: fields.language },
    nameHint: null, note: sending ? null : replacesAllText(fields.cueCount, fields.rowName), submit: { label: CAPTION_FORM.replace, disabled: false },
  };
}

/** C2 e's line: the server's own refusal until the name changes; else, once a press has asked for the field, what is wrong with the name. */
function nameError({ fields, nameAsked, nameRefused }: Form, length: number): string | null {
  if (nameRefused) return CAPTION_FORM.nameEmpty;
  const problem = nameAsked ? captionNameProblem(fields.name) : null;
  if (problem === "empty") return CAPTION_FORM.nameEmpty;
  return problem === "too_long" ? nameTooLongText(length) : null;
}

/** The form, and while its save is out the same form waiting (C2 c): fields off, no hints, no count. */
function formView(form: Form, rows: readonly CaptionRow[], sending: boolean): FormView {
  const { fields, file } = form;
  const parts = fields.mode === "add" ? addParts(fields, rows, sending) : replaceParts(fields, sending);
  const length = captionNameLength(fields.name);
  return {
    mode: fields.mode, heading: parts.heading, target: targetOf(fields), fileName: file.name, sizeText: captionSizeText(file.sizeBytes), sending,
    fileHint: parts.fileHint, language: parts.language,
    name: {
      value: fields.name, count: sending ? null : nameCountText(length), over: length > CAPTION_NAME_MAX, error: nameError(form, length),
      hint: parts.nameHint, focus: form.focus,
    },
    note: parts.note,
    submit: sending ? { label: CAPTION_FORM.uploading, disabled: true } : parts.submit,
    status: sending ? CAPTION_FORM.checking : null,
  };
}

/**
 * What the area shows, top to bottom: at most one notice, then one body. Nothing before a read
 * lists captions, for a video whose edit is live (a list with no caption length), or for a
 * co-tutor when there are no rows; a co-tutor otherwise sees the rows alone, with no card and no
 * form. An open form stands in the list's place. A card of C4 a to f, with the form gone, has the
 * list under it, so a tutor with no better file at hand still sees the rows. A saved or removed
 * note is not drawn over the empty area.
 */
export function captionsAreaView(state: AreaState, now: number): AreaView {
  const { listed, form, out } = state;
  if (listed === null || listed.captionLengthMs === null) return NONE;
  const rows = shownRows(listed, state.changes);
  if (!listed.canChange) return rows.length === 0 ? NONE : { kind: "locked", rows: rows.map((row) => rowView(row, now, true)) };
  const notice = noticeView(state.notice, state.durationMs, form === null ? "add" : form.fields.mode);
  const card = notice !== null && notice.kind === "card" ? notice.card : null;
  if (form !== null) return { kind: "form", card, form: formView(form, rows, out !== null && out.kind === "save") };
  const busy = out !== null;
  if (rows.length === 0) return { kind: "empty", card, busy };
  const canAdd = rows.length < CAPTION_LANGUAGES_MAX;
  const countLine = canAdd ? languagesText(rows.length) : CAPTIONS_AREA.full;
  return { kind: "list", notice, rows: rows.map((row) => rowView(row, now, false)), canAdd, countLine, busy };
}

/** The part of a File this reads. */
export type FileLike = { readonly name: string; readonly size: number; text(): Promise<string> };
export type ChosenRead = { readonly ok: true; readonly file: ChosenFile } | { readonly ok: false; readonly reason: "too_big" | "unreadable" };

const TOO_BIG: ChosenRead = Object.freeze({ ok: false, reason: "too_big" });
const UNREADABLE: ChosenRead = Object.freeze({ ok: false, reason: "unreadable" });

/**
 * Reads a chosen file as text. Never throws. A file whose own size is over the body's cap is not
 * read at all: its body would be larger than the file, since decoding never shrinks the bytes and
 * the JSON only adds, so this is the same 2 MB check made before the read, and a huge file picked
 * by mistake never freezes the tab. A file the browser can't read (moved or locked after the
 * pick) is unreadable.
 */
export async function readChosenFile(file: FileLike): Promise<ChosenRead> {
  if (file.size > CAPTION_BODY_MAX_BYTES) return TOO_BIG;
  try {
    const text: unknown = await file.text();
    return typeof text === "string" ? { ok: true, file: { name: file.name, sizeBytes: file.size, text } } : UNREADABLE;
  } catch {
    return UNREADABLE;
  }
}
