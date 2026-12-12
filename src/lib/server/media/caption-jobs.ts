// Automatic captions' job records (plan task 5.3a, ARCHITECTURE.md 7.1): one media_caption_jobs row
// per Amazon Transcribe job, from the moment it is about to start until it ends. Each row is written
// by one statement or one transaction, and no AWS call runs here: this module loads nothing from the
// AWS SDK (repository-boundary.test.ts), and 5.3b makes its Transcribe and S3 calls between these
// statements. Every transaction locks the asset's row first (caption-records.ts's lockReadyAsset),
// then the app-wide advisory lock or the job's row, so caption files and caption jobs keep one lock
// order. A read claims a job for 15 seconds before it asks AWS about it, as renders are claimed
// (repository.ts). error_code holds only CAPTION_JOB_ERRORS, never Transcribe's own text.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { addTranscribedCaption, captionFor, checkedTranscribedCaption, lockReadyAsset, type TranscribedCaption } from "./caption-records";
import { writeDefaultSettings } from "./caption-settings";
import { checkClient, checked, countOf, countOrNull, idOrNull, isCaptionLanguage, isoOf, positiveOf, uuidOf } from "./fields";
import { fullLengthCopy } from "./full-length-copy";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/**
 * Where a caption job is. starting and submitted are active; skipped ran no job, because the tutor's
 * own English was there when the video was checked (the main session's ruling).
 */
export type CaptionJobStatus = "starting" | "submitted" | "complete" | "no_speech" | "held" | "failed" | "skipped";

/**
 * Why a caption job failed: the app's own fixed codes, never Transcribe's text. no_audio (task 5.3b):
 * the full-length copy's M4A was not there when the job was to start, so no job was paid for.
 */
export type CaptionJobError = "start_failed" | "transcribe_failed" | "output_unexpected" | "output_refused" | "timed_out" | "video_gone" | "no_audio";

/** Every status, in the order of the table's CHECK. */
export const CAPTION_JOB_STATUSES: readonly CaptionJobStatus[] = Object.freeze([
  "starting", "submitted", "complete", "no_speech", "held", "failed", "skipped",
]);

/** The statuses of a job that can still move: the one-active index covers these, and only these can be claimed. */
export const ACTIVE_CAPTION_JOB_STATUSES: readonly CaptionJobStatus[] = Object.freeze(["starting", "submitted"]);

/** Every code a failed job may hold. A list, so 5.3b can add one. */
export const CAPTION_JOB_ERRORS: readonly CaptionJobError[] = Object.freeze([
  "start_failed", "transcribe_failed", "output_unexpected", "output_refused", "timed_out", "video_gone", "no_audio",
]);

/** The caption list's code for the language every job transcribes (Transcribe's en-US), and its name. */
export const AUTO_CAPTION_LANGUAGE = "en";
export const AUTO_CAPTION_LABEL = "English";

/** At most this many jobs per video in any 24 hours, failed ones included (split Q6 (a)). */
export const CAPTION_JOBS_PER_ASSET_PER_DAY = 3;
/** At most this many jobs across the app in any 24 hours: the one cap on a paid service. */
export const CAPTION_JOBS_PER_DAY = 50;
/**
 * A job still starting this long after its row was made may never have reached Transcribe: a Start
 * that went through but was never marked submitted looks the same.
 */
export const CAPTION_JOB_START_LIMIT_MS = 600_000;
/** A job still submitted this long after its row was made has run too long. */
export const CAPTION_JOB_TIMEOUT_MS = 21_600_000;

/** A media_caption_jobs row as the app reads it, with the flags the database's clock works out. */
export type CaptionJobRecord = {
  readonly id: string;
  readonly assetId: string;
  readonly renderId: string;
  readonly language: string;
  readonly status: CaptionJobStatus;
  readonly errorCode: CaptionJobError | null;
  readonly startedBy: number | null;
  readonly createdAt: string;
  /** The video's rows from the last 24 hours that started a job: this one counts unless skipped or older. */
  readonly attemptsToday: number;
  /** Active, and no read has claimed it in the last 15 seconds. */
  readonly claimable: boolean;
  readonly startingTooLong: boolean;
  readonly submittedTooLong: boolean;
  /** The length of the copy whose audio the job read, null while unknown. */
  readonly copyDurationMs: number | null;
};

/**
 * What createCaptionJob did: created, or why not; limit carries the wait until a slot frees. exists
 * answers only the status read's own job (startedBy null), for an asset that has a job row already.
 */
export type CaptionJobStart =
  | { readonly kind: "created"; readonly job: CaptionJobRecord }
  | { readonly kind: "not_ready" | "no_copy" | "has_captions" | "active" | "exists" }
  | { readonly kind: "limit"; readonly retryAfterMs: number };

/** What finishCaptionJob did. moved: another read already ended the job, so nothing was written. */
export type CaptionJobFinish = { readonly kind: "saved" | "held" | "too_many" | "no_speech" | "not_ready" | "moved" };

type Row = Readonly<Record<string, unknown>>;
/**
 * A job to make: writeDefaults is translation's switch (FB-LANGS C5), on which a video's first job row that starts
 * a job comes with its caption languages' defaults (a skipped row comes with none: RS-1).
 */
type JobRequest = { readonly assetId: string; readonly startedBy: number | null; readonly writeDefaults: boolean };
type FinishRequest = { readonly jobId: string; readonly assetId: string; readonly caption: TranscribedCaption | null };

// Jobs that started one: a skipped row ran no job, so neither cap counts it.
const COUNTED = "status <> 'skipped' AND created_at > NOW() - INTERVAL '24 hours'";
// The same filter on the newest job's own count, whose subquery names its table t.
const COUNTED_T = "t.status <> 'skipped' AND t.created_at > NOW() - INTERVAL '24 hours'";
// Each wait is worked out by the database's clock, as render-retry.ts's: until the oldest counted
// job is 24 hours old, in whole milliseconds and never under 1.
const ASSET_COUNTS_SQL = `SELECT COUNT(*) FILTER (WHERE status IN ('starting', 'submitted')) AS active,
    COUNT(*) FILTER (WHERE ${COUNTED}) AS today,
    GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${COUNTED}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms
  FROM media_caption_jobs WHERE asset_id = $1`;
// Two-key form: apart from the one-key locks of course-catalog.ts and the notes route, and from
// ai-semaphore.ts's class. Held to the commit, so two videos can't both take the last slot.
const JOBS_LOCK_SQL = "SELECT pg_advisory_xact_lock(5303, 1)";
const APP_COUNTS_SQL = `SELECT COUNT(*) AS today,
    GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) + INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms
  FROM media_caption_jobs WHERE ${COUNTED}`;
// The status read's one job per asset, ever (task 5.3b), checked again under the asset's lock.
const ANY_JOB_SQL = "SELECT 1 FROM media_caption_jobs WHERE asset_id = $1 LIMIT 1";
// checked_at stays NULL, so a new row is claimable at once.
const INSERT_SQL = `INSERT INTO media_caption_jobs (id, asset_id, render_id, language, status, started_by)
  VALUES ($1, $2, $3, $4, 'starting', $5) RETURNING created_at`;
// The skip's own lock on the asset's row: at once when the caller already holds it, and no row for
// an asset that isn't there, which no foreign key refuses.
const SKIP_LOCK_SQL = "SELECT 1 FROM media_assets WHERE id = $1 FOR UPDATE";
// One statement, so the row goes in only while the asset has no caption job row at all. A bare
// parameter in the SELECT list takes its column's type, as $4 does; the ids are cast to state
// theirs, since $2 is also compared in NOT EXISTS.
const SKIP_SQL = `INSERT INTO media_caption_jobs (id, asset_id, render_id, language, status, completed_at)
  SELECT $1::uuid, $2::uuid, $3::uuid, $4, 'skipped', NOW()
  WHERE NOT EXISTS (SELECT 1 FROM media_caption_jobs WHERE asset_id = $2)
  RETURNING id`;
// The newest job, as media_caption_jobs_asset_idx serves it, with its flags by the database's clock.
// Both time limits run from created_at, and the SQL takes them from the constants.
const LATEST_SQL = `SELECT j.id, j.asset_id, j.render_id, j.language, j.status, j.error_code, j.started_by, j.created_at,
    (j.status IN ('starting', 'submitted') AND (j.checked_at IS NULL OR j.checked_at <= NOW() - INTERVAL '15 seconds')) AS claimable,
    (j.status = 'starting' AND j.created_at <= NOW() - INTERVAL '${CAPTION_JOB_START_LIMIT_MS / 1000} seconds') AS starting_too_long,
    (j.status = 'submitted' AND j.created_at <= NOW() - INTERVAL '${CAPTION_JOB_TIMEOUT_MS / 1000} seconds') AS submitted_too_long,
    (SELECT COUNT(*) FROM media_caption_jobs t WHERE t.asset_id = j.asset_id AND ${COUNTED_T}) AS attempts_today,
    r.duration_ms AS copy_duration_ms
  FROM media_caption_jobs j LEFT JOIN media_renders r ON r.id = j.render_id AND r.asset_id = j.asset_id
  WHERE j.asset_id = $1 ORDER BY j.created_at DESC, j.id DESC LIMIT 1`;
// The single-flight claim on a job's check, at most once in 15 seconds, as MARK_CHECKED_SQL claims a render.
const CLAIM_SQL = `UPDATE media_caption_jobs SET checked_at = NOW()
  WHERE id = $1 AND status IN ('starting', 'submitted')
    AND (checked_at IS NULL OR checked_at <= NOW() - INTERVAL '15 seconds')
  RETURNING id`;
const MARK_SQL = "UPDATE media_caption_jobs SET status = 'submitted' WHERE id = $1 AND status = 'starting'";
const FAIL_SQL = `UPDATE media_caption_jobs SET status = 'failed', error_code = $2, completed_at = NOW()
  WHERE id = $1 AND status IN ('starting', 'submitted')`;
// The finish's own fail runs before any statement ties the job to the asset, so it names the asset too.
const FAIL_GONE_SQL = `UPDATE media_caption_jobs SET status = 'failed', error_code = $2, completed_at = NOW()
  WHERE id = $1 AND asset_id = $3 AND status IN ('starting', 'submitted')`;
const LOCK_JOB_SQL = "SELECT status FROM media_caption_jobs WHERE id = $1 AND asset_id = $2 FOR UPDATE";
const FINISH_SQL = "UPDATE media_caption_jobs SET status = $2, completed_at = NOW() WHERE id = $1 AND status = 'submitted'";

const NOT_READY = Object.freeze({ kind: "not_ready" } as const);
const NO_COPY = Object.freeze({ kind: "no_copy" } as const);
const HAS_CAPTIONS = Object.freeze({ kind: "has_captions" } as const);
const ACTIVE = Object.freeze({ kind: "active" } as const);
const EXISTS = Object.freeze({ kind: "exists" } as const);
const FINISHED: Readonly<Record<CaptionJobFinish["kind"], CaptionJobFinish>> = Object.freeze({
  saved: Object.freeze({ kind: "saved" }),
  held: Object.freeze({ kind: "held" }),
  too_many: Object.freeze({ kind: "too_many" }),
  no_speech: Object.freeze({ kind: "no_speech" }),
  not_ready: Object.freeze({ kind: "not_ready" }),
  moved: Object.freeze({ kind: "moved" }),
});

const LANGUAGE_RULE = "must be a BCP 47 tag in its usual case, such as en";
const BOOLEAN_RULE = "must be true or false";
const ERROR_CODE_RULE = "must be a caption job error code on a failed job, and null on any other";

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isStatus = (value: unknown): value is CaptionJobStatus =>
  typeof value === "string" && (CAPTION_JOB_STATUSES as readonly string[]).includes(value);
const isErrorCode = (value: unknown): value is CaptionJobError =>
  typeof value === "string" && (CAPTION_JOB_ERRORS as readonly string[]).includes(value);

// A failed row holds one of the app's codes and every other row none, so a damaged row is refused.
function errorCodeOf(status: CaptionJobStatus, value: unknown): CaptionJobError | null {
  if (status === "failed" ? isErrorCode(value) : value === null) return value as CaptionJobError | null;
  throw new TypeError(`error_code ${ERROR_CODE_RULE}`);
}

function readJob(row: Row): CaptionJobRecord {
  const status = checked("status", row.status, isStatus, "must be a caption job status");
  return Object.freeze({
    id: uuidOf("id", row.id),
    assetId: uuidOf("asset_id", row.asset_id),
    renderId: uuidOf("render_id", row.render_id),
    language: checked("language", row.language, isCaptionLanguage, LANGUAGE_RULE),
    status,
    errorCode: errorCodeOf(status, row.error_code),
    startedBy: idOrNull("started_by", row.started_by),
    createdAt: isoOf("created_at", row.created_at),
    attemptsToday: countOf("attempts_today", row.attempts_today),
    claimable: checked("claimable", row.claimable, isBoolean, BOOLEAN_RULE),
    startingTooLong: checked("starting_too_long", row.starting_too_long, isBoolean, BOOLEAN_RULE),
    submittedTooLong: checked("submitted_too_long", row.submitted_too_long, isBoolean, BOOLEAN_RULE),
    copyDurationMs: countOrNull("copy_duration_ms", row.copy_duration_ms),
  });
}

// The input is checked before a connection is taken: 5.3b builds it, so a bad one is a bug.
function checkedRequest(value: unknown): JobRequest {
  if (typeof value !== "object" || value === null) throw new TypeError("input must be an object with an assetId, a startedBy and writeDefaults");
  const input = value as Row;
  const assetId = uuidOf("input.assetId", input.assetId);
  // null for a job the status read starts by itself.
  const startedBy = input.startedBy === null ? null : positiveOf("input.startedBy", input.startedBy);
  const writeDefaults = checked("input.writeDefaults", input.writeDefaults, isBoolean, BOOLEAN_RULE);
  return { assetId, startedBy, writeDefaults };
}

// An aggregate without GROUP BY always answers one row; a missing one reads as a damaged one.
const firstRow = (rows: readonly Row[]): Row => rows[0] ?? {};

// The wait the database worked out, read strictly: a count at the cap always has a counted job.
const limitOf = (row: Row): CaptionJobStart => Object.freeze({ kind: "limit", retryAfterMs: positiveOf("retry_ms", row.retry_ms) });

// The video's cap, then the app's under its lock; null when both have room, with the video's count.
async function capRefusal(client: PoolClient, assetId: string): Promise<{ readonly refusal: CaptionJobStart | null; readonly today: number }> {
  const counts = firstRow((await client.query(ASSET_COUNTS_SQL, [assetId])).rows);
  if (countOf("active", counts.active) > 0) return { refusal: ACTIVE, today: 0 };
  const today = countOf("today", counts.today);
  if (today >= CAPTION_JOBS_PER_ASSET_PER_DAY) return { refusal: limitOf(counts), today };
  await client.query(JOBS_LOCK_SQL);
  const app = firstRow((await client.query(APP_COUNTS_SQL)).rows);
  if (countOf("today", app.today) >= CAPTION_JOBS_PER_DAY) return { refusal: limitOf(app), today };
  return { refusal: null, today };
}

async function createInTransaction(client: PoolClient, { assetId, startedBy, writeDefaults }: JobRequest): Promise<Settled<CaptionJobStart>> {
  if (!(await lockReadyAsset(client, assetId))) return rollBack<CaptionJobStart>(NOT_READY);
  // The status read saw no job row before this lock, but another read's job may have started and
  // ended since: its one job per asset, ever, is held here. A POST's Try again follows a failed job;
  // a POST reads the job rows only while translation is on, to tell its video's first job.
  const firstJob = startedBy === null || writeDefaults ? (await client.query(ANY_JOB_SQL, [assetId])).rows.length === 0 : false;
  if (startedBy === null && !firstJob) return rollBack<CaptionJobStart>(EXISTS);
  const copy = await fullLengthCopy(assetId, client);
  if (copy === null) return rollBack<CaptionJobStart>(NO_COPY);
  // A file of either source: a tutor's English always wins, and an automatic one is already done.
  if ((await captionFor(assetId, AUTO_CAPTION_LANGUAGE, client)) !== null) {
    if (startedBy !== null) return rollBack<CaptionJobStart>(HAS_CAPTIONS);
    // The status read's own first job leaves a skipped row, so no later read starts a job after the
    // tutor removes that file (the owner's rule, task 5.3b). A POST writes nothing. The skipped row writes
    // no caption languages' defaults (RS-1, 12 Dec: the approved Q3 default): this English was there before
    // the video's first job, so the video reads English alone (Q3, decision 11) and a tutor's tick starts Spanish.
    await markCaptionsSkipped(client, assetId, copy.renderId);
    return commit<CaptionJobStart>(HAS_CAPTIONS);
  }
  const { refusal, today } = await capRefusal(client, assetId);
  if (refusal !== null) return rollBack(refusal);
  // FB-LANGS C5 (design 3.3): while translation is on, a video's first job row that starts a job comes with
  // its caption languages' defaults, after every check and just before the row. ON CONFLICT DO NOTHING
  // keeps a row a settings change or a translation wrote first.
  if (writeDefaults && firstJob) await writeDefaultSettings(client, assetId);
  const id = randomUUID();
  const { rows } = await client.query(INSERT_SQL, [id, assetId, copy.renderId, AUTO_CAPTION_LANGUAGE, startedBy]);
  const job: CaptionJobRecord = Object.freeze({
    id, assetId, renderId: copy.renderId, language: AUTO_CAPTION_LANGUAGE, status: "starting", errorCode: null, startedBy,
    createdAt: isoOf("created_at", firstRow(rows).created_at), attemptsToday: today + 1, claimable: true,
    startingTooLong: false, submittedTooLong: false, copyDurationMs: copy.durationMs,
  });
  return commit<CaptionJobStart>(Object.freeze({ kind: "created", job }));
}

/**
 * Makes a starting job row in one transaction: the asset's row locked first and refused unless it is
 * ready and not deleted, then the status read's own job (startedBy null) refused as exists for an
 * asset with any job row, then refused with no full-length copy, with an English caption of either
 * source, with an active job, and at either cap, in that order. A refusal writes nothing, except that
 * the status read's own job refused for English leaves one skipped row. A second active job is the
 * one-active index's error, thrown after the rollback, never a refusal. With writeDefaults, translation's
 * switch, a video's first job row that starts a job comes with its caption languages' defaults in the same
 * transaction (FB-LANGS C5); its skipped row comes with none (RS-1).
 */
export async function createCaptionJob(
  input: { readonly assetId: string; readonly startedBy: number | null; readonly writeDefaults: boolean },
  pool: TransactionPool = db,
): Promise<CaptionJobStart> {
  const request = checkedRequest(input);
  return withTransaction((client) => createInTransaction(client, request), pool);
}

/** The asset's newest caption job, or null when it has none. */
export async function latestCaptionJob(assetId: string, client: QueryClient = db): Promise<CaptionJobRecord | null> {
  checkClient(client);
  const { rows } = await client.query(LATEST_SQL, [uuidOf("assetId", assetId)]);
  return rows.length === 0 ? null : readJob(rows[0]);
}

/** Claims an active job for one check of AWS: true only when no read claimed it in the last 15 seconds. */
export async function claimCaptionJob(jobId: string, client: QueryClient = db): Promise<boolean> {
  checkClient(client);
  const { rows } = await client.query(CLAIM_SQL, [uuidOf("jobId", jobId)]);
  return rows.length === 1;
}

/** Moves a starting job to submitted once Transcribe has it; a job that already moved stays as it is. */
export async function markCaptionJobSubmitted(jobId: string, client: QueryClient = db): Promise<void> {
  checkClient(client);
  await client.query(MARK_SQL, [uuidOf("jobId", jobId)]);
}

/**
 * Fails a job that is still active with one of the app's codes and the end time: true when it did,
 * false when the job had already moved on, which stays as it is (task 5.3b: its ender cleans up).
 */
export async function failCaptionJob(jobId: string, code: CaptionJobError, client: QueryClient = db): Promise<boolean> {
  checkClient(client);
  const id = uuidOf("jobId", jobId);
  const given: unknown = code;
  if (!isErrorCode(given)) throw new TypeError("code must be a caption job error code");
  // FAIL_SQL names one job by its primary key, so it changes one row or none.
  const { rowCount } = await client.query(FAIL_SQL, [id, given]);
  return rowCount === 1;
}

/**
 * Records that no automatic job will start for the asset, because the tutor's own English was there
 * when the video was checked (the main session's ruling): one skipped row, inside the caller's
 * transaction, only when the asset has no caption job row at all. It takes the asset's row lock
 * itself first, so the row is never written beside a starting row another transaction has not yet
 * committed, and throws, writing nothing, for an asset with no row. marked when it wrote the row,
 * exists when the asset already had one.
 */
export async function markCaptionsSkipped(client: PoolClient, assetId: string, renderId: string): Promise<"marked" | "exists"> {
  checkClient(client);
  const asset = uuidOf("assetId", assetId);
  const render = uuidOf("renderId", renderId);
  if ((await client.query(SKIP_LOCK_SQL, [asset])).rows.length === 0) throw new TypeError("assetId must name a media asset that has a row");
  const { rows } = await client.query(SKIP_SQL, [randomUUID(), asset, render, AUTO_CAPTION_LANGUAGE]);
  return rows.length === 0 ? "exists" : "marked";
}

function checkedFinish(value: unknown): FinishRequest {
  if (typeof value !== "object" || value === null) throw new TypeError("input must be an object with a jobId, an assetId and a caption");
  const input = value as Row;
  const jobId = uuidOf("input.jobId", input.jobId);
  const assetId = uuidOf("input.assetId", input.assetId);
  const given = input.caption;
  if (given === null) return { jobId, assetId, caption: null };
  if (typeof given !== "object") throw new TypeError("input.caption must be null or an object with a fileId and a cueCount");
  const { fileId, cueCount } = given as Row;
  const caption = checkedTranscribedCaption({ assetId, language: AUTO_CAPTION_LANGUAGE, label: AUTO_CAPTION_LABEL, fileId, cueCount });
  return { jobId, assetId, caption };
}

async function finishInTransaction(client: PoolClient, { jobId, assetId, caption }: FinishRequest): Promise<Settled<CaptionJobFinish>> {
  if (!(await lockReadyAsset(client, assetId))) {
    await client.query(FAIL_GONE_SQL, [jobId, "video_gone", assetId]);
    return commit(FINISHED.not_ready);
  }
  // Only a job still submitted is finished: one another read already ended keeps what it has.
  const { rows } = await client.query(LOCK_JOB_SQL, [jobId, assetId]);
  if (rows.length === 0 || rows[0].status !== "submitted") return rollBack(FINISHED.moved);
  if (caption === null) {
    await client.query(FINISH_SQL, [jobId, "no_speech"]);
    return commit(FINISHED.no_speech);
  }
  const added = await addTranscribedCaption(client, caption);
  await client.query(FINISH_SQL, [jobId, added === "saved" ? "complete" : "held"]);
  return commit(FINISHED[added]);
}

/**
 * Ends a submitted job in one transaction, under the asset's lock and then the job's: saved, with
 * its caption listed as an automatic one; held or too_many, when English already has a file or the
 * video has 10 other languages, a tutor's file never replaced; no_speech, when Transcribe heard
 * none. not_ready fails the job as video_gone when the video is no longer ready; moved writes nothing
 * when another read already ended it.
 */
export async function finishCaptionJob(
  input: { readonly jobId: string; readonly assetId: string; readonly caption: { readonly fileId: string; readonly cueCount: number } | null },
  pool: TransactionPool = db,
): Promise<CaptionJobFinish> {
  const request = checkedFinish(input);
  return withTransaction((client) => finishInTransaction(client, request), pool);
}
