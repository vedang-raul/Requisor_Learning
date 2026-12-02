import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { isContainer, isUuid, originalKey } from "./keys";
import {
  bareEtagOrNull,
  checkParts,
  type PartRecord,
  type PartsCheck,
  partsCanTotal,
  type PartsProblem,
  type PlannedPart,
  readPlannedParts,
  readStoredParts,
  readUploadRules,
  readUploadSize,
  S3_MAX_PARTS,
  type StoredPart,
  type UploadRules,
} from "./parts";
import { BUCKET_RULE, isBucketName, KMS_KEY_RULE, kmsKeyRegion, S3_CLIENT_RULE, SETTINGS_RULE } from "./rules";
import { checkPresignedUrl, type S3Sender, S3ReplyError } from "./s3-client";
import { type DetectedContainer, detectContainer } from "./sniff";
import type { Container, MediaConfig } from "./types";

// Multipart uploads of originals (ARCHITECTURE.md 8.1). The server creates, checks and
// completes each upload; the browser only PUTs parts to the URLs signed here. The part-list
// rules live in parts.ts and are exported here too, so this module has all of plan task 1.8.
export { bareEtag, checkOpenParts, checkParts, maxParts, PART_SIZE, partPlan, uploadRules } from "./parts";
export type { PartRecord, PartsCheck, PartsProblem, PlannedPart, StoredPart, UploadRules } from "./parts";

/** An open multipart upload: the original's key and S3's id for the upload. */
export type UploadRef = { readonly key: string; readonly uploadId: string };

/** A presigned UploadPart URL for one part, signed for exactly that part's size in bytes. */
export type SignedPart = { readonly partNumber: number; readonly size: number; readonly url: string };

// A record, so the compiler insists that every PartsProblem is listed.
const PROBLEMS: Readonly<Record<PartsProblem, true>> = {
  gap: true,
  part_too_large: true,
  part_too_small: true,
  too_many_parts: true,
  over_size_cap: true,
  etag_mismatch: true,
  missing_part: true,
  size_mismatch: true,
};

const SIZE_MISMATCH: PartsCheck = Object.freeze({ ok: false, reason: "size_mismatch" });

function abortFailedMessage(reason: unknown): string {
  if (typeof reason !== "string" || !Object.hasOwn(PROBLEMS, reason)) throw new TypeError("reason must be one of the PartsProblem names");
  return `the part check refused the upload (${reason}), and the abort that should end it failed`;
}

/**
 * Thrown by completeUpload when it refused the parts and the abort after that failed. It keeps
 * the reason, so the caller can still reject the asset; S3's lifecycle rule ends the upload
 * after 3 days if no later abort does. The cause is the abort's error: log it by name only,
 * because S3's message can name the bucket.
 */
export class UploadAbortError extends Error {
  readonly reason: PartsProblem;

  constructor(reason: PartsProblem, cause: unknown) {
    super(abortFailedMessage(reason), { cause });
    this.name = "UploadAbortError";
    this.reason = reason;
  }
}

const PART_URL_SECONDS = 900;
// ListParts gives at most 1,000 parts a page, so 10,000 parts take 10 pages; one more is slack.
const LIST_PAGE_SIZE = 1000;
const MAX_LIST_PAGES = 11;
const SNIFF_BYTES = 64;

// A record, so the compiler insists that every container is listed.
const CONTENT_TYPES: Readonly<Record<Container, string>> = {
  webm: "video/webm",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
};

// S3's upload ids are long printable tokens; anything else is a broken reply or a bad argument.
const UPLOAD_ID = /^[\x21-\x7e]{1,1024}$/;
const MARKER = /^\d{1,5}$/;
// <prefix>assets/<assetId>/source.<container>; originalKey then rebuilds the key to compare.
const ORIGINAL_TAIL = /assets\/([^/]+)\/source\.([^/]+)$/;

const PART_REPLY = "ListParts reply has a part without a valid number, ETag or size, or out of order";
const RANGE_REPLY = "GetObject reply is not the 64-byte range asked for";

type Fields = Readonly<Record<string, unknown>>;
type Target = { readonly Bucket: string; readonly Key: string; readonly UploadId: string };

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

function bucketOf(cfg: unknown): string {
  if (!isObject(cfg)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const bucket = cfg.originalsBucket;
  if (!isBucketName(bucket)) throw new TypeError(`originalsBucket ${BUCKET_RULE}`);
  return bucket;
}

function senderOf(s3: unknown): S3Sender {
  if (!isObject(s3) || typeof s3.send !== "function") throw new TypeError("s3 must be an S3 client with a send method");
  return s3 as unknown as S3Sender;
}

// Only an original's key under the settings' prefix: originalKey rebuilds it from its parts.
function originalKeyOf(cfg: MediaConfig, value: unknown, field: string): string {
  const [, assetId, container] = (typeof value === "string" ? ORIGINAL_TAIL.exec(value) : null) ?? [];
  const valid = isUuid(assetId) && isContainer(container) && originalKey(cfg, assetId, container) === value;
  if (!valid) throw new TypeError(`${field} must be an original's key under the settings' keyPrefix`);
  return value as string;
}

function uploadOf(cfg: MediaConfig, value: unknown): UploadRef {
  if (!isObject(value)) throw new TypeError("upload must be an object");
  const key = originalKeyOf(cfg, value.key, "upload.key");
  const { uploadId } = value;
  if (typeof uploadId !== "string" || !UPLOAD_ID.test(uploadId)) {
    throw new TypeError("upload.uploadId must be 1 to 1024 printable characters");
  }
  return { key, uploadId };
}

function targetOf(cfg: MediaConfig, s3: unknown, upload: unknown): { readonly sender: S3Sender; readonly target: Target } {
  const Bucket = bucketOf(cfg);
  const sender = senderOf(s3);
  const { key, uploadId } = uploadOf(cfg, upload);
  return { sender, target: { Bucket, Key: key, UploadId: uploadId } };
}

// The MEDIA_KMS_KEY_ARN rule of config.ts, from rules.ts, so a hand-made settings object is held to
// it too: a key/ ARN in the settings' Region. S3 would also take an alias, which can be moved to
// another key. No Region is never a match, even when the settings name none.
function kmsKeyOf(cfg: MediaConfig): string {
  const arn: unknown = cfg.kmsKeyArn;
  const region = kmsKeyRegion(arn);
  if (typeof arn !== "string" || region === undefined || region !== cfg.region) throw new TypeError(`kmsKeyArn ${KMS_KEY_RULE}`);
  return arn;
}

/** Starts an original's multipart upload: the server's key, Intelligent-Tiering, SSE-KMS with the bucket key. */
export async function createUpload(cfg: MediaConfig, s3: S3Sender, assetId: string, container: Container): Promise<UploadRef> {
  const Bucket = bucketOf(cfg);
  const sender = senderOf(s3);
  const Key = originalKey(cfg, assetId, container);
  const SSEKMSKeyId = kmsKeyOf(cfg);
  const reply: unknown = await sender.send(new CreateMultipartUploadCommand({
    Bucket,
    Key,
    ContentType: CONTENT_TYPES[container],
    StorageClass: "INTELLIGENT_TIERING",
    ServerSideEncryption: "aws:kms",
    SSEKMSKeyId,
    BucketKeyEnabled: true,
  }));
  const uploadId = isObject(reply) ? reply.UploadId : undefined;
  if (typeof uploadId !== "string" || !UPLOAD_ID.test(uploadId)) {
    throw new S3ReplyError("CreateMultipartUpload reply has no valid UploadId");
  }
  return Object.freeze({ key: Key, uploadId });
}

/**
 * Presigns UploadPart URLs for 1 to 8 parts, each valid for 900 seconds and signed for its
 * part's size (K5e): Content-Length is a signed header, so S3 refuses a body of any other
 * length, and the browser sends the length itself. partPlan gives the sizes. The client must
 * come from createS3Client: each URL must have the bucket's own host and no checksum parameter.
 */
export async function signPartUrls(
  cfg: MediaConfig,
  s3: S3Client,
  upload: UploadRef,
  parts: readonly PlannedPart[],
  rules: UploadRules,
): Promise<readonly SignedPart[]> {
  const Bucket = bucketOf(cfg);
  if (!(s3 instanceof S3Client)) throw new TypeError(`s3 ${S3_CLIENT_RULE}`);
  const { key: Key, uploadId: UploadId } = uploadOf(cfg, upload);
  const planned = readPlannedParts(parts, rules);
  const signed = await Promise.all(planned.map(async ({ partNumber, size }) => {
    const command = new UploadPartCommand({ Bucket, Key, UploadId, PartNumber: partNumber, ContentLength: size });
    const url = await getSignedUrl(s3, command, { expiresIn: PART_URL_SECONDS });
    return Object.freeze({ partNumber, size, url: checkPresignedUrl(cfg, Bucket, url) });
  }));
  return Object.freeze(signed);
}

// One ListParts page. Part numbers must rise past `after`, and a truncated page must carry a
// marker past `marker`, so every request moves on.
function pageOf(reply: unknown, after: number, marker: number): { readonly parts: readonly PartRecord[]; readonly next?: string } {
  const raw: unknown = isObject(reply) ? reply.Parts : null;
  if (!isObject(reply) || !(raw === undefined || Array.isArray(raw))) throw new S3ReplyError("ListParts reply has no part list");
  const parts = (raw ?? []).map((item: unknown) => {
    const part = isObject(item) ? item : {};
    const etag = bareEtagOrNull(part.ETag);
    if (!isWhole(part.PartNumber, 1, S3_MAX_PARTS) || !isWhole(part.Size, 0, Number.MAX_SAFE_INTEGER) || etag === null) {
      throw new S3ReplyError(PART_REPLY);
    }
    return Object.freeze({ partNumber: part.PartNumber, etag, size: part.Size });
  });
  if (parts.some((part, i) => part.partNumber <= (i === 0 ? after : parts[i - 1].partNumber))) throw new S3ReplyError(PART_REPLY);
  if (reply.IsTruncated === undefined || reply.IsTruncated === false) return { parts };
  const next = reply.NextPartNumberMarker;
  if (reply.IsTruncated !== true || typeof next !== "string" || !MARKER.test(next) || Number(next) <= marker || Number(next) > S3_MAX_PARTS) {
    throw new S3ReplyError("ListParts reply is truncated without a next part number marker that moves on");
  }
  return { parts, next };
}

/** Every part S3 holds for the upload, following PartNumberMarker until the list is complete. */
export async function listParts(cfg: MediaConfig, s3: S3Sender, upload: UploadRef): Promise<readonly PartRecord[]> {
  const { sender, target } = targetOf(cfg, s3, upload);
  let listed: readonly PartRecord[] = [];
  let marker: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const input = { ...target, MaxParts: LIST_PAGE_SIZE, ...(marker === undefined ? {} : { PartNumberMarker: marker }) };
    const reply: unknown = await sender.send(new ListPartsCommand(input));
    const after = listed.length === 0 ? 0 : listed[listed.length - 1].partNumber;
    const { parts, next } = pageOf(reply, after, Number(marker ?? "0"));
    listed = [...listed, ...parts];
    if (next === undefined) return Object.freeze(listed);
    marker = next;
  }
  throw new S3ReplyError("ListParts did not finish within 11 pages");
}

// S3's answer for an upload id it no longer holds: aborted, completed, or never created.
const isNoSuchUpload = (error: unknown): boolean => isObject(error) && error.name === "NoSuchUpload";

/** Aborts the upload, so S3 drops its parts. An upload S3 no longer holds counts as aborted (C9). */
export async function abortUpload(cfg: MediaConfig, s3: S3Sender, upload: UploadRef): Promise<void> {
  const { sender, target } = targetOf(cfg, s3, upload);
  try {
    await sender.send(new AbortMultipartUploadCommand(target));
  } catch (error) {
    if (!isNoSuchUpload(error)) throw error;
  }
}

// Aborts an upload whose parts were refused. A failed abort must not hide why they were refused.
async function abortRefused(cfg: MediaConfig, sender: S3Sender, upload: UploadRef, reason: PartsProblem): Promise<void> {
  try {
    await abortUpload(cfg, sender, upload);
  } catch (error) {
    throw new UploadAbortError(reason, error);
  }
}

// S3's answer for no object: 404, or 403 where s3:ListBucket doesn't reach the key. A HEAD reply has no body, so the status decides.
const isMissingAnswer = (error: unknown): boolean => {
  if (!isObject(error)) return false;
  if (error.name === "NotFound" || error.name === "NoSuchKey") return true;
  const status = isObject(error.$metadata) ? error.$metadata.httpStatusCode : undefined;
  return status === 403 || status === 404;
};

// HeadObject on the key: the object's size when its multipart ETag ends in -<stored part count>,
// else null, as for no object. Throttling, 5xx, timeouts and network errors are thrown: S3 may hold it.
async function completedSize(sender: S3Sender, target: Target, partCount: number): Promise<number | null> {
  const reply: unknown = await sender.send(new HeadObjectCommand({ Bucket: target.Bucket, Key: target.Key })).catch((error: unknown) => {
    if (isMissingAnswer(error)) return null;
    throw error;
  });
  const fields = isObject(reply) ? reply : {};
  const etag = bareEtagOrNull(fields.ETag);
  const size = fields.ContentLength;
  return etag !== null && etag.endsWith(`-${partCount}`) && isWhole(size, 0, Number.MAX_SAFE_INTEGER) ? size : null;
}

// Completes with the stored parts. The SDK retries a Complete whose reply was lost, and S3 can
// answer that retry NoSuchUpload although it did complete the upload; HeadObject then decides,
// and only the expected size counts.
async function sendComplete(sender: S3Sender, target: Target, own: readonly StoredPart[], expectedBytes: number): Promise<void> {
  const Parts = own.map((part) => ({ PartNumber: part.partNumber, ETag: `"${part.etag}"` }));
  try {
    await sender.send(new CompleteMultipartUploadCommand({ ...target, MultipartUpload: { Parts } }));
  } catch (error) {
    if (!isNoSuchUpload(error) || (await completedSize(sender, target, own.length)) !== expectedBytes) throw error;
  }
}

// ListParts answers NoSuchUpload once the upload is completed or aborted. An earlier call whose
// reply never arrived may have completed it, so HeadObject decides: exactly the expected size, and
// one the stored parts can add up to under the rules. The app writes an original's key only with
// a Complete sent after a passing check, so that object passed one.
async function completedBefore(
  sender: S3Sender,
  target: Target,
  own: readonly StoredPart[],
  limits: UploadRules,
  expectedBytes: number,
  error: unknown,
): Promise<PartsCheck> {
  const size = isNoSuchUpload(error) ? await completedSize(sender, target, own.length) : null;
  if (size !== expectedBytes || !partsCanTotal(size, own.length, limits)) throw error;
  return Object.freeze({ ok: true, totalBytes: size });
}

/**
 * Completes the upload with the server's stored parts, sorted, once ListParts agrees with them,
 * every limit holds, and they add up to expectedBytes, the size the upload was planned for (C7).
 * AWS advises against building the Complete request from ListParts, so ListParts is only the
 * check. On any violation, size_mismatch for a wrong total, it aborts the upload and returns the
 * reason; when that abort fails, it throws an UploadAbortError that keeps the reason. A NoSuchUpload
 * may mean a completed upload: HeadObject decides on the part count and exactly expectedBytes (and,
 * after ListParts, a size the parts can make), and throws its own error unless S3 finds no object.
 */
export async function completeUpload(
  cfg: MediaConfig,
  s3: S3Sender,
  upload: UploadRef,
  stored: readonly StoredPart[],
  rules: UploadRules,
  expectedBytes: number,
): Promise<PartsCheck> {
  const { sender, target } = targetOf(cfg, s3, upload);
  const own = readStoredParts(stored);
  const limits = readUploadRules(rules);
  const expected = readUploadSize(expectedBytes, "expectedBytes", limits);
  let listed: readonly PartRecord[];
  try {
    listed = await listParts(cfg, sender, upload);
  } catch (error) {
    return completedBefore(sender, target, own, limits, expected, error);
  }
  const checked = checkParts(listed, limits, own);
  const check = checked.ok && checked.totalBytes !== expected ? SIZE_MISMATCH : checked;
  if (!check.ok) {
    await abortRefused(cfg, sender, upload, check.reason);
    return check;
  }
  await sendComplete(sender, target, own, expected);
  return check;
}

// The bytes of a ranged GetObject reply. A reply that claims more than the range is closed
// unread, so a whole original is never pulled into memory.
async function rangeBytesOf(reply: unknown): Promise<Uint8Array> {
  const fields = isObject(reply) ? reply : {};
  const body = fields.Body;
  if (!isObject(body) || typeof body.transformToByteArray !== "function") {
    throw new S3ReplyError("GetObject reply has no readable body");
  }
  if (!isWhole(fields.ContentLength, 0, SNIFF_BYTES)) {
    if (typeof body.destroy === "function") body.destroy();
    throw new S3ReplyError(RANGE_REPLY);
  }
  const bytes: unknown = await body.transformToByteArray();
  if (!ArrayBuffer.isView(bytes) || bytes.byteLength > SNIFF_BYTES) throw new S3ReplyError(RANGE_REPLY);
  return bytes as Uint8Array;
}

/**
 * Reads an original's first 64 bytes and names the container family they show (sniff.ts).
 * An empty object, which S3 answers with 416 InvalidRange, shows none.
 */
export async function sniffContainer(cfg: MediaConfig, s3: S3Sender, key: string): Promise<DetectedContainer | null> {
  const Bucket = bucketOf(cfg);
  const sender = senderOf(s3);
  const Key = originalKeyOf(cfg, key, "key");
  let reply: unknown;
  try {
    reply = await sender.send(new GetObjectCommand({ Bucket, Key, Range: `bytes=0-${SNIFF_BYTES - 1}` }));
  } catch (error) {
    if (isObject(error) && error.name === "InvalidRange") return null;
    throw error;
  }
  return detectContainer(await rangeBytesOf(reply));
}

/**
 * Deletes an original, as a rejection after the object exists does (K4b); a part-check rejection
 * aborts instead. No VersionId: the versioned bucket keeps a noncurrent version for 30 days (D15).
 */
export async function deleteOriginal(cfg: MediaConfig, s3: S3Sender, key: string): Promise<void> {
  const Bucket = bucketOf(cfg);
  const sender = senderOf(s3);
  const Key = originalKeyOf(cfg, key, "key");
  await sender.send(new DeleteObjectCommand({ Bucket, Key }));
}
