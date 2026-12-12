// Automatic captions for the lesson status read (plan task 5.3b, ARCHITECTURE.md 7.1). Dev gets no
// job events, so the status read, which a manager's open lesson polls every 5 seconds, starts each
// Transcribe job and moves it on, as it does for renders (reconcile.ts). With captions auto, a ready
// live video on a current render gets one automatic job, ever: a read makes a job only while the
// video has no job row at all, which createCaptionJob checks again under the asset's lock, and it
// refuses a video whose English is there, leaving a skipped row so that no read starts one after the
// tutor removes that file. Try again comes only through the POST (auto-captions/route.ts). Each later
// read moves the newest job on under its claim and one account-wide limiter, with no transaction open
// during an AWS call (P15). Output is cleaned by cleanCaptionText and put under a new id, and the
// tutor's file always wins. Only fixed codes are stored and logged, never AWS's text, a key, an id or
// caption text.
import { randomUUID } from "node:crypto";
import { deleteCaptionFile, putCaptionFile } from "@/lib/media/captions";
import { DeliveryTextError, deliveryObjectExists } from "@/lib/media/delivery";
import { lectureV1Outputs } from "@/lib/media/profiles/lecture-v1";
import type { S3Sender } from "@/lib/media/s3-client";
import { isAssetStatus } from "@/lib/media/state";
import {
  deleteCaptionJob, deleteCaptionJobOutputs, getCaptionJob, readCaptionJobVtt, startCaptionJob, type CaptionJobSnapshot,
} from "@/lib/media/transcribe";
import type { MediaConfig } from "@/lib/media/types";
import { createRateLimiter } from "@/lib/server/rate-limit";
import {
  AUTO_CAPTION_LANGUAGE, CAPTION_JOBS_PER_ASSET_PER_DAY, claimCaptionJob, createCaptionJob, failCaptionJob, finishCaptionJob, latestCaptionJob,
  markCaptionJobSubmitted, type CaptionJobError, type CaptionJobFinish, type CaptionJobRecord, type CaptionJobStatus,
} from "./caption-jobs";
import { captionBoundMs, cleanCaptionText, type CleanedCaption } from "./caption-text";
import { s3Sender, transcribeClient } from "./clients";
import { uuidOf, uuidOrNull } from "./fields";
import type { LiveVideoState } from "./lesson-media";
import type { ReconcileResult } from "./reconcile";
import { errorNameOf, type MediaRoute } from "./route-gates";
import { getMediaSettings } from "./settings";

/** What the reconcile needs of the live video: the status read's own fields, so it starts nothing for a video learners can't play. */
export type CaptionTarget = Pick<LiveVideoState, "assetId" | "status" | "currentRenderId">;
/** How a video's automatic captions stand, as the Captions area reads them (5.3d). */
export type AutoCaptionState = "none" | "making" | "made" | "no_speech" | "held" | "failed";
export type AutoCaptionsBody = { readonly state: AutoCaptionState; readonly language: string; readonly canTryAgain: boolean };

type AwsStep = "check_audio" | "start_caption_job" | "get_caption_job" | "read_caption" | "put_caption";
type CleanupStep = "delete_job" | "delete_outputs" | "delete_caption";
type Output = { readonly kind: "text"; readonly text: string } | { readonly kind: "no_speech" } | { readonly kind: "refused"; readonly reason: string };

const ROUTE: MediaRoute = "lesson_status";
// Transcribe's quotas are the account's, 25 Starts and 30 Gets a second, so every instance and every
// job share one count, kept in the shared database. A DeleteTranscriptionJob, whose own quota is 5 a
// second, follows only a Get that ended its job, at most one each, so Deletes keep to this limiter's
// pace: 5 in a one-second window, and up to 10 across a window's edge, as the window is fixed
// (rate-limit.ts). With at most 50 jobs a day they stay far under that quota, and a throttled
// Delete is logged and swallowed like any cleanup failure.
const transcribeLimiter = createRateLimiter(5, 1000, "media:transcribe");
const TRANSCRIBE_KEY = "account";
const CHANGED: ReconcileResult = Object.freeze({ changed: true });
const UNCHANGED: ReconcileResult = Object.freeze({ changed: false });
const AWS_FAILED = Symbol("aws_failed");
const LIMITED = Symbol("limited");
const NO_SPEECH: Output = Object.freeze({ kind: "no_speech" });
// A record, so the compiler insists on every status. skipped: the tutor's file won before any job
// ran, drawn as held (the main session's ruling).
const STATE_OF: Readonly<Record<CaptionJobStatus, AutoCaptionState>> = Object.freeze({
  starting: "making", submitted: "making", complete: "made", no_speech: "no_speech", held: "held", failed: "failed", skipped: "held",
});

// The app's JSON log line: the event, the route, and codes only, never an id, a key or AWS's text.
function log(level: "error" | "warn", event: string, details: Readonly<Record<string, string>> = {}): void {
  console[level](JSON.stringify({ event, route: ROUTE, ...details }));
}

function settingsOf(): MediaConfig {
  const settings = getMediaSettings();
  if (settings === null) throw new Error("The caption reconcile needs MEDIA_PIPELINE=on");
  return settings.media;
}

// A TypeError or RangeError is a fault in the call rather than AWS failing, so it is thrown on, as
// reconcile.ts's awsFailed does. Anything else is logged by the error's name alone.
function awsFailed(step: AwsStep, error: unknown): void {
  if (error instanceof TypeError || error instanceof RangeError) throw error;
  log("error", "media_aws_failed", { step, error: errorNameOf(error) });
}

async function awsCall<T>(step: AwsStep, call: () => Promise<T>): Promise<T | typeof AWS_FAILED> {
  try {
    return await call();
  } catch (error) {
    awsFailed(step, error);
    return AWS_FAILED;
  }
}

function checkedTarget(value: unknown): CaptionTarget {
  if (typeof value !== "object" || value === null) throw new TypeError("target must be an object");
  const fields = value as Readonly<Record<string, unknown>>;
  const assetId = uuidOf("target.assetId", fields.assetId);
  if (!isAssetStatus(fields.status)) throw new TypeError("target.status must be an asset status");
  const currentRenderId = uuidOrNull("target.currentRenderId", fields.currentRenderId);
  return Object.freeze({ assetId, status: fields.status, currentRenderId });
}

/**
 * Brings a live video's automatic captions one step on, for the lesson status read: starts its first job,
 * starts a job again, looks a starting row past 10 minutes up by name, or asks about a submitted one and
 * acts on the answer. Changes nothing outside captions auto, for a video that isn't ready on a current
 * render, for a job that has ended, and while another read holds the job's claim. AWS failing is logged
 * and changes nothing, so a later read tries again, except that a submitted job past 6 hours whose Get,
 * output read or caption put fails is failed as timed_out. Throws on a bad target, with the pipeline
 * off, and on a fault in a call (a TypeError or RangeError).
 */
export async function reconcileCaptions(target: CaptionTarget): Promise<ReconcileResult> {
  const cfg = settingsOf();
  const video = checkedTarget(target);
  if (cfg.captions !== "auto" || video.status !== "ready" || video.currentRenderId === null) return UNCHANGED;
  const job = await latestCaptionJob(video.assetId);
  if (job === null) return firstJob(cfg, video.assetId);
  const moving = job.status === "starting" || job.status === "submitted";
  if (!moving || !job.claimable || !(await claimCaptionJob(job.id))) return UNCHANGED;
  if (job.status === "starting") return job.startingTooLong ? lateStart(cfg, job) : started(cfg, job);
  return checkedJob(cfg, job);
}

// The row first, so a crash after the Start leaves a row that the next read starts again: its unique
// name makes that Start a ConflictException, which reads as started. createCaptionJob checks English
// itself, in its locked transaction, and leaves the skipped row there (the owner's rule). With
// translation on, a starting row comes with the video's caption languages' defaults (FB-LANGS C5), and
// the skipped row with none (RS-1).
async function firstJob(cfg: MediaConfig, assetId: string): Promise<ReconcileResult> {
  const made = await createCaptionJob({ assetId, startedBy: null, writeDefaults: cfg.translateCaptions });
  return made.kind === "created" ? started(cfg, made.job) : UNCHANGED;
}

// One limiter turn, a HEAD of the audio, then one Start, all outside any transaction. A failure
// leaves the row starting, so a later read starts it again.
async function started(cfg: MediaConfig, job: CaptionJobRecord): Promise<ReconcileResult> {
  if ((await transcribeLimiter.check(TRANSCRIBE_KEY)).limited) return UNCHANGED;
  // The full-length copy's audio, in the original's time like every caption file (decision 8).
  const { audioKey } = lectureV1Outputs(cfg, job.assetId, job.renderId);
  const found = await awsCall("check_audio", () => deliveryObjectExists(cfg, s3Sender(), audioKey));
  if (found === AWS_FAILED) return UNCHANGED;
  // A Start on missing audio could only fail at AWS, so none is sent (the ruling on no_audio).
  if (!found) return failed(job, "no_audio");
  const answer = await awsCall("start_caption_job", () => startCaptionJob(transcribeClient(), cfg, { jobId: job.id, assetId: job.assetId, audioKey }));
  if (answer === AWS_FAILED) return UNCHANGED;
  await markCaptionJobSubmitted(job.id);
  return CHANGED;
}

// A starting row past 10 minutes may have had its Start go through (the ruling on a late start), so
// one Get by name decides: a job Transcribe has is marked submitted for the next read to follow, with
// no second Start; NotFound fails the row; anything else leaves it for a later read.
async function lateStart(cfg: MediaConfig, job: CaptionJobRecord): Promise<ReconcileResult> {
  const answer = await snapshotOf(cfg, job);
  if (answer === LIMITED || answer === AWS_FAILED) return UNCHANGED;
  if (answer.status === "missing") return failed(job, "start_failed");
  await markCaptionJobSubmitted(job.id);
  return CHANGED;
}

// One limiter turn, then one Get for the row's own asset: LIMITED when the turn is refused, and
// AWS_FAILED, logged, when the Get fails.
async function snapshotOf(cfg: MediaConfig, job: CaptionJobRecord): Promise<CaptionJobSnapshot | typeof LIMITED | typeof AWS_FAILED> {
  if ((await transcribeLimiter.check(TRANSCRIBE_KEY)).limited) return LIMITED;
  return awsCall("get_caption_job", () => getCaptionJob(transcribeClient(), cfg, job.assetId, job.id));
}

// A submitted row whose claim this read won: one Get, and the answer acted on. A full limiter waits for
// a later read's turn; a Get that keeps failing is held to the same 6 hours as a job that runs on.
async function checkedJob(cfg: MediaConfig, job: CaptionJobRecord): Promise<ReconcileResult> {
  const answer = await snapshotOf(cfg, job);
  if (answer === LIMITED) return UNCHANGED;
  if (answer === AWS_FAILED) return stuck(job);
  switch (answer.status) {
    case "completed":
      return answer.outputMatches ? completed(cfg, job) : refusedOutput(cfg, job, "output_unexpected", "unexpected_uri");
    case "failed":
      // FailureReason can name buckets, keys and ARNs, so getCaptionJob never reads it (5.3a). Only
      // the read that failed the job deletes it: one that ended it first did its own cleanup.
      log("warn", "media_caption_job_error");
      if (await failCaptionJob(job.id, "transcribe_failed")) await cleanup("delete_job", () => deleteCaptionJob(transcribeClient(), cfg, job.id));
      return CHANGED;
    case "missing":
      // Nothing at AWS to delete.
      return failed(job, "transcribe_failed");
    default:
      // Queued or running: a running job can't be deleted, so a late one's outputs are the sweep's (Later).
      return stuck(job);
  }
}

// A job that still hasn't ended within 6 hours fails as timed_out, so the tutor gets an end and Try again.
function stuck(job: CaptionJobRecord): Promise<ReconcileResult> {
  return job.submittedTooLong ? failed(job, "timed_out") : Promise.resolve(UNCHANGED);
}

// The job's own .vtt, read by the row's asset and job, never by the URI AWS named. AWS writes no
// subtitle file for audio with no speech, and an empty one is the same.
async function readOutput(cfg: MediaConfig, s3: S3Sender, job: CaptionJobRecord): Promise<Output | typeof AWS_FAILED> {
  try {
    const read = await readCaptionJobVtt(cfg, s3, job.assetId, job.id);
    return read.kind === "missing" ? NO_SPEECH : read;
  } catch (error) {
    if (error instanceof DeliveryTextError) return error.reason === "empty" ? NO_SPEECH : Object.freeze({ kind: "refused", reason: error.reason });
    awsFailed("read_caption", error);
    return AWS_FAILED;
  }
}

// A read or put that keeps failing stays submitted, under its claim, until the 6 hours run out.
async function completed(cfg: MediaConfig, job: CaptionJobRecord): Promise<ReconcileResult> {
  const s3 = s3Sender();
  const read = await readOutput(cfg, s3, job);
  if (read === AWS_FAILED) return stuck(job);
  if (read.kind === "no_speech") return noSpeech(cfg, s3, job);
  if (read.kind === "refused") return refusedOutput(cfg, job, "output_refused", read.reason);
  // The copy's length, the time the cues are in (caption-text.ts's captionBoundMs).
  const cleaned = cleanCaptionText(read.text, captionBoundMs(job.copyDurationMs));
  if (cleaned.kind === "ok") return savedCaption(cfg, s3, job, cleaned);
  return cleaned.code === "caption_no_cues" ? noSpeech(cfg, s3, job) : refusedOutput(cfg, job, "output_refused", cleaned.code);
}

// moved: another read already ended the job and did its cleanup, so the job isn't ended twice.
async function noSpeech(cfg: MediaConfig, s3: S3Sender, job: CaptionJobRecord): Promise<ReconcileResult> {
  const finished = await finishCaptionJob({ jobId: job.id, assetId: job.assetId, caption: null });
  if (finished.kind !== "moved") await endJob(cfg, s3, job);
  return CHANGED;
}

// The reason is a caption check's code, a DeliveryTextProblem or unexpected_uri, never text. Only the
// read that failed the job ends it: one that ended it first did its own cleanup.
async function refusedOutput(cfg: MediaConfig, job: CaptionJobRecord, code: CaptionJobError, reason: string): Promise<ReconcileResult> {
  log("warn", "media_caption_output_refused", { reason });
  if (await failCaptionJob(job.id, code)) await endJob(cfg, s3Sender(), job);
  return CHANGED;
}

// The object is put before the job's transaction and deleted again unless it was saved, as the
// caption route's savedOrDeleted does.
async function savedCaption(cfg: MediaConfig, s3: S3Sender, job: CaptionJobRecord, cleaned: CleanedCaption): Promise<ReconcileResult> {
  // A new id for every caption, made here, never taken from AWS.
  const fileId = randomUUID();
  const put = await awsCall("put_caption", () => putCaptionFile(cfg, s3, job.assetId, fileId, cleaned.vtt));
  if (put === AWS_FAILED) return stuck(job);
  const dropNew = () => cleanup("delete_caption", () => deleteCaptionFile(cfg, s3, job.assetId, fileId));
  const finished = await finishedOrDropped({ jobId: job.id, assetId: job.assetId, caption: { fileId, cueCount: cleaned.cueCount } }, dropNew);
  // held: the tutor's file landed while the job ran and is kept; too_many, not_ready and moved keep nothing either.
  if (finished.kind !== "saved") await dropNew();
  if (finished.kind !== "moved") await endJob(cfg, s3, job);
  return CHANGED;
}

async function finishedOrDropped(input: Parameters<typeof finishCaptionJob>[0], dropNew: () => Promise<void>): Promise<CaptionJobFinish> {
  try {
    return await finishCaptionJob(input);
  } catch (error) {
    await dropNew();
    throw error;
  }
}

// After the commit, as the caption route's deleteCaptionAfter; job records otherwise stay at AWS for 90 days.
async function endJob(cfg: MediaConfig, s3: S3Sender, job: CaptionJobRecord): Promise<void> {
  await cleanup("delete_job", () => deleteCaptionJob(transcribeClient(), cfg, job.id));
  await cleanup("delete_outputs", () => deleteCaptionJobOutputs(cfg, s3, job.assetId, job.id));
}

async function failed(job: CaptionJobRecord, code: CaptionJobError): Promise<ReconcileResult> {
  await failCaptionJob(job.id, code);
  return CHANGED;
}

// After the commit, as the caption route's deleteCaptionAfter: a failure is logged by the error's
// name and swallowed.
async function cleanup(step: CleanupStep, call: () => Promise<void>): Promise<void> {
  try {
    await call();
  } catch (error) {
    log("error", "media_caption_cleanup_failed", { step, error: errorNameOf(error) });
  }
}

/**
 * How a video's automatic captions stand, as both routes answer them, frozen. canTryAgain only for a
 * failed job under 3 tries in 24 hours, to someone who may change the captions, while the video has
 * no caption in the job's language, which the POST would refuse. The app-wide 50 a day isn't known
 * here: the POST answers it.
 */
export function autoCaptionsBody(job: CaptionJobRecord | null, canChangeCaptions: boolean | null, captionLanguages: readonly string[]): AutoCaptionsBody {
  if (job === null) return Object.freeze({ state: "none", language: AUTO_CAPTION_LANGUAGE, canTryAgain: false });
  const canTryAgain = job.status === "failed" && job.attemptsToday < CAPTION_JOBS_PER_ASSET_PER_DAY && canChangeCaptions === true
    && !captionLanguages.includes(job.language);
  return Object.freeze({ state: STATE_OF[job.status], language: job.language, canTryAgain });
}
