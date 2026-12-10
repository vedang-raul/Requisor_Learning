import { formatClock } from "@/lib/courses/transcript";
import { timeText, type ListProblem, type TypedTextProblem, type TypedTimeProblem } from "@/lib/media/caption-edits";
import { clockText } from "@/lib/uploads/upload-words";

// Every word the caption editor shows (plan task 5.2b), quoted from the approved captions mock
// (frames C6 and C7, outside the repo, so tests/unit/captions/caption-editor-words.test.ts holds the
// literals). One module, so a change of wording is one edit. Some forms are composed from a drawn
// one, for the product owner's veto: CE1 to CE12, each named in the test. Apostrophes are straight,
// and the middle dot and the ellipsis are escapes, so the file stays ASCII. No React and no "use
// client": the editor's state and its screen both read these. It runs in the browser, Safari 15
// included: no lookbehind, no regex v flag, and none of .at, findLast, findLastIndex, toSorted,
// Object.hasOwn or isWellFormed. Every string goes on screen as React text or an input's value,
// never as HTML. The records are frozen so no caller can change the words another reads, as
// upload-words.ts's frames are.
//
// CardWords here is the editor's card, {tone, icon, title, body, buttons}; caption-words.ts has a
// card of its own with the same name and another shape. No file imports both.

/** How a save was refused, in the editor's own terms (C7 a, e, f, g, h, i, m, j). */
export type SaveFailure = "stale" | "not_allowed" | "lesson_gone" | "video_changed" | "captions_off" | "limited" | "signed_out" | "failed";
/** How a load ended without captions (C6 f, its line for the read limit, C7 o). */
export type LoadFailure = "failed" | "limited" | "gone";
/** What a card's button does: load again after a stale save, save again, load again after a failed load, or close the editor. */
export type CardDoes = "reload" | "save" | "retryLoad" | "close";
export type CardButton = { readonly label: string; readonly does: CardDoes; readonly primary: boolean };
export type CardWords = {
  readonly tone: "red" | "amber";
  readonly icon: "alert" | "lock";
  readonly title: string;
  readonly body: string;
  readonly buttons: readonly CardButton[];
};
/** A question for the app's confirm box, in its danger style, Cancel first. */
export type Question = { readonly title: string; readonly message: string; readonly cancel: string; readonly confirm: string };

/** The editor's fixed words. */
export const EDITOR_WORDS = Object.freeze({
  title: "Edit captions",
  /** Between the title and its second part, and inside that part. */
  dot: " \u00b7 ",
  close: "Close",
  untilYouSave: "Nothing changes for learners until you save.",
  previewNote: "The video shows your changes as you type, before you save.",
  timesHint: "Times are minutes, seconds and thousandths.",
  /** The list's column heads. */
  heads: Object.freeze(["#", "Start", "End", "Caption"]),
  discard: "Discard changes",
  save: "Save captions",
  saving: "Saving\u2026",
  reloaded: "Reloaded. These are the latest captions.",
});

/** The lines a row can show under its fields (C6 a to c). */
export const ROW_WORDS = Object.freeze({
  showingNow: "Showing now",
  overlaps: "Starts before the caption above ends, so both show at once.",
  newCaption: "New caption, starting at the playhead.",
  unreadable: "Use a time like 2:58.200.",
  endFirst: "The end must be after the start.",
  endsAfterVideo: "This caption ends after the video.",
  noWords: "Type the caption, or delete it.",
});

/** C7 k: what is wrong with the whole list, shown in the save bar in place of the counts. */
export const LIST_PROBLEMS: Readonly<Record<ListProblem, string>> = Object.freeze({
  no_cues: "There must be at least one caption. To take them all away, close the editor and use Remove.",
  too_many: "There are more than 20,000 captions, the most a video can have. Delete some to save.",
  too_large: "These captions come to more than 1 MB, the most a video can have. Delete some to save.",
});

const button = (label: string, does: CardDoes, primary: boolean): CardButton => Object.freeze({ label, does, primary });
const NO_BUTTONS: readonly CardButton[] = Object.freeze([]);

const card = (tone: CardWords["tone"], title: string, body: string, buttons = NO_BUTTONS, icon: CardWords["icon"] = "alert"): CardWords =>
  Object.freeze({ tone, icon, title, body, buttons });

/**
 * The card for each refused save. Of the cards beside the counts (C7 e to j and m), only the failed
 * save has a button: Try again, which saves again (mock:1408). The stale card (C7 a) stands alone
 * in the bar, with Reload captions.
 */
export const SAVE_CARDS: Readonly<Record<SaveFailure, CardWords>> = Object.freeze({
  stale: card("amber", "These captions were changed somewhere else.", "Reload them, then make your changes again.", Object.freeze([
    button("Reload captions", "reload", true),
  ])),
  not_allowed: card("red", "Only the video's uploader or a university admin can change its captions.", "Your changes weren't saved.", NO_BUTTONS, "lock"),
  lesson_gone: card("red", "This lesson is gone, or you can no longer change it.", "Your changes weren't saved. Close the editor, then reload the course."),
  video_changed: card("amber", "The lesson's video changed, so your changes weren't saved.", "Close the editor to see the video as it is now."),
  captions_off: card("amber", "Captions are switched off right now.", "Your changes weren't saved. Try again later."),
  limited: card("amber", "You've tried to change captions 10 times in the last minute.", "That's the most for one minute. Try again in a minute."),
  // Y26: getting a session back ends this page and the changes with it, and so does coming back to this tab, whose session
  // is read again when it shows (Y27), so the second line has them copied out first.
  signed_out: card(
    "amber",
    "You were signed out, so your changes weren't saved.",
    "Copy out any changes you want to keep now: leaving this tab, or opening the app in another one, ends this page, and your changes with it. Then sign in again and make them again.",
  ),
  failed: card("red", "Couldn't save the captions.", "Check your connection and try again. Your changes are still here.", Object.freeze([
    button("Try again", "save", true),
  ])),
});

const CLOSE_BUTTON = button(EDITOR_WORDS.close, "close", false);
const LOAD_AGAIN: readonly CardButton[] = Object.freeze([button("Try again", "retryLoad", true), CLOSE_BUTTON]);

/** The card that takes the list's place when a load ends without captions. */
export const LOAD_CARDS: Readonly<Record<LoadFailure, CardWords>> = Object.freeze({
  failed: card("red", "Couldn't load the captions.", "Check your connection and try again.", LOAD_AGAIN),
  // CE11: the read limit's second line, which mock:1249 gives in a note and no frame draws.
  limited: card("red", "Couldn't load the captions.", "Try again in a minute.", LOAD_AGAIN),
  gone: card(
    "amber",
    "These captions are no longer there.",
    "Someone may have removed them, or replaced the video. Close the editor to see the lesson as it is now.",
    Object.freeze([CLOSE_BUTTON]),
  ),
});

// A count's digits with a comma before each group of three from the right, as the mock writes
// 20,000 (CE7). By hand, as caption-words.ts writes its own, never with toLocaleString, which
// follows the machine's locale.
const countText = (count: number): string => String(count).replace(/\B(?=(?:\d{3})+$)/g, ",");

/**
 * The title's second part: the language and the lesson, each trimmed, leaving out an empty one, so
 * a lesson with no title yet shows the language alone (CE8). The names are code's to get right: the
 * screen passes text it resolved.
 */
export const subtitleOf = (languageName: string, lessonTitle: string): string =>
  [languageName, lessonTitle].map((name) => name.trim()).filter((name) => name !== "").join(EDITOR_WORDS.dot);

/** Add's label: the playhead in whole seconds, as a player's clock shows it, and an hour form past one (CE12). */
export const addLabel = (seconds: number): string => `Add a caption at ${formatClock(seconds)}`;

/** How many captions the list holds: "812 captions", "1 caption" (CE1), "1,204 captions" (CE7). */
export const countLine = (count: number): string => (count === 1 ? "1 caption" : `${countText(count)} captions`);

/** C6 e: the line in the list's place while the captions load. */
export const loadingLine = (languageName: string): string => `Loading the ${languageName} captions\u2026`;

/** A row's play button, for screen readers: the start as it is typed, whatever is typed (CE9). */
export const playLabel = (startAsTyped: string): string => `Play from ${startAsTyped.trim()}`.trim();

/** A row's delete button, with the row's number in plain digits, as the number column shows it: it names a row, it doesn't count. */
export const deleteLabel = (number: number): string => `Delete caption ${String(number)}`;

/**
 * C6 b's line for a time problem. An end that can't be read gets the start's line (N1). When the
 * video's length isn't known, the end was checked against the server's fallback, which is no time
 * to tell a tutor, so the line leaves the time out (mock:1248); over an hour it takes the hour form (CE10).
 */
export function timeProblemLine(problem: TypedTimeProblem, lengthMs: number, lengthKnown: boolean): string {
  switch (problem) {
    case "unreadable_start":
    case "unreadable_end":
      return ROW_WORDS.unreadable;
    case "end_first":
      return ROW_WORDS.endFirst;
    case "past_the_end":
      return lengthKnown ? `The video ends at ${timeText(lengthMs / 1000)}. End this caption by then.` : ROW_WORDS.endsAfterVideo;
  }
}

/** C6 b's line for a words problem; the count takes a comma from a thousand on (CE7). */
export const textProblemLine = (problem: TypedTextProblem, characters: number): string =>
  problem === "empty_text" ? ROW_WORDS.noWords : `Captions can be up to 500 characters. This one has ${countText(characters)}.`;

/** The save bar's count of changes not saved: "3 changes not saved", "1 change not saved" (CE2). */
export const changesLine = (count: number): string => (count === 1 ? "1 change not saved" : `${countText(count)} changes not saved`);

/** The save bar's count of captions to fix: "1 caption needs fixing", "2 captions need fixing" (CE3). */
export const fixingLine = (count: number): string => (count === 1 ? "1 caption needs fixing" : `${countText(count)} captions need fixing`);

/** C7 d's line after a save, with the app's clock in the tutor's local time, where the frame draws "10:42" (CE6). */
export const savedLine = (at: number): string => `All changes saved at ${clockText(at)}.`;

/** C7 l: asked before Close leaves changes not saved (CE5 for one change). */
export function leaveQuestion(count: number, languageName: string): Question {
  const message = count === 1
    ? `Your 1 change to the ${languageName} captions isn't saved. It'll be lost.`
    : `Your ${countText(count)} changes to the ${languageName} captions aren't saved. They'll be lost.`;
  return { title: "Leave without saving?", message, cancel: "Keep editing", confirm: "Leave" };
}

/** C7 n: asked before Discard puts the captions back (CE4 for one change). */
export function discardQuestion(count: number, languageName: string): Question {
  return {
    title: count === 1 ? "Discard your 1 change?" : `Discard your ${countText(count)} changes?`,
    message: `The ${languageName} captions go back to how they were last saved.`,
    cancel: "Keep editing",
    confirm: EDITOR_WORDS.discard,
  };
}
