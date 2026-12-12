// A render's records for the job helper (build 2.5b; plan task 2.5; pre-flight C27 and C30): the
// asset's newest render, with the kept spans an edit's job clips to (the TK design's T7), and the
// one transaction that fails a render and moves a processing asset with it. No AWS call runs here:
// render-jobs.ts calls CreateJob between these, outside any transaction (P15), so this module loads
// nothing from the AWS SDK (repository-boundary.test.ts).
import { readKeptSpans, type KeptSpan } from "@/lib/media/clips";
import { isRenderStatus, type AssetTrigger, type JobEventKind } from "@/lib/media/state";
import type { RenderStatus } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { checkClient, checked, jobIdOf, uuidOf } from "./fields";
import {
  RENDER_ERROR_MESSAGES, transitionAsset, transitionRender, type Moved, type RenderErrorCode, type RenderFailure,
} from "./repository";
import { commit, rollBack, withTransaction, type TransactionPool } from "./transaction";

/** The asset's newest render, as the complete route resumes it. */
export type LatestRender = {
  readonly renderId: string;
  readonly status: RenderStatus;
  readonly jobId: string | null;
  /** The render's content key, wrapped for its own id (decision 18); a copy the caller may keep. */
  readonly contentKeyWrapped: Buffer;
  /**
   * Queued with no job id and made under 38 seconds ago, by the database's clock. A CreateJob sent
   * again then, which render-jobs.ts ends within 12 seconds, still falls in MediaConvert's 1-minute
   * window for the render's ClientRequestToken, which answers with the first job rather than
   * starting a second one.
   */
  readonly resendable: boolean;
  /**
   * The kept spans the render's job clips the original to: null for a transcode; for an edit, the
   * list it stored, a trimmed take's one span or a version's many. A resend sends them again, so
   * it is the job the render was made for.
   */
  readonly kept: readonly KeptSpan[] | null;
};

/**
 * The asset moves that go with a failed render: failed (state.ts:53), or rejected for a first
 * version over the cap (54). Both start from processing, so an edit's ready asset makes neither and
 * stays on its current render.
 */
export type FailedRenderTrigger = Extract<AssetTrigger, "job_error_or_canceled" | "duration_over_cap">;

/** A render to fail and the asset move that goes with it. */
export type FailedRender = {
  readonly assetId: string;
  readonly renderId: string;
  readonly event: RenderFailure;
  readonly errorCode: RenderErrorCode;
  readonly assetTrigger: FailedRenderTrigger;
};

// 38 seconds to start a resend, plus render-jobs.ts's 12-second bound on CreateJob, leave 10 of
// MediaConvert's 60 as a margin for the clocks and the request's travel.
const LATEST_SQL = `SELECT id, status, job_id, content_key_wrapped, kind, edit,
    (status = 'queued' AND job_id IS NULL AND created_at > NOW() - INTERVAL '38 seconds') AS resendable
  FROM media_renders WHERE asset_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`;
// The asset first, then the render the update locks: the media lock order (lesson-uploads.ts).
const LOCK_SQL = `SELECT a.id FROM media_assets a JOIN media_renders r ON r.asset_id = a.id
  WHERE a.id = $1 AND r.id = $2 FOR UPDATE OF a`;
const WRAPPED_KEY_BYTES = 45; // content-keys.ts: version, nonce, ciphertext and tag
const FAILURES: readonly JobEventKind[] = ["create_job_refused_or_no_id", "job_error", "job_canceled"];
const ASSET_TRIGGERS: readonly AssetTrigger[] = ["job_error_or_canceled", "duration_over_cap"];
const LOST: Moved<RenderStatus> = Object.freeze({ ok: false, reason: "lost_the_race" });

type Row = Readonly<Record<string, unknown>>;

function wrappedOf(value: unknown): Buffer {
  if (!(value instanceof Uint8Array) || value.length !== WRAPPED_KEY_BYTES) {
    throw new TypeError(`content_key_wrapped must be the ${WRAPPED_KEY_BYTES}-byte wrapped key`);
  }
  return Buffer.from(value);
}

// A render's kept spans: none for a transcode; for an edit, its stored cut list's kept key, a take's
// edit and a version's alike. Only lists readKeptSpans took were stored, so one it can't read is a fault.
function keptOf(kind: unknown, edit: unknown): readonly KeptSpan[] | null {
  if (kind === "transcode") return null;
  if (kind !== "edit") throw new TypeError("kind must be transcode or edit");
  const kept = typeof edit === "object" && edit !== null && !Array.isArray(edit) ? readKeptSpans((edit as Row).kept) : null;
  if (kept === null) throw new TypeError("edit must be an edit render's cut list, with kept spans that readKeptSpans takes");
  return kept;
}

function readRender(row: Row): LatestRender {
  return Object.freeze({
    renderId: uuidOf("id", row.id),
    status: checked("status", row.status, isRenderStatus, "must be a render status"),
    jobId: row.job_id === null ? null : jobIdOf("job_id", row.job_id),
    contentKeyWrapped: wrappedOf(row.content_key_wrapped),
    resendable: checked("resendable", row.resendable, (value): value is boolean => typeof value === "boolean", "must be true or false"),
    kept: keptOf(row.kind, row.edit),
  });
}

/** The asset's newest render, or null when it has none. */
export async function latestRender(assetId: string, client: QueryClient = db): Promise<LatestRender | null> {
  const id = uuidOf("assetId", assetId);
  checkClient(client);
  const { rows } = await client.query(LATEST_SQL, [id]);
  return rows.length === 0 ? null : readRender(rows[0]);
}

function checkedFailure(value: unknown): FailedRender {
  if (typeof value !== "object" || value === null) throw new TypeError("failure must be an object");
  const fields = value as Row;
  const assetId = uuidOf("failure.assetId", fields.assetId);
  const renderId = uuidOf("failure.renderId", fields.renderId);
  const { event, errorCode, assetTrigger } = fields;
  if (!FAILURES.includes(event as JobEventKind)) {
    throw new TypeError("failure.event must be create_job_refused_or_no_id, job_error or job_canceled");
  }
  if (typeof errorCode !== "string" || !Object.hasOwn(RENDER_ERROR_MESSAGES, errorCode)) {
    throw new TypeError("failure.errorCode must be a render error code");
  }
  if (!ASSET_TRIGGERS.includes(assetTrigger as AssetTrigger)) {
    throw new TypeError("failure.assetTrigger must be job_error_or_canceled or duration_over_cap");
  }
  return {
    assetId, renderId, event: event as RenderFailure, errorCode: errorCode as RenderErrorCode, assetTrigger: assetTrigger as FailedRenderTrigger,
  };
}

/**
 * Fails the render and moves its asset along with it, in one transaction under the asset's lock
 * (C30). Nothing changes when the render isn't the asset's or has already moved on. An asset
 * that has already moved on keeps where it is, and the render's failure still stands.
 */
export async function failRender(failure: FailedRender, pool: TransactionPool = db): Promise<Moved<RenderStatus>> {
  const { assetId, renderId, event, errorCode, assetTrigger } = checkedFailure(failure);
  if (typeof (pool as { readonly connect?: unknown } | null)?.connect !== "function") throw new TypeError("pool must have a connect function");
  return withTransaction(async (client) => {
    const { rows } = await client.query(LOCK_SQL, [assetId, renderId]);
    if (rows.length === 0) return rollBack(LOST);
    const moved = await transitionRender(renderId, event, { errorCode }, client);
    if (!moved.ok) return rollBack(moved);
    await transitionAsset(assetId, assetTrigger, client);
    return commit(moved);
  }, pool);
}
