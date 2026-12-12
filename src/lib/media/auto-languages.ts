// The languages captions are made in automatically (FB-LANGS). The spoken language's captions come
// from the video's sound or the tutor's own file, and each other ticked language is translated from
// them by Amazon Translate. Every module and every reader of stored settings holds a language to
// this list, so a language is added here or nowhere. Pure: no environment, no SDK. The source stays
// plain ASCII: Spanish's name writes its one letter outside ASCII as an escape. The tutor's Captions
// area reads it in the browser, Safari 15 included (package.json's browserslist): no Object.hasOwn.

/** A language captions can be made in automatically. */
export type AutoLanguage = "en" | "es";

// A record, so the compiler insists that every language in the union is listed.
const LANGUAGES: Readonly<Record<AutoLanguage, true>> = Object.freeze({ en: true, es: true });

/** The automatic languages, English first: every video's spoken language until a tutor can change it. */
export const AUTO_LANGUAGES: readonly AutoLanguage[] = Object.freeze(Object.keys(LANGUAGES) as AutoLanguage[]);

/** Each language's name in itself: the label of a caption row the server writes, never Translate's text. */
export const OWN_NAMES: Readonly<Record<AutoLanguage, string>> = Object.freeze({ en: "English", es: "Espa\u00f1ol" });

/**
 * Amazon Translate's code for each language, general Spanish among them. The source language is
 * always named, never auto, which would have Translate call Amazon Comprehend.
 */
export const TRANSLATE_CODES: Readonly<Record<AutoLanguage, string>> = Object.freeze({ en: "en", es: "es" });

/** True for one of AUTO_LANGUAGES, exactly as written: an own key, so a name every object inherits is refused. */
export function isAutoLanguage(value: unknown): value is AutoLanguage {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LANGUAGES, value);
}
