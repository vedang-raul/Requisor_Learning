import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { isUuid, renderPrefix } from "./keys";
import { BUCKET_RULE, isBucketName, MIB, SETTINGS_RULE } from "./rules";
import { type S3Sender, S3ReplyError } from "./s3-client";
import type { MediaConfig } from "./types";

// What ingest reads from a render's folder in the delivery bucket (plan task 2.6): its playlists,
// the poster to store and whether its audio extract exists. Callers pass keys derived from the
// job's own Destinations (lectureV1Outputs; CF-8, K6c), never paths from an event or GetJob, and
// each key is held to the settings' folder for one render before anything is sent. captions.ts
// keeps caption files in the same bucket, so it shares the checks of the settings, the client and
// a ranged reply that are exported here.

/** A playlist's text, or missing when the job never wrote it. */
export type DeliveryText = { readonly kind: "text"; readonly text: string } | { readonly kind: "missing" };

/** Why a delivery object is not playlist text that ingest can read. */
export type DeliveryTextProblem = "too_large" | "not_utf8" | "empty";

// A record, so the compiler insists that every DeliveryTextProblem has a text.
const PROBLEM_TEXTS: Readonly<Record<DeliveryTextProblem, string>> = Object.freeze({
  too_large: "is over 1 MiB",
  not_utf8: "is not UTF-8 text",
  empty: "is empty",
});

function problemMessage(reason: unknown): string {
  if (typeof reason !== "string" || !Object.hasOwn(PROBLEM_TEXTS, reason)) {
    throw new TypeError("reason must be one of the DeliveryTextProblem names");
  }
  return `the delivery object ${PROBLEM_TEXTS[reason as DeliveryTextProblem]}`;
}

/** A delivery object that is not readable playlist text. It holds a reason code, never the key or the bytes. */
export class DeliveryTextError extends Error {
  readonly reason: DeliveryTextProblem;

  constructor(reason: DeliveryTextProblem) {
    super(problemMessage(reason));
    this.name = "DeliveryTextError";
    this.reason = reason;
  }
}

// S3's longest key.
const MAX_KEY_LENGTH = 1024;
// One byte past 1 MiB, so a reply that fills the range shows an object longer than 1 MiB.
const TEXT_RANGE = `bytes=0-${MIB}`;
// A lecture-v1 render captures five frames; ten names cover them with room to spare.
const POSTER_LIST_SIZE = 10;
const MISSING: DeliveryText = Object.freeze({ kind: "missing" });

// <keyPrefix>assets/<assetId>/renders/<renderId>/. The ids are read here and renderPrefix
// rebuilds the folder from the settings, so a key is compared, never trusted.
const RENDER_KEY = /^(?:[^/]*\/)?assets\/([^/]+)\/renders\/([^/]+)\//;
// What may follow the render's folder: one name directly in one of its output folders.
const PLAYLIST_PATH = /^hls\/[A-Za-z0-9][A-Za-z0-9._-]*\.m3u8$/;
const OUTPUT_PATH = /^(?:hls|audio|posters)\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const POSTER_PREFIX_PATH = /^posters\/(?:[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const JPEG_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.jpg$/;

const IN_A_RENDER = "of one render under the settings' keyPrefix";
const PLAYLIST_KEY_RULE = `key must be an .m3u8 playlist directly in the hls/ folder ${IN_A_RENDER}`;
const OUTPUT_KEY_RULE = `key must be a file directly in the hls/, audio/ or posters/ folder ${IN_A_RENDER}`;
const POSTER_PREFIX_RULE = `posterPrefix must be the posters/ folder ${IN_A_RENDER}, alone or with the start of a file name`;

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

// S3's error names arrive as the error's name, the same from the SDK and from a test's fake.
export const isNamed = (error: unknown, ...names: readonly string[]): boolean =>
  isObject(error) && typeof error.name === "string" && names.includes(error.name);

export function deliveryBucketOf(cfg: unknown): string {
  if (!isObject(cfg)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const bucket = cfg.deliveryBucket;
  if (!isBucketName(bucket)) throw new TypeError(`deliveryBucket ${BUCKET_RULE}`);
  return bucket;
}

export function senderOf(s3: unknown): S3Sender {
  if (!isObject(s3) || typeof s3.send !== "function") throw new TypeError("s3 must be an S3 client with a send method");
  return s3 as unknown as S3Sender;
}

// A key in one render's folder, then a path the caller's pattern allows. No key may hold "..":
// S3 stores such a key as written, but anything that later reads it as a path could climb.
function renderKeyOf(cfg: MediaConfig, value: unknown, path: RegExp, rule: string): string {
  const key = typeof value === "string" && value.length <= MAX_KEY_LENGTH ? value : "";
  const [, assetId, renderId] = RENDER_KEY.exec(key) ?? [];
  if (!isUuid(assetId) || !isUuid(renderId)) throw new TypeError(rule);
  const folder = renderPrefix(cfg, assetId, renderId);
  if (!key.startsWith(folder) || !path.test(key.slice(folder.length)) || key.includes("..")) throw new TypeError(rule);
  return key;
}

// The bytes of the ranged GetObject reply. A reply that holds more than 1 MiB is refused unread,
// and its stream closed so it frees its socket, so a long object never comes into memory.
export async function bytesOf(reply: unknown): Promise<Uint8Array> {
  const fields = isObject(reply) ? reply : {};
  const body = fields.Body;
  if (!isObject(body) || typeof body.transformToByteArray !== "function") {
    throw new S3ReplyError("GetObject reply has no readable body");
  }
  const length = fields.ContentLength;
  if (!isWhole(length, 0, MIB)) {
    if (typeof body.destroy === "function") body.destroy();
    if (isWhole(length, 0, Number.MAX_SAFE_INTEGER)) throw new DeliveryTextError("too_large");
    throw new S3ReplyError("GetObject reply has no valid content length");
  }
  const bytes: unknown = await body.transformToByteArray();
  if (!ArrayBuffer.isView(bytes) || bytes.byteLength !== length) {
    throw new S3ReplyError("GetObject reply does not hold the bytes its content length gives");
  }
  return bytes as Uint8Array;
}

// Fatal decoding, so a stray byte is refused rather than replaced. A leading byte order mark is
// dropped, so a mark alone reads as empty.
export function utf8Of(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new DeliveryTextError("not_utf8");
  }
}

// The keys a ListObjectsV2 reply names. An entry without a text key is left out, not trusted.
function listedKeys(reply: unknown): readonly string[] {
  const contents: unknown = isObject(reply) ? reply.Contents : null;
  if (!(contents === undefined || Array.isArray(contents))) throw new S3ReplyError("ListObjectsV2 reply has no object list");
  return (contents ?? []).flatMap((entry: unknown) => (isObject(entry) && typeof entry.Key === "string" ? [entry.Key] : []));
}

/**
 * Reads a playlist the render wrote, as text, with one ranged GetObject on the delivery bucket. A
 * playlist the job never wrote gives missing. Throws DeliveryTextError for an object over 1 MiB,
 * bytes that are not UTF-8, and no text at all (empty: an empty object, or a byte order mark
 * alone), and S3ReplyError for a reply it cannot use. AccessDenied, InternalError and any other S3
 * error are the caller's.
 */
export async function readDeliveryText(cfg: MediaConfig, s3: S3Sender, key: string): Promise<DeliveryText> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Key = renderKeyOf(cfg, key, PLAYLIST_PATH, PLAYLIST_KEY_RULE);
  let reply: unknown;
  try {
    reply = await sender.send(new GetObjectCommand({ Bucket, Key, Range: TEXT_RANGE }));
  } catch (error) {
    if (isNamed(error, "NoSuchKey")) return MISSING;
    // S3 answers a ranged GET of a 0-byte object with 416 InvalidRange: that is empty text (C14, C38).
    if (isNamed(error, "InvalidRange")) throw new DeliveryTextError("empty");
    throw error;
  }
  const text = utf8Of(await bytesOf(reply));
  if (text === "") throw new DeliveryTextError("empty");
  return Object.freeze({ kind: "text", text });
}

/**
 * The poster to store for a render, from the frame captures directly under posterPrefix (the
 * posters folder and the captures' base name, as lectureV1Outputs gives it): the second in name
 * order, because the first is often black; the only one of a video too short for two; null when
 * there is none. One ListObjectsV2 on the delivery bucket.
 */
export async function pickPosterKey(cfg: MediaConfig, s3: S3Sender, posterPrefix: string): Promise<string | null> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Prefix = renderKeyOf(cfg, posterPrefix, POSTER_PREFIX_PATH, POSTER_PREFIX_RULE);
  const folder = Prefix.slice(0, Prefix.lastIndexOf("/") + 1);
  const reply: unknown = await sender.send(new ListObjectsV2Command({ Bucket, Prefix, MaxKeys: POSTER_LIST_SIZE }));
  // The counter is zero-padded, so name order is capture order.
  const frames = listedKeys(reply)
    .filter((key) => key.startsWith(Prefix) && JPEG_NAME.test(key.slice(folder.length)) && !key.includes(".."))
    .sort();
  return frames[1] ?? frames[0] ?? null;
}

/**
 * True when the render wrote the object, by one HeadObject on the delivery bucket; false for S3's
 * not-found answers. Any other S3 error is the caller's. Ingest checks the audio extract with it,
 * which a render may lack and still play.
 */
export async function deliveryObjectExists(cfg: MediaConfig, s3: S3Sender, key: string): Promise<boolean> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Key = renderKeyOf(cfg, key, OUTPUT_PATH, OUTPUT_KEY_RULE);
  try {
    await sender.send(new HeadObjectCommand({ Bucket, Key }));
  } catch (error) {
    // A HeadObject reply has no body, so the SDK names a 404 NotFound; NoSuchKey is GetObject's name.
    if (isNamed(error, "NotFound", "NoSuchKey")) return false;
    throw error;
  }
  return true;
}
