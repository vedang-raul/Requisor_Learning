// The edit render of a lesson's live video, in the database (E1, decisions 5, 6 and 8): the one
// transaction that makes it. It locks the lesson's media row, then the asset (the media lock order,
// lesson-uploads.ts), counts the asset's renders as the retry does, and checks the kept spans
// against the first version's length. Only then does it make a queued kind 'edit' render that
// stores them, with its render row. The asset never moves: it stays ready on its current render,
// so learners keep that version while the edit renders. It is its own module because repository.ts
// opens no transaction and render-retry.ts keeps its one job. None of it calls AWS: the route sends
// CreateJob after the COMMIT (P15), so this module loads nothing from the AWS SDK
// (repository-boundary.test.ts).
import type { PoolClient } from "pg";
import { normalizeKeptSpans, readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { isAssetStatus } from "@/lib/media/state";
import type { AssetStatus } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import { writeAudit } from "./audit";
import type { QueryClient } from "./authorization";
import { checked, countOrNull, positiveOf, textOf, uuidOf, uuidOrNull } from "./fields";
import { lockLesson, renderCounts, RENDERS_PER_DAY } from "./render-retry";
import { insertRender } from "./repository";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** The edit's new render, with its content key wrapped for the render's own id (decision 18), who asked, and the kept spans. */
export type RenderEdit = {
  readonly renderId: string;
  readonly contentKeyWrapped: Uint8Array;
  readonly userId: number;
  /** As normalizeKeptSpans writes them: the render stores exactly what its job renders. */
  readonly kept: readonly KeptSpan[];
};

/**
 * Why an edit was refused. not_pending: no lesson has the video. not_live: it is a lesson's pending
 * upload, not its live video. render_in_progress: a render is still queued or submitted.
 * not_ready: the asset isn't ready on a current render. past_end: the last kept span ends more
 * than a second past the first version's length.
 */
export type EditRefusal = "not_pending" | "not_live" | "render_in_progress" | "not_ready" | "past_end";

/** The edit made, with what its job needs; a refusal; or the daily quota, with the wait until a render is free. */
export type EditResult =
  | { readonly ok: true; readonly lessonId: string; readonly sourceKey: string }
  | { readonly ok: false; readonly refused: EditRefusal }
  | { readonly ok: false; readonly refused: "quota"; readonly retryAfterMs: number };

type LockedAsset = { readonly status: AssetStatus; readonly sourceKey: string; readonly currentRenderId: string | null };

const LOCK_ASSET_SQL = "SELECT status, source_key, current_render_id FROM media_assets WHERE id = $1 FOR UPDATE";
// The first version's length: the duration_ms of the asset's oldest complete transcode, which is
// the original's up to the clip's end. The asset's own duration_ms won't do, since each edit that
// goes live overwrites it. This holds while every first version is uncut, which E2 must revisit.
const FIRST_LENGTH_SQL = `SELECT duration_ms FROM media_renders WHERE asset_id = $1 AND kind = 'transcode' AND status = 'complete'
  ORDER BY created_at, id LIMIT 1`;
// How far the last kept span may end past that length: frame rounding, and the tens of
// milliseconds an output's length differs from its input's (lecture-v1.ts).
const PAST_END_SLACK_MS = 1000;
const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag

const NOT_PENDING = Object.freeze({ ok: false, refused: "not_pending" } as const);
const NOT_LIVE = Object.freeze({ ok: false, refused: "not_live" } as const);
const IN_PROGRESS = Object.freeze({ ok: false, refused: "render_in_progress" } as const);
const NOT_READY = Object.freeze({ ok: false, refused: "not_ready" } as const);
const PAST_END = Object.freeze({ ok: false, refused: "past_end" } as const);

function checkPool(pool: unknown): void {
  if (typeof (pool as { readonly connect?: unknown } | null)?.connect !== "function") throw new TypeError("pool must have a connect function");
}

// The route sends only spans it read and normalized, so a list that breaks either rule is a bug.
function checkedKept(value: unknown): readonly KeptSpan[] {
  const spans = readKeptSpans(value);
  if (spans === null) throw new TypeError("edit.kept must be spans that readKeptSpans takes");
  // Normalizing only merges spans, so a list it leaves at the same length is already normalized.
  if (normalizeKeptSpans(spans).length !== spans.length) throw new TypeError("edit.kept must be normalized, as normalizeKeptSpans writes it");
  return spans;
}

function checkedEdit(value: unknown): RenderEdit {
  if (typeof value !== "object" || value === null) throw new TypeError("edit must be an object");
  const fields = value as Readonly<Record<string, unknown>>;
  const renderId = uuidOf("edit.renderId", fields.renderId);
  const wrapped = fields.contentKeyWrapped;
  if (!(wrapped instanceof Uint8Array) || wrapped.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`edit.contentKeyWrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  const userId = positiveOf("edit.userId", fields.userId);
  return { renderId, contentKeyWrapped: wrapped, userId, kept: checkedKept(fields.kept) };
}

async function lockAsset(client: QueryClient, assetId: string): Promise<LockedAsset> {
  const { rows } = await client.query(LOCK_ASSET_SQL, [assetId]);
  // The locked row's asset_id references the asset, so a missing asset is a fault.
  if (rows.length === 0) throw new Error("the live asset is missing under its lesson's lock");
  return {
    status: checked("status", rows[0].status, isAssetStatus, "must be an asset status"),
    sourceKey: textOf("source_key", rows[0].source_key),
    currentRenderId: uuidOrNull("current_render_id", rows[0].current_render_id),
  };
}

// No complete transcode counts as no length, like a null one: the route's bound at the cap stands.
async function firstLength(client: QueryClient, assetId: string): Promise<number | null> {
  const { rows } = await client.query(FIRST_LENGTH_SQL, [assetId]);
  return rows.length === 0 ? null : countOrNull("duration_ms", rows[0].duration_ms);
}

// The order of the refusals: an asset no lesson has and a pending upload before the asset's lock;
// then a running render, which a second Apply finds, before the asset's state; the quota; and last
// the length, which needs a read only an edit that may go ahead is worth.
async function editInTransaction(client: PoolClient, assetId: string, edit: RenderEdit): Promise<Settled<EditResult>> {
  const lesson = await lockLesson(client, assetId);
  if (lesson === null) return rollBack<EditResult>(NOT_PENDING);
  if (!lesson.live) return rollBack<EditResult>(NOT_LIVE);
  const asset = await lockAsset(client, assetId);
  const counts = await renderCounts(client, assetId);
  if (counts.active > 0) return rollBack<EditResult>(IN_PROGRESS);
  if (asset.status !== "ready" || asset.currentRenderId === null) return rollBack<EditResult>(NOT_READY);
  if (counts.today >= RENDERS_PER_DAY) {
    return rollBack<EditResult>({ ok: false, refused: "quota", retryAfterMs: positiveOf("retry_ms", counts.retryMs) });
  }
  const { renderId, contentKeyWrapped, userId, kept } = edit;
  const length = await firstLength(client, assetId);
  if (length !== null && kept[kept.length - 1].endMs > length + PAST_END_SLACK_MS) return rollBack<EditResult>(PAST_END);
  await insertRender({ renderId, assetId, kind: "edit", edit: { kept }, contentKeyWrapped }, client);
  await writeAudit([{ userId, action: "render", assetId, lessonId: lesson.lessonId }], client);
  return commit<EditResult>({ ok: true, lessonId: lesson.lessonId, sourceKey: asset.sourceKey });
}

/**
 * One transaction for an edit of the lesson's live video: the checks under the lesson's and the
 * asset's locks, then the queued edit render, storing the kept spans, and the caller's render row.
 * A refusal writes nothing, and the asset never moves. The route starts the render's job from the
 * original once this has committed.
 */
export async function editRender(assetId: string, edit: RenderEdit, pool: TransactionPool = db): Promise<EditResult> {
  const id = uuidOf("assetId", assetId);
  const checkedInput = checkedEdit(edit);
  checkPool(pool);
  return withTransaction((client) => editInTransaction(client, id, checkedInput), pool);
}
