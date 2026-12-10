// Kept spans and the input clips they become (E1, decisions 2 and 3): what an edit keeps of the
// original, in whole milliseconds of original time, start included and end excluded, and the
// HH:MM:SS:FF InputClippings a lecture-v1 job reads. It imports nothing, so the browser, the
// routes and the transaction modules can all load it. MediaConvert counts FF in the input's own
// frames, which the app can't read before a job (no Probe), so every frame here is at one fixed
// rate; the known gaps for other rates are the spike's (AWS_SETUP step 7.7, board 2.13d).
// The same clips in seconds are the windows an edit's captions are re-timed to (task 5.3c).

/** The frame rate the clips assume: the output's (D8) and the usual rate of browser recordings. */
export const CLIP_FRAMES_PER_SECOND = 30;

/** The most InputClippings a job gets: more spans merge across their smallest gaps (ARCHITECTURE 8.5). */
export const MAX_INPUT_CLIPPINGS = 100;

/** The most spans readKeptSpans takes. */
export const MAX_KEPT_SPANS = 1000;

/** The shortest span, in milliseconds: the sliver rule keptSegments already applies. */
export const MIN_KEPT_SPAN_MS = 200;

/** One kept part of the original, in whole milliseconds: startMs included, endMs excluded. */
export type KeptSpan = { readonly startMs: number; readonly endMs: number };

/** One input clip with both ends included, in the shape of MediaConvert's InputClipping. */
export type ClipTimecodes = { readonly StartTimecode: string; readonly EndTimecode: string };

// The timecodes have two hour digits, so every time stays under 100 hours.
const TIMECODE_HOURS = 100;
const MS_PER_SECOND = 1000;
const END_LIMIT_MS = TIMECODE_HOURS * 3600 * MS_PER_SECOND;
const FRAME_LIMIT = TIMECODE_HOURS * 3600 * CLIP_FRAMES_PER_SECOND;
const SPANS_RULE =
  `must be in-order spans of whole milliseconds, each at least ${MIN_KEPT_SPAN_MS} ms long and ending under ${TIMECODE_HOURS} hours`;

// The frame a time falls in. ms * 30 is exact under 100 hours, and a quotient by 1,000 that isn't
// whole is at least 0.01 from one, far more than the division's rounding, so floor and ceil are exact.
const startFrame = (ms: number): number => Math.floor((ms * CLIP_FRAMES_PER_SECOND) / MS_PER_SECOND);
// The first frame not kept: an end rounds up, so rounding never trims a kept part.
const endFrame = (ms: number): number => Math.ceil((ms * CLIP_FRAMES_PER_SECOND) / MS_PER_SECOND);

const isWholeMs = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

// An object of exactly startMs and endMs, MIN_KEPT_SPAN_MS or longer and ending under 100 hours,
// as a frozen copy, or null.
function spanOf(value: unknown): KeptSpan | null {
  if (typeof value !== "object" || value === null) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "endMs" || keys[1] !== "startMs") return null;
  const { startMs, endMs } = value as Readonly<Record<string, unknown>>;
  if (!isWholeMs(startMs) || !isWholeMs(endMs)) return null;
  return endMs - startMs >= MIN_KEPT_SPAN_MS && endMs < END_LIMIT_MS ? Object.freeze({ startMs, endMs }) : null;
}

// Any number of spans as spanOf takes them, each starting at or after the previous one's end,
// as a frozen list of copies, or null. A loop rather than map, so a hole in the list counts.
function inOrderSpans(value: unknown): readonly KeptSpan[] | null {
  if (!Array.isArray(value)) return null;
  const spans: KeptSpan[] = [];
  for (const item of value) {
    const span = spanOf(item);
    const previous = spans[spans.length - 1];
    if (span === null || (previous !== undefined && span.startMs < previous.endMs)) return null;
    spans.push(span);
  }
  return Object.freeze(spans);
}

// The exports below take spans of any number, held to every rule of readKeptSpans but the count.
function checkedSpans(spans: unknown): readonly KeptSpan[] {
  const checked = inOrderSpans(spans);
  if (checked === null) throw new TypeError(`spans ${SPANS_RULE}`);
  return checked;
}

/**
 * The spans of a request or a stored cut list as a frozen copy, or null when they break Decision
 * 2's shape, count, order or length rules: 1 to MAX_KEPT_SPANS spans, each an object of exactly
 * startMs and endMs, whole milliseconds with 0 <= startMs, at least MIN_KEPT_SPAN_MS long and
 * ending under 100 hours, and each starting at or after the previous one's end. Touching spans
 * pass as they are: normalizeKeptSpans merges them. The two bounds from the settings' cap are the
 * caller's to check, after normalizing.
 */
export function readKeptSpans(value: unknown): readonly KeptSpan[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_KEPT_SPANS) return null;
  return inOrderSpans(value);
}

const joined = (first: KeptSpan, last: KeptSpan): KeptSpan => Object.freeze({ startMs: first.startMs, endMs: last.endMs });

// Neighbours whose frames touch or overlap become one span: the previous span's first frame not
// kept is at or after the next span's first frame.
function mergeTouching(spans: readonly KeptSpan[]): readonly KeptSpan[] {
  const merged: KeptSpan[] = [];
  for (const span of spans) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && endFrame(previous.endMs) >= startFrame(span.startMs)) {
      merged[merged.length - 1] = joined(previous, span);
    } else {
      merged.push(span);
    }
  }
  return merged;
}

const gapAfter = (spans: readonly KeptSpan[], index: number): number => spans[index + 1].startMs - spans[index].endMs;

// The index of the span before the smallest gap. Only a strictly smaller gap takes over, so the
// earliest wins a tie.
function smallestGapAt(spans: readonly KeptSpan[]): number {
  let best = 0;
  for (let index = 1; index < spans.length - 1; index += 1) {
    if (gapAfter(spans, index) < gapAfter(spans, best)) best = index;
  }
  return best;
}

// Closes the smallest gap until MAX_INPUT_CLIPPINGS spans remain. A merge leaves every other gap as
// it was, so this brings back the shortest cut parts, the smallest change to what the tutor asked for.
function mergeSmallestGaps(spans: readonly KeptSpan[]): readonly KeptSpan[] {
  let list = spans;
  while (list.length > MAX_INPUT_CLIPPINGS) {
    const at = smallestGapAt(list);
    list = [...list.slice(0, at), joined(list[at], list[at + 1]), ...list.slice(at + 2)];
  }
  return list;
}

/**
 * The spans a job renders (Decision 3), frozen. Neighbours whose frames touch or overlap merge
 * first; then, while more than MAX_INPUT_CLIPPINGS spans remain, the smallest gap in milliseconds
 * merges, the earliest on a tie. A merged span keeps the tutor's own numbers, the first span's
 * startMs and the last one's endMs, so normalizing twice changes nothing and every span still
 * passes readKeptSpans. It takes any number of in-order spans, more than MAX_KEPT_SPANS included:
 * only readKeptSpans holds a request to 1 to MAX_KEPT_SPANS. A list that breaks its other rules is
 * refused with a TypeError naming spans. The smallest-gap search is O(n^2), fine at an editor's
 * thousand or so spans.
 */
export function normalizeKeptSpans(spans: readonly KeptSpan[]): readonly KeptSpan[] {
  return Object.freeze(mergeSmallestGaps(mergeTouching(checkedSpans(spans))));
}

/** The frames the spans' clips hold at CLIP_FRAMES_PER_SECOND, each rounded out as inputClippingsOf rounds it. */
export function keptFrameCount(spans: readonly KeptSpan[]): number {
  return checkedSpans(spans).reduce((total, span) => total + endFrame(span.endMs) - startFrame(span.startMs), 0);
}

/** The milliseconds the spans keep, as the tutor gave them. */
export function keptMsOf(spans: readonly KeptSpan[]): number {
  return checkedSpans(spans).reduce((total, span) => total + span.endMs - span.startMs, 0);
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/**
 * HH:MM:SS:FF for a frame counted from 0 at CLIP_FRAMES_PER_SECOND: non-drop, with ':' between the
 * parts. Anything but a whole frame under 100 hours is refused with a TypeError naming frame.
 */
export function frameTimecode(frame: number): string {
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= FRAME_LIMIT) {
    throw new TypeError(`frame must be a whole number of frames from 0 to under ${TIMECODE_HOURS} hours`);
  }
  const seconds = Math.floor(frame / CLIP_FRAMES_PER_SECOND);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frame % CLIP_FRAMES_PER_SECOND]
    .map(twoDigits)
    .join(":");
}

/**
 * One InputClipping per span, frozen. A start rounds down to its frame, and an end rounds up to
 * the first frame not kept, so EndTimecode is the frame before it: rounding never trims a kept
 * part, and adds at most one frame at each side. Spans of a normalized list share no frame.
 */
export function inputClippingsOf(spans: readonly KeptSpan[]): readonly ClipTimecodes[] {
  return Object.freeze(checkedSpans(spans).map((span) => Object.freeze({
    StartTimecode: frameTimecode(startFrame(span.startMs)),
    EndTimecode: frameTimecode(endFrame(span.endMs) - 1),
  })));
}

/** One kept span's clip in seconds of original time: from its first frame to the first frame it doesn't keep. */
export type ClipWindow = { readonly start: number; readonly end: number };

/**
 * Each span's clip as inputClippingsOf makes it, in seconds, frozen. An edit plays these back to
 * back, so they are its own timeline at CLIP_FRAMES_PER_SECOND (task 5.3c re-times captions to
 * them). Spans of a normalized list share no frame.
 */
export function keptClipWindows(spans: readonly KeptSpan[]): readonly ClipWindow[] {
  return Object.freeze(checkedSpans(spans).map((span) => Object.freeze({
    start: startFrame(span.startMs) / CLIP_FRAMES_PER_SECOND,
    end: endFrame(span.endMs) / CLIP_FRAMES_PER_SECOND,
  })));
}
