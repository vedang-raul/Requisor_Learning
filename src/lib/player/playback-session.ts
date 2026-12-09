// Asks for a lesson's playback session and checks the answer (plan task 4.2.4). The route,
// GET /api/media/lessons/<lessonId>/playback/, is this app's own, but its answer goes into hls.js
// and the video's poster, so only the exact shapes the route sends get through. Nothing here
// throws: every way a request can end comes back as a result the player maps to a state (D3).
// fetch comes in as an argument, so the tests need no network. Since task 4.2.13b, the caller can
// give a request a time limit. Since task 5.1d, the session keeps the route's caption tracks, or
// none when their list isn't exactly the route's. Since task E1, it keeps the route's edit too, by
// which the player tells the tutor's edit from a renewal, and an answer without one is no session.
// It runs in the browser, Safari 15 included (package.json's browserslist): no lookbehind, no regex
// v flag, and none of .at, findLast, toSorted, Object.hasOwn or isWellFormed.

/** One caption track, as the route lists it and the video's <track> children take it (task 5.1d). */
export type SessionCaption = {
  /** A BCP 47 tag in its usual case, such as en, pt-BR or zh-Hans: the track's srclang and its key. */
  readonly language: string;
  /** The name the browser's captions menu shows: 1 to 40 characters. */
  readonly label: string;
  /** The caption route's path for the language, with a ?v= that changes with the file or the render. */
  readonly src: string;
};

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
  /**
   * The live video's caption tracks, in the route's order: none when it lists none, or when its
   * list isn't exactly the route's.
   */
  readonly captions: readonly SessionCaption[];
  /** When the token runs out, as toISOString writes it. */
  readonly expiresAt: string;
  /** 16 hex characters that change only when another video goes live. */
  readonly version: string;
  /**
   * 16 hex characters that change whenever another render goes live, an edit's included, and stay
   * across a renewal. So another edit under the same version means the tutor's edit went live.
   */
  readonly edit: string;
};

/** How a session request ended. serverNow is the server's clock in epoch milliseconds, or null. */
export type SessionResult =
  | { readonly kind: "ok"; readonly session: PlaybackSession; readonly serverNow: number | null }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "failed" };

/** The part of fetch a session request uses. The global fetch fits it. */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

// The patterns and limits below copy src/lib/server/media/playback-links.ts and fields.ts, which
// are server code and can't be imported here: fields.ts also throws built messages, which
// player-imports.test.ts keeps out of every module the player loads. The tests build the route's
// answer with those modules, its version and its edit included, and pin the caption rules to
// fields.ts's own, so the copies stay alike.
// playlistPath(token, MASTER_PLAYLIST): base64url, a dot, base64url, at most 1,024 characters.
const SRC = /^\/api\/media\/play\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/master\.m3u8$/;
const MAX_TOKEN_LENGTH = 1024;
// posterPath(lessonId), with a lesson id as fields.ts reads one: 3 to 120 letters, digits or
// hyphens. So no other host, query or dot segment reaches the poster attribute.
const POSTER = /^\/api\/media\/lessons\/[A-Za-z0-9-]{3,120}\/poster\/$/;
// mediaVersion(assetId), and mediaEdit(renderId) in the same form: the start of a SHA-256 hex
// digest, which Node writes in lowercase.
const VERSION = /^[0-9a-f]{16}$/;
// fields.ts's CAPTION_LANGUAGE without its anchors: a BCP 47 tag in its usual case. This one copy
// builds CAPTION_SRC, whose captured language must be the entry's own, so a language passes
// exactly when its src does, and the two can't drift apart.
const CAPTION_LANGUAGE = "[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?";
// captionPath(lessonId, language, version): the lesson id as POSTER reads it, the language, and a
// ?v= of 16 lowercase hex characters, as captionVersion writes it. So, as for the poster, no other
// host, query or dot segment reaches a track.
const CAPTION_SRC = new RegExp(`^/api/media/lessons/[A-Za-z0-9-]{3,120}/captions/(${CAPTION_LANGUAGE})/\\?v=[0-9a-f]{16}$`);
// fields.ts's CAPTION_LANGUAGES_MAX and CAPTION_LABEL_MAX: at most 10 tracks, and a name of 1 to 40
// characters, counted as Array.from counts them, as media_captions.label's VARCHAR(40) does: an
// emoji outside the Basic Multilingual Plane is one character, though two UTF-16 units.
const CAPTION_LANGUAGES_MAX = 10;
const CAPTION_LABEL_MAX = 40;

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

// Only toISOString's form, which the route writes (route.ts:65). Date.parse takes other forms too:
// it reads a time without a zone as local time, which would move the renewal by the learner's
// offset from UTC, and it rolls 30 February over into March.
const isIsoTime = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
};

const isVersion = (value: unknown): value is string => typeof value === "string" && VERSION.test(value);
// An edit has the version's form, so the version's check reads it too.
const isEdit = isVersion;

const isCaptionLabel = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const length = Array.from(value).length;
  return length >= 1 && length <= CAPTION_LABEL_MAX;
};

/**
 * One entry of the route's captions list as a new object holding only its language, label and
 * src, or null when the route wouldn't write it: its src the caption route's path, the language
 * in that path the entry's own (strictly, so a language that isn't text never passes), and its
 * label text of 1 to 40 characters. Any other key is left out, as the session's own are.
 */
function captionOf(entry: unknown): SessionCaption | null {
  if (!isFields(entry)) return null;
  const { language, label, src } = entry;
  if (typeof src !== "string" || !isCaptionLabel(label)) return null;
  const match = CAPTION_SRC.exec(src);
  return match !== null && match[1] === language ? { language: match[1], label, src } : null;
}

const isCaption = (caption: SessionCaption | null): caption is SessionCaption => caption !== null;

/**
 * The session's caption tracks: each entry as captionOf gives it, in the route's order, or none
 * when the list isn't exactly what the route sends: more than 10 entries, an entry captionOf
 * refuses, or a language twice. A drift between the route and the player then costs the
 * captions, never the video.
 */
function captionsOf(entries: readonly unknown[]): readonly SessionCaption[] {
  if (entries.length > CAPTION_LANGUAGES_MAX) return [];
  const captions = entries.map(captionOf);
  const languages = new Set(captions.map((caption) => caption?.language));
  return captions.every(isCaption) && languages.size === captions.length ? captions : [];
}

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
 * under /api/media/play/, poster null or the poster route, captions an array, expiresAt as
 * toISOString writes it, and version and edit each 16 lowercase hex characters. src, poster,
 * expiresAt, version and edit come out as they are, and the captions as captionsOf keeps them
 * (task 5.1d): the route's tracks, or none when the list isn't exactly the route's, so the video
 * plays even then. The edit is required, as the version is (task E1): the route always sends one,
 * and without it the player could never tell the tutor's edit from a renewal. Nothing else in the
 * answer comes out.
 */
export function readPlaybackSession(body: unknown): PlaybackSession | null {
  if (!isFields(body)) return null;
  const { src, poster, captions, expiresAt, version, edit } = body;
  if (!isSrc(src) || !isPoster(poster) || !Array.isArray(captions) || !isIsoTime(expiresAt) || !isVersion(version) || !isEdit(edit)) {
    return null;
  }
  return { src, poster, captions: captionsOf(captions), expiresAt, version, edit };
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
