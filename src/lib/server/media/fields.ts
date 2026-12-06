// Checks for the values the media repository takes in and reads back (plan task 2.3). The server
// builds every input, so a bad one is a bug: errors name the field and the rule, never the value.
// Row readers turn what pg sends into plain values: BIGINT, BIGSERIAL and SUM arrive as strings,
// and TIMESTAMPTZ as Dates, which the repository hands on as ISO text.
import { isUuid } from "@/lib/media/keys";
import { UUID_RULE } from "@/lib/media/rules";
import type { UploadSource } from "@/lib/media/types";
import type { QueryClient } from "./authorization";

// course-catalog.ts's lessonIdPattern and slugPattern, which it doesn't export; a test keeps them the same.
const LESSON_ID = /^[a-z0-9-]{3,120}$/i;
const COURSE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COURSE_SLUG_MAX = 80;
// uploads.ts's UPLOAD_ID and jobs.ts's JOB_ID, which they don't export; a test keeps them the same.
const UPLOAD_ID = /^[\x21-\x7e]{1,1024}$/;
const JOB_ID = /^[A-Za-z0-9-]{1,64}$/;
// pg's text for a BIGINT or a SUM of them: digits only, and short enough to stay a safe integer.
const COUNT_TEXT = /^\d{1,16}$/;
// Removed from a name: control characters (whitespace aside), the zero-width space, U+FEFF, and
// the bidirectional marks, embeddings, overrides and isolates. A name holding them can look like
// another name, such as "evil\u202Egpj.exe" shown as "evilexe.jpg". Tabs and line breaks are
// whitespace, so they become spaces instead. The zero-width non-joiner and joiner stay: Persian
// and Indic names and emoji sequences need them, and they can't reorder text.
const UNSEEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
// Joiners alone, or with spaces between them, show as nothing: such a name counts as empty.
const JOINERS_ONLY = /^[\p{Join_Control} ]*$/u;
// media_assets.file_name is VARCHAR(200), which counts characters, not UTF-16 units.
const FILE_NAME_MAX = 200;
// A BCP 47 tag in its usual case: a language of 2 or 3 letters, then a script (Hans) and a region
// (US or 419), each optional. One spelling per language keeps media_captions' key (asset,
// language) to one row per language, so "en-us" is refused rather than folded to "en-US".
const CAPTION_LANGUAGE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?$/;

/** The longest caption name, in characters, as media_captions.label's VARCHAR(40) counts them. */
export const CAPTION_LABEL_MAX = 40;
/** The most languages one video's captions may come in. */
export const CAPTION_LANGUAGES_MAX = 10;
/** The most cues one caption file may hold, as media_captions.cue_count's CHECK allows. */
export const CAPTION_CUES_MAX = 20_000;

const isPositiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** True for where an upload comes from: a chosen file or the in-browser recorder. */
export const isUploadSource = (value: unknown): value is UploadSource => value === "file" || value === "recording";

/** True for a lesson id as course-catalog.ts writes them. */
export const isLessonId = (value: unknown): value is string => typeof value === "string" && LESSON_ID.test(value);

/** Refuses anything without a query function, so a bad client fails before any work. */
export function checkClient(client: unknown): asserts client is QueryClient {
  if (typeof (client as { query?: unknown } | null | undefined)?.query !== "function") {
    throw new TypeError("client must have a query function");
  }
}

export function uuidOf(field: string, value: unknown): string {
  if (!isUuid(value)) throw new TypeError(`${field} ${UUID_RULE}`);
  return value;
}

export const uuidOrNull = (field: string, value: unknown): string | null => (value === null ? null : uuidOf(field, value));

export function lessonIdOf(field: string, value: unknown): string {
  if (!isLessonId(value)) throw new TypeError(`${field} must be a lesson id: 3 to 120 letters, digits or hyphens`);
  return value;
}

export function courseSlugOf(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length > COURSE_SLUG_MAX || !COURSE_SLUG.test(value)) {
    throw new TypeError(`${field} must be a course slug: lowercase letters and digits in words joined by single hyphens, at most 80 characters`);
  }
  return value;
}

/** A positive whole number, such as a user id or a size in bytes. */
export function positiveOf(field: string, value: unknown): number {
  if (!isPositiveId(value)) throw new TypeError(`${field} must be a positive whole number`);
  return value;
}

export function idOrNull(field: string, value: unknown): number | null {
  if (value === null) return null;
  if (!isPositiveId(value)) throw new TypeError(`${field} must be null or a positive whole number`);
  return value;
}

export function uploadIdOf(field: string, value: unknown): string {
  if (typeof value !== "string" || !UPLOAD_ID.test(value)) throw new TypeError(`${field} must be 1 to 1024 printable characters`);
  return value;
}

export function jobIdOf(field: string, value: unknown): string {
  if (typeof value !== "string" || !JOB_ID.test(value)) throw new TypeError(`${field} must be 1 to 64 letters, digits or hyphens`);
  return value;
}

/** A whole count from 0, as pg sends a BIGINT or a SUM (text) or an INT (a number). */
export function countOf(column: string, value: unknown): number {
  const count = typeof value === "string" && COUNT_TEXT.test(value) ? Number(value) : value;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    throw new TypeError(`${column} must be a whole number from 0`);
  }
  return count;
}

export const countOrNull = (column: string, value: unknown): number | null => (value === null ? null : countOf(column, value));

export function textOf(column: string, value: unknown): string {
  if (typeof value !== "string") throw new TypeError(`${column} must be text`);
  return value;
}

export const textOrNull = (column: string, value: unknown): string | null => (value === null ? null : textOf(column, value));

export function isoOf(column: string, value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new TypeError(`${column} must be a time`);
  return value.toISOString();
}

export const isoOrNull = (column: string, value: unknown): string | null => (value === null ? null : isoOf(column, value));

/** The value when its guard accepts it; otherwise a TypeError of the column and the rule. */
export function checked<T>(column: string, value: unknown, guard: (value: unknown) => value is T, rule: string): T {
  if (!guard(value)) throw new TypeError(`${column} ${rule}`);
  return value;
}

/**
 * A file name fit to show the lesson's managers (ARCHITECTURE.md 7.1): the last path segment,
 * without unseen characters, with runs of whitespace as one space, at most 200 characters. A
 * result that is empty or holds nothing but joiners is null. It never goes into keys, headers
 * or learner payloads.
 */
export function cleanFileName(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new TypeError("fileName must be text or null");
  const lastSegment = value.split(/[\\/]/).pop() as string;
  const clean = lastSegment.replace(UNSEEN, "").replace(/\s+/g, " ").trim();
  const capped = Array.from(clean).slice(0, FILE_NAME_MAX).join("").trim();
  return JOINERS_ONLY.test(capped) ? null : capped;
}

/** True for a caption track's language: a BCP 47 tag in its usual case, such as en, pt-BR, zh-Hans or es-419. */
export const isCaptionLanguage = (value: unknown): value is string => typeof value === "string" && CAPTION_LANGUAGE.test(value);

/**
 * A caption track's name, as the browser's captions menu shows it, cleaned as a file name is:
 * without unseen characters, with runs of whitespace as one space, trimmed. Null for anything but
 * text, and for a name that shows nothing (empty, or joiners only) or holds more than 40
 * characters: the tutor typed it, so a long name is refused rather than cut.
 */
export function cleanCaptionLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(UNSEEN, "").replace(/\s+/g, " ").trim();
  return JOINERS_ONLY.test(clean) || Array.from(clean).length > CAPTION_LABEL_MAX ? null : clean;
}
