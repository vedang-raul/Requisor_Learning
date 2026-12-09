import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { bytesOf, type DeliveryText, DeliveryTextError, deliveryBucketOf, isNamed, senderOf, utf8Of } from "./delivery";
import { captionKey } from "./keys";
import { MIB } from "./rules";
import type { S3Sender } from "./s3-client";
import type { MediaConfig } from "./types";

// A video's caption files in the delivery bucket (plan task 5.1, ARCHITECTURE.md 7.1): cleaned
// WebVTT under captionKey, one object per saved file. The app reads a file and serves it itself,
// never through a presigned URL. Every save gets a new file id, so an object is written once and
// never changed, and the route deletes the one a save replaced after the database commit. The
// bucket's default SSE-KMS encrypts each file, and AWS_SETUP.md forbids a bucket policy that
// requires the encryption header, so the put sends none. Automatic captions' Transcribe jobs write
// into their own folder (transcribe.ts); the app saves a cleaned copy here like any other file.

/** How a caption file is stored: WebVTT, in UTF-8. */
const VTT_TYPE = "text/vtt; charset=utf-8";
// One byte past 1 MiB, as delivery.ts's ranged read asks, so a reply that fills the range shows a
// file longer than the 1 MiB the put allows.
const CAPTION_RANGE = `bytes=0-${MIB}`;
// The WebVTT signature a browser checks before it reads a cue: WEBVTT alone, or then a space, a
// tab or a line break. Text such as "WEBVTTX" is no WebVTT file, and no track would load it.
const VTT_SIGNATURE = /^WEBVTT(?:[ \t\r\n]|$)/;
const VTT_RULE = "vtt must be WebVTT text, starting with a WEBVTT line";
const MISSING: DeliveryText = Object.freeze({ kind: "missing" });

// The text to put: WebVTT of 1 byte to 1 MiB, counted in UTF-8 bytes, as S3 stores them.
function checkedVtt(vtt: unknown): string {
  if (typeof vtt !== "string") throw new TypeError(VTT_RULE);
  const bytes = new TextEncoder().encode(vtt).byteLength;
  if (bytes === 0 || bytes > MIB) throw new RangeError("vtt must be 1 byte to 1 MiB of UTF-8");
  if (!VTT_SIGNATURE.test(vtt)) throw new TypeError(VTT_RULE);
  return vtt;
}

/**
 * Puts a caption file's WebVTT at captionKey in the delivery bucket, as text/vtt: one PutObject
 * with no encryption or checksum field, since the bucket's default encryption applies. Throws a
 * TypeError for text that doesn't start with a WEBVTT line and a RangeError for empty text or more
 * than 1 MiB, before anything is sent. S3's errors are the caller's.
 */
export async function putCaptionFile(cfg: MediaConfig, s3: S3Sender, assetId: string, fileId: string, vtt: string): Promise<void> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Key = captionKey(cfg, assetId, fileId);
  const Body = checkedVtt(vtt);
  await sender.send(new PutObjectCommand({ Bucket, Key, Body, ContentType: VTT_TYPE }));
}

/**
 * Reads a caption file as text with one ranged GetObject on the delivery bucket, as
 * readDeliveryText reads a playlist; missing when no object is at the key. Throws
 * DeliveryTextError for a file over 1 MiB, bytes that are not UTF-8 and no text at all (empty: an
 * empty object, or a byte order mark alone), and S3ReplyError for a reply it cannot use. Any other
 * S3 error is the caller's.
 */
export async function readCaptionFile(cfg: MediaConfig, s3: S3Sender, assetId: string, fileId: string): Promise<DeliveryText> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Key = captionKey(cfg, assetId, fileId);
  let reply: unknown;
  try {
    reply = await sender.send(new GetObjectCommand({ Bucket, Key, Range: CAPTION_RANGE }));
  } catch (error) {
    if (isNamed(error, "NoSuchKey")) return MISSING;
    // S3 answers a ranged GET of a 0-byte object with 416 InvalidRange: that is no text.
    if (isNamed(error, "InvalidRange")) throw new DeliveryTextError("empty");
    throw error;
  }
  const text = utf8Of(await bytesOf(reply));
  if (text === "") throw new DeliveryTextError("empty");
  return Object.freeze({ kind: "text", text });
}

/**
 * Deletes a caption file with one DeleteObject on the delivery bucket. S3 answers a key that holds
 * nothing with success too, so a repeated delete does no harm. S3's errors are the caller's.
 */
export async function deleteCaptionFile(cfg: MediaConfig, s3: S3Sender, assetId: string, fileId: string): Promise<void> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Key = captionKey(cfg, assetId, fileId);
  await sender.send(new DeleteObjectCommand({ Bucket, Key }));
}
