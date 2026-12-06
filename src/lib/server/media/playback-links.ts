// What the playback routes hand out and check (plan task 2.9; ARCHITECTURE.md 8.4): the URLs of
// a token's playlists and key and of a lesson's poster, the version and edit values a session
// carries, whether the live video is still the one a token was issued for, and which poster key
// may be signed.
import { createHash } from "node:crypto";
import { postersPrefix } from "@/lib/media/keys";
import type { MediaConfig } from "@/lib/media/types";
import { lessonIdOf, uuidOf } from "./fields";
import type { LiveMedia } from "./lesson-media";
import type { PlaybackClaims } from "./playback-token";

/** The name the player asks for first: the master playlist, which ingest stores apart from the others. */
export const MASTER_PLAYLIST = "master.m3u8";

const PLAY_ROOT = "/api/media/play/";
// A token as playback-token.ts writes it: base64url, a dot, base64url. Checked here because it
// goes into URLs and into playlists; the routes only put in tokens that passed verification.
const TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 1024;
// One file name, as MediaConvert writes into a single folder (playlist-syntax.ts's FILE_NAME).
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null;

function checkToken(token: unknown): asserts token is string {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH || !TOKEN.test(token)) {
    throw new TypeError("token must be a playback token");
  }
}

/** Whether the name could be one of a render's playlists: one file name ending in .m3u8. */
export const isPlaylistName = (name: unknown): name is string =>
  typeof name === "string" && FILE_NAME.test(name) && name.endsWith(".m3u8");

/** The URL of one of the token's playlists. */
export function playlistPath(token: string, name: string): string {
  checkToken(token);
  if (!isPlaylistName(name)) throw new TypeError("name must be a playlist's file name");
  return `${PLAY_ROOT}${token}/${name}`;
}

/** The URL of the token's content key, with the trailing slash of the app's routes (trailingSlash). */
export function keyPath(token: string): string {
  checkToken(token);
  return `${PLAY_ROOT}${token}/key/`;
}

/** The URL of the lesson's poster route. */
export function posterPath(lessonId: string): string {
  return `/api/media/lessons/${lessonIdOf("lessonId", lessonId)}/poster/`;
}

/**
 * A short hash of the live asset's id: it changes when another video goes live, and not when an
 * edit completes, which makes a new render of the same asset (D14). It has a fixed form and is
 * not a secret: the token in the session's src carries the asset id in readable claims.
 */
export function mediaVersion(assetId: string): string {
  const id = uuidOf("assetId", assetId);
  return createHash("sha256").update(`media-version:${id}`, "utf8").digest("hex").slice(0, 16);
}

/**
 * A short hash of the live render's id (E1, decision 24): it changes whenever another render goes
 * live, an edit's included, and stays across a renewed session, so the player can tell an edit
 * from a renewal. Like the version, it has a fixed form and is not a secret: the token in the
 * session's src carries the render id in readable claims.
 */
export function mediaEdit(renderId: string): string {
  const id = uuidOf("renderId", renderId);
  return createHash("sha256").update(`media-edit:${id}`, "utf8").digest("hex").slice(0, 16);
}

/**
 * Whether the lesson's live video is still the one the token was issued for: the same asset and
 * the same render. A detached or replaced video, or an edit's new render, ends the token's use.
 */
export function servesGrant(live: LiveMedia | null, claims: PlaybackClaims): live is LiveMedia {
  if (live !== null && !isObject(live)) throw new TypeError("live must be the lesson's live media or null");
  if (!isObject(claims)) throw new TypeError("claims must be a playback token's claims");
  return live !== null && live.assetId === claims.assetId && live.renderId === claims.renderId;
}

/**
 * The live render's poster key when it is one file in that render's posters/ folder, or null.
 * The session offers a poster, and the poster route signs one, only when this gives a key.
 */
export function servedPosterKey(cfg: MediaConfig, live: LiveMedia): string | null {
  if (!isObject(live)) throw new TypeError("live must be the lesson's live media");
  const { posterKey } = live;
  if (posterKey === null) return null;
  const folder = postersPrefix(cfg, live.assetId, live.renderId);
  const name = posterKey.startsWith(folder) ? posterKey.slice(folder.length) : "";
  return FILE_NAME.test(name) && !name.includes("..") ? posterKey : null;
}
