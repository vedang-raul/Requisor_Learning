// Reads hls.js's error events for the lesson player, and picks the error it shows for a refused
// request, from hls.js or from the playback session (plan task 4.2.6, decision D3). Only fatal
// errors count: until an error is fatal, hls.js is still retrying or switching rendition. Since
// task 4.2.7a, a non-fatal refusal also counts once hls.js has no rendition left (readNonFatalRefusal).
// hls.js's ErrorTypes come in as an argument, so this module never names hls.js
// (tests/unit/player/player-boundary.test.ts).
import type { HlsLibrary } from "./attach-hls";

/** The statuses that refuse the player: signed out (401), a refused token or link (403) and too many tries (429). */
export type HlsRefusalStatus = 401 | 403 | 429;

/**
 * What a fatal hls.js error means for the player. `status` is the failed request's HTTP status: 0
 * when the request got no answer, null when there is none to read. `at` is the start, in seconds,
 * of the fragment the error came with, or null without one, as for a playlist.
 */
export type FatalHlsError =
  | { readonly kind: "refused"; readonly status: HlsRefusalStatus; readonly at: number | null }
  | { readonly kind: "failed"; readonly status: number | null; readonly at: number | null }
  | { readonly kind: "media"; readonly status: null; readonly at: number | null };

/** Which of the mock's error screens the player shows, P4 a to d. */
export type PlayerError = "a" | "b" | "c" | "d";

type Fields = Readonly<Record<string, unknown>>;

// Typed by HlsRefusalStatus, so tsc rejects a status here that the type and isRefusal don't claim.
const REFUSALS: readonly HlsRefusalStatus[] = [401, 403, 429];

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isRefusal = (status: number | null): status is HlsRefusalStatus => REFUSALS.some((refusal) => refusal === status);

/** hls.js puts the failed request's status in response.code, for keys as for playlists and segments. */
function statusOf(data: Fields): number | null {
  const response = data.response;
  const code = isFields(response) ? response.code : undefined;
  return typeof code === "number" && Number.isInteger(code) && code >= 0 ? code : null;
}

/** Segment and key errors come with their fragment; playlist errors come with none. */
function fragmentStart(data: Fields): number | null {
  const frag = data.frag;
  const start = isFields(frag) ? frag.start : undefined;
  return typeof start === "number" && Number.isFinite(start) ? start : null;
}

/**
 * Reads the data of an hls.js ERROR event: null when the error isn't fatal or the data isn't hls.js's.
 * A network error is refused for 401, 403 and 429 and failed for any other status or none. A 0
 * stays failed, since only the player's state knows whether a renewal is due, which D3 needs to
 * treat it like a 403. Any type but network and media is failed with no status: no such error comes
 * from the app's own routes.
 */
export function readHlsError(data: unknown, errorTypes: HlsLibrary["ErrorTypes"]): FatalHlsError | null {
  if (!isFields(data) || data.fatal !== true || typeof data.type !== "string") return null;
  const at = fragmentStart(data);
  if (data.type === errorTypes.MEDIA_ERROR) return { kind: "media", status: null, at };
  if (data.type !== errorTypes.NETWORK_ERROR) return { kind: "failed", status: null, at };
  const status = statusOf(data);
  return isRefusal(status) ? { kind: "refused", status, at } : { kind: "failed", status, at };
}

/**
 * A non-fatal hls.js error the player acts on (task 4.2.7a): refused for 401, 403 and 429, or
 * failed for a 0, which counts only if the renewal is due or the session has expired, and only the
 * caller knows that. `at` is as in FatalHlsError.
 */
export type NonFatalRefusal =
  | { readonly kind: "refused"; readonly status: HlsRefusalStatus; readonly at: number | null }
  | { readonly kind: "failed"; readonly status: 0; readonly at: number | null };

/**
 * Whether hls.js has no rendition left to switch to: the errorAction its error controller left is
 * there, with no nextAutoLevel. ErrorActionFlags says so too, but it is a const enum, which
 * isolatedModules can't read as a value; hls-names.test.ts pins nextAutoLevel instead.
 */
function noRenditionLeft(data: Fields): boolean {
  const action = data.errorAction;
  return isFields(action) && action.nextAutoLevel === undefined;
}

/**
 * Whether hls.js is waiting for the connection: offline, it retries a 0 in place, with no
 * nextAutoLevel though renditions may be left, and marks the error so before the player hears
 * (base-stream-controller.ts:2206-2218, base-playlist-controller.ts:436-442). It carries on by
 * itself when the connection returns, which stopLoad would cancel (D3). hls-names.test.ts pins
 * the value.
 */
const waitsForConnection = (data: Fields): boolean => data.reason === "offline";

/**
 * Reads a non-fatal hls.js ERROR event the player acts on before hls.js turns it fatal (D3, revised
 * 2026-12-03, board D3R): a network error with no rendition left and status 401, 403, 429 or 0.
 * hls.js would retry those for 3 to 30 s first. Anything else is null: while a rendition is left,
 * hls.js's switch can heal a segment missing from one rendition; while it waits for the
 * connection, it carries on by itself; a 5xx or another status gets hls.js's own retries; a load
 * that stopLoad aborted has no status; and a fatal error is readHlsError's.
 */
export function readNonFatalRefusal(data: unknown, errorTypes: HlsLibrary["ErrorTypes"]): NonFatalRefusal | null {
  if (!isFields(data) || data.fatal !== false || data.type !== errorTypes.NETWORK_ERROR) return null;
  if (!noRenditionLeft(data) || waitsForConnection(data)) return null;
  const status = statusOf(data);
  const at = fragmentStart(data);
  if (isRefusal(status)) return { kind: "refused", status, at };
  return status === 0 ? { kind: "failed", status: 0, at } : null;
}

/** The error screen for a status (D3): d for 401, c for 429, b for 503, and a for any other status or none. */
export function errorForStatus(status: number | null): PlayerError {
  if (status === 401) return "d";
  if (status === 429) return "c";
  if (status === 503) return "b";
  return "a";
}
