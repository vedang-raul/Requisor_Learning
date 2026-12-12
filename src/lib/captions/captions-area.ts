// What the tutor's Captions area does, step by step from the last status read and the area's own
// state, with no screen (plan task 5.1e; the approved captions mock, frames C1 to C5). Jest renders
// no page, so the rules live here, captions-area-view.ts turns their state into what shows, and the
// screen only draws that answer. A step never calls the server: it hands back the one call to make,
// and the screen makes it and steps again with the answer. Not an effect keyed on the state, which
// would run again when a component mounts again: a save sent twice is two saves. No step changes
// what it was given. 5.3d: the automatic captions' states, Try again, an edited video's list, and
// waiting while a new version is made (the automatic-captions mock, frames A1 to A9). The view moved
// to its own file in 5.3d-f, under the 800-line cap: this file exports the reads of its state that
// the view shares, and never imports the view, so the two make no cycle. Board row FB-LANGS (task D3)
// adds the caption languages: a tick, an untick, Try again and Translate again, and their answers,
// stepped by stepCaptionLanguages. Their rules are captions-area-languages.ts's, pure and on plain
// data; this file keeps the state, and only it imports the other.
import { CAPTION_LANGUAGES_MAX, languageName, startLanguage } from "@/lib/captions/caption-languages";
import { captionNameProblem, cleanCaptionName } from "@/lib/captions/caption-name";
import {
  CAPTION_BODY_MAX_BYTES, bodyBytes, captionBody,
  type AutoCaptionsOutcome, type AutoCaptionsRefusal, type RemoveOutcome, type RemoveRefusal, type SaveOutcome, type SaveRefusal,
} from "@/lib/captions/caption-requests";
import { sentenceName, type CaptionCardKey } from "@/lib/captions/caption-words";
import {
  arrivedCueCount, readsTranslating, settingsPlace, shownLanguagesOf, tickedWith, translatePlace, translatePress, untickPress,
  type LanguageAnswer, type PendingTicks, type SettingsOutcome, type TranslateButton, type TranslateOutcome,
} from "@/lib/captions/captions-area-languages";
import type { AutoLanguage } from "@/lib/media/auto-languages";
import type { AutoCaptions, CaptionLanguages, CaptionSource, CaptionTranslation } from "@/lib/uploads/types";

/**
 * One caption file as the lesson's status lists it. source marks an automatic row and words Remove's question. From FB-LANGS
 * a translated file has its mark, and a listed row its revision, which Translate again sends; a row a save's answer gives has
 * neither, being the tutor's own.
 */
export type CaptionRow = {
  readonly language: string; readonly label: string; readonly cueCount: number; readonly updatedAt: string; readonly source: CaptionSource;
  readonly revision?: string; readonly translation?: CaptionTranslation;
};

/**
 * What a status read says of the lesson's live video. sentAt is when the read was sent. While a new version is being made
 * (uploads-store.ts) the area waits until it is live (the 5.R review's ruling), so no change races the switch to it.
 */
export type AreaRead = {
  readonly assetId: string | null;
  readonly captions: readonly CaptionRow[] | null;
  readonly canChangeCaptions: boolean | null;
  readonly autoCaptions: AutoCaptions | null;
  readonly captionLengthMs: number | null;
  readonly durationMs: number | null;
  readonly versionBeingMade: boolean;
  readonly sentAt: number;
  /** The caption languages, only while translation is on (FB-LANGS). Left out, the area is today's. */
  readonly captionLanguages?: CaptionLanguages;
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
  | { readonly type: "remove_answered"; readonly id: number; readonly outcome: RemoveOutcome; readonly at: number }
  | { readonly type: "try_again" }
  | { readonly type: "try_again_answered"; readonly id: number; readonly outcome: AutoCaptionsOutcome; readonly at: number };

/** The one call a step asks the screen to make. A save's body is the string whose bytes were checked. auto is Try again's POST. */
export type CaptionCall =
  | { readonly id: number; readonly kind: "save"; readonly language: string; readonly body: string }
  | { readonly id: number; readonly kind: "remove"; readonly language: string }
  | { readonly id: number; readonly kind: "auto" };

export type AreaStep = { readonly state: AreaState; readonly call: CaptionCall | null };

/**
 * The caption languages' events (FB-LANGS, task D3): a tick or an untick of a language's box, a press of L5 a's Try again or a
 * row's Translate again, and the answers to the two calls they make. Their own union, stepped by stepCaptionLanguages, so the
 * screen that makes the three calls above compiles as it is until it makes these too (task D6). An untick that removes
 * captions, and a Translate again on a translation the tutor saved, come after their questions (L3 b, L4 c).
 */
export type LanguageEvent =
  | { readonly type: "tick"; readonly language: string }
  | { readonly type: "untick"; readonly language: string }
  | { readonly type: "translate"; readonly language: string; readonly button: TranslateButton }
  | { readonly type: "settings_answered"; readonly id: number; readonly outcome: SettingsOutcome; readonly at: number }
  | { readonly type: "translate_answered"; readonly id: number; readonly outcome: TranslateOutcome; readonly at: number };

/** The settings change's PUT of exactly { spokenLanguage, languages }, and the translate POST, of {} where revision is null. */
export type LanguageCall =
  | { readonly id: number; readonly kind: "settings"; readonly spokenLanguage: AutoLanguage; readonly languages: readonly AutoLanguage[] }
  | { readonly id: number; readonly kind: "translate"; readonly language: string; readonly revision: string | null };

/** A languages' step: an untick that removes captions hands back the area's own remove call. */
export type LanguageStep = { readonly state: AreaState; readonly call: CaptionCall | LanguageCall | null };

/**
 * The last list a read gave, with its lock flag, the length captions are cut at (null while an edit is live), the same read's
 * automatic captions, and its caption languages when it had them (FB-LANGS).
 */
type Listed = {
  readonly rows: readonly CaptionRow[]; readonly canChange: boolean; readonly captionLengthMs: number | null; readonly autoCaptions: AutoCaptions | null;
  readonly captionLanguages?: CaptionLanguages;
};
/**
 * Try again's answer, shown in place of the list's automatic captions until a read sent after it lists the captions: started is
 * the job being made, a refusal the failed job with no button. noTries: the caps refused it, so the card says no try is left (A3 c).
 */
type AutoOverride = { readonly autoCaptions: AutoCaptions; readonly at: number; readonly noTries: boolean };
export type ShownAuto = Omit<AutoOverride, "at">;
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
export type AddFields = {
  readonly mode: "add"; readonly language: string | null; readonly browserCode: string | null; readonly name: string; readonly nameTouched: boolean;
  readonly sentFor: string | null;
};
/** A Replace form's fields: the row's language, and its name and count as they were when the form opened. */
export type ReplaceFields = { readonly mode: "replace"; readonly language: string; readonly rowName: string; readonly cueCount: number; readonly name: string };
type Fields = AddFields | ReplaceFields;
export type Form = { readonly fields: Fields; readonly file: ChosenFile; readonly nameAsked: boolean; readonly nameRefused: boolean; readonly focus: number };
/**
 * instead: the file was saved in the language being made, or being translated (FB-LANGS, U11 a), so it is used in place of the
 * automatic captions (A5 a). made is the result note (A2 a), and translated its caption languages' twin (L3 a). A card a
 * settings change brings stands under the settings (FB-LANGS, design 3.7): under says so, and the area's other cards have
 * no such key.
 */
export type Notice =
  | { readonly kind: "card"; readonly card: CaptionCardKey; readonly target: PickTarget | null; readonly again: Fields | null; readonly under?: "settings" }
  | { readonly kind: "saved"; readonly name: string; readonly cueCount: number; readonly afterEnd: number; readonly noLength: number; readonly instead: boolean }
  | { readonly kind: "removed"; readonly name: string }
  | { readonly kind: "made"; readonly cueCount: number }
  | { readonly kind: "translated"; readonly cueCount: number };
type Out =
  | { readonly id: number; readonly kind: "save"; readonly language: string }
  | { readonly id: number; readonly kind: "remove"; readonly language: string; readonly name: string }
  | { readonly id: number; readonly kind: "auto" }
  | { readonly id: number; readonly kind: "settings"; readonly ticked: readonly AutoLanguage[] }
  | { readonly id: number; readonly kind: "translate"; readonly language: string; readonly button: TranslateButton };

export type AreaState = {
  readonly assetId: string | null;
  readonly listed: Listed | null;
  readonly durationMs: number | null;
  readonly sentAt: number | null;
  readonly changes: readonly Change[];
  readonly form: Form | null;
  readonly notice: Notice | null;
  readonly out: Out | null;
  readonly auto: AutoOverride | null;
  readonly versionBeingMade: boolean;
  readonly nextId: number;
  /**
   * The caption languages' answers (FB-LANGS), each shown until a read sent after it lists the captions, in the order they
   * came. Left out while there are none, so an area that never had one is as it was.
   */
  readonly answers?: readonly LanguageAnswer[];
};

const EMPTY: AreaState = Object.freeze({
  assetId: null, listed: null, durationMs: null, sentAt: null, changes: Object.freeze([]), form: null, notice: null, out: null, auto: null,
  versionBeingMade: false, nextId: 1,
});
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
export function shownRows(listed: Listed, changes: readonly Change[]): readonly CaptionRow[] {
  return changes.reduce<readonly CaptionRow[]>((rows, change) => {
    const others = rows.filter((row) => row.language !== languageOf(change));
    if (change.kind === "removed") return others;
    const at = others.findIndex((row) => row.language > change.row.language);
    return at === -1 ? [...others, change.row] : [...others.slice(0, at), change.row, ...others.slice(at)];
  }, listed.rows);
}

export const hasLanguage = (rows: readonly CaptionRow[], language: string): boolean => rows.some((row) => row.language === language);
export const isEdited = (listed: Listed): boolean => listed.captionLengthMs === null;

/**
 * The shown rows when this person may press anything, else null: there is a list, they may change it, no call is out and no new
 * version is being made. The lock flag only hides buttons; the server refuses either way.
 */
function changeable(state: AreaState): readonly CaptionRow[] | null {
  const { listed } = state;
  if (listed === null || !listed.canChange || state.out !== null || state.versionBeingMade) return null;
  return shownRows(listed, state.changes);
}

/** The shown rows when a file may go out: changeable, and the video takes captions (no edit is live). */
function actable(state: AreaState): readonly CaptionRow[] | null {
  return state.listed !== null && isEdited(state.listed) ? null : changeable(state);
}

/**
 * The shown rows when a row's Remove or the failed card's Try again may be pressed: changeable, with no form drawn over the list.
 * An edited video draws no form: one kept from before the edit went live sends nothing (submitted asks actable) and blocks nothing.
 */
function pressable(state: AreaState): readonly CaptionRow[] | null {
  const rows = changeable(state);
  if (rows === null || state.listed === null) return null;
  return state.form === null || isEdited(state.listed) ? rows : null;
}

/** The automatic captions the area shows: Try again's answer while it stands, else the list's. A read's failed job with no try left says so. */
export function shownAuto({ auto, listed }: AreaState): ShownAuto | null {
  if (auto !== null) return auto;
  const autoCaptions = listed === null ? null : listed.autoCaptions;
  return autoCaptions === null ? null : { autoCaptions, noTries: !autoCaptions.canTryAgain };
}

/** The language being made, when the automatic captions shown are a job making one. */
export const makingOf = (auto: ShownAuto | null): string | null => (auto !== null && auto.autoCaptions.state === "making" ? auto.autoCaptions.language : null);

/** What the call that is out does to the ticks meanwhile (FB-LANGS): a settings change shows its own, and a Remove unticks its language, as the server does. */
function pendingTicks(out: Out | null): PendingTicks {
  if (out === null) return null;
  if (out.kind === "settings") return { ticked: out.ticked };
  return out.kind === "remove" ? { unticks: out.language } : null;
}

/** The caption languages the area shows (FB-LANGS): the list's, with each answer since applied in the order it came, then the ticks of a call that is out. */
export function shownLanguages({ listed, answers = [], out }: AreaState): CaptionLanguages | null {
  const read = listed === null || listed.captionLanguages === undefined ? null : listed.captionLanguages;
  return shownLanguagesOf(read, answers, pendingTicks(out));
}

export const targetOf = (fields: Fields): PickTarget => (fields.mode === "add" ? ADD : { mode: "replace", language: fields.language });
const sameTarget = (one: PickTarget, other: PickTarget): boolean =>
  one.mode === "add" ? other.mode === "add" : other.mode === "replace" && other.language === one.language;

/**
 * The language a form would send for. An Add form's choice is dropped once a row has it, since
 * another tab added it and the route can't tell an add from a replace: sending would overwrite
 * that file with no line like Replace's. Its own save's language (sentFor) stays.
 */
export function chosenLanguage(fields: Fields, rows: readonly CaptionRow[]): string | null {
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
  // An edit went live in between: its own card, k's title and the edited video's limit (the 5.R review's ruling).
  caption_edited_video: { closes: "caption_edited_video" },
};

// A refused Remove's card; null for a video that changed, which the next status read shows as it is.
const REMOVE_CARDS: Readonly<Record<RemoveRefusal, CaptionCardKey | null>> = {
  signed_out: "remove_signed_out",
  caption_not_uploader: "remove_not_uploader",
  lesson_gone: "remove_lesson_gone",
  captions_off: "remove_off",
  wrong_state: null,
};

// A refused Try again's card under the failed card (A3 f); null where the refusal says the job
// can't start now, which takes the card's button away (A3's notes).
const TRY_AGAIN_CARDS: Readonly<Record<AutoCaptionsRefusal, CaptionCardKey | null>> = {
  signed_out: "auto_signed_out",
  caption_not_uploader: "remove_not_uploader",
  lesson_gone: "remove_lesson_gone",
  captions_off: "remove_off",
  auto_captions_off: null, auto_captions_active: null, auto_captions_limit: null, auto_captions_exists: null, wrong_state: null,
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

const listedOf = (rows: readonly CaptionRow[], read: AreaRead): Listed => {
  // A list that comes without the flag is locked, and one without autoCaptions takes no job state: the browser fails closed.
  const listed: Listed = { rows, canChange: read.canChangeCaptions === true, captionLengthMs: read.captionLengthMs, autoCaptions: read.autoCaptions ?? null };
  const { captionLanguages } = read;
  return captionLanguages === undefined ? listed : { ...listed, captionLanguages };
};

/**
 * Whether a note is held back. An open form and a card the view draws hold it back (R5). What an edited video never draws doesn't:
 * a form kept from before the edit went live, its card (it has a target) or C4 n's; editedNotice in captions-area-view.ts hides the
 * same cards (5.3d-f S1).
 */
function noteHeldBack(after: AreaState, listed: Listed): boolean {
  if (after.form !== null && !isEdited(listed)) return true;
  const { notice } = after;
  return notice !== null && notice.kind === "card" && !(isEdited(listed) && (notice.target !== null || notice.card === "signed_out"));
}

/**
 * The result note (A2 a, the owner's Q3 a): a job was making a language before this read, and this read says it ended made, with an
 * automatic row in that language. Only Transcribe's row is the job's: the tutor's own file, saved over it as the job ended, is
 * never announced as made. Not over an open form, where it couldn't be drawn. A tutor who opens the area after the job ended sees no note.
 * Nor in place of a card that stands, which the tutor may still need, such as a refusal (R5): the new row shows in the list all the same.
 */
function withMadeNote(before: AreaState, after: AreaState, listed: Listed): AreaState {
  const making = makingOf(shownAuto(before));
  const shown = shownAuto(after);
  if (making === null || shown === null || shown.autoCaptions.state !== "made" || noteHeldBack(after, listed)) return after;
  const made = shownRows(listed, after.changes).find((row) => row.language === making && row.source === "transcribe");
  return made === undefined ? after : { ...after, notice: { kind: "made", cueCount: made.cueCount } };
}

/**
 * The caption languages' result note (L3 a, by A2 a's rule; FB-LANGS): a language was being translated before this read, and this
 * read shows a new file of the machine's own in it (arrivedCueCount says which). Held back as the made note is. It comes after the
 * made note, so when both come in one read the newer, Spanish's, shows (U10 a).
 */
function withTranslatedNote(before: AreaState, after: AreaState, listed: Listed): AreaState {
  if (noteHeldBack(after, listed)) return after;
  const rowsBefore = before.listed === null ? [] : shownRows(before.listed, before.changes);
  const cueCount = arrivedCueCount({ part: shownLanguages(before), rows: rowsBefore }, { part: shownLanguages(after), rows: shownRows(listed, after.changes) });
  return cueCount === null ? after : { ...after, notice: { kind: "translated", cueCount } };
}

/**
 * A status read. Captions stay with their video, so another video, or none, starts afresh. A read
 * no newer than the last one applied changes nothing. A read that can't list the captions keeps
 * the last list, its automatic captions too. A read that lists them drops each answered change and
 * Try again's answer it was sent after: strictly after, since a read sent in the answer's own
 * millisecond may have left before the server committed. Each newer read says if a version is being made.
 * The caption languages' answers go the same way (FB-LANGS), and with the last of them the key.
 */
function afterRead(state: AreaState, read: AreaRead): AreaState {
  const { assetId, captions, durationMs, versionBeingMade, sentAt } = read;
  if (assetId === null) return state.assetId === null ? state : { ...EMPTY, nextId: state.nextId };
  const listed = captions === null ? null : listedOf(captions, read);
  if (assetId !== state.assetId) return { ...EMPTY, nextId: state.nextId, assetId, durationMs, versionBeingMade, sentAt, listed };
  if (state.sentAt !== null && sentAt <= state.sentAt) return state;
  if (listed === null) return { ...state, durationMs, versionBeingMade, sentAt };
  const kept = (answer: { readonly at: number }): boolean => answer.at >= sentAt;
  const auto = state.auto !== null && kept(state.auto) ? state.auto : null;
  const { answers = [], ...rest } = state;
  const left = answers.filter(kept);
  const next: AreaState = {
    ...rest, durationMs, versionBeingMade, sentAt, listed, changes: state.changes.filter(kept), auto, ...(left.length === 0 ? {} : { answers: left }),
  };
  return withTranslatedNote(state, withMadeNote(state, next, listed), listed);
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

/** Remove captions, once the tutor has said yes: the DELETE goes at once, since captions save on their own. An edited video's rows can go too. */
function removeAsked(state: AreaState, language: string): AreaStep {
  const rows = pressable(state);
  const row = rows === null ? undefined : rows.find((one) => one.language === language);
  if (row === undefined) return { state, call: null };
  const id = state.nextId;
  const out: Out = { id, kind: "remove", language: row.language, name: sentenceName(row.language, row.label) };
  return { state: { ...state, notice: null, out, nextId: id + 1 }, call: { id, kind: "remove", language: row.language } };
}

/** The failed card's Try again (A3), only while the card offers it: the job failed with a try left, and no row has its language. */
function tryAgainAsked(state: AreaState): AreaStep {
  const rows = pressable(state);
  const auto = shownAuto(state);
  if (rows === null || auto === null) return { state, call: null };
  const { state: job, canTryAgain, language } = auto.autoCaptions;
  if (job !== "failed" || !canTryAgain || hasLanguage(rows, language)) return { state, call: null };
  const id = state.nextId;
  return { state: { ...state, notice: null, out: { id, kind: "auto" }, nextId: id + 1 }, call: { id, kind: "auto" } };
}

/** Whether a file saved in the language is used instead of captions being made for it: English's by Transcribe, or a translation (U11 a). */
const madeInstead = (state: AreaState, language: string): boolean =>
  makingOf(shownAuto(state)) === language || readsTranslating(shownLanguages(state), language);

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
      const updatedAt = new Date(at).toISOString();
      const row: CaptionRow = { language: out.language, label: outcome.label, cueCount: outcome.cueCount, updatedAt, source: "upload" };
      const name = sentenceName(out.language, outcome.label);
      const { leftOutAfterEnd: afterEnd, leftOutNoLength: noLength } = outcome;
      return {
        ...cleared, form: null, changes: [...withoutChange(state.changes, out.language), { kind: "saved", row, at }],
        notice: { kind: "saved", name, cueCount: outcome.cueCount, afterEnd, noLength, instead: madeInstead(state, out.language) },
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

/** The state with a caption languages' answer added after the others (FB-LANGS). */
const withLanguageAnswer = (state: AreaState, answer: LanguageAnswer): AreaState => ({ ...state, answers: [...(state.answers ?? []), answer] });

/**
 * A removal's answer. The row goes from the answer; a refusal shows its card above the list. While the caption languages show,
 * the language goes from the ticks too, as the server's Remove unticks it (FB-LANGS, design 3.3), in its place among their answers.
 */
function afterRemoval(state: AreaState, { id, outcome, at }: Extract<AreaEvent, { readonly type: "remove_answered" }>): AreaState {
  const { out } = state;
  if (out === null || out.kind !== "remove" || out.id !== id) return state;
  const cleared: AreaState = { ...state, out: null };
  switch (outcome.kind) {
    case "removed": {
      const removed: AreaState = {
        ...cleared, changes: [...withoutChange(state.changes, out.language), { kind: "removed", language: out.language, at }],
        notice: { kind: "removed", name: out.name },
      };
      return shownLanguages(cleared) === null ? removed : withLanguageAnswer(removed, { kind: "untick", language: out.language, at });
    }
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

/**
 * Try again's answer. Started shows the job being made from the answer (A3 d). A refusal that says the job can't start now leaves the
 * failed card with no button, the caps' with the no-tries line; any other answer shows its card under the failed card, which keeps Try again.
 */
function afterTryAgain(state: AreaState, { id, outcome, at }: Extract<AreaEvent, { readonly type: "try_again_answered" }>): AreaState {
  const { out } = state;
  if (out === null || out.kind !== "auto" || out.id !== id) return state;
  const cleared: AreaState = { ...state, out: null };
  switch (outcome.kind) {
    case "started":
      return { ...cleared, auto: { autoCaptions: outcome.autoCaptions, at, noTries: false } };
    case "aborted":
      return cleared;
    case "limited":
      return { ...cleared, notice: cardNotice("limited") };
    case "failed":
      return { ...cleared, notice: cardNotice("remove_failed") };
    case "refused": {
      const card = TRY_AGAIN_CARDS[outcome.reason];
      if (card !== null) return { ...cleared, notice: cardNotice(card) };
      const shown = shownAuto(cleared);
      // A read while the call was out may have taken the automatic captions away: then no card has a button to lose.
      if (shown === null) return cleared;
      const autoCaptions: AutoCaptions = { ...shown.autoCaptions, canTryAgain: false };
      return { ...cleared, auto: { autoCaptions, at, noTries: outcome.reason === "auto_captions_limit" } };
    }
  }
}

function changed(state: AreaState, event: Exclude<AreaEvent, { readonly type: "submit" | "remove" | "try_again" }>): AreaState {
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
    case "try_again_answered":
      return afterTryAgain(state, event);
  }
}

/**
 * The next state for an event and, when the event starts one, the one call to make. An event that
 * changes nothing hands back the very state it was given, so the screen may step with the current
 * read on every render. Only submit, remove and try_again ever hand back a call, and only one call
 * is out at a time: each has an id, and an answer whose id is not the one that is out changes nothing.
 */
export function stepCaptionsArea(state: AreaState, event: AreaEvent): AreaStep {
  if (event.type === "submit") return submitted(state);
  if (event.type === "remove") return removeAsked(state, event.language);
  if (event.type === "try_again") return tryAgainAsked(state);
  return { state: changed(state, event), call: null };
}

/**
 * The caption languages and the rows when the settings, L5's card and a row's buttons may be pressed (design 3.7): pressable, as
 * A3's card is (the uploader's, with no call out, no new version being made and no form over the list), and the read had them.
 */
function languagesToPress(state: AreaState): { readonly part: CaptionLanguages; readonly rows: readonly CaptionRow[]; readonly edited: boolean } | null {
  const rows = pressable(state);
  const part = shownLanguages(state);
  return rows === null || part === null || state.listed === null ? null : { part, rows, edited: isEdited(state.listed) };
}

/** A settings change's PUT: its ticks show while it saves (the boxes wait meanwhile, and a refusal puts them back). */
function settingsAsked(state: AreaState, spokenLanguage: AutoLanguage, languages: readonly AutoLanguage[]): LanguageStep {
  const id = state.nextId;
  const out: Out = { id, kind: "settings", ticked: languages };
  return { state: { ...state, notice: null, out, nextId: id + 1 }, call: { id, kind: "settings", spokenLanguage, languages } };
}

/** A tick: the settings change with the language ticked (L1; a tick of a language that holds no file starts it, Q3). */
function tickAsked(state: AreaState, language: string): LanguageStep {
  const shown = languagesToPress(state);
  const languages = shown === null ? null : tickedWith(shown.part, language);
  return shown === null || languages === null ? { state, call: null } : settingsAsked(state, shown.part.spoken, languages);
}

/** An untick: the settings change, or, for captions made by machine or saved from them, Remove, which unticks too (L3 b). */
function untickAsked(state: AreaState, language: string): LanguageStep {
  const shown = languagesToPress(state);
  const press = shown === null ? null : untickPress(shown.part, shown.rows, language);
  if (shown === null || press === null) return { state, call: null };
  return press.kind === "remove" ? removeAsked(state, language) : settingsAsked(state, shown.part.spoken, press.languages);
}

/** L5 a's Try again or a row's Translate again: the translate POST, with the row's revision where it replaces one (L4, L5). */
function translateAsked(state: AreaState, language: string, button: TranslateButton): LanguageStep {
  const shown = languagesToPress(state);
  const request = shown === null ? null : translatePress(shown.part, shown.rows, language, button, shown.edited);
  if (request === null) return { state, call: null };
  const id = state.nextId;
  const out: Out = { id, kind: "translate", language, button };
  return { state: { ...state, notice: null, out, nextId: id + 1 }, call: { id, kind: "translate", language, revision: request.revision } };
}

/** A settings change's answer: its saved part until a newer read, or its card under the settings, the box back as it was. */
function afterSettings(state: AreaState, { id, outcome, at }: Extract<LanguageEvent, { readonly type: "settings_answered" }>): AreaState {
  const { out } = state;
  if (out === null || out.kind !== "settings" || out.id !== id) return state;
  const cleared: AreaState = { ...state, out: null };
  const place = settingsPlace(outcome);
  if ("part" in place) return withLanguageAnswer(cleared, { kind: "settings", part: place.part, at });
  return place.card === null ? cleared : { ...cleared, notice: { kind: "card", card: place.card, target: null, again: null, under: "settings" } };
}

/**
 * A press's answer: the language's entry it leaves, until a newer read, or its card under L5's card. A read while the press was out
 * may have taken the language away: then no entry is changed.
 */
function afterTranslation(state: AreaState, { id, outcome, at }: Extract<LanguageEvent, { readonly type: "translate_answered" }>): AreaState {
  const { out } = state;
  if (out === null || out.kind !== "translate" || out.id !== id) return state;
  const cleared: AreaState = { ...state, out: null };
  const part = shownLanguages(cleared);
  const place = translatePlace(outcome, out.button, part === null ? undefined : part.translations.find((entry) => entry.language === out.language));
  if (!("entry" in place)) return place.card === null ? cleared : { ...cleared, notice: cardNotice(place.card) };
  return place.entry === null ? cleared : withLanguageAnswer(cleared, { kind: "translation", entry: place.entry, at });
}

/**
 * The next state for a caption languages' event and, when it starts one, the one call to make (FB-LANGS, task D3). Only one call
 * is out at a time, these and the area's own together: a press while any is out changes nothing, and an answer whose id is not
 * the one out changes nothing. An event that changes nothing hands back the very state it was given.
 */
export function stepCaptionLanguages(state: AreaState, event: LanguageEvent): LanguageStep {
  switch (event.type) {
    case "tick":
      return tickAsked(state, event.language);
    case "untick":
      return untickAsked(state, event.language);
    case "translate":
      return translateAsked(state, event.language, event.button);
    case "settings_answered":
      return { state: afterSettings(state, event), call: null };
    case "translate_answered":
      return { state: afterTranslation(state, event), call: null };
  }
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
