// Asks for a lesson's playback session and checks the answer (plan task 4.2.4). The route,
// GET /api/media/lessons/<lessonId>/playback/, is this app's own, but its answer goes into hls.js
// and the video's poster, so only the exact shapes the route sends get through. Nothing here
// throws: every way a request can end comes back as a result the player maps to a state (D3).
// fetch comes in as an argument, so the tests need no network. Since task 4.2.13b, the caller can
// give a request a time limit.

/** A checked playback session: what the player takes from the route's answer. */
export type PlaybackSession = {
  /**
   * The master playlist's path under a fresh token. A bearer credential: the token alone opens the
   * playlists and the encrypted segments until expiresAt, never the key, which needs the same
   * learner's session. On Safari's own path (task 4.3) it sits in the video's src, which native HLS
   * needs. Otherwise it is never logged, stored or shown (security review F2).
   */
  readonly src: string;
  /** The poster route's path, or null when the render has no poster. */
  readonly poster: string | null;
  /** When the token runs out, as toISOString writes it. */
  readonly expiresAt: string;
  /** 16 hex characters that change only when another video goes live. */
  readonly version: string;
};

/** How a session request ended. serverNow is the server's clock in epoch milliseconds, or null. */
export type SessionResult =
  | { readonly kind: "ok"; readonly session: PlaybackSession; readonly serverNow: number | null }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "failed" };

/** The part of fetch a session request uses. The global fetch fits it. */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

// The patterns below copy src/lib/server/media/playback-links.ts, which is server code and can't
// be imported here. The tests build the route's answer with that module, so the two stay alike.
// playlistPath(token, MASTER_PLAYLIST): base64url, a dot, base64url, at most 1,024 characters.
const SRC = /^\/api\/media\/play\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/master\.m3u8$/;
const MAX_TOKEN_LENGTH = 1024;
// posterPath(lessonId), with a lesson id as fields.ts reads one: 3 to 120 letters, digits or
// hyphens. So no other host, query or dot segment reaches the poster attribute.
const POSTER = /^\/api\/media\/lessons\/[A-Za-z0-9-]{3,120}\/poster\/$/;
// mediaVersion(assetId): the start of a SHA-256 hex digest, which Node writes in lowercase.
const VERSION = /^[0-9a-f]{16}$/;

// The lesson ids that encoding leaves as they are but that wouldn't stay one path segment: fetch's
// URL parser drops "." and pops "..", and Next answers the empty id's double slash with a 308 to
// the path without it. None would reach the session route.
const NOT_ONE_SEGMENT: ReadonlySet<string> = new Set(["", ".", ".."]);

const FAILED: SessionResult = Object.freeze({ kind: "failed" });

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isSrc = (value: unknown): value is string => {
  const token = typeof value === "string" ? SRC.exec(value)?.[1] : undefined;
  return token !== undefined && token.length <= MAX_TOKEN_LENGTH;
};

const isPoster = (value: unknown): value is string | null => value === null || (typeof value === "string" && POSTER.test(value));

// Only toISOString's form, which the route writes (route.ts:56). Date.parse takes other forms too:
// it reads a time without a zone as local time, which would move the renewal by the learner's
// offset from UTC, and it rolls 30 February over into March.
const isIsoTime = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
};

const isVersion = (value: unknown): value is string => typeof value === "string" && VERSION.test(value);

// Next sends a Date header by default (D2), but a proxy may drop it or send one that doesn't
// parse. Then this is null, and the renewal counts from the client's clock instead. Only
// IMF-fixdate counts, the form RFC 9110 has every sender write and toUTCString writes too:
// Date.parse also reads forms with no zone, such as RFC 9110's obsolete asctime form, but as
// local time, which would move the renewal by the learner's offset from UTC.
const serverNowOf = (headers: Headers): number | null => {
  const text = headers.get("date") ?? "";
  const time = Date.parse(text);
  return Number.isFinite(time) && new Date(time).toUTCString() === text ? time : null;
};

/**
 * The session route's path for the lesson, with the trailing slash of the app's routes
 * (trailingSlash). The id is encoded, so it stays one path segment. The ids that can't are
 * refused with a TypeError: empty, "." or "..", none of which would reach the session route. A
 * lone surrogate makes encodeURIComponent throw a URIError. requestPlaybackSession turns either
 * into failed.
 */
export function sessionPath(lessonId: string): string {
  if (NOT_ONE_SEGMENT.has(lessonId)) throw new TypeError("lessonId must stay one path segment");
  return `/api/media/lessons/${encodeURIComponent(lessonId)}/playback/`;
}

/**
 * The session in the route's answer, or null when the body isn't one: src the master playlist
 * under /api/media/play/, poster null or the poster route, expiresAt as toISOString writes it,
 * version 16 lowercase hex characters and captions any array. src, poster, expiresAt and version
 * come out. The captions are dropped, whatever they hold: the player shows none before Phase 5.
 */
export function readPlaybackSession(body: unknown): PlaybackSession | null {
  if (!isFields(body)) return null;
  const { src, poster, captions, expiresAt, version } = body;
  if (!isSrc(src) || !isPoster(poster) || !Array.isArray(captions) || !isIsoTime(expiresAt) || !isVersion(version)) {
    return null;
  }
  return { src, poster, expiresAt, version };
}

/** A request's own signal under a time limit, and what undoes the limit once the request settles. */
type Limit = { readonly signal: AbortSignal; readonly release: () => void };

/**
 * A signal of the request's own that aborts when the caller's does, at once if it already has, or
 * when limitMs has passed. Built by hand because Safari 15 is in scope (Y17): AbortSignal.any came
 * in Safari 17.4 and AbortSignal.timeout in Safari 16. release clears the timer and takes the
 * listener off the caller's signal, which can outlive the request.
 */
function limitTo(limitMs: number, signal: AbortSignal): Limit {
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
 * Asks the route for the lesson's playback session, never from a cache, with the session cookie
 * and the caller's signal. It never follows a redirect (security review F2): one would hand the
 * request to another path, whose answer could pass the check and play something else, and no
 * normal flow redirects this route. Never throws: a 2xx holding a session gives ok with the
 * server's clock, any other status gives refused with that status, and everything else gives
 * failed: an id sessionPath refuses, which is never asked for, a network error, a redirect, an
 * abort, or a body that isn't JSON or isn't a session. The caller tells an abort apart by its own
 * signal. With limitMs (task 4.2.13b), a request not settled that many milliseconds on, its body
 * included, is aborted and gives failed too. Only its own signal aborts then, not the caller's,
 * so the caller counts it as a failure, not as its own abort.
 */
export async function requestPlaybackSession(
  lessonId: string,
  signal: AbortSignal,
  fetchFn: FetchFn = fetch,
  limitMs?: number,
): Promise<SessionResult> {
  const limit = limitMs === undefined ? null : limitTo(limitMs, signal);
  try {
    const response = await fetchFn(sessionPath(lessonId), {
      method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error", signal: limit?.signal ?? signal,
    });
    if (!response.ok) return { kind: "refused", status: response.status };
    const session = readPlaybackSession(await response.json());
    return session === null ? FAILED : { kind: "ok", session, serverNow: serverNowOf(response.headers) };
  } catch {
    return FAILED;
  } finally {
    limit?.release();
  }
}
