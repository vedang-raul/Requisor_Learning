// A lesson's pending upload (plan task 2.3, decision 23). lesson_media.pending_asset_id names the
// upload in progress and asset_id the live video, which only completeRender sets. Every media write
// locks courses, then lesson_media, then media_assets, then media_renders, skipping any it doesn't
// need. Creating an upload locks the lesson's course FOR SHARE, its lesson_media row, then the upload
// already pending, if any. Discarding one locks no course: only the lesson_media rows that name the
// asset, then the asset. Each runs in one transaction and neither calls AWS: each hands back the
// upload it displaced, and the route aborts that upload after the commit (ARCHITECTURE.md 7.2).
import type { PoolClient } from "pg";
import { isUuid } from "@/lib/media/keys";
import { isAssetStatus } from "@/lib/media/state";
import type { AssetStatus, UploadSource } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import { writeAudit, type AuditEntry } from "./audit";
import type { QueryClient } from "./authorization";
import {
  checkClient, checked, courseSlugOf, idOrNull, isoOf, isUploadSource, lessonIdOf, positiveOf, textOf, textOrNull,
  uuidOf, uuidOrNull,
} from "./fields";
import { checkNewAsset, createAsset, transitionAsset, type NewAsset } from "./repository";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** A new upload for a lesson, made right after CreateMultipartUpload returned its upload id. */
export type LessonUploadInput = Omit<NewAsset, "universityId" | "ownerUserId"> & {
  readonly lessonId: string;
  /** The pending upload the tab showed, which this one may replace; null when it showed none. */
  readonly replaces: string | null;
  /** The caller, who becomes the owner. The route has already checked canUploadForLesson. */
  readonly who: { readonly userId: number };
};

/** An upload the lesson no longer waits for, as read under its lock before it moved on. */
export type DisplacedUpload = {
  readonly assetId: string;
  readonly uploadId: string | null;
  readonly sourceKey: string;
  readonly status: AssetStatus;
};

/** The upload already pending for the lesson, for the conflict card. */
export type PendingUploadSummary = {
  readonly assetId: string;
  readonly status: AssetStatus;
  readonly source: UploadSource;
  readonly createdAt: string;
  readonly ownerUserId: number | null;
};

export type LessonUploadResult =
  | { readonly ok: true; readonly replaced: DisplacedUpload | null }
  | { readonly ok: false; readonly refused: "lesson_not_found" }
  | { readonly ok: false; readonly refused: "upload_exists"; readonly summary: PendingUploadSummary };

export type DiscardResult =
  | {
    readonly ok: true;
    /** The asset as it was under its lock, before it moved on, for the route to abort. */
    readonly discarded: DisplacedUpload;
    /** Whether the asset was unlinked or moved on, which is when the delete row was written. */
    readonly changed: boolean;
    /** Where the asset ended: deleting when it moved on, else the status it had. */
    readonly statusAfter: AssetStatus;
  }
  | { readonly ok: false; readonly refused: "live" | "not_found" };

export type OpenUploadLesson = { readonly title: string; readonly courseTitle: string };
export type PendingLesson = { readonly lessonId: string; readonly courseSlug: string };

type Row = Readonly<Record<string, unknown>>;
type Course = { readonly slug: string; readonly universityId: number | null };
type MediaRow = { readonly courseSlug: string; readonly assetId: string | null; readonly pendingAssetId: string | null };
type LockedAsset = DisplacedUpload & Omit<PendingUploadSummary, "status" | "assetId"> & { readonly stale: boolean };
type CheckedUpload = { readonly lessonId: string; readonly replaces: string | null; readonly asset: NewAsset };

// The course comes from the lesson, never from the caller. FOR SHARE keeps any course save, which
// holds the course FOR UPDATE, from moving or deleting the lesson until this transaction ends.
const LOCK_COURSE_SQL = `SELECT slug, university_id FROM courses
  WHERE slug = (SELECT course_slug FROM course_lessons WHERE id = $1) FOR SHARE`;
// After waiting for a save, the lock re-checks the course row but not the subquery, so a fresh
// statement checks that the lesson is still in the course it locked.
const LESSON_IN_COURSE_SQL = "SELECT 1 FROM course_lessons WHERE id = $1 AND course_slug = $2";
const ENSURE_ROW_SQL = `INSERT INTO lesson_media (lesson_id, course_slug) VALUES ($1, $2)
  ON CONFLICT (lesson_id) DO NOTHING`;
const LOCK_ROW_SQL = "SELECT course_slug, asset_id, pending_asset_id FROM lesson_media WHERE lesson_id = $1 FOR UPDATE";
const RESET_ROW_SQL = `UPDATE lesson_media SET course_slug = $2, asset_id = NULL, pending_asset_id = NULL,
    attached_by = NULL, attached_at = NULL
  WHERE lesson_id = $1`;
// S3 discards an incomplete upload after 3 days, so an open one that old is dead.
const LOCK_ASSET_SQL = `SELECT id, status, source, created_at, owner_user_id, upload_id, source_key,
    (status IN ('awaiting_upload', 'uploading') AND created_at <= NOW() - INTERVAL '3 days') AS stale
  FROM media_assets WHERE id = $1 FOR UPDATE`;
const SET_PENDING_SQL = "UPDATE lesson_media SET pending_asset_id = $2 WHERE lesson_id = $1";
// Not transitionAsset(id, "delete_requested"), whose from-set also holds ready (state.ts:63).
const FAILED_TO_DELETING_SQL = `UPDATE media_assets SET status = 'deleting', updated_at = NOW()
  WHERE id = $1 AND status = 'failed' RETURNING id`;
const LOCK_LINKS_SQL = `SELECT lesson_id, asset_id, pending_asset_id FROM lesson_media
  WHERE asset_id = $1 OR pending_asset_id = $1 FOR UPDATE`;
const CLEAR_PENDING_SQL = "UPDATE lesson_media SET pending_asset_id = NULL WHERE pending_asset_id = $1";
// C34: joined to its lesson, so a row a course save left behind for a deleted lesson holds nothing.
const PENDING_LESSON_SQL = `SELECT lm.lesson_id, lm.course_slug FROM lesson_media lm
  JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug
  WHERE lm.pending_asset_id = $1`;
// Open uploads still pending for a lesson of their course, started in the last 3 days, other than
// the lesson in hand, whose pending upload the caller is about to replace.
const OPEN_UPLOADS_SQL = `SELECT l.title, c.title AS course_title
  FROM media_assets a
  JOIN lesson_media lm ON lm.pending_asset_id = a.id
  JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug
  JOIN courses c ON c.slug = lm.course_slug
  WHERE a.owner_user_id = $1 AND a.status IN ('awaiting_upload', 'uploading')
    AND a.created_at > NOW() - INTERVAL '3 days' AND lm.lesson_id <> $2
  ORDER BY a.created_at, a.id`;

const DEAD: readonly AssetStatus[] = ["rejected", "deleting", "deleted"];
const LESSON_NOT_FOUND = Object.freeze({ ok: false, refused: "lesson_not_found" } as const);
const LIVE = Object.freeze({ ok: false, refused: "live" } as const);
const NOT_FOUND = Object.freeze({ ok: false, refused: "not_found" } as const);

/** The caller's user id. The route builds who from the session, so a malformed one is a bug. */
function callerOf(who: unknown): number {
  if (typeof who !== "object" || who === null) throw new TypeError("who must be an object holding the caller's userId");
  return positiveOf("who.userId", (who as { readonly userId?: unknown }).userId);
}

function checkedUpload(value: unknown): CheckedUpload {
  if (typeof value !== "object" || value === null) throw new TypeError("input must be an object");
  const input = value as LessonUploadInput;
  const lessonId = lessonIdOf("lessonId", input.lessonId);
  const ownerUserId = callerOf(input.who);
  const asset: NewAsset = {
    assetId: input.assetId, universityId: null, ownerUserId, sourceKey: input.sourceKey, uploadId: input.uploadId,
    container: input.container, source: input.source, fileName: input.fileName, sizeBytes: input.sizeBytes,
  };
  checkNewAsset(asset);
  const { replaces } = input;
  if ((replaces !== null && !isUuid(replaces)) || replaces === asset.assetId) {
    throw new TypeError("replaces must be null or the pending upload's id, a lowercase UUID other than the new asset's");
  }
  return { lessonId, replaces, asset };
}

/** The lesson's course, locked FOR SHARE; null when the lesson is in no course. */
async function lockCourse(client: QueryClient, lessonId: string): Promise<Course | null> {
  const { rows } = await client.query(LOCK_COURSE_SQL, [lessonId]);
  if (rows.length === 0) return null;
  const slug = courseSlugOf("slug", rows[0].slug);
  const universityId = idOrNull("university_id", rows[0].university_id);
  const { rows: still } = await client.query(LESSON_IN_COURSE_SQL, [lessonId, slug]);
  return still.length === 0 ? null : { slug, universityId };
}

/** The lesson's media row, made if missing, then locked FOR UPDATE. */
async function lockMediaRow(client: QueryClient, lessonId: string, courseSlug: string): Promise<MediaRow> {
  await client.query(ENSURE_ROW_SQL, [lessonId, courseSlug]);
  const { rows } = await client.query(LOCK_ROW_SQL, [lessonId]);
  // The row was just ensured, and deleting it needs the course lock this transaction holds.
  if (rows.length === 0) throw new Error("lesson_media row missing under its course lock");
  return {
    courseSlug: courseSlugOf("course_slug", rows[0].course_slug),
    assetId: uuidOrNull("asset_id", rows[0].asset_id),
    pendingAssetId: uuidOrNull("pending_asset_id", rows[0].pending_asset_id),
  };
}

function readLockedAsset(row: Row): LockedAsset {
  return {
    assetId: uuidOf("id", row.id),
    uploadId: textOrNull("upload_id", row.upload_id),
    sourceKey: textOf("source_key", row.source_key),
    status: checked("status", row.status, isAssetStatus, "must be an asset status"),
    source: checked("source", row.source, isUploadSource, "must be file or recording"),
    createdAt: isoOf("created_at", row.created_at),
    ownerUserId: idOrNull("owner_user_id", row.owner_user_id),
    stale: row.stale === true,
  };
}

async function lockAsset(client: QueryClient, assetId: string | null): Promise<LockedAsset | null> {
  if (assetId === null) return null;
  const { rows } = await client.query(LOCK_ASSET_SQL, [assetId]);
  return rows.length === 0 ? null : readLockedAsset(rows[0]);
}

const displacedOf = (asset: LockedAsset): DisplacedUpload =>
  Object.freeze({ assetId: asset.assetId, uploadId: asset.uploadId, sourceKey: asset.sourceKey, status: asset.status });

const summaryOf = (asset: LockedAsset): PendingUploadSummary => Object.freeze({
  assetId: asset.assetId, status: asset.status, source: asset.source, createdAt: asset.createdAt, ownerUserId: asset.ownerUserId,
});

/**
 * Plan step 5: an open upload goes to deleting (state.ts:62) for the route to abort, a failed one
 * to deleting through a failed-only filter, and anything else is only unlinked, to finish unlinked.
 * The asset row is locked, so its status can't change before the update. True when a row moved.
 */
async function moveOn(client: QueryClient, asset: LockedAsset): Promise<boolean> {
  if (asset.status === "awaiting_upload" || asset.status === "uploading") {
    return (await transitionAsset(asset.assetId, "aborted_or_stale", client)).ok;
  }
  if (asset.status !== "failed") return false;
  const { rows } = await client.query(FAILED_TO_DELETING_SQL, [asset.assetId]);
  return rows.length > 0;
}

async function createInTransaction(client: PoolClient, upload: CheckedUpload): Promise<Settled<LessonUploadResult>> {
  const { lessonId, asset } = upload;
  const course = await lockCourse(client, lessonId);
  if (course === null) return rollBack(LESSON_NOT_FOUND);
  const row = await lockMediaRow(client, lessonId, course.slug);
  // A row left by another course under a re-used lesson id starts again empty for this course.
  const reset = row.courseSlug !== course.slug;
  if (reset) await client.query(RESET_ROW_SQL, [lessonId, course.slug]);
  const pending = await lockAsset(client, row.pendingAssetId);
  const blocks = pending !== null && !pending.stale && !DEAD.includes(pending.status) && pending.assetId !== upload.replaces;
  if (!reset && blocks) return rollBack({ ok: false, refused: "upload_exists", summary: summaryOf(pending) });
  await createAsset({ ...asset, universityId: course.universityId }, client);
  await client.query(SET_PENDING_SQL, [lessonId, asset.assetId]);
  if (pending !== null) await moveOn(client, pending);
  const entry = (action: AuditEntry["action"], assetId: string): AuditEntry =>
    ({ userId: asset.ownerUserId, action, assetId, lessonId });
  const detached = reset && row.assetId !== null ? [entry("detach", row.assetId)] : [];
  await writeAudit([...detached, entry("upload_create", asset.assetId)], client);
  return commit({ ok: true, replaced: pending === null ? null : displacedOf(pending) });
}

/**
 * Makes the new upload its lesson's pending upload, in one transaction run after
 * CreateMultipartUpload. Another pending upload must be dead or named by replaces, else
 * upload_exists. The upload it displaced comes back for the route to abort after the commit.
 */
export async function createLessonUpload(input: LessonUploadInput, pool: TransactionPool = db): Promise<LessonUploadResult> {
  const upload = checkedUpload(input);
  return withTransaction((client) => createInTransaction(client, upload), pool);
}

async function discardInTransaction(client: PoolClient, userId: number, id: string): Promise<Settled<DiscardResult>> {
  const { rows: links } = await client.query(LOCK_LINKS_SQL, [id]);
  if (links.some((link: Row) => link.asset_id === id)) return rollBack(LIVE);
  const asset = await lockAsset(client, id);
  if (asset === null) return rollBack(NOT_FOUND);
  // pending_asset_id is unique, so at most one row is left, and it holds the asset as its pending upload.
  const lessonId = links.length > 0 ? lessonIdOf("lesson_id", links[0].lesson_id) : null;
  if (lessonId !== null) await client.query(CLEAR_PENDING_SQL, [id]);
  const moved = await moveOn(client, asset);
  const changed = lessonId !== null || moved;
  // Written in the same transaction, so the row can't be lost after the commit; a repeated DELETE
  // changes nothing and writes no second row.
  if (changed) await writeAudit([{ userId, action: "delete", assetId: id, lessonId }], client);
  return commit({ ok: true, discarded: displacedOf(asset), changed, statusAfter: moved ? "deleting" : asset.status });
}

/**
 * For DELETE: unlinks the asset if it is a lesson's pending upload, moves it on as in step 5 and,
 * when that changed something, records the caller's delete. Refuses a lesson's live video. Safe to
 * repeat. The upload comes back for the route to abort after the commit.
 */
export async function discardPendingUpload(
  who: { readonly userId: number },
  assetId: string,
  pool: TransactionPool = db,
): Promise<DiscardResult> {
  const userId = callerOf(who);
  const id = uuidOf("assetId", assetId);
  return withTransaction((client) => discardInTransaction(client, userId, id), pool);
}

/** The lesson whose pending upload the asset is, or null. */
export async function pendingLessonOf(assetId: string, client: QueryClient = db): Promise<PendingLesson | null> {
  checkClient(client);
  const { rows } = await client.query(PENDING_LESSON_SQL, [uuidOf("assetId", assetId)]);
  if (rows.length === 0) return null;
  return Object.freeze({
    lessonId: lessonIdOf("lesson_id", rows[0].lesson_id),
    courseSlug: courseSlugOf("course_slug", rows[0].course_slug),
  });
}

/** The lesson and course titles of the user's open uploads, oldest first, titles only (U6 f). */
export async function openUploadLessons(
  userId: number,
  exceptLessonId: string,
  client: QueryClient = db,
): Promise<readonly OpenUploadLesson[]> {
  checkClient(client);
  const params = [positiveOf("userId", userId), lessonIdOf("exceptLessonId", exceptLessonId)];
  const { rows } = await client.query(OPEN_UPLOADS_SQL, params);
  return Object.freeze(rows.map((row: Row) => Object.freeze({
    title: textOf("title", row.title),
    courseTitle: textOf("course_title", row.course_title),
  })));
}
