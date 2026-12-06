import { join, relative } from "node:path";
import {
  captionVtt,
  checkCaptionCues,
  cleanCueText,
  MAX_CAPTION_BYTES,
  MAX_CAPTION_CUES,
  MAX_CUE_CHARACTERS,
  readCaptionCues,
  type CaptionCue,
  type CueCheck,
  type CueProblemCode,
} from "@/lib/media/caption-cues";
import { MIB } from "@/lib/media/rules";
import { isRefusalOf, loose, thrownBy } from "./fixtures/errors";
import { loadsFrom, ROOT, SRC } from "./fixtures/module-graph";

// The core's caption cues (plan task 5.2a): checked, written as WebVTT and read back. The caption
// routes and the caption editor share the module, and the editor runs it in the browser, so it
// loads nothing but rules.ts. Every non-ASCII character here is built with String.fromCodePoint,
// so the file stays plain ASCII.

const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
const LS = cp(0x2028);
const NBSP = cp(0xa0);
const LRM = cp(0x200e);
const RLM = cp(0x200f);
const ALM = cp(0x61c);
const RLI = cp(0x2067);
const PDI = cp(0x2069);
const ZWJ = cp(0x200d);
const ZWNJ = cp(0x200c);
const ZWSP = cp(0x200b);
const EMOJI = cp(0x1f600);
// Man, woman and girl joined with ZWJ: one emoji on screen.
const FAMILY = [cp(0x1f468), cp(0x1f469), cp(0x1f467)].join(ZWJ);

const cue = (start: number, end: number, text: string): CaptionCue => ({ start, end, text });
const passes = (cues: readonly CaptionCue[]): CueCheck => ({ ok: true, cues });
const fails = (...problems: readonly (readonly [number, CueProblemCode])[]): CueCheck =>
  ({ ok: false, problems: problems.map(([index, code]) => ({ index, code })) });
const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** Freezes a list and each cue in it, so a write to either throws. */
const deepFreeze = <T>(list: readonly T[]): readonly T[] => Object.freeze(list.map((item) => Object.freeze(item)));

/** The cues of a check that must pass. Throws otherwise, so no later assertion can pass on an empty list. */
function cuesOf(check: CueCheck): readonly CaptionCue[] {
  if (!check.ok) throw new Error(`expected clean cues, got ${JSON.stringify(check.problems)}`);
  return check.cues;
}

/** What one call returns, and how long it took in milliseconds. */
function timed<T>(call: () => T): { readonly result: T; readonly ms: number } {
  const started = performance.now();
  const result = call();
  return { result, ms: performance.now() - started };
}

describe("cleanCueText", () => {
  const SPACED = `  Hello\n\tworld${LS}${NBSP}again\f\v end  `;
  const MARKED = `${LRM}a${RLM}${ALM}${RLI}b${PDI}${ZWJ}${ZWNJ}${ZWSP}${FAMILY}`;
  // The last holds each end of the two control ranges.
  const CONTROLLED = [`a ${cp(0x01)} b`, `x${cp(0x85)}${cp(0x1e)}y`, `a${cp(0x08, 0x0e, 0x1f, 0x7f, 0x9f)}b`];
  const TYPED = "a < b && c > d ~";

  it("joins lines and runs of any whitespace into one space, and trims", () => {
    expect(cleanCueText(SPACED)).toBe("Hello world again end");
    // Each whitespace control alone between two letters becomes a space, not nothing.
    expect(cleanCueText("1\t2\n3\r4\v5\f6")).toBe("1 2 3 4 5 6");
  });

  it("removes control characters and keeps bidi marks, joiners and emoji", () => {
    expect(CONTROLLED.map((text) => cleanCueText(text))).toEqual(["a b", "xy", "ab"]);
    expect(cleanCueText(MARKED)).toBe(MARKED);
  });

  it("keeps <, > and & as typed", () => {
    expect(cleanCueText(TYPED)).toBe(TYPED);
  });

  it("cleaning twice changes nothing", () => {
    const once = [SPACED, ...CONTROLLED, MARKED, TYPED].map((text) => cleanCueText(text));
    expect(once.map((text) => cleanCueText(text))).toEqual(once);
  });

  it("refuses anything but text, naming text", () => {
    const refusals = [1, null, undefined, {}, ["a"]].map((bad) => isRefusalOf(thrownBy(() => cleanCueText(loose<string>(bad))), "text"));
    expect(refusals).toEqual([true, true, true, true, true]);
  });
});

describe("checkCaptionCues", () => {
  it("rounds times to whole milliseconds, cleans texts, and sorts by start, then end, then given order", () => {
    const given = [cue(5, 6, " b "), cue(1.0004, 2.0006, "a\nx"), cue(5, 5.5, "c"), cue(5, 5.5, "d")];
    expect(checkCaptionCues(given, 10_000)).toEqual(passes([cue(1, 2.001, "a x"), cue(5, 5.5, "c"), cue(5, 5.5, "d"), cue(5, 6, "b")]));
  });

  it("never changes its input", () => {
    // Two cues, out of order: Node sorts a frozen list of one cue without throwing.
    const clean = deepFreeze([cue(5, 6, " b "), cue(1, 2, "a")]);
    const bad = deepFreeze([loose<CaptionCue>({ start: "1", end: 2, text: "x" }), loose<CaptionCue>(null), cue(3, 3, " ")]);
    const copies = [clean, bad].map((list) => JSON.parse(JSON.stringify(list)) as unknown);
    expect([clean, bad].map((list) => thrownBy(() => checkCaptionCues(list, 10_000)))).toEqual([undefined, undefined]);
    expect([clean, bad]).toEqual(copies);
    const made = cuesOf(checkCaptionCues(clean, 10_000));
    expect(made).toHaveLength(2);
    expect(made.filter((one) => clean.includes(one))).toEqual([]);
  });

  it("allows overlapping cues", () => {
    const overlapping = [cue(0, 5, "a"), cue(2, 3, "b")];
    expect(checkCaptionCues(overlapping, 10_000)).toEqual(passes(overlapping));
  });

  it("an end at the video's length passes, and one millisecond past it does not", () => {
    expect(checkCaptionCues([cue(0, 754, "a")], 754_000)).toEqual(passes([cue(0, 754, "a")]));
    expect(checkCaptionCues([cue(0, 754.0004, "a")], 754_000)).toEqual(passes([cue(0, 754, "a")]));
    expect(checkCaptionCues([cue(0, 754.001, "a")], 754_000)).toEqual(fails([0, "past_the_end"]));
  });

  it("names each bad cue by its index as given, time before text, at most one of each", () => {
    const given = [
      cue(9, 10, "ok"), { start: "1", end: 2, text: "x" }, cue(3, 3, "  "), cue(NaN, 1, "x"), cue(1, 0.5, "x"),
      null, [1, 2, "x"], { start: 1, end: 2, text: 5 }, cue(1, 99, "y".repeat(501)),
      // An end that is a numeric string, then two cues with two time faults each: only the first counts.
      { start: 1, end: "2", text: "x" }, cue(70, 65, "x"), cue(NaN, NaN, "x"),
    ];
    expect(checkCaptionCues(given, 60_000)).toEqual(fails(
      [1, "not_a_cue"], [2, "bad_end"], [2, "empty_text"], [3, "bad_start"], [4, "bad_end"],
      [5, "not_a_cue"], [6, "not_a_cue"], [7, "not_a_cue"], [8, "past_the_end"], [8, "long_text"],
      [9, "not_a_cue"], [10, "bad_end"], [11, "bad_start"],
    ));
  });

  it("a start a hair below zero rounds to 0, and one that rounds below zero is refused", () => {
    const made = cuesOf(checkCaptionCues([cue(-0.0004, 1, "a")], 10_000));
    expect(made).toEqual([cue(0, 1, "a")]);
    expect(Object.is(made[0].start, 0)).toBe(true);
    const bad = [cue(-0.0006, 1, "a"), cue(Infinity, 1, "a"), cue(0, 2 ** 53, "a")];
    expect(checkCaptionCues(bad, 10_000)).toEqual(fails([0, "bad_start"], [1, "bad_start"], [2, "bad_end"]));
  });

  it("counts characters, not UTF-16 units", () => {
    expect(MAX_CUE_CHARACTERS).toBe(500);
    expect(checkCaptionCues([cue(0, 1, EMOJI.repeat(500))], 10_000)).toEqual(passes([cue(0, 1, EMOJI.repeat(500))]));
    expect(checkCaptionCues([cue(0, 1, EMOJI.repeat(501))], 10_000)).toEqual(fails([0, "long_text"]));
  });

  it("refuses a value that is not a list, and an empty list", () => {
    const notLists = ["x", {}, null, undefined, 5].map((value) => checkCaptionCues(value, 10_000));
    expect(notLists).toEqual(Array.from({ length: 5 }, () => fails([-1, "not_a_list"])));
    expect(checkCaptionCues([], 10_000)).toEqual(fails([-1, "no_cues"]));
  });

  it("refuses captions over 1 MiB, counted in UTF-8 bytes of the written file", () => {
    expect(MAX_CAPTION_BYTES).toBe(MIB);
    // 1,954 one-second cues of 500 letters and a last cue of 341 fill exactly 1 MiB.
    const filled = (letter: string, last: number): readonly CaptionCue[] => [
      ...Array.from({ length: 1_954 }, (_, i) => cue(i, i + 1, letter.repeat(500))),
      cue(1_954, 1_955, letter.repeat(last)),
    ];
    expect(utf8Length(captionVtt(filled("a", 341)))).toBe(MIB);
    expect(checkCaptionCues(filled("a", 341), 14_400_000)).toEqual(passes(filled("a", 341)));
    expect(checkCaptionCues(filled("a", 342), 14_400_000)).toEqual(fails([-1, "too_large"]));
    // Two UTF-8 bytes each but one UTF-16 unit, so this file is exactly 1 MiB long in UTF-16 units.
    const accented = filled(cp(0xe9), 341);
    expect(captionVtt(accented).length).toBe(MIB);
    expect(checkCaptionCues(accented, 14_400_000)).toEqual(fails([-1, "too_large"]));
  });

  it("refuses a length that is not a positive whole number of milliseconds, naming lengthMs", () => {
    const refusals = [0, -1, 1.5, NaN, Infinity, "1000", 2 ** 53]
      .map((lengthMs) => isRefusalOf(thrownBy(() => checkCaptionCues([cue(0, 1, "a")], loose<number>(lengthMs))), "lengthMs"));
    expect(refusals).toEqual(Array.from({ length: 7 }, () => true));
  });

  it("ignores keys other than start, end and text, and leaves them out", () => {
    const check = checkCaptionCues([{ start: 0, end: 1, text: "a", id: "x", speaker: "y" }], 10_000);
    expect(check).toStrictEqual({ ok: true, cues: [{ start: 0, end: 1, text: "a" }] });
  });

  it("takes 20,000 one-letter cues and refuses 20,001, with one problem for the whole list before any per-cue check", () => {
    expect(MAX_CAPTION_CUES).toBe(20_000);
    const many = (count: number): readonly CaptionCue[] => Array.from({ length: count }, (_, i) => cue(i, i + 0.5, "a"));
    // Long enough for all 20,001 cues, so only the count can refuse the longer list.
    const lengthMs = 20_001_000;
    const most = cuesOf(checkCaptionCues(many(20_000), lengthMs));
    expect(most).toHaveLength(20_000);
    // About 769 KB, so the byte cap is not what refuses the next list.
    expect(utf8Length(captionVtt(most))).toBe(768_901);
    expect(checkCaptionCues(many(20_001), lengthMs)).toEqual(fails([-1, "too_many"]));
    expect(checkCaptionCues(Array.from({ length: 20_001 }, () => null), lengthMs)).toEqual(fails([-1, "too_many"]));
    // No entry of a list over the cap is read at all.
    const start = jest.fn((): number => 0);
    const counted = loose<CaptionCue>({ get start(): number { return start(); }, end: 1, text: "a" });
    expect(checkCaptionCues(Array.from({ length: 20_001 }, () => counted), lengthMs)).toEqual(fails([-1, "too_many"]));
    expect(start).not.toHaveBeenCalled();
  });
});

describe("captionVtt", () => {
  it("writes the exact file: the header, then one numbered block per cue", () => {
    expect(captionVtt([cue(1, 2.5, "Hello"), cue(3661.5, 3665, "Bye")]))
      .toBe("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHello\n\n2\n01:01:01.500 --> 01:01:05.000\nBye\n");
  });

  it("rounds to whole milliseconds and carries into the next minute and hour", () => {
    expect(captionVtt([cue(59.9996, 3599.9996, "a")])).toContain("\n00:01:00.000 --> 01:00:00.000\n");
  });

  it("escapes &, < and > in one pass, so only timing lines hold -->", () => {
    const file = captionVtt([cue(0, 1, "a < b && c > d --> e"), cue(1, 2, "x")]);
    expect(file).toContain("\na &lt; b &amp;&amp; c &gt; d --&gt; e\n");
    const arrows = file.split("\n").filter((line) => line.includes("-->"));
    expect(arrows).toHaveLength(2);
    expect(arrows.filter((line) => !/^\d{2,}:\d{2}:\d{2}\.\d{3} --> \d{2,}:\d{2}:\d{2}\.\d{3}$/.test(line))).toEqual([]);
  });

  it("writes only the header for no cues", () => {
    expect(captionVtt([])).toBe("WEBVTT\n");
  });

  it("pads hours to two digits, and writes more when needed", () => {
    expect(captionVtt([cue(9, 36_000, "a")])).toContain("\n00:00:09.000 --> 10:00:00.000\n");
    expect(captionVtt([cue(9, 360_000, "a")])).toContain("\n00:00:09.000 --> 100:00:00.000\n");
  });

  it("refuses a bad list, naming cues", () => {
    const bad = [
      "x", 5, null, [null], [cue(NaN, 1, "a")], [cue(-1, 1, "a")], [cue(0, Infinity, "a")],
      [{ start: 0, end: 1, text: 5 }], [{ start: 0, end: "1", text: "a" }],
    ];
    const refusals = bad.map((cues) => isRefusalOf(thrownBy(() => captionVtt(loose<CaptionCue[]>(cues))), "cues"));
    expect(refusals).toEqual(Array.from({ length: 9 }, () => true));
  });

  it("writes each text cleaned, so a text can't add a line or end its cue", () => {
    expect(captionVtt([cue(0, 1, `a\n\nb${cp(0)}c`)])).toBe("WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\na bc\n");
  });
});

describe("readCaptionCues", () => {
  const textsOfOneCue = (text: string): readonly string[] =>
    readCaptionCues(`00:00.000 --> 00:01.000\n${text}\n`).map((one) => one.text);

  it("reads back what captionVtt writes", () => {
    const given = [cue(0, 1.5, "Tom & Jerry <3"), cue(1.5, 2.001, `${LRM}right${RLM}`), cue(2, 4, "a --> b"), cue(3599.999, 36_000, `${EMOJI} end`)];
    const sample = cuesOf(checkCaptionCues(given, 36_000_000));
    expect(sample).toHaveLength(4);
    const written = captionVtt(sample);
    expect(readCaptionCues(written)).toEqual(sample);
    expect(captionVtt(readCaptionCues(written))).toBe(written);
    expect(checkCaptionCues(readCaptionCues(written), 36_000_000)).toEqual(passes(sample));
    // Past 99 hours the hours take three digits, and they read back too.
    const late = [cue(359_999.999, 360_000, "z")];
    expect(readCaptionCues(captionVtt(late))).toEqual(late);
  });

  it("reads WebVTT as browsers do: header, NOTE, STYLE and REGION blocks, identifiers, settings, tags and joined lines", () => {
    const file = [
      `${cp(0xfeff)}WEBVTT - Lecture 1`, "",
      "NOTE written for this test", "on two lines", "",
      "STYLE", "::cue { color: yellow }", "",
      "REGION", "id:notes width:40%", "",
      "intro", "00:00:01.000 --> 00:00:02.000 align:start line:0", "<v Roger>Hi</v> <b>there</b>", "second line", "",
      "00:00:03.000 --> 00:00:04.000", "<i></i>", "",
      "00:00:05.000 --> 00:00:06.000", "Last", "",
    ].join("\n");
    expect(readCaptionCues(file)).toEqual([cue(1, 2, "Hi there second line"), cue(5, 6, "Last")]);
  });

  it("decodes character references once, after tags are dropped", () => {
    const dash = cp(0x2014);
    expect(textsOfOneCue("&amp;lt;")).toEqual(["&lt;"]);
    expect(textsOfOneCue("&lt;b&gt;bold&lt;/b&gt;")).toEqual(["<b>bold</b>"]);
    expect(textsOfOneCue("a&nbsp;b")).toEqual(["a b"]);
    expect(textsOfOneCue("&lrm;x&rlm;")).toEqual([`${LRM}x${RLM}`]);
    expect(textsOfOneCue("&quot;hi&quot; it&apos;s &#39;ok&#39; &#x2014; &#X2014;")).toEqual([`"hi" it's 'ok' ${dash} ${dash}`]);
    expect(textsOfOneCue("&#xD7FF; &#xE000; &#x1F600; &#128512; &#x10FFFF;"))
      .toEqual([[cp(0xd7ff), cp(0xe000), EMOJI, EMOJI, cp(0x10ffff)].join(" ")]);
    expect(textsOfOneCue("&copy; &foo; &#xD800; &#xDFFF; &#0; &#1114112;")).toEqual(["&copy; &foo; &#xD800; &#xDFFF; &#0; &#1114112;"]);
  });

  it("reads SRT: a comma before the milliseconds, and CRLF or lone CR line ends", () => {
    const srt = "1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nWorld\r\n";
    const expected = [cue(1, 2.5, "Hello"), cue(3, 4, "World")];
    expect(readCaptionCues(srt)).toEqual(expected);
    expect(readCaptionCues(srt.replace(/\r\n/g, "\r"))).toEqual(expected);
  });

  it("reads times with or without hours and with 1 to 3 fraction digits", () => {
    // No line end after the text, so the last cue closes at the end of the file.
    expect(readCaptionCues("00:01.5 --> 1:00:00.25\na")).toEqual([cue(1.5, 3600.25, "a")]);
    expect(readCaptionCues("00:00:01.123 --> 00:00:02.1\nb")).toEqual([cue(1.123, 2.1, "b")]);
  });

  it("skips blocks it can't read", () => {
    const file = "WEBVTT\n\n00:01 --> 00:02\nlost\n\nfoo --> bar\nlost too\n\n00:00:03.000 --> 00:00:04.000\nKept\n";
    expect(readCaptionCues(file)).toEqual([cue(3, 4, "Kept")]);
    // A line holding --> closes the open cue even when it can't be read.
    expect(readCaptionCues("00:00:01.000 --> 00:00:02.000\nHi\n00:01 --> 00:02\nlost\n")).toEqual([cue(1, 2, "Hi")]);
    expect(readCaptionCues("garbage")).toEqual([]);
    expect(readCaptionCues("")).toEqual([]);
  });

  it("refuses anything but text, naming vtt", () => {
    const refusals = [null, undefined, 5, {}].map((bad) => isRefusalOf(thrownBy(() => readCaptionCues(loose<string>(bad))), "vtt"));
    expect(refusals).toEqual([true, true, true, true]);
  });

  it("starts a new cue at each timing line, and a line of only spaces ends a cue", () => {
    expect(readCaptionCues("WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n00:03.000 --> 00:04.000\nBye\n"))
      .toEqual([cue(1, 2, "Hi"), cue(3, 4, "Bye")]);
    expect(readCaptionCues("1\n00:00:01,000 --> 00:00:02,000\nHello\n \n2\n00:00:03,000 --> 00:00:04,000\nBye\n"))
      .toEqual([cue(1, 2, "Hello"), cue(3, 4, "Bye")]);
    expect(readCaptionCues("1\n00:00:01,000 --> 00:00:02,000\nHello\n\t\n2\n00:00:03,000 --> 00:00:04,000\nBye\n"))
      .toEqual([cue(1, 2, "Hello"), cue(3, 4, "Bye")]);
  });

  it("returns the cues in file order, unchecked", () => {
    const file = "00:00:05.000 --> 00:00:06.000\nb\n\n00:00:01.000 --> 00:00:02.000\na\n\n00:00:05.000 --> 00:00:01.000\nx\n";
    expect(readCaptionCues(file)).toEqual([cue(5, 6, "b"), cue(1, 2, "a"), cue(5, 1, "x")]);
  });

  // A tutor's upload can be 2 MiB. parseVtt's two patterns (video-edit.ts:102-103) backtrack
  // quadratically and take seconds on a line like these; the reader's take well under a millisecond.
  it("reads a 50,000-digit timing line in linear time", () => {
    const { result, ms } = timed(() => readCaptionCues(`WEBVTT\n\n${"0".repeat(50_000)} --> 1\nlost\n`));
    expect(result).toEqual([]);
    expect(ms).toBeLessThan(250);
  });

  it("strips tags in linear time and keeps an unclosed <", () => {
    const text = `${"<".repeat(50_000)}b`;
    const { result, ms } = timed(() => readCaptionCues(`00:00.000 --> 00:01.000\n${text}\n`));
    expect(result).toEqual([cue(0, 1, text)]);
    expect(ms).toBeLessThan(250);
    expect(textsOfOneCue("a <i>b</i> c < d")).toEqual(["a b c < d"]);
    // A tag inside a word, such as a karaoke timestamp, leaves no space behind.
    expect(textsOfOneCue("w<b>or</b>d Hel<00:00:01.500>lo")).toEqual(["word Hello"]);
  });

  it("reads a timing line with leading spaces and an SRT comma", () => {
    expect(readCaptionCues("   00:00:01,000 --> 00:00:02,000\nHello\n")).toEqual([cue(1, 2, "Hello")]);
    expect(readCaptionCues("\t00:00:01,000 --> 00:00:02,000\nHello\n")).toEqual([cue(1, 2, "Hello")]);
  });
});

describe("what caption-cues.ts loads", () => {
  it("loads only rules.ts, and no package, so the browser can load it", () => {
    const core = join(SRC, "lib", "media");
    const named = (files: readonly string[]): readonly string[] => files.map((file) => relative(ROOT, file)).sort();
    const { files, packages } = loadsFrom(join(core, "caption-cues.ts"));
    expect(named(files)).toEqual(named([join(core, "caption-cues.ts"), join(core, "rules.ts")]));
    expect(packages).toEqual([]);
  });
});
