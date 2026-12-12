// The edit render of a lesson's live video, in the database (E1, decisions 5, 6 and 8): the one
// transaction that makes it. It locks the lesson's media row, then the asset (the media lock order,
// lesson-uploads.ts), reads the asset's render counts and refuses at VERSIONS_PER_DAY edit renders
// in 24 hours, and checks the kept spans against the first version's length. Only then does it
// make a queued kind 'edit' render that stores them, and the editor's own state beside them when
// the edit has one (PTb), with its render row. Try again reads both back from the failed version:
// a damaged stored kept list is a fault, but a stored state readEditorState refuses reads as none,
// since it only helps a reopened editor and kept alone rebuilds the version. The asset never moves:
// it stays ready on its current render, so learners keep that version while the edit renders. It
// is its own module because repository.ts opens no transaction and render-retry.ts keeps its one
// job. None of it calls AWS: the route sends CreateJob after the COMMIT (P15), so this module loads
// nothing from the AWS SDK (repository-boundary.test.ts).
import type { PoolClient } from "pg";
import { normalizeKeptSpans, readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { readEditorState, type EditorState } from "@/lib/media/editor-state";
import { isAssetStatus } from "@/lib/media/state";
import type { AssetStatus } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import { writeAudit } from "./audit";
import type { QueryClient } from "./authorization";
import { checkClient, checked, countOf, countOrNull, positiveOf, textOf, uuidOf, uuidOrNull } from "./fields";
import { lockLesson, renderCounts } from "./render-retry";
import { insertRender } from "./repository";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** The edit's new render, with its content key wrapped for the render's own id (decision 18), who asked, the kept spans and the editor's state. */
export type RenderEdit = {
  readonly renderId: string;
  readonly contentKeyWrapped: Uint8Array;
  readonly userId: number;
  /** As normalizeKeptSpans writes them: the render stores exactly what its job renders. */
  readonly kept: readonly KeptSpan[];
  /** The editor's own state (PTa), stored beside kept for a reopened editor; null or left out stores none. */
  readonly editor?: EditorState | null;
  /** Try again's failed edit render, whose kept spans these are; left out for an edit the tutor just made. */
  readonly againOf?: string;
};

/**
 * Why an edit was refused. not_pending: no lesson has the video. not_live: it is a lesson's pending
 * upload, not its live video. render_in_progress: a render is still queued or submitted.
 * not_ready: the asset isn't ready on a current render. not_failed: Try again's render is no longer
 * the asset's newest, or no longer a failed edit. past_end: the last kept span ends more than a
 * second past the first version's length.
 */
export type EditRefusal = "not_pending" | "not_live" | "render_in_progress" | "not_ready" | "not_failed" | "past_end";

/** A live video's failed new version: its render's id, the kept spans it stored, and the editor's state it stored or null. */
export type FailedVersion = { readonly renderId: string; readonly kept: readonly KeptSpan[]; readonly editor: EditorState | null };

/** The edit made, with what its job needs; a refusal; or the daily limit of new versions, with the wait until the oldest is a day old. */
export type EditResult =
  | { readonly ok: true; readonly lessonId: string; readonly sourceKey: string }
  | { readonly ok: false; readonly refused: EditRefusal }
  | { readonly ok: false; readonly refused: "quota"; readonly retryAfterMs: number };

/**
 * At most this many new versions of one video in any 24 hours (editor.html:456 and :497): the
 * asset's edit renders, however each ended. The first processing and its retries have the retry's
 * count, RENDERS_PER_DAY in render-retry.ts, and none of them counts here: a transcode is no edit,
 * and a trimmed take's first version, an edit render marked origin "take", is left out by name
 * (the TK design's T8).
 */
export const VERSIONS_PER_DAY = 10;

type LockedAsset = { readonly status: AssetStatus; readonly sourceKey: string; readonly currentRenderId: string | null };
type Row = Readonly<Record<string, unknown>>;

const LOCK_ASSET_SQL = "SELECT status, source_key, current_render_id FROM media_assets WHERE id = $1 FOR UPDATE";
// The original's length: the duration_ms of the asset's oldest complete transcode, which is the
// original's up to the clip's end. That is a file's or a whole take's first version, or for a take
// the recorder trimmed its full-length copy (copy-render.ts), since that take's first version is an
// edit; until the copy completes there is none, and the route's bound at the cap stands. The asset's
// own duration_ms won't do, since each edit that goes live overwrites it.
const FIRST_LENGTH_SQL = `SELECT duration_ms FROM media_renders WHERE asset_id = $1 AND kind = 'transcode' AND status = 'complete'
  ORDER BY created_at, id LIMIT 1`;
// The asset's newest render, as media_renders_asset_idx serves it, and whether it is the one learners play.
const NEWEST_RENDER_SQL = `SELECT r.id, r.kind, r.status, r.edit, (r.id = a.current_render_id) IS TRUE AS is_current
  FROM media_renders r JOIN media_assets a ON a.id = r.asset_id
  WHERE r.asset_id = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT 1`;
// How far the last kept span may end past that length: frame rounding, and the tens of
// milliseconds an output's length differs from its input's (lecture-v1.ts).
const PAST_END_SLACK_MS = 1000;
const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag

const NOT_PENDING = Object.freeze({ ok: false, refused: "not_pending" } as const);
const NOT_LIVE = Object.freeze({ ok: false, refused: "not_live" } as const);
const IN_PROGRESS = Object.freeze({ ok: false, refused: "render_in_progress" } as const);
const NOT_READY = Object.freeze({ ok: false, refused: "not_ready" } as const);
const NOT_FAILED = Object.freeze({ ok: false, refused: "not_failed" } as const);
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

// Likewise the route sends only a state readEditorState gave it, so a state it refuses here is a bug.
function checkedEditor(value: unknown): EditorState | null {
  if (value === undefined || value === null) return null;
  const editor = readEditorState(value);
  if (editor === null) throw new TypeError("edit.editor must be null or a state that readEditorState takes");
  return editor;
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
  const againOf = fields.againOf === undefined ? undefined : uuidOf("edit.againOf", fields.againOf);
  return { renderId, contentKeyWrapped: wrapped, userId, kept: checkedKept(fields.kept), editor: checkedEditor(fields.editor), againOf };
}

const isFields = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

// A failed edit's stored cut list, { kept: [...] }, with the editor's state beside it when it stored one.
// kept is held to the rules an edit's own list is, since only lists that pass were stored. Unlike kept,
// a state readEditorState refuses reads as none and never throws: it only helps a reopened editor, and
// kept alone still makes the version again. kept is read first, so a damaged list throws before it.
function storedEdit(edit: unknown): Pick<FailedVersion, "kept" | "editor"> {
  const fields: Row = isFields(edit) ? edit : {};
  return { kept: checkedKept(fields.kept), editor: readEditorState(fields.editor) };
}

// Fails closed: any row but an edit that failed and is not current reads as no failed version.
function readFailedVersion(row: Row): FailedVersion | null {
  const failed = row.kind === "edit" && row.is_current === false && (row.status === "error" || row.status === "canceled");
  if (!failed) return null;
  return Object.freeze({ renderId: uuidOf("id", row.id), ...storedEdit(row.edit) });
}

async function newestFailedVersion(client: QueryClient, assetId: string): Promise<FailedVersion | null> {
  const { rows } = await client.query(NEWEST_RENDER_SQL, [assetId]);
  return rows.length === 0 ? null : readFailedVersion(rows[0]);
}

/**
 * The asset's newest render when it is an edit that failed and is not the current render, with the
 * kept spans and the editor's state it stored; null for any other asset. A failed edit whose id or
 * stored list is damaged throws a TypeError naming id or edit.kept, while a stored state that
 * readEditorState refuses reads as editor null, as no stored state does.
 */
export async function failedVersionOf(assetId: string, client: QueryClient = db): Promise<FailedVersion | null> {
  checkClient(client);
  return newestFailedVersion(client, uuidOf("assetId", assetId));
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
// then a running render, which a second Apply finds, before the asset's state; for Try again, its
// render no longer the newest failed one, so a stale Try again never spends one of the ten; the
// daily limit; and last the length, which needs a read only an edit that may go ahead is worth.
async function editInTransaction(client: PoolClient, assetId: string, edit: RenderEdit): Promise<Settled<EditResult>> {
  const lesson = await lockLesson(client, assetId);
  if (lesson === null) return rollBack<EditResult>(NOT_PENDING);
  if (!lesson.live) return rollBack<EditResult>(NOT_LIVE);
  const asset = await lockAsset(client, assetId);
  const counts = await renderCounts(client, assetId);
  if (counts.active > 0) return rollBack<EditResult>(IN_PROGRESS);
  if (asset.status !== "ready" || asset.currentRenderId === null) return rollBack<EditResult>(NOT_READY);
  const { renderId, contentKeyWrapped, userId, kept, editor, againOf } = edit;
  // Try again's render must still be the newest and still failed: another Try again, or a new edit, since the route read it makes this one stale.
  if (againOf !== undefined && (await newestFailedVersion(client, assetId))?.renderId !== againOf) return rollBack<EditResult>(NOT_FAILED);
  if (countOf("versions_today", counts.versionsToday) >= VERSIONS_PER_DAY) {
    return rollBack<EditResult>({ ok: false, refused: "quota", retryAfterMs: positiveOf("version_retry_ms", counts.versionRetryMs) });
  }
  const length = await firstLength(client, assetId);
  if (length !== null && kept[kept.length - 1].endMs > length + PAST_END_SLACK_MS) return rollBack<EditResult>(PAST_END);
  // kept first; with no state, { kept } alone, as every version made before the state was kept stored.
  await insertRender({ renderId, assetId, kind: "edit", edit: editor ? { kept, editor } : { kept }, contentKeyWrapped }, client);
  await writeAudit([{ userId, action: "render", assetId, lessonId: lesson.lessonId }], client);
  return commit<EditResult>({ ok: true, lessonId: lesson.lessonId, sourceKey: asset.sourceKey });
}

/**
 * One transaction for an edit of the lesson's live video: the checks under the lesson's and the
 * asset's locks, then the queued edit render, storing the kept spans and any editor's state, and
 * the caller's render row. A refusal writes nothing, and the asset never moves. The route starts
 * the render's job from the original once this has committed.
 */
export async function editRender(assetId: string, edit: RenderEdit, pool: TransactionPool = db): Promise<EditResult> {
  const id = uuidOf("assetId", assetId);
  const checkedInput = checkedEdit(edit);
  checkPool(pool);
  return withTransaction((client) => editInTransaction(client, id, checkedInput), pool);
}
