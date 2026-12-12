import { isUuid } from "@/lib/media/keys";
import { isAssetStatus, isRenderStatus } from "@/lib/media/state";
import type { UploadSource } from "@/lib/media/types";
import { retryAfterMsOf } from "@/lib/media/upload-answers";
import type {
  AutoCaptions, AutoCaptionState, CaptionFile, CaptionPart, CaptionSource, FetchFn, LessonRead, LessonStatus, LiveVideo, NewVersion, PendingUpload,
} from "@/lib/uploads/types";

// Reads a lesson's status for the uploads provider (plan task 3.2a, decision 7): the route
// GET /api/media/lessons/<lessonId>/ (build 2.6b). It mirrors src/lib/player/playback-session.ts:
// only the exact shapes the route sends get through, nothing here throws, and fetch comes in as
// an argument. The route's fields are its liveBody's and pendingBody's; its test pins their keys. The
// live part keeps the video's id and its caption part (plan task 5.1g), and its new version, edited
// and canEdit (plan task E2d). A caption part that doesn't read is dropped alone, never the status.
// 5.3d adds each caption file's source and the automatic captions' part. The TK design's T13 adds editWaits, kept only
// when the route says true (D14): anything else reads as today, never as a refused status.
// Beside the status path, the renders route's, for Try again (plan task 3.2d2).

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

// The caption rules below copy src/lib/server/media/fields.ts and playback-links.ts, which are server code
// and can't be imported here. lesson-status.test.ts holds the language rule to fields.ts's own text and the
// three limits to its constants, as playback-session.test.ts holds the player's copies.
const CAPTION_LANGUAGE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?$/;
const CAPTION_LANGUAGES_MAX = 10;
const CAPTION_LABEL_MAX = 40;
const CAPTION_CUES_MAX = 20_000;
// captionVersion's form: the start of a SHA-256 hex digest, which Node writes in lowercase.
const REVISION = /^[0-9a-f]{16}$/;

const NO_CAPTION_PART: CaptionPart = Object.freeze({ captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null });

const isCaptionLanguage = (value: unknown): value is string => typeof value === "string" && CAPTION_LANGUAGE.test(value);
// 1 to 40 characters, counted by code point as media_captions.label's VARCHAR(40) counts them: a character outside
// the Basic Multilingual Plane is one, and a flag emoji, two code points, is two.
const isCaptionLabel = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const length = Array.from(value).length;
  return length >= 1 && length <= CAPTION_LABEL_MAX;
};
const isCueCount = (value: unknown): value is number => isCount(value) && value >= 1 && value <= CAPTION_CUES_MAX;
const isRevision = (value: unknown): value is string => typeof value === "string" && REVISION.test(value);
const isCaptionLength = (value: unknown): value is number => isCount(value) && value > 0;
const isCaptionSource = (value: unknown): value is CaptionSource => value === "upload" || value === "transcribe";
const AUTO_CAPTION_STATES: ReadonlySet<string> = new Set(["none", "making", "made", "no_speech", "held", "failed"]);
const isAutoCaptionState = (value: unknown): value is AutoCaptionState => typeof value === "string" && AUTO_CAPTION_STATES.has(value);

/** The status route's autoCaptions, or Try again's answer's (caption-requests.ts): a new object with its three keys, or null. */
export function readAutoCaptions(value: unknown): AutoCaptions | null {
  if (!isFields(value)) return null;
  const { state, language, canTryAgain } = value;
  if (!isAutoCaptionState(state) || !isCaptionLanguage(language) || !isFlag(canTryAgain)) return null;
  return { state, language, canTryAgain };
}

/** One entry of the route's list as a new object with only its six keys, or null when the route wouldn't write it. */
function captionFileOf(entry: unknown): CaptionFile | null {
  if (!isFields(entry)) return null;
  const { language, label, cueCount, updatedAt, revision, source } = entry;
  if (!isCaptionLanguage(language) || !isCaptionLabel(label) || !isCueCount(cueCount) || !isIsoTime(updatedAt) || !isRevision(revision)) return null;
  return isCaptionSource(source) ? { language, label, cueCount, updatedAt, revision, source } : null;
}

/**
 * The live video's caption part. The list is kept only when it is exactly what the route sends: at most 10
 * files, each as captionFileOf reads it, no language twice. One entry that doesn't read drops the list, never
 * that entry alone: a list missing a language would offer it as new, and adding it would overwrite its file.
 * Beside a list, a length that isn't above 0 and a flag that isn't true or false are null, which the
 * captions area takes as the safe side: nothing shown without a length, no buttons without the flag. A
 * drift between the route and this reader then costs the captions area, never the Upload video tab.
 * autoCaptions is read on its own: one that doesn't read is null and never drops the list; a list that doesn't
 * read drops it with the rest.
 */
function captionPartOf(live: Fields): CaptionPart {
  const { captions, captionLengthMs, canChangeCaptions, autoCaptions } = live;
  if (!Array.isArray(captions) || captions.length > CAPTION_LANGUAGES_MAX) return NO_CAPTION_PART;
  const read = captions.map(captionFileOf).filter((file): file is CaptionFile => file !== null);
  const languages = new Set(read.map((file) => file.language));
  if (read.length !== captions.length || languages.size !== read.length) return NO_CAPTION_PART;
  return {
    captions: read,
    captionLengthMs: isCaptionLength(captionLengthMs) ? captionLengthMs : null,
    canChangeCaptions: isFlag(canChangeCaptions) ? canChangeCaptions : null,
    autoCaptions: readAutoCaptions(autoCaptions),
  };
}

function lessonOf(value: unknown): LessonStatus["lesson"] | null {
  if (!isFields(value)) return null;
  const { title, courseTitle } = value;
  return isText(title) && isText(courseTitle) ? { title, courseTitle } : null;
}

// The statuses a new version is answered with: never complete (lesson-media.ts readNewVersion).
const isVersionStatus = (value: unknown): value is NewVersion["renderStatus"] => isRenderStatus(value) && value !== "complete";

// undefined for a value that isn't the route's, since null is a valid answer here.
function versionOf(value: unknown): NewVersion | null | undefined {
  if (value === null) return null;
  if (!isFields(value)) return undefined;
  const { renderStatus, keptMs, createdAt } = value;
  return isVersionStatus(renderStatus) && isCount(keptMs) && isIsoTime(createdAt) ? { renderStatus, keptMs, createdAt } : undefined;
}

// undefined for a value that isn't the route's, since null is a valid answer here. The caption part never
// makes it undefined: captionPartOf gives no part instead.
function liveOf(value: unknown): LiveVideo | null | undefined {
  if (value === null) return null;
  if (!isFields(value)) return undefined;
  const { status, source, fileName, durationMs, assetId, edited, canEdit } = value;
  // A body with no newVersion key gives undefined here, which versionOf refuses.
  const newVersion = versionOf(value.newVersion);
  if (!isAssetStatus(status) || !isSource(source) || !isTextOrNull(fileName) || !isCountOrNull(durationMs)) return undefined;
  if (!isUuid(assetId) || newVersion === undefined || !isFlag(edited) || !isFlag(canEdit)) return undefined;
  const waits = value.editWaits === true ? { editWaits: true as const } : {};
  return { status, source, fileName, durationMs, assetId, newVersion, edited, canEdit, ...waits, ...captionPartOf(value) };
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
