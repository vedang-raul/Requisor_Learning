// A caption job record for task 5.3b's tests: the status read's reconcile, the status body and Try
// again's route. The ids are 5.3a's (fixtures/transcribe.ts): JOB names the job and its Transcribe
// job, ASSET_ID is the video, and RENDER_ID is the full-length copy whose audio the job reads.
import type { CaptionJobRecord } from "@/lib/server/media/caption-jobs";
import { ASSET_ID, JOB, RENDER_ID } from "./transcribe";

/** The job row's id, which also names its Transcribe job. */
export const CAPTION_JOB_ID = JOB;
/** When the job row was made. */
export const JOB_CREATED = new Date("2026-12-09T15:00:00.000Z");

/**
 * A job as latestCaptionJob reads it, frozen: by default the video's first job, submitted on the
 * full-length copy by the status read, claimable and inside both time limits, the copy 10 minutes long.
 */
export function jobRecord(changes: Partial<CaptionJobRecord> = {}): CaptionJobRecord {
  return Object.freeze({
    id: CAPTION_JOB_ID, assetId: ASSET_ID, renderId: RENDER_ID, language: "en", status: "submitted", errorCode: null, startedBy: null,
    createdAt: JOB_CREATED.toISOString(), attemptsToday: 1, claimable: true, startingTooLong: false, submittedTooLong: false,
    copyDurationMs: 600_000, ...changes,
  });
}
