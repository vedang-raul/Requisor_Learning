import { CONTAINER_RULE, isKeyPrefix, KEY_PREFIX_FORM, UUID_RULE } from "./rules";
import type { Container, MediaConfig } from "./types";

// S3 object keys (ARCHITECTURE.md 6.6). A key holds only the configured prefix, checked ids
// and fixed names, never a title or a person's name, so it cannot leak one or climb out of
// its asset's folder.

/** The one setting the key builders read. Callers pass their whole MediaConfig. */
export type KeySettings = Pick<MediaConfig, "keyPrefix">;

// Canonical lowercase form only, as crypto.randomUUID writes it. Ids become path segments,
// so nothing else may get through: no slashes, dots, padding or second spellings of one id.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The MEDIA_KEY_PREFIX rule of config.ts, from rules.ts, so a hand-made settings object is held to it too.
const KEY_PREFIX_RULE = `keyPrefix must be empty, or ${KEY_PREFIX_FORM}`;
// A record, so the compiler insists that every container is listed.
const CONTAINERS: Readonly<Record<Container, true>> = { webm: true, mp4: true, mov: true, mkv: true };

/** True for a canonical lowercase UUID (8-4-4-4-12 hex digits), the only id form keys accept. */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** True for a container an upload may declare: webm, mp4, mov or mkv. */
export function isContainer(value: unknown): value is Container {
  return typeof value === "string" && Object.hasOwn(CONTAINERS, value);
}

// The prefix is "" in production; every other environment has one, such as "dev-name/".
function prefixOf(settings: KeySettings): string {
  if (typeof settings !== "object" || settings === null) throw new TypeError("settings must be an object with a keyPrefix");
  const prefix: unknown = settings.keyPrefix;
  if (prefix === "" || isKeyPrefix(prefix)) return prefix;
  throw new TypeError(KEY_PREFIX_RULE);
}

function checkedId(field: string, value: unknown): string {
  if (!isUuid(value)) throw new TypeError(`${field} ${UUID_RULE}`);
  return value;
}

/** `<prefix>assets/<assetId>/`: everything stored for one asset, in either bucket. */
export function assetPrefix(settings: KeySettings, assetId: string): string {
  return `${prefixOf(settings)}assets/${checkedId("assetId", assetId)}/`;
}

/** `<prefix>assets/<assetId>/source.<container>`: the uploaded original, in the originals bucket. */
export function originalKey(settings: KeySettings, assetId: string, container: Container): string {
  const folder = assetPrefix(settings, assetId);
  if (!isContainer(container)) throw new TypeError(`container ${CONTAINER_RULE}`);
  return `${folder}source.${container}`;
}

/** `<prefix>assets/<assetId>/renders/<renderId>/`: one render's outputs, in the delivery bucket. */
export function renderPrefix(settings: KeySettings, assetId: string, renderId: string): string {
  return `${assetPrefix(settings, assetId)}renders/${checkedId("renderId", renderId)}/`;
}

/** The render's HLS playlists and encrypted segments. */
export function hlsPrefix(settings: KeySettings, assetId: string, renderId: string): string {
  return `${renderPrefix(settings, assetId, renderId)}hls/`;
}

/** The render's M4A extract, read by Transcribe and the editor. */
export function audioPrefix(settings: KeySettings, assetId: string, renderId: string): string {
  return `${renderPrefix(settings, assetId, renderId)}audio/`;
}

/** The render's poster frames. */
export function postersPrefix(settings: KeySettings, assetId: string, renderId: string): string {
  return `${renderPrefix(settings, assetId, renderId)}posters/`;
}

/** `<prefix>assets/<assetId>/captions/<captionId>.vtt`, in the delivery bucket. */
export function captionKey(settings: KeySettings, assetId: string, captionId: string): string {
  return `${assetPrefix(settings, assetId)}captions/${checkedId("captionId", captionId)}.vtt`;
}

/**
 * `<prefix>assets/<assetId>/captions/auto/<jobId>/`: one Transcribe job's raw output, in the
 * delivery bucket, apart from the app's caption files, which sit directly under captions/.
 */
export function captionJobPrefix(settings: KeySettings, assetId: string, jobId: string): string {
  return `${assetPrefix(settings, assetId)}captions/auto/${checkedId("jobId", jobId)}/`;
}
