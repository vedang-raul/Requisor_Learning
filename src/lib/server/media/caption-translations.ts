// Machine translations' records (FB-LANGS, design 3.1, 3.3 and 3.4): one media_caption_translations row per
// attempt to translate a video's captions in its spoken language into one ticked language. Each write is one
// statement or one transaction, and no AWS call runs here: this module loads nothing from the AWS SDK
// (repository-boundary.test.ts), and the translation step and its run make their S3 and Translate calls
// between these statements. Every transaction locks the asset's row first (caption-records.ts's
// lockReadyAsset), then the video's settings row, then an attempt's row, then the app-wide characters lock
// (5303, 2), so caption files, settings and translations keep one lock order. Each attempt reserves its
// characters (char_count) against the day's 500,000; sent_chars, raised before each call, is what it may
// have been billed for, and an attempt that ends without completing keeps only that. A run holds a 90-second
// lease (checked_at), refreshed only while its video is a lesson's live video (else it ends video_gone); one
// whose lease ran out has stopped, and is ended by a compare-and-set on that lease, then restarted, put back
// on due, or only ended. error_code holds only TRANSLATION_ERRORS, never AWS's text.
// Nothing here logs. A language's starting attempt is always its newest: createTranslation inserts a row only
// while none is starting (step 6 comes before too long's insert), and the one-starting index holds it.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { type AutoLanguage, isAutoLanguage, OWN_NAMES } from "@/lib/media/auto-languages";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { addTranscribedCaption, hasCaptionJob, lockReadyAsset, replaceTranslatedCaption } from "./caption-records";
import { type CaptionSettings, lockSettings, MADE_BEFORE_SETTINGS, putDue, takeDue, writeDefaultSettings } from "./caption-settings";
import {
  CAPTION_CUES_MAX, CAPTION_LANGUAGES_MAX, checkClient, checked, countOf, idOrNull, isCaptionLanguage, isoOf, positiveOf, uuidOf, uuidOrNull,
} from "./fields";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** Where an attempt is: starting while its run runs; complete, held (unticked, removed, or no room) or failed once it ended. */
export type TranslationStatus = "starting" | "complete" | "held" | "failed";

/** Why an attempt failed: the app's own fixed codes, never AWS's text. */
export type TranslationError = "translate_failed" | "output_unexpected" | "output_refused" | "store_failed" | "timed_out" | "video_gone" | "too_long";

/** Every status, in the order of the table's CHECK. */
export const TRANSLATION_STATUSES: readonly TranslationStatus[] = Object.freeze(["starting", "complete", "held", "failed"]);

/** Every code a failed attempt may hold. */
export const TRANSLATION_ERRORS: readonly TranslationError[] = Object.freeze([
  "translate_failed", "output_unexpected", "output_refused", "store_failed", "timed_out", "video_gone", "too_long",
]);

/**
 * The codes that take Try again away (U3): the same source would be refused again before anything is sent.
 * output_refused keeps it while tries are left, as English's does (L5's note).
 */
export const NO_TRY_AGAIN_ERRORS: readonly TranslationError[] = Object.freeze(["too_long"]);

/** At most this many attempts per language per video in any 24 hours, every status counted (decision 9). */
export const TRANSLATIONS_PER_LANGUAGE_PER_DAY = 3;
/** At most this many characters reserved in any 24 hours, counted in this database (risk 7). */
export const TRANSLATION_CHARS_PER_DAY = 500_000;
/**
 * A run refreshes its lease before every call, the put and the finish, and also every 30 s while the put runs or a
 * batch waits for a limiter turn (caption-translate-run.ts's LEASE_RENEW_MS); one this long unrefreshed has stopped.
 */
export const TRANSLATION_LEASE_MS = 90_000;

/** A media_caption_translations row as the app reads it, with the lease flag the database's clock works out. */
export type TranslationRecord = {
  readonly id: string;
  readonly assetId: string;
  /** The language translated into. */
  readonly language: AutoLanguage;
  /** The spoken language when the attempt started. */
  readonly sourceLanguage: AutoLanguage;
  /** The spoken language's file the source was read from. */
  readonly sourceFileId: string;
  /** Translate again's file, its compare-and-set; null for a first translation or Try again. */
  readonly replacesFileId: string | null;
  readonly status: TranslationStatus;
  readonly errorCode: TranslationError | null;
  /** The characters reserved: the batches' total while starting or complete, what was sent once it ended otherwise. */
  readonly charCount: number;
  /** The characters sent so far, never more than charCount. */
  readonly sentChars: number;
  /** The file a complete attempt made; null on any other. */
  readonly fileId: string | null;
  /** The file the tutor last saved from it in the caption editor, following it through editor saves. */
  readonly savedFileId: string | null;
  /** The tutor who pressed Try again or Translate again; null for the step's own start. */
  readonly startedBy: number | null;
  readonly createdAt: string;
  /** A starting attempt whose lease ran out: its run has stopped. */
  readonly leaseExpired: boolean;
};

/** What the translation step reads of one language (design 3.4): its newest attempt, today's count, and the newest from the current source. */
export type LanguageTranslations = {
  readonly language: AutoLanguage;
  readonly newest: TranslationRecord;
  /** The language's attempts from the last 24 hours, every status counted. */
  readonly attemptsToday: number;
  /** The newest attempt from the given source file, for the precedence's too long check; null for none. */
  readonly fromSource: TranslationRecord | null;
};

/** What starts an attempt: the step's start of a due language (startedBy null), or a tutor's Try again or Translate again. */
export type TranslationRequest = {
  readonly assetId: string;
  /** The language to translate into: ticked, and not the spoken one. */
  readonly language: AutoLanguage;
  /** The spoken language's caption file the source was read from. */
  readonly sourceFileId: string;
  /** The characters the batches send (caption-translation.ts's translationChars): the reservation. */
  readonly charCount: number;
  /** The tutor who pressed; null for the step's start, whose kind is found under the lock. */
  readonly startedBy: number | null;
  /** Translate again's file; null for Try again, and always null for the step's start. */
  readonly replacesFileId: string | null;
};

/**
 * Why an attempt didn't start: the video isn't ready; the language isn't ticked or is the spoken one; the
 * step's start found it off due; the spoken language's file changed or went since the source was read; the
 * language holds a file the start may not replace (any file for a first translation or Try again, another or
 * none for a Translate again); an attempt is starting; the source is too long for one day's characters; the
 * video holds 10 languages; the language's 3 tries in 24 hours are used, with the wait until one frees; or
 * the day's characters would pass 500,000.
 */
export type TranslationRefusal =
  | { readonly kind: "not_ready" | "not_ticked" | "not_due" | "source_changed" | "source_gone" | "file_changed" | "active" | "too_long" | "too_many" | "characters" }
  | { readonly kind: "tries"; readonly retryAfterMs: number };

/** What createTranslation did: created the starting attempt, or why not. */
export type TranslationStart = { readonly kind: "created"; readonly translation: TranslationRecord } | TranslationRefusal;

/**
 * What restartTranslation did with a stopped run: moved (the lease was refreshed since the read, or the
 * attempt ended: nothing written), restarted, or ended it, either deferred (back on due, for a passing
 * condition) or only ended.
 */
export type TranslationRestart =
  | { readonly kind: "moved" }
  | { readonly kind: "restarted"; readonly translation: TranslationRecord }
  | { readonly kind: "deferred" | "ended"; readonly refusal: TranslationRefusal };

/**
 * What finishTranslation did: saved, with the file it replaced for the caller to delete after the commit
 * (null when it replaced none); held or too_many (back on due), the new file kept by no row; video_gone,
 * failed; moved, nothing written, since the attempt had already ended. Every outcome but saved leaves the
 * new object for the caller to delete.
 */
export type TranslationFinish =
  | { readonly kind: "saved"; readonly replacedFileId: string | null }
  | { readonly kind: "held" | "too_many" | "video_gone" | "moved" };

type Row = Readonly<Record<string, unknown>>;
type Held = { readonly language: string; readonly fileId: string };
type Kind = { readonly replacesFileId: string | null; readonly startedBy: number | null };
type Start = TranslationRequest;
// The step's start of a due language, a tutor's press, or a stopped run's restart (which skips only the due test).
type Mode = "due" | "press" | "restart";
type Restart = { readonly id: string; readonly sourceFileId: string; readonly charCount: number };
type Finish = { readonly id: string; readonly assetId: string; readonly fileId: string; readonly cueCount: number };
type Stopped = { readonly language: AutoLanguage; readonly replacesFileId: string | null; readonly startedBy: number | null };
type SimpleRefusal = Exclude<TranslationRefusal["kind"], "tries">;

const DAY = "created_at > NOW() - INTERVAL '24 hours'";
const LEASE = `INTERVAL '${TRANSLATION_LEASE_MS / 1000} seconds'`;
// What ends an attempt that isn't complete: the reservation lowered to what was sent, never raised (sent_chars <= char_count).
const LOWERED = "char_count = LEAST(char_count, sent_chars), completed_at = NOW()";

// caption-records.ts's read of the video's caption files, under the asset's lock.
const HELD_SQL = "SELECT language, file_id FROM media_captions WHERE asset_id = $1";
// The language's newest attempt, as media_caption_translations_asset_idx serves it: an automatic start's kind.
const NEWEST_SQL = `SELECT status, error_code, replaces_file_id, started_by FROM media_caption_translations
  WHERE asset_id = $1 AND language = $2 ORDER BY created_at DESC, id DESC LIMIT 1`;
// Steps 6 and 7 in one read: whether an attempt is starting, and the attempts of the last 24 hours, every
// status counted, with the wait until the oldest is 24 hours old, by the database's clock, in whole
// milliseconds and never under 1, as caption-jobs.ts works out its own.
const COUNTS_SQL = `SELECT COUNT(*) FILTER (WHERE status = 'starting') AS active,
    COUNT(*) FILTER (WHERE ${DAY}) AS today,
    GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE ${DAY}) + INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms
  FROM media_caption_translations WHERE asset_id = $1 AND language = $2`;
// Nothing was sent, so nothing is reserved; the row persists, so no read after a restart reads that source again.
const TOO_LONG_SQL = `INSERT INTO media_caption_translations (id, asset_id, language, source_language, source_file_id, replaces_file_id,
    status, error_code, char_count, sent_chars, started_by, completed_at)
  VALUES ($1, $2, $3, $4, $5, $6, 'failed', 'too_long', 0, 0, $7, NOW())`;
// Two-key form, beside caption-jobs.ts's (5303, 1). Held to the commit, so two videos can't both take the last characters.
const CHARS_LOCK_SQL = "SELECT pg_advisory_xact_lock(5303, 2)";
// Every attempt's reservation: a running one at its whole file, an ended one at what it sent.
const DAY_SUM_SQL = `SELECT COALESCE(SUM(char_count), 0) AS chars FROM media_caption_translations WHERE ${DAY}`;
// sent_chars takes its default, 0; checked_at starts the lease.
const INSERT_SQL = `INSERT INTO media_caption_translations (id, asset_id, language, source_language, source_file_id, replaces_file_id,
    status, char_count, started_by, checked_at)
  VALUES ($1, $2, $3, $4, $5, $6, 'starting', $7, $8, NOW()) RETURNING created_at`;
const ATTEMPT_COLUMNS = `t.id, t.asset_id, t.language, t.source_language, t.source_file_id, t.replaces_file_id, t.status, t.error_code,
    t.char_count, t.sent_chars, t.file_id, t.saved_file_id, t.started_by, t.created_at,
    (t.status = 'starting' AND t.checked_at IS NOT NULL AND t.checked_at <= NOW() - ${LEASE}) AS lease_expired`;
const LATEST_SQL = `SELECT DISTINCT ON (t.language) ${ATTEMPT_COLUMNS},
    (SELECT COUNT(*) FROM media_caption_translations c WHERE c.asset_id = t.asset_id AND c.language = t.language
      AND c.created_at > NOW() - INTERVAL '24 hours') AS attempts_today
  FROM media_caption_translations t WHERE t.asset_id = $1 ORDER BY t.language, t.created_at DESC, t.id DESC`;
const FROM_SOURCE_SQL = `SELECT DISTINCT ON (t.language) ${ATTEMPT_COLUMNS}
  FROM media_caption_translations t WHERE t.asset_id = $1 AND t.source_file_id = $2 ORDER BY t.language, t.created_at DESC, t.id DESC`;
// Review finding K1: the attempt's video is still a lesson's video, by a looser form of getLiveMedia's test (review
// finding R2): a lesson_media row names it and it is ready and not deleted, with no check of the lesson, the course,
// the university or the render, so a run on a video the app still shows is never ended. Replacing a lecture video only
// detaches the old one (go-live.ts: it stays ready), and a course save that drops the lesson deletes its lesson_media
// row, so the row is what tells; its unique asset_id serves the read. Not covered: a row a course save left behind
// for a deleted lesson (lesson-uploads.ts's C34) still counts, so a run on that video is not stopped.
const LIVE_VIDEO = `EXISTS (SELECT 1 FROM lesson_media m JOIN media_assets a ON a.id = m.asset_id
    WHERE m.asset_id = media_caption_translations.asset_id AND a.status = 'ready' AND a.deleted_at IS NULL)`;
// GREATEST: a retry's refresh writes the same total and moves the lease alone, and no refresh ever lowers
// what was counted. Never past char_count, the batches' sum, which the last batch's refresh reaches. Only
// while the video is live (K1), so a run on a replaced or detached video sends nothing more.
const REFRESH_SQL = `UPDATE media_caption_translations SET checked_at = NOW(), sent_chars = GREATEST(sent_chars, $2)
  WHERE id = $1 AND status = 'starting' AND $2 <= char_count AND ${LIVE_VIDEO} RETURNING id`;
// A refresh that found no row because the video is no longer live (K1) ends the attempt video_gone, as the finish
// would, keeping only what it sent. An attempt that already ended stays as it is.
const GONE_SQL = `UPDATE media_caption_translations SET status = 'failed', error_code = 'video_gone', ${LOWERED}
  WHERE id = $1 AND status = 'starting' AND NOT ${LIVE_VIDEO} RETURNING id`;
const FAIL_SQL = `UPDATE media_caption_translations SET status = 'failed', error_code = $2, ${LOWERED} WHERE id = $1 AND status = 'starting' RETURNING id`;
// Read before any lock, so the transaction can lock the asset's row first; an attempt's asset never changes.
const ATTEMPT_ASSET_SQL = "SELECT asset_id FROM media_caption_translations WHERE id = $1";
// The compare-and-set on an expired lease: no row means the run is alive, or the attempt already ended.
const END_STOPPED_SQL = `UPDATE media_caption_translations SET status = 'failed', error_code = 'timed_out', ${LOWERED}
  WHERE id = $1 AND status = 'starting' AND checked_at <= NOW() - ${LEASE} RETURNING language, replaces_file_id, started_by`;
const LOCK_ATTEMPT_SQL = "SELECT status, language, replaces_file_id FROM media_caption_translations WHERE id = $1 AND asset_id = $2 FOR UPDATE";
const COMPLETE_SQL = "UPDATE media_caption_translations SET status = 'complete', file_id = $2, completed_at = NOW() WHERE id = $1 AND status = 'starting'";
const HOLD_SQL = `UPDATE media_caption_translations SET status = 'held', ${LOWERED} WHERE id = $1 AND status = 'starting'`;
// The finish's own fail runs before any statement ties the attempt to the asset, so it names the asset too.
const FAIL_GONE_SQL = `UPDATE media_caption_translations SET status = 'failed', error_code = 'video_gone', ${LOWERED}
  WHERE id = $1 AND asset_id = $2 AND status = 'starting'`;

const refusal = (kind: SimpleRefusal): TranslationRefusal => Object.freeze({ kind });
const REFUSED: Readonly<Record<SimpleRefusal, TranslationRefusal>> = Object.freeze({
  not_ready: refusal("not_ready"), not_ticked: refusal("not_ticked"), not_due: refusal("not_due"), source_changed: refusal("source_changed"),
  source_gone: refusal("source_gone"), file_changed: refusal("file_changed"), active: refusal("active"), too_long: refusal("too_long"),
  too_many: refusal("too_many"), characters: refusal("characters"),
});
// Refusals of a restart that a passing condition gives: the language goes back on due, so the run starts
// again by itself once a language is removed or English is back (3.4).
const DEFERRED: readonly TranslationRefusal["kind"][] = Object.freeze(["too_many", "source_changed", "source_gone"]);
const MOVED: TranslationRestart = Object.freeze({ kind: "moved" });
const FINISHED: Readonly<Record<Exclude<TranslationFinish["kind"], "saved">, TranslationFinish>> = Object.freeze({
  held: Object.freeze({ kind: "held" }), too_many: Object.freeze({ kind: "too_many" }), video_gone: Object.freeze({ kind: "video_gone" }),
  moved: Object.freeze({ kind: "moved" }),
});
const FIRST: Kind = Object.freeze({ replacesFileId: null, startedBy: null });

const AUTO_RULE = "must be an automatic caption language, such as en or es";
const LANGUAGE_RULE = "must be an automatic caption language other than source_language";
const CAPTION_LANGUAGE_RULE = "must be a caption language tag, such as es or pt-BR";
const BOOLEAN_RULE = "must be true or false";
const ERROR_CODE_RULE = "must be a translation error code on a failed attempt, and null on any other";
const FILE_RULE = "must be a file id on a complete attempt, and null on any other";
const SAVED_FILE_RULE = "must be null or a file id on a complete attempt, and null on any other";
const SENT_RULE = "must be a whole number from 0 to char_count";
const CUE_COUNT_RULE = `must be a whole number from 1 to ${CAPTION_CUES_MAX}`;

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isStatus = (value: unknown): value is TranslationStatus =>
  typeof value === "string" && (TRANSLATION_STATUSES as readonly string[]).includes(value);
const isErrorCode = (value: unknown): value is TranslationError =>
  typeof value === "string" && (TRANSLATION_ERRORS as readonly string[]).includes(value);
// A run ends with any code but too_long, which only createTranslation writes, before anything is sent.
const isRunError = (value: unknown): value is TranslationError => isErrorCode(value) && !NO_TRY_AGAIN_ERRORS.includes(value);
const isCueCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= CAPTION_CUES_MAX;

// An aggregate without GROUP BY always answers one row; a missing one reads as a damaged one.
const firstRow = (rows: readonly Row[]): Row => rows[0] ?? {};

// A count the app works out, never text: a refresh's total.
function wholeCount(field: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new TypeError(`${field} must be a whole number from 0`);
  return value;
}

// A language different from the source's, as every attempt is: createTranslation never translates into the spoken language.
const otherLanguage = (column: string, value: unknown, source: AutoLanguage): AutoLanguage =>
  checked(column, value, (given): given is AutoLanguage => isAutoLanguage(given) && given !== source, LANGUAGE_RULE);

function errorCodeOf(status: TranslationStatus, value: unknown): TranslationError | null {
  if (status === "failed" ? isErrorCode(value) : value === null) return value as TranslationError | null;
  throw new TypeError(`error_code ${ERROR_CODE_RULE}`);
}

function fileIdOf(status: TranslationStatus, value: unknown): string | null {
  if (status === "complete") return uuidOf("file_id", value);
  if (value !== null) throw new TypeError(`file_id ${FILE_RULE}`);
  return null;
}

function savedFileIdOf(status: TranslationStatus, value: unknown): string | null {
  if (status === "complete") return uuidOrNull("saved_file_id", value);
  if (value !== null) throw new TypeError(`saved_file_id ${SAVED_FILE_RULE}`);
  return null;
}

function readTranslation(row: Row): TranslationRecord {
  const sourceLanguage = checked("source_language", row.source_language, isAutoLanguage, AUTO_RULE);
  const language = otherLanguage("language", row.language, sourceLanguage);
  const status = checked("status", row.status, isStatus, "must be a translation status");
  const errorCode = errorCodeOf(status, row.error_code);
  const charCount = countOf("char_count", row.char_count);
  const sentChars = countOf("sent_chars", row.sent_chars);
  if (sentChars > charCount) throw new TypeError(`sent_chars ${SENT_RULE}`);
  return Object.freeze({
    id: uuidOf("id", row.id),
    assetId: uuidOf("asset_id", row.asset_id),
    language,
    sourceLanguage,
    sourceFileId: uuidOf("source_file_id", row.source_file_id),
    replacesFileId: uuidOrNull("replaces_file_id", row.replaces_file_id),
    status,
    errorCode,
    charCount,
    sentChars,
    fileId: fileIdOf(status, row.file_id),
    savedFileId: savedFileIdOf(status, row.saved_file_id),
    startedBy: idOrNull("started_by", row.started_by),
    createdAt: isoOf("created_at", row.created_at),
    leaseExpired: checked("lease_expired", row.lease_expired, isBoolean, BOOLEAN_RULE),
  });
}

const readHeld = (row: Row): Held => ({
  language: checked("language", row.language, isCaptionLanguage, CAPTION_LANGUAGE_RULE),
  fileId: uuidOf("file_id", row.file_id),
});

const fileIn = (held: readonly Held[], language: string): string | null => held.find((entry) => entry.language === language)?.fileId ?? null;

// The input is checked before a connection is taken: the step and the routes build it, so a bad one is a bug.
function checkedStart(value: unknown): Start {
  if (typeof value !== "object" || value === null) throw new TypeError("input must be an object naming the attempt to start");
  const input = value as Row;
  const assetId = uuidOf("input.assetId", input.assetId);
  const language = checked("input.language", input.language, isAutoLanguage, AUTO_RULE);
  const sourceFileId = uuidOf("input.sourceFileId", input.sourceFileId);
  const charCount = positiveOf("input.charCount", input.charCount);
  const startedBy = input.startedBy === null ? null : positiveOf("input.startedBy", input.startedBy);
  const replacesFileId = input.replacesFileId === null ? null : uuidOf("input.replacesFileId", input.replacesFileId);
  if (startedBy === null && replacesFileId !== null) {
    throw new TypeError("input.replacesFileId must be null for the step's own start, whose kind is found under the lock");
  }
  return { assetId, language, sourceFileId, charCount, startedBy, replacesFileId };
}

function checkedRestart(value: unknown): Restart {
  if (typeof value !== "object" || value === null) throw new TypeError("input must be an object naming the stopped attempt and its source");
  const input = value as Row;
  return {
    id: uuidOf("input.id", input.id),
    sourceFileId: uuidOf("input.sourceFileId", input.sourceFileId),
    charCount: positiveOf("input.charCount", input.charCount),
  };
}

function checkedFinish(value: unknown): Finish {
  if (typeof value !== "object" || value === null) throw new TypeError("input must be an object naming the attempt and its new file");
  const input = value as Row;
  return {
    id: uuidOf("input.id", input.id),
    assetId: uuidOf("input.assetId", input.assetId),
    fileId: uuidOf("input.fileId", input.fileId),
    cueCount: checked("input.cueCount", input.cueCount, isCueCount, CUE_COUNT_RULE),
  };
}

// The settings row, locked (step 2). A video with no row and no caption job row gets the defaults written
// first, then locked: createTranslation runs only while translation is on, so such a video reads as the
// defaults (design 3.3). One with job rows and no row reads as English alone, which ticks nothing to translate.
async function lockedSettings(client: PoolClient, assetId: string): Promise<CaptionSettings> {
  const stored = await lockSettings(client, assetId);
  if (stored !== null) return stored;
  if (await hasCaptionJob(client, assetId)) return MADE_BEFORE_SETTINGS;
  await writeDefaultSettings(client, assetId);
  const written = await lockSettings(client, assetId);
  if (written === null) throw new Error("the video's caption settings row is missing after its defaults were written");
  return written;
}

// Step 4 for the step's start: no file is a first translation; exactly the file its newest attempt, ended
// timed_out, was replacing is that deferred Translate again, with its starter (design 3.4, Deferred restarts);
// any other file, null.
async function dueKind(client: PoolClient, assetId: string, language: AutoLanguage, current: string | null): Promise<Kind | null> {
  if (current === null) return FIRST;
  const newest = firstRow((await client.query(NEWEST_SQL, [assetId, language])).rows);
  if (newest.status !== "failed" || newest.error_code !== "timed_out") return null;
  if (uuidOrNull("replaces_file_id", newest.replaces_file_id) !== current) return null;
  return Object.freeze({ replacesFileId: current, startedBy: idOrNull("started_by", newest.started_by) });
}

// Steps 2 to 10 of 3.4 for a caller holding the asset's lock and the settings row's. A refusal rolls back,
// except that an automatic start that finds another file in its language takes it off due, and a source too
// long for one day's characters leaves its failed too_long row and takes the language off due. Steps 6 and 8
// come before 5 and 7: a starting attempt first, as the read's state order puts a running one first, then
// too long, so a too-long source's first count always writes its row (brief item 4).
async function startChecks(client: PoolClient, start: Start, settings: CaptionSettings, mode: Mode): Promise<Settled<TranslationStart>> {
  const { assetId, language, sourceFileId, charCount } = start;
  const spoken = settings.spokenLanguage;
  if (language === spoken || !settings.languages.includes(language)) return rollBack(REFUSED.not_ticked);
  if (mode === "due" && !settings.due.includes(language)) return rollBack(REFUSED.not_due);
  const held = (await client.query(HELD_SQL, [assetId])).rows.map(readHeld);
  // Step 3: the compare-and-set on the source the batches were built from.
  const source = fileIn(held, spoken);
  if (source === null) return rollBack(REFUSED.source_gone);
  if (source !== sourceFileId) return rollBack(REFUSED.source_changed);
  const current = fileIn(held, language);
  const kind = mode === "due" ? await dueKind(client, assetId, language, current)
    : current === start.replacesFileId ? { replacesFileId: start.replacesFileId, startedBy: start.startedBy } : null;
  if (kind === null) {
    if (mode !== "due") return rollBack(REFUSED.file_changed);
    await takeDue(client, assetId, language);
    return commit(REFUSED.file_changed);
  }
  const counts = firstRow((await client.query(COUNTS_SQL, [assetId, language])).rows);
  // The one-starting index is the backstop: a second starting row is its error, thrown after the rollback.
  if (countOf("active", counts.active) > 0) return rollBack(REFUSED.active);
  if (charCount > TRANSLATION_CHARS_PER_DAY) {
    await client.query(TOO_LONG_SQL, [randomUUID(), assetId, language, spoken, sourceFileId, kind.replacesFileId, kind.startedBy]);
    await takeDue(client, assetId, language);
    return commit(REFUSED.too_long);
  }
  // A new file may not take the video past 10 languages; a replace adds none.
  if (current === null && held.length >= CAPTION_LANGUAGES_MAX) return rollBack(REFUSED.too_many);
  if (countOf("today", counts.today) >= TRANSLATIONS_PER_LANGUAGE_PER_DAY) {
    return rollBack<TranslationStart>(Object.freeze({ kind: "tries", retryAfterMs: positiveOf("retry_ms", counts.retry_ms) }));
  }
  await client.query(CHARS_LOCK_SQL);
  const day = countOf("chars", firstRow((await client.query(DAY_SUM_SQL)).rows).chars);
  if (day + charCount > TRANSLATION_CHARS_PER_DAY) return rollBack(REFUSED.characters);
  const id = randomUUID();
  const { rows } = await client.query(INSERT_SQL, [id, assetId, language, spoken, sourceFileId, kind.replacesFileId, charCount, kind.startedBy]);
  await takeDue(client, assetId, language);
  const translation: TranslationRecord = Object.freeze({
    id, assetId, language, sourceLanguage: spoken, sourceFileId, replacesFileId: kind.replacesFileId, status: "starting", errorCode: null, charCount,
    sentChars: 0, fileId: null, savedFileId: null, startedBy: kind.startedBy, createdAt: isoOf("created_at", firstRow(rows).created_at), leaseExpired: false,
  });
  return commit<TranslationStart>(Object.freeze({ kind: "created", translation }));
}

async function createInTransaction(client: PoolClient, start: Start): Promise<Settled<TranslationStart>> {
  if (!(await lockReadyAsset(client, start.assetId))) return rollBack(REFUSED.not_ready);
  const settings = await lockedSettings(client, start.assetId);
  return startChecks(client, start, settings, start.startedBy === null ? "due" : "press");
}

/**
 * Starts an attempt in one transaction (design 3.4): the asset's row locked and refused unless it is ready;
 * the settings row locked, the defaults written first for a video with no row and no caption job row; then
 * refused unless the language is ticked and not the spoken one (and, for the step's start, due); unless the
 * spoken language still holds the source's file; unless the language holds what the start may replace; while
 * an attempt is starting; for a source over 500,000 characters on its own (its too_long row written); at 10
 * languages; after 3 attempts in 24 hours; and over the day's characters, summed under (5303, 2). The starting
 * row then goes in with the language taken off due. The step's start (startedBy null) finds its kind here: a
 * language that holds exactly the file its newest attempt, ended timed_out, was replacing starts that
 * Translate again, with its starter. A second starting row is the one-starting index's error, thrown after the
 * rollback. Called only while translation is on.
 */
export async function createTranslation(input: TranslationRequest, pool: TransactionPool = db): Promise<TranslationStart> {
  const start = checkedStart(input);
  return withTransaction((client) => createInTransaction(client, start), pool);
}

async function attemptAsset(client: QueryClient, id: string): Promise<string | null> {
  const { rows } = await client.query(ATTEMPT_ASSET_SQL, [id]);
  return rows.length === 0 ? null : uuidOf("asset_id", rows[0].asset_id);
}

// The compare-and-set on the expired lease, and what it ended: the language, the kind and the starter.
async function endStopped(client: QueryClient, id: string): Promise<Stopped | null> {
  const { rows } = await client.query(END_STOPPED_SQL, [id]);
  if (rows.length === 0) return null;
  return {
    language: checked("language", rows[0].language, isAutoLanguage, AUTO_RULE),
    replacesFileId: uuidOrNull("replaces_file_id", rows[0].replaces_file_id),
    startedBy: idOrNull("started_by", rows[0].started_by),
  };
}

async function restartInTransaction(client: PoolClient, { id, sourceFileId, charCount }: Restart): Promise<Settled<TranslationRestart>> {
  const assetId = await attemptAsset(client, id);
  if (assetId === null) return rollBack(MOVED);
  if (!(await lockReadyAsset(client, assetId))) {
    // A run whose lease ran out has stopped whatever the video is: it ends, and nothing restarts.
    await lockSettings(client, assetId);
    const stopped = await endStopped(client, id);
    return stopped === null ? rollBack(MOVED) : commit<TranslationRestart>(Object.freeze({ kind: "ended", refusal: REFUSED.not_ready }));
  }
  const settings = await lockedSettings(client, assetId);
  const stopped = await endStopped(client, id);
  if (stopped === null) return rollBack(MOVED);
  const start: Start = { assetId, language: stopped.language, sourceFileId, charCount, startedBy: stopped.startedBy, replacesFileId: stopped.replacesFileId };
  const { value } = await startChecks(client, start, settings, "restart");
  if (value.kind === "created") return commit<TranslationRestart>(Object.freeze({ kind: "restarted", translation: value.translation }));
  if (DEFERRED.includes(value.kind)) {
    await putDue(client, assetId, stopped.language);
    return commit<TranslationRestart>(Object.freeze({ kind: "deferred", refusal: value }));
  }
  return commit<TranslationRestart>(Object.freeze({ kind: "ended", refusal: value }));
}

/**
 * Restarts a stopped run in one transaction (design 3.4, Lease and restart): the asset's row, the settings
 * row, then the attempt's, ended failed timed_out by a compare-and-set on its expired lease with its
 * reservation lowered to what it sent; a lease still alive writes nothing (moved). The new attempt carries the
 * old one's kind (replaces_file_id) and starter through createTranslation's checks, all but the due test, and
 * reserves the whole file again. Refused for 10 languages or for a source that changed or went, the language
 * goes back on due (deferred), so the run starts again by itself once that clears; refused for anything else
 * (the tries, the characters, too long with its row written, another file), the stopped run only ends.
 */
export async function restartTranslation(input: { readonly id: string; readonly sourceFileId: string; readonly charCount: number }, pool: TransactionPool = db): Promise<TranslationRestart> {
  const request = checkedRestart(input);
  return withTransaction((client) => restartInTransaction(client, request), pool);
}

async function deferInTransaction(client: PoolClient, id: string): Promise<Settled<boolean>> {
  const assetId = await attemptAsset(client, id);
  if (assetId === null) return rollBack(false);
  // The locks in their order, whether or not the video is ready: a run whose lease ran out has stopped.
  await lockReadyAsset(client, assetId);
  await lockSettings(client, assetId);
  const stopped = await endStopped(client, id);
  if (stopped === null) return rollBack(false);
  await putDue(client, assetId, stopped.language);
  return commit(true);
}

/**
 * Defers a stopped run that a passing condition holds back (a full video, English gone, its source in a
 * backoff, or a source read that failed), in one transaction under the asset's lock, the settings row's and
 * the attempt's: the same compare-and-set ends it failed timed_out with its reservation lowered to what it
 * sent, and its language goes back on due, so the step starts it again by itself once that clears, starting
 * nothing now (design 3.4, Deferred restarts). False, with nothing written, while the lease is alive.
 */
export async function deferRestart(id: string, pool: TransactionPool = db): Promise<boolean> {
  const attempt = uuidOf("id", id);
  return withTransaction((client) => deferInTransaction(client, attempt), pool);
}

async function dropInTransaction(client: PoolClient, assetId: string, language: AutoLanguage, fileId: string): Promise<Settled<boolean>> {
  if (!(await lockReadyAsset(client, assetId))) return rollBack(false);
  if (!(await lockedSettings(client, assetId)).due.includes(language)) return rollBack(false);
  // The compare-and-set on the file the read saw: a Remove, then a tick, leaves none, and a save another.
  const current = fileIn((await client.query(HELD_SQL, [assetId])).rows.map(readHeld), language);
  if (current !== fileId || (await dueKind(client, assetId, language, current)) !== null) return rollBack(false);
  return commit(await takeDue(client, assetId, language));
}

/**
 * Takes a due language that holds another file off due, in one short transaction under the asset's lock and the
 * settings row's, with no S3 read (design 3.4): the translation step decides it from the read's own data, as an
 * automatic start that finds another file does under its lock. Only while the language is still due, holds
 * exactly `fileId`, and is no deferred Translate again of that file, which is due to start; a video with no
 * settings row and no caption job gets its defaults written first. True when it moved. Called only while
 * translation is on.
 */
export async function dropDue(assetId: string, language: AutoLanguage, fileId: string, pool: TransactionPool = db): Promise<boolean> {
  const asset = uuidOf("assetId", assetId);
  const tag = checked("language", language, isAutoLanguage, AUTO_RULE);
  const file = uuidOf("fileId", fileId);
  return withTransaction((client) => dropInTransaction(client, asset, tag, file), pool);
}

/**
 * Ends a stopped run that the read's own data refuses for good (too long, the caps, or another file in its
 * language): one compare-and-set on its expired lease, failed timed_out with its reservation lowered to what
 * it sent, starting nothing and leaving due as it is, so the language stays off due. False, with nothing
 * written, when the lease was refreshed since the read or the attempt already ended.
 */
export async function endStoppedTranslation(id: string, client: QueryClient = db): Promise<boolean> {
  checkClient(client);
  const { rows } = await client.query(END_STOPPED_SQL, [uuidOf("id", id)]);
  return rows.length > 0;
}

/**
 * The step's view of a video's translations (design 3.4): each language's newest attempt, with today's count
 * and the lease flag by the database's clock, and beside it the newest attempt from `sourceFileId`, the
 * spoken language's current file (null while it has none), for the precedence's too long check. In language order.
 */
export async function latestTranslations(assetId: string, sourceFileId: string | null, client: QueryClient = db): Promise<readonly LanguageTranslations[]> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const source = uuidOrNull("sourceFileId", sourceFileId);
  const { rows } = await client.query(LATEST_SQL, [id]);
  const newest = rows.map((row) => ({ record: readTranslation(row), attemptsToday: countOf("attempts_today", row.attempts_today) }));
  const fromSource = source === null || rows.length === 0 ? [] : (await client.query(FROM_SOURCE_SQL, [id, source])).rows.map(readTranslation);
  return Object.freeze(newest.map(({ record, attemptsToday }) => Object.freeze({
    language: record.language, newest: record, attemptsToday, fromSource: fromSource.find((entry) => entry.language === record.language) ?? null,
  })));
}

/** The characters reserved in the last 24 hours, summed without a lock, for the step's checks before any S3 read. */
export async function daySum(client: QueryClient = db): Promise<number> {
  checkClient(client);
  const { rows } = await client.query(DAY_SUM_SQL);
  return countOf("chars", firstRow(rows).chars);
}

/**
 * Refreshes a running attempt's lease and raises sent_chars to the batches sent so far, the one about to go
 * included (design 3.4, Run): only while it is starting and its video is still a lesson's live video, never
 * past char_count, and never lowered. True when it moved; false once the attempt ended (unticked, removed,
 * saved over, or restarted after a lost lease), so the run sends nothing more. A video no longer live (replaced
 * or detached: review finding K1) ends the attempt here, failed video_gone, its reservation lowered to what it sent.
 */
export async function refreshLease(id: string, sentChars: number, client: QueryClient = db): Promise<boolean> {
  checkClient(client);
  const attempt = uuidOf("id", id);
  const { rows } = await client.query(REFRESH_SQL, [attempt, wholeCount("sentChars", sentChars)]);
  if (rows.length > 0) return true;
  await client.query(GONE_SQL, [attempt]);
  return false;
}

/**
 * Fails a running attempt with one of the app's codes, its reservation lowered to what it sent, never
 * raised: true when it did, false when it had already ended. too_long is createTranslation's alone.
 */
export async function failTranslation(id: string, code: TranslationError, client: QueryClient = db): Promise<boolean> {
  checkClient(client);
  const attempt = uuidOf("id", id);
  const given: unknown = code;
  if (!isRunError(given)) throw new TypeError("code must be a translation error code a run can end with, never too_long");
  const { rows } = await client.query(FAIL_SQL, [attempt, given]);
  return rows.length > 0;
}

// Where the new file goes: a Translate again's language that still holds the file it replaces swaps it by a
// compare-and-set; any other file there is kept; and a language with no file takes it as an automatic caption.
// Both writes are caption-records.ts's fixed SQL (the insert held when a file landed, too_many when 10 other
// languages hold one), as every statement that writes media_captions is.
async function placedFile(client: PoolClient, assetId: string, language: AutoLanguage, replacesFileId: string | null, { fileId, cueCount }: Finish):
  Promise<"saved" | "replaced" | "held" | "too_many"> {
  const caption = { assetId, language, label: OWN_NAMES[language], fileId, cueCount };
  if (replacesFileId !== null) {
    const current = fileIn((await client.query(HELD_SQL, [assetId])).rows.map(readHeld), language);
    if (current === replacesFileId) return (await replaceTranslatedCaption(client, caption, replacesFileId)) ? "replaced" : "held";
    if (current !== null) return "held";
  }
  return addTranscribedCaption(client, caption);
}

async function holdAttempt(client: PoolClient, id: string, finished: TranslationFinish): Promise<Settled<TranslationFinish>> {
  await client.query(HOLD_SQL, [id]);
  return commit(finished);
}

async function finishInTransaction(client: PoolClient, finish: Finish): Promise<Settled<TranslationFinish>> {
  const { id, assetId, fileId } = finish;
  if (!(await lockReadyAsset(client, assetId))) {
    await client.query(FAIL_GONE_SQL, [id, assetId]);
    return commit(FINISHED.video_gone);
  }
  const settings = await lockSettings(client, assetId);
  // Only an attempt still starting is finished: an untick, a Remove or a restart already ended any other.
  const { rows } = await client.query(LOCK_ATTEMPT_SQL, [id, assetId]);
  if (rows.length === 0 || rows[0].status !== "starting") return rollBack(FINISHED.moved);
  const language = checked("language", rows[0].language, isAutoLanguage, AUTO_RULE);
  const replacesFileId = uuidOrNull("replaces_file_id", rows[0].replaces_file_id);
  if (settings === null || language === settings.spokenLanguage || !settings.languages.includes(language)) return holdAttempt(client, id, FINISHED.held);
  const placed = await placedFile(client, assetId, language, replacesFileId, finish);
  if (placed === "held") return holdAttempt(client, id, FINISHED.held);
  if (placed === "too_many") {
    // A new language at 10: held, and back on due, so it is made once a language is removed (L1's note).
    await client.query(HOLD_SQL, [id]);
    await putDue(client, assetId, language);
    return commit(FINISHED.too_many);
  }
  await client.query(COMPLETE_SQL, [id, fileId]);
  return commit<TranslationFinish>(Object.freeze({ kind: "saved", replacedFileId: placed === "replaced" ? replacesFileId : null }));
}

/**
 * Ends a run's attempt in one transaction (design 3.4, Finish), its new object already put: the asset's row
 * locked, and the attempt failed video_gone when the video is no longer ready; then the settings row, and the
 * attempt's, which must still be starting (else nothing is written: moved). A language no longer ticked holds
 * it. A language with no file takes the new file as an automatic caption labeled with its own name, held at
 * 10 languages with the language back on due; a Translate again's language that still holds the file it
 * replaces swaps it; any other file is kept and the attempt held. A complete attempt names its file.
 */
export async function finishTranslation(
  input: { readonly id: string; readonly assetId: string; readonly fileId: string; readonly cueCount: number },
  pool: TransactionPool = db,
): Promise<TranslationFinish> {
  const finish = checkedFinish(input);
  return withTransaction((client) => finishInTransaction(client, finish), pool);
}
