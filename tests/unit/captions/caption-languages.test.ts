// The fixed list of caption languages for the tutor's captions form (plan task 5.1e; the approved
// captions mock, Q1): the 40 languages and their order, the browser's copy of the server's rule
// for a language tag, and where the Language field starts. The list is written out here, so a
// change to the module's list fails until this file is changed too. The server's rule is fields.ts's,
// which is server code the module can't import: this file holds the two together.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAPTION_LANGUAGES, CAPTION_LANGUAGES_MAX, isCaptionLanguageCode, languageChoices, languageName, startLanguage,
} from "@/lib/captions/caption-languages";
import { CAPTION_LANGUAGES_MAX as SERVER_LANGUAGES_MAX, isCaptionLanguage } from "@/lib/server/media/fields";

const ROOT = join(__dirname, "..", "..", "..");
const read = (...path: readonly string[]): string => readFileSync(join(ROOT, ...path), "utf8");

/** Step 1's list: each English name, then its code, A to Z by name. */
const LIST: readonly (readonly [name: string, code: string])[] = [
  ["Arabic", "ar"], ["Bengali", "bn"], ["Chinese (Simplified)", "zh-Hans"], ["Chinese (Traditional)", "zh-Hant"], ["Czech", "cs"],
  ["Danish", "da"], ["Dutch", "nl"], ["English", "en"], ["English (United Kingdom)", "en-GB"], ["Filipino", "fil"],
  ["Finnish", "fi"], ["French", "fr"], ["German", "de"], ["Greek", "el"], ["Hebrew", "he"],
  ["Hindi", "hi"], ["Hungarian", "hu"], ["Indonesian", "id"], ["Italian", "it"], ["Japanese", "ja"],
  ["Korean", "ko"], ["Malay", "ms"], ["Norwegian", "no"], ["Persian", "fa"], ["Polish", "pl"],
  ["Portuguese (Brazil)", "pt-BR"], ["Portuguese (Portugal)", "pt-PT"], ["Romanian", "ro"], ["Russian", "ru"], ["Spanish", "es"],
  ["Spanish (Latin America)", "es-419"], ["Swahili", "sw"], ["Swedish", "sv"], ["Tamil", "ta"], ["Telugu", "te"],
  ["Thai", "th"], ["Turkish", "tr"], ["Ukrainian", "uk"], ["Urdu", "ur"], ["Vietnamese", "vi"],
];

/** The eleven languages the mock draws in its open list (mock:642-652), under its names and codes. */
const DRAWN: readonly (readonly [name: string, code: string])[] = [
  ["Chinese (Simplified)", "zh-Hans"], ["Dutch", "nl"], ["English", "en"], ["English (United Kingdom)", "en-GB"], ["French", "fr"],
  ["German", "de"], ["Hindi", "hi"], ["Portuguese (Brazil)", "pt-BR"], ["Spanish", "es"], ["Spanish (Latin America)", "es-419"],
  ["Swahili", "sw"],
];

/** The one line of a source file that starts as given, or a note that it has none, so two missing lines never compare equal. */
const lineOf = (source: string, start: string): string =>
  source.split("\n").find((line) => line.startsWith(start)) ?? `no line starts with: ${start}`;

describe("the caption languages a tutor can choose", () => {
  it("the list is 40 languages, A to Z by English name, each code and name once, frozen", () => {
    expect(CAPTION_LANGUAGES).toEqual(LIST.map(([name, code]) => ({ code, name })));
    expect(CAPTION_LANGUAGES).toHaveLength(40);
    const names = CAPTION_LANGUAGES.map(({ name }) => name);
    // Plain comparison, each name before the next: the order a tutor reads down.
    expect(names.filter((name, index) => index > 0 && !(names[index - 1] < name))).toEqual([]);
    expect([new Set(names).size, new Set(CAPTION_LANGUAGES.map(({ code }) => code)).size]).toEqual([40, 40]);
    expect(Object.isFrozen(CAPTION_LANGUAGES)).toBe(true);
    expect(CAPTION_LANGUAGES.filter((entry) => !Object.isFrozen(entry))).toEqual([]);
  });

  it("the eleven languages the mock draws are in the list under its names and codes", () => {
    expect(DRAWN).toHaveLength(11);
    expect(DRAWN.filter(([name, code]) => !CAPTION_LANGUAGES.some((entry) => entry.name === name && entry.code === code))).toEqual([]);
  });

  it("every code is one the server's rule takes, and the browser's copy of the rule is the server's word for word", () => {
    const codes = CAPTION_LANGUAGES.map(({ code }) => code);
    expect(codes.filter((code) => !isCaptionLanguage(code) || !isCaptionLanguageCode(code))).toEqual([]);
    // fields.test.ts's own lists: whatever the server's rule says of a tag, the browser's copy says too.
    const good = ["en", "fil", "en-US", "pt-BR", "zh-Hans", "zh-Hant-TW", "es-419"];
    const bad: readonly unknown[] = [
      "EN", "en-us", "zh-hans", "en_US", "english", "e", "en-USA", "en-US-x", "", " en", "en ", "en\n", 7, null,
      "abcd", "zh-Han", "zh-Hanss", "en-U", "es-41", "es-4190", "en-US-GB", "zh-Hans-Hant",
      ["en"], { toString: () => "en" },
    ];
    expect(good.map(isCaptionLanguageCode)).toEqual(good.map(() => true));
    expect(bad.map(isCaptionLanguageCode)).toEqual(bad.map(() => false));
    expect([...good, ...bad].map(isCaptionLanguageCode)).toEqual([...good, ...bad].map(isCaptionLanguage));
    const start = "const CAPTION_LANGUAGE = ";
    const servers = lineOf(read("src", "lib", "server", "media", "fields.ts"), start);
    expect(servers).toBe("const CAPTION_LANGUAGE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?$/;");
    expect(lineOf(read("src", "lib", "captions", "caption-languages.ts"), start)).toBe(servers);
  });

  it("a video takes as many languages as the server allows", () => {
    expect([CAPTION_LANGUAGES_MAX, SERVER_LANGUAGES_MAX]).toEqual([10, 10]);
  });

  it("languageName gives the list's English name, and nothing for a code outside it", () => {
    expect([languageName("en"), languageName("es-419")]).toEqual(["English", "Spanish (Latin America)"]);
    // A code read from a plain object would find Object's own members.
    const outside = ["en-US", "EN", "", "constructor", "toString", "__proto__"];
    expect(outside.map(languageName)).toEqual(outside.map(() => null));
  });

  it.each<readonly [string | null, string | null]>([
    ["en", "en"], ["en-US", "en"], ["EN-us", "en"], [" en-US ", "en"],
    ["en-GB", "en-GB"], ["pt-BR", "pt-BR"], ["PT-br", "pt-BR"],
    ["es-MX", "es"], ["es-419", "es-419"], ["zh-Hans", "zh-Hans"], ["fil-PH", "fil"],
    // Three tags browsers really send, mapped by hand (the main session's ruling of 8 Dec): the
    // list holds the scripts, and Norwegian under "no".
    ["zh-CN", "zh-Hans"], ["ZH-cn", "zh-Hans"], ["zh-TW", "zh-Hant"], ["nb", "no"], ["nb-NO", "no"], ["no", "no"],
    // The list has no plain Portuguese and no plain Chinese, so these leave the field empty.
    ["pt", null], ["zh", null], ["zh-Hans-CN", null], ["zh-HK", null], ["xx", null], ["", null], ["  ", null], [null, null],
  ])("the Language field starts on the browser's language: its exact code, else its language: %p gives %p", (browserLanguage, code) => {
    expect(startLanguage(browserLanguage, [])).toBe(code);
  });

  it("the Language field starts on nothing when the browser gives no language at all", () => {
    // navigator.language is missing in a few embedded browsers: anything but text chooses nothing.
    expect(startLanguage(undefined as unknown as null, [])).toBeNull();
  });

  it("nothing is chosen when the browser's language already has captions", () => {
    expect(startLanguage("en-US", ["en"])).toBeNull();
    // An exact match that is taken does not fall back to the plain language, though "en" is free.
    expect(startLanguage("en-GB", ["en-GB"])).toBeNull();
    expect(startLanguage("en-GB", ["en"])).toBe("en-GB");
    expect(startLanguage("fr-CA", ["en", "es"])).toBe("fr");
    // A mapped tag follows the same rule.
    expect([startLanguage("zh-CN", ["zh-Hans"]), startLanguage("zh-CN", ["zh-Hant"])]).toEqual([null, "zh-Hans"]);
  });

  it("the choices are the whole list in its order, each marked added when it has captions", () => {
    const taken: readonly string[] = Object.freeze(["en", "xx"]);
    const choices = languageChoices(taken);
    expect(choices).toEqual(LIST.map(([name, code]) => ({ code, name, added: code === "en" })));
    expect(choices.filter(({ added }) => added).map(({ code }) => code)).toEqual(["en"]);
    // The last language too, so nothing is marked by where it stands.
    expect(languageChoices(["vi", "ar"]).filter(({ added }) => added).map(({ code }) => code)).toEqual(["ar", "vi"]);
    expect(taken).toEqual(["en", "xx"]);
  });
});
