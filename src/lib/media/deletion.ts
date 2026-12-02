import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { renderPrefix } from "./keys";
import { BUCKET_RULE, isBucketName, SETTINGS_RULE } from "./rules";
import { type S3Sender, S3ReplyError } from "./s3-client";
import type { MediaConfig } from "./types";

// Deletes everything one render wrote to the delivery bucket (plan task 2.5, K4b), as a rejected
// render such as duration_over_cap must. Every key is listed before the first delete, and every
// listed key must sit in the render's own folder, so a broken listing deletes nothing.

/** What deleteRenderObjects removed: the number of objects. */
export type RenderDeletion = { readonly deleted: number };

function deleteFailedMessage(deleted: unknown, failed: unknown): string {
  if (!isWhole(deleted, 0)) throw new TypeError("deleted must be a whole, non-negative number");
  if (!isWhole(failed, 1)) throw new TypeError("failed must be a whole number of 1 or more");
  return `DeleteObjects did not delete ${failed} of the render's objects (${deleted} deleted)`;
}

/**
 * Thrown by deleteRenderObjects when DeleteObjects left keys, after every batch was tried. It
 * carries counts only: S3's per-key errors name keys and can name the bucket. A later call lists
 * what is left and deletes it again.
 */
export class RenderDeleteError extends Error {
  readonly deleted: number;
  readonly failed: number;

  constructor(deleted: number, failed: number) {
    super(deleteFailedMessage(deleted, failed));
    this.name = "RenderDeleteError";
    this.deleted = deleted;
    this.failed = failed;
  }
}

// ListObjectsV2 gives at most 1,000 keys a page and DeleteObjects takes at most 1,000.
const LIST_PAGE_SIZE = 1000;
const DELETE_BATCH_SIZE = 1000;
// A 4-hour lecture writes about 7,200 segments, 8 pages; twice that is the limit.
const MAX_LIST_PAGES = 16;

type Fields = Readonly<Record<string, unknown>>;
type ListPage = { readonly keys: readonly string[]; readonly next?: string };

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;

function isWhole(value: unknown, min: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min;
}

function deliveryBucketOf(cfg: unknown): string {
  if (!isObject(cfg)) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  const bucket = cfg.deliveryBucket;
  if (!isBucketName(bucket)) throw new TypeError(`deliveryBucket ${BUCKET_RULE}`);
  return bucket;
}

function senderOf(s3: unknown): S3Sender {
  if (!isObject(s3) || typeof s3.send !== "function") throw new TypeError("s3 must be an S3 client with a send method");
  return s3 as unknown as S3Sender;
}

// One ListObjectsV2 page. Each key must be text inside the render's folder, with no "..", and a
// truncated page must carry a token for the next.
function listPageOf(reply: unknown, prefix: string): ListPage {
  const contents: unknown = isObject(reply) ? reply.Contents : null;
  if (!isObject(reply) || !(contents === undefined || Array.isArray(contents))) {
    throw new S3ReplyError("ListObjectsV2 reply has no object list");
  }
  const keys = (contents ?? []).map((entry: unknown) => (isObject(entry) ? entry.Key : undefined));
  if (!keys.every((key): key is string => typeof key === "string" && key.startsWith(prefix) && !key.includes(".."))) {
    throw new S3ReplyError("ListObjectsV2 reply names an object outside the render's folder");
  }
  if (reply.IsTruncated === undefined || reply.IsTruncated === false) return { keys };
  const next = reply.NextContinuationToken;
  if (reply.IsTruncated !== true || typeof next !== "string" || next === "") {
    throw new S3ReplyError("ListObjectsV2 reply is truncated without a continuation token");
  }
  return { keys, next };
}

// Every key under the prefix, page by page. A token seen before would loop, so it stops there.
async function listRenderKeys(sender: S3Sender, Bucket: string, Prefix: string): Promise<readonly string[]> {
  let listed: readonly string[] = [];
  let seen: readonly string[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const input = { Bucket, Prefix, MaxKeys: LIST_PAGE_SIZE, ...(token === undefined ? {} : { ContinuationToken: token }) };
    const reply: unknown = await sender.send(new ListObjectsV2Command(input));
    const { keys, next } = listPageOf(reply, Prefix);
    listed = [...listed, ...keys];
    if (next === undefined) return listed;
    if (seen.includes(next)) throw new S3ReplyError("ListObjectsV2 reply repeats an earlier continuation token");
    seen = [...seen, next];
    token = next;
  }
  throw new S3ReplyError(`ListObjectsV2 did not finish within ${MAX_LIST_PAGES} pages`);
}

const batchesOf = (keys: readonly string[]): readonly (readonly string[])[] =>
  Array.from({ length: Math.ceil(keys.length / DELETE_BATCH_SIZE) }, (_, index) =>
    keys.slice(index * DELETE_BATCH_SIZE, (index + 1) * DELETE_BATCH_SIZE));

// In quiet mode DeleteObjects names only the keys it could not delete, with HTTP 200.
function errorCountOf(reply: unknown, batchSize: number): number {
  const errors: unknown = isObject(reply) ? reply.Errors : null;
  if (errors === undefined) return 0;
  if (!Array.isArray(errors) || errors.length > batchSize) throw new S3ReplyError("DeleteObjects reply has no valid error list");
  return errors.length;
}

/**
 * Deletes every object under the render's folder in the delivery bucket: ListObjectsV2 to the
 * end, then quiet DeleteObjects in batches of 1,000. S3 errors are the caller's; keys S3 left
 * throw RenderDeleteError once every batch was tried. Nothing listed means nothing is sent.
 */
export async function deleteRenderObjects(cfg: MediaConfig, s3: S3Sender, assetId: string, renderId: string): Promise<RenderDeletion> {
  const Bucket = deliveryBucketOf(cfg);
  const sender = senderOf(s3);
  const Prefix = renderPrefix(cfg, assetId, renderId);
  const keys = await listRenderKeys(sender, Bucket, Prefix);
  let deleted = 0;
  let failed = 0;
  for (const batch of batchesOf(keys)) {
    const Delete = { Objects: batch.map((Key) => ({ Key })), Quiet: true };
    const errors = errorCountOf(await sender.send(new DeleteObjectsCommand({ Bucket, Delete })), batch.length);
    deleted += batch.length - errors;
    failed += errors;
  }
  if (failed > 0) throw new RenderDeleteError(deleted, failed);
  return Object.freeze({ deleted });
}
