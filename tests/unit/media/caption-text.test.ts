import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as cueModule from "@/lib/media/caption-cues";
import { captionVtt, MAX_CAPTION_BYTES, MAX_CAPTION_CUES, readCaptionCues, type CaptionCue, type CueProblemCode } from "@/lib/media/caption-cues";
import { LECTURE_V1_CLIP_MARGIN_SECONDS } from "@/lib/media/profiles/lecture-v1";
import { MAX_DURATION_SECONDS, MIB } from "@/lib/media/rules";
import { captionBoundMs, cleanCaptionText, type CaptionText } from "@/lib/server/media/caption-text";
import { CAPTION_CUES_MAX } from "@/lib/server/media/fields";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { loadsFrom, SRC } from "./fixtures/module-graph";

// The checks on a caption file a tutor uploads (plan task 5.1a): read, cut to the video's end and
// checked by the core's cue module (5.2a), then written as WebVTT, or refused in words and a
// code. Every non-ASCII character here is built with String.fromCodePoint, so the file stays
// plain ASCII.

const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
const BOM = cp(0xfeff);
const REPLACEMENT = cp(0xfffd);

// The refusals, word for word. They are drafts that no screen shows: the code beside each is what
// a caption screen acts on, and the screen's own words are its card's (task 5.1f).
const NOT_UTF8 = "That file isn't UTF-8 text. Save it as UTF-8 and try again.";
const NO_CUES = "That file has no captions in it. Use a .vtt or .srt subtitle file.";
const NONE_INSIDE = "None of that file's captions can show during this video. Check the file's times, and that it is for this video.";
const TOO_MANY = "That file has more than 20,000 captions. Remove some and try again.";
const LONG_TEXT = "A caption in that file is over 500 characters. Shorten it and try again.";
const TOO_LARGE = "The captions in that file come to over 1 MiB. Remove some and try again.";
const FAULT = "the cue check refused the cut cues for a reason no file can cause: ";

const GOOD = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n";

const cue = (start: number, end: number, text: string): CaptionCue => ({ start, end, text });
/** A cleaned file: its cue count, the cues left out for starting at or after the video's end, then those with no length. */
const ok = (vtt: string, cueCount: number, leftOutAfterEnd = 0, leftOutNoLength = 0): CaptionText =>
  ({ kind: "ok", vtt, cueCount, leftOutAfterEnd, leftOutNoLength });
/** A refused file. The code is plain text, so this file imports no code type and each test writes its code out. */
const refused = (error: string, code: string): CaptionText => loose<CaptionText>({ kind: "refused", error, code });
const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** A file of blocks, each given as its lines, with an empty line after each block. */
const fileOf = (...blocks: readonly (readonly string[])[]): string => blocks.map((lines) => `${lines.join("\n")}\n\n`).join("");

/** The WebVTT the checks write, spelled out: the header, then a numbered block per cue. */
const written = (...cues: readonly (readonly [timing: string, text: string])[]): string =>
  `WEBVTT\n${cues.map(([timing, text], i) => `\n${i + 1}\n${timing}\n${text}\n`).join("")}`;

describe("cleanCaptionText", () => {
  it("an SRT file with a byte order mark and CRLF gives the exact WebVTT text, cueCount 2 and nothing left out", () => {
    const srt = `${BOM}1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nWorld\r\n`;
    const vtt = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHello\n\n2\n00:00:03.000 --> 00:00:04.000\nWorld\n";
    expect(cleanCaptionText(srt, 10_000)).toStrictEqual(ok(vtt, 2, 0));
    // Lone CR line ends read the same, and so does a byte order mark right before a timing line.
    expect(cleanCaptionText(srt.replace(/\r\n/g, "\r"), 10_000)).toStrictEqual(ok(vtt, 2, 0));
    const bare = `${BOM}00:00:01,000 --> 00:00:02,500\r\nHello\r\n\r\n00:00:03,000 --> 00:00:04,000\r\nWorld\r\n`;
    expect(cleanCaptionText(bare, 10_000)).toStrictEqual(ok(vtt, 2, 0));
  });

  it("a WebVTT file's header, notes, styles and cue settings are dropped", () => {
    const file = fileOf(
      ["WEBVTT - Lecture 1", "Kind: captions", "Language: en"],
      ["NOTE written for this test", "on two lines"],
      ["STYLE", "::cue { color: yellow }"],
      ["REGION", "id:notes width:40%"],
      ["intro", "00:00:01.000 --> 00:00:02.000 align:start line:0 position:10%", "<v Roger>Hi</v> <b>there</b>", "again"],
      ["00:00:03.000 --> 00:00:04.000 region:notes", "Bye"],
    );
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(
      ["00:00:01.000 --> 00:00:02.000", "Hi there again"],
      ["00:00:03.000 --> 00:00:04.000", "Bye"],
    ), 2, 0));
  });

  it("blank lines holding spaces or tabs count as blank", () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,000\nHello\n \n2\n00:00:03,000 --> 00:00:04,000\nBye\n\t \t\n3\n00:00:05,000 --> 00:00:06,000\nEnd\n";
    expect(cleanCaptionText(srt, 10_000)).toStrictEqual(ok(written(
      ["00:00:01.000 --> 00:00:02.000", "Hello"],
      ["00:00:03.000 --> 00:00:04.000", "Bye"],
      ["00:00:05.000 --> 00:00:06.000", "End"],
    ), 3, 0));
  });

  it("text that isn't UTF-8 is refused", () => {
    const cafe = (letter: string): string => fileOf(["WEBVTT"], ["00:00:01.000 --> 00:00:02.000", `Caf${letter} au lait`]);
    expect(cleanCaptionText(cafe(REPLACEMENT), 10_000)).toStrictEqual(refused(NOT_UTF8, "caption_not_utf8"));
    // Anywhere in the file, even outside a cue: the browser met bytes it couldn't read as UTF-8.
    expect(cleanCaptionText(cafe("e").replace("WEBVTT", `WEBVTT - Le${REPLACEMENT}on 1`), 10_000)).toStrictEqual(refused(NOT_UTF8, "caption_not_utf8"));
    // A UTF-16 file read as UTF-8, as the browser reads it: its byte order mark becomes two
    // replacement characters, and no timing line reads, since a NUL follows every character. These
    // words still come before the no-captions ones.
    const utf16 = new TextDecoder().decode(Buffer.from(`${BOM}${GOOD}`, "utf16le"));
    expect(cleanCaptionText(utf16, 10_000)).toStrictEqual(refused(NOT_UTF8, "caption_not_utf8"));
    // An accent the browser could read passes.
    expect(cleanCaptionText(cafe(cp(0xe9)), 10_000))
      .toStrictEqual(ok(written(["00:00:01.000 --> 00:00:02.000", `Caf${cp(0xe9)} au lait`]), 1, 0));
  });

  it("< and > become entities, and & is written as &amp;", () => {
    const file = fileOf(
      ["00:00:01.000 --> 00:00:02.000", "1 < 2"],
      ["00:00:02.000 --> 00:00:03.000", "3 > 2 & so on"],
      // References are read first, so this shows as "Tom & Jerry <3 a --> b".
      ["00:00:03.000 --> 00:00:04.000", "Tom &amp; Jerry &lt;3 a --&gt; b"],
      // The reader decodes numeric references and eight named ones only, so this one stays as typed.
      ["00:00:04.000 --> 00:00:05.000", "caf&eacute;"],
    );
    // Only the timing lines hold -->, so no cue text can end its cue or open a tag.
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(
      ["00:00:01.000 --> 00:00:02.000", "1 &lt; 2"],
      ["00:00:02.000 --> 00:00:03.000", "3 &gt; 2 &amp; so on"],
      ["00:00:03.000 --> 00:00:04.000", "Tom &amp; Jerry &lt;3 a --&gt; b"],
      ["00:00:04.000 --> 00:00:05.000", "caf&amp;eacute;"],
    ), 4, 0));
  });

  it("control characters are removed, and a cue they leave empty is left out", () => {
    const file = fileOf(
      ["00:00:01.000 --> 00:00:02.000", `a${cp(0x01)}b${cp(0x1e)}c${cp(0x7f)}d${cp(0x85)}e${cp(0x9f)}f`],
      ["00:00:02.000 --> 00:00:03.000", cp(0x00, 0x08, 0x0e, 0x1f, 0x7f, 0x9f)],
      ["00:00:03.000 --> 00:00:04.000", "kept"],
    );
    // The reader drops the emptied cue, so it never reaches the cut, and the counts don't hold it.
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(
      ["00:00:01.000 --> 00:00:02.000", "abcdef"],
      ["00:00:03.000 --> 00:00:04.000", "kept"],
    ), 2, 0));
  });

  it("the bound: with 10,000 ms, a 9-12 s cue becomes 9.000-10.000, a cue starting at exactly 10 s is left out, and each left-out cue is counted under its own kind", () => {
    const file = fileOf(
      ["00:00:09.000 --> 00:00:12.000", "cut"],
      ["00:00:10.000 --> 00:00:11.000", "at the end"],
      ["00:00:05.000 --> 00:00:05.000", "no length"],
      ["00:00:12.000 --> 00:00:13.000", "after the end"],
      ["00:00:09.999 --> 00:00:10.000", "last millisecond"],
      // Emptied by the reader, so not counted: the counts hold only what the cut leaves out.
      ["00:00:06.000 --> 00:00:07.000", "<i></i>"],
    );
    // Two start at or after the end, and one has no length.
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(
      ["00:00:09.000 --> 00:00:10.000", "cut"],
      ["00:00:09.999 --> 00:00:10.000", "last millisecond"],
    ), 2, 2, 1));
  });

  it("a cue that ends at or before its start is left out", () => {
    const file = fileOf(
      ["00:00:01.000 --> 00:00:02.000", "a"],
      ["00:00:03.000 --> 00:00:03.000", "no length"],
      ["00:00:05.000 --> 00:00:04.999", "backwards"],
      ["00:00:06.000 --> 00:00:06.001", "b"],
    );
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(
      ["00:00:01.000 --> 00:00:02.000", "a"],
      ["00:00:06.000 --> 00:00:06.001", "b"],
    ), 2, 0, 2));
  });

  // The two kinds of left-out cue, told apart (task 5.1f; the captions mock's Q2). Every cue here
  // carries a word: the reader drops a cue with none before the cut sees it, and no count holds it.
  it("a cue whose end isn't after its start has no length, whatever its start: inside the video, at its end or past it", () => {
    const file = fileOf(
      ["00:00:01.000 --> 00:00:02.000", "kept"],
      ["00:00:05.000 --> 00:00:05.000", "no length"],
      ["00:00:07.000 --> 00:00:06.000", "backwards"],
      ["00:00:10.000 --> 00:00:10.000", "no length at the end"],
      ["00:00:12.000 --> 00:00:12.000", "no length after the end"],
      ["00:00:13.000 --> 00:00:12.000", "backwards after the end"],
    );
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(["00:00:01.000 --> 00:00:02.000", "kept"]), 1, 0, 5));
  });

  it("a cue that starts at the video's end or after it, with an end after its start, is counted as after the end", () => {
    const file = fileOf(
      ["00:00:09.999 --> 00:00:10.000", "last millisecond"],
      ["00:00:10.000 --> 00:00:11.000", "at the end"],
      ["00:00:10.001 --> 00:00:10.002", "a millisecond after the end"],
      ["00:00:12.000 --> 00:00:13.000", "after the end"],
    );
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(["00:00:09.999 --> 00:00:10.000", "last millisecond"]), 1, 3, 0));
  });

  it("the two counts add up to what the cut left out, and never count a cue the reader dropped", () => {
    const file = fileOf(
      ["00:00:01.000 --> 00:00:02.000", "kept one"],
      ["00:00:09.500 --> 00:00:12.000", "cut"],
      ["00:00:10.000 --> 00:00:10.500", "at the end"],
      ["00:00:30.000 --> 00:00:31.000", "after the end"],
      ["00:00:04.000 --> 00:00:04.000", "no length"],
      ["00:00:06.000 --> 00:00:05.000", "backwards"],
      ["00:00:40.000 --> 00:00:39.000", "backwards after the end"],
      // The reader drops these two before the cut: one with no words once cleaned, one whose timing line can't be read.
      ["00:00:03.000 --> 00:00:03.500", "<i></i>"],
      ["foo --> bar", "lost"],
    );
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(ok(written(
      ["00:00:01.000 --> 00:00:02.000", "kept one"],
      ["00:00:09.500 --> 00:00:10.000", "cut"],
    ), 2, 2, 3));
    // What the reader gave the cut: the 2 kept, the 2 after the end and the 3 with no length.
    expect(readCaptionCues(file)).toHaveLength(7);
  });

  it("compares, cuts and writes whole milliseconds, though many don't come back whole from seconds", () => {
    // The reader gives seconds, and 1.001 * 1000 is 1000.9999999999999, 2.007 * 1000 is
    // 2007.0000000000002 and 1024.003 * 1000 is 1024002.9999999999, so each time must be rounded.
    expect(cleanCaptionText(fileOf(["00:00:01.001 --> 00:00:02.007", "kept"]), 10_000))
      .toStrictEqual(ok(written(["00:00:01.001 --> 00:00:02.007", "kept"]), 1, 0));
    // A video of 1,024,003 ms: the cue ending at its end is kept whole, and the one starting there is left out.
    const file = fileOf(["00:17:00.000 --> 00:17:04.003", "kept"], ["00:17:04.003 --> 00:17:05.000", "at the end"]);
    expect(cleanCaptionText(file, 1_024_003)).toStrictEqual(ok(written(["00:17:00.000 --> 00:17:04.003", "kept"]), 1, 1));
  });

  it("cues sort by start, then end, and ties keep file order", () => {
    const file = fileOf(
      ["00:00:05.000 --> 00:00:06.000", "b"],
      ["00:00:01.000 --> 00:00:10.000", "long"],
      ["00:00:02.000 --> 00:00:03.000", "short"],
      ["00:00:05.000 --> 00:00:05.500", "c"],
      ["00:00:05.000 --> 00:00:05.500", "d"],
    );
    // By end alone, short would come first and long last; by start alone, b would come before c.
    expect(cleanCaptionText(file, 20_000)).toStrictEqual(ok(written(
      ["00:00:01.000 --> 00:00:10.000", "long"],
      ["00:00:02.000 --> 00:00:03.000", "short"],
      ["00:00:05.000 --> 00:00:05.500", "c"],
      ["00:00:05.000 --> 00:00:05.500", "d"],
      ["00:00:05.000 --> 00:00:06.000", "b"],
    ), 5, 0));
  });

  it("a file with no cues gets the editor's words", () => {
    const empty = [
      "", "WEBVTT\n", fileOf(["WEBVTT"], ["NOTE nothing yet"]), "garbage",
      fileOf(["00:00:01.000 --> 00:00:02.000", "<i></i>"]), fileOf(["foo --> bar", "lost"]),
    ];
    expect(empty.map((file) => cleanCaptionText(file, 10_000))).toStrictEqual(empty.map(() => refused(NO_CUES, "caption_no_cues")));
    // The old video editor says the same for the same file.
    expect(readFileSync(join(SRC, "components", "tutor", "video-editor.tsx"), "utf8")).toContain(`"${NO_CUES}"`);
  });

  it("20,000 cues pass and 20,001 are refused", () => {
    // Cue i shows from i s to i.5 s, so the 20,001st starts at 20,000 s, 05:33:20.
    const most = captionVtt(Array.from({ length: 20_000 }, (_, i) => cue(i, i + 0.5, "a")));
    const over = `${most}\n20001\n05:33:20.000 --> 05:33:20.500\na\n`;
    // Long enough for all 20,001 cues, so only the count can refuse them.
    expect(cleanCaptionText(over, 20_001_000)).toStrictEqual(refused(TOO_MANY, "caption_too_many_cues"));
    // Counted after the cut: with the last cue at the video's end, the other 20,000 are kept and pass.
    expect(cleanCaptionText(over, 20_000_000)).toStrictEqual(ok(most, 20_000, 1));
  });

  it("a file with no cue inside the video, or none with any length, is refused", () => {
    const file = fileOf(
      ["00:00:10.000 --> 00:00:11.000", "at the end"],
      ["00:00:12.000 --> 00:00:13.000", "after the end"],
      ["00:00:05.000 --> 00:00:05.000", "no length"],
      ["100000:00:00.000 --> 100000:00:01.000", "far past any video"],
    );
    expect(cleanCaptionText(file, 10_000)).toStrictEqual(refused(NONE_INSIDE, "caption_none_inside"));
    // Inside the video but with no length, these can't show either, so the words don't blame the video's end.
    const noLength = fileOf(["00:00:05.000 --> 00:00:05.000", "no length"], ["00:00:07.000 --> 00:00:06.000", "backwards"]);
    expect(cleanCaptionText(noLength, 10_000)).toStrictEqual(refused(NONE_INSIDE, "caption_none_inside"));
  });

  it("over 1 MiB of WebVTT is refused, with many 500-character cues", () => {
    const letters = (count: number): string => captionVtt(Array.from({ length: count }, (_, i) => cue(i, i + 1, "a".repeat(500))));
    // 1,954 such cues write 378 bytes under 1 MiB, and 1,955 write 159 over it. The exact edge,
    // and bytes rather than UTF-16 units, are caption-cues.test.ts's.
    expect([1_954, 1_955].map((count) => utf8Length(letters(count)))).toEqual([MIB - 378, MIB + 159]);
    expect(cleanCaptionText(letters(1_954), 2_000_000)).toStrictEqual(ok(letters(1_954), 1_954, 0));
    expect(cleanCaptionText(letters(1_955), 2_000_000)).toStrictEqual(refused(TOO_LARGE, "caption_too_large"));
  });

  it("a caption over 500 characters is refused", () => {
    const one = (text: string): string => fileOf(["00:00:01.000 --> 00:00:02.000", text]);
    expect(cleanCaptionText(one("a".repeat(500)), 10_000))
      .toStrictEqual(ok(written(["00:00:01.000 --> 00:00:02.000", "a".repeat(500)]), 1, 0));
    expect(cleanCaptionText(one("a".repeat(501)), 10_000)).toStrictEqual(refused(LONG_TEXT, "caption_long_text"));
  });

  // The caption route answers the code beside the words, and a screen shows its own card by the
  // code alone (task 5.1f), so each refusal must have a code that no other refusal shares.
  it("each refusal carries its own code beside its words", () => {
    const most = captionVtt(Array.from({ length: 20_000 }, (_, i) => cue(i, i + 0.5, "a")));
    const noneInside = fileOf(
      ["00:00:10.000 --> 00:00:11.000", "at the end"],
      ["00:00:12.000 --> 00:00:13.000", "after the end"],
      ["00:00:05.000 --> 00:00:05.000", "no length"],
      ["100000:00:00.000 --> 100000:00:01.000", "far past any video"],
    );
    // One file per refusal, as the tests above build them: not UTF-8, no cues, none inside the
    // video, 20,001 cues, a caption of 501 characters, and 1 MiB and 159 bytes of WebVTT.
    const results = [
      cleanCaptionText(fileOf(["WEBVTT"], ["00:00:01.000 --> 00:00:02.000", `Caf${REPLACEMENT} au lait`]), 10_000),
      cleanCaptionText("garbage", 10_000),
      cleanCaptionText(noneInside, 10_000),
      cleanCaptionText(`${most}\n20001\n05:33:20.000 --> 05:33:20.500\na\n`, 20_001_000),
      cleanCaptionText(fileOf(["00:00:01.000 --> 00:00:02.000", "a".repeat(501)]), 10_000),
      cleanCaptionText(captionVtt(Array.from({ length: 1_955 }, (_, i) => cue(i, i + 1, "a".repeat(500)))), 2_000_000),
    ];
    const pairs = results.map((result) => (result.kind === "refused" ? [result.error, result.code] : [result.kind]));
    expect(pairs).toEqual([
      [NOT_UTF8, "caption_not_utf8"],
      [NO_CUES, "caption_no_cues"],
      [NONE_INSIDE, "caption_none_inside"],
      [TOO_MANY, "caption_too_many_cues"],
      [LONG_TEXT, "caption_long_text"],
      [TOO_LARGE, "caption_too_large"],
    ]);
    expect(new Set(pairs.map(([, code]) => code)).size).toBe(6);
  });

  it("wrong argument types throw a TypeError", () => {
    // An array holding U+FFFD would pass an includes check, so the type is checked first.
    const texts = [null, undefined, 5, {}, [REPLACEMENT]];
    expect(texts.map((bad) => isRefusalOf(thrownBy(() => cleanCaptionText(loose<string>(bad), 10_000)), "text")))
      .toEqual(texts.map(() => true));
    const bounds = [0, -1, 1.5, NaN, Infinity, "10000", 2 ** 53, null, undefined];
    // Before any refusal: a bad bound throws even for a file with no cues or one that isn't UTF-8.
    const files = [GOOD, "", REPLACEMENT];
    expect(bounds.flatMap((bad) => files.map((file) => isRefusalOf(thrownBy(() => cleanCaptionText(file, loose<number>(bad))), "boundMs"))))
      .toEqual(bounds.flatMap(() => files.map(() => true)));
  });
});

// Once a file is read and cut, the cue check can find only too many cues, a long cue or too many
// bytes. Any other code would be a bug in the cut, not the tutor's fault, so it throws.
describe("a problem no file can cause once read and cut", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const FAULTS: readonly CueProblemCode[] = ["not_a_list", "no_cues", "not_a_cue", "bad_start", "bad_end", "past_the_end", "empty_text"];

  const checkGives = (...codes: readonly CueProblemCode[]): void => {
    jest.spyOn(cueModule, "checkCaptionCues").mockReturnValueOnce({ ok: false, problems: codes.map((code, index) => ({ index, code })) });
  };

  it.each(FAULTS)("%s throws, rather than blame the tutor's file", (code) => {
    checkGives(code);
    expect(() => cleanCaptionText(GOOD, 10_000)).toThrow(`${FAULT}${code}`);
  });

  it("throws when one comes after a problem a file can cause, and when no problem is named", () => {
    checkGives("long_text", "past_the_end");
    expect(() => cleanCaptionText(GOOD, 10_000)).toThrow(`${FAULT}past_the_end`);
    checkGives();
    expect(() => cleanCaptionText(GOOD, 10_000)).toThrow(`${FAULT}none given`);
  });
});

describe("captionBoundMs", () => {
  it("gives the video's length when it is a positive whole number of milliseconds", () => {
    const lengths = [1, 754_000, 14_401_500, 36_000_000];
    expect(lengths.map((length) => captionBoundMs(length))).toEqual(lengths);
  });

  it("gives 14,401,500 ms otherwise: the highest cap, the clip margin past it and lecture-v1's 500 ms of slack", () => {
    expect((MAX_DURATION_SECONDS + LECTURE_V1_CLIP_MARGIN_SECONDS) * 1000 + 500).toBe(14_401_500);
    // lecture-v1.ts doesn't export its slack, so its source is read: a change there must come here too.
    expect(readFileSync(join(SRC, "lib", "media", "profiles", "lecture-v1.ts"), "utf8")).toContain("const OVER_CAP_TOLERANCE_MS = 500;");
    const unknown: readonly (number | null)[] = [null, 0, -1, 1.5, NaN, Infinity, 2 ** 53];
    expect(unknown.map((length) => captionBoundMs(length))).toEqual(unknown.map(() => 14_401_500));
  });
});

describe("the caption caps", () => {
  it("keeps fields.ts's cue cap, which the table's CHECK holds, equal to the cue check's, and the byte cap at the 1 MiB the S3 read covers", () => {
    expect(CAPTION_CUES_MAX).toBe(MAX_CAPTION_CUES);
    expect(MAX_CAPTION_BYTES).toBe(MIB);
  });
});

describe("what caption-text.ts loads", () => {
  it("reads through the core's cue module and never loads video-edit.ts, home of parseVtt", () => {
    const { files } = loadsFrom(join(SRC, "lib", "server", "media", "caption-text.ts"));
    expect(files).toContain(join(SRC, "lib", "media", "caption-cues.ts"));
    expect(files).not.toContain(join(SRC, "lib", "video", "video-edit.ts"));
  });
});
