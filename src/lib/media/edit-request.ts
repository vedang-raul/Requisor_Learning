// The renders route's edit body, built from an editor's kept parts (plan decision 22; ARCHITECTURE.md
// 8.5). A 400 from that route has no approved words, so the editor must never be able to send a body
// it refuses for its shape or its length (plan task E2c, decision 4). Each step below is one of the
// route's checks met in advance: every time is clamped to the original, the cap and clips.ts's
// 100-hour bound, so no end is past the cap or the copy's stored length and the frame count stays
// inside the cap; parts that touch or overlap merge before the short ones drop, so readKeptSpans
// takes the result; and normalizeKeptSpans then holds it to 100 spans, as the server would. It loads
// clips.ts and nothing else, so an editor's chunk can hold it. render-request.ts must not import it:
// part-uploader-boundary.test.ts pins what the shell chunk loads.
// editSpans is the same list before that hold, which the editor counts so that no step on an edit
// opened from at most 100 parts ever needs the server's merge (plan task PTa).
import { MIN_KEPT_SPAN_MS, normalizeKeptSpans, type KeptSpan } from "./clips";

/** A kept part as an editor holds it, in seconds of original time. Its own name: the core can't import the app's Span, and KeptSpan is in milliseconds. */
export type KeptSeconds = { readonly start: number; readonly end: number };

/** The renders route's edit body: exactly { kept } (renders/route.ts:98-107). The same shape as render-request.ts's EditRequestBody once E2a is in. */
export type EditBody = { readonly kept: readonly KeptSpan[] };

// clips.ts keeps every time under 100 hours (its END_LIMIT_MS), and that bound is not exported.
const LAST_MS = 100 * 3600 * 1000 - 1;

const NO_PARTS: readonly KeptSeconds[] = Object.freeze([]);
const NO_SPANS: readonly KeptSpan[] = Object.freeze([]);

const isBound = (value: number): boolean => Number.isSafeInteger(value) && value >= 1;

const clampMs = (seconds: number, limit: number): number => Math.min(limit, Math.max(0, Math.round(seconds * 1000)));

// Whole milliseconds held to [0, limit], leaving out a part with a time that is not a finite
// number and a part the clamp left empty.
function clampedSpans(parts: readonly KeptSeconds[], limit: number): readonly KeptSpan[] {
  return parts
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end))
    .map(({ start, end }) => ({ startMs: clampMs(start, limit), endMs: clampMs(end, limit) }))
    .filter(({ startMs, endMs }) => endMs > startMs);
}

// In order of start, each part that starts at or before the previous one's end joined to it with
// the later of the two ends, so readKeptSpans's order rule holds.
function mergedSpans(spans: readonly KeptSpan[]): readonly KeptSpan[] {
  const merged: KeptSpan[] = [];
  for (const span of [...spans].sort((one, other) => one.startMs - other.startMs)) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && span.startMs <= previous.endMs) {
      merged[merged.length - 1] = { startMs: previous.startMs, endMs: Math.max(previous.endMs, span.endMs) };
    } else {
      merged.push(span);
    }
  }
  return merged;
}

/** The kept parts as editBody holds them before normalizeKeptSpans: clamped, merged and without parts under MIN_KEPT_SPAN_MS. Any number of spans; frozen; none when the bounds are not whole numbers from 1. The editor counts this list so that an edit opened from at most 100 parts never needs the server's merge (PTa). */
export function editSpans(parts: readonly KeptSeconds[], originalMs: number, capSeconds: number): readonly KeptSpan[] {
  if (!isBound(originalMs) || !isBound(capSeconds)) return NO_SPANS;
  const limit = Math.min(originalMs, capSeconds * 1000, LAST_MS);
  const kept = mergedSpans(clampedSpans(parts, limit)).filter(({ startMs, endMs }) => endMs - startMs >= MIN_KEPT_SPAN_MS);
  return Object.freeze(kept.map(({ startMs, endMs }) => Object.freeze({ startMs, endMs })));
}

/**
 * The body for the kept parts, or null when nothing is kept or the bounds are not whole numbers
 * from 1. Times are rounded to whole milliseconds and held to the smallest of the original, the cap
 * and 100 hours; parts that touch or overlap become one; parts under MIN_KEPT_SPAN_MS are dropped
 * after that, so two short parts that touch can still make one that counts. Nothing here throws:
 * the parts handed to normalizeKeptSpans pass its check.
 */
export function editBody(parts: readonly KeptSeconds[], originalMs: number, capSeconds: number): EditBody | null {
  const kept = editSpans(parts, originalMs, capSeconds);
  return kept.length === 0 ? null : Object.freeze({ kept: normalizeKeptSpans(kept) });
}

/** The body for the whole original, which Go back to the original sends: one span, clamped to the cap as any other. */
export function wholeBody(originalMs: number, capSeconds: number): EditBody | null {
  return editBody([{ start: 0, end: originalMs / 1000 }], originalMs, capSeconds);
}

/** Whether two lists hold the same spans in the same order. */
export function sameKept(one: readonly KeptSpan[], other: readonly KeptSpan[]): boolean {
  return one.length === other.length
    && one.every((span, index) => span.startMs === other[index].startMs && span.endMs === other[index].endMs);
}

/** A body's parts in seconds, as an editor holds them; none for null. Frozen. */
export function keptSecondsOf(body: EditBody | null): readonly KeptSeconds[] {
  if (body === null) return NO_PARTS;
  return Object.freeze(body.kept.map(({ startMs, endMs }) => Object.freeze({ start: startMs / 1000, end: endMs / 1000 })));
}
