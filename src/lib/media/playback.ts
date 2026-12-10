import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assetPrefix, isUuid } from "./keys";
import { BUCKET_RULE, isBucketName, PLAYBACK_TTL_SECONDS, S3_CLIENT_RULE, SETTINGS_RULE } from "./rules";
import { bucketOrigin, checkPresignedUrl } from "./s3-client";
import type { MediaConfig } from "./types";

// Presigned GETs from the delivery bucket (ARCHITECTURE.md 8.4): for playback, one render's HLS
// files and posters, each URL lasting no longer than the playback token that asked for it; and for
// the editor's audio route alone, a render's M4A extract (presignAudioGet, the pauses wave). The M4A
// is not encrypted, so learners never get it, and the app serves captions itself.

// The MEDIA_PLAYBACK_URL_TTL_SECONDS range of config.ts, from rules.ts, so a hand-made settings
// object is held to it too.
const { min: TTL_MIN, max: TTL_MAX } = PLAYBACK_TTL_SECONDS;
// S3 keys are at most 1,024 bytes.
const MAX_KEY_LENGTH = 1024;
// Players must not cache a segment past its URL: it stays private to the viewer and is never stored.
const NO_STORE = "private, no-store";

// The asset id follows "assets/" right after the key prefix, which is "" or one folder.
const ASSET_ID = /^(?:[^/]*\/)?assets\/([^/]+)\//;
// The rest of the key: one file name in a render's hls/ or posters/ folder, which MediaConvert
// writes flat. The render's id is captured for its own check.
const PLAYBACK_PATH = /^renders\/([^/]+)\/(?:hls|posters)\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const KEY_RULE =
  "key must be one file in a render's hls/ or posters/ folder under the settings' <keyPrefix>assets/<assetId>/renders/<renderId>/, named with letters, digits, dots, underscores and hyphens";
// Or, for presignAudioGet alone, exactly the render's M4A extract as lecture-v1 names it, and no
// other file of its audio/ folder. The render's id is captured for its own check.
const AUDIO_PATH = /^renders\/([^/]+)\/audio\/audio\.m4a$/;
const AUDIO_KEY_RULE =
  "key must be a render's M4A extract, audio/audio.m4a, under the settings' <keyPrefix>assets/<assetId>/renders/<renderId>/";
// The extract's type, named in the URL so the browser reads it as audio whatever the object stored.
const AUDIO_TYPE = "audio/mp4";

type Fields = Readonly<Record<string, unknown>>;
type PlaybackSettings = { readonly bucket: string; readonly ttl: number };

/** What a signer may sign: the files its keys may name, the rule its refusal words, and how S3 must answer. */
type SignedFile = {
  readonly path: RegExp;
  readonly rule: string;
  readonly response: { readonly ResponseCacheControl: string; readonly ResponseContentType?: string };
};

const PLAYBACK_FILE: SignedFile = Object.freeze({
  path: PLAYBACK_PATH, rule: KEY_RULE, response: Object.freeze({ ResponseCacheControl: NO_STORE }),
});
const AUDIO_FILE: SignedFile = Object.freeze({
  path: AUDIO_PATH, rule: AUDIO_KEY_RULE, response: Object.freeze({ ResponseCacheControl: NO_STORE, ResponseContentType: AUDIO_TYPE }),
});

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

// Typed as the settings, but checked as if from plain JavaScript: a hand-made object may lack fields.
function settingsOf(cfg: MediaConfig): PlaybackSettings {
  if (!isObject(cfg)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const { deliveryBucket, playbackUrlTtlSeconds } = cfg;
  if (!isBucketName(deliveryBucket)) throw new TypeError(`deliveryBucket ${BUCKET_RULE}`);
  if (!isWhole(playbackUrlTtlSeconds, TTL_MIN, TTL_MAX)) {
    throw new TypeError(`playbackUrlTtlSeconds must be a whole number of seconds from ${TTL_MIN} to ${TTL_MAX}`);
  }
  // Checks the Region before anything is signed.
  bucketOrigin(cfg, deliveryBucket);
  return { bucket: deliveryBucket, ttl: playbackUrlTtlSeconds };
}

// Only one file that the path pattern takes, inside one asset's folder under the settings' prefix. A
// browser would request a dot segment normalized, not as signed, so dots in a row are refused even
// inside a name.
function checkedKey(cfg: MediaConfig, key: unknown, path: RegExp, rule: string): string {
  const text = typeof key === "string" && key.length <= MAX_KEY_LENGTH ? key : "";
  const assetId = ASSET_ID.exec(text)?.[1];
  if (!isUuid(assetId)) throw new TypeError(rule);
  // keys.ts rebuilds the asset's folder from the settings, which also holds keyPrefix to its rule.
  const folder = assetPrefix(cfg, assetId);
  const rest = text.slice(folder.length);
  const renderId = path.exec(rest)?.[1];
  if (!text.startsWith(folder) || !isUuid(renderId) || rest.includes("..")) throw new TypeError(rule);
  return text;
}

// Both signers' steps, in this order: the settings, the client, the key, then the expiry.
async function presignFile(cfg: MediaConfig, s3: S3Client, key: string, expiresInSeconds: number, file: SignedFile): Promise<string> {
  const { bucket, ttl } = settingsOf(cfg);
  if (!(s3 instanceof S3Client)) throw new TypeError(`s3 ${S3_CLIENT_RULE}`);
  const Key = checkedKey(cfg, key, file.path, file.rule);
  if (!isWhole(expiresInSeconds, 1, ttl)) {
    throw new TypeError("expiresInSeconds must be a whole number of seconds from 1 to the settings' playbackUrlTtlSeconds");
  }
  const command = new GetObjectCommand({ Bucket: bucket, Key, ...file.response });
  // The presigner writes the expiry as given, so it must already be whole seconds.
  const url = await getSignedUrl(s3, command, { expiresIn: expiresInSeconds });
  return checkPresignedUrl(cfg, bucket, url);
}

/**
 * A presigned GetObject URL for one file of a render's hls/ or posters/ folder in the delivery
 * bucket, lasting expiresInSeconds: a whole number from 1 to the settings' TTL, best from
 * presignExpiry. The client must come from createS3Client: the URL must have the bucket's own
 * host and no checksum parameter.
 */
export async function presignGet(cfg: MediaConfig, s3: S3Client, key: string, expiresInSeconds: number): Promise<string> {
  return presignFile(cfg, s3, key, expiresInSeconds, PLAYBACK_FILE);
}

/**
 * A presigned GetObject URL for a render's M4A extract in the delivery bucket, with presignGet's
 * rules for the settings, the client and the expiry. It is SEC-3's one exception, for the editor's
 * audio route alone, whose gates admit only those who may edit the video: the extract is not
 * encrypted, so no learner's path may call this. The key must be exactly the render's
 * audio/audio.m4a under the settings' prefix, as lectureV1Outputs names it, and S3 answers it
 * private, no-store and as audio/mp4.
 */
export async function presignAudioGet(cfg: MediaConfig, s3: S3Client, key: string, expiresInSeconds: number): Promise<string> {
  return presignFile(cfg, s3, key, expiresInSeconds, AUDIO_FILE);
}

const isTime = (value: unknown): value is number => isWhole(value, 0, Number.MAX_SAFE_INTEGER);

/**
 * How long a playback URL may last: ttlSeconds, or the whole seconds left on the playback token
 * when fewer. Pure: it reads only its arguments. Throws RangeError when under a second is left,
 * so the caller can tell an ended token from a bad argument (a TypeError).
 */
export function presignExpiry(nowMs: number, tokenExpiresAtMs: number, ttlSeconds: number): number {
  if (!isTime(nowMs)) throw new TypeError("nowMs must be a whole, non-negative number of milliseconds");
  if (!isTime(tokenExpiresAtMs)) throw new TypeError("tokenExpiresAtMs must be a whole, non-negative number of milliseconds");
  if (!isWhole(ttlSeconds, 1, TTL_MAX)) throw new TypeError(`ttlSeconds must be a whole number of seconds from 1 to ${TTL_MAX}`);
  const secondsLeft = Math.floor((tokenExpiresAtMs - nowMs) / 1000);
  if (secondsLeft < 1) throw new RangeError("tokenExpiresAtMs must be at least one second after nowMs");
  return Math.min(ttlSeconds, secondsLeft);
}
