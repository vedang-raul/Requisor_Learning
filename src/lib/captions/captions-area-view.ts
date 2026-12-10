// What the tutor's Captions area shows for the state captions-area.ts's rules keep (plan task 5.1e; the approved
// captions mock, frames C1 to C5, and from 5.3d the automatic-captions mock, frames A1 to A9). Moved out of
// captions-area.ts in 5.3d-f, under the 800-line cap; the move itself changed nothing that shows, and S3 and S6 then
// changed two cards. The rules' file exports the reads of its state that this one shares, and this one imports them,
// never the other way round. A view is drawn from the state and the clock, and changes nothing it was given. Its
// fixed words are caption-words.ts's; language names come from caption-languages.ts, and row and file names from data.
import { CAPTION_LANGUAGES_MAX, languageChoices } from "@/lib/captions/caption-languages";
import { CAPTION_NAME_MAX, captionNameLength, captionNameProblem } from "@/lib/captions/caption-name";
import {
  AUTO_CAPTIONS, CAPTIONS_AREA, CAPTION_FORM, captionCard, captionCountText, captionSizeText, languagesText, madeText, nameCountText, nameTooLongText,
  optionLabel, removeQuestion, removedText, replaceHeading, replacesAllText, rowLabels, savedLines, sentenceName, updatedText,
  type CardAction, type CardTone, type CardWords, type RemoveQuestion, type RemoveTail,
} from "@/lib/captions/caption-words";
import {
  chosenLanguage, hasLanguage, isEdited, makingOf, shownAuto, shownRows, targetOf,
  type AddFields, type AreaState, type CaptionRow, type Form, type Notice, type PickTarget, type ReplaceFields, type ShownAuto,
} from "@/lib/captions/captions-area";

export type CardView = {
  readonly tone: CardTone; readonly lock: boolean; readonly lines: readonly string[];
  readonly actions: readonly CardAction[]; readonly target: PickTarget | null;
};
export type NoticeView =
  | { readonly kind: "card"; readonly card: CardView }
  | { readonly kind: "saved"; readonly lines: readonly string[] }
  | { readonly kind: "removed"; readonly line: string };
/** The automatic captions' line or card, drawn above the area's notice and body. */
export type AutoView =
  | { readonly kind: "making"; readonly line: string }
  | { readonly kind: "no_speech"; readonly line: string }
  | { readonly kind: "card"; readonly card: CardView };
export type RowView = {
  readonly language: string;
  /** The name learners see, drawn bold. */
  readonly name: string;
  readonly count: string;
  readonly updated: string | null;
  /** The Automatic chip after an automatic row's name (Q1), and the nudge to check it in the editor, only where Edit shows (Q2). */
  readonly chip: string | null;
  readonly nudge: string | null;
  readonly labels: { readonly edit: string; readonly replace: string; readonly remove: string };
  /** The Edit button's word and its accessible name, for the caption editor's entry (5.2c); null on a locked row or an edited video's. */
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
  | { readonly kind: "empty"; readonly card: CardView | null; readonly auto: AutoView | null; readonly busy: boolean }
  | { readonly kind: "list"; readonly notice: NoticeView | null; readonly auto: AutoView | null; readonly rows: readonly RowView[]; readonly canAdd: boolean;
    readonly countLine: string; readonly belongs: string; readonly busy: boolean }
  | { readonly kind: "edited"; readonly notice: NoticeView | null; readonly auto: AutoView | null; readonly moved: string; readonly rows: readonly RowView[];
    readonly belongs: string; readonly busy: boolean }
  | { readonly kind: "edited_empty"; readonly card: CardView | null; readonly auto: AutoView; readonly line: string; readonly busy: boolean }
  | { readonly kind: "locked"; readonly auto: AutoView | null; readonly rows: readonly RowView[]; readonly moved: string | null; readonly belongs: string }
  | { readonly kind: "form"; readonly card: CardView | null; readonly form: FormView };

const NONE: AreaView = Object.freeze({ kind: "none" });
const MAKING_VIEW: AutoView = Object.freeze({ kind: "making", line: AUTO_CAPTIONS.making });
const NO_SPEECH_VIEW: AutoView = Object.freeze({ kind: "no_speech", line: AUTO_CAPTIONS.noSpeech });

function noticeView(notice: Notice | null, durationMs: number | null, mode: "add" | "replace"): NoticeView | null {
  if (notice === null) return null;
  if (notice.kind === "saved") {
    const lines = savedLines(notice.name, notice.cueCount, notice.afterEnd, notice.noLength);
    return { kind: "saved", lines: notice.instead ? [...lines, AUTO_CAPTIONS.instead] : lines };
  }
  if (notice.kind === "made") return { kind: "saved", lines: [madeText(notice.cueCount)] };
  if (notice.kind === "removed") return { kind: "removed", line: removedText(notice.name) };
  return { kind: "card", card: { ...captionCard(notice.card, { durationMs, mode }), target: notice.target } };
}

const noticeOf = (state: AreaState): NoticeView | null => noticeView(state.notice, state.durationMs, state.form === null ? "add" : state.form.fields.mode);

/** What every view is drawn from: the shown rows, the automatic captions shown, whether an edit is live, and the clock. */
type ViewParts = { readonly rows: readonly CaptionRow[]; readonly auto: ShownAuto | null; readonly edited: boolean; readonly now: number };

/** Remove's question's last sentences (C5 a; A8 c to e, R2): what becomes of the automatic captions, and no upload sentence where none can be made. */
function removeTail(row: CaptionRow, uploadAgain: boolean, auto: ShownAuto | null): RemoveTail {
  if (row.source === "transcribe") return { uploadAgain: false, auto: "not_again" };
  if (auto === null || auto.autoCaptions.language !== row.language) return { uploadAgain, auto: null };
  return { uploadAgain, auto: auto.autoCaptions.state === "making" ? "used_instead" : "not_replaced" };
}

function rowView(row: CaptionRow, { now, edited, auto }: ViewParts, editable: boolean): RowView {
  // The bold name is the one learners see; sentences and labels name the language by the list's name.
  const sentence = sentenceName(row.language, row.label);
  const labels = rowLabels(sentence);
  const chip = row.source === "transcribe" ? AUTO_CAPTIONS.chip : null;
  return {
    language: row.language, name: row.label, count: captionCountText(row.cueCount), updated: updatedText(row.updatedAt, now), chip,
    // The nudge sends the tutor to the editor, so it shows only where Edit does.
    nudge: editable && chip !== null ? AUTO_CAPTIONS.nudge : null, labels,
    edit: editable ? { label: CAPTIONS_AREA.edit, name: labels.edit } : null, question: removeQuestion(sentence, removeTail(row, !edited, auto)),
  };
}

/**
 * The failed card (A3): Try again while a try is left; else the no-tries line, or no second line when a refusal took the button away.
 * An edited video takes no upload, so its no-tries line leaves out the own-file clause (S3).
 */
function failedWords({ autoCaptions, noTries }: ShownAuto, edited: boolean): CardWords {
  if (autoCaptions.canTryAgain) return AUTO_CAPTIONS.failed;
  if (!noTries) return AUTO_CAPTIONS.failedRefused;
  return edited ? AUTO_CAPTIONS.failedFinalEdited : AUTO_CAPTIONS.failedFinal;
}

/**
 * The automatic captions' line or card (A1, A3, A4): nothing once a row has the job's language, and only "en" is it (the en-* ruling).
 * A co-tutor sees the news lines, never the card, whose Try again is the uploader's. Made, held and none draw nothing (Q5 a).
 */
function autoView({ rows, auto, edited }: ViewParts, canChange: boolean): AutoView | null {
  if (auto === null || hasLanguage(rows, auto.autoCaptions.language)) return null;
  switch (auto.autoCaptions.state) {
    case "making":
      return MAKING_VIEW;
    case "no_speech":
      return NO_SPEECH_VIEW;
    case "failed":
      return canChange ? { kind: "card", card: { ...failedWords(auto, edited), target: null } } : null;
    default:
      return null;
  }
}

/** C3's last line; in auto mode a new video gets automatic captions of its own, so it says the new one starts without these (A8 b). */
const belongsOf = ({ auto }: ViewParts): string => (auto === null ? CAPTIONS_AREA.belongs : AUTO_CAPTIONS.belongs);

/** What differs between the Add form (C2 a) and the Replace form (C2 d). */
type FormParts = Pick<FormView, "heading" | "fileHint" | "language" | "note" | "submit"> & { readonly nameHint: string | null };

function addParts(fields: AddFields, rows: readonly CaptionRow[], sending: boolean, making: string | null): FormParts {
  const value = chosenLanguage(fields, rows) ?? "";
  // The form's own save's language is not another row's: it stays offered, not marked added.
  const taken = rows.map((row) => row.language).filter((code) => code !== fields.sentFor);
  const options = languageChoices(taken).map(({ code, name, added }) => ({ code, label: optionLabel(name, code, added), disabled: added }));
  // The hint is true only while the field holds what the browser's language gave.
  const hint = !sending && value === fields.browserCode ? CAPTION_FORM.languageHint : null;
  // R1: a language being made stays offered, and choosing it says the tutor's own file wins, in Replace's slot for its note.
  const note = !sending && value === making ? AUTO_CAPTIONS.formNote : null;
  return {
    heading: CAPTION_FORM.add, fileHint: sending ? null : CAPTION_FORM.fileHint, language: { kind: "choice", value, options, hint },
    nameHint: sending ? null : CAPTION_FORM.nameHint, note, submit: { label: CAPTION_FORM.upload, disabled: value === "" },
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

/** The form, and while its save is out the same form waiting (C2 c): fields off, no hints, no count, no note. */
function formView(form: Form, rows: readonly CaptionRow[], sending: boolean, making: string | null): FormView {
  const { fields, file } = form;
  const parts = fields.mode === "add" ? addParts(fields, rows, sending, making) : replaceParts(fields, sending);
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

/** A co-tutor's rows, with no buttons: the news lines above them, and E4's line alone on an edited video (A9). Nothing with no rows. */
function lockedView(parts: ViewParts): AreaView {
  if (parts.rows.length === 0) return NONE;
  return {
    kind: "locked", auto: autoView(parts, false), rows: parts.rows.map((row) => rowView(row, parts, false)),
    moved: parts.edited ? AUTO_CAPTIONS.moved : null, belongs: belongsOf(parts),
  };
}

/**
 * A card that offers a form's buttons (retry is the form's submit, choose picks its file) or names a form's target belongs to a
 * form kept from before the edit went live, which an edited video doesn't draw: so neither is the card. Nor is C4 n's, which
 * names that form's button. Remove's and Try again's cards, set on the edited video itself, stay. The card for a save the edit
 * refused keeps k's title alone, since the edited view's own line says the edited video's limit (S6). withMadeNote in
 * captions-area.ts lets the made note through the cards this hides; change the two together (5.3d-f S1).
 */
function editedNotice(state: AreaState): NoticeView | null {
  const kept = state.notice !== null && state.notice.kind === "card" ? state.notice.card : null;
  if (kept === "signed_out") return null;
  const notice = noticeOf(state);
  if (notice === null || notice.kind !== "card") return notice;
  const { target, actions, lines } = notice.card;
  if (target !== null || actions.includes("retry") || actions.includes("choose")) return null;
  return kept === "caption_edited_video" ? { kind: "card", card: { ...notice.card, lines: lines.slice(0, 1) } } : notice;
}

/**
 * An edited video (A7): its rows with Remove only, under E4's line and the edited video's limit, with no Add and no count. With no
 * rows, only the making line or the failed card has anything to say, over A7 c's line (the owner's Q6 a); otherwise nothing shows.
 */
function editedView(state: AreaState, parts: ViewParts): AreaView {
  const notice = editedNotice(state);
  const auto = autoView(parts, true);
  const busy = state.out !== null;
  if (parts.rows.length > 0) {
    const rows = parts.rows.map((row) => rowView(row, parts, false));
    return { kind: "edited", notice, auto, moved: AUTO_CAPTIONS.edited, rows, belongs: belongsOf(parts), busy };
  }
  if (auto === null || auto.kind === "no_speech") return NONE;
  return { kind: "edited_empty", card: notice !== null && notice.kind === "card" ? notice.card : null, auto, line: AUTO_CAPTIONS.editedEmpty, busy };
}

/** The uploader's view of a video that takes captions: an open form in the list's place, else the empty area or the list under the automatic captions' line or card. */
function changeView(state: AreaState, parts: ViewParts): AreaView {
  const { form, out } = state;
  const { rows } = parts;
  const notice = noticeOf(state);
  const card = notice !== null && notice.kind === "card" ? notice.card : null;
  if (form !== null) return { kind: "form", card, form: formView(form, rows, out !== null && out.kind === "save", makingOf(parts.auto)) };
  const busy = out !== null;
  const auto = autoView(parts, true);
  if (rows.length === 0) return { kind: "empty", card, auto, busy };
  const canAdd = rows.length < CAPTION_LANGUAGES_MAX;
  const countLine = canAdd ? languagesText(rows.length) : CAPTIONS_AREA.full;
  return { kind: "list", notice, auto, rows: rows.map((row) => rowView(row, parts, true)), canAdd, countLine, belongs: belongsOf(parts), busy };
}

/**
 * What the area shows, top to bottom: the automatic captions' line or card, at most one notice,
 * then one body. Nothing before a read lists captions, or for a co-tutor when there are no rows; a
 * co-tutor otherwise sees the rows with no button, under the news lines and an edited video's E4
 * line, with no card and no form. An edited video (a list with no caption length) shows its rows
 * with Remove only. An open form stands in the list's place, with no line or card above it. A card
 * of C4 a to f, with the form gone, has the list under it, so a tutor with no better file at hand
 * still sees the rows. No saved or removed note over the empty area.
 */
export function captionsAreaView(state: AreaState, now: number): AreaView {
  const { listed } = state;
  if (listed === null) return NONE;
  const parts: ViewParts = { rows: shownRows(listed, state.changes), auto: shownAuto(state), edited: isEdited(listed), now };
  if (!listed.canChange) return lockedView(parts);
  return parts.edited ? editedView(state, parts) : changeView(state, parts);
}
