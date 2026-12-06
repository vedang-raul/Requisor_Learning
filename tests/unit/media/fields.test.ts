// The checks the media repository runs on what it is given and on what it reads back (plan task
// 2.3): ids, counts, times and cleaned file names. Errors name the field, never its value.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isAssetStatus } from "@/lib/media/state";
import {
  checkClient, checked, cleanCaptionLabel, cleanFileName, countOf, countOrNull, courseSlugOf, idOrNull, isCaptionLanguage, isLessonId,
  isoOf, isoOrNull, isUploadSource, jobIdOf, lessonIdOf, positiveOf, textOf, textOrNull, uploadIdOf, uuidOf, uuidOrNull,
} from "@/lib/server/media/fields";
import { isRefusalOf, thrownBy } from "./fixtures/errors";
import { ASSET } from "./fixtures/repository";

const ROOT = join(__dirname, "..", "..", "..");
const read = (...path: readonly string[]): string => readFileSync(join(ROOT, ...path), "utf8");

describe("the rules copied from modules that don't export them", () => {
  it("checks lesson ids and course slugs with course-catalog.ts's own patterns", () => {
    const catalog = read("src", "lib", "courses", "course-catalog.ts");
    expect(catalog).toContain("const lessonIdPattern = /^[a-z0-9-]{3,120}$/i;");
    expect(catalog).toContain("const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;");
  });

  it("checks upload ids with uploads.ts's pattern and job ids with jobs.ts's", () => {
    expect(read("src", "lib", "media", "uploads.ts")).toContain("const UPLOAD_ID = /^[\\x21-\\x7e]{1,1024}$/;");
    expect(read("src", "lib", "media", "jobs.ts")).toContain("const JOB_ID = /^[A-Za-z0-9-]{1,64}$/;");
  });
});

// Controls other than tabs and line breaks, format characters (the zero-width and bidirectional ones
// among them) and the Unicode line separators. Written raw in source, they change how a line reads
// while staying unseen (the "Trojan Source" pattern), so source files write them as \u escapes.
const isHidden = (character: string): boolean =>
  /[\p{Cf}\p{Zl}\p{Zp}]/u.test(character) || (/\p{Cc}/u.test(character) && !"\t\n\r".includes(character));

/** Each hidden character in a source text, as "<line>:<column> U+<code point>". */
const hiddenCharacters = (text: string): readonly string[] =>
  text.split("\n").flatMap((line, row) => Array.from(line).flatMap((character, column) => {
    const code = (character.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0");
    return isHidden(character) ? [`${row + 1}:${column + 1} U+${code}`] : [];
  }));

describe("the source text", () => {
  it("holds no raw hidden character in any file of src/lib/server/media/: fields.ts writes the ones it removes as escapes", () => {
    const folder = join(ROOT, "src", "lib", "server", "media");
    const names = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"));
    expect(names).toContain("fields.ts");
    const found = names.flatMap((name) => hiddenCharacters(readFileSync(join(folder, name), "utf8")).map((at) => `${name}:${at}`));
    expect(found).toEqual([]);
  });
});

describe("checkClient", () => {
  it.each([null, undefined, {}, { query: "SELECT 1" }, "client", 5])("refuses %p, which has no query function", (client) => {
    expect(isRefusalOf(thrownBy(() => checkClient(client)), "client")).toBe(true);
  });

  it("accepts anything with a query function", () => {
    expect(thrownBy(() => checkClient({ query: jest.fn() }))).toBeUndefined();
  });
});

describe("ids", () => {
  const BAD_UUIDS: readonly unknown[] = [42, null, undefined, "", "not-a-uuid", ASSET.toUpperCase(), `{${ASSET}}`, `${ASSET} `, ASSET.replace(/-/g, "")];

  it("uuidOf returns a canonical lowercase UUID", () => {
    expect(uuidOf("assetId", ASSET)).toBe(ASSET);
  });

  it.each(BAD_UUIDS)("uuidOf refuses %p, naming the field", (bad) => {
    expect(isRefusalOf(thrownBy(() => uuidOf("assetId", bad)), "assetId")).toBe(true);
  });

  it("uuidOrNull passes null and checks anything else", () => {
    expect(uuidOrNull("replaces", null)).toBeNull();
    expect(uuidOrNull("replaces", ASSET)).toBe(ASSET);
    expect(isRefusalOf(thrownBy(() => uuidOrNull("replaces", "x")), "replaces")).toBe(true);
    expect(isRefusalOf(thrownBy(() => uuidOrNull("replaces", undefined)), "replaces")).toBe(true);
  });

  it.each(["abc", "a".repeat(120), "Lesson-ABC-1", "intro-course-lesson-1"])("accepts the lesson id %p", (good) => {
    expect(isLessonId(good)).toBe(true);
    expect(lessonIdOf("lessonId", good)).toBe(good);
  });

  it.each([42, null, undefined, {}, "", "ab", "a".repeat(121), "lesson one", "lesson/1", "lesson_1", "lesson.1", "l\u00e9sson-1", "lesson-1'--", "lesson-1\n"])(
    "refuses the lesson id %p",
    (bad) => {
      expect(isLessonId(bad)).toBe(false);
      expect(isRefusalOf(thrownBy(() => lessonIdOf("lessonId", bad)), "lessonId")).toBe(true);
    },
  );

  it.each(["sql", "intro-course", "a1-b2-c3", "a".repeat(80)])("accepts the course slug %p", (good) => {
    expect(courseSlugOf("courseSlug", good)).toBe(good);
  });

  it.each([7, null, "", "Intro", "intro_course", "intro--course", "-intro", "intro-", "a".repeat(81), "intro course"])(
    "refuses the course slug %p",
    (bad) => {
      expect(isRefusalOf(thrownBy(() => courseSlugOf("courseSlug", bad)), "courseSlug")).toBe(true);
    },
  );

  it.each([1, 7, Number.MAX_SAFE_INTEGER])("positiveOf accepts %p", (good) => {
    expect(positiveOf("who.userId", good)).toBe(good);
  });

  it.each([0, -7, 7.5, "7", Number.NaN, 2 ** 53, null, undefined])("positiveOf refuses %p", (bad) => {
    expect(isRefusalOf(thrownBy(() => positiveOf("who.userId", bad)), "who.userId")).toBe(true);
  });

  it("idOrNull passes null and checks anything else as a positive whole number", () => {
    expect(idOrNull("university_id", null)).toBeNull();
    expect(idOrNull("university_id", 11)).toBe(11);
    expect(isRefusalOf(thrownBy(() => idOrNull("university_id", 0)), "university_id")).toBe(true);
    expect(isRefusalOf(thrownBy(() => idOrNull("university_id", "11")), "university_id")).toBe(true);
  });

  it.each(["2~abc.DEF_123-xyz", "x", "!".repeat(1024)])("uploadIdOf accepts %p", (good) => {
    expect(uploadIdOf("uploadId", good)).toBe(good);
  });

  it.each(["", "a b", "a\nb", "\u00e9", "!".repeat(1025), 5, null])("uploadIdOf refuses %p", (bad) => {
    expect(isRefusalOf(thrownBy(() => uploadIdOf("uploadId", bad)), "uploadId")).toBe(true);
  });

  it.each(["1700000000000-abc123", "A", "a".repeat(64)])("jobIdOf accepts %p", (good) => {
    expect(jobIdOf("jobId", good)).toBe(good);
  });

  it.each(["", "a".repeat(65), "job/1", "job 1", "job_1", 1, null])("jobIdOf refuses %p", (bad) => {
    expect(isRefusalOf(thrownBy(() => jobIdOf("jobId", bad)), "jobId")).toBe(true);
  });

  it("never puts the bad value in its message", () => {
    const cases: readonly (readonly [() => unknown, string])[] = [
      [() => uuidOf("assetId", "value-3f9a"), "value-3f9a"],
      [() => lessonIdOf("lessonId", "bad value 3f9a"), "3f9a"],
      [() => positiveOf("who.userId", 987654321.5), "987654321"],
      [() => uploadIdOf("uploadId", "bad upload 3f9a"), "3f9a"],
      [() => courseSlugOf("courseSlug", "Bad_3f9a"), "3f9a"],
    ];
    for (const [call, value] of cases) {
      const error = thrownBy(call);
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).not.toContain(value);
    }
  });
});

describe("isUploadSource", () => {
  it.each(["file", "recording"])("accepts %p", (good) => {
    expect(isUploadSource(good)).toBe(true);
  });

  it.each(["camera", "FILE", "", "constructor", null, 1])("refuses %p", (bad) => {
    expect(isUploadSource(bad)).toBe(false);
  });
});

describe("values read back from rows", () => {
  it("countOf reads pg's BIGINT and SUM strings and plain numbers", () => {
    expect(countOf("size_bytes", "0")).toBe(0);
    expect(countOf("size_bytes", "8388608")).toBe(8388608);
    expect(countOf("size_bytes", 5)).toBe(5);
    expect(countOf("size_bytes", String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each(["-1", "1.5", "abc", "", " 5", "99999999999999999", -1, 1.5, Number.NaN, null, undefined, {}])("countOf refuses %p", (bad) => {
    expect(isRefusalOf(thrownBy(() => countOf("size_bytes", bad)), "size_bytes")).toBe(true);
  });

  it("countOrNull passes null", () => {
    expect(countOrNull("source_bytes", null)).toBeNull();
    expect(countOrNull("source_bytes", "12")).toBe(12);
    expect(isRefusalOf(thrownBy(() => countOrNull("source_bytes", "x")), "source_bytes")).toBe(true);
  });

  it("textOf and textOrNull read text", () => {
    expect(textOf("title", "Intro")).toBe("Intro");
    expect(textOf("title", "")).toBe("");
    expect(textOrNull("file_name", null)).toBeNull();
    expect(textOrNull("file_name", "a.mp4")).toBe("a.mp4");
    expect(isRefusalOf(thrownBy(() => textOf("title", 5)), "title")).toBe(true);
    expect(isRefusalOf(thrownBy(() => textOrNull("file_name", undefined)), "file_name")).toBe(true);
  });

  it("isoOf and isoOrNull turn pg's Dates into ISO text", () => {
    const at = new Date("2026-11-19T10:00:00.000Z");
    expect(isoOf("created_at", at)).toBe("2026-11-19T10:00:00.000Z");
    expect(isoOrNull("deleted_at", null)).toBeNull();
    expect(isoOrNull("deleted_at", at)).toBe("2026-11-19T10:00:00.000Z");
    expect(isRefusalOf(thrownBy(() => isoOf("created_at", "2026-11-19")), "created_at")).toBe(true);
    expect(isRefusalOf(thrownBy(() => isoOf("created_at", new Date(Number.NaN))), "created_at")).toBe(true);
    expect(isRefusalOf(thrownBy(() => isoOrNull("deleted_at", 0)), "deleted_at")).toBe(true);
  });

  it("checked keeps a value its guard accepts and names the column otherwise", () => {
    expect(checked("status", "ready", isAssetStatus, "must be an asset status")).toBe("ready");
    const error = thrownBy(() => checked("status", "constructor", isAssetStatus, "must be an asset status"));
    expect(isRefusalOf(error, "status")).toBe(true);
    expect((error as Error).message).toBe("status must be an asset status");
  });
});

describe("cleanFileName", () => {
  it.each<readonly [unknown, string | null]>([
    [null, null],
    [undefined, null],
    ["lecture 1.mp4", "lecture 1.mp4"],
    ["C:\\Users\\someone\\Videos\\lecture.mov", "lecture.mov"],
    ["/home/someone/lecture.webm", "lecture.webm"],
    ["  week\t1 \n intro .mp4  ", "week 1 intro .mp4"],
    ["evil\u202Egpj.exe", "evilgpj.exe"],
    ["a\u0000b\u001fc\u007fd\u0085e.mp4", "abcde.mp4"],
    ["zero\u200Bwidth\uFEFF.mp4", "zerowidth.mp4"],
    ["\u2066iso\u2069late.mp4", "isolate.mp4"],
    ["   ", null],
    ["dir/", null],
    ["\u202E", null],
  ])("cleans %p to %p", (raw, clean) => {
    expect(cleanFileName(raw)).toBe(clean);
  });

  // Built from code points, so this file holds no raw hidden character and no escape for one.
  const ZWNJ = String.fromCodePoint(0x200c);
  const ZWJ = String.fromCodePoint(0x200d);
  // Persian "mi-khaham" (I want): the non-joiner keeps "mi" from joining the next letter.
  const PERSIAN = String.fromCodePoint(0x645, 0x6cc, 0x200c, 0x62e, 0x648, 0x627, 0x647, 0x645);
  // Hindi "ksha" written with a half "ka": the joiner picks the half form.
  const HINDI = String.fromCodePoint(0x915, 0x94d, 0x200d, 0x937);
  // Man, woman and girl joined into one family emoji.
  const FAMILY = String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
  const ARABIC_LETTER_MARK = String.fromCodePoint(0x61c);
  const LEFT_TO_RIGHT_MARK = String.fromCodePoint(0x200e);
  const RIGHT_TO_LEFT_MARK = String.fromCodePoint(0x200f);

  it.each<readonly [string, string, string]>([
    ["a Persian name keeps its zero-width non-joiner", `${PERSIAN}.mp4`, `${PERSIAN}.mp4`],
    ["a Hindi name keeps its zero-width joiner", `${HINDI} 1.mp4`, `${HINDI} 1.mp4`],
    ["an emoji joined by zero-width joiners stays one emoji", `${FAMILY} week 1.mp4`, `${FAMILY} week 1.mp4`],
    ["the Arabic letter mark, a bidirectional mark, goes", `week${ARABIC_LETTER_MARK}1.mp4`, "week1.mp4"],
    [
      "the left-to-right and right-to-left marks still go, and the joiners between them stay",
      `${LEFT_TO_RIGHT_MARK}${PERSIAN}${RIGHT_TO_LEFT_MARK}.mp4`,
      `${PERSIAN}.mp4`,
    ],
  ])("%s", (_label, raw, clean) => {
    expect(cleanFileName(raw)).toBe(clean);
  });

  it("gives null for a name of nothing but joiners, which shows as nothing, and keeps a joiner between letters", () => {
    expect(cleanFileName(`${ZWNJ}${ZWJ} ${ZWNJ}`)).toBeNull();
    expect(cleanFileName(`  ${ZWJ}  `)).toBeNull();
    expect(cleanFileName(`a${ZWJ}b.mp4`)).toBe(`a${ZWJ}b.mp4`);
  });

  it("keeps at most 200 characters, counting each emoji as one, as VARCHAR(200) does", () => {
    expect(cleanFileName("a".repeat(250))).toBe("a".repeat(200));
    const emoji = "\u{1F3AC}".repeat(250);
    const clean = cleanFileName(emoji) as string;
    expect(Array.from(clean)).toHaveLength(200);
    expect(clean).toBe("\u{1F3AC}".repeat(200));
  });

  it.each([5, {}, ["a.mp4"]])("refuses %p, which is no text", (bad) => {
    expect(isRefusalOf(thrownBy(() => cleanFileName(bad)), "fileName")).toBe(true);
  });
});

// A caption track's language and its name in the browser's captions menu (plan task 5.1, decision 7).
describe("the caption checks", () => {
  it("isCaptionLanguage takes BCP 47 tags in their usual case", () => {
    const good = ["en", "fil", "en-US", "pt-BR", "zh-Hans", "zh-Hant-TW", "es-419"];
    // One spelling per language keeps (asset, language) unique, so en-us is refused, not folded.
    const bad: readonly unknown[] = [
      "EN", "en-us", "zh-hans", "en_US", "english", "e", "en-USA", "en-US-x", "", " en", "en ", "en\n", 7, null,
      // One letter or digit more or fewer than each part takes, and a script or a region twice.
      "abcd", "zh-Han", "zh-Hanss", "en-U", "es-41", "es-4190", "en-US-GB", "zh-Hans-Hant",
      // Not text, though each turns into "en" as text.
      ["en"], { toString: () => "en" },
    ];
    expect(good.filter((tag) => !isCaptionLanguage(tag))).toEqual([]);
    expect(bad.filter((tag) => isCaptionLanguage(tag))).toEqual([]);
  });

  // Built from code points, so this file holds no raw hidden character and no escape for one.
  const CLAPPER = String.fromCodePoint(0x1f3ac); // one code point, two UTF-16 units
  const RIGHT_TO_LEFT_OVERRIDE = String.fromCodePoint(0x202e);
  const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
  const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
  const ZWNJ = String.fromCodePoint(0x200c);
  const ZWJ = String.fromCodePoint(0x200d);

  it("cleanCaptionLabel cleans the name and refuses what can't show", () => {
    // Folded and trimmed, without the unseen characters, as a file name is.
    expect(cleanCaptionLabel("  English \t(US)\n ")).toBe("English (US)");
    expect(cleanCaptionLabel(`Eng${RIGHT_TO_LEFT_OVERRIDE}lish${ZERO_WIDTH_SPACE}${BYTE_ORDER_MARK}`)).toBe("English");
    expect(cleanCaptionLabel(`a${ZWJ}b`)).toBe(`a${ZWJ}b`);
    // 1 to 40 characters, counted after cleaning, an emoji as one.
    expect(cleanCaptionLabel("E")).toBe("E");
    expect(cleanCaptionLabel("a".repeat(40))).toBe("a".repeat(40));
    expect(cleanCaptionLabel(CLAPPER.repeat(40))).toBe(CLAPPER.repeat(40));
    expect(cleanCaptionLabel(` ${"a".repeat(40)}${ZERO_WIDTH_SPACE} `)).toBe("a".repeat(40));
    // A longer name is refused, not cut: the tutor typed it.
    expect(cleanCaptionLabel("a".repeat(41))).toBeNull();
    expect(cleanCaptionLabel(CLAPPER.repeat(41))).toBeNull();
    // Nothing that shows: empty, spaces only, unseen characters only, joiners only.
    expect(cleanCaptionLabel("")).toBeNull();
    expect(cleanCaptionLabel(" \t\n ")).toBeNull();
    expect(cleanCaptionLabel(`${RIGHT_TO_LEFT_OVERRIDE}${ZERO_WIDTH_SPACE}`)).toBeNull();
    expect(cleanCaptionLabel(`${ZWNJ}${ZWJ} ${ZWNJ}`)).toBeNull();
    // Anything but text.
    expect([null, undefined, 7, {}, ["English"]].map((bad) => cleanCaptionLabel(bad))).toEqual([null, null, null, null, null]);
  });

  // Each control, format and space character of the Basic Multilingual Plane, which takes in the
  // unseen set and every character \s folds. The name is cleaned as a file name is, character by
  // character, between letters and between spaces, and a second cleaning changes nothing.
  it("cleanCaptionLabel cleans each hidden or space character exactly as cleanFileName does", () => {
    const characters = Array.from({ length: 0x10000 }, (_, code) => code)
      .filter((code) => code < 0xd800 || code > 0xdfff)
      .map((code) => String.fromCodePoint(code))
      .filter((character) => /[\p{Cc}\p{Cf}\p{Z}\s]/u.test(character));
    expect(characters.length).toBeGreaterThan(100);
    const differ = characters.filter((character) => [`a${character}b`, `a ${character} b`].some((name) => {
      const clean = cleanCaptionLabel(name);
      return clean !== cleanFileName(name) || (clean !== null && cleanCaptionLabel(clean) !== clean);
    }));
    expect(differ.map((character) => `U+${(character.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`)).toEqual([]);
  });
});
