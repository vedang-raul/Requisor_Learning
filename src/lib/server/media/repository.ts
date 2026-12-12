// The media tables' rows (plan task 2.3): assets, their upload parts and their renders. Each state
// change is one conditional update, UPDATE ... WHERE status = ANY($from) RETURNING (ARCHITECTURE.md
// 7.2): no row back means another instance moved first, and the caller stops. Every function takes
// the shared pool or a caller's transaction client last; none opens a transaction or calls AWS.
import { isContainer, originalKey } from "@/lib/media/keys";
import { bareEtagOrNull, S3_MAX_PARTS, type PartRecord } from "@/lib/media/parts";
import { CONTAINER_RULE, isKeyPrefix, MIB } from "@/lib/media/rules";
import {
  ASSET_TRANSITIONS, INITIAL_ASSET_STATUS, INITIAL_RENDER_STATUS, isAssetStatus, RENDER_TRANSITIONS,
  type AssetTrigger, type JobEventKind,
} from "@/lib/media/state";
import type { AssetStatus, Container, RenderStatus, UploadSource } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import {
  checkClient, checked, cleanFileName, countOf, countOrNull, idOrNull, isoOf, isoOrNull, isUploadSource, jobIdOf,
  positiveOf, textOf, textOrNull, uploadIdOf, uuidOf, uuidOrNull,
} from "./fields";

type Row = Readonly<Record<string, unknown>>;
type Fields = Readonly<Record<string, unknown>>;

/** A media_assets row as the app reads it. */
export type AssetRow = {
  readonly id: string;
  readonly universityId: number | null;
  readonly ownerUserId: number | null;
  readonly kind: "video" | "audio";
  readonly status: AssetStatus;
  readonly sourceKey: string;
  readonly container: Container;
  readonly source: UploadSource;
  readonly fileName: string | null;
  readonly sourceBytes: number | null;
  readonly durationMs: number | null;
  readonly uploadId: string | null;
  readonly currentRenderId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
};

/** A new asset, made right after CreateMultipartUpload returned its upload id. */
export type NewAsset = {
  readonly assetId: string;
  /** The course's university, read under its lock; null for a platform course. */
  readonly universityId: number | null;
  readonly ownerUserId: number;
  /** originalKey(cfg, assetId, container), as CreateMultipartUpload used it. */
  readonly sourceKey: string;
  readonly uploadId: string;
  readonly container: Container;
  readonly source: UploadSource;
  /** As the browser sent it; it is cleaned here. */
  readonly fileName?: string | null;
  /** The declared size, which the status route shows against the uploaded bytes. */
  readonly sizeBytes: number;
};

/** A new render, made before CreateJob, with its content key wrapped for its own id (decision 18). */
export type NewRender = {
  readonly renderId: string;
  readonly assetId: string;
  readonly kind: "transcode" | "edit";
  /** The cut list of an edit render; null for a transcode. */
  readonly edit: Readonly<Record<string, unknown>> | readonly unknown[] | null;
  readonly contentKeyWrapped: Uint8Array;
};

/** A conditional update's result: the new status, or the news that another instance moved first. */
export type Moved<S extends string> =
  | { readonly ok: true; readonly status: S }
  | { readonly ok: false; readonly reason: "lost_the_race" };

/** Why a render failed, as stored in error_code. */
export type RenderErrorCode =
  | "create_job_failed" | "queued_timeout" | "job_error" | "job_canceled" | "duration_over_cap" | "ingest_check_failed";

/** The render failures that have no other writer (state.ts:69, 71 and 72). */
export type RenderFailure = Extract<JobEventKind, "create_job_refused_or_no_id" | "job_error" | "job_canceled">;

// Fixed text only: MediaConvert's ErrorMessage can name buckets, keys and ARNs, so it is never
// stored or shown (K6d). A record, so the compiler insists that every code has its message.
const ERROR_MESSAGES: Readonly<Record<RenderErrorCode, string>> = {
  create_job_failed: "The video couldn't be sent for processing. Try again.",
  queued_timeout: "The video waited too long to be sent for processing. Try again.",
  job_error: "Processing the video failed. Try again.",
  job_canceled: "Processing the video was canceled.",
  // No number: MEDIA_MAX_DURATION_SECONDS sets the cap, so a stored figure could go stale. A first
  // version's asset is rejected along with the render, so the way on is a new upload rather than a
  // retry. An edit, or a trimmed take's full-length copy, over the cap fails alone and its live video
  // stays; no screen shows it this text, and such a copy is never queued again (copy-render.ts).
  duration_over_cap: "The video is longer than the allowed length. Upload a shorter video.",
  ingest_check_failed: "The processed video didn't pass its checks. Try again.",
};

/** The message stored and shown for each render error code. */
export const RENDER_ERROR_MESSAGES: Readonly<Record<RenderErrorCode, string>> = Object.freeze(ERROR_MESSAGES);

// completeRender makes these two moves, because each sets current_render_id with the status.
const RENDER_COMPLETIONS: readonly AssetTrigger[] = ["first_render_complete", "edit_render_completes"];
const FAILURES: readonly JobEventKind[] = ["create_job_refused_or_no_id", "job_error", "job_canceled"];
const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag
const MAX_PART_BYTES = 5 * 1024 * MIB; // S3's largest part
const EDIT_MAX_CHARS = 64 * 1024;

const CREATE_ASSET_SQL = `INSERT INTO media_assets
    (id, university_id, owner_user_id, kind, status, source_key, container, source, file_name, source_bytes, upload_id)
  VALUES ($1, $2, $3, 'video', $4, $5, $6, $7, $8, $9, $10)`;
const RECORD_PARTS_SQL = `INSERT INTO media_upload_parts (asset_id, part_number, etag, size_bytes)
  SELECT $1::uuid, p.part_number, p.etag, p.size_bytes
  FROM unnest($2::int[], $3::text[], $4::bigint[]) AS p (part_number, etag, size_bytes)
  ON CONFLICT (asset_id, part_number) DO UPDATE SET etag = EXCLUDED.etag, size_bytes = EXCLUDED.size_bytes`;
const LIST_PARTS_SQL = "SELECT part_number, etag, size_bytes FROM media_upload_parts WHERE asset_id = $1 ORDER BY part_number";
const MOVE_ASSET_SQL = `UPDATE media_assets SET status = $2, updated_at = NOW()
  WHERE id = $1 AND status = ANY($3::text[]) RETURNING id`;
const INSERT_RENDER_SQL = `INSERT INTO media_renders (id, asset_id, kind, edit, status, content_key_wrapped)
  VALUES ($1, $2, $3, $4::jsonb, $5, $6)`;
// K4d: a job id is adopted only by a render still queued with none, so a late or second CreateJob
// reply can't replace the job a render already follows.
const MARK_SUBMITTED_SQL = `UPDATE media_renders SET status = 'submitted', job_id = $2
  WHERE id = $1 AND status = 'queued' AND job_id IS NULL RETURNING id`;
// The single-flight claim on a render's GetJob or CreateJob check, at most once in 15 seconds (2.6).
const MARK_CHECKED_SQL = `UPDATE media_renders SET checked_at = NOW()
  WHERE id = $1 AND status IN ('queued', 'submitted')
    AND (checked_at IS NULL OR checked_at <= NOW() - INTERVAL '15 seconds')
  RETURNING id`;
const GET_ASSET_SQL = `SELECT id, university_id, owner_user_id, kind, status, source_key, container, source, file_name,
    source_bytes, duration_ms, upload_id, current_render_id, created_at, updated_at, deleted_at
  FROM media_assets WHERE id = $1`;
const MOVE_RENDER_SQL = `UPDATE media_renders SET status = $2, error_code = $3, error_message = $4
  WHERE id = $1 AND status = ANY($5::text[]) RETURNING id`;

const isAssetKind = (value: unknown): value is AssetRow["kind"] => value === "video" || value === "audio";
const isPartNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= S3_MAX_PARTS;
// Own keys only, so names such as "constructor" are never mistaken for entries.
const isKeyOf = <K extends string>(record: Readonly<Record<K, unknown>>, value: unknown): value is K =>
  typeof value === "string" && Object.hasOwn(record, value);
const lostTheRace = { ok: false, reason: "lost_the_race" } as const;

function fieldsOf(value: unknown, field: string): Fields {
  if (typeof value !== "object" || value === null) throw new TypeError(`${field} must be an object`);
  return value as Fields;
}

/** The key must be the asset's original, under "" or a valid key prefix, so it can't name another asset's object. */
function sourceKeyOf(value: unknown, assetId: string, container: Container): string {
  const tail = originalKey({ keyPrefix: "" }, assetId, container);
  const prefix = typeof value === "string" && value.endsWith(tail) ? value.slice(0, value.length - tail.length) : null;
  if (prefix === null || (prefix !== "" && !isKeyPrefix(prefix))) {
    throw new TypeError("sourceKey must be the asset's original key, <prefix>assets/<assetId>/source.<container>");
  }
  return value as string;
}

// A new list on every call, typed mutable only because pg's query takes unknown[].
function checkedAsset(value: unknown): unknown[] {
  const asset = fieldsOf(value, "asset");
  const assetId = uuidOf("assetId", asset.assetId);
  const universityId = idOrNull("universityId", asset.universityId);
  const ownerUserId = positiveOf("ownerUserId", asset.ownerUserId);
  const container = checked("container", asset.container, isContainer, CONTAINER_RULE);
  const source = checked("source", asset.source, isUploadSource, "must be file or recording");
  const sourceKey = sourceKeyOf(asset.sourceKey, assetId, container);
  const uploadId = uploadIdOf("uploadId", asset.uploadId);
  const fileName = cleanFileName(asset.fileName);
  const sizeBytes = positiveOf("sizeBytes", asset.sizeBytes);
  return [assetId, universityId, ownerUserId, INITIAL_ASSET_STATUS, sourceKey, container, source, fileName, sizeBytes, uploadId];
}

/** Runs createAsset's checks with no client, so a caller can refuse bad input before it connects. */
export function checkNewAsset(asset: NewAsset): void {
  checkedAsset(asset);
}

/** Inserts a video asset awaiting its upload (state.ts INITIAL_ASSET_STATUS). */
export async function createAsset(asset: NewAsset, client: QueryClient = db): Promise<void> {
  checkClient(client);
  await client.query(CREATE_ASSET_SQL, checkedAsset(asset));
}

function checkedPart(value: unknown, index: number): PartRecord {
  const field = `parts[${index}]`;
  const part = fieldsOf(value, field);
  if (!isPartNumber(part.partNumber)) throw new TypeError(`${field}.partNumber must be a whole number from 1 to ${S3_MAX_PARTS}`);
  const etag = bareEtagOrNull(part.etag);
  if (etag === null) throw new TypeError(`${field}.etag must be an ETag: 1 to 128 printable characters, in double quotes or not`);
  const size = part.size;
  if (!Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > MAX_PART_BYTES) {
    throw new TypeError(`${field}.size must be a whole number of bytes up to 5 GiB`);
  }
  return { partNumber: part.partNumber, etag, size: size as number };
}

function checkedParts(value: unknown): readonly PartRecord[] {
  if (!Array.isArray(value) || value.length > S3_MAX_PARTS) throw new TypeError(`parts must be a list of at most ${S3_MAX_PARTS} parts`);
  const parts = value.map(checkedPart);
  const seen = new Set<number>();
  parts.forEach((part, index) => {
    // ON CONFLICT can't change one row twice in a statement, and a repeat is the caller's bug.
    if (seen.has(part.partNumber)) throw new TypeError(`parts[${index}].partNumber must not repeat an earlier part's number`);
    seen.add(part.partNumber);
  });
  return parts;
}

/** Records the parts the browser reported; a part reported again replaces its ETag and size. */
export async function recordParts(assetId: string, parts: readonly PartRecord[], client: QueryClient = db): Promise<void> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const checkedList = checkedParts(parts);
  if (checkedList.length === 0) return;
  await client.query(RECORD_PARTS_SQL, [
    id,
    checkedList.map((part) => part.partNumber),
    checkedList.map((part) => part.etag),
    checkedList.map((part) => part.size),
  ]);
}

const readPart = (row: Row): PartRecord => Object.freeze({
  partNumber: checked("part_number", row.part_number, isPartNumber, `must be a whole number from 1 to ${S3_MAX_PARTS}`),
  etag: textOf("etag", row.etag),
  size: countOf("size_bytes", row.size_bytes),
});

/** The parts the server recorded for the asset, by part number. */
export async function listStoredParts(assetId: string, client: QueryClient = db): Promise<readonly PartRecord[]> {
  checkClient(client);
  const { rows } = await client.query(LIST_PARTS_SQL, [uuidOf("assetId", assetId)]);
  return Object.freeze(rows.map(readPart));
}

/** Moves the asset along one edge of ARCHITECTURE.md 7.2 with one conditional update. */
export async function transitionAsset(assetId: string, trigger: AssetTrigger, client: QueryClient = db): Promise<Moved<AssetStatus>> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  if (!isKeyOf(ASSET_TRANSITIONS, trigger) || RENDER_COMPLETIONS.includes(trigger)) {
    throw new TypeError("trigger must be an asset trigger other than the two render completions, which completeRender makes");
  }
  const edge = ASSET_TRANSITIONS[trigger];
  const { rows } = await client.query(MOVE_ASSET_SQL, [id, edge.to, [...edge.from]]);
  return rows.length === 0 ? lostTheRace : { ok: true, status: edge.to };
}

function editJson(kind: NewRender["kind"], edit: unknown): string | null {
  if (kind === "transcode") {
    if (edit !== null) throw new TypeError("edit must be null for a transcode");
    return null;
  }
  if (typeof edit !== "object" || edit === null) throw new TypeError("edit must be the cut list, an object or a list, for an edit render");
  const json = JSON.stringify(edit);
  if (json.length > EDIT_MAX_CHARS) throw new TypeError("edit must be at most 64 KiB as JSON");
  return json;
}

/** Inserts a queued render with its wrapped content key; the plain key never reaches the database. */
export async function insertRender(render: NewRender, client: QueryClient = db): Promise<void> {
  checkClient(client);
  const fields = fieldsOf(render, "render");
  const renderId = uuidOf("renderId", fields.renderId);
  const assetId = uuidOf("assetId", fields.assetId);
  if (fields.kind !== "transcode" && fields.kind !== "edit") throw new TypeError("kind must be transcode or edit");
  const edit = editJson(fields.kind, fields.edit);
  const wrapped = fields.contentKeyWrapped;
  if (!(wrapped instanceof Uint8Array) || wrapped.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`contentKeyWrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  await client.query(INSERT_RENDER_SQL, [renderId, assetId, fields.kind, edit, INITIAL_RENDER_STATUS, Buffer.from(wrapped)]);
}

/** Adopts CreateJob's job id (state.ts:68); null when the render moved on or already has one. */
export async function markRenderSubmitted(renderId: string, jobId: string, client: QueryClient = db): Promise<string | null> {
  checkClient(client);
  const { rows } = await client.query(MARK_SUBMITTED_SQL, [uuidOf("renderId", renderId), jobIdOf("jobId", jobId)]);
  return rows.length === 0 ? null : (rows[0].id as string);
}

/** Claims the render's next check; false when another instance checked it in the last 15 seconds. */
export async function markRenderChecked(renderId: string, client: QueryClient = db): Promise<boolean> {
  checkClient(client);
  const { rows } = await client.query(MARK_CHECKED_SQL, [uuidOf("renderId", renderId)]);
  return rows.length > 0;
}

function readAsset(row: Row): AssetRow {
  return Object.freeze({
    id: uuidOf("id", row.id),
    universityId: idOrNull("university_id", row.university_id),
    ownerUserId: idOrNull("owner_user_id", row.owner_user_id),
    kind: checked("kind", row.kind, isAssetKind, "must be video or audio"),
    status: checked("status", row.status, isAssetStatus, "must be an asset status"),
    sourceKey: textOf("source_key", row.source_key),
    container: checked("container", row.container, isContainer, CONTAINER_RULE),
    source: checked("source", row.source, isUploadSource, "must be file or recording"),
    fileName: textOrNull("file_name", row.file_name),
    sourceBytes: countOrNull("source_bytes", row.source_bytes),
    durationMs: countOrNull("duration_ms", row.duration_ms),
    uploadId: textOrNull("upload_id", row.upload_id),
    currentRenderId: uuidOrNull("current_render_id", row.current_render_id),
    createdAt: isoOf("created_at", row.created_at),
    updatedAt: isoOf("updated_at", row.updated_at),
    deletedAt: isoOrNull("deleted_at", row.deleted_at),
  });
}

/** The asset, or null when there is none. */
export async function getAsset(assetId: string, client: QueryClient = db): Promise<AssetRow | null> {
  checkClient(client);
  const { rows } = await client.query(GET_ASSET_SQL, [uuidOf("assetId", assetId)]);
  return rows.length === 0 ? null : readAsset(rows[0]);
}

/**
 * Fails a render along one edge of ARCHITECTURE.md 7.3 with one conditional update, storing the
 * error code and only its fixed message (K6d). The asset's move to failed goes through transitionAsset.
 */
export async function transitionRender(
  renderId: string,
  event: RenderFailure,
  fields: { readonly errorCode: RenderErrorCode },
  client: QueryClient = db,
): Promise<Moved<RenderStatus>> {
  checkClient(client);
  const id = uuidOf("renderId", renderId);
  if (!FAILURES.includes(event)) throw new TypeError("event must be create_job_refused_or_no_id, job_error or job_canceled");
  const errorCode = fieldsOf(fields, "fields").errorCode;
  if (!isKeyOf(RENDER_ERROR_MESSAGES, errorCode)) throw new TypeError("fields.errorCode must be a render error code");
  const edge = RENDER_TRANSITIONS[event];
  const { rows } = await client.query(MOVE_RENDER_SQL, [id, edge.to, errorCode, RENDER_ERROR_MESSAGES[errorCode], [...edge.from]]);
  return rows.length === 0 ? lostTheRace : { ok: true, status: edge.to };
}
