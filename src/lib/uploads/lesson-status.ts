import { isUuid } from "@/lib/media/keys";
import { isAssetStatus, isRenderStatus } from "@/lib/media/state";
import type { UploadSource } from "@/lib/media/types";
import { retryAfterMsOf } from "@/lib/media/upload-answers";
import type { FetchFn, LessonRead, LessonStatus, LiveVideo, PendingUpload } from "@/lib/uploads/types";

// Reads a lesson's status for the uploads provider (plan task 3.2a, decision 7): the route
// GET /api/media/lessons/<lessonId>/ (build 2.6b). It mirrors src/lib/player/playback-session.ts:
// only the exact shapes the route sends get through, nothing here throws, and fetch comes in as
// an argument. The route's fields are route.ts:31-40 and 101-116; its test pins their keys. Beside the
// status path, the renders route's, for Try again (plan task 3.2d2).

// The lesson ids that encoding leaves as they are but that wouldn't stay one path segment: fetch's
// URL parser drops "." and pops "..", and Next answers the empty id's double slash with a 308.
const NOT_ONE_SEGMENT: ReadonlySet<string> = new Set(["", ".", ".."]);

const FAILED: LessonRead = Object.freeze({ kind: "failed" });
const MISSING: LessonRead = Object.freeze({ kind: "missing" });

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isCountOrNull = (value: unknown): value is number | null => value === null || isCount(value);
const isSource = (value: unknown): value is UploadSource => value === "file" || value === "recording";
const isFlag = (value: unknown): value is boolean => typeof value === "boolean";

/**
 * Only toISOString's form, which the server writes (fields.ts:105-108), checked as
 * playback-session.ts:61-68 does. new Date(bad).toISOString() would throw a RangeError instead.
 * Exported for U6 k's start time (choose-video.ts, plan task 3.2d2).
 */
export const isIsoTime = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
};

function lessonOf(value: unknown): LessonStatus["lesson"] | null {
  if (!isFields(value)) return null;
  const { title, courseTitle } = value;
  return isText(title) && isText(courseTitle) ? { title, courseTitle } : null;
}

// undefined for a value that isn't the route's, since null is a valid answer here.
function liveOf(value: unknown): LiveVideo | null | undefined {
  if (value === null) return null;
  if (!isFields(value)) return undefined;
  const { status, source, fileName, durationMs } = value;
  if (!isAssetStatus(status) || !isSource(source) || !isTextOrNull(fileName) || !isCountOrNull(durationMs)) return undefined;
  return { status, source, fileName, durationMs };
}

function pendingOf(value: unknown): PendingUpload | null | undefined {
  if (value === null) return null;
  if (!isFields(value)) return undefined;
  const { assetId, status, renderStatus, error, source, fileName, sizeBytes, uploadedBytes, createdAt, expired, mine } = value;
  if (!isUuid(assetId) || !isAssetStatus(status) || !(renderStatus === null || isRenderStatus(renderStatus)) || !isTextOrNull(error)) {
    return undefined;
  }
  if (!isSource(source) || !isTextOrNull(fileName) || !isCountOrNull(sizeBytes) || !isCount(uploadedBytes)) return undefined;
  if (!isIsoTime(createdAt) || !isFlag(expired) || !isFlag(mine)) return undefined;
  return { assetId, status, renderStatus, error, source, fileName, sizeBytes, uploadedBytes, createdAt, expired, mine };
}

/**
 * The status route's path for the lesson, with the trailing slash of the app's routes
 * (next.config.mjs trailingSlash). The id is encoded, so it stays one path segment. An empty id,
 * "." or ".." is refused with a TypeError, and a lone surrogate makes encodeURIComponent throw a
 * URIError; callers treat any throw as a refused id.
 */
export function statusPath(lessonId: string): string {
  if (NOT_ONE_SEGMENT.has(lessonId)) throw new TypeError("lessonId must stay one path segment");
  return `/api/media/lessons/${encodeURIComponent(lessonId)}/`;
}

/**
 * The renders route's path for the asset (plan task 3.2d2), with the app's trailing slash. Only a canonical
 * UUID (keys.ts) becomes the path segment, so nothing needs encoding; anything else is refused with a TypeError.
 */
export function rendersPath(assetId: string): string {
  if (!isUuid(assetId)) throw new TypeError("assetId must be a canonical lowercase UUID");
  return `/api/media/assets/${assetId}/renders/`;
}

/** A new object holding only the route's fields, or null when the body isn't the route's answer. */
export function readLessonStatus(body: unknown): LessonStatus | null {
  if (!isFields(body)) return null;
  const lesson = lessonOf(body.lesson);
  const live = liveOf(body.live);
  const pending = pendingOf(body.pending);
  return lesson === null || live === undefined || pending === undefined ? null : { lesson, live, pending };
}

/** A request's own signal under a time limit, and what undoes the limit once the request settles. */
export type Limit = { readonly signal: AbortSignal; readonly release: () => void };

/**
 * A signal of the request's own that aborts when the caller's does, at once if it already has, or
 * when limitMs has passed. A copy of playback-session.ts:119-132, which isn't exported, built by
 * hand because Safari 15 is in scope: AbortSignal.any came in Safari 17.4 and AbortSignal.timeout
 * in Safari 16. release clears the timer and takes the listener off the caller's signal. Exported
 * for upload-requests.ts's DELETE (plan task 3.2d1).
 */
export function limitTo(limitMs: number, signal: AbortSignal): Limit {
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  signal.addEventListener("abort", stop);
  if (signal.aborted) stop();
  const timer = setTimeout(stop, limitMs);
  return {
    signal: controller.signal,
    release: () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    },
  };
}

/**
 * Asks the route for the lesson's status, never from a cache, with the session cookie, never
 * following a redirect, with the player's options (playback-session.ts:154-156). Never throws: a
 * 2xx holding the route's answer gives ok, a 404 missing, a 429 limited with its Retry-After read
 * by 3.1's retryAfterMsOf, and everything else failed: another status, a body that doesn't read,
 * a rejected fetch, an id statusPath refuses (never asked for), or an abort. With limitMs, a
 * request not settled that many milliseconds on, its body included, is aborted and fails too.
 */
export async function requestLessonStatus(lessonId: string, signal: AbortSignal, fetchFn: FetchFn, limitMs?: number): Promise<LessonRead> {
  const limit = limitMs === undefined ? null : limitTo(limitMs, signal);
  try {
    const response = await fetchFn(statusPath(lessonId), {
      method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error", signal: limit?.signal ?? signal,
    });
    if (response.status === 404) return MISSING;
    if (response.status === 429) return { kind: "limited", waitMs: retryAfterMsOf(response.headers.get("Retry-After")) };
    if (!response.ok) return FAILED;
    const status = readLessonStatus(await response.json());
    return status === null ? FAILED : { kind: "ok", status };
  } catch {
    return FAILED;
  } finally {
    limit?.release();
  }
}
