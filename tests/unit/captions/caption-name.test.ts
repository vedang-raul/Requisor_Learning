// The name learners see for a caption track, as the tutor's form cleans and counts it (plan task
// 5.1e; the approved captions mock, C2 e): the browser must clean a name exactly as the server's
// cleanCaptionLabel does, so a name passes here exactly when the server takes it. Every hidden
// character is built from its code point, so this file is plain ASCII and holds no escape for one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPTION_NAME_MAX, captionNameLength, captionNameProblem, cleanCaptionName } from "@/lib/captions/caption-name";
import { CAPTION_LABEL_MAX, cleanCaptionLabel } from "@/lib/server/media/fields";

const ROOT = join(__dirname, "..", "..", "..");
const CAPTIONS = join(ROOT, "src", "lib", "captions");
const read = (...path: readonly string[]): string => readFileSync(join(ROOT, ...path), "utf8");

const CLAPPER = String.fromCodePoint(0x1f3ac); // one code point, two UTF-16 units
const RIGHT_TO_LEFT_OVERRIDE = String.fromCodePoint(0x202e);
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
const ZWNJ = String.fromCodePoint(0x200c);
const ZWJ = String.fromCodePoint(0x200d);
/** The mock's name that is 6 characters too long (mock:709). */
const LONG_NAME = "English (with speaker names and sound effects)";

const UNSEEN_ONLY = `${RIGHT_TO_LEFT_OVERRIDE}${ZERO_WIDTH_SPACE}${BYTE_ORDER_MARK}`;
const JOINERS = `${ZWNJ}${ZWJ} ${ZWNJ}`;

/** Each name with what cleaning must give. */
const CLEANED: readonly (readonly [label: string, name: string, clean: string])[] = [
  ["a plain name stays", "English", "English"],
  ["spaces and a tab inside and at the ends", "  English \t (UK)  ", "English (UK)"],
  ["a right-to-left override, a zero-width space and a byte order mark", `Eng${RIGHT_TO_LEFT_OVERRIDE}lish${ZERO_WIDTH_SPACE}${BYTE_ORDER_MARK}`, "English"],
  ["a line break", "English\n(UK)", "English (UK)"],
  ["a joiner between two letters stays", `a${ZWJ}b`, `a${ZWJ}b`],
  ["nothing", "", ""],
  ["spaces only", " \t\n ", ""],
  ["unseen characters only", UNSEEN_ONLY, ""],
  ["joiners with a space between them", JOINERS, ""],
];

/** Each name with its problem: 40 characters is the most, counted after cleaning, an emoji as one. */
const PROBLEMS: readonly (readonly [label: string, name: string, problem: string | null])[] = [
  ["a plain name", "English", null],
  ["nothing", "", "empty"],
  ["spaces only", "   ", "empty"],
  ["unseen characters only", UNSEEN_ONLY, "empty"],
  ["joiners only", JOINERS, "empty"],
  ["40 letters", "a".repeat(40), null],
  ["41 letters", "a".repeat(41), "too_long"],
  ["40 clapper boards", CLAPPER.repeat(40), null],
  ["41 clapper boards", CLAPPER.repeat(41), "too_long"],
  ["40 letters between spaces and an unseen character", ` ${"a".repeat(40)}${ZERO_WIDTH_SPACE} `, null],
  ["the mock's 46 characters", LONG_NAME, "too_long"],
];

/** Whether the browser and the server agree on a name: it passes here exactly when the server takes it, as the server would keep it. */
const agrees = (name: string): boolean => {
  const kept = cleanCaptionLabel(name);
  return captionNameProblem(name) === null ? kept === cleanCaptionName(name) : kept === null;
};

/** The one line of a source file that starts as given, or a note that it has none, so two missing lines never compare equal. */
const lineOf = (source: string, start: string): string =>
  source.split("\n").find((line) => line.startsWith(start)) ?? `no line starts with: ${start}`;

describe("the name learners see", () => {
  it.each(CLEANED)("cleans the name as the server keeps it: unseen characters out, spaces folded, ends trimmed: %s", (_label, name, clean) => {
    expect(cleanCaptionName(name)).toBe(clean);
  });

  it("counts the cleaned name's characters, an emoji once", () => {
    expect(captionNameLength("English")).toBe(7);
    expect(captionNameLength("")).toBe(0);
    expect(captionNameLength("  English  ")).toBe(7);
    expect(captionNameLength(LONG_NAME)).toBe(46);
    // 40 code points in 80 UTF-16 units: the server's VARCHAR(40) counts characters.
    expect([CLAPPER.repeat(40).length, captionNameLength(CLAPPER.repeat(40))]).toEqual([80, 40]);
    expect(captionNameLength(JOINERS)).toBe(0);
    // Counted after cleaning, never from what was typed.
    expect(captionNameLength(`Eng${RIGHT_TO_LEFT_OVERRIDE}lish \t (UK) `)).toBe(12);
  });

  it("a name that shows nothing is empty, one over 40 characters is too long, and 40 is fine", () => {
    expect(PROBLEMS.map(([label, name]) => [label, captionNameProblem(name)])).toEqual(PROBLEMS.map(([label, , problem]) => [label, problem]));
  });

  it("a name passes exactly when the server's cleanCaptionLabel takes it, and is sent as the server would keep it", () => {
    const names = [...CLEANED.map(([, name]) => name), ...PROBLEMS.map(([, name]) => name)];
    expect(names.filter((name) => !agrees(name))).toEqual([]);
    // Both sides of the rule are in the list: names the server takes, and names it refuses.
    expect(new Set(names.map((name) => cleanCaptionLabel(name) === null)).size).toBe(2);
  });

  // Each control, format and space character of the Basic Multilingual Plane (the set
  // fields.test.ts builds for the server's own cleaning): it takes in the unseen set and every
  // character that whitespace folding touches.
  it("cleans every hidden or space character as the server does", () => {
    const characters = Array.from({ length: 0x10000 }, (_, code) => code)
      .filter((code) => code < 0xd800 || code > 0xdfff)
      .map((code) => String.fromCodePoint(code))
      .filter((character) => /[\p{Cc}\p{Cf}\p{Z}\s]/u.test(character));
    expect(characters.length).toBeGreaterThan(100);
    const differ = characters.filter((character) => ![`a${character}b`, `a ${character} b`].every(agrees));
    expect(differ.map((character) => `U+${(character.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`)).toEqual([]);
  });

  it("the two patterns and the limit are fields.ts's own, word for word", () => {
    const servers = read("src", "lib", "server", "media", "fields.ts");
    const browsers = read("src", "lib", "captions", "caption-name.ts");
    for (const start of ["const UNSEEN = /[", "const JOINERS_ONLY = /^["]) {
      expect(lineOf(servers, start).startsWith(start)).toBe(true);
      expect(lineOf(browsers, start)).toBe(lineOf(servers, start));
    }
    expect([CAPTION_NAME_MAX, CAPTION_LABEL_MAX]).toEqual([40, 40]);
  });

  // Tabs and line feeds aside, a control character written raw changes how a line reads while
  // staying unseen, and so does any character outside ASCII that shows as nothing: the modules
  // write every such character as an escape. Read as bytes, so nothing is decoded first. A named
  // file that is missing fails the read. Changed on purpose for FB-LANGS (task D1): the caption
  // languages' words module joins the list, as each new captions module of that board row will; task
  // D3's rules module joined it next, and task D5's two calls after it.
  it("the nine captions modules are plain ASCII, with no raw hidden character", () => {
    const modules = [
      "caption-languages.ts", "caption-name.ts", "caption-requests.ts", "caption-words.ts", "captions-area.ts", "captions-area-view.ts",
      "caption-language-words.ts", "captions-area-languages.ts", "caption-language-requests.ts",
    ];
    const isPlain = (byte: number): boolean => byte === 9 || byte === 10 || (byte >= 32 && byte <= 126);
    const found = modules.flatMap((name) => {
      const bytes = readFileSync(join(CAPTIONS, name));
      expect(bytes.length).toBeGreaterThan(0);
      return Array.from(bytes).flatMap((byte, at) => (isPlain(byte) ? [] : [`${name}: byte ${byte} at ${at}`]));
    });
    expect(found).toEqual([]);
  });
});
