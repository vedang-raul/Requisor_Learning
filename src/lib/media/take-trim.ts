// The recorder's trim of a take on the wire, and its cap rule (board row TK; the TK design's D1, D2 and D4, and its
// section 8, item 1). complete takes it beside its reports as { startMs, endMs }, whole milliseconds of the take, with
// endMs null for "to the end of the take": the recorder's clock reads whole seconds and can read short, so an end
// taken from it could cut the real tail. The server keeps one span of the take for its first version, stored as the
// edit { kept: [span], origin: "take" }, and holds that span to the cap's two bounds as an edit render is held
// (profiles/lecture-v1.ts's keptOf, renders/route.ts's capRefusal), so the job builder can never refuse it after the
// COMMIT. The browser and the server share these rules. It loads clips.ts and nothing else, so the recorder's chunk
// can hold it. A core module may not import a profile, so the profile's clip margin is written here, and its test
// pins it to LECTURE_V1_CLIP_MARGIN_SECONDS.
import { CLIP_FRAMES_PER_SECOND, keptFrameCount, readKeptSpans, type KeptSpan } from "./clips";

/** The trim on the wire: whole milliseconds of the take, start included; endMs null runs to the end of the take. */
export type TakeTrim = { readonly startMs: number; readonly endMs: number | null };

/** The trim's two ends stay at least this far apart, as the editor's do (edit-cuts.ts's TRIM_GAP_SECONDS). */
export const TAKE_TRIM_GAP_MS = 500;

const MS_PER_SECOND = 1000;
// The profile's LECTURE_V1_CLIP_MARGIN_SECONDS in milliseconds: the furthest past the cap a kept span may end.
const CLIP_MARGIN_MS = 1000;
// One frame at CLIP_FRAMES_PER_SECOND, rounded up: an end this far short of the cap's length from the start keeps
// the span within the cap's frames wherever the start falls inside its frame.
const ONE_FRAME_MS = Math.ceil(MS_PER_SECOND / CLIP_FRAMES_PER_SECOND);
// clips.ts keeps every time under 100 hours (its END_LIMIT_MS, which it doesn't export).
const TIME_LIMIT_MS = 100 * 3600 * MS_PER_SECOND;

const isTime = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < TIME_LIMIT_MS;

// An object, not an array, whose own keys, symbols and hidden ones included, are exactly the names: so an own
// __proto__, as JSON.parse writes one, or any other key refuses it, and nothing is read from a prototype.
function hasExactly(value: unknown, names: readonly string[]): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === names.length && names.every((name) => keys.includes(name));
}

/**
 * A body's trim as a frozen copy, or null when it breaks the wire's rules: an object of exactly the own keys startMs
 * and endMs, startMs whole milliseconds from 0, endMs null or whole milliseconds at least TAKE_TRIM_GAP_MS after
 * startMs, and every time under 100 hours. A number JSON can't hold, such as 1e400, parses to Infinity, which no
 * rule takes.
 */
export function readTakeTrim(value: unknown): TakeTrim | null {
  if (!hasExactly(value, ["startMs", "endMs"])) return null;
  const { startMs, endMs } = value;
  if (!isTime(startMs)) return null;
  if (endMs === null) return Object.freeze({ startMs, endMs: null });
  return isTime(endMs) && endMs - startMs >= TAKE_TRIM_GAP_MS ? Object.freeze({ startMs, endMs }) : null;
}

/** Whether the trim keeps the whole take, from 0 to its end: the server counts it as no trim (D4). */
export const isWholeTake = (trim: TakeTrim): boolean => trim.startMs === 0 && trim.endMs === null;

/**
 * Where "to the end of the take" ends for a start, in milliseconds, under a cap of capSeconds: one frame short of the
 * cap's length from the start, so the span holds at most the cap's frames, and never past the cap plus the clip
 * margin, the furthest an edit render's span may end.
 */
export const takeEndLimitMs = (startMs: number, capSeconds: number): number =>
  Math.min(capSeconds * MS_PER_SECOND + CLIP_MARGIN_MS, startMs + capSeconds * MS_PER_SECOND - ONE_FRAME_MS);

/**
 * The one span a take's first version keeps, frozen, or null when the trim can't be kept within a cap of capSeconds:
 * a trim readTakeTrim refuses, a cap that is not a whole number from 1, an explicit end past the cap plus the clip
 * margin or one that keeps more than the cap's frames, and a span under TAKE_TRIM_GAP_MS once a null end is resolved
 * to takeEndLimitMs. A span it gives passes readKeptSpans and both of an edit render's cap checks.
 */
export function takeKeptSpan(trim: TakeTrim, capSeconds: number): KeptSpan | null {
  const read = readTakeTrim(trim);
  if (read === null || !Number.isSafeInteger(capSeconds) || capSeconds < 1) return null;
  const { startMs } = read;
  const endMs = read.endMs ?? takeEndLimitMs(startMs, capSeconds);
  if (endMs - startMs < TAKE_TRIM_GAP_MS || endMs > capSeconds * MS_PER_SECOND + CLIP_MARGIN_MS) return null;
  const kept = readKeptSpans([{ startMs, endMs }]);
  return kept !== null && keptFrameCount(kept) <= capSeconds * CLIP_FRAMES_PER_SECOND ? kept[0] : null;
}

/**
 * The edit a take's first version stores in its render, frozen: the span, marked as the take's own (D3). The server
 * builds it; no browser's object is stored. A span readKeptSpans refuses is refused with a TypeError naming span.
 */
export function takeEdit(span: KeptSpan): { readonly kept: readonly KeptSpan[]; readonly origin: "take" } {
  const kept = readKeptSpans([span]);
  if (kept === null) throw new TypeError("span must be one that readKeptSpans takes");
  return Object.freeze({ kept, origin: "take" });
}

/**
 * The span of a stored take's edit, frozen, or null for anything else: an object of exactly the own keys kept and
 * origin, origin "take", and kept one span that readKeptSpans takes. Holding it to today's cap is the caller's.
 */
export function readTakeEdit(edit: unknown): KeptSpan | null {
  if (!hasExactly(edit, ["kept", "origin"]) || edit.origin !== "take") return null;
  const kept = readKeptSpans(edit.kept);
  return kept !== null && kept.length === 1 ? kept[0] : null;
}
