// The upload steps that hold the asset's lock (build 2.5b; plan task 2.5; pre-flight C28 and C32):
// ending an open upload started 3 days ago or more, recording the browser's part reports with the
// first-part move, and the one transaction that takes a completed upload to processing with its
// queued render while its lesson still waits for it. A take the recorder trimmed gets an edit render
// of its kept span as that first version (the TK design's T6 and D3). None makes an AWS call: the
// routes call S3 before BEGIN and MediaConvert after the COMMIT (P15), so these load nothing from
// the AWS SDK (repository-boundary.test.ts).
import { readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import type { PartRecord } from "@/lib/media/parts";
import { ASSET_TRANSITIONS, isAssetStatus, type AssetTrigger } from "@/lib/media/state";
import { takeEdit } from "@/lib/media/take-trim";
import type { AssetStatus } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import { writeAudit } from "./audit";
import type { QueryClient } from "./authorization";
import { checkClient, checked, lessonIdOf, positiveOf, uuidOf } from "./fields";
import { insertRender, recordParts, transitionAsset } from "./repository";
import { commit, rollBack, withTransaction, type TransactionPool } from "./transaction";

/** What recordReports found under the lock: the status the reports left, or the status that refused them. */
export type RecordedReports =
  | { readonly ok: true; readonly status: AssetStatus }
  | { readonly ok: false; readonly status: AssetStatus | null };

/** The move to processing, made once S3 completed the upload and its first bytes passed the sniff. */
export type ProcessingStart = {
  readonly assetId: string;
  /** The new render's id, which its content key was wrapped for (decision 18). */
  readonly renderId: string;
  readonly contentKeyWrapped: Uint8Array;
  /** The lesson whose pending upload the route's gate found the asset to be; the upload_complete row names it. */
  readonly lessonId: string;
  /**
   * Who completed the upload, for the upload_complete row; null when the upload is already
   * uploaded, so a resumed complete writes no second row.
   */
  readonly completedBy: { readonly userId: number } | null;
  /**
   * The one span of a take the recorder trimmed, as takeKeptSpan held it to the cap: the render is
   * then an edit that stores it as the take's own (takeEdit). Null for an uncut first version, a
   * transcode as before.
   */
  readonly kept: KeptSpan | null;
};

/**
 * ok; or the status the lock found instead of the one the step needs (null when there is no
 * asset); or not_pending when the asset had that status but the lesson's link no longer names it.
 */
export type ProcessingStarted =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: AssetStatus | null }
  | { readonly ok: false; readonly refused: "not_pending" };

// Only state.ts's aborted_or_stale edge, and only once the upload is 3 days old by the database's clock.
const EXPIRE_SQL = `UPDATE media_assets SET status = $2, updated_at = NOW()
  WHERE id = $1 AND status = ANY($3::text[]) AND created_at <= NOW() - INTERVAL '3 days' RETURNING id`;
const LOCK_STATUS_SQL = "SELECT status FROM media_assets WHERE id = $1 FOR UPDATE";
// The lesson's link, locked before the asset (the media lock order). Joined to its lesson, so a
// row a course save left behind holds nothing (C34); once a replace or a DELETE that held it
// commits, it no longer names the asset, so the lock finds nothing.
const LOCK_PENDING_SQL = `SELECT 1 FROM lesson_media lm
  JOIN course_lessons l ON l.id = lm.lesson_id AND l.course_slug = lm.course_slug
  WHERE lm.lesson_id = $1 AND lm.pending_asset_id = $2 FOR UPDATE OF lm`;
const NOT_PENDING = Object.freeze({ ok: false, refused: "not_pending" } as const);
const OPEN: readonly AssetStatus[] = ["awaiting_upload", "uploading"];
const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag

function checkPool(pool: unknown): void {
  if (typeof (pool as { readonly connect?: unknown } | null)?.connect !== "function") throw new TypeError("pool must have a connect function");
}

/** Moves an open upload started 3 days ago or more to deleting (state.ts:62); false when it is younger or not open. */
export async function expireUpload(assetId: string, client: QueryClient = db): Promise<boolean> {
  const id = uuidOf("assetId", assetId);
  checkClient(client);
  const edge = ASSET_TRANSITIONS.aborted_or_stale;
  const { rows } = await client.query(EXPIRE_SQL, [id, edge.to, [...edge.from]]);
  return rows.length > 0;
}

async function lockedPending(client: QueryClient, lessonId: string, assetId: string): Promise<boolean> {
  const { rows } = await client.query(LOCK_PENDING_SQL, [lessonId, assetId]);
  return rows.length > 0;
}

async function lockedStatus(client: QueryClient, assetId: string): Promise<AssetStatus | null> {
  const { rows } = await client.query(LOCK_STATUS_SQL, [assetId]);
  return rows.length === 0 ? null : checked("status", rows[0].status, isAssetStatus, "must be an asset status");
}

// A move the lock already allowed; finding no row means the lock didn't hold, which is a fault.
async function moveLocked(assetId: string, trigger: AssetTrigger, client: QueryClient): Promise<AssetStatus> {
  const moved = await transitionAsset(assetId, trigger, client);
  if (!moved.ok) throw new Error(`the locked upload did not move to ${ASSET_TRANSITIONS[trigger].to}`);
  return moved.status;
}

/**
 * Records the browser's part reports under the asset's lock while the upload is open, and moves
 * a fresh upload to uploading with its first report (state.ts:47, K4a). Any other status refuses
 * them and nothing is written. The caller checks the reports against the part plan first.
 */
export async function recordReports(assetId: string, reports: readonly PartRecord[], pool: TransactionPool = db): Promise<RecordedReports> {
  const id = uuidOf("assetId", assetId);
  if (!Array.isArray(reports)) throw new TypeError("reports must be a list of part reports");
  checkPool(pool);
  return withTransaction(async (client) => {
    const status = await lockedStatus(client, id);
    if (status === null || !OPEN.includes(status)) return rollBack<RecordedReports>({ ok: false, status });
    await recordParts(id, reports, client);
    const moved = status === "awaiting_upload" && reports.length > 0 ? await moveLocked(id, "first_part_reported", client) : status;
    return commit<RecordedReports>({ ok: true, status: moved });
  }, pool);
}

function checkedCompleter(value: unknown): ProcessingStart["completedBy"] {
  if (value === null) return null;
  if (typeof value !== "object") throw new TypeError("start.completedBy must be null or { userId }");
  return { userId: positiveOf("start.completedBy.userId", (value as Readonly<Record<string, unknown>>).userId) };
}

// The route sends only a span takeKeptSpan gave it, or null, so anything else is a bug.
function checkedKept(value: unknown): KeptSpan | null {
  if (value === null) return null;
  const kept = readKeptSpans([value]);
  if (kept === null) throw new TypeError("start.kept must be null or one span that readKeptSpans takes");
  return kept[0];
}

function checkedStart(value: unknown): ProcessingStart {
  if (typeof value !== "object" || value === null) throw new TypeError("start must be an object");
  const fields = value as Readonly<Record<string, unknown>>;
  const assetId = uuidOf("start.assetId", fields.assetId);
  const renderId = uuidOf("start.renderId", fields.renderId);
  const wrapped = fields.contentKeyWrapped;
  if (!(wrapped instanceof Uint8Array) || wrapped.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`start.contentKeyWrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  const lessonId = lessonIdOf("start.lessonId", fields.lessonId);
  const completedBy = checkedCompleter(fields.completedBy);
  return { assetId, renderId, contentKeyWrapped: wrapped, lessonId, completedBy, kept: checkedKept(fields.kept) };
}

/**
 * One transaction under the lesson's link and the asset's lock (C32): a completed upload moves to
 * uploaded (state.ts:48) and gets its upload_complete row, then moves to processing (51) with its
 * queued render. An upload already uploaded (completedBy null) makes only the second half. When
 * the lock finds another status, such as deleting after a DELETE won the race (C31), nothing is
 * written; nor when the lesson no longer waits for the upload, which the gate checked before the
 * route's S3 calls, so a replace, a DELETE or a course save may have come since. The render is a
 * transcode, or for a trimmed take an edit of its kept span marked as the take's (kept).
 */
export async function beginProcessing(start: ProcessingStart, pool: TransactionPool = db): Promise<ProcessingStarted> {
  const { assetId, renderId, contentKeyWrapped, lessonId, completedBy, kept } = checkedStart(start);
  checkPool(pool);
  return withTransaction(async (client) => {
    const pending = await lockedPending(client, lessonId, assetId);
    const status = await lockedStatus(client, assetId);
    if (status !== (completedBy === null ? "uploaded" : "uploading")) return rollBack<ProcessingStarted>({ ok: false, status });
    if (!pending) return rollBack<ProcessingStarted>(NOT_PENDING);
    if (completedBy !== null) {
      await moveLocked(assetId, "complete_checks_pass", client);
      await writeAudit([{ userId: completedBy.userId, action: "upload_complete", assetId, lessonId }], client);
    }
    await moveLocked(assetId, "transcode_submitted", client);
    // The take's edit is the server's own object, never the browser's (the TK design's D3).
    const render = kept === null ? { kind: "transcode", edit: null } as const : { kind: "edit", edit: takeEdit(kept) } as const;
    await insertRender({ renderId, assetId, ...render, contentKeyWrapped }, client);
    return commit<ProcessingStarted>({ ok: true });
  }, pool);
}
