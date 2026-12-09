// The Captions area's words (plan task 5.1e), from the approved captions mock (frames C1 to C5), so
// the screen draws strings that are tested here and writes none of its own. Apostrophes are
// straight, as the mock writes them. Some forms are composed from the drawn ones, for the product
// owner's veto: the singulars and plurals of the counts, a comma in the thousands (as the mock
// writes 20,000), the two middle forms of "Updated", sizes in KB and MB, and the line for a Replace
// in card n. A refused Remove has no approved frame yet: its cards are stopgaps that hold approved
// sentences and nothing else, until that frame is drawn.
import { CAPTION_LANGUAGES_MAX, languageName } from "@/lib/captions/caption-languages";
import { CAPTION_NAME_MAX } from "@/lib/captions/caption-name";
import { formatClock } from "@/lib/courses/transcript";
import { clockText, dayText, sizeText } from "@/lib/uploads/upload-words";

/** The mock's separator between the parts of a line. */
export const CAPTION_DOT = " \u00b7 ";

/**
 * The name a sentence, a heading or a button's label uses for a language: the list's English name
 * for its code, and the name learners see for a code outside the list.
 */
export const sentenceName = (code: string, label: string): string => languageName(code) ?? label;

// A count's digits with a comma before each group of three from the right, as the mock writes
// 20,000. By hand, never with toLocaleString, which follows the machine's locale.
const grouped = (count: number): string => String(count).replace(/\B(?=(?:\d{3})+$)/g, ",");

/** How many captions a file holds: "812 captions", "1 caption", "1,204 captions". */
export function captionCountText(count: number): string {
  return count === 1 ? "1 caption" : `${grouped(count)} captions`;
}

/** How many of the languages a video may have are taken: "2 of 10 languages". */
export function languagesText(count: number): string {
  return `${count} of ${CAPTION_LANGUAGES_MAX} languages`;
}

/** The area around the list (C1, C3 and the co-tutor's lock line). */
export const CAPTIONS_AREA = Object.freeze({
  title: "Captions",
  empty: "No captions yet. Add a .vtt or .srt file, and learners can turn captions on in the video player.",
  add: "Add captions",
  intro: "Learners can turn these on in the video player. Each learner starts with them off.",
  edit: "Edit",
  replace: "Replace",
  remove: "Remove",
  addAnother: "Add another language",
  full: `${languagesText(CAPTION_LANGUAGES_MAX)}. Remove one to add another.`,
  belongs: "Captions belong to this video. If you replace the video, the new one starts with no captions.",
  locked: "Only the video's uploader or a university admin can change these captions.",
});

/** The form (C2). */
export const CAPTION_FORM = Object.freeze({
  add: "Add captions",
  chooseAnother: "Choose another file",
  fileHint: "A .vtt or .srt subtitle file, up to 1 MB.",
  language: "Language",
  languageHint: "Picked from your browser's language. Change it if the file is in another language.",
  name: "Name learners see",
  nameHint: "Shown in the video player's captions menu.",
  nameEmpty: "Type the name learners see in the captions menu.",
  upload: "Upload captions",
  replace: "Replace captions",
  cancel: "Cancel",
  uploading: "Uploading\u2026",
  checking: "Checking the file and saving it.",
  added: "added",
});

/** What a card's buttons read (C4 a, m and o). */
export const CARD_BUTTONS = Object.freeze({ choose: "Choose another file", retry: "Try again", reload: "Reload course" });

/**
 * When a file was last uploaded, replaced or saved in the editor (C3's note): just now, minutes
 * ago, today's time, then the date, in the tutor's own time. Null for a time that doesn't read. A
 * time ahead of now, as from a clock that runs behind, reads as just now.
 */
export function updatedText(updatedAt: string, now: number): string | null {
  const at = Date.parse(updatedAt);
  if (!Number.isFinite(at)) return null;
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  return `Updated ${today ? clockText(at) : dayText(at)}`;
}

/** A caption file's size: whole KB, at least 1 for a file with anything in it, until they reach 1024; then whole MB. */
export function captionSizeText(bytes: number): string {
  if (bytes === 0) return "0 KB";
  const kb = Math.round(bytes / 1024);
  return kb < 1024 ? `${Math.max(1, kb)} KB` : sizeText(bytes);
}

/** C2's count beside the name: "7 / 40". */
export const nameCountText = (length: number): string => `${length} / ${CAPTION_NAME_MAX}`;

/** C2 e's line for a name that is too long. */
export const nameTooLongText = (length: number): string => `Names can be up to ${CAPTION_NAME_MAX} characters. This one has ${length}.`;

/** What a row's three buttons say to a screen reader, so each says which language it acts on (C3's note). */
export function rowLabels(name: string): { readonly edit: string; readonly replace: string; readonly remove: string } {
  return Object.freeze({ edit: `Edit the ${name} captions`, replace: `Replace the ${name} captions`, remove: `Remove the ${name} captions` });
}

/** C2 d's heading. */
export const replaceHeading = (name: string): string => `Replace the ${name} captions`;

/** C2 d's one line, which says what a Replace takes away, so it needs no confirm box. The sentence stays as drawn for a count of 1. */
export const replacesAllText = (count: number, name: string): string =>
  `This replaces all ${grouped(count)} ${name} captions, with any changes made to them in the editor.`;

/** C3's line for captions that start after the video ends; the singular is composed from the drawn plural. */
const afterEndLine = (count: number): string =>
  count === 1 ? "1 was left out because it starts after the video ends." : `${grouped(count)} were left out because they start after the video ends.`;

/** C3's line for captions with no length; the plural is composed from the drawn singular. */
const noLengthLine = (count: number): string =>
  count === 1
    ? "1 was left out because its end time isn't after its start time."
    : `${grouped(count)} were left out because their end times aren't after their start times.`;

/** C3's result: what was saved, then each kind of left-out caption, only when there is one. */
export function savedLines(name: string, cueCount: number, afterEnd: number, noLength: number): readonly string[] {
  return Object.freeze([
    `${name} captions saved: ${captionCountText(cueCount)}.`,
    ...(afterEnd > 0 ? [afterEndLine(afterEnd)] : []),
    ...(noLength > 0 ? [noLengthLine(noLength)] : []),
  ]);
}

/** C5 b's note. */
export const removedText = (name: string): string => `${name} captions removed.`;

/** C5 a's question, in the shape the app's confirm box takes: Cancel first, in the danger style. */
export type RemoveQuestion = { readonly title: string; readonly message: string; readonly confirm: string; readonly cancel: string; readonly danger: true };

export function removeQuestion(name: string): RemoveQuestion {
  return Object.freeze({
    title: `Remove the ${name} captions?`,
    message: "Learners who open the lesson from now on won't see them. To bring them back, upload the file again.",
    confirm: "Remove captions",
    cancel: "Keep the captions",
    danger: true,
  });
}

/** A language as the Language field's list reads it: its name and its code, or its name and "added" once it has captions. */
export const optionLabel = (name: string, code: string, added: boolean): string => `${name}${CAPTION_DOT}${added ? CAPTION_FORM.added : code}`;

export type CardTone = "red" | "amber";
export type CardAction = "choose" | "retry" | "reload";
/** A card's words. lock: the card draws a lock where the others draw the alert circle (C4 l, mock:997). */
export type CardWords = { readonly tone: CardTone; readonly lock: boolean; readonly lines: readonly string[]; readonly actions: readonly CardAction[] };
/** Every card the area shows: C4's, under the reason that brings each, and the stopgaps for a refused Remove. */
export type CaptionCardKey =
  | "caption_no_cues" | "caption_not_utf8" | "caption_too_large" | "file_too_big" | "caption_too_many_cues" | "caption_long_text"
  | "caption_none_inside" | "caption_too_many_languages" | "limited" | "captions_off" | "wrong_state" | "caption_not_uploader" | "failed"
  | "signed_out" | "lesson_gone"
  | "remove_not_uploader" | "remove_off" | "remove_lesson_gone" | "remove_failed" | "remove_signed_out";

const NO_ACTIONS: readonly CardAction[] = [];
const CHOOSE: readonly CardAction[] = ["choose"];

/** A frozen card: its first line is its bold title. */
const card = (tone: CardTone, lines: readonly string[], actions: readonly CardAction[] = NO_ACTIONS, lock = false): CardWords =>
  Object.freeze({ tone, lock, lines: Object.freeze([...lines]), actions: Object.freeze([...actions]) });

// Sentences more than one card holds.
const SWITCHED_OFF = "Captions are switched off right now.";
const LESSON_GONE = "This lesson is gone, or you can no longer change it.";
const UPLOADER_ONLY = "Only the video's uploader or a university admin can change its captions.";
const CHECK_CONNECTION = "Check your connection and try again.";
const signInAndPress = (button: string): string => `Sign in again in a new tab, then come back and press ${button}.`;

// The cards whose words never change. A record over every key but f's and n's, so the compiler
// insists that each has its words.
const FIXED_CARDS: Readonly<Record<Exclude<CaptionCardKey, "caption_none_inside" | "signed_out">, CardWords>> = Object.freeze({
  // C4 a
  caption_no_cues: card("red", ["That file has no captions in it.", "Use a .vtt or .srt subtitle file."], CHOOSE),
  // C4 b
  caption_not_utf8: card("red", ["That file isn't UTF-8 text.", "Save it as UTF-8 and try again. Most subtitle tools offer this when they save or export."], CHOOSE),
  // C4 c, the first card: the server's limit on the captions once cleaned
  caption_too_large: card("red", [
    "This file's captions come to more than 1 MB.", "Captions can be up to 1 MB in each language. Check that it's the subtitle file for this video.",
  ], CHOOSE),
  // C4 c, the second card: a body over the route's 2 MB cap, refused before it is sent, or by the route's 413
  file_too_big: card("red", [
    "This file is too big for captions.", "Subtitle files are usually well under 1 MB. Check that it's the subtitle file for this video.",
  ], CHOOSE),
  // C4 d
  caption_too_many_cues: card("red", [
    "This file has more than 20,000 captions.", "A video can have up to 20,000. Check that it's the subtitle file for this video.",
  ], CHOOSE),
  // C4 e
  caption_long_text: card("red", [
    "A caption in this file is over 500 characters.", "Captions can be up to 500 characters each. Shorten it in your subtitle tool, then upload the file again.",
  ], CHOOSE),
  // C4 h
  caption_too_many_languages: card("red", [
    `This video already has captions in ${CAPTION_LANGUAGES_MAX} languages.`, "That's the most it can have. Remove one to add another.",
  ]),
  // C4 i
  limited: card("amber", ["You've tried to change captions 10 times in the last minute.", "That's the most for one minute. Try again in a minute."]),
  // C4 j
  captions_off: card("amber", [SWITCHED_OFF, "This file wasn't saved. Try again later."]),
  // C4 k
  wrong_state: card("amber", ["The lesson's video changed, so this file wasn't saved.", "Captions can be added once the lesson's video is ready."]),
  // C4 l
  caption_not_uploader: card("red", [UPLOADER_ONLY, "This file wasn't saved."], NO_ACTIONS, true),
  // C4 m
  failed: card("red", ["Couldn't save the captions.", CHECK_CONNECTION], ["retry", "choose"]),
  // C4 o
  lesson_gone: card("red", [LESSON_GONE, "This file wasn't saved. Reload the course to see it as it is now."], ["reload"]),
  // A refused Remove's stopgaps: l's first line; j's without "This file wasn't saved."; o's the same
  // way; m's second line; and n's second line with the button the mock names for a remove.
  remove_not_uploader: card("red", [UPLOADER_ONLY], NO_ACTIONS, true),
  remove_off: card("amber", [SWITCHED_OFF, "Try again later."]),
  remove_lesson_gone: card("red", [LESSON_GONE, "Reload the course to see it as it is now."], ["reload"]),
  remove_failed: card("red", [CHECK_CONNECTION]),
  remove_signed_out: card("amber", [signInAndPress(CAPTIONS_AREA.remove)]),
});

/**
 * A card's words. Two depend on where they show. C4 f names the video's length, and leaves it out
 * when it isn't known, since the server then measures against its own fallback. C4 n names the
 * button to press once signed in again: the open form's own.
 */
export function captionCard(key: CaptionCardKey, details: { readonly durationMs: number | null; readonly mode: "add" | "replace" }): CardWords {
  if (key === "caption_none_inside") {
    const { durationMs } = details;
    const check = "Check that this file is for this video.";
    const line = durationMs !== null && durationMs > 0 ? `The video is ${formatClock(durationMs / 1000)} long. ${check}` : check;
    return card("red", ["None of this file's captions fall inside the video.", line], CHOOSE);
  }
  if (key === "signed_out") {
    const button = details.mode === "replace" ? CAPTION_FORM.replace : CAPTION_FORM.upload;
    return card("amber", ["You were signed out, so this file wasn't saved.", signInAndPress(button)]);
  }
  return FIXED_CARDS[key];
}
