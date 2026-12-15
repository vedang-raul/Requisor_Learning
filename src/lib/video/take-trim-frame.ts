// What the recorder's trim reads for a take (board row TK; the trim mock of 11 Dec, Open Design project
// requisor-feedback-1211, recorder-trim.html, R1 and R2; the owner took every default that day): the take's kept
// piece, the ruler and the timeline's label, the trim's two ends, the length line once something is trimmed and the
// room its row holds before that (D9), whether Reset is on, and the parts Play the edit plays. The trim is the editor's
// own Edit, opened whole on the take's length from the recorder's clock (D11), so every move is trim-input.ts's and
// edit-cuts.ts's, and the timeline's pieces are editor-frame.ts's, so a take's trim draws as the lesson's does.
// wireTrim gives what complete takes (take-trim.ts), or null for a trim left whole, so an untouched take sends today's
// body (D4). Fixed words are editor-words.ts's.
import { takeEndLimitMs, type TakeTrim } from "@/lib/media/take-trim";
import { keptOf, openEdit, type Edit } from "@/lib/video/edit-cuts";
import { pieceOf, rulerOf, scaleOf, trimFrameOf, type RulerTick, type TimelinePiece, type TrimFrame } from "@/lib/video/editor-frame";
import { lengthLine, timelineLabel } from "@/lib/video/editor-words";
import type { Span } from "@/lib/video/video-editing";

/** What the recorder's trim draws for the take (R1 and R2). */
export type TakeTrimFrame = {
  /** The trim's two ends, as the editor's handles and typed times read them. */
  readonly trim: TrimFrame;
  /** The playhead's left, in percent. */
  readonly playhead: number;
  readonly ruler: readonly RulerTick[];
  /** The timeline's text alternative, in a take's words: "... Edited length 12:27." */
  readonly label: string;
  /** The kept part as a piece of the timeline, or null when the trim keeps nothing within the cap. */
  readonly kept: TimelinePiece | null;
  /** "Edit runs 12:27 of the original 12:41" once something is trimmed, null before (R2). */
  readonly lengthLine: string | null;
  /**
   * The room the length line's row holds from the start, so the first trim adds no height there (D9): the line with
   * both times the take's length, "Edit runs 12:41 of the original 12:41", the widest it can be, as the kept length is
   * never longer than the take. The same whole and trimmed.
   */
  readonly lengthRoom: string;
  /** Reset is on: something is trimmed (the mock's R1 notes). */
  readonly canReset: boolean;
  /** The kept parts in seconds of the take, which Play the edit plays: keptOf's list. */
  readonly keptSpans: readonly Span[];
};

/** A take shorter than this, in seconds, gets today's R1 with no trim (the design's section 5, item 6). */
const SHORTEST_TAKE_SECONDS = 1;

/**
 * The trim of a take of the given length, in seconds on the recorder's clock, opened whole under a cap of capSeconds;
 * null for a take under a second, a length that isn't a finite number of whole milliseconds, or a cap that isn't a
 * whole number from 1.
 */
export function openTakeTrim(seconds: number, capSeconds: number): Edit | null {
  const originalMs = Math.round(seconds * 1000);
  if (!(seconds >= SHORTEST_TAKE_SECONDS) || !Number.isSafeInteger(originalMs) || !Number.isSafeInteger(capSeconds) || capSeconds < 1) {
    return null;
  }
  return openEdit({ originalMs, kept: null }, capSeconds);
}

/** Whether either end has moved from the take's own, read by value: a trim moved back to both ends is untouched (D4). */
export const trimTouched = (edit: Edit): boolean => edit.trimStart !== 0 || edit.trimEnd !== edit.duration;

/** What R1 and R2 draw for the take's trim with the playhead at position, in seconds. */
export function takeTrimFrame(edit: Edit, position: number): TakeTrimFrame {
  const { duration } = edit;
  const scale = scaleOf(duration);
  const keptSpans = keptOf(edit);
  // Summed in whole milliseconds, as editorFrame sums its parts, so a sum can't fall just under a half.
  const keptSeconds = keptSpans.reduce((sum, { start, end }) => sum + Math.round(end * 1000) - Math.round(start * 1000), 0) / 1000;
  const at = Number.isFinite(position) ? Math.min(duration, Math.max(0, position)) : 0;
  const touched = trimTouched(edit);
  const first = keptSpans[0];
  return {
    trim: trimFrameOf(edit, scale),
    playhead: scale(at) / 100,
    ruler: rulerOf(duration, scale),
    label: timelineLabel({ source: "take", originalSeconds: duration, cuts: [], selection: null, playhead: at, keptSeconds }),
    kept: first === undefined ? null : pieceOf(scale, "kept", first),
    lengthLine: touched ? lengthLine("take", keptSeconds, duration, 0, 0) : null,
    lengthRoom: lengthLine("take", duration, duration, 0, 0),
    canReset: touched,
    keptSpans,
  };
}

/**
 * What complete is sent for the trim, frozen, or null for a trim left whole, so an untouched take sends today's body
 * (D4). The times are the trim's whole milliseconds. An end at the take's length is null, "to the end of the take",
 * since the recorder's clock can read short (D2); any other end is held to takeEndLimitMs, so it stays within the cap.
 */
export function wireTrim(edit: Edit, capSeconds: number): TakeTrim | null {
  if (!trimTouched(edit)) return null;
  const startMs = Math.round(edit.trimStart * 1000);
  const endMs = edit.trimEnd === edit.duration ? null : Math.min(Math.round(edit.trimEnd * 1000), takeEndLimitMs(startMs, capSeconds));
  return Object.freeze({ startMs, endMs });
}
