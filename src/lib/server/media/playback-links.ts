// What the playback routes hand out and check (plan task 2.9; ARCHITECTURE.md 8.4): the URLs of
// a token's playlists and key, of a lesson's poster and of its caption tracks (task 5.1c), the
// version, edit and caption version values a session carries, the name it lists for a caption
// track (FB-LANGS C4), whether the live video is still the one a token was issued for, and which
// poster key may be signed.
import { createHash } from "node:crypto";
import { postersPrefix } from "@/lib/media/keys";
import type { MediaConfig } from "@/lib/media/types";
import { CAPTION_LABEL_MAX, cleanCaptionLabel, isCaptionLanguage, lessonIdOf, uuidOf } from "./fields";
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
// A caption version as captionVersion writes it: the start of a SHA-256 hex digest, in lowercase.
const CAPTION_VERSION = /^[0-9a-f]{16}$/;
// What a session adds to the name of a machine translation's own caption file (FB-LANGS design 3.8).
const TRANSLATED_MARK = " (translated)";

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
 * A short hash of a caption file's id and the live render's id (task 5.1c): the ?v= of the track's
 * URL. It changes with a new file, another video or another render, so the browser loads the new
 * cues instead of a copy it kept, and it shows neither id. Like the version, it has a fixed form and
 * is not a secret.
 */
export function captionVersion(fileId: string, renderId: string): string {
  const file = uuidOf("fileId", fileId);
  const render = uuidOf("renderId", renderId);
  return createHash("sha256").update(`media-caption:${file}:${render}`, "utf8").digest("hex").slice(0, 16);
}

/**
 * The URL of one of the lesson's caption tracks, with the trailing slash of the app's routes
 * (trailingSlash) and the version as its query, which the caption route ignores.
 */
export function captionPath(lessonId: string, language: string, version: string): string {
  const id = lessonIdOf("lessonId", lessonId);
  if (!isCaptionLanguage(language)) throw new TypeError("language must be a BCP 47 tag in its usual case, such as en, pt-BR or zh-Hans");
  if (typeof version !== "string" || !CAPTION_VERSION.test(version)) {
    throw new TypeError("version must be 16 lowercase hex characters, as captionVersion writes it");
  }
  return `/api/media/lessons/${id}/captions/${language}/?v=${version}`;
}

/**
 * The name a session lists for a caption track (FB-LANGS design 3.8, decision 13): a machine translation's own
 * file (class 1, design 3.2) gains " (translated)" while the whole stays within the 40 characters that
 * media_captions.label and the player count, by code point; any other file, and a name the mark would take
 * past 40, keeps its stored name, so the player never drops the list (playback-session.ts). Built for each
 * session and never stored: the caption editor's save sends the stored name back.
 */
export function captionLabel(label: string, machine: boolean): string {
  if (typeof label !== "string" || cleanCaptionLabel(label) !== label) {
    throw new TypeError(`label must be a caption name as cleanCaptionLabel leaves it: 1 to ${CAPTION_LABEL_MAX} characters`);
  }
  if (typeof machine !== "boolean") throw new TypeError("machine must be true or false");
  const marked = `${label}${TRANSLATED_MARK}`;
  return machine && Array.from(marked).length <= CAPTION_LABEL_MAX ? marked : label;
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
