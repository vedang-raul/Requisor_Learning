// The render reconcile (build 2.6a; plan task 2.6; pre-flight C36 to C40, K4b, K4d, K6a, K6c and
// K6d; ARCHITECTURE.md 8.3). Dev gets no job event, so the lesson status read (2.6b) runs this for
// the pending upload's newest render, the live video's new version (E3), or a trimmed take's
// full-length copy (the TK design's T10), whose ingest picks no poster, as it writes none. A render
// queued 10 minutes with no job id fails under its claim. A submitted render asks GetJob once per
// 15-second claim, at most twice a second app-wide. COMPLETE checks the outputs, then completeRender
// makes the asset ready on it, or stores the copy, a transcode completing on the ready asset,
// without moving it (go-live.ts, the TK design's T9). An output over the cap deletes the outputs;
// only an asset with no current render also loses its original and is rejected, so an over-cap
// copy fails alone, as an edit does. ERROR and CANCELED fail the render with fixed
// text. No transaction is open during an AWS call (P15). MEDIA_MAX_DURATION_SECONDS is read at
// check time, so it must not change while jobs run: lowered, it rejects (and deletes) a new upload
// over it whose job started under the old cap; raised, it passes a video cut 1 second past that.
import { deleteRenderObjects } from "@/lib/media/deletion";
import { DeliveryTextError, deliveryObjectExists, pickPosterKey, readDeliveryText } from "@/lib/media/delivery";
import { getJob, type JobSnapshot } from "@/lib/media/jobs";
import { isContainer, originalKey, renderPrefix } from "@/lib/media/keys";
import { PlaylistError } from "@/lib/media/playlist-syntax";
import { listRenditionPlaylists, listSegmentKeys, type RenditionPlaylist } from "@/lib/media/playlists";
import { isOverDurationCap, lectureV1Outputs } from "@/lib/media/profiles/lecture-v1";
import type { S3Sender } from "@/lib/media/s3-client";
import { isRenderStatus } from "@/lib/media/state";
import type { MediaConfig, RenderStatus } from "@/lib/media/types";
import { deleteOriginal } from "@/lib/media/uploads";
import { db } from "@/lib/server/db";
import { createRateLimiter } from "@/lib/server/rate-limit";
import type { QueryClient } from "./authorization";
import { mediaConvertClient, s3Sender } from "./clients";
import { jobIdOf, uuidOf } from "./fields";
import { completeRender, type FinishedRender } from "./go-live";
import { MASTER_PLAYLIST } from "./playback-links";
import { failRender, type FailedRenderTrigger } from "./render-records";
import { getAsset, markRenderChecked, type RenderErrorCode, type RenderFailure } from "./repository";
import { errorNameOf, type MediaRoute } from "./route-gates";
import { getMediaSettings } from "./settings";
import type { TransactionPool } from "./transaction";

/** The render to reconcile, as the lesson status read gives it for the asset's newest render. */
export type ReconcileTarget = {
  readonly assetId: string;
  readonly renderId: string;
  readonly status: RenderStatus;
  /** The job the render follows; null until CreateJob's id is adopted (K4d). */
  readonly jobId: string | null;
  /** Submitted, with its claim free: never checked, or last checked 15 seconds ago or more (C41). */
  readonly claimable: boolean;
  /** Queued with no job id for 10 minutes or more (C41). */
  readonly queuedTooLong: boolean;
  /** The asset's original, which an output over the cap deletes when it rejects the asset (K4b). */
  readonly sourceKey: string;
  /**
   * True for a trimmed take's full-length copy (the TK design's T10): it writes the 360p rung and the M4A alone, so its
   * ingest picks no poster. Left out for every other render.
   */
  readonly copy?: true;
};

/** changed: the render, and its asset with it, moved on, so the caller reads them again. */
export type ReconcileResult = { readonly changed: boolean };

/** The shared pool, or one like it: the claim is one statement, and each move a transaction. */
export type ReconcilePool = QueryClient & TransactionPool;

type AwsStep = "get_job" | "ingest" | "delete_outputs" | "delete_original";
type IngestStep = "master" | "rendition";

const ROUTE: MediaRoute = "lesson_status";
// GetJob's quota is the account's, so every instance and every render share one count, kept in the
// shared database whatever pool the caller passes.
const getJobLimiter = createRateLimiter(2, 1000, "media:getjob");
const GET_JOB_KEY = "account";
// go-live.ts stores at most this many rendition playlists.
const MAX_RENDITIONS = 32;
const CHANGED: ReconcileResult = Object.freeze({ changed: true });
const UNCHANGED: ReconcileResult = Object.freeze({ changed: false });
const AWS_FAILED = Symbol("aws_failed");

/** An output ingest refuses: the step and a reason code, never a key or the playlist's text. */
class IngestCheckError extends Error {
  readonly step: IngestStep;
  readonly reason: string;

  constructor(step: IngestStep, reason: string) {
    super(`the render's ${step} playlist failed ingest's checks`);
    this.name = "IngestCheckError";
    this.step = step;
    this.reason = reason;
  }
}

// The app's JSON log line: the event, the route, and codes only, never an id, a key or AWS's text.
function log(level: "error" | "warn", event: string, details: Readonly<Record<string, string | number | null>> = {}): void {
  console[level](JSON.stringify({ event, route: ROUTE, ...details }));
}

function checkPool(pool: unknown): void {
  const { query, connect } = (pool ?? {}) as { readonly query?: unknown; readonly connect?: unknown };
  if (typeof query !== "function" || typeof connect !== "function") throw new TypeError("pool must have query and connect functions");
}

function settingsOf(): MediaConfig {
  const settings = getMediaSettings();
  if (settings === null) throw new Error("The render reconcile needs MEDIA_PIPELINE=on");
  return settings.media;
}

// The asset's original under the settings' prefix, in a container an upload may declare.
function isOriginalOf(cfg: MediaConfig, assetId: string, key: unknown): key is string {
  if (typeof key !== "string") return false;
  const container = key.slice(key.lastIndexOf(".") + 1);
  return isContainer(container) && originalKey(cfg, assetId, container) === key;
}

const isFlag = (value: unknown): value is boolean => typeof value === "boolean";

function checkedTarget(cfg: MediaConfig, value: unknown): ReconcileTarget {
  if (typeof value !== "object" || value === null) throw new TypeError("target must be an object");
  const fields = value as Readonly<Record<keyof ReconcileTarget, unknown>>;
  const assetId = uuidOf("target.assetId", fields.assetId);
  const renderId = uuidOf("target.renderId", fields.renderId);
  const { status, claimable, queuedTooLong, sourceKey } = fields;
  if (!isRenderStatus(status)) throw new TypeError("target.status must be a render status");
  const jobId = fields.jobId === null ? null : jobIdOf("target.jobId", fields.jobId);
  if (status === "submitted" && jobId === null) throw new TypeError("target.jobId must be set for a submitted render");
  if (!isFlag(claimable)) throw new TypeError("target.claimable must be true or false");
  if (!isFlag(queuedTooLong)) throw new TypeError("target.queuedTooLong must be true or false");
  if (!isOriginalOf(cfg, assetId, sourceKey)) throw new TypeError("target.sourceKey must be the asset's original under the settings' key prefix");
  if (fields.copy !== undefined && fields.copy !== true) throw new TypeError("target.copy must be true or left out");
  const render = { assetId, renderId, status, jobId, claimable, queuedTooLong, sourceKey };
  return Object.freeze(fields.copy === true ? { ...render, copy: true } : render);
}

/**
 * Brings one render up to date with its job, for the lesson status read. Changes nothing for a
 * render with nothing to check, or whose claim another instance holds; AWS failing is logged and
 * changes nothing, so a later read tries again. Throws on a bad target or pool, with the pipeline
 * off, and on a fault in a call (a TypeError or RangeError).
 */
export async function reconcileRender(target: ReconcileTarget, pool: ReconcilePool = db): Promise<ReconcileResult> {
  checkPool(pool);
  const cfg = settingsOf();
  const render = checkedTarget(cfg, target);
  if (render.status === "queued" && render.queuedTooLong) return timedOut(render, pool);
  if (render.status === "submitted" && render.claimable) return checkedJob(cfg, render, pool);
  return UNCHANGED;
}

// Under the render's claim, so two reads fail it once; a render that left queued meanwhile loses the move.
async function timedOut(render: ReconcileTarget, pool: ReconcilePool): Promise<ReconcileResult> {
  if (!(await markRenderChecked(render.renderId, pool))) return UNCHANGED;
  return failed(render, "create_job_refused_or_no_id", "queued_timeout", "job_error_or_canceled", pool);
}

async function failed(
  render: ReconcileTarget, event: RenderFailure, errorCode: RenderErrorCode, assetTrigger: FailedRenderTrigger, pool: ReconcilePool,
): Promise<ReconcileResult> {
  const moved = await failRender({ assetId: render.assetId, renderId: render.renderId, event, errorCode, assetTrigger }, pool);
  return moved.ok ? CHANGED : UNCHANGED;
}

// K4d: the render keeps the job it follows, so nothing here adopts a job id, and getJob refuses a
// reply about any other job.
async function checkedJob(cfg: MediaConfig, render: ReconcileTarget, pool: ReconcilePool): Promise<ReconcileResult> {
  if (!(await markRenderChecked(render.renderId, pool))) return UNCHANGED;
  if ((await getJobLimiter.check(GET_JOB_KEY)).limited) return UNCHANGED;
  const mc = mediaConvertClient();
  // checkedTarget holds a submitted render to a job id.
  const job = await awsCall("get_job", () => getJob(mc, render.jobId as string));
  return job === AWS_FAILED ? UNCHANGED : settled(cfg, render, job, pool);
}

async function settled(cfg: MediaConfig, render: ReconcileTarget, job: JobSnapshot, pool: ReconcilePool): Promise<ReconcileResult> {
  switch (job.status) {
    case "COMPLETE":
      return completed(cfg, render, job.outputDurationMs, pool);
    case "ERROR":
      // K6d: MediaConvert's ErrorMessage can name buckets, keys and ARNs, so it is never read.
      log("error", "media_job_error", { errorCode: job.errorCode });
      return failed(render, "job_error", "job_error", "job_error_or_canceled", pool);
    case "CANCELED":
      return failed(render, "job_canceled", "job_canceled", "job_error_or_canceled", pool);
    default:
      return UNCHANGED; // SUBMITTED or PROGRESSING: still running
  }
}

// K6a b: GetJob gives no input length, but the clip ends a margin past the cap, so an upload over
// the cap gives an output over it. A length not given yet lets the render through, logged.
async function completed(cfg: MediaConfig, render: ReconcileTarget, durationMs: number | null, pool: ReconcilePool): Promise<ReconcileResult> {
  if (durationMs === null) log("warn", "media_duration_unknown");
  if (isOverDurationCap(durationMs, cfg.maxDurationSeconds)) return overCap(cfg, render, pool);
  const s3 = s3Sender();
  let done: FinishedRender;
  try {
    done = await readOutputs(cfg, s3, render, durationMs);
  } catch (error) {
    if (!(error instanceof IngestCheckError)) return awsFailed("ingest", error);
    log("error", "media_ingest_check_failed", { step: error.step, reason: error.reason });
    return failed(render, "job_error", "ingest_check_failed", "job_error_or_canceled", pool);
  }
  return (await completeRender(done, pool)).ok ? CHANGED : UNCHANGED;
}

// The outputs go first and a failed delete changes nothing (K4b). Only an asset with no current
// render then loses its original and is rejected; otherwise the render fails as a job error (E1g).
async function overCap(cfg: MediaConfig, render: ReconcileTarget, pool: ReconcilePool): Promise<ReconcileResult> {
  const asset = await getAsset(render.assetId, pool);
  if (asset === null || asset.currentRenderId === render.renderId) return UNCHANGED; // no row, or it went live meanwhile
  const s3 = s3Sender();
  const outputs = await awsCall("delete_outputs", () => deleteRenderObjects(cfg, s3, render.assetId, render.renderId));
  if (outputs === AWS_FAILED) return UNCHANGED;
  if (asset.currentRenderId !== null) return failed(render, "job_error", "duration_over_cap", "job_error_or_canceled", pool);
  if ((await awsCall("delete_original", () => deleteOriginal(cfg, s3, render.sourceKey))) === AWS_FAILED) return UNCHANGED;
  return failed(render, "job_error", "duration_over_cap", "duration_over_cap", pool);
}

// A TypeError or RangeError is a fault in the call rather than AWS failing, so it is thrown on, as
// route-gates.ts' awsFailure treats it. Anything else is logged by the error's name alone.
function awsFailed(step: AwsStep, error: unknown): ReconcileResult {
  if (error instanceof TypeError || error instanceof RangeError) throw error;
  log("error", "media_aws_failed", { step, error: errorNameOf(error) });
  return UNCHANGED;
}

async function awsCall<T>(step: AwsStep, call: () => Promise<T>): Promise<T | typeof AWS_FAILED> {
  try {
    return await call();
  } catch (error) {
    awsFailed(step, error);
    return AWS_FAILED;
  }
}

// The render's poster: the frame pickPosterKey picks, or for a full-length copy, which writes no
// posters (lecture-v1's copy, the TK design's T5), none, with nothing listed and nothing logged.
async function posterOf(cfg: MediaConfig, s3: S3Sender, render: ReconcileTarget, posterPrefix: string): Promise<string | null> {
  if (render.copy === true) return null;
  const posterKey = await pickPosterKey(cfg, s3, posterPrefix);
  if (posterKey === null) log("warn", "media_poster_missing");
  return posterKey;
}

// K6c: every key comes from the job's own Destinations (lectureV1Outputs) or from the master's
// checked URIs, never from GetJob. Renditions are read and checked one at a time, in the master's
// order, and stored by the bare names the master gives them, as the playlist route asks for them.
async function readOutputs(cfg: MediaConfig, s3: S3Sender, render: ReconcileTarget, durationMs: number | null): Promise<FinishedRender> {
  const { assetId, renderId } = render;
  const outputs = lectureV1Outputs(cfg, assetId, renderId);
  const prefix = renderPrefix(cfg, assetId, renderId);
  const masterPlaylist = await playlistText(cfg, s3, outputs.masterKey, "master");
  const renditions = renditionsOf(masterPlaylist, prefix);
  let texts: readonly (readonly [string, string])[] = [];
  for (const { uri, key } of renditions) {
    const text = await playlistText(cfg, s3, key, "rendition");
    checkedPlaylist("rendition", () => listSegmentKeys(text, prefix));
    texts = [...texts, [uri, text]];
  }
  const posterKey = await posterOf(cfg, s3, render, outputs.posterPrefix);
  if (!(await deliveryObjectExists(cfg, s3, outputs.audioKey))) log("warn", "media_audio_missing");
  return {
    assetId, renderId, masterPlaylist, mediaPlaylists: Object.fromEntries(texts), renditions: renditions.map(({ uri }) => uri), durationMs, posterKey,
  };
}

// The playlists go-live.ts stores, at most 32, none under the name the playlist route serves the
// stored master by (C40). The core's walk already refuses a master that names none.
function renditionsOf(master: string, prefix: string): readonly RenditionPlaylist[] {
  const renditions = checkedPlaylist("master", () => listRenditionPlaylists(master, prefix));
  if (renditions.length > MAX_RENDITIONS) throw new IngestCheckError("master", "rendition_count");
  if (renditions.some(({ uri }) => uri === MASTER_PLAYLIST)) throw new IngestCheckError("master", "names_master");
  return renditions;
}

// A playlist the render should have written: missing or unreadable text fails ingest's checks
// (C38), and any other S3 error is the caller's, so the render stays submitted.
async function playlistText(cfg: MediaConfig, s3: S3Sender, key: string, step: IngestStep): Promise<string> {
  const read = await readDeliveryText(cfg, s3, key).catch((error: unknown) => {
    throw ingestFailure(step, error);
  });
  if (read.kind === "missing") throw new IngestCheckError(step, "missing");
  return read.text;
}

function checkedPlaylist<T>(step: IngestStep, walk: () => T): T {
  try {
    return walk();
  } catch (error) {
    throw ingestFailure(step, error);
  }
}

// The core's refusals of an output's text become ingest's; any other error stays as it is.
function ingestFailure(step: IngestStep, error: unknown): unknown {
  return error instanceof PlaylistError || error instanceof DeliveryTextError ? new IngestCheckError(step, error.reason) : error;
}
