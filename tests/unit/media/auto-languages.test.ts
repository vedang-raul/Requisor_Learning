import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as autoLanguages from "@/lib/media/auto-languages";
import { AUTO_LANGUAGES, isAutoLanguage, OWN_NAMES, TRANSLATE_CODES } from "@/lib/media/auto-languages";

// The languages captions are made in automatically (FB-LANGS, design 3.5 and task B2): the spoken
// language's captions come from the video's sound or the tutor's own file, and each other ticked
// language is translated from them. Every module and every reader of stored settings takes the
// languages from here, so these tests are the one place the allow-list's edges are pinned.

const SOURCE = join(resolve(__dirname, "..", "..", ".."), "src", "lib", "media", "auto-languages.ts");
// Built from code points, so this file holds no escape a tool could turn raw.
const N_TILDE = String.fromCodePoint(0xf1);
const BACKSLASH = String.fromCharCode(92);

describe("the automatic languages", () => {
  it("are English and Spanish, English first, in a frozen list", () => {
    expect(AUTO_LANGUAGES).toEqual(["en", "es"]);
    expect(Object.isFrozen(AUTO_LANGUAGES)).toBe(true);
  });

  it.each(AUTO_LANGUAGES)("accept %s", (language) => {
    expect(isAutoLanguage(language)).toBe(true);
  });

  // Tags are taken exactly as written: a regional Spanish, another case, a Transcribe code, Translate's
  // "auto" and a name every object inherits are all refused.
  it.each([
    "es-419", "EN", "Es", "auto", "en-US", "es-US", "fr", " en", "en ", "es\n", "",
    "constructor", "__proto__", "toString", "hasOwnProperty", "valueOf",
  ])("refuse %j", (value) => {
    expect(isAutoLanguage(value)).toBe(false);
  });

  it.each<unknown>([5, undefined, null, true, ["en"], { toString: () => "en" }, Object("es")])(
    "refuse %p, which is not text",
    (value) => {
      expect(isAutoLanguage(value)).toBe(false);
    },
  );
});

describe("the own names", () => {
  it("are each language's name in itself", () => {
    expect(OWN_NAMES).toEqual({ en: "English", es: `Espa${N_TILDE}ol` });
  });

  it("spell Spanish's name with one precomposed U+00F1, which is C3 B1 in UTF-8", () => {
    expect([...Buffer.from(OWN_NAMES.en, "utf8")]).toEqual([0x45, 0x6e, 0x67, 0x6c, 0x69, 0x73, 0x68]);
    expect([...Buffer.from(OWN_NAMES.es, "utf8")]).toEqual([0x45, 0x73, 0x70, 0x61, 0xc3, 0xb1, 0x6f, 0x6c]);
    expect(OWN_NAMES.es.normalize("NFC")).toBe(OWN_NAMES.es);
  });

  it("name every automatic language, and only those, in the list's order", () => {
    expect(Object.keys(OWN_NAMES)).toEqual([...AUTO_LANGUAGES]);
  });

  it("are frozen", () => {
    expect(Object.isFrozen(OWN_NAMES)).toBe(true);
  });
});

describe("the Translate codes", () => {
  it("are the plain codes, general Spanish among them (Q1)", () => {
    expect(TRANSLATE_CODES).toEqual({ en: "en", es: "es" });
  });

  it("cover every automatic language, and only those, in the list's order", () => {
    expect(Object.keys(TRANSLATE_CODES)).toEqual([...AUTO_LANGUAGES]);
  });

  // The source language is always named: auto would have Translate call Amazon Comprehend.
  it("never include auto", () => {
    expect(Object.values(TRANSLATE_CODES)).not.toContain("auto");
  });

  it("are frozen", () => {
    expect(Object.isFrozen(TRANSLATE_CODES)).toBe(true);
  });
});

describe("the module", () => {
  // A plain array or object could be changed by any importer, and every module would then read
  // the changed list.
  it("exports only functions and frozen objects", () => {
    const changeable = Object.entries(autoLanguages)
      .filter(([, value]) => typeof value !== "function" && !Object.isFrozen(value))
      .map(([name]) => name);
    expect(changeable).toEqual([]);
    expect(Object.keys(autoLanguages).sort()).toEqual(["AUTO_LANGUAGES", "OWN_NAMES", "TRANSLATE_CODES", "isAutoLanguage"]);
  });

  // The tutor's Captions area reads the list in the browser, and Safari 15 is in package.json's
  // browserslist: Object.hasOwn came in Safari 15.4.
  it("runs in Safari 15: it calls no Object.hasOwn", () => {
    expect(readFileSync(SOURCE, "utf8")).not.toMatch(/Object\.hasOwn\s*\(/);
  });

  // Read as bytes, so nothing is decoded first: the name's one letter outside ASCII is written as
  // an escape, and no other byte outside printable ASCII, tab and line feed is in the file.
  it("is plain ASCII, with Spanish's name written as an escape", () => {
    const bytes = readFileSync(SOURCE);
    const isPlain = (byte: number): boolean => byte === 9 || byte === 10 || (byte >= 32 && byte <= 126);
    expect([...bytes].filter((byte) => !isPlain(byte))).toEqual([]);
    expect(bytes.toString("latin1")).toContain(`"Espa${BACKSLASH}u00f1ol"`);
  });
});
