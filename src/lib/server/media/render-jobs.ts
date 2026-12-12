// A queued render's CreateJob (build 2.5b; plan task 2.5; pre-flight C27, C30 and K4d), sent under
// the render's single-flight claim once the transaction that made the render has committed (P15).
// The complete route calls it, and so do 2.6's retry and E1's edit. The job's ClientRequestToken is
// the render's id, and MediaConvert answers a CreateJob sent again with that token within a minute
// with the first job. A resend starts inside latestRender's 38 seconds and ends within this file's
// 12, so with 10 to spare for clocks it starts no second paid job.
import type { KeptSpan } from "@/lib/media/clips";
import { contentKeyHex } from "@/lib/media/content-keys";
import { startJob } from "@/lib/media/jobs";
import { buildLectureV1Job } from "@/lib/media/profiles/lecture-v1";
import { SETTINGS_RULE } from "@/lib/media/rules";
import type { MediaConfig } from "@/lib/media/types";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { mediaConvertClient } from "./clients";
import { uuidOf } from "./fields";
import { failRender, latestRender } from "./render-records";
import { markRenderChecked, markRenderSubmitted } from "./repository";
import { isMediaRoute, type MediaRoute } from "./route-gates";
import type { TransactionPool } from "./transaction";

/** The render whose job to start, with its plain content key, which never reaches the database. */
export type RenderJobInput = {
  readonly assetId: string;
  readonly renderId: string;
  /** The asset's original, which the job reads. */
  readonly sourceKey: string;
  readonly contentKey: Uint8Array;
  /** An edit render's kept spans, normalized: one input clip each in place of the cap clip (E1). */
  readonly kept?: readonly KeptSpan[];
  /** True for a video's full-length copy: the 360p rung and the M4A alone, at the cap clip (the TK design's D5). */
  readonly copy?: true;
};

/**
 * submitted: the render follows its job. claimed_elsewhere: another instance holds the render's
 * claim. moved_on: the render left queued before this call could change it. failed: CreateJob
 * refused the job or gave no id, so the render is error; a first transcode's asset failed with it,
 * and an edit's live asset stays ready on its current render.
 */
export type RenderJobOutcome = "submitted" | "claimed_elsewhere" | "moved_on" | "failed";

/** The shared pool, or one like it: the claim and the job id are single statements, a failure a transaction. */
export type RenderJobPool = QueryClient & TransactionPool;

const CONTENT_KEY_BYTES = 16; // AES-128
// CreateJob's bound, every try included: under the render's 15-second claim, so no second call can
// claim the render while this one still sends, and 38 + 12 + 10 is MediaConvert's 60-second token.
const CREATE_JOB_BOUND_MS = 12_000;

function checkedInput(value: unknown): RenderJobInput {
  if (typeof value !== "object" || value === null) throw new TypeError("input must be an object");
  const fields = value as Readonly<Record<string, unknown>>;
  const assetId = uuidOf("input.assetId", fields.assetId);
  const renderId = uuidOf("input.renderId", fields.renderId);
  if (typeof fields.sourceKey !== "string") throw new TypeError("input.sourceKey must be the asset's original key");
  const key = fields.contentKey;
  if (!(key instanceof Uint8Array) || key.length !== CONTENT_KEY_BYTES) {
    throw new TypeError(`input.contentKey must be the render's ${CONTENT_KEY_BYTES}-byte content key`);
  }
  const input = { assetId, renderId, sourceKey: fields.sourceKey, contentKey: key };
  // The profile checks kept and copy as it builds the job (Decision 4), before the claim.
  const withKept = fields.kept === undefined ? input : { ...input, kept: fields.kept as readonly KeptSpan[] };
  return fields.copy === undefined ? withKept : { ...withKept, copy: fields.copy as true };
}

function checkCall(cfg: unknown, route: unknown, pool: unknown): void {
  if (typeof cfg !== "object" || cfg === null) throw new TypeError(`cfg ${SETTINGS_RULE}`);
  if (!isMediaRoute(route)) throw new TypeError("route must be a media route's name");
  const { query, connect } = (pool ?? {}) as { readonly query?: unknown; readonly connect?: unknown };
  if (typeof query !== "function" || typeof connect !== "function") throw new TypeError("pool must have query and connect functions");
}

// K4d: a job id is adopted only by a render still queued with none. When another call adopted one
// first, only this same job counts as this render's; any other job runs untracked, so it is logged
// by event and route alone, as every line here is.
async function adoptJob(assetId: string, renderId: string, jobId: string, route: MediaRoute, pool: RenderJobPool): Promise<RenderJobOutcome> {
  if ((await markRenderSubmitted(renderId, jobId, pool)) !== null) return "submitted";
  const latest = await latestRender(assetId, pool);
  if (latest !== null && latest.renderId === renderId && latest.jobId === jobId) return "submitted";
  console.error(JSON.stringify({ event: "media_job_not_adopted", route }));
  return "moved_on";
}

/**
 * Starts the render's lecture-v1 job: claims the render's next check (15 seconds), sends CreateJob
 * for 12 seconds at most, then adopts the job id. A CreateJob that is refused, throws, runs out of
 * time or gives no id fails the render and moves a processing asset to failed with it (state.ts:69
 * and 53), so the tutor can retry; an edit's ready asset matches no such move and keeps its
 * current render. Runs outside any transaction.
 */
export async function startRenderJob(
  cfg: MediaConfig,
  input: RenderJobInput,
  route: MediaRoute,
  pool: RenderJobPool = db,
): Promise<RenderJobOutcome> {
  checkCall(cfg, route, pool);
  const { assetId, renderId, sourceKey, contentKey, kept, copy } = checkedInput(input);
  // Built before the claim, so a bad input claims nothing; the profile adds the clip's margin (K6a),
  // or clips an edit to its kept spans, and writes a copy's one rung and M4A.
  const job = buildLectureV1Job(cfg, {
    assetId, renderId, sourceKey, contentKeyHex: contentKeyHex(contentKey), maxDurationSeconds: cfg.maxDurationSeconds, kept, copy,
  });
  const mc = mediaConvertClient();
  if (!(await markRenderChecked(renderId, pool))) return "claimed_elsewhere";
  let jobId: string;
  try {
    ({ jobId } = await startJob(mc, job, { abortSignal: AbortSignal.timeout(CREATE_JOB_BOUND_MS) }));
  } catch {
    console.error(JSON.stringify({ event: "media_create_job_failed", route }));
    const failed = await failRender(
      { assetId, renderId, event: "create_job_refused_or_no_id", errorCode: "create_job_failed", assetTrigger: "job_error_or_canceled" },
      pool,
    );
    return failed.ok ? "failed" : "moved_on";
  }
  return adoptJob(assetId, renderId, jobId, route, pool);
}
