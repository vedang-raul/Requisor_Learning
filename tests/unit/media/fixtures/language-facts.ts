// A read's data about one video's caption languages, for the translation step's tests (FB-LANGS C1, design 3.4
// and 3.6): English spoken, English and Spanish ticked, Spanish due and holding no file, English's file the
// source, no attempt yet, nothing cached and nothing in flight. Each builder takes changes, so a test states
// only what its case is about. The records are as the app reads them (caption-translations.ts's readers), every
// one frozen, so a test also catches a function that changes what it was given. The ids are made up.
import type { AutoLanguage } from "@/lib/media/auto-languages";
import type { HeldFile, LanguageFacts } from "@/lib/server/media/caption-language-state";
import type { CaptionSettings } from "@/lib/server/media/caption-settings";
import type { LanguageTranslations, TranslationRecord } from "@/lib/server/media/caption-translations";
import { ATTEMPT, SOURCE_FILE, SPANISH_FILE, TRANSLATION_CREATED, TUTOR_FILE } from "./caption-translation";
import { fileIdOf } from "./captions";
import { ASSET } from "./repository";

/** English's file, the source. */
export const ENGLISH: HeldFile = Object.freeze({ language: "en", fileId: SOURCE_FILE });
/** A Spanish file a translation made. */
export const SPANISH: HeldFile = Object.freeze({ language: "es", fileId: SPANISH_FILE });
/** The tutor's own Spanish file. */
export const TUTOR_SPANISH: HeldFile = Object.freeze({ language: "es", fileId: TUTOR_FILE });
// Nine languages besides English and Spanish: with English they make a video full for Spanish.
const NINE_OTHERS: readonly string[] = ["ar", "de", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"];
/** Files in nine other languages, each with its own id. */
export const NINE_HELD: readonly HeldFile[] = Object.freeze(NINE_OTHERS.map((language, index) => Object.freeze({ language, fileId: fileIdOf(index) })));

/** The settings of a video translation is on for: English spoken, English and Spanish ticked, Spanish due. */
export function settingsOf(changes: Partial<CaptionSettings> = {}): CaptionSettings {
  return Object.freeze({
    spokenLanguage: "en" as AutoLanguage,
    languages: Object.freeze(["en", "es"] as AutoLanguage[]),
    due: Object.freeze(["es"] as AutoLanguage[]),
    spokenRemoved: false,
    ...changes,
  });
}

/** A translation attempt as the app reads it: by default the complete one that made SPANISH_FILE from English's file. */
export function attempt(changes: Partial<TranslationRecord> = {}): TranslationRecord {
  return Object.freeze({
    id: ATTEMPT,
    assetId: ASSET,
    language: "es" as AutoLanguage,
    sourceLanguage: "en" as AutoLanguage,
    sourceFileId: SOURCE_FILE,
    replacesFileId: null,
    status: "complete",
    errorCode: null,
    charCount: 1_200,
    sentChars: 1_200,
    fileId: SPANISH_FILE,
    savedFileId: null,
    startedBy: null,
    createdAt: TRANSLATION_CREATED.toISOString(),
    leaseExpired: false,
    ...changes,
  });
}

/** A run whose lease is alive: 400 of its 1,200 characters sent. */
export const LIVE = attempt({ status: "starting", fileId: null, sentChars: 400 });
/** A run whose lease ran out: it has stopped, 400 of its 1,200 characters sent. */
export const STOPPED = attempt({ status: "starting", fileId: null, sentChars: 400, leaseExpired: true });
/** A stopped Translate again of SPANISH_FILE. */
export const STOPPED_AGAIN = attempt({ status: "starting", fileId: null, sentChars: 400, leaseExpired: true, replacesFileId: SPANISH_FILE });
/** A first translation that failed. */
export const FAILED = attempt({ status: "failed", errorCode: "translate_failed", fileId: null, charCount: 400, sentChars: 400 });
/** A Translate again of SPANISH_FILE that failed. */
export const FAILED_AGAIN = attempt({ status: "failed", errorCode: "output_refused", fileId: null, charCount: 400, sentChars: 400, replacesFileId: SPANISH_FILE });
/** A Translate again of SPANISH_FILE ended timed_out: deferred, it starts again as that Translate again (3.4). */
export const TIMED_OUT_AGAIN = attempt({ status: "failed", errorCode: "timed_out", fileId: null, charCount: 400, sentChars: 400, replacesFileId: SPANISH_FILE });
/** English's file too long for one day's characters: refused before anything was sent. */
export const TOO_LONG = attempt({ status: "failed", errorCode: "too_long", fileId: null, charCount: 0, sentChars: 0 });

/** One language's translations as latestTranslations gives them: its newest attempt, today's count and the newest from the source. */
export function entry(newest: TranslationRecord, changes: Partial<LanguageTranslations> = {}): LanguageTranslations {
  return Object.freeze({ language: newest.language, newest, attemptsToday: 1, fromSource: newest.sourceFileId === SOURCE_FILE ? newest : null, ...changes });
}

/** A read's data: the defaults above, with the changes. */
export function factsOf(changes: Partial<LanguageFacts> = {}): LanguageFacts {
  return Object.freeze({
    settings: settingsOf(),
    held: Object.freeze([ENGLISH]),
    translations: Object.freeze([]),
    jobStatus: "complete",
    count: null,
    daySum: null,
    backoff: false,
    inFlight: Object.freeze([]),
    ...changes,
  });
}

/** The read's data with Spanish's attempts as given. */
export const withSpanish = (newest: TranslationRecord, changes: Partial<LanguageFacts> = {}, given: Partial<LanguageTranslations> = {}): LanguageFacts =>
  factsOf({ translations: Object.freeze([entry(newest, given)]), ...changes });
