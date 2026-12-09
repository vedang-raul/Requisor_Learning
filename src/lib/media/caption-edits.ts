import {
  captionVtt,
  cleanCueText,
  MAX_CAPTION_BYTES,
  MAX_CAPTION_CUES,
  MAX_CUE_CHARACTERS,
  type CaptionCue,
  type CueProblemCode,
} from "./caption-cues";

// A caption as a person types it, for the caption editor (plan task 5.2b): a typed time read and
// written, one typed caption checked against the video's length, the caption Add makes at the
// playhead, when a caption shows, whether two overlap, and what is wrong with a whole list. The
// editor runs it in the browser, so it loads nothing but the cue module, and it runs in Safari 15,
// with the cue module's own list of what to avoid: no lookbehind, no regex v flag, and none of
// .at, findLast, findLastIndex, toSorted, Object.hasOwn or isWellFormed.
//
// Times are seconds held to whole milliseconds, as the cue module's are, so a time read from what a
// person typed equals a cue's time exactly. It gives codes only, and the screens choose the words.
// A row is three texts, not numbers, because a field can hold a typo such as 2:58.2o, which no
// number can, so the check is what gives the numbers when they read.

/** A caption as a person types it: each time as text, and the words. */
export type TypedCue = { readonly start: string; readonly end: string; readonly text: string };
/** When something shows, in seconds. A CaptionCue fits. */
export type Span = { readonly start: number; readonly end: number };
export type TypedTimeProblem = "unreadable_start" | "unreadable_end" | "end_first" | "past_the_end";
export type TypedTextProblem = Extract<CueProblemCode, "empty_text" | "long_text">;
export type ListProblem = Extract<CueProblemCode, "no_cues" | "too_many" | "too_large">;
export type TypedCheck = {
  /** Each time in seconds, or null when its text can't be read. */
  readonly start: number | null;
  readonly end: number | null;
  /** Set when both times read and the end is after the start. */
  readonly span: Span | null;
  /** The words cleaned, as a save writes them, and how many characters the cap counts in them. */
  readonly words: string;
  readonly characters: number;
  readonly time: TypedTimeProblem | null;
  readonly text: TypedTextProblem | null;
  /** The caption, clean, when nothing is wrong; else null. */
  readonly cue: CaptionCue | null;
};

/** How long the caption Add makes lasts (mock C6 c). */
export const NEW_CUE_SECONDS = 3;
/** The first time a typed time can't say: 100 hours. */
export const MAX_TYPED_SECONDS = 360_000;

// Hours and the minutes after them, or minutes alone; then seconds; then a fraction of 1 to 3
// digits after a dot or a comma. Anchored at both ends, so a long run of digits is refused at once.
// In JavaScript \d is the digits 0 to 9 alone, with or without the u flag, so digits of other
// scripts never read.
const TYPED_TIME = /^(?:(\d{1,2}):(\d{2})|(\d{1,2})):(\d{2})(?:[.,](\d{1,3}))?$/;

const LENGTH_RULE = "lengthMs must be a positive whole number of milliseconds";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

// Whole milliseconds from a typed time, or null when it doesn't read. Minutes or seconds over 59
// are a typo to point out, not a time to carry into the next minute. The fraction is padded on
// the right, so ".2" is 200 ms.
function typedMs(text: string): number | null {
  const match = TYPED_TIME.exec(text.trim());
  if (match === null) return null;
  const [, hours = "0", minutesAfterHours, minutesAlone, seconds, fraction = ""] = match;
  const minutes = Number(minutesAfterHours ?? minutesAlone);
  if (minutes > 59 || Number(seconds) > 59) return null;
  return ((Number(hours) * 60 + minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, "0"));
}

// Whole milliseconds, or null for anything but a number that rounds to a safe whole number of 0 or
// more. -0 becomes 0, so a time a hair below zero comes back as 0, as the cue module's do.
function msOf(seconds: unknown): number | null {
  if (typeof seconds !== "number") return null;
  const ms = Math.round(seconds * 1000);
  if (!Number.isSafeInteger(ms) || ms < 0) return null;
  return ms === 0 ? 0 : ms;
}

function checkLength(lengthMs: number): void {
  if (!Number.isSafeInteger(lengthMs) || lengthMs <= 0) throw new TypeError(LENGTH_RULE);
}

/** A typed time in seconds, held to whole milliseconds, or null when it doesn't read. */
export function readTypedTime(text: string): number | null {
  if (typeof text !== "string") throw new TypeError("text must be text");
  const ms = typedMs(text);
  return ms === null ? null : ms / 1000;
}

/**
 * A time as the editor shows it: 5:58.200 under an hour, 1:02:03.500 from one hour on. It rounds to
 * whole milliseconds first, so 59.9996 writes 1:00.000, not 0:60.000. It writes only what a typed
 * time can say, so every time it writes reads back.
 */
export function timeText(seconds: number): string {
  const ms = msOf(seconds);
  if (ms === null || ms >= MAX_TYPED_SECONDS * 1000) throw new TypeError("seconds must be a time from 0 to under 100 hours");
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor(ms / 60_000) % 60;
  const tail = `${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${tail}` : `${minutes}:${tail}`;
}

/** A caption as a person would type it: each time written as the editor shows it, the words as they are. */
export function typedCue(cue: CaptionCue): TypedCue {
  const value: unknown = cue;
  if (!isRecord(value) || typeof value.start !== "number" || typeof value.end !== "number" || typeof value.text !== "string") {
    throw new TypeError("cue must be a caption with a start, an end and its words");
  }
  return { start: timeText(value.start), end: timeText(value.end), text: value.text };
}

// At most one, in the cue module's order: the start, then the end, then an end after the start,
// then the video's length. An end at the length passes, as the cue module's check lets it.
function timeProblemOf(startMs: number | null, endMs: number | null, span: Span | null, lengthMs: number): TypedTimeProblem | null {
  if (startMs === null) return "unreadable_start";
  if (endMs === null) return "unreadable_end";
  if (span === null) return "end_first";
  return endMs > lengthMs ? "past_the_end" : null;
}

// At most one: nothing left once cleaned, or more characters than the cap.
function textProblemOf(words: string, characters: number): TypedTextProblem | null {
  if (words === "") return "empty_text";
  return characters > MAX_CUE_CHARACTERS ? "long_text" : null;
}

/**
 * One typed caption checked against the video's length in milliseconds, as the cue module's check
 * would check the caption it stands for: at most one time problem and one words problem, and the
 * clean cue when there is neither. Throws a TypeError for a length that is not a positive whole
 * number, or for fields that are not text.
 */
export function checkTypedCue(typed: TypedCue, lengthMs: number): TypedCheck {
  checkLength(lengthMs);
  const value: unknown = typed;
  if (!isRecord(value) || typeof value.start !== "string" || typeof value.end !== "string" || typeof value.text !== "string") {
    throw new TypeError("typed must be a start, an end and the words, each as text");
  }
  const startMs = typedMs(value.start);
  const endMs = typedMs(value.end);
  const words = cleanCueText(value.text);
  // Code points, as the cue module counts them, so an emoji counts once.
  const characters = Array.from(words).length;
  const text = textProblemOf(words, characters);
  const span = startMs !== null && endMs !== null && endMs > startMs ? { start: startMs / 1000, end: endMs / 1000 } : null;
  const time = timeProblemOf(startMs, endMs, span, lengthMs);
  return {
    start: startMs === null ? null : startMs / 1000,
    end: endMs === null ? null : endMs / 1000,
    span,
    words,
    characters,
    time,
    text,
    cue: span !== null && time === null && text === null ? { start: span.start, end: span.end, text: words } : null,
  };
}

/**
 * The caption Add puts at the playhead: from the playhead to the whole millisecond, NEW_CUE_SECONDS
 * long, cut at the video's end, with no words. Null when no length is left: the playhead at the end
 * or past it.
 */
export function newCueAt(seconds: number, lengthMs: number): CaptionCue | null {
  checkLength(lengthMs);
  const startMs = msOf(seconds);
  if (startMs === null) throw new TypeError("seconds must be a time of 0 or more");
  const endMs = Math.min(startMs + NEW_CUE_SECONDS * 1000, lengthMs);
  return endMs > startMs ? { start: startMs / 1000, end: endMs / 1000, text: "" } : null;
}

// The three below check nothing: they take the spans a check made.

/** Whether a caption shows at a time, as a browser shows a cue: from its start until just before its end. */
export function showsAt(span: Span, seconds: number): boolean {
  return span.start <= seconds && seconds < span.end;
}

/** Whether two captions show at once: each starts before the other ends. A caption that starts as the other ends doesn't. */
export function overlaps(above: Span, below: Span): boolean {
  return below.start < above.end && above.start < below.end;
}

/** By start, then end. A stable sort with it gives the cue module's order, which then keeps the order given. */
export function timeOrder(a: Span, b: Span): number {
  return a.start - b.start || a.end - b.end;
}

/**
 * What is wrong with a whole list, in the cue module's order: no caption, more than its cap, then
 * a written file over its cap in UTF-8 bytes. Null when nothing is. Throws a TypeError for
 * anything but a list.
 */
export function listProblemOf(cues: readonly CaptionCue[]): ListProblem | null {
  if (!Array.isArray(cues)) throw new TypeError("cues must be a list of cues");
  if (cues.length === 0) return "no_cues";
  // Before the file is written, so a list far over the cap costs nothing to refuse.
  if (cues.length > MAX_CAPTION_CUES) return "too_many";
  return new TextEncoder().encode(captionVtt(cues)).length > MAX_CAPTION_BYTES ? "too_large" : null;
}
