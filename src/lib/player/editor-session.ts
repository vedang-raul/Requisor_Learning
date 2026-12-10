// Asks for a video's editing session and checks the answer (plan task E2c). The route,
// GET /api/media/assets/<assetId>/editor/, is this app's own, but its src goes into hls.js, so only
// the exact shapes the route sends get through. Nothing here throws: every way a request can end
// comes back as a result the editor maps to a state. fetch comes in as an argument, so the tests
// need no network. The caller can give a request a time limit, as for the lesson's session. It runs
// in the browser, Safari 15 included (package.json's browserslist): no lookbehind, no regex v flag,
// and none of .at, findLast, toSorted, Object.hasOwn, isWellFormed or structuredClone.
//
// Every rule below but the editor's state is a copy. The player's folder may not load clips.ts or
// keys.ts, which throw built messages (player-imports.test.ts), nor playback-links.ts, which is
// server code, and playback-session.ts exports none of its helpers. So each copy names what it
// copies, and the tests pin each one to the server's own code. KeptSpan and FetchFn come in as types
// only, which load nothing. The editor's state is read by editor-state.ts's own readEditorState,
// which throws nothing, logs nothing and loads only a type (PTa), so it is no copy.
import type { KeptSpan } from "@/lib/media/clips";
import { readEditorState, type EditorState } from "@/lib/media/editor-state";
import type { FetchFn } from "./playback-session";

/** A checked editing session: the seven fields the editor's session route sends. */
export type EditorSession = {
  /** The lowest rendition's playlist of the full-length copy, under a fresh token: a bearer credential, never logged, stored or shown. */
  readonly src: string;
  /** When the token runs out, as toISOString writes it. */
  readonly expiresAt: string;
  /** 16 hex characters that change only when another video goes live. */
  readonly version: string;
  /** 16 hex characters that change whenever another version goes live: kept is then no longer the live version's. */
  readonly edit: string;
  /** The original's length in whole milliseconds. */
  readonly originalMs: number;
  /** The live version's kept parts, in original time; null for a video never edited. */
  readonly kept: readonly KeptSpan[] | null;
  /** The live version's stored editor state, as readEditorState reads it; null when there is none or it is refused. */
  readonly editor: EditorState | null;
};

/** How a session request ended. serverNow is the server's clock in epoch milliseconds, or null. */
export type EditorSessionResult =
  | { readonly kind: "ok"; readonly session: EditorSession; readonly serverNow: number | null }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "failed" };

// keys.ts's UUID: the canonical lowercase form only, so the id stays one path segment.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// playlistPath(token, name) of playback-links.ts with lecture-v1's lowest rendition as the name: a
// token of base64url, a dot and base64url, at most 1,024 characters. The master playlist, which
// learners get, and the other renditions are refused: the editor plays the light copy only.
const SRC = /^\/api\/media\/play\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/master_360p\.m3u8$/;
const MAX_TOKEN_LENGTH = 1024;
// mediaVersion(assetId) and mediaEdit(renderId) of playback-links.ts: the start of a SHA-256 hex
// digest, which Node writes in lowercase.
const HASH = /^[0-9a-f]{16}$/;
// clips.ts's MAX_KEPT_SPANS, MIN_KEPT_SPAN_MS and its 100-hour bound on every time.
const MAX_KEPT_SPANS = 1000;
const MIN_KEPT_SPAN_MS = 200;
const END_LIMIT_MS = 100 * 3600 * 1000;

const FAILED: EditorSessionResult = Object.freeze({ kind: "failed" });

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isSrc = (value: unknown): value is string => {
  const token = typeof value === "string" ? SRC.exec(value)?.[1] : undefined;
  return token !== undefined && token.length <= MAX_TOKEN_LENGTH;
};

// playback-session.ts's copy: only toISOString's form, which the route writes. Date.parse takes
// other forms too, reading a time without a zone as local time and rolling 30 February over.
const isIsoTime = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
};

const isHash = (value: unknown): value is string => typeof value === "string" && HASH.test(value);

const isLength = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) < END_LIMIT_MS;

const isWholeMs = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

// clips.ts's spanOf: an object of exactly startMs and endMs, MIN_KEPT_SPAN_MS or longer and ending
// under 100 hours, as a frozen copy, or null.
function spanOf(value: unknown): KeptSpan | null {
  if (!isFields(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "endMs" || keys[1] !== "startMs") return null;
  const { startMs, endMs } = value;
  if (!isWholeMs(startMs) || !isWholeMs(endMs)) return null;
  return endMs - startMs >= MIN_KEPT_SPAN_MS && endMs < END_LIMIT_MS ? Object.freeze({ startMs, endMs }) : null;
}

/**
 * clips.ts's readKeptSpans, with null for a video never edited: 1 to MAX_KEPT_SPANS spans as spanOf
 * takes them, each starting at or after the previous one's end, as a frozen list of copies. Anything
 * else is undefined, which refuses the whole session: read as never edited, it would open the editor
 * without the live version's cuts, and Make the new version would then undo them unseen. A loop
 * rather than map, so a hole in the list counts.
 */
function keptListOf(value: unknown): readonly KeptSpan[] | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_KEPT_SPANS) return undefined;
  const spans: KeptSpan[] = [];
  for (const item of value) {
    const span = spanOf(item);
    const previous = spans[spans.length - 1];
    if (span === null || (previous !== undefined && span.startMs < previous.endMs)) return undefined;
    spans.push(span);
  }
  return Object.freeze(spans);
}

// playback-session.ts's copy: the server's clock from an IMF-fixdate Date header, or null, since
// Date.parse reads forms with no zone as local time.
const serverNowOf = (headers: Headers): number | null => {
  const text = headers.get("date") ?? "";
  const time = Date.parse(text);
  return Number.isFinite(time) && new Date(time).toUTCString() === text ? time : null;
};

/**
 * The editor's session route's path for the video, with the trailing slash of the app's routes
 * (trailingSlash). Anything but a canonical lowercase UUID is refused with a TypeError, which
 * requestEditorSession turns into failed.
 */
export function editorSessionPath(assetId: string): string {
  if (!UUID.test(assetId)) throw new TypeError("assetId must be a canonical lowercase UUID");
  return `/api/media/assets/${assetId}/editor/`;
}

/**
 * The session in the route's answer, or null when the body isn't one: src the lowest rendition's
 * playlist under /api/media/play/, expiresAt as toISOString writes it, version and edit each 16
 * lowercase hex characters, originalMs whole milliseconds from 1 to under 100 hours, and kept null
 * or exactly a list readKeptSpans takes. editor is readEditorState's answer: the stored state, or
 * null when there is none or the reader refuses it. A refused state never refuses the session,
 * since a reopened editor can fall back to the kept parts. kept and editor come out as frozen
 * copies and the rest as they are. Nothing else in the answer comes out.
 */
export function readEditorSession(body: unknown): EditorSession | null {
  if (!isFields(body)) return null;
  const { src, expiresAt, version, edit, originalMs, kept, editor } = body;
  const checked = keptListOf(kept);
  if (!isSrc(src) || !isIsoTime(expiresAt) || !isHash(version) || !isHash(edit) || !isLength(originalMs) || checked === undefined) {
    return null;
  }
  return { src, expiresAt, version, edit, originalMs, kept: checked, editor: readEditorState(editor) };
}

/** A request's own signal under a time limit, and what undoes the limit once the request settles. */
type Limit = { readonly signal: AbortSignal; readonly release: () => void };

// playback-session.ts's limitTo: a signal of the request's own that aborts when the caller's does,
// at once if it already has, or when limitMs has passed. Built by hand because AbortSignal.any and
// AbortSignal.timeout are newer than Safari 15. release clears the timer and takes the listener off
// the caller's signal, which can outlive the request.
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
 * Asks the route for the video's editing session, never from a cache, with the session cookie and
 * the caller's signal. It never follows a redirect: one would hand the request to another path,
 * whose answer could pass the check. Never throws: a 2xx holding a session gives ok with the
 * server's clock, any other status gives refused with that status, and everything else gives
 * failed: an id editorSessionPath refuses, which is never asked for, a network error, a redirect, an
 * abort, or a body that isn't JSON or isn't a session. With limitMs, a request not settled that many
 * milliseconds on, its body included, is aborted on its own signal and gives failed too.
 */
export async function requestEditorSession(
  assetId: string,
  signal: AbortSignal,
  fetchFn: FetchFn = fetch,
  limitMs?: number,
): Promise<EditorSessionResult> {
  const limit = limitMs === undefined ? null : limitTo(limitMs, signal);
  try {
    const response = await fetchFn(editorSessionPath(assetId), {
      method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error", signal: limit?.signal ?? signal,
    });
    if (!response.ok) return { kind: "refused", status: response.status };
    const session = readEditorSession(await response.json());
    return session === null ? FAILED : { kind: "ok", session, serverNow: serverNowOf(response.headers) };
  } catch {
    return FAILED;
  } finally {
    limit?.release();
  }
}
