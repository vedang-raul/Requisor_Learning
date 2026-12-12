// The retry of a failed first version, in the database (build 2.6c; plan task 2.6; pre-flight C44
// and C45): the lesson a video belongs to, for the route's checks, and the one transaction that
// makes the retry's render. It locks the lesson's media row, then the asset (the media lock order,
// lesson-uploads.ts), then counts the asset's renders: one still queued or submitted refuses the
// retry, as the partial unique index media_renders_one_active_idx would, and so do 10 made in the
// last 24 hours. Only then does the asset go back to processing (state.ts:55) with a new queued
// render and its render row: a transcode, or for a take the recorder trimmed an edit of the span its
// first version stored, held to today's cap (the TK design's T7). It is its own module because
// repository.ts opens no transaction. The edit render (render-edit.ts) takes the same lesson lock
// and reads the same counts statement, but its daily limit counts the versions a tutor asked for
// alone (VERSIONS_PER_DAY). None of it calls AWS: the route sends CreateJob after the COMMIT (P15),
// so this module loads nothing from the AWS SDK (repository-boundary.test.ts).
import type { PoolClient } from "pg";
import type { KeptSpan } from "@/lib/media/clips";
import { isAssetStatus } from "@/lib/media/state";
import { readTakeEdit, takeEdit, takeKeptSpan } from "@/lib/media/take-trim";
import type { AssetStatus } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import { writeAudit } from "./audit";
import type { QueryClient } from "./authorization";
import { checkClient, checked, countOf, lessonIdOf, positiveOf, textOf, uuidOf } from "./fields";
import { insertRender, transitionAsset } from "./repository";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** The lesson a video belongs to: as its live video, or as its pending upload. */
export type RenderLesson = { readonly lessonId: string; readonly live: boolean };

/** The retry's new render, with its content key wrapped for the render's own id (decision 18), who asked, and today's cap. */
export type RenderRetry = {
  readonly renderId: string;
  readonly contentKeyWrapped: Uint8Array;
  readonly userId: number;
  /** The settings' lecture cap now, in whole seconds, which a trimmed take's stored span is held to again. */
  readonly capSeconds: number;
};

/**
 * Why a retry was refused. live: the video is its lesson's live one, which hasn't failed and only
 * an edit with kept parts changes (render-edit.ts). not_pending: no lesson waits for it.
 * render_in_progress: a render is still queued or submitted. not_retryable: it hasn't failed, or
 * it is a trimmed take whose span today's cap no longer holds.
 */
export type RetryRefusal = "live" | "not_pending" | "render_in_progress" | "not_retryable";

/**
 * The retry made, with what the render's job needs, kept being a trimmed take's span or null; a
 * refusal; or the daily quota, with the wait until a render is free.
 */
export type RetryResult =
  | { readonly ok: true; readonly lessonId: string; readonly sourceKey: string; readonly kept: KeptSpan | null }
  | { readonly ok: false; readonly refused: RetryRefusal }
  | { readonly ok: false; readonly refused: "quota"; readonly retryAfterMs: number };

/**
 * At most this many renders per asset in any 24 hours (ARCHITECTURE.md D14 and 8.5), counted under
 * the asset's row lock (9.6). This is the retry's count: every render the asset made in the last 24
 * hours, the first version and failed renders included. An edit refuses on a count of its own,
 * VERSIONS_PER_DAY in render-edit.ts, over the versions a tutor asked for alone: edit renders, but
 * not a trimmed take's first version or its retries. That count holds fewer rows, so it allows more
 * renders: an asset may make up to 10 first-version renders and 10 versions in the same 24 hours.
 */
export const RENDERS_PER_DAY = 10;

/**
 * The asset's renders: those queued or submitted, those of the last 24 hours and the wait until one
 * of those is a day old, and its versions of the last 24 hours, the edit renders but a trimmed take's
 * own, with the wait until one of those is a day old. The two waits and the versions' count are
 * unchecked: only the caller that refuses on one reads it, so a retry never fails on a number it does
 * not use.
 */
export type RenderCounts = {
  readonly active: number;
  readonly today: number;
  readonly retryMs: unknown;
  readonly versionsToday: unknown;
  readonly versionRetryMs: unknown;
};

type Row = Readonly<Record<string, unknown>>;
type LockedAsset = { readonly status: AssetStatus; readonly sourceKey: string };

// C34: joined to its lesson, so a row a course save left behind for a lesson that left its course
// names nothing. A live link comes first, as discardPendingUpload's check does.
const LESSON_SQL = `SELECT lm.lesson_id, (lm.asset_id = $1) IS TRUE AS live FROM lesson_media lm
  JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug
  WHERE lm.asset_id = $1 OR lm.pending_asset_id = $1
  ORDER BY live DESC, lm.lesson_id LIMIT 1`;
// The same row, locked. Once a DELETE or a replace that held it commits, the row no longer names
// the asset, so the lock finds nothing.
const LOCK_LESSON_SQL = `${LESSON_SQL} FOR UPDATE OF lm`;
const LOCK_ASSET_SQL = "SELECT status, source_key FROM media_assets WHERE id = $1 FOR UPDATE";
const LAST_DAY = "created_at > NOW() - INTERVAL '24 hours'";
// The versions a tutor asked for: every edit render of the last 24 hours, however it ended (editor.html:497), but for
// a trimmed take's first version and its retries, which are the take's own (the TK design's T8, plan Q12 a). Every
// version stores no origin, and IS DISTINCT FROM counts that NULL, where != would leave it out.
const ASKED_LAST_DAY = `kind = 'edit' AND (edit->>'origin') IS DISTINCT FROM 'take' AND ${LAST_DAY}`;
// Each wait is worked out by the database's clock: until the oldest render its filter counts is
// 24 hours old, in whole milliseconds and never under 1.
const waitSql = (filter: string): string =>
  `GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${filter}) + INTERVAL '24 hours' - NOW())) * 1000))::int`;
const RENDER_COUNTS_SQL = `SELECT COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS active,
    COUNT(*) FILTER (WHERE ${LAST_DAY}) AS today,
    ${waitSql(LAST_DAY)} AS retry_ms,
    COUNT(*) FILTER (WHERE ${ASKED_LAST_DAY}) AS versions_today,
    ${waitSql(ASKED_LAST_DAY)} AS version_retry_ms
  FROM media_renders WHERE asset_id = $1`;
// The failed first version the retry makes again: the asset's newest render, read under its lock.
const NEWEST_RENDER_SQL = "SELECT kind, edit FROM media_renders WHERE asset_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1";
const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag

const LIVE = Object.freeze({ ok: false, refused: "live" } as const);
const NOT_PENDING = Object.freeze({ ok: false, refused: "not_pending" } as const);
const IN_PROGRESS = Object.freeze({ ok: false, refused: "render_in_progress" } as const);
const NOT_RETRYABLE = Object.freeze({ ok: false, refused: "not_retryable" } as const);

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

function checkPool(pool: unknown): void {
  if (typeof (pool as { readonly connect?: unknown } | null)?.connect !== "function") throw new TypeError("pool must have a connect function");
}

function checkedRetry(value: unknown): RenderRetry {
  if (typeof value !== "object" || value === null) throw new TypeError("retry must be an object");
  const fields = value as Readonly<Record<string, unknown>>;
  const renderId = uuidOf("retry.renderId", fields.renderId);
  const wrapped = fields.contentKeyWrapped;
  if (!(wrapped instanceof Uint8Array) || wrapped.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`retry.contentKeyWrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  const userId = positiveOf("retry.userId", fields.userId);
  return { renderId, contentKeyWrapped: wrapped, userId, capSeconds: positiveOf("retry.capSeconds", fields.capSeconds) };
}

const readLesson = (row: Row): RenderLesson => Object.freeze({
  lessonId: lessonIdOf("lesson_id", row.lesson_id),
  live: checked("live", row.live, isBoolean, "must be true or false"),
});

/** The lesson that has the asset as its live video or its pending upload, or null when none does. */
export async function renderLessonOf(assetId: string, client: QueryClient = db): Promise<RenderLesson | null> {
  checkClient(client);
  const { rows } = await client.query(LESSON_SQL, [uuidOf("assetId", assetId)]);
  return rows.length === 0 ? null : readLesson(rows[0]);
}

/** The lesson's media row naming the asset, locked first, in the media lock order; null once none does. */
export async function lockLesson(client: QueryClient, assetId: string): Promise<RenderLesson | null> {
  const { rows } = await client.query(LOCK_LESSON_SQL, [assetId]);
  return rows.length === 0 ? null : readLesson(rows[0]);
}

async function lockAsset(client: QueryClient, assetId: string): Promise<LockedAsset> {
  const { rows } = await client.query(LOCK_ASSET_SQL, [assetId]);
  // The locked row's pending_asset_id references the asset, so a missing asset is a fault.
  if (rows.length === 0) throw new Error("the pending asset is missing under its lesson's lock");
  return {
    status: checked("status", rows[0].status, isAssetStatus, "must be an asset status"),
    sourceKey: textOf("source_key", rows[0].source_key),
  };
}

/** The asset's render counts, read under its row lock so no other render can start meanwhile. */
export async function renderCounts(client: QueryClient, assetId: string): Promise<RenderCounts> {
  // An aggregate without GROUP BY always answers one row.
  const { rows } = await client.query(RENDER_COUNTS_SQL, [assetId]);
  return {
    active: countOf("active", rows[0].active),
    today: countOf("today", rows[0].today),
    retryMs: rows[0].retry_ms,
    versionsToday: rows[0].versions_today,
    versionRetryMs: rows[0].version_retry_ms,
  };
}

/**
 * The span of the failed first version the retry makes again, under the asset's lock: null for a transcode, a
 * trimmed take's for its edit (the TK design's T7). Only takeEdit's object is stored as a first version's edit
 * (upload-progress.ts), so any other edit, or kind, is a fault. A failed asset always has its failed first version;
 * one with no render at all would retry as a transcode, as every retry did before.
 */
async function failedTakeSpan(client: QueryClient, assetId: string): Promise<KeptSpan | null> {
  const { rows } = await client.query(NEWEST_RENDER_SQL, [assetId]);
  if (rows.length === 0 || rows[0].kind === "transcode") return null;
  if (rows[0].kind !== "edit") throw new TypeError("kind must be transcode or edit");
  const span = readTakeEdit(rows[0].edit);
  if (span === null) throw new TypeError("edit must be a take's edit, as takeEdit writes it, on a failed first version");
  return span;
}

// The order of the refusals: a live video and an asset no lesson waits for before the asset's
// lock; then a running render, which a second click finds, before the status it moved the asset to;
// the quota; and last a trimmed take's span that today's cap no longer holds, which the job built
// after the COMMIT would refuse, read only once the retry may otherwise go ahead.
async function retryInTransaction(client: PoolClient, assetId: string, retry: RenderRetry): Promise<Settled<RetryResult>> {
  const lesson = await lockLesson(client, assetId);
  if (lesson === null) return rollBack<RetryResult>(NOT_PENDING);
  if (lesson.live) return rollBack<RetryResult>(LIVE);
  const asset = await lockAsset(client, assetId);
  const counts = await renderCounts(client, assetId);
  if (counts.active > 0) return rollBack<RetryResult>(IN_PROGRESS);
  if (asset.status !== "failed") return rollBack<RetryResult>(NOT_RETRYABLE);
  if (counts.today >= RENDERS_PER_DAY) {
    return rollBack<RetryResult>({ ok: false, refused: "quota", retryAfterMs: positiveOf("retry_ms", counts.retryMs) });
  }
  const { renderId, contentKeyWrapped, userId, capSeconds } = retry;
  const stored = await failedTakeSpan(client, assetId);
  const kept = stored === null ? null : takeKeptSpan(stored, capSeconds);
  if (stored !== null && kept === null) return rollBack<RetryResult>(NOT_RETRYABLE);
  const moved = await transitionAsset(assetId, "tutor_retries", client);
  if (!moved.ok) throw new Error("the locked asset did not move to processing");
  // Made again as it was: the take's edit stays an edit, so the copy rule never takes it for the copy (risk 12).
  const render = kept === null ? { kind: "transcode", edit: null } as const : { kind: "edit", edit: takeEdit(kept) } as const;
  await insertRender({ renderId, assetId, ...render, contentKeyWrapped }, client);
  await writeAudit([{ userId, action: "render", assetId, lessonId: lesson.lessonId }], client);
  return commit<RetryResult>({ ok: true, lessonId: lesson.lessonId, sourceKey: asset.sourceKey, kept });
}

/**
 * One transaction for a retry of the asset's failed first version: the checks under the lesson's
 * and the asset's locks, then processing, the queued render made again as the failed one was, and
 * the caller's render row. A refusal writes nothing. The route starts the render's job once this
 * has committed, clipped to kept when the result has a span.
 */
export async function retryRender(assetId: string, retry: RenderRetry, pool: TransactionPool = db): Promise<RetryResult> {
  const id = uuidOf("assetId", assetId);
  const checkedInput = checkedRetry(retry);
  checkPool(pool);
  return withTransaction((client) => retryInTransaction(client, id, checkedInput), pool);
}
