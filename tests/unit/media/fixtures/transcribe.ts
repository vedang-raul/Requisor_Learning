import {
  BadRequestException, ConflictException, InternalFailureException, LimitExceededException, NotFoundException, TranscribeServiceException,
} from "@aws-sdk/client-transcribe";
import type { AssetStatus } from "@/lib/media/types";
import type { TranscribeSender } from "@/lib/media/transcribe";
import { lectureV1Outputs } from "@/lib/media/profiles/lecture-v1";
import { TEST_MEDIA_CONFIG } from "./config";
import { loose } from "./errors";
import { ASSET_ID, RENDER_ID } from "./lecture-v1-expected";
import { type CannedResponse, fakeS3, type SentCommand } from "./s3";

// Stand-ins for Amazon Transcribe in the automatic-captions tests (plan task 5.3a), and the
// statements of the caption job records. As with the S3 and MediaConvert stand-ins, nothing here
// can reach AWS: every request goes to a recorder or a capturing handler. The ids are made up.

export { ASSET_ID, RENDER_ID };

/** A caption job row's id, which also names its Transcribe job. */
export const JOB = "7d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6";
export const OTHER_JOB = "8e2f3a4b-5c6d-4e7f-9a81-92a3b4c5d6e7";
/** JOB's Transcribe job name under TEST_MEDIA_CONFIG's env, dev. */
export const JOB_NAME = `alma41-dev-${JOB}`;
/** The full-length copy's M4A, as lecture-v1 names it. */
export const AUDIO_KEY = lectureV1Outputs(TEST_MEDIA_CONFIG, ASSET_ID, RENDER_ID).audioKey;
/** The folder JOB writes into, and the two files Transcribe names after the job there. */
export const OUTPUT_KEY = `dev-test/assets/${ASSET_ID}/captions/auto/${JOB}/`;
export const VTT_KEY = `${OUTPUT_KEY}${JOB_NAME}.vtt`;
export const JSON_KEY = `${OUTPUT_KEY}${JOB_NAME}.json`;

/**
 * The message of every fake Transcribe error. Like AWS's own messages it names an ARN, the account
 * and the bucket, so a test can check that no core message repeats it. It never holds the code.
 */
export const TRANSCRIBE_ERROR_MESSAGE =
  "User: arn:aws:iam::111122223333:user/test-uploader is not authorized to perform transcribe:StartTranscriptionJob on bucket test-delivery";

/** A recorder fake: fakeS3's recorder (s3.ts), typed as the Transcribe client transcribe.ts takes. */
export type FakeTranscribe = { readonly client: TranscribeSender; readonly sent: readonly SentCommand[] };

/** Replies are queued per command class name, such as "GetTranscriptionJobCommand"; a queued Error is thrown. */
export function fakeTranscribe(replies: Readonly<Record<string, readonly unknown[]>> = {}): FakeTranscribe {
  const fake = fakeS3(replies);
  return { client: loose<TranscribeSender>(fake.client), sent: fake.sent };
}

type ModeledError = new (options: {
  readonly message: string;
  readonly $metadata: { readonly httpStatusCode: number };
}) => TranscribeServiceException;

// The errors Transcribe documents for the three job calls, each with a class of its own in the SDK.
const MODELED: Readonly<Record<string, ModeledError>> = {
  BadRequestException, ConflictException, InternalFailureException, LimitExceededException, NotFoundException,
};

/**
 * A Transcribe error as the SDK throws it: the code as its name, AWS's prose as its message, the
 * status in $metadata. Queued in fakeTranscribe, it makes that command fail.
 */
export function transcribeException(name: string, status: number): TranscribeServiceException {
  const $metadata = { httpStatusCode: status };
  if (Object.hasOwn(MODELED, name)) return new MODELED[name]({ message: TRANSCRIBE_ERROR_MESSAGE, $metadata });
  return new TranscribeServiceException({ name, $fault: status < 500 ? "client" : "server", $metadata, message: TRANSCRIBE_ERROR_MESSAGE });
}

const JSON_TYPE = "application/x-amz-json-1.1";

/** A Transcribe error reply as it comes over the wire: the AWS JSON 1.1 error shape. */
export const wireError = (name: string, status = 400): CannedResponse => ({
  status,
  headers: { "content-type": JSON_TYPE, "x-amzn-errortype": name },
  body: JSON.stringify({ __type: name, Message: TRANSCRIBE_ERROR_MESSAGE }),
});

/** A 200 reply with a JSON body, as Transcribe answers. */
export const jsonReply = (body: unknown): CannedResponse => ({ status: 200, headers: { "content-type": JSON_TYPE }, body: JSON.stringify(body) });

/** StartTranscriptionJob's reply for JOB. */
export const startReply = () => ({ TranscriptionJob: { TranscriptionJobName: JOB_NAME, TranscriptionJobStatus: "IN_PROGRESS" } });

/** GetTranscriptionJob's reply for JOB in a status, with any other fields of the job. */
export const jobReply = (status: unknown, changes: Readonly<Record<string, unknown>> = {}) => ({
  TranscriptionJob: { TranscriptionJobName: JOB_NAME, TranscriptionJobStatus: status, ...changes },
});

/** A GetObject body as the SDK gives it: it reads to bytes, and can be closed unread. */
export const bodyOf = (bytes: unknown) => ({ transformToByteArray: jest.fn(async () => bytes), destroy: jest.fn() });

/**
 * caption-jobs.ts's and full-length-copy.ts's statements, and caption-records.ts's write of an
 * automatic caption, with their whitespace folded as the fake client folds them.
 */
export const CAPTION_JOB_SQL = Object.freeze({
  copy: "SELECT id, duration_ms FROM media_renders WHERE asset_id = $1 AND kind = 'transcode' AND status = 'complete' "
    + "ORDER BY created_at, id LIMIT 1",
  assetCounts: "SELECT COUNT(*) FILTER (WHERE status IN ('starting', 'submitted')) AS active, "
    + "COUNT(*) FILTER (WHERE status <> 'skipped' AND created_at > NOW() - INTERVAL '24 hours') AS today, "
    + "GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE status <> 'skipped' AND created_at > NOW() - INTERVAL '24 hours') "
    + "+ INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms FROM media_caption_jobs WHERE asset_id = $1",
  jobsLock: "SELECT pg_advisory_xact_lock(5303, 1)",
  appCounts: "SELECT COUNT(*) AS today, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) + INTERVAL '24 hours' - NOW())) * 1000))::int "
    + "AS retry_ms FROM media_caption_jobs WHERE status <> 'skipped' AND created_at > NOW() - INTERVAL '24 hours'",
  insert: "INSERT INTO media_caption_jobs (id, asset_id, render_id, language, status, started_by) "
    + "VALUES ($1, $2, $3, $4, 'starting', $5) RETURNING created_at",
  skip: "INSERT INTO media_caption_jobs (id, asset_id, render_id, language, status, completed_at) "
    + "SELECT $1::uuid, $2::uuid, $3::uuid, $4, 'skipped', NOW() "
    + "WHERE NOT EXISTS (SELECT 1 FROM media_caption_jobs WHERE asset_id = $2) RETURNING id",
  latest: "SELECT j.id, j.asset_id, j.render_id, j.language, j.status, j.error_code, j.started_by, j.created_at, "
    + "(j.status IN ('starting', 'submitted') AND (j.checked_at IS NULL OR j.checked_at <= NOW() - INTERVAL '15 seconds')) AS claimable, "
    + "(j.status = 'starting' AND j.created_at <= NOW() - INTERVAL '600 seconds') AS starting_too_long, "
    + "(j.status = 'submitted' AND j.created_at <= NOW() - INTERVAL '21600 seconds') AS submitted_too_long, "
    + "(SELECT COUNT(*) FROM media_caption_jobs t WHERE t.asset_id = j.asset_id AND t.status <> 'skipped' "
    + "AND t.created_at > NOW() - INTERVAL '24 hours') AS attempts_today, "
    + "r.duration_ms AS copy_duration_ms "
    + "FROM media_caption_jobs j LEFT JOIN media_renders r ON r.id = j.render_id AND r.asset_id = j.asset_id "
    + "WHERE j.asset_id = $1 ORDER BY j.created_at DESC, j.id DESC LIMIT 1",
  claim: "UPDATE media_caption_jobs SET checked_at = NOW() WHERE id = $1 AND status IN ('starting', 'submitted') "
    + "AND (checked_at IS NULL OR checked_at <= NOW() - INTERVAL '15 seconds') RETURNING id",
  mark: "UPDATE media_caption_jobs SET status = 'submitted' WHERE id = $1 AND status = 'starting'",
  fail: "UPDATE media_caption_jobs SET status = 'failed', error_code = $2, completed_at = NOW() "
    + "WHERE id = $1 AND status IN ('starting', 'submitted')",
  failGone: "UPDATE media_caption_jobs SET status = 'failed', error_code = $2, completed_at = NOW() "
    + "WHERE id = $1 AND asset_id = $3 AND status IN ('starting', 'submitted')",
  lockJob: "SELECT status FROM media_caption_jobs WHERE id = $1 AND asset_id = $2 FOR UPDATE",
  finish: "UPDATE media_caption_jobs SET status = $2, completed_at = NOW() WHERE id = $1 AND status = 'submitted'",
  transcribed: "INSERT INTO media_captions (asset_id, language, label, source, file_id, cue_count, uploaded_by) "
    + "VALUES ($1, $2, $3, 'transcribe', $4, $5, NULL) ON CONFLICT (asset_id, language) DO NOTHING RETURNING file_id",
});

// The asset rows caption-records.test.ts tries, which it keeps to itself.

/** An asset that can take captions. */
export const READY = Object.freeze({ status: "ready", deleted_at: null });
/** Ten languages other than en, the most a video may have besides it. */
export const TEN_OTHERS: readonly string[] = Object.freeze(["ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"]);

const NOT_READY_STATUSES: readonly AssetStatus[] = [
  "awaiting_upload", "uploading", "uploaded", "processing", "failed", "rejected", "quarantined", "deleting", "deleted",
];
/** Every asset that can't take captions: each status but ready, a ready asset marked deleted, and none. */
export const NOT_READY: readonly (readonly [string, Readonly<Record<string, unknown>> | null])[] = Object.freeze([
  ...NOT_READY_STATUSES.map((status) => [`an asset that is ${status}`, { status, deleted_at: null }] as const),
  ["a ready asset marked deleted", { status: "ready", deleted_at: new Date("2026-12-05T09:00:00.000Z") }],
  ["no asset row", null],
]);
