// The caption languages' words (board row FB-LANGS), from the approved caption-languages mock (frames
// L1 to L5, approved by the product owner on 11 Dec), so the Captions area draws strings that are
// tested here and writes none of its own. Apostrophes are straight, as the mock writes them. L6 is the
// learner's player, whose mark the server adds to a translated track's name, and L7's words, for a
// lecture spoken in Spanish, are Part E's, a later round, so neither is here. The words the mock
// reuses from the approved captions and automatic-captions mocks are caption-words.ts's, imported and
// never written again: here C2 d's line, A3 c's no-tries line and its edited video's form (S3), C4 m's
// Try again and C5 a's Keep the captions; the cards the settings show when a change can't be saved,
// C4 h's, C4 i's and the refused Remove's, come from captionCard by their keys. This module imports
// caption-words.ts, so caption-words.ts must never import it: in a cycle one side's words would still
// be undefined while the other loads. That is why L4's Translate again is written there (task D3): a
// signed-out card there names it, and this module reads it from there.
import {
  AUTO_CAPTIONS, TRANSLATE_AGAIN, captionCountText, removeQuestion, replacesAllText, type CardAction, type CardWords,
} from "@/lib/captions/caption-words";

// The name C2 d's line and C5 a's question take for Spanish: the app's list's English name for es.
const SPANISH = "Spanish";
// L4 c's title.
const TRANSLATE_AGAIN_TITLE = "Translate the Spanish captions again?";
// L5's title, the red card's first line.
const FAILED_TITLE = "Couldn't translate the Spanish captions.";

/** The words that never change, each under the frame that draws it (L1 to L4). */
export const CAPTION_LANGUAGE_WORDS = Object.freeze({
  // L1: the settings' two labels, the spoken language's hint after its locked box, and the languages
  // to come, greyed, with the tab bar's chip.
  spokenIn: "Spoken in",
  makeIn: "Make captions in",
  spokenLocked: "Can't be unticked: it's the spoken language.",
  moreLanguages: "More languages",
  comingLater: "Coming later",
  // L1: the line under the boxes, worked out from the ticks, a sentence each (L1 c; L3's notes).
  fromSound: "English captions are made from the video's sound.",
  translatedFrom: "Spanish captions are translated from the English ones.",
  // L1, L2 a and L5 c: the grey waiting line.
  waiting: "Spanish captions will be translated once the English captions are made.",
  // L2 b and L4 b: the translating line, with A1's spinner.
  translating: "Spanish captions are being translated from the English ones.",
  // L2's notes: the Add form's note when Spanish is chosen, by A1 c's rule.
  formNote: "Spanish captions will be translated automatically. Yours will be used instead.",
  // L3 a: the Spanish row's chip and the reminder under it.
  chip: "Translated",
  reminder: "Translated by machine from the English captions, so names and terms can be wrong. Check them in the editor.",
  // L3 b: Remove's last sentence for Spanish made by machine, after C5 a's first.
  tickAgain: "To bring them back, tick Spanish again.",
  // L4 a: the line in the reminder's place once English changed, its button, and the button's name
  // to a screen reader; L4 c's question confirms with the button's words.
  stale: "The English captions have changed since these were translated.",
  translateAgain: TRANSLATE_AGAIN,
  translateAgainLabel: "Translate the Spanish captions again",
});

/** The note when a read shows the Spanish row arrive (L3 a), counted as C3's result counts a file's, as A2 a's note is (madeText). */
export const translatedText = (cueCount: number): string => `Spanish captions translated: ${captionCountText(cueCount)}.`;

/** L4 c's question, in the shape the app's confirm box takes: Keep the captions first, in the primary style. */
export type TranslateAgainQuestion = {
  readonly title: string; readonly message: string; readonly confirm: string; readonly cancel: string; readonly danger: false;
};

/**
 * Translate again's question (L4 c), asked first where the tutor saved the translated Spanish in the
 * editor, since a new translation replaces their changes: its title, C2 d's line for the Spanish
 * captions as they are now, Translate again, and C5 a's Keep the captions.
 */
export function translateAgainQuestion(cueCount: number): TranslateAgainQuestion {
  return Object.freeze({
    title: TRANSLATE_AGAIN_TITLE,
    message: replacesAllText(cueCount, SPANISH),
    confirm: CAPTION_LANGUAGE_WORDS.translateAgain,
    cancel: removeQuestion(SPANISH).cancel,
    danger: false,
  });
}

/** A frozen red card, as A3's for English is. */
const redCard = (lines: readonly string[], actions: readonly CardAction[] = []): CardWords =>
  Object.freeze({ tone: "red", lock: false, lines: Object.freeze([...lines]), actions: Object.freeze([...actions]) });

/**
 * L5's card for a translation, as A3's is for English (AUTO_CAPTIONS), the uploader's and never a
 * co-tutor's: Try again while a try is left, its button in C4 m's words; A3 c's second line once none
 * is, true for either cap (L5's notes), in S3's form on an edited video, which takes no upload; and
 * the title alone where a refusal takes the button away. The second lines are read from A3's own
 * no-tries cards, where they are written.
 */
export const TRANSLATION_CARDS = Object.freeze({
  // L5 a
  failed: redCard([FAILED_TITLE], ["try_again"]),
  // L5 b
  failedFinal: redCard([FAILED_TITLE, AUTO_CAPTIONS.failedFinal.lines[1]]),
  // L5 b on an edited video (S3)
  failedFinalEdited: redCard([FAILED_TITLE, AUTO_CAPTIONS.failedFinalEdited.lines[1]]),
  // U3 (a): too long for one day's characters, which no try would pass
  failedRefused: redCard([FAILED_TITLE]),
});
