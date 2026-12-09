// The edit on an uploaded video as data (plan task E2c): the trim, the sections cut and the two
// marks, and each step that changes them. Every step gives a new frozen value, or the very same
// edit when nothing changes, so a view can compare by identity. Times are seconds of original time
// everywhere (plan: "Cut times stay in original time everywhere"), as the video element's
// currentTime is. The parts a new version keeps come back from the body the server would take
// (decision 5), so the timeline, the length line, Play the edit and the body are one list.
import type { KeptSpan } from "@/lib/media/clips";
import { editBody, keptSecondsOf } from "@/lib/media/edit-request";
import { keptSegments, type Span } from "@/lib/video/video-editing";

/** The two ends of the trim stay this far apart, as today's sliders keep them (video-editor.tsx:451, :454). */
export const TRIM_GAP_SECONDS = 0.5;
/** The shortest part Cut this part takes, so no row reads "0 s". */
export const MIN_CUT_SECONDS = 0.5;

/** One section cut. earlier: the live version already has it (it reads "Bring back"); otherwise it was made in this sitting ("new", "Undo"). */
export type SectionCut = { readonly id: number; readonly start: number; readonly end: number; readonly earlier: boolean };

/** What an edit opens from: an editing session fits it. */
export type EditSource = { readonly originalMs: number; readonly kept: readonly KeptSpan[] | null };

export type Edit = {
  readonly originalMs: number;
  /** originalMs in seconds. */
  readonly duration: number;
  /** The server's length cap in whole seconds. */
  readonly capSeconds: number;
  /** The live version's kept parts, as the edit opened with them. */
  readonly live: readonly KeptSpan[] | null;
  readonly trimStart: number;
  readonly trimEnd: number;
  /** In time order: by start, then by id. */
  readonly cuts: readonly SectionCut[];
  readonly startMark: number | null;
  readonly endMark: number | null;
  /** The id the next cut takes: never one used before. */
  readonly nextId: number;
};

const NO_PAUSES: readonly Span[] = Object.freeze([]);

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

// The stored parts in seconds, each held to the original first, since a stored end may run up to
// a second past it (render-edit.ts), and those the clamp leaves empty dropped.
function storedParts(kept: readonly KeptSpan[] | null, originalMs: number): readonly Span[] {
  return (kept ?? [])
    .map(({ startMs, endMs }) => ({ start: clamp(startMs, 0, originalMs) / 1000, end: clamp(endMs, 0, originalMs) / 1000 }))
    .filter(({ start, end }) => end > start);
}

// Each gap between two neighbours is an earlier cut (decision 6). Until the pauses wave stores the
// editor's own state, a gap that was a pause opens as one too: nothing on the wire tells them apart.
function earlierCuts(parts: readonly Span[]): readonly SectionCut[] {
  const cuts: SectionCut[] = [];
  parts.slice(1).forEach((part, index) => {
    const before = parts[index];
    if (part.start > before.end) cuts.push(Object.freeze({ id: cuts.length + 1, start: before.end, end: part.start, earlier: true }));
  });
  return Object.freeze(cuts);
}

/**
 * The edit a session opens: the trim from the live version's first start to its last end, each gap
 * between its parts an earlier cut, and no marks. A video never edited opens whole. A length that
 * is not a whole number of milliseconds from 1 opens an edit of length 0, which keeps nothing.
 */
export function openEdit(source: EditSource, capSeconds: number): Edit {
  const originalMs = Number.isSafeInteger(source.originalMs) && source.originalMs >= 1 ? source.originalMs : 0;
  const duration = originalMs / 1000;
  const parts = storedParts(source.kept, originalMs);
  const cuts = earlierCuts(parts);
  const first = parts[0];
  const last = parts[parts.length - 1];
  return Object.freeze({
    originalMs, duration, capSeconds, live: source.kept,
    trimStart: first === undefined ? 0 : first.start,
    trimEnd: last === undefined ? duration : last.end,
    cuts, startMark: null, endMark: null, nextId: cuts.length + 1,
  });
}

/** Moves the trim's start, held to the video and to TRIM_GAP_SECONDS before the end. A time that is not a finite number changes nothing. */
export function setTrimStart(edit: Edit, seconds: number): Edit {
  if (!Number.isFinite(seconds)) return edit;
  const trimStart = Math.max(0, Math.min(seconds, edit.trimEnd - TRIM_GAP_SECONDS));
  return trimStart === edit.trimStart ? edit : Object.freeze({ ...edit, trimStart });
}

/** Moves the trim's end, held to the video and to TRIM_GAP_SECONDS after the start. A time that is not a finite number changes nothing. */
export function setTrimEnd(edit: Edit, seconds: number): Edit {
  if (!Number.isFinite(seconds)) return edit;
  const trimEnd = Math.min(edit.duration, Math.max(seconds, edit.trimStart + TRIM_GAP_SECONDS));
  return trimEnd === edit.trimEnd ? edit : Object.freeze({ ...edit, trimEnd });
}

/** Sets the start mark, held to the video, and leaves the end mark alone (decision 9). A time that is not a finite number changes nothing. */
export function markStart(edit: Edit, seconds: number): Edit {
  if (!Number.isFinite(seconds)) return edit;
  const startMark = clamp(seconds, 0, edit.duration);
  return startMark === edit.startMark ? edit : Object.freeze({ ...edit, startMark });
}

/** Sets the end mark, held to the video, and leaves the start mark alone (decision 9). A time that is not a finite number changes nothing. */
export function markEnd(edit: Edit, seconds: number): Edit {
  if (!Number.isFinite(seconds)) return edit;
  const endMark = clamp(seconds, 0, edit.duration);
  return endMark === edit.endMark ? edit : Object.freeze({ ...edit, endMark });
}

// The marked part when Cut this part takes it: both marks set and at least MIN_CUT_SECONDS apart.
function markedPart(edit: Edit): Span | null {
  const { startMark, endMark } = edit;
  return startMark !== null && endMark !== null && endMark - startMark >= MIN_CUT_SECONDS ? { start: startMark, end: endMark } : null;
}

/** Whether Cut this part is on: both marks are set and the end is at least MIN_CUT_SECONDS after the start. */
export function canCut(edit: Edit): boolean {
  return markedPart(edit) !== null;
}

/**
 * Cuts the marked part out as a new cut and clears both marks, the only step that clears them
 * (decision 9). The cuts stay in time order (decision 8). The sort is stable and a new cut has the
 * highest id and joins last, so cuts that share a start stay in id order.
 */
export function cutMarked(edit: Edit): Edit {
  const part = markedPart(edit);
  if (part === null) return edit;
  const added: SectionCut = Object.freeze({ id: edit.nextId, start: part.start, end: part.end, earlier: false });
  const cuts = Object.freeze([...edit.cuts, added].sort((one, other) => one.start - other.start));
  return Object.freeze({ ...edit, cuts, startMark: null, endMark: null, nextId: edit.nextId + 1 });
}

// Takes out the cut with the id when it is earlier or new as asked; any other id changes nothing.
function withoutCut(edit: Edit, id: number, earlier: boolean): Edit {
  const cuts = edit.cuts.filter((each) => each.id !== id || each.earlier !== earlier);
  return cuts.length === edit.cuts.length ? edit : Object.freeze({ ...edit, cuts: Object.freeze(cuts) });
}

/** Brings back an earlier cut, which the live version has (decision 10). A new cut or an unknown id changes nothing. */
export function bringBack(edit: Edit, id: number): Edit {
  return withoutCut(edit, id, true);
}

/** Undoes a cut made in this sitting (decision 10). An earlier cut or an unknown id changes nothing. */
export function undoCut(edit: Edit, id: number): Edit {
  return withoutCut(edit, id, false);
}

/**
 * The parts a new version keeps, in seconds: the trim with the cuts and the pauses taken out, read
 * back from the body editBody builds, so past 100 parts and at the cap they are what the server
 * will keep (decision 5).
 */
export function keptOf(edit: Edit, pauses: readonly Span[] = NO_PAUSES): readonly Span[] {
  const cuts = edit.cuts.map(({ start, end }) => ({ start, end }));
  const parts = keptSegments(edit.trimStart, Math.max(edit.trimStart, edit.trimEnd), [...cuts, ...pauses]);
  return keptSecondsOf(editBody(parts, edit.originalMs, edit.capSeconds));
}
