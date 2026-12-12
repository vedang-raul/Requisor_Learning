// The full-length copy of a take the recorder trimmed, in the database (the TK design's T10 and D5): the one
// transaction that queues it. Such a take goes live on an edit render (upload-progress.ts), so its asset has no
// complete transcode, the copy the editor plays (editor-media.ts) and automatic captions hear (full-length-copy.ts).
// The lesson status read asks for one once the trimmed version is live. This locks the lesson's media row, then the
// asset (the media lock order, lesson-uploads.ts), reads the asset's renders once, and refuses unless the asset is
// its lesson's live video, ready on a current render, with no render queued or submitted, no complete transcode, no
// copy that failed for running over the cap (every copy would), fewer than COPY_TRIES_PER_DAY copies in 24 hours,
// and none in the last COPY_RETRY_AFTER. Only then does it make a queued transcode with no edit, and a render audit
// row in the owner's name. go-live.ts stores the copy without moving the asset (T9). None of it calls AWS: copy-jobs.ts
// sends CreateJob after the COMMIT (P15), so this module loads nothing from the AWS SDK (repository-boundary.test.ts).
import type { PoolClient } from "pg";
import { isAssetStatus } from "@/lib/media/state";
import type { AssetStatus } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import { writeAudit } from "./audit";
import type { QueryClient } from "./authorization";
import { checked, countOf, idOrNull, textOf, uuidOf, uuidOrNull } from "./fields";
import { lockLesson } from "./render-retry";
import { insertRender } from "./repository";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** At most this many copies of one video in any 24 hours, however each ended (the TK design's D5). */
export const COPY_TRIES_PER_DAY = 3;

/** The wait after a copy before another may be queued, as a Postgres interval: the database's clock decides it. */
export const COPY_RETRY_AFTER = "10 minutes";

/** The copy's new render, with its content key wrapped for the render's own id (decision 18). */
export type NewCopy = { readonly renderId: string; readonly contentKeyWrapped: Uint8Array };

/**
 * Why no copy was queued. not_live: no lesson has the video as its live one. not_ready: it isn't ready on a current
 * render. render_in_progress: a render is queued or submitted. has_copy: it has a complete transcode. over_cap: a
 * copy failed for running over the length cap, as every copy of the take would. tries_used: COPY_TRIES_PER_DAY
 * copies in the last 24 hours. too_soon: a copy was made in the last COPY_RETRY_AFTER.
 */
export type CopyRefusal = "not_live" | "not_ready" | "render_in_progress" | "has_copy" | "over_cap" | "tries_used" | "too_soon";

/** The copy queued, with the original its job reads; or why none was. */
export type CopyResult = { readonly ok: true; readonly sourceKey: string } | { readonly ok: false; readonly refused: CopyRefusal };

type LockedAsset = {
  readonly status: AssetStatus;
  readonly sourceKey: string;
  readonly currentRenderId: string | null;
  readonly ownerUserId: number | null;
};
type CopyCounts = {
  readonly copies: number;
  readonly rendering: number;
  readonly overCap: number;
  readonly today: number;
  readonly lately: number;
};

const LOCK_ASSET_SQL = "SELECT status, source_key, current_render_id, owner_user_id FROM media_assets WHERE id = $1 FOR UPDATE";
// Every count the refusals read, in one statement under the asset's lock. A copy is a transcode: a trimmed take's
// first version and its retries are edits (upload-progress.ts, render-retry.ts), so each transcode of its asset is one.
const COPY_COUNTS_SQL = `SELECT COUNT(*) FILTER (WHERE kind = 'transcode' AND status = 'complete') AS copies,
    COUNT(*) FILTER (WHERE status IN ('queued', 'submitted')) AS rendering,
    COUNT(*) FILTER (WHERE kind = 'transcode' AND error_code = 'duration_over_cap') AS over_cap,
    COUNT(*) FILTER (WHERE kind = 'transcode' AND created_at > NOW() - INTERVAL '24 hours') AS copies_today,
    COUNT(*) FILTER (WHERE kind = 'transcode' AND created_at > NOW() - INTERVAL '${COPY_RETRY_AFTER}') AS copies_lately
  FROM media_renders WHERE asset_id = $1`;
const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag

const NOT_LIVE = Object.freeze({ ok: false, refused: "not_live" } as const);
const NOT_READY = Object.freeze({ ok: false, refused: "not_ready" } as const);

function checkPool(pool: unknown): void {
  if (typeof (pool as { readonly connect?: unknown } | null)?.connect !== "function") throw new TypeError("pool must have a connect function");
}

function checkedCopy(value: unknown): NewCopy {
  if (typeof value !== "object" || value === null) throw new TypeError("copy must be an object");
  const fields = value as Readonly<Record<string, unknown>>;
  const renderId = uuidOf("copy.renderId", fields.renderId);
  const wrapped = fields.contentKeyWrapped;
  if (!(wrapped instanceof Uint8Array) || wrapped.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`copy.contentKeyWrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  return { renderId, contentKeyWrapped: wrapped };
}

async function lockAsset(client: QueryClient, assetId: string): Promise<LockedAsset> {
  const { rows } = await client.query(LOCK_ASSET_SQL, [assetId]);
  // The locked row's asset_id references the asset, so a missing asset is a fault.
  if (rows.length === 0) throw new Error("the live asset is missing under its lesson's lock");
  return {
    status: checked("status", rows[0].status, isAssetStatus, "must be an asset status"),
    sourceKey: textOf("source_key", rows[0].source_key),
    currentRenderId: uuidOrNull("current_render_id", rows[0].current_render_id),
    ownerUserId: idOrNull("owner_user_id", rows[0].owner_user_id),
  };
}

async function copyCounts(client: QueryClient, assetId: string): Promise<CopyCounts> {
  // An aggregate without GROUP BY always answers one row.
  const { rows } = await client.query(COPY_COUNTS_SQL, [assetId]);
  return {
    copies: countOf("copies", rows[0].copies),
    rendering: countOf("rendering", rows[0].rendering),
    overCap: countOf("over_cap", rows[0].over_cap),
    today: countOf("copies_today", rows[0].copies_today),
    lately: countOf("copies_lately", rows[0].copies_lately),
  };
}

// The order of the refusals that the renders' counts decide: a running render, which the one-active index would
// refuse anyway; the copy already made; a take every copy of which runs over the cap; the day's tries; the wait.
function refusalOf(counts: CopyCounts): CopyRefusal | null {
  if (counts.rendering > 0) return "render_in_progress";
  if (counts.copies > 0) return "has_copy";
  if (counts.overCap > 0) return "over_cap";
  if (counts.today >= COPY_TRIES_PER_DAY) return "tries_used";
  return counts.lately > 0 ? "too_soon" : null;
}

// A video that is no lesson's live one before the asset's lock; then the asset's state; then its renders.
async function queueInTransaction(client: PoolClient, assetId: string, copy: NewCopy): Promise<Settled<CopyResult>> {
  const lesson = await lockLesson(client, assetId);
  if (lesson === null || !lesson.live) return rollBack<CopyResult>(NOT_LIVE);
  const asset = await lockAsset(client, assetId);
  if (asset.status !== "ready" || asset.currentRenderId === null) return rollBack<CopyResult>(NOT_READY);
  const refused = refusalOf(await copyCounts(client, assetId));
  if (refused !== null) return rollBack<CopyResult>({ ok: false, refused });
  // A transcode with no edit, so the copy rule (full-length-copy.ts) takes it once go-live stores it.
  await insertRender({ renderId: copy.renderId, assetId, kind: "transcode", edit: null, contentKeyWrapped: copy.contentKeyWrapped }, client);
  // In the owner's name: no one asked for the copy, and it copies the owner's own take.
  await writeAudit([{ userId: asset.ownerUserId, action: "render", assetId, lessonId: lesson.lessonId }], client);
  return commit<CopyResult>({ ok: true, sourceKey: asset.sourceKey });
}

/**
 * One transaction that queues the full-length copy of the lesson's live video, a trimmed take: the checks under the
 * lesson's and the asset's locks, then the queued transcode and its render row. A refusal writes nothing, and the
 * asset never moves. The caller starts the copy's job, with copy: true, once this has committed.
 */
export async function queueCopy(assetId: string, copy: NewCopy, pool: TransactionPool = db): Promise<CopyResult> {
  const id = uuidOf("assetId", assetId);
  const checkedInput = checkedCopy(copy);
  checkPool(pool);
  return withTransaction((client) => queueInTransaction(client, id, checkedInput), pool);
}
