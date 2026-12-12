// The checks every media route shares (plan Phase 2 route rules; build 2.9, amendment 1; build
// 2.5a, pre-flight C19 and C20): the dev guard comes first, then the route's session and parameter
// checks, then the settings, then its own work behind a scoped rate limit. Each answer is generic.
// A log line holds a fixed event and the route's name, plus: for the dev guard, a fixed hint; for bad
// settings, the variables at fault; for an unexpected error, its name; for a failed AWS call, the
// error's name and S3's HTTP status. Never a value, a host, a token or an error's message, which for
// AWS can name buckets, keys and ARNs.
import { MediaConfigError } from "@/lib/media/config";
import type { AssetStatus, MediaConfig, UploadSource } from "@/lib/media/types";
import type { RequestAccess } from "@/lib/server/access";
import { rateLimitResponse } from "@/lib/server/rate-limit";
import { InvalidJsonBodyError, RequestBodyTooLargeError, readJsonBody } from "@/lib/server/request-body";
import type { Who } from "./authorization";
import { mediaRequestAllowed } from "./dev-guard";
import type { LiveMedia } from "./lesson-media";
import { servedPosterKey } from "./playback-links";
import { getMediaSettings, type MediaSettings } from "./settings";

/** Every media answer is private to its viewer: no cache, shared or not, keeps a copy. */
export const NO_STORE = "private, no-store";

/** The media routes, as their log lines name them. */
export type MediaRoute =
  | "playback_session" | "editor_session" | "editor_audio" | "poster" | "playlist" | "key"
  | "upload_create" | "upload_read" | "upload_delete" | "upload_parts" | "upload_complete" | "lesson_status" | "renders"
  | "caption_read" | "caption_save" | "caption_delete" | "auto_captions"
  // The caption languages' settings PUT, and Try again's and Translate again's POST (FB-LANGS design 3.6).
  | "caption_settings" | "caption_translate";

/** The statuses a route answers through refusal(); 401 and 429 come from the app's own helpers. */
export type RefusalStatus = 400 | 403 | 404 | 409 | 413 | 500 | 502 | 503;

/** What a refusal is about, so the browser can act on it without reading the message. */
export type RefusalCode =
  | "upload_exists" | "too_many_uploads" | "replaced" | "live" | "expired" | "wrong_state" | "rejected" | "upload_gone"
  | "edit_not_available" | "not_pending" | "not_retryable" | "render_in_progress" | "stale"
  // The caption screens' codes (tasks 5.1f, 5.3b): each names one refusal of the caption route, or of Try again's route, that a screen has a card for.
  | "caption_bad_name" | "caption_not_utf8" | "caption_no_cues" | "caption_none_inside" | "caption_too_many_cues" | "caption_long_text"
  | "caption_too_large" | "caption_too_many_languages" | "caption_edited_video" | "caption_not_uploader" | "captions_off" | "auto_captions_off" | "auto_captions_active" | "auto_captions_limit" | "auto_captions_exists"
  // The caption languages' codes (FB-LANGS design 3.6, 7.1 and 7.2): translation is off; a translation is running; a cap
  // refuses one; the language has captions a press can't replace, or none to translate from; the source is too long for a day.
  | "translation_off" | "translation_active" | "translation_limit" | "translation_exists" | "translation_refused";

/**
 * The fields a refusal may carry beside its message. The browser sees every one, so none names
 * another person: an upload_exists card says only whether the pending upload is the caller's own.
 */
export type RefusalExtra = {
  readonly code?: RefusalCode;
  readonly assetId?: string;
  readonly status?: AssetStatus;
  readonly source?: UploadSource;
  readonly createdAt?: string;
  readonly mine?: boolean;
  readonly lessons?: readonly { readonly title: string; readonly courseTitle: string }[];
  readonly reason?: string;
};

/** A database-backed limiter, as createRateLimiter(max, windowMs, scope) returns it. */
export type ScopedLimiter = { readonly check: (key: string) => Promise<{ limited: boolean; retryAfterMs: number }> };

// Records, so the compiler insists that every member of each union is listed.
const ROUTES: Readonly<Record<MediaRoute, true>> = {
  playback_session: true, editor_session: true, editor_audio: true, poster: true, playlist: true, key: true, upload_create: true, upload_read: true, upload_delete: true,
  upload_parts: true, upload_complete: true, lesson_status: true, renders: true, caption_read: true, caption_save: true, caption_delete: true, auto_captions: true,
  caption_settings: true, caption_translate: true,
};
const STATUSES: Readonly<Record<RefusalStatus, true>> = {
  400: true, 403: true, 404: true, 409: true, 413: true, 500: true, 502: true, 503: true,
};
const CODES: Readonly<Record<RefusalCode, true>> = {
  upload_exists: true, too_many_uploads: true, replaced: true, live: true, expired: true, wrong_state: true, rejected: true, upload_gone: true,
  edit_not_available: true, not_pending: true, not_retryable: true, render_in_progress: true, stale: true,
  caption_bad_name: true, caption_not_utf8: true, caption_no_cues: true, caption_none_inside: true, caption_too_many_cues: true,
  caption_long_text: true, caption_too_large: true, caption_too_many_languages: true, caption_edited_video: true, caption_not_uploader: true,
  captions_off: true, auto_captions_off: true, auto_captions_active: true, auto_captions_limit: true, auto_captions_exists: true,
  translation_off: true, translation_active: true, translation_limit: true, translation_exists: true, translation_refused: true,
};
// Every code, in the record's order, for checkExtra's message: built from the record, so the message can't fall behind the list.
const CODE_NAMES: readonly string[] = Object.keys(CODES);
const CODE_RULE = `extra.code must be ${CODE_NAMES.slice(0, -1).join(", ")} or ${CODE_NAMES[CODE_NAMES.length - 1]}`;
const EXTRA_KEYS: Readonly<Record<keyof RefusalExtra, true>> = {
  code: true, assetId: true, status: true, source: true, createdAt: true, mine: true, lessons: true, reason: true,
};
// The core's own errors keep their meaning for the route that called the core, so awsFailure throws
// them on. They are matched by name, so this module, which every media route loads, loads no AWS
// SDK module just to compare classes.
const CORE_ERRORS: ReadonlySet<string> = new Set(["UploadAbortError", "MediaConvertReplyError", "PlaylistError", "DeliveryTextError"]);
const UNAVAILABLE = "Lecture video is not available right now.";
const NOT_JSON = "The request must be JSON.";
// application/json, with or without parameters, and no other type.
const JSON_TYPE = /^application\/json\s*(?:;|$)/i;

/** True for the name of a media route. */
export function isMediaRoute(value: unknown): value is MediaRoute {
  return typeof value === "string" && Object.hasOwn(ROUTES, value);
}

function checkRoute(route: unknown): asserts route is MediaRoute {
  if (!isMediaRoute(route)) throw new TypeError("route must be a media route's name");
}

/** An error's name for a log line, never its message; "unknown" for a thrown value that is no Error. */
export function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

// Only the listed fields can reach a client, and a code must be one the browser knows.
function checkExtra(extra: unknown): void {
  if (typeof extra !== "object" || extra === null || Array.isArray(extra)) throw new TypeError("extra must be an object");
  if (Object.keys(extra).some((key) => !Object.hasOwn(EXTRA_KEYS, key))) {
    throw new TypeError("extra may hold only code, assetId, status, source, createdAt, mine, lessons and reason");
  }
  const { code } = extra as { readonly code?: unknown };
  if (Object.hasOwn(extra, "code") && (typeof code !== "string" || !Object.hasOwn(CODES, code))) {
    throw new TypeError(CODE_RULE);
  }
}

/** A JSON error that no cache may keep, with any fields the extra adds beside the message. */
export function refusal(status: RefusalStatus, error: string, extra: RefusalExtra = {}): Response {
  if (!Number.isSafeInteger(status) || !Object.hasOwn(STATUSES, status)) {
    throw new TypeError("status must be 400, 403, 404, 409, 413, 500, 502 or 503");
  }
  if (typeof error !== "string" || error === "") throw new TypeError("error must be a message");
  checkExtra(extra);
  return Response.json({ error, ...extra }, { status, headers: { "Cache-Control": NO_STORE } });
}

/** Null when the dev guard (plan task 0.5) lets the request through, or the 503 to answer. */
export function devGuardRefusal(request: Pick<Request, "headers">, route: MediaRoute): Response | null {
  checkRoute(route);
  if (mediaRequestAllowed(request)) return null;
  console.warn(JSON.stringify({ event: "media_dev_guard_refused", route, fix: "start the app with npm run dev:local" }));
  return refusal(503, "Lecture video is not available on this server.");
}

/**
 * The media settings, or the 503 to answer: when the pipeline is off, or on with bad settings.
 * Any other error is a fault and is thrown on.
 */
export function settingsOrRefusal(route: MediaRoute): MediaSettings | Response {
  checkRoute(route);
  try {
    return getMediaSettings() ?? refusal(503, "Lecture video is switched off.");
  } catch (error) {
    if (!(error instanceof MediaConfigError)) throw error;
    console.error(JSON.stringify({ event: "media_settings_invalid", route, variables: error.variables }));
    return refusal(503, UNAVAILABLE);
  }
}

/** The signed-in person as the media access checks take them; requireAccess admits no one pending. */
export function whoOf(access: RequestAccess): Who {
  if (typeof access !== "object" || access === null) throw new TypeError("access must be the signed-in person's access");
  const { userId, role, superAdmin, universityId } = access;
  return { userId, role, superAdmin, universityId, pending: false };
}

/** Null while the person is under the route's limit, or the app's 429 once they are over it. */
export async function rateLimitRefusal(limiter: ScopedLimiter, userId: number): Promise<Response | null> {
  if (typeof (limiter as Partial<ScopedLimiter> | null)?.check !== "function") {
    throw new TypeError("limiter must be a limiter from createRateLimiter with a scope");
  }
  if (!Number.isSafeInteger(userId) || userId < 1) throw new TypeError("userId must be a positive whole number");
  const { limited, retryAfterMs } = await limiter.check(String(userId));
  return limited ? rateLimitResponse(retryAfterMs, { json: true }) : null;
}

/** The answer to an error a route did not expect: a generic 500, and a log line with the error's name only. */
export function routeFailure(route: MediaRoute, error: unknown): Response {
  checkRoute(route);
  console.error(JSON.stringify({ event: "media_route_failed", route, error: errorNameOf(error) }));
  return refusal(500, UNAVAILABLE);
}

/** S3's HTTP status from an SDK error's metadata, or null when the error carries none. */
function httpStatusOf(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const metadata: unknown = (error as { readonly $metadata?: unknown }).$metadata;
  if (typeof metadata !== "object" || metadata === null) return null;
  const status: unknown = (metadata as { readonly httpStatusCode?: unknown }).httpStatusCode;
  return Number.isSafeInteger(status) ? (status as number) : null;
}

/**
 * The answer to a failed AWS call: a generic 502, logged by the error's name and S3's HTTP status
 * alone. A TypeError or RangeError is a fault in the call rather than AWS failing, so it gets the
 * generic 500; the core's own errors are thrown on, for the route to act on what they mean.
 */
export function awsFailure(route: MediaRoute, error: unknown): Response {
  checkRoute(route);
  if (error instanceof TypeError || error instanceof RangeError) return routeFailure(route, error);
  if (error instanceof Error && CORE_ERRORS.has(error.name)) throw error;
  console.error(JSON.stringify({ event: "media_aws_failed", route, error: errorNameOf(error), httpStatus: httpStatusOf(error) }));
  return refusal(502, UNAVAILABLE);
}

/**
 * The request's JSON body, read up to maxBytes and no further, or the refusal to answer. The
 * middleware checks no Origin, so this check and the session cookie's SameSite=Lax are what keep
 * another site from posting here as the user: a cross-site form can't send application/json, and
 * a cross-site fetch can't carry the cookie.
 */
export async function jsonBodyOrRefusal(
  request: Pick<Request, "headers" | "body">,
  maxBytes: number,
  route: MediaRoute,
): Promise<{ readonly body: unknown } | Response> {
  if (typeof (request as { readonly headers?: { readonly get?: unknown } } | null)?.headers?.get !== "function") {
    throw new TypeError("request must be a request with headers");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("maxBytes must be a positive whole number");
  checkRoute(route);
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? "")) return refusal(400, NOT_JSON);
  try {
    return { body: await readJsonBody(request, maxBytes) };
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return refusal(413, "The request is too large.");
    if (error instanceof InvalidJsonBodyError) return refusal(400, NOT_JSON);
    return routeFailure(route, error);
  }
}

/**
 * The live render's poster key that the session may offer and the poster route may sign, as
 * servedPosterKey gives it. A key that is set but outside the render's posters/ folder is an ingest
 * fault someone must find, so it is logged (pre-flight B17), by its event and the route alone.
 */
export function posterKeyOrWarn(cfg: MediaConfig, live: LiveMedia, route: MediaRoute): string | null {
  checkRoute(route);
  const key = servedPosterKey(cfg, live);
  if (key === null && live.posterKey !== null) console.warn(JSON.stringify({ event: "media_poster_key_refused", route }));
  return key;
}
