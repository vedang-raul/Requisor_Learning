import { captionVtt, readCaptionCues, type CaptionCue } from "./caption-cues";
import { keptClipWindows, type ClipWindow, type KeptSpan } from "./clips";

// Captions for an edit's render (plan task 5.3c, board row 5.1c-L1). Caption files stay in the
// original video's time, which "Go back to the original" plays as it is, and an edit's render plays
// its kept parts back to back, so the caption GET re-times the one stored file on each read rather
// than keeping a second one. The kept parts are the job's own clips, each rounded out to whole
// frames as keptClipWindows gives them, so the captions and the video can't disagree by a frame:
// the editor's unrounded map would be off by up to two frames a part, and the error adds up. Every
// time goes through one monotone map from original time to edit time and is rounded to whole
// milliseconds, and a cue left with no length is dropped. Nothing is sorted. It loads only
// caption-cues.ts and clips.ts, so the browser could load it too.

const CUES_RULE = "cues must be caption cues with finite times of 0 or more and text";

/** The kept clips in seconds of original time, where each one starts in the edit, and the edit's length. */
type Timeline = { readonly windows: readonly ClipWindow[]; readonly offsets: readonly number[]; readonly length: number };

// Each clip starts in the edit where the clips before it end: after the sum of their lengths.
function timelineOf(kept: readonly KeptSpan[]): Timeline {
  const windows = keptClipWindows(kept);
  const offsets: number[] = [];
  let length = 0;
  for (const clip of windows) {
    offsets.push(length);
    length += clip.end - clip.start;
  }
  return { windows, offsets, length };
}

// Whole milliseconds of edit time for t seconds of original time. The first clip that ends after t
// holds it, or t is in the cut part before that clip and moves to where the clip starts; past the
// last clip it is the edit's end. Ends only rise, so a binary search finds that clip. A window's
// edge is a whole frame and a cue's time a whole millisecond, so the mapped time's fraction of a
// millisecond is 0, 1/3 or 2/3, never near a half, and float error can't move the rounding.
function editMsOf(t: number, timeline: Timeline): number {
  const { windows, offsets, length } = timeline;
  let low = 0;
  let high = windows.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (t < windows[middle].end) high = middle;
    else low = middle + 1;
  }
  if (low === windows.length) return Math.round(length * 1000);
  const clip = windows[low];
  if (t < clip.start) return Math.round(offsets[low] * 1000);
  return Math.round((offsets[low] + (t - clip.start)) * 1000);
}

const isTime = (value: unknown): boolean => Number.isFinite(value) && (value as number) >= 0;

// The shape a cue needs to be moved: a caller's list may hold anything.
function isTimedCue(value: unknown): value is CaptionCue {
  if (typeof value !== "object" || value === null) return false;
  const { start, end, text } = value as Readonly<Record<string, unknown>>;
  return isTime(start) && isTime(end) && typeof text === "string";
}

/**
 * The cues moved to an edit's time, as new frozen cues in the order given. A time inside a kept
 * clip moves back by the cut parts before it; a time in a cut part, or before the first clip, moves
 * to where the next clip starts in the edit; a time at or after the last clip's end becomes the
 * edit's length. Each time is then rounded to whole milliseconds, as a file holds them, and a cue
 * whose end is not after its start is dropped. So a cue inside a cut part goes, one that runs into
 * a cut ends where the cut starts, and one that starts in a cut starts where the next kept part
 * does. A cue is kept or dropped whole: one that runs into, out of or across a cut keeps all its
 * words, those spoken in the cut part included (the known limit, until cuts are word-exact). Starts
 * keep their order; cues that collapse onto one start may come out with their ends in either order,
 * which players accept. Throws a TypeError naming cues or spans for anything else.
 */
export function retimeCaptionCues(cues: readonly CaptionCue[], kept: readonly KeptSpan[]): readonly CaptionCue[] {
  if (!Array.isArray(cues)) throw new TypeError(CUES_RULE);
  const timeline = timelineOf(kept);
  const moved: CaptionCue[] = [];
  // A loop rather than map, so a hole in the list counts.
  for (const cue of cues) {
    if (!isTimedCue(cue)) throw new TypeError(CUES_RULE);
    const startMs = editMsOf(cue.start, timeline);
    const endMs = editMsOf(cue.end, timeline);
    if (endMs > startMs) moved.push(Object.freeze({ start: startMs / 1000, end: endMs / 1000, text: cue.text }));
  }
  return Object.freeze(moved);
}

/**
 * The file a GET serves for an edit's render: the stored file's cues re-timed to the kept spans and
 * written as captionVtt writes a stored file, or null when no cue is left, which the caption route
 * answers as no file. readCaptionCues decodes references and captionVtt escapes & < > again, so the
 * text stays escaped once.
 */
export function retimeCaptionVtt(text: string, kept: readonly KeptSpan[]): string | null {
  const cues = retimeCaptionCues(readCaptionCues(text), kept);
  return cues.length === 0 ? null : captionVtt(cues);
}
