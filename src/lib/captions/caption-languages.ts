// The languages a tutor can choose for a video's captions (plan task 5.1e): the fixed list the
// approved captions mock asks for (its Q1), about 40 languages by English name, A to Z, and where
// the form's Language field starts. The list is a browser rule only. The server keeps taking any
// tag its own rule passes, so the list can grow with no server change. That rule and the most
// languages one video takes are copies of src/lib/server/media/fields.ts's, which is server code
// and can't be imported here; caption-languages.test.ts holds the copies to it.

/** One language of the list: the tag its captions are kept under, and its English name. */
export type CaptionLanguage = { readonly code: string; readonly name: string };

/** fields.ts's CAPTION_LANGUAGES_MAX: the most languages one video's captions may come in. */
export const CAPTION_LANGUAGES_MAX = 10;

// fields.ts's CAPTION_LANGUAGE, word for word: a BCP 47 tag in its usual case, a language of 2 or
// 3 letters, then a script (Hans) and a region (US or 419), each optional.
const CAPTION_LANGUAGE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?$/;

/** True for a language tag the server's rule takes, such as en, pt-BR, zh-Hans or es-419. */
export const isCaptionLanguageCode = (value: unknown): value is string => typeof value === "string" && CAPTION_LANGUAGE.test(value);

const entry = (name: string, code: string): CaptionLanguage => Object.freeze({ code, name });

/** The list, A to Z by English name. Each code is written in the case the server's rule takes. */
export const CAPTION_LANGUAGES: readonly CaptionLanguage[] = Object.freeze([
  entry("Arabic", "ar"),
  entry("Bengali", "bn"),
  entry("Chinese (Simplified)", "zh-Hans"),
  entry("Chinese (Traditional)", "zh-Hant"),
  entry("Czech", "cs"),
  entry("Danish", "da"),
  entry("Dutch", "nl"),
  entry("English", "en"),
  entry("English (United Kingdom)", "en-GB"),
  entry("Filipino", "fil"),
  entry("Finnish", "fi"),
  entry("French", "fr"),
  entry("German", "de"),
  entry("Greek", "el"),
  entry("Hebrew", "he"),
  entry("Hindi", "hi"),
  entry("Hungarian", "hu"),
  entry("Indonesian", "id"),
  entry("Italian", "it"),
  entry("Japanese", "ja"),
  entry("Korean", "ko"),
  entry("Malay", "ms"),
  entry("Norwegian", "no"),
  entry("Persian", "fa"),
  entry("Polish", "pl"),
  entry("Portuguese (Brazil)", "pt-BR"),
  entry("Portuguese (Portugal)", "pt-PT"),
  entry("Romanian", "ro"),
  entry("Russian", "ru"),
  entry("Spanish", "es"),
  entry("Spanish (Latin America)", "es-419"),
  entry("Swahili", "sw"),
  entry("Swedish", "sv"),
  entry("Tamil", "ta"),
  entry("Telugu", "te"),
  entry("Thai", "th"),
  entry("Turkish", "tr"),
  entry("Ukrainian", "uk"),
  entry("Urdu", "ur"),
  entry("Vietnamese", "vi"),
]);

// Maps, so a code such as "constructor" finds nothing on a prototype.
const NAMES: ReadonlyMap<string, string> = new Map(CAPTION_LANGUAGES.map(({ code, name }): [string, string] => [code, name]));

// The list's code for a browser's tag in lowercase: each code under its own lowercase form, and
// three tags browsers really send that the list holds under another code (ruled on 8 Dec 2026,
// for the product owner's veto): the list has Chinese by script and Norwegian as "no". Plain
// "pt" and "zh" stay out: the list has two of each, and neither is the plain one.
const CODES_BY_TAG: ReadonlyMap<string, string> = new Map<string, string>([
  ...CAPTION_LANGUAGES.map(({ code }): [string, string] => [code.toLowerCase(), code]),
  ["zh-cn", "zh-Hans"],
  ["zh-tw", "zh-Hant"],
  ["nb", "no"],
]);

/** The list's English name for a code, or null for a code outside the list. */
export function languageName(code: string): string | null {
  return NAMES.get(code) ?? null;
}

/**
 * Where the Language field starts (the mock's Q1): the list's code for the browser's language, by
 * the whole tag whatever its case, else by its language alone, so en-US gives en. Null, nothing
 * chosen, when the browser gives no tag, the list has neither, or the code found already has
 * captions: a whole tag that is taken does not fall back to its plain language.
 */
export function startLanguage(browserLanguage: string | null, taken: readonly string[]): string | null {
  if (typeof browserLanguage !== "string") return null;
  const tag = browserLanguage.trim().toLowerCase();
  const found = CODES_BY_TAG.get(tag) ?? CODES_BY_TAG.get(tag.split("-")[0]);
  return found === undefined || taken.includes(found) ? null : found;
}

/** One language as the Language field offers it; added marks one that already has captions. */
export type LanguageChoice = { readonly code: string; readonly name: string; readonly added: boolean };

/** The whole list in its order, each language marked added when taken holds its code. */
export function languageChoices(taken: readonly string[]): readonly LanguageChoice[] {
  return CAPTION_LANGUAGES.map(({ code, name }) => ({ code, name, added: taken.includes(code) }));
}
