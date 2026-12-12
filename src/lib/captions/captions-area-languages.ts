// The caption languages' rules in the tutor's Captions area (board row FB-LANGS, task D3; the approved
// caption-languages mock, frames L1 to L5, approved by the product owner on 11 Dec, and the design's
// sections 3.6 and 3.7): what ticking or unticking a language sends, what Try again and Translate again
// send, where each answer leaves the area, the languages the area shows, and when a read shows a
// translated row arrive. Pure, plain data in and out, and nothing of the area's own state: captions-area.ts
// keeps that state, imports this file, and hands each event here for its rule, so this file needs only
// types from elsewhere and the two make no cycle. The server decides every press: these rules only pick
// the request, and read its answer by the codes caption-language-requests.ts gives (task D5).
import { AUTO_LANGUAGES, isAutoLanguage, type AutoLanguage } from "@/lib/media/auto-languages";
import type { CaptionCardKey } from "@/lib/captions/caption-words";
import type { CaptionLanguages, CaptionLanguageTranslation, CaptionTranslation } from "@/lib/uploads/types";

/** Why the settings route refused a change: its own code where it sends one, else what the status says (design 7.1). */
export type SettingsRefusal =
  | "caption_too_many_languages" | "stale" | "wrong_state" | "translation_off" | "auto_captions_off" | "captions_off" | "caption_not_uploader"
  | "signed_out" | "lesson_gone";

/** A settings change's answer. saved carries the route's new part, read as the status route's is. */
export type SettingsOutcome =
  | { readonly kind: "saved"; readonly captionLanguages: CaptionLanguages }
  | { readonly kind: "refused"; readonly reason: SettingsRefusal }
  | { readonly kind: "limited"; readonly retryAfterMs: number | null }
  | { readonly kind: "failed" }
  | { readonly kind: "aborted" };

/** Why the translate route refused a press: its own code where it sends one, else what the status says (design 7.2). */
export type TranslateRefusal =
  | "stale" | "wrong_state" | "caption_edited_video" | "caption_too_many_languages" | "translation_active" | "translation_limit" | "translation_exists"
  | "translation_refused" | "translation_off" | "auto_captions_off" | "captions_off" | "caption_not_uploader" | "signed_out" | "lesson_gone";

/** A press's answer. translating carries the language's entry the route answered, for the language asked, in that state. */
export type TranslateOutcome =
  | { readonly kind: "translating"; readonly translation: CaptionLanguageTranslation }
  | { readonly kind: "refused"; readonly reason: TranslateRefusal }
  | { readonly kind: "limited"; readonly retryAfterMs: number | null }
  | { readonly kind: "failed" }
  | { readonly kind: "aborted" };

/** The button a translate press came from: L5 a's Try again, or a stale row's Translate again (L4 a). */
export type TranslateButton = "try_again" | "translate_again";

/** A caption row as these rules read it; captions-area.ts's CaptionRow is one. */
export type LanguageRow = {
  readonly language: string; readonly cueCount: number; readonly revision?: string; readonly translation?: CaptionTranslation;
};

/**
 * An answer the area shows until a read sent after it lists the captions: a settings change's saved part, a press's
 * entry for its language, or the untick a Remove makes on the server (design 3.3). Each is applied in the order it came.
 */
export type LanguageAnswer =
  | { readonly kind: "settings"; readonly part: CaptionLanguages; readonly at: number }
  | { readonly kind: "translation"; readonly entry: CaptionLanguageTranslation; readonly at: number }
  | { readonly kind: "untick"; readonly language: string; readonly at: number };

/** What a call that is out does to the ticks meanwhile: a settings change shows its own, and a Remove its untick. */
export type PendingTicks = { readonly ticked: readonly AutoLanguage[] } | { readonly unticks: string } | null;

/** What an untick sends: the settings change without the language, or Remove, which unticks it on the server too. */
export type UntickPress = { readonly kind: "settings"; readonly languages: readonly AutoLanguage[] } | { readonly kind: "remove" };

/** What a press sends: { revision } names the translated file to replace, and null sends {}. */
export type TranslateRequest = { readonly revision: string | null };

/** Where a settings change's answer leaves the area: its saved part, or a card under the settings, null for none. */
export type SettingsPlace = { readonly part: CaptionLanguages } | { readonly card: CaptionCardKey | null };

/** Where a press's answer leaves the area: its language's entry changed (null when there is none to change), or a card, null for none. */
export type TranslatePlace = { readonly entry: CaptionLanguageTranslation | null } | { readonly card: CaptionCardKey | null };

/** What arrivedCueCount compares: the languages and the rows a state shows. */
export type LanguagesSeen = { readonly part: CaptionLanguages | null; readonly rows: readonly LanguageRow[] };

const REMOVE: UntickPress = Object.freeze({ kind: "remove" });
const FIRST_TRY: TranslateRequest = Object.freeze({ revision: null });
const NO_CARD = Object.freeze({ card: null });

const isTicked = (part: CaptionLanguages, language: string): boolean => part.ticked.some((code) => code === language);
const rowOf = (rows: readonly LanguageRow[], language: string): LanguageRow | undefined => rows.find((row) => row.language === language);
const entryOf = (part: CaptionLanguages, language: string): CaptionLanguageTranslation | undefined =>
  part.translations.find((entry) => entry.language === language);

/** The part with a language unticked and its entry gone, as the server's untick and Remove do; never the spoken language. */
function withoutLanguage(part: CaptionLanguages, language: string): CaptionLanguages {
  if (language === part.spoken || !isTicked(part, language)) return part;
  return { ...part, ticked: part.ticked.filter((code) => code !== language), translations: part.translations.filter((entry) => entry.language !== language) };
}

function withAnswer(part: CaptionLanguages | null, answer: LanguageAnswer): CaptionLanguages | null {
  if (answer.kind === "settings") return answer.part;
  if (part === null) return null;
  if (answer.kind === "untick") return withoutLanguage(part, answer.language);
  const { entry } = answer;
  return { ...part, translations: part.translations.map((one) => (one.language === entry.language ? entry : one)) };
}

/**
 * The languages the area shows: the read's, with each answer since applied in the order it came, then what a call that
 * is out does to the ticks. A settings change shows its own ticks while it saves (the box moved; a refusal puts it
 * back), with the entries of the languages still ticked; a Remove shows its language unticked.
 */
export function shownLanguagesOf(read: CaptionLanguages | null, answers: readonly LanguageAnswer[], pending: PendingTicks): CaptionLanguages | null {
  const answered = answers.reduce(withAnswer, read);
  if (answered === null || pending === null) return answered;
  if ("unticks" in pending) return withoutLanguage(answered, pending.unticks);
  const { ticked } = pending;
  return { ...answered, ticked, translations: answered.translations.filter((entry) => ticked.includes(entry.language)) };
}

/** The ticked languages a tick asks for, in the list's order, or null: only an automatic language that isn't ticked can be. */
export function tickedWith(part: CaptionLanguages, language: string): readonly AutoLanguage[] | null {
  if (!isAutoLanguage(language) || isTicked(part, language)) return null;
  return AUTO_LANGUAGES.filter((code) => code === language || isTicked(part, code));
}

/**
 * Whether unticking the language removes its captions: its row was made by machine, or the tutor saved it in the editor
 * (design 3.2, classes 1 and 2). The untick then asks L3 b's question first and goes as Remove, since a settings change
 * never removes captions (design 3.3).
 */
export function untickRemoves(rows: readonly LanguageRow[], language: string): boolean {
  const row = rowOf(rows, language);
  return row !== undefined && row.translation !== undefined;
}

/** Whether Translate again asks L4 c's question first: the row is a translation the tutor saved in the editor, whose changes it replaces. */
export function translateAsks(rows: readonly LanguageRow[], language: string): boolean {
  const row = rowOf(rows, language);
  return row !== undefined && row.translation !== undefined && !row.translation.machine;
}

/**
 * What unticking the language sends, or null: never the spoken language's box (L1), nor one that isn't ticked. With no
 * file, or the tutor's own (kept: design 3.3), the settings change; with captions made by machine or saved from them, Remove.
 */
export function untickPress(part: CaptionLanguages, rows: readonly LanguageRow[], language: string): UntickPress | null {
  if (language === part.spoken || !isTicked(part, language)) return null;
  return untickRemoves(rows, language) ? REMOVE : { kind: "settings", languages: part.ticked.filter((code) => code !== language) };
}

/** Whether the language reads too long for one day's characters: L5's card is its title alone, and Translate again is hidden (rule 3, U3 a). */
export function readsTooLong(entry: CaptionLanguageTranslation): boolean {
  return entry.state === "failed" && !entry.canTryAgain && !entry.noTries;
}

/**
 * Whether the language reads translating in the part (design 3.6, rule 1). A file the tutor saves in it meanwhile is used
 * instead of the translation being made, so the saved note says so with A5 a's line, as English's does while English is
 * being made (U11 a).
 */
export function readsTranslating(part: CaptionLanguages | null, language: string): boolean {
  return part !== null && part.translations.some((entry) => entry.language === language && entry.state === "translating");
}

/**
 * What a press sends, or null when the area doesn't offer it. Neither goes while the language is being translated.
 * Try again is L5 a's, while a try is left: with no file it sends {}; after a failed Translate again of the file the
 * language holds, the row's own request (D3). Translate again is a stale translated row's (L4 a): not while the language
 * reads too long (U3), though with no tries left it stays (U4 a). Every request that names a file is a translated row's,
 * and never on an edited video, whose rows have Remove only (U7 a).
 */
export function translatePress(
  part: CaptionLanguages, rows: readonly LanguageRow[], language: string, button: TranslateButton, edited: boolean,
): TranslateRequest | null {
  const entry = entryOf(part, language);
  if (entry === undefined || entry.state === "translating") return null;
  if (button === "try_again" && (entry.state !== "failed" || !entry.canTryAgain)) return null;
  const row = rowOf(rows, language);
  if (row === undefined) return button === "try_again" ? FIRST_TRY : null;
  const { translation, revision } = row;
  if (translation === undefined || revision === undefined || edited) return null;
  return button === "try_again" || (translation.stale && !readsTooLong(entry)) ? { revision } : null;
}

// A settings change's refusal, each with its card under the settings (design 3.7): C4 h's for 10 languages; none for a
// view out of date (U8 a) or a video that changed, as a refused Remove shows none; the refused Remove's stopgaps for
// 403, 404 and 503; U9 a's for a tutor signed out; and anything else C4 m's line alone, as L1's note has it.
const SETTINGS_CARDS: Readonly<Record<SettingsRefusal, CaptionCardKey | null>> = {
  caption_too_many_languages: "caption_too_many_languages",
  stale: null,
  wrong_state: null,
  caption_not_uploader: "remove_not_uploader",
  lesson_gone: "remove_lesson_gone",
  captions_off: "remove_off",
  signed_out: "settings_signed_out",
  translation_off: "remove_failed",
  auto_captions_off: "remove_failed",
};

/** Where a settings change's answer leaves the area: the part it saved, until a newer read; else C4 i's card for the limit, C4 m's line for a failure. */
export function settingsPlace(outcome: SettingsOutcome): SettingsPlace {
  switch (outcome.kind) {
    case "saved":
      return { part: outcome.captionLanguages };
    case "refused":
      return { card: SETTINGS_CARDS[outcome.reason] };
    case "limited":
      return { card: "limited" };
    case "failed":
      return { card: "remove_failed" };
    case "aborted":
      return NO_CARD;
  }
}

// What a refusal does to L5's card until a newer read: failed with no try left (L5 b, the caps), failed with its title
// alone (U3, too long), or its button taken away with the state kept (a press that can't start now, as A3's notes have it).
type EntryChange = { readonly failed: boolean; readonly noTries: boolean };
type RefusalPlace = { readonly card: CaptionCardKey | null } | { readonly change: EntryChange };
const NO_TRIES: RefusalPlace = Object.freeze({ change: Object.freeze({ failed: true, noTries: true }) });
const TOO_LONG: RefusalPlace = Object.freeze({ change: Object.freeze({ failed: true, noTries: false }) });
const NO_BUTTON: RefusalPlace = Object.freeze({ change: Object.freeze({ failed: false, noTries: false }) });

// A press's refusal (design 3.7): A3 f's cards under L5's card, as for English; C4 h's for 10 languages; none where the
// video or the row changed, since the next read shows them as they are; else L5's card changed.
const TRANSLATE_REFUSALS: Readonly<Record<TranslateRefusal, RefusalPlace>> = {
  // Try again's own line; translatePlace names Translate again's button for its press.
  signed_out: { card: "auto_signed_out" },
  caption_not_uploader: { card: "remove_not_uploader" },
  lesson_gone: { card: "remove_lesson_gone" },
  captions_off: { card: "remove_off" },
  caption_too_many_languages: { card: "caption_too_many_languages" },
  stale: NO_CARD,
  wrong_state: NO_CARD,
  caption_edited_video: NO_CARD,
  translation_limit: NO_TRIES,
  translation_refused: TOO_LONG,
  translation_active: NO_BUTTON,
  translation_exists: NO_BUTTON,
  translation_off: NO_BUTTON,
  auto_captions_off: NO_BUTTON,
};

/**
 * Where a press's answer leaves the area: the language's entry the route answered, being translated (L2 b, L4 b), or the
 * entry a refusal changes, each until a newer read; else a card under L5's card: C4 i's for the limit, C4 m's line for a
 * failure, and for a signed-out tutor C4 n's second line naming the button pressed.
 */
export function translatePlace(outcome: TranslateOutcome, button: TranslateButton, entry: CaptionLanguageTranslation | undefined): TranslatePlace {
  switch (outcome.kind) {
    case "translating":
      return { entry: outcome.translation };
    case "limited":
      return { card: "limited" };
    case "failed":
      return { card: "remove_failed" };
    case "aborted":
      return NO_CARD;
    case "refused": {
      if (outcome.reason === "signed_out" && button === "translate_again") return { card: "translate_signed_out" };
      const place = TRANSLATE_REFUSALS[outcome.reason];
      if ("card" in place) return place;
      const { failed, noTries } = place.change;
      return { entry: entry === undefined ? null : { ...entry, state: failed ? "failed" : entry.state, canTryAgain: false, noTries } };
    }
  }
}

const translatingIn = (seen: LanguagesSeen, language: string): boolean => readsTranslating(seen.part, language);

/**
 * The count of the translated row a read shows arrive, for the note (L3 a, by A2 a's rule), or null: before the read its
 * language was being translated, and after it a file of the machine's own shows there that wasn't there before (a first
 * translation, or Translate again's new file: L4 b) and the translation is over. The tutor's own file, or one saved in
 * the editor, is never announced, and nor is the same file a Translate again put off keeps (rule 6).
 */
export function arrivedCueCount(before: LanguagesSeen, after: LanguagesSeen): number | null {
  const arrived = after.rows.find(({ language, revision, translation }) => translation !== undefined && translation.machine
    && translatingIn(before, language) && !translatingIn(after, language)
    && !before.rows.some((row) => row.language === language && row.revision === revision));
  return arrived === undefined ? null : arrived.cueCount;
}
