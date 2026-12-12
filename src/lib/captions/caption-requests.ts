import { isCaptionLanguageCode } from "@/lib/captions/caption-languages";
import { retryAfterMsOf, type FetchFn } from "@/lib/media/upload-answers";
import { limitTo, readAutoCaptions, statusPath } from "@/lib/uploads/lesson-status";
import type { AutoCaptions } from "@/lib/uploads/types";

// The browser's three calls to the caption route, /api/media/lessons/<lessonId>/captions/<language>/,
// and what each answer means (plan task 5.1e): a save's PUT, a removal's DELETE and the file's GET,
// and Try again's POST to the auto-captions route (5.3d).
// Like the status reader, nothing here throws, and fetch comes in as an argument and is called as a
// plain function, since the window's own throws when called on an object. An answer is read by its
// status and, on that status, by the route's own code (task 5.1f), never by its sentence, which no
// screen shows: the screens choose the words. The route enforces every permission and limit; this
// module only reads what it answered. Its four helpers for that (ownField, codeOn, jsonOf and
// underLimit) are exported for the caption languages' two calls (caption-language-requests.ts,
// board row FB-LANGS, task D5), which read their routes' answers the same way.

/** The caption route's cap on a PUT's body (its BODY_MAX_BYTES), which it doesn't export; the contract test holds the two together. */
export const CAPTION_BODY_MAX_BYTES = 2 * 1024 * 1024;
/** How long a save may take: it sends up to 2 MiB, and the server checks, cleans and stores the file before it answers. */
export const CAPTION_SAVE_LIMIT_MS = 60_000;
/** How long a removal or a read may take: the status reader's own limit. */
export const CAPTION_CALL_LIMIT_MS = 20_000;

// The header the caption GET answers the served file's revision in, and a revision's form: 16
// lowercase hex characters, as the route writes one.
const REVISION_HEADER = "X-Caption-Revision";
const REVISION = /^[0-9a-f]{16}$/;

/** Why the route refused a save: its own code where it sends one (route-gates.ts's RefusalCode), else what the status says. */
export type SaveRefusal =
  | "caption_bad_name" | "caption_not_utf8" | "caption_no_cues" | "caption_none_inside" | "caption_too_many_cues" | "caption_long_text"
  | "caption_too_large" | "caption_too_many_languages" | "caption_edited_video" | "caption_not_uploader" | "captions_off" | "wrong_state"
  | "stale" | "signed_out" | "lesson_gone" | "file_too_big";

/** A saved file, as the route answers it (5.1f). */
export type SavedCaption = {
  readonly language: string; readonly label: string; readonly cueCount: number;
  readonly leftOutAfterEnd: number; readonly leftOutNoLength: number; readonly revision: string;
};

export type SaveOutcome =
  | ({ readonly kind: "saved" } & SavedCaption)
  | { readonly kind: "refused"; readonly reason: SaveRefusal }
  | { readonly kind: "limited"; readonly retryAfterMs: number | null }
  | { readonly kind: "failed" }
  | { readonly kind: "aborted" };

export type RemoveRefusal = "caption_not_uploader" | "captions_off" | "wrong_state" | "signed_out" | "lesson_gone";

export type RemoveOutcome =
  | { readonly kind: "removed" }
  | { readonly kind: "refused"; readonly reason: RemoveRefusal }
  | { readonly kind: "limited"; readonly retryAfterMs: number | null }
  | { readonly kind: "failed" }
  | { readonly kind: "aborted" };

/** Why the auto-captions route refused Try again: its own code where it sends one (5.3b), else what the status says. */
export type AutoCaptionsRefusal =
  | "auto_captions_off" | "auto_captions_active" | "auto_captions_limit" | "auto_captions_exists" | "wrong_state"
  | "captions_off" | "caption_not_uploader" | "signed_out" | "lesson_gone";

export type AutoCaptionsOutcome =
  | { readonly kind: "started"; readonly autoCaptions: AutoCaptions }
  | { readonly kind: "refused"; readonly reason: AutoCaptionsRefusal }
  | { readonly kind: "limited"; readonly retryAfterMs: number | null }
  | { readonly kind: "failed" }
  | { readonly kind: "aborted" };

export type TextOutcome =
  | { readonly kind: "ok"; readonly text: string; readonly revision: string }
  | { readonly kind: "gone" }
  | { readonly kind: "signed_out" }
  | { readonly kind: "limited"; readonly retryAfterMs: number | null }
  | { readonly kind: "failed" }
  | { readonly kind: "aborted" };

// Frozen, as each is the same object for every caller.
const FAILED = Object.freeze({ kind: "failed" } as const);
const ABORTED = Object.freeze({ kind: "aborted" } as const);
const REMOVED = Object.freeze({ kind: "removed" } as const);
const GONE = Object.freeze({ kind: "gone" } as const);
const SIGNED_OUT = Object.freeze({ kind: "signed_out" } as const);

// The route's codes, each on the one status it comes with: the one place 5.1f's names are written.
// A code is read only on its own status, so a 500 that says "stale" is still a failure.
const ROUTE_CODES: ReadonlyMap<number, readonly SaveRefusal[]> = new Map<number, readonly SaveRefusal[]>([
  [400, ["caption_bad_name", "caption_not_utf8", "caption_no_cues", "caption_none_inside", "caption_too_many_cues", "caption_long_text", "caption_too_large"]],
  [403, ["caption_not_uploader"]],
  [409, ["wrong_state", "stale", "caption_too_many_languages", "caption_edited_video"]],
  [503, ["captions_off"]],
]);
// The statuses that say why a save was refused whatever the body holds: requireAccess's 401, the
// route's one 404 for a lesson that is gone or no longer the caller's, and the body cap's 413.
const SAVE_STATUSES: ReadonlyMap<number, SaveRefusal> = new Map<number, SaveRefusal>([[401, "signed_out"], [404, "lesson_gone"], [413, "file_too_big"]]);
// The codes a removal can meet, each on its status. A removal sends no file, so no other code is its own.
const REMOVE_CODES: ReadonlyMap<number, RemoveRefusal> = new Map<number, RemoveRefusal>([[403, "caption_not_uploader"], [409, "wrong_state"], [503, "captions_off"]]);
// The auto route's codes, each on the one status it comes with (5.3b's gates and createCaptionJob's refusals).
const AUTO_CODES: ReadonlyMap<number, readonly AutoCaptionsRefusal[]> = new Map<number, readonly AutoCaptionsRefusal[]>([
  [403, ["caption_not_uploader"]],
  [409, ["auto_captions_off", "auto_captions_active", "auto_captions_limit", "auto_captions_exists", "wrong_state"]],
  [503, ["captions_off"]],
]);

/** A field the body holds itself, never one from a prototype; undefined for a body that is no plain object. */
export function ownField(body: unknown, name: string): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  return Object.prototype.hasOwnProperty.call(body, name) ? (body as Readonly<Record<string, unknown>>)[name] : undefined;
}

/** The body's own code when the table holds it for this status, else undefined. */
export function codeOn<T extends string>(codes: ReadonlyMap<number, readonly T[]>, status: number, body: unknown): T | undefined {
  const code = ownField(body, "code");
  return (codes.get(status) ?? []).find((known) => known === code);
}

const isCount = (value: unknown, least: number): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= least;

/** A 200's saved file when every field is there in its own form, keeping those six fields alone; else null. */
function savedOf(body: unknown): SavedCaption | null {
  const language = ownField(body, "language");
  const label = ownField(body, "label");
  const cueCount = ownField(body, "cueCount");
  const leftOutAfterEnd = ownField(body, "leftOutAfterEnd");
  const leftOutNoLength = ownField(body, "leftOutNoLength");
  const revision = ownField(body, "revision");
  if (!isCaptionLanguageCode(language) || typeof label !== "string" || label === "" || !isCount(cueCount, 1)) return null;
  if (!isCount(leftOutAfterEnd, 0) || !isCount(leftOutNoLength, 0) || typeof revision !== "string" || !REVISION.test(revision)) return null;
  return { language, label, cueCount, leftOutAfterEnd, leftOutNoLength, revision };
}

/**
 * The caption route's path for the lesson and the language, with the trailing slash of the app's
 * routes. A language becomes a path segment only when the server's own rule takes it; any other
 * is refused with a TypeError, and statusPath refuses a lesson id that wouldn't stay one segment
 * and encodes the rest.
 */
export function captionPath(lessonId: string, language: string): string {
  if (!isCaptionLanguageCode(language)) throw new TypeError("language must be a caption language tag");
  return `${statusPath(lessonId)}captions/${language}/`;
}

/** A PUT's body: exactly the two bodies the route takes, the upload's { label, text }, or the caption editor's with the revision it read. */
export function captionBody(label: string, text: string, revision?: string): string {
  return JSON.stringify(revision === undefined ? { label, text } : { label, text, revision });
}

/** A body's size as it is sent, in UTF-8 bytes: what the route's cap counts. */
export function bodyBytes(body: string): number {
  return new TextEncoder().encode(body).length;
}

/**
 * What a save's answer means. A 200 is the saved file, when its body is the route's. A 429 is the
 * limit, with its wait. A 401, a 404 and a 413 are read by the status alone. A 403 with the
 * uploader's code is the co-tutor's refusal; any other 403 is the role check's or the pending
 * gate's, so the person can no longer change the lesson at all. A 400, a 409 and a 503 are read by
 * their own code, and failed without one: a fault in the caller, or lecture video being off. Any
 * other status is failed.
 */
export function saveAnswerOf(status: number, body: unknown, retryAfter: string | null): SaveOutcome {
  if (status === 200) {
    const saved = savedOf(body);
    return saved === null ? FAILED : { kind: "saved", ...saved };
  }
  if (status === 429) return { kind: "limited", retryAfterMs: retryAfterMsOf(retryAfter) };
  const reason = SAVE_STATUSES.get(status) ?? codeOn(ROUTE_CODES, status, body);
  if (reason !== undefined) return { kind: "refused", reason };
  return status === 403 ? { kind: "refused", reason: "lesson_gone" } : FAILED;
}

/**
 * What a removal's answer means. A 200 is removed whatever its body holds: removed false says the
 * row was already gone, and the row is gone either way. The other statuses are read as a save's
 * are, by the three codes a removal can meet.
 */
export function removeAnswerOf(status: number, body: unknown, retryAfter: string | null): RemoveOutcome {
  if (status === 200) return REMOVED;
  if (status === 429) return { kind: "limited", retryAfterMs: retryAfterMsOf(retryAfter) };
  if (status === 401) return { kind: "refused", reason: "signed_out" };
  if (status === 404) return { kind: "refused", reason: "lesson_gone" };
  const named = REMOVE_CODES.get(status);
  if (named !== undefined && codeOn(ROUTE_CODES, status, body) === named) return { kind: "refused", reason: named };
  return status === 403 ? { kind: "refused", reason: "lesson_gone" } : FAILED;
}

/**
 * What Try again's answer means, as a save's is read. A 202 is the job made, when its autoCaptions
 * reads as the status route's does. A 429 is the limit, with its wait. A 401 and a 404 are read by
 * the status alone. A 403, a 409 and a 503 are read by the auto route's own code; any other 403 is
 * the role check's or the pending gate's, so the person can no longer change the lesson. Any other
 * answer is failed.
 */
export function autoCaptionsAnswerOf(status: number, body: unknown, retryAfter: string | null): AutoCaptionsOutcome {
  if (status === 202) {
    const autoCaptions = readAutoCaptions(ownField(body, "autoCaptions"));
    return autoCaptions === null ? FAILED : { kind: "started", autoCaptions };
  }
  if (status === 429) return { kind: "limited", retryAfterMs: retryAfterMsOf(retryAfter) };
  if (status === 401) return { kind: "refused", reason: "signed_out" };
  if (status === 404) return { kind: "refused", reason: "lesson_gone" };
  const reason = codeOn(AUTO_CODES, status, body);
  if (reason !== undefined) return { kind: "refused", reason };
  return status === 403 ? { kind: "refused", reason: "lesson_gone" } : FAILED;
}

/** An answer's JSON, or undefined for a body that isn't JSON or doesn't arrive. */
export async function jsonOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * One call on a signal of its own under limitMs, never throwing. Once the caller's own signal has
 * aborted (the screen went away), the call is aborted, whatever of the answer had arrived: also
 * when that lands while the body is read. Anything else that ends it with no answer is failed, the
 * time limit included. The limit is released either way, so no timer is left.
 */
export async function underLimit<T>(limitMs: number, signal: AbortSignal, ask: (own: AbortSignal) => Promise<T>): Promise<T | typeof FAILED | typeof ABORTED> {
  const limit = limitTo(limitMs, signal);
  try {
    const outcome = await ask(limit.signal);
    return signal.aborted ? ABORTED : outcome;
  } catch {
    return signal.aborted ? ABORTED : FAILED;
  } finally {
    limit.release();
  }
}

/**
 * Saves a caption file: one PUT of the body as JSON, never from a cache, with the session cookie,
 * never following a redirect. The path is built inside the call, so one it refuses is never asked
 * for and reads as failed. A save the time limit gave up on may still have been saved.
 */
export function requestCaptionSave(
  lessonId: string, language: string, body: string, signal: AbortSignal, fetchFn: FetchFn, limitMs: number,
): Promise<SaveOutcome> {
  return underLimit(limitMs, signal, async (own) => {
    const response = await fetchFn(captionPath(lessonId, language), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body, cache: "no-store", credentials: "same-origin", redirect: "error", signal: own,
    });
    return saveAnswerOf(response.status, await jsonOf(response), response.headers.get("Retry-After"));
  });
}

/** Removes a language's caption file: one DELETE with no body, with the same options. */
export function requestCaptionRemove(lessonId: string, language: string, signal: AbortSignal, fetchFn: FetchFn, limitMs: number): Promise<RemoveOutcome> {
  return underLimit(limitMs, signal, async (own) => {
    const response = await fetchFn(captionPath(lessonId, language), {
      method: "DELETE", cache: "no-store", credentials: "same-origin", redirect: "error", signal: own,
    });
    return removeAnswerOf(response.status, await jsonOf(response), response.headers.get("Retry-After"));
  });
}

/**
 * Reads a language's caption file: one GET, with the same options. The text counts only with the
 * revision of the file it was read from, which the route answers in a header, so the caption
 * editor's save can name the file it read; a 200 without one is failed.
 */
export function requestCaptionText(lessonId: string, language: string, signal: AbortSignal, fetchFn: FetchFn, limitMs: number): Promise<TextOutcome> {
  return underLimit(limitMs, signal, async (own): Promise<TextOutcome> => {
    const response = await fetchFn(captionPath(lessonId, language), {
      method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error", signal: own,
    });
    if (response.status === 404) return GONE;
    if (response.status === 401) return SIGNED_OUT;
    if (response.status === 429) return { kind: "limited", retryAfterMs: retryAfterMsOf(response.headers.get("Retry-After")) };
    if (response.status !== 200) return FAILED;
    const revision = response.headers.get(REVISION_HEADER);
    if (revision === null || !REVISION.test(revision)) return FAILED;
    return { kind: "ok", text: await response.text(), revision };
  });
}

// The auto-captions route's path. statusPath throws a TypeError for an id that wouldn't stay one
// segment, so this is called inside the ask, where a throw reads as failed.
const autoCaptionsPath = (lessonId: string): string => `${statusPath(lessonId)}auto-captions/`;

/**
 * Try again on a failed automatic caption job: one POST of {} as JSON, with the same options. The
 * route makes no AWS call: the next status read starts the job.
 */
export function requestAutoCaptions(lessonId: string, signal: AbortSignal, fetchFn: FetchFn, limitMs: number): Promise<AutoCaptionsOutcome> {
  return underLimit(limitMs, signal, async (own) => {
    const response = await fetchFn(autoCaptionsPath(lessonId), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", cache: "no-store", credentials: "same-origin", redirect: "error", signal: own,
    });
    return autoCaptionsAnswerOf(response.status, await jsonOf(response), response.headers.get("Retry-After"));
  });
}
