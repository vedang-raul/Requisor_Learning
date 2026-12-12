"use client";

// The recorder's trim of a take (board row TK; the TK design's T11, D8 and D9), kept beside the take: VideoRecorder
// always calls useTakeTrim, keyed by the take's object URL, so a new take opens its trim whole and Record again drops
// it, while Cancel upload, "Keep the other one" and a start that fails keep it, as they keep the take. Never inside the
// recorder's recording state, whose effect revokes the take's URL whenever that state changes (D8). Each change is
// kept in a ref at once, and the press reads the trim from there, so a time typed and committed by the blur of the
// click that presses Use this take still counts (D9). The trim is the editor's own Edit, opened on the take's length
// from the recorder's clock (take-trim-frame.ts); wire() is what complete is sent for it. A take the press will refuse
// over a cap gets no trim, as a trim can't rescue it (D7), so R1 stays today's and promises no upload.
import { useRef, useState } from "react";
import type { TakeTrim } from "@/lib/media/take-trim";
import { takeOverCap, type Take } from "@/lib/uploads/start-take";
import type { LectureVideoLimits } from "@/lib/uploads/video-file";
import { openEdit, type Edit } from "@/lib/video/edit-cuts";
import { openTakeTrim, trimTouched, wireTrim } from "@/lib/video/take-trim-frame";

/** What the trim reads of a take: its object URL, which keys the trim, and its file and length on the recorder's clock. */
export type TakeKey = Take & { readonly url: string };

/** The trim held for a take: the take's URL and its trim, null for a take the trim can't open; null for no take. */
export type TrimSlot = { readonly url: string; readonly edit: Edit | null } | null;

/** A trim the hook keeps for a take. */
type Kept = { readonly url: string; readonly edit: Edit };

/** The take's trim, as the recorder hands it on: to R1's trim area, and to the press. */
export type TakeTrimHandle = {
  /** The trim as this render draws it. */
  readonly edit: Edit;
  /**
   * A step from the newest trim, kept at once: the new trim, or null when the step changes nothing, as the shared trim
   * handlers need (trim-handlers.ts's TrimCalls.change).
   */
  readonly change: (step: (current: Edit) => Edit) => Edit | null;
  /** R1's Reset: the trim whole again, or null when it was whole already. */
  readonly reset: () => Edit | null;
  /** What complete is sent for the newest trim: wireTrim's, null while it is whole, so an untouched take sends today's body (D4). */
  readonly wire: () => TakeTrim | null;
};

/**
 * The take's slot, its trim opened whole under the length cap; a take the trim can't open keeps its key: one under a
 * second, one the press refuses over a cap (takeOverCap: a trim can't rescue it, D7), or any with lecture video off,
 * with no caps.
 */
export function openSlot(take: TakeKey | null, limits: LectureVideoLimits | null): TrimSlot {
  if (take === null) return null;
  const edit = limits === null || takeOverCap(take, limits) ? null : openTakeTrim(take.seconds, limits.maxDurationSeconds);
  return Object.freeze({ url: take.url, edit });
}

/** The slot the take reads: the one held when it is that take's, else the take's own, opened whole; null for no take. */
export const slotOf = (held: TrimSlot, take: TakeKey | null, limits: LectureVideoLimits | null): TrimSlot =>
  ((held?.url ?? null) === (take?.url ?? null) ? held : openSlot(take, limits));

/** The trim whole again, on the same take and cap; a trim that is whole by value is left as it is. */
export const resetTrim = (edit: Edit): Edit =>
  (trimTouched(edit) ? openEdit({ originalMs: edit.originalMs, kept: null }, edit.capSeconds) : edit);

/**
 * The take's trim, or null while there is none: no take, a take under a second, a take the press refuses over a cap,
 * or lecture video off (limits null). limits are the server's caps, as the recorder's page hands them (useLectureVideo).
 */
export function useTakeTrim(take: TakeKey | null, limits: LectureVideoLimits | null): TakeTrimHandle | null {
  const [held, setHeld] = useState<TrimSlot>(null);
  // The newest trim, written by each change before any render, for the press (D9).
  const latest = useRef<Kept | null>(null);
  // Keyed by the take's URL. A new take's slot is set while rendering, as React lets a component set its own state from
  // its props, so the whole trim a take opens with keeps one identity until it changes.
  const shown = slotOf(held, take, limits);
  if (shown !== held) setHeld(shown);
  if (shown === null || shown.edit === null || limits === null) return null;
  const { url, edit } = shown;
  const cap = limits.maxDurationSeconds;
  const newest = (): Edit => (latest.current?.url === url ? latest.current.edit : edit);
  const change = (step: (current: Edit) => Edit): Edit | null => {
    const base = newest();
    const next = step(base);
    if (next === base) return null;
    latest.current = Object.freeze({ url, edit: next });
    setHeld(latest.current);
    return next;
  };
  return { edit, change, reset: () => change(resetTrim), wire: () => wireTrim(newest(), cap) };
}
