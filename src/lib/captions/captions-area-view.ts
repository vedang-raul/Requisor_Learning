// What the tutor's Captions area shows for the state captions-area.ts's rules keep (plan task 5.1e; the approved
// captions mock, frames C1 to C5, and from 5.3d the automatic-captions mock, frames A1 to A9). Moved out of
// captions-area.ts in 5.3d-f, under the 800-line cap; the move itself changed nothing that shows, and S3 and S6 then
// changed two cards. The rules' file exports the reads of its state that this one shares, and this one imports them,
// never the other way round. A view is drawn from the state and the clock, and changes nothing it was given. Its
// fixed words are caption-words.ts's; language names come from caption-languages.ts, and row and file names from data.
// Board row FB-LANGS (task D4; the caption-languages mock, frames L1 to L5) adds, only while the area has the caption
// languages, the settings and the translations' lines and cards, in caption-language-words.ts's words, and a
// translated row's marks, whenever a row has one. Who may press what stays captions-area-languages.ts's rule: the
// view offers a button only where that rule would send its press.
import {
  CAPTION_LANGUAGE_WORDS, TRANSLATION_CARDS, translateAgainQuestion, translatedText, type TranslateAgainQuestion,
} from "@/lib/captions/caption-language-words";
import { CAPTION_LANGUAGES_MAX, languageChoices } from "@/lib/captions/caption-languages";
import { CAPTION_NAME_MAX, captionNameLength, captionNameProblem } from "@/lib/captions/caption-name";
import {
  AUTO_CAPTIONS, CAPTIONS_AREA, CAPTION_FORM, captionCard, captionCountText, captionSizeText, languagesText, madeText, nameCountText, nameTooLongText,
  optionLabel, removeQuestion, removedText, replaceHeading, replacesAllText, rowLabels, savedLines, sentenceName, updatedText,
  type CardAction, type CardTone, type CardWords, type RemoveQuestion, type RemoveTail,
} from "@/lib/captions/caption-words";
import {
  chosenLanguage, hasLanguage, isEdited, makingOf, shownAuto, shownLanguages, shownRows, targetOf,
  type AddFields, type AreaState, type CaptionRow, type Form, type Notice, type PickTarget, type ReplaceFields, type ShownAuto,
} from "@/lib/captions/captions-area";
import { shownLanguagesOf, translateAsks, translatePress, untickRemoves } from "@/lib/captions/captions-area-languages";
import { AUTO_LANGUAGES, type AutoLanguage } from "@/lib/media/auto-languages";
import type { CaptionLanguages, CaptionLanguageTranslation } from "@/lib/uploads/types";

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
  /**
   * The Automatic chip after an automatic row's name (Q1), or Translated after a machine translation's (L3 a), and the nudge or
   * the reminder to check it in the editor, only where Edit shows (Q2; L3 a).
   */
  readonly chip: string | null;
  readonly nudge: string | null;
  readonly labels: { readonly edit: string; readonly replace: string; readonly remove: string };
  /** The Edit button's word and its accessible name, for the caption editor's entry (5.2c); null on a locked row or an edited video's. */
  readonly edit: { readonly label: string; readonly name: string } | null;
  /** C5 a's question for this row, ready for the confirm box. */
  readonly question: RemoveQuestion;
  /**
   * L4 a's line in the reminder's place, once the English changed since a translation was made (FB-LANGS): there only while
   * the caption languages show, where Edit shows, and not while that language is being translated again (L4 b).
   */
  readonly stale?: StaleView;
};
/** Translate again (L4 a): its words, its name to a screen reader, and L4 c's question, asked first on a translation the tutor saved in the editor. */
export type TranslateAgainView = { readonly label: string; readonly name: string; readonly question: TranslateAgainQuestion | null };
/** L4 a's line, and Translate again, null while the language reads too long for one day's characters (U3). */
export type StaleView = { readonly line: string; readonly button: TranslateAgainView | null };
/**
 * A box under "Make captions in" (L1): its language's name, and whether it is ticked. The spoken language's box is ticked and
 * locked, with its hint after it. question is L3 b's, asked before an untick that removes captions made by machine (design 3.3).
 */
export type LanguageBox = {
  readonly code: AutoLanguage; readonly name: string; readonly checked: boolean; readonly disabled: boolean; readonly hint: string | null;
  readonly question: RemoveQuestion | null;
};
/** One language the Spoken in select offers (L1 b). */
export type SpokenOption = { readonly code: AutoLanguage; readonly name: string };
/**
 * The caption languages' settings (L1), for the video's uploader and admins: Spoken in, greyed while it can't be changed (U18 a),
 * a box per language, the line under the boxes (null when nothing in it is true, U21 a), and the card under them that a change
 * that wasn't saved leaves (design 3.7).
 */
export type LanguagesView = {
  readonly spoken: { readonly value: AutoLanguage; readonly options: readonly SpokenOption[]; readonly disabled: boolean };
  readonly boxes: readonly LanguageBox[];
  readonly line: string | null;
  readonly card: CardView | null;
};
/**
 * A translation's line or card (L1, L2, L5), after the automatic captions' line or card: the grey waiting line, the translating
 * line with A1's spinner, or L5's card, which only the uploader and admins see. A card's Try again is that language's translate press,
 * after its question where it has one: L4 c's, where it replaces a translation the tutor saved in the editor.
 */
export type TranslationView =
  | { readonly kind: "waiting" | "translating"; readonly language: string; readonly line: string }
  | { readonly kind: "card"; readonly language: string; readonly card: CardView; readonly question: TranslateAgainQuestion | null };
/**
 * The caption languages' keys (FB-LANGS), on a view only while the area has the caption languages, so without them every view is
 * as before: the settings, on the uploader's views, and the translations' lines and cards.
 */
type WithLanguages = { readonly languages?: LanguagesView; readonly translations?: readonly TranslationView[] };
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
// edited_empty's auto is null only beside the caption languages' settings (U6 a).
export type AreaView =
  | { readonly kind: "none" }
  | ({ readonly kind: "empty"; readonly card: CardView | null; readonly auto: AutoView | null; readonly busy: boolean } & WithLanguages)
  | ({ readonly kind: "list"; readonly notice: NoticeView | null; readonly auto: AutoView | null; readonly rows: readonly RowView[]; readonly canAdd: boolean;
    readonly countLine: string; readonly belongs: string; readonly busy: boolean } & WithLanguages)
  | ({ readonly kind: "edited"; readonly notice: NoticeView | null; readonly auto: AutoView | null; readonly moved: string; readonly rows: readonly RowView[];
    readonly belongs: string; readonly busy: boolean } & WithLanguages)
  | ({ readonly kind: "edited_empty"; readonly card: CardView | null; readonly auto: AutoView | null; readonly line: string; readonly busy: boolean } & WithLanguages)
  | ({ readonly kind: "locked"; readonly auto: AutoView | null; readonly rows: readonly RowView[]; readonly moved: string | null; readonly belongs: string }
    & Pick<WithLanguages, "translations">)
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
  // The caption languages' result note (L3 a), drawn as A2 a's is (FB-LANGS).
  if (notice.kind === "translated") return { kind: "saved", lines: [translatedText(notice.cueCount)] };
  if (notice.kind === "removed") return { kind: "removed", line: removedText(notice.name) };
  return { kind: "card", card: { ...captionCard(notice.card, { durationMs, mode }), target: notice.target } };
}

/** Whether the notice is the card a settings change left, which stands under the settings, never in the area's card slot (FB-LANGS, design 3.7). */
const underSettings = (notice: Notice | null): notice is Extract<Notice, { readonly kind: "card" }> =>
  notice !== null && notice.kind === "card" && notice.under === "settings";

const noticeOf = (state: AreaState): NoticeView | null =>
  (underSettings(state.notice) ? null : noticeView(state.notice, state.durationMs, state.form === null ? "add" : state.form.fields.mode));

/** The card a settings change left, for the slot under the settings. None of its keys names a form, so either mode reads the same. */
const settingsCardOf = ({ notice, durationMs }: AreaState): CardView | null =>
  (underSettings(notice) ? { ...captionCard(notice.card, { durationMs, mode: "add" }), target: notice.target } : null);

/**
 * The caption languages the area has (FB-LANGS), twice over: as shown, a change that is out ticked or unticked already, and as saved,
 * the read's with each answer since and nothing that is out. The boxes move at once; the line and the lines below change once a
 * change is saved (L1's note).
 */
type Languages = { readonly shown: CaptionLanguages; readonly saved: CaptionLanguages };

/** What every view is drawn from: the shown rows, the automatic captions shown, whether an edit is live, the clock, and the caption languages, null without them. */
type ViewParts = {
  readonly rows: readonly CaptionRow[]; readonly auto: ShownAuto | null; readonly edited: boolean; readonly now: number; readonly languages: Languages | null;
};

// L3 b's ending for captions made by machine, which have no file to upload again: tick the language again (FB-LANGS). Without the
// caption languages, translation is off and so are the settings, so the question stops after C5 a's first sentence (U1).
const TICK_AGAIN_TAIL: RemoveTail = Object.freeze({ uploadAgain: false, auto: null, tickAgain: CAPTION_LANGUAGE_WORDS.tickAgain });
const FIRST_SENTENCE_TAIL: RemoveTail = Object.freeze({ uploadAgain: false, auto: null });

/**
 * Remove's question's last sentences (C5 a; A8 c to e, R2; L3 b): what becomes of the automatic captions, and no upload sentence where
 * none can be made. A translation's mark comes before the source, since a machine translation is stored as Transcribe's (design 3.2).
 */
function removeTail(row: CaptionRow, { edited, auto, languages }: ViewParts): RemoveTail {
  if (row.translation !== undefined) return languages === null ? FIRST_SENTENCE_TAIL : TICK_AGAIN_TAIL;
  if (row.source === "transcribe") return { uploadAgain: false, auto: "not_again" };
  const uploadAgain = !edited;
  if (auto === null || auto.autoCaptions.language !== row.language) return { uploadAgain, auto: null };
  return { uploadAgain, auto: auto.autoCaptions.state === "making" ? "used_instead" : "not_replaced" };
}

/** Who made a row's file (design 3.2): the tutor, Transcribe, Translate, or the tutor from a translation, saved in the editor. */
type Maker = "own" | "automatic" | "machine" | "corrected";

function makerOf({ translation, source }: CaptionRow): Maker {
  if (translation !== undefined) return translation.machine ? "machine" : "corrected";
  return source === "transcribe" ? "automatic" : "own";
}

// The chip after a row's name (A2, Q1; L3 a) and the line under its buttons that sends the tutor to the editor (A2's nudge, Q2;
// L3 a's reminder). A translation the tutor saved in the editor has neither, as the tutor's own file has neither (design 3.2).
const CHIPS: Readonly<Record<Maker, string | null>> = Object.freeze({
  own: null, automatic: AUTO_CAPTIONS.chip, machine: CAPTION_LANGUAGE_WORDS.chip, corrected: null,
});
const NUDGES: Readonly<Record<Maker, string | null>> = Object.freeze({
  own: null, automatic: AUTO_CAPTIONS.nudge, machine: CAPTION_LANGUAGE_WORDS.reminder, corrected: null,
});

/** Whether the caption languages say the language is being translated (design 3.6's rule 1). */
const translating = (part: CaptionLanguages, language: string): boolean =>
  part.translations.some((entry) => entry.language === language && entry.state === "translating");

/**
 * L4 a's line in the reminder's place, or null: for a translation whose English changed, while the caption languages show, where Edit
 * shows (so never on an edited video, whose rows have Remove only: U7 a), and not while it is translated again (L4 b), when a machine
 * translation shows its chip and reminder and one saved in the editor neither. Translate again is there where captions-area-languages.ts's
 * rule would send its press, which it never does while the language reads too long (U3); it asks L4 c's question first where it
 * replaces what the tutor saved in the editor.
 */
function staleOf(row: CaptionRow, { languages, rows, edited }: ViewParts, editable: boolean): StaleView | null {
  const { translation } = row;
  if (languages === null || translation === undefined || !translation.stale || !editable || translating(languages.saved, row.language)) return null;
  const button: TranslateAgainView = {
    label: CAPTION_LANGUAGE_WORDS.translateAgain, name: CAPTION_LANGUAGE_WORDS.translateAgainLabel,
    question: translation.machine ? null : translateAgainQuestion(row.cueCount),
  };
  const offered = translatePress(languages.saved, rows, row.language, "translate_again", edited) !== null;
  return { line: CAPTION_LANGUAGE_WORDS.stale, button: offered ? button : null };
}

function rowView(row: CaptionRow, parts: ViewParts, editable: boolean): RowView {
  // The bold name is the one learners see; sentences and labels name the language by the list's name.
  const sentence = sentenceName(row.language, row.label);
  const labels = rowLabels(sentence);
  const maker = makerOf(row);
  const stale = staleOf(row, parts, editable);
  const view: RowView = {
    language: row.language, name: row.label, count: captionCountText(row.cueCount), updated: updatedText(row.updatedAt, parts.now), chip: CHIPS[maker],
    // The nudge and the reminder send the tutor to the editor, so they show only where Edit does; L4's line takes the reminder's place.
    nudge: editable && stale === null ? NUDGES[maker] : null, labels,
    edit: editable ? { label: CAPTIONS_AREA.edit, name: labels.edit } : null, question: removeQuestion(sentence, removeTail(row, parts)),
  };
  return stale === null ? view : { ...view, stale };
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

/**
 * L5's card for a language, picked as A3's is (failedWords): Try again while a try is left; A3 c's line once none is, in S3's form on
 * an edited video; and the title alone while the language reads too long (U3). On an edited video a failed Translate again, whose row
 * has Remove only there (U7 a), can't be tried again, now or tomorrow: its title alone too.
 */
function translationWords(entry: CaptionLanguageTranslation, replaces: boolean, edited: boolean): CardWords {
  if (edited && replaces) return TRANSLATION_CARDS.failedRefused;
  if (entry.canTryAgain) return TRANSLATION_CARDS.failed;
  if (!entry.noTries) return TRANSLATION_CARDS.failedRefused;
  return edited ? TRANSLATION_CARDS.failedFinalEdited : TRANSLATION_CARDS.failedFinal;
}

const LINES: Readonly<Record<"waiting" | "translating", string>> = Object.freeze({
  waiting: CAPTION_LANGUAGE_WORDS.waiting, translating: CAPTION_LANGUAGE_WORDS.translating,
});

/**
 * The translations' lines and cards (L1, L2, L5), one for each language the saved caption languages translate, in their order, by the
 * states of design 3.6: none draws nothing. Each goes once the tutor's own file shows in its language, used instead (L2's notes); a
 * translated row keeps them while it is translated again (L4 b) and after that failed (L4's note). L5's card is only for those who may
 * change captions; a co-tutor sees the lines alone (A9).
 */
function translationViews({ saved }: Languages, { rows, edited }: ViewParts, canChange: boolean): readonly TranslationView[] {
  return saved.translations.flatMap((entry): TranslationView[] => {
    const row = rows.find((one) => one.language === entry.language);
    if (row !== undefined && row.translation === undefined) return [];
    if (entry.state === "waiting" || entry.state === "translating") return [{ kind: entry.state, language: entry.language, line: LINES[entry.state] }];
    if (entry.state === "none" || !canChange) return [];
    const words = translationWords(entry, row !== undefined, edited);
    // After a failed Translate again, Try again sends the row's own request (D3): where that replaces a translation the tutor saved in
    // the editor, it asks L4 c's question first, as the row's Translate again does (L4's notes; the client review's RC-1).
    const asks = row !== undefined && words.actions.includes("try_again") && translateAsks(rows, entry.language);
    return [{ kind: "card", language: entry.language, card: { ...words, target: null }, question: asks ? translateAgainQuestion(row.cueCount) : null }];
  });
}

/** A language's name as sentences name it: the list's English name, which every automatic language has. */
const nameOf = (code: AutoLanguage): string => sentenceName(code, code);

/**
 * A box under "Make captions in" (L1), ticked as shown, so a change's own tick shows at once. The spoken language's box can't be
 * unticked: it is locked, with its hint. Unticking captions made by machine, or saved from them in the editor, removes them, so it asks
 * L3 b's question first (design 3.3).
 */
function boxOf(code: AutoLanguage, { spoken, ticked }: CaptionLanguages, rows: readonly CaptionRow[]): LanguageBox {
  const locked = code === spoken;
  const checked = ticked.includes(code);
  return {
    code, name: nameOf(code), checked, disabled: locked, hint: locked ? CAPTION_LANGUAGE_WORDS.spokenLocked : null,
    question: checked && !locked && untickRemoves(rows, code) ? removeQuestion(nameOf(code), TICK_AGAIN_TAIL) : null,
  };
}

/**
 * The line under the boxes (L1's notes), from the saved ticks: its first sentence while captions in the spoken language come from the
 * video's sound, its second while another language is ticked (L1 c; L3's notes; U22 a), and null when neither is true (U21 a).
 */
function settingsLine({ spoken, ticked, fromSound }: CaptionLanguages): string | null {
  const sentences = [
    ...(fromSound ? [CAPTION_LANGUAGE_WORDS.fromSound] : []),
    ...(ticked.some((code) => code !== spoken) ? [CAPTION_LANGUAGE_WORDS.translatedFrom] : []),
  ];
  return sentences.length === 0 ? null : sentences.join(" ");
}

/** The settings (L1): Spoken in, greyed until a tutor may change it (U18 a), the boxes, the line under them, and the card a change left. */
function languagesView({ shown, saved }: Languages, rows: readonly CaptionRow[], card: CardView | null): LanguagesView {
  return {
    spoken: { value: shown.spoken, options: AUTO_LANGUAGES.map((code) => ({ code, name: nameOf(code) })), disabled: !shown.canChangeSpoken },
    boxes: AUTO_LANGUAGES.map((code) => boxOf(code, shown, rows)),
    line: settingsLine(saved),
    card,
  };
}

type ChangeView = Extract<AreaView, { readonly kind: "empty" | "list" | "edited" | "edited_empty" }>;

/** An uploader's view with the caption languages' keys while the area has them: the settings, with the card under them, and the translations. */
function withLanguages<V extends ChangeView>(view: V, state: AreaState, parts: ViewParts): V {
  const { languages } = parts;
  if (languages === null) return view;
  return { ...view, languages: languagesView(languages, parts.rows, settingsCardOf(state)), translations: translationViews(languages, parts, true) };
}

/** C3's last line; in auto mode a new video gets automatic captions of its own, so it says the new one starts without these (A8 b). */
const belongsOf = ({ auto }: ViewParts): string => (auto === null ? CAPTIONS_AREA.belongs : AUTO_CAPTIONS.belongs);

/** What differs between the Add form (C2 a) and the Replace form (C2 d). */
type FormParts = Pick<FormView, "heading" | "fileHint" | "language" | "note" | "submit"> & { readonly nameHint: string | null };

/**
 * What the Add form's note goes by (A1 c's rule, R1): the language being made, and the languages whose translation is under way or
 * will start by itself, the caption languages' due (L2's notes; design 3.6), which a cap holding back a due start keeps (U2).
 */
type FormNotes = { readonly making: string | null; readonly due: readonly string[] };

const formNotesOf = ({ auto, languages }: ViewParts): FormNotes => ({
  making: makingOf(auto), due: languages === null ? [] : languages.saved.translations.filter((entry) => entry.due).map((entry) => entry.language),
});

/** The note for the chosen language: either says the tutor's own file is used instead (A1 c; L2's notes). */
function formNote(value: string, { making, due }: FormNotes): string | null {
  if (value === making) return AUTO_CAPTIONS.formNote;
  return due.includes(value) ? CAPTION_LANGUAGE_WORDS.formNote : null;
}

function addParts(fields: AddFields, rows: readonly CaptionRow[], sending: boolean, notes: FormNotes): FormParts {
  const value = chosenLanguage(fields, rows) ?? "";
  // The form's own save's language is not another row's: it stays offered, not marked added.
  const taken = rows.map((row) => row.language).filter((code) => code !== fields.sentFor);
  const options = languageChoices(taken).map(({ code, name, added }) => ({ code, label: optionLabel(name, code, added), disabled: added }));
  // The hint is true only while the field holds what the browser's language gave.
  const hint = !sending && value === fields.browserCode ? CAPTION_FORM.languageHint : null;
  // R1: a language being made stays offered, and choosing it says the tutor's own file wins, in Replace's slot for its note; so does
  // a language whose translation is due (L2's notes).
  const note = sending ? null : formNote(value, notes);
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
function formView(form: Form, rows: readonly CaptionRow[], sending: boolean, notes: FormNotes): FormView {
  const { fields, file } = form;
  const parts = fields.mode === "add" ? addParts(fields, rows, sending, notes) : replaceParts(fields, sending);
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
 * A co-tutor's rows, with no buttons: the news lines above them, the translations' among them but never a card or the settings, and
 * E4's line alone on an edited video (A9). Nothing with no rows.
 */
function lockedView(parts: ViewParts): AreaView {
  if (parts.rows.length === 0) return NONE;
  const view: Extract<AreaView, { readonly kind: "locked" }> = {
    kind: "locked", auto: autoView(parts, false), rows: parts.rows.map((row) => rowView(row, parts, false)),
    moved: parts.edited ? AUTO_CAPTIONS.moved : null, belongs: belongsOf(parts),
  };
  return parts.languages === null ? view : { ...view, translations: translationViews(parts.languages, parts, false) };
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
 * rows, only the making line or the failed card has anything to say, over A7 c's line (the owner's Q6 a); otherwise nothing shows,
 * but for the caption languages' settings, which still work on an edited video (L3's notes): they show over A7 c's line all the
 * same, with the translations' lines (U6 a).
 */
function editedView(state: AreaState, parts: ViewParts): AreaView {
  const notice = editedNotice(state);
  const auto = autoView(parts, true);
  const busy = state.out !== null;
  if (parts.rows.length > 0) {
    const rows = parts.rows.map((row) => rowView(row, parts, false));
    return withLanguages({ kind: "edited", notice, auto, moved: AUTO_CAPTIONS.edited, rows, belongs: belongsOf(parts), busy }, state, parts);
  }
  const news = auto === null || auto.kind === "no_speech" ? null : auto;
  if (news === null && parts.languages === null) return NONE;
  const card = notice !== null && notice.kind === "card" ? notice.card : null;
  return withLanguages({ kind: "edited_empty", card, auto: news, line: AUTO_CAPTIONS.editedEmpty, busy }, state, parts);
}

/** The uploader's view of a video that takes captions: an open form in the list's place, else the empty area or the list under the automatic captions' line or card. */
function changeView(state: AreaState, parts: ViewParts): AreaView {
  const { form, out } = state;
  const { rows } = parts;
  const notice = noticeOf(state);
  const card = notice !== null && notice.kind === "card" ? notice.card : null;
  // An open form hides the settings and the lines, as it hides the list (U5 a).
  if (form !== null) return { kind: "form", card, form: formView(form, rows, out !== null && out.kind === "save", formNotesOf(parts)) };
  const busy = out !== null;
  const auto = autoView(parts, true);
  if (rows.length === 0) return withLanguages({ kind: "empty", card, auto, busy }, state, parts);
  const canAdd = rows.length < CAPTION_LANGUAGES_MAX;
  const countLine = canAdd ? languagesText(rows.length) : CAPTIONS_AREA.full;
  const shownRowViews = rows.map((row) => rowView(row, parts, true));
  return withLanguages({ kind: "list", notice, auto, rows: shownRowViews, canAdd, countLine, belongs: belongsOf(parts), busy }, state, parts);
}

/**
 * What the area shows, top to bottom: the automatic captions' line or card, at most one notice,
 * then one body. Nothing before a read lists captions, or for a co-tutor when there are no rows; a
 * co-tutor otherwise sees the rows with no button, under the news lines and an edited video's E4
 * line, with no card and no form. An edited video (a list with no caption length) shows its rows
 * with Remove only. An open form stands in the list's place, with no line or card above it. A card
 * of C4 a to f, with the form gone, has the list under it, so a tutor with no better file at hand
 * still sees the rows. No saved or removed note over the empty area. While the area has the caption languages (FB-LANGS), the
 * settings sit under the title and the translations' lines after the automatic captions' line or card (L1, L2).
 */
export function captionsAreaView(state: AreaState, now: number): AreaView {
  const { listed } = state;
  if (listed === null) return NONE;
  const parts: ViewParts = {
    rows: shownRows(listed, state.changes), auto: shownAuto(state), edited: isEdited(listed), now, languages: languagesOf(state, listed.captionLanguages),
  };
  if (!listed.canChange) return lockedView(parts);
  return parts.edited ? editedView(state, parts) : changeView(state, parts);
}

/** The caption languages the area has, as shown and as saved, or null without them (the read's part, with the answers since). */
function languagesOf(state: AreaState, read: CaptionLanguages | undefined): Languages | null {
  const saved = shownLanguagesOf(read ?? null, state.answers ?? [], null);
  const shown = shownLanguages(state);
  return saved === null || shown === null ? null : { shown, saved };
}
