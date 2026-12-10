// Asks for a short-lived URL of the video's full-length copy's M4A and checks the answer (plan task
// PTc). The route, GET /api/media/assets/<assetId>/editor/audio/ (PTb), is this app's own, but its
// url goes straight to fetch for the pause finder's Range reads (audio-envelope.ts), so only the
// exact shape the route sends gets through. The URL is a bearer credential: nothing here logs it,
// keeps it or puts it in a message, and the caller holds it only while it reads. Nothing here throws:
// every way a request can end comes back as a result. fetch comes in as an argument and is called as
// a plain function, since the window's own throws when called on an object, so the tests need no
// network. The caller can give a request a time limit, as for the editor's session. It runs in the
// browser, Safari 15 included (package.json's browserslist): no lookbehind, no regex v flag, and none
// of .at, findLast, toSorted, Object.hasOwn, isWellFormed or structuredClone. isUuid, isIsoTime and
// limitTo are the uploads code's own, which the tutor's page already loads, so nothing is copied.
import { isUuid } from "@/lib/media/keys";
import type { FetchFn } from "@/lib/media/upload-answers";
import { isIsoTime, limitTo } from "@/lib/uploads/lesson-status";

/** A checked answer: the copy's M4A at a short-lived https URL, never logged, stored or shown. */
export type EditorAudio = { readonly url: string; readonly expiresAt: string };

/** How an audio request ended. */
export type EditorAudioResult =
  | { readonly kind: "ok"; readonly audio: EditorAudio }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "failed" };

// A presigned GET is a few hundred characters; anything far longer is not the route's answer.
const MAX_URL_LENGTH = 8192;
// Printable ASCII only: the URL parser silently drops tabs and newlines and trims spaces, so a
// string holding them would not be the string fetched; a presigned URL percent-encodes the rest.
const PRINTABLE = /^[\x21-\x7e]+$/;

const FAILED: EditorAudioResult = Object.freeze({ kind: "failed" });

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null;

/**
 * An https URL with no user, no password and no fragment. http would carry the signature in clear;
 * fetch refuses a URL with credentials, so it is refused here first; and a presigned GET has no
 * fragment, so a "#" anywhere, even one the parser reads as an empty fragment, is refused. The host
 * is not checked: the browser has no bucket name, and the CSP's connect-src limits where a fetch
 * may go (csp-hosts.ts).
 */
function isPlainHttps(url: unknown): url is string {
  if (typeof url !== "string" || url.length > MAX_URL_LENGTH || !PRINTABLE.test(url) || url.includes("#")) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "" && parsed.hash === "";
  } catch {
    return false;
  }
}

/**
 * The audio route's path for the video, with the trailing slash of the app's routes
 * (trailingSlash). Anything but a canonical lowercase UUID is refused with a TypeError, which
 * requestEditorAudio turns into failed.
 */
export function editorAudioPath(assetId: string): string {
  if (!isUuid(assetId)) throw new TypeError("assetId must be a canonical lowercase UUID");
  return `/api/media/assets/${assetId}/editor/audio/`;
}

/**
 * The audio in the route's answer as a new frozen object, or null when the body is not exactly
 * { url, expiresAt }: no other key, url a plain https URL of at most MAX_URL_LENGTH printable
 * characters, and expiresAt as toISOString writes it. Never throws, even on a body whose fields
 * throw when read.
 */
export function readEditorAudio(body: unknown): EditorAudio | null {
  try {
    if (!isFields(body)) return null;
    const keys = Object.keys(body).sort();
    if (keys.length !== 2 || keys[0] !== "expiresAt" || keys[1] !== "url") return null;
    const { url, expiresAt } = body;
    return isPlainHttps(url) && isIsoTime(expiresAt) ? Object.freeze({ url, expiresAt }) : null;
  } catch {
    return null;
  }
}

/**
 * Asks the route for the copy's audio URL, never from a cache, with the session cookie and the
 * caller's signal. It never follows a redirect: one would hand the request to another path, whose
 * answer could pass the check. Never throws: a 2xx holding the answer gives ok, any other status
 * gives refused with that status, and everything else gives failed: an id editorAudioPath refuses,
 * which is never asked for, a network error, a redirect, an abort, or a body that isn't JSON or
 * isn't the answer. With limitMs, a request not settled that many milliseconds on, its body
 * included, is aborted on its own signal and gives failed too.
 */
export async function requestEditorAudio(
  assetId: string,
  signal: AbortSignal,
  fetchFn: FetchFn,
  limitMs?: number,
): Promise<EditorAudioResult> {
  const limit = limitMs === undefined ? null : limitTo(limitMs, signal);
  try {
    const response = await fetchFn(editorAudioPath(assetId), {
      method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error", signal: limit?.signal ?? signal,
    });
    if (!response.ok) return { kind: "refused", status: response.status };
    const audio = readEditorAudio(await response.json());
    return audio === null ? FAILED : { kind: "ok", audio };
  } catch {
    return FAILED;
  } finally {
    limit?.release();
  }
}
