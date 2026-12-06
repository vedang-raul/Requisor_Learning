import { MIB } from "./rules";

// Caption cues for uploaded videos, in one place: checked, written as WebVTT and read back. The
// caption routes (plan task 5.1) and the caption editor (5.2) share it, and the editor runs it in
// the browser, so it loads nothing but rules.ts and no package, and it runs in Safari 15: no
// lookbehind, no regex v flag, and none of .at, findLast, toSorted, Object.hasOwn or isWellFormed.
// It reads no setting: the MEDIA_CAPTIONS gate belongs to the routes.
//
// It does not reuse parseVtt and cuesToVtt from src/lib/video/video-edit.ts, which stay with the
// editor that runs without the pipeline (plan decision 22): the core may not import them,
// cuesToVtt writes text raw and can write 00:00:60.000, and parseVtt decodes no character
// reference, reads a timing line inside a cue as text, and backtracks quadratically on long lines.
//
// Times are seconds in the video's original time, held to whole milliseconds, so a time read back
// from a written file is the same number. A cue's text is one plain line: tags, cue settings and
// line breaks go, because the editor edits words, not markup.

/** One caption: when it shows and when it goes, in seconds of the video's original time, and its words. */
export type CaptionCue = { readonly start: number; readonly end: number; readonly text: string };

/** What can be wrong with a list of cues. not_a_list, no_cues, too_many and too_large are about the whole list. */
export type CueProblemCode =
  | "not_a_list"
  | "no_cues"
  | "too_many"
  | "not_a_cue"
  | "bad_start"
  | "bad_end"
  | "past_the_end"
  | "empty_text"
  | "long_text"
  | "too_large";

/** A problem and the index of its cue as given, or -1 for the whole list. Codes only: the screens choose the words. */
export type CueProblem = { readonly index: number; readonly code: CueProblemCode };

/** The cues, clean and sorted, or every problem found. */
export type CueCheck =
  | { readonly ok: true; readonly cues: readonly CaptionCue[] }
  | { readonly ok: false; readonly problems: readonly CueProblem[] };

/** The most characters one cue's text may hold, counted as code points, so an emoji counts once. */
export const MAX_CUE_CHARACTERS = 500;
/** The largest written file, in UTF-8 bytes: the cap the core already puts on a text it reads (delivery.ts). */
export const MAX_CAPTION_BYTES = MIB;
/** The most cues one caption may hold, which bounds the work and the problem list of one check. */
export const MAX_CAPTION_CUES = 20_000;

// C0 and C1 control characters, except tab to carriage return: those are whitespace, which the
// next step turns into spaces. The assistant's action frame, U+001E, is one of them.
const CONTROLS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g;
// \s covers tabs, line breaks, U+2028, U+2029, no-break spaces and U+FEFF. Bidi marks, embeddings,
// overrides and isolates, the joiners and the zero-width space are not whitespace, so they stay:
// right-to-left and joined scripts need them, and each cue shows in its own box, so a mark can't
// reach past its cue.
const SPACES = /\s+/g;
// A timing line: hours optional, a comma or a dot, 1 to 3 fraction digits, then any cue settings,
// which are dropped. Anchored at the line's start, so a long run of digits takes linear time: an
// upload can be 2 MiB, and parseVtt's unanchored form takes seconds on one long line.
const TIMING = /^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
// A line of only spaces and tabs ends a cue, as an empty one does: sloppy SRT files hold them.
const BLANK = /^[ \t]*$/;
// A tag never spans a <, so a long run of < takes linear time and an unclosed < stays as text.
const TAG = /<[^<>]*>/g;
// The references WebVTT names, quot and apos, and numeric ones, all in one pass, so &amp;lt; reads as &lt;.
const REFERENCE = /&(?:(amp|lt|gt|nbsp|lrm|rlm|quot|apos)|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g;
const NAMED: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: "\u00a0",
  lrm: "\u200e",
  rlm: "\u200f",
  quot: '"',
  apos: "'",
});
// Escaped in one pass, so the & of an escape just written is never escaped again.
const SPECIAL = /[&<>]/g;
const ESCAPES: Readonly<Record<string, string>> = Object.freeze({ "&": "&amp;", "<": "&lt;", ">": "&gt;" });

const CUES_RULE = "cues must be a list of cues with times of 0 or more and text";

type Kept = { readonly index: number; readonly startMs: number; readonly endMs: number; readonly text: string };
type Times = Pick<Kept, "startMs" | "endMs">;
type Checked = { readonly problems: readonly CueProblem[]; readonly kept: Kept | null };
type OpenCue = { readonly startMs: number; readonly endMs: number; readonly lines: string[] };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The shape alone: a number for each time and text for the words. A numeric string is refused, not converted.
const isCueShaped = (value: unknown): value is CaptionCue =>
  isRecord(value) && typeof value.start === "number" && typeof value.end === "number" && typeof value.text === "string";

// Whole milliseconds, or null for a time that is not finite, not safe, or below 0 once rounded. -0
// becomes 0, so a start a hair below zero comes back as 0, not -0.
function msOf(seconds: number): number | null {
  const ms = Math.round(seconds * 1000);
  if (!Number.isSafeInteger(ms) || ms < 0) return null;
  return ms === 0 ? 0 : ms;
}

const wholeList = (code: CueProblemCode): CueCheck => ({ ok: false, problems: [{ index: -1, code }] });

/** A cue's words as one plain line: control characters removed, each run of whitespace one space, trimmed. */
export function cleanCueText(text: string): string {
  if (typeof text !== "string") throw new TypeError("text must be text");
  return text.replace(CONTROLS, "").replace(SPACES, " ").trim();
}

// At most one time problem, in this order: the start, then the end, which must come after the
// start, then the video's length, compared in whole milliseconds.
function timesOf(start: number, end: number, lengthMs: number): Times | CueProblemCode {
  const startMs = msOf(start);
  if (startMs === null) return "bad_start";
  const endMs = msOf(end);
  if (endMs === null || endMs <= startMs) return "bad_end";
  return endMs > lengthMs ? "past_the_end" : { startMs, endMs };
}

// At most one text problem: nothing left once cleaned, or more characters than the cap.
function textProblems(text: string): readonly CueProblemCode[] {
  if (text === "") return ["empty_text"];
  return Array.from(text).length > MAX_CUE_CHARACTERS ? ["long_text"] : [];
}

// One entry's problems, time before text, and the cue to keep when it has none. An entry without
// the cue's shape gets not_a_cue alone.
function checkEntry(entry: unknown, index: number, lengthMs: number): Checked {
  if (!isCueShaped(entry)) return { problems: [{ index, code: "not_a_cue" }], kept: null };
  const times = timesOf(entry.start, entry.end, lengthMs);
  const text = cleanCueText(entry.text);
  const codes = [...(typeof times === "string" ? [times] : []), ...textProblems(text)];
  return {
    problems: codes.map((code) => ({ index, code })),
    kept: typeof times === "string" || codes.length > 0 ? null : { index, ...times, text },
  };
}

// By start, then end, then the order given: a WebVTT file lists its cues by start.
const byTime = (a: Kept, b: Kept): number => a.startMs - b.startMs || a.endMs - b.endMs || a.index - b.index;

/**
 * Checks cues from a person or a request against the video's length in milliseconds: an end may
 * reach it but not pass it, and cues may overlap. Gives new cues held to whole milliseconds,
 * cleaned, without any other keys, and sorted by start, then end, then the order given; or every
 * problem, by the index given. Throws a TypeError for a lengthMs that is not a positive whole number.
 */
export function checkCaptionCues(value: unknown, lengthMs: number): CueCheck {
  if (!Number.isSafeInteger(lengthMs) || lengthMs <= 0) {
    throw new TypeError("lengthMs must be a positive whole number of milliseconds");
  }
  if (!Array.isArray(value)) return wholeList("not_a_list");
  if (value.length === 0) return wholeList("no_cues");
  // Before any cue is looked at, so 20,001 nulls give one problem, not 20,001.
  if (value.length > MAX_CAPTION_CUES) return wholeList("too_many");
  const checked = Array.from(value, (entry: unknown, index) => checkEntry(entry, index, lengthMs));
  const problems = checked.flatMap((one) => one.problems);
  if (problems.length > 0) return { ok: false, problems };
  const cues = checked
    .map((one) => one.kept)
    .filter((kept): kept is Kept => kept !== null)
    .sort(byTime)
    .map(({ startMs, endMs, text }) => ({ start: startMs / 1000, end: endMs / 1000, text }));
  const bytes = new TextEncoder().encode(captionVtt(cues)).length;
  return bytes > MAX_CAPTION_BYTES ? wholeList("too_large") : { ok: true, cues };
}

// HH:MM:SS.mmm from whole milliseconds. Rounding comes first, so 59.9996 s writes 00:01:00.000,
// not the 00:00:60.000 that splitting off the minutes first gives. Hours take more digits when needed.
function stampOf(ms: number): string {
  const clock = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return `${clock}.${String(ms % 1000).padStart(3, "0")}`;
}

// One numbered block. The text is cleaned, then &, < and > are escaped, so it stays one line that
// can't hold "-->", open a tag or end its cue.
function blockOf(cue: unknown, number: number): string {
  if (!isCueShaped(cue)) throw new TypeError(CUES_RULE);
  const startMs = msOf(cue.start);
  const endMs = msOf(cue.end);
  if (startMs === null || endMs === null) throw new TypeError(CUES_RULE);
  const text = cleanCueText(cue.text).replace(SPECIAL, (special) => ESCAPES[special]);
  return `\n${number}\n${stampOf(startMs)} --> ${stampOf(endMs)}\n${text}\n`;
}

/**
 * The WebVTT file for the cues, numbered from 1 in the order given; checkCaptionCues gives them
 * sorted. Throws a TypeError for anything but a list of cues with times of 0 or more and text.
 */
export function captionVtt(cues: readonly CaptionCue[]): string {
  if (!Array.isArray(cues)) throw new TypeError(CUES_RULE);
  return ["WEBVTT\n", ...Array.from(cues, (cue: unknown, i) => blockOf(cue, i + 1))].join("");
}

// Whole milliseconds from a stamp the timing pattern matched: hours optional, and the fraction
// padded on the right, so ".5" is 500 ms.
function stampMs(stamp: string): number {
  const [clock, fraction] = stamp.split(/[.,]/);
  const parts = clock.split(":").map(Number);
  const [hours, minutes, seconds] = parts.length === 3 ? parts : [0, ...parts];
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + Number(fraction.padEnd(3, "0"));
}

// A reference's character. 0, a surrogate and anything past U+10FFFF name no character, so those
// stay as written, like any name the pattern doesn't list.
function decodeReference(whole: string, name?: string, decimal?: string, hex?: string): string {
  if (name !== undefined) return NAMED[name];
  const code = decimal === undefined ? Number(`0x${hex}`) : Number(decimal);
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
}

// A closed cue's words: its lines joined with one space, tags dropped, then references decoded,
// once and after the tags, so an escaped tag such as &lt;b&gt; shows as typed.
const cueText = (lines: readonly string[]): string =>
  cleanCueText(lines.join(" ").replace(TAG, "").replace(REFERENCE, decodeReference));

function openedBy(line: string): OpenCue | null {
  const match = TIMING.exec(line);
  return match === null ? null : { startMs: stampMs(match[1]), endMs: stampMs(match[2]), lines: [] };
}

// A cue whose text is empty once cleaned is dropped: a browser would show nothing for it.
function closed(open: OpenCue): readonly CaptionCue[] {
  const text = cueText(open.lines);
  return text === "" ? [] : [{ start: open.startMs / 1000, end: open.endMs / 1000, text }];
}

/**
 * The cues of a WebVTT or SRT file, in file order and unchecked: checkCaptionCues checks them. As
 * in browsers, a timing line always starts a new cue, an empty line ends it, and any other line
 * outside a cue is skipped (the header, NOTE, STYLE and REGION blocks, identifiers). Unlike
 * browsers, which keep a line of only spaces and tabs as cue text, such a line also ends a cue, for
 * sloppy SRT files. A block whose timing line can't be read is skipped with its text.
 */
export function readCaptionCues(vtt: string): readonly CaptionCue[] {
  if (typeof vtt !== "string") throw new TypeError("vtt must be text");
  const cues: CaptionCue[] = [];
  let open: OpenCue | null = null;
  for (const line of vtt.replace(/\r\n?/g, "\n").split("\n")) {
    const isTiming = line.includes("-->");
    if (isTiming || BLANK.test(line)) {
      if (open !== null) cues.push(...closed(open));
      open = isTiming ? openedBy(line) : null;
    } else if (open !== null) {
      open.lines.push(line);
    }
  }
  if (open !== null) cues.push(...closed(open));
  return cues;
}
