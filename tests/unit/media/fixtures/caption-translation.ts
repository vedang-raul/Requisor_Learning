// caption-translations.ts's and caption-lineage.ts's statements (FB-LANGS B7), with their whitespace folded as
// the fake client folds them, and a media_caption_translations row as pg sends it. The ids are made up. B8's,
// C1's and C3's tests check their own transactions' statements against the same strings. For tests that mock
// @/lib/server/db, as fixtures/repository.ts reads it.
import { ASSET } from "./repository";

/** A translation attempt's row id. */
export const ATTEMPT = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
/** An earlier attempt of the same language. */
export const OLD_ATTEMPT = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
/** The English caption file a translation is made from. */
export const SOURCE_FILE = "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f";
/** An English file saved after the source was read. */
export const NEWER_SOURCE = "d4e5f6a7-b8c9-4d0e-9f1a-3b4c5d6e7f80";
/** The Spanish caption file a translation made. */
export const SPANISH_FILE = "e5f6a7b8-c9d0-4e1f-8a2b-4c5d6e7f8091";
/** The object a run puts under a new id before its finish. */
export const NEW_FILE = "f6a7b8c9-d0e1-4f2a-9b3c-5d6e7f8091a2";
/** A file the tutor saved from a translation in the caption editor (class 2). */
export const SAVED_FILE = "0718293a-4b5c-4d6e-8f70-6e7f8091a2b3";
/** The tutor's own Spanish file, an upload or a Replace (class 3). */
export const TUTOR_FILE = "18293a4b-5c6d-4e7f-9081-7f8091a2b3c4";
/** When the fixture's attempt was made. */
export const TRANSLATION_CREATED = new Date("2026-12-12T09:00:00.000Z");

// The columns both newest-attempt reads give, with the lease flag by the database's clock.
const ATTEMPT_COLUMNS = "t.id, t.asset_id, t.language, t.source_language, t.source_file_id, t.replaces_file_id, t.status, t.error_code, "
  + "t.char_count, t.sent_chars, t.file_id, t.saved_file_id, t.started_by, t.created_at, "
  + "(t.status = 'starting' AND t.checked_at IS NOT NULL AND t.checked_at <= NOW() - INTERVAL '90 seconds') AS lease_expired";
// What ends an attempt that isn't complete: its reservation lowered to what it sent, never raised.
const LOWERED = "char_count = LEAST(char_count, sent_chars), completed_at = NOW()";
// Review finding K1: a refresh requires a lesson_media row that names the run's video, ready and not deleted, a
// looser test than getLiveMedia's (review finding R2).
const LIVE_VIDEO = "EXISTS (SELECT 1 FROM lesson_media m JOIN media_assets a ON a.id = m.asset_id "
  + "WHERE m.asset_id = media_caption_translations.asset_id AND a.status = 'ready' AND a.deleted_at IS NULL)";

export const CAPTION_TRANSLATION_SQL = Object.freeze({
  anyJob: "SELECT 1 FROM media_caption_jobs WHERE asset_id = $1 LIMIT 1",
  newest: "SELECT status, error_code, replaces_file_id, started_by FROM media_caption_translations "
    + "WHERE asset_id = $1 AND language = $2 ORDER BY created_at DESC, id DESC LIMIT 1",
  counts: "SELECT COUNT(*) FILTER (WHERE status = 'starting') AS active, "
    + "COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') AS today, "
    + "GREATEST(1, CEIL(EXTRACT(EPOCH FROM (MIN(created_at) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') "
    + "+ INTERVAL '24 hours' - NOW())) * 1000))::int AS retry_ms FROM media_caption_translations WHERE asset_id = $1 AND language = $2",
  tooLong: "INSERT INTO media_caption_translations (id, asset_id, language, source_language, source_file_id, replaces_file_id, "
    + "status, error_code, char_count, sent_chars, started_by, completed_at) "
    + "VALUES ($1, $2, $3, $4, $5, $6, 'failed', 'too_long', 0, 0, $7, NOW())",
  charsLock: "SELECT pg_advisory_xact_lock(5303, 2)",
  daySum: "SELECT COALESCE(SUM(char_count), 0) AS chars FROM media_caption_translations WHERE created_at > NOW() - INTERVAL '24 hours'",
  insert: "INSERT INTO media_caption_translations (id, asset_id, language, source_language, source_file_id, replaces_file_id, "
    + "status, char_count, started_by, checked_at) VALUES ($1, $2, $3, $4, $5, $6, 'starting', $7, $8, NOW()) RETURNING created_at",
  latest: `SELECT DISTINCT ON (t.language) ${ATTEMPT_COLUMNS}, `
    + "(SELECT COUNT(*) FROM media_caption_translations c WHERE c.asset_id = t.asset_id AND c.language = t.language "
    + "AND c.created_at > NOW() - INTERVAL '24 hours') AS attempts_today "
    + "FROM media_caption_translations t WHERE t.asset_id = $1 ORDER BY t.language, t.created_at DESC, t.id DESC",
  fromSource: `SELECT DISTINCT ON (t.language) ${ATTEMPT_COLUMNS} `
    + "FROM media_caption_translations t WHERE t.asset_id = $1 AND t.source_file_id = $2 ORDER BY t.language, t.created_at DESC, t.id DESC",
  refresh: "UPDATE media_caption_translations SET checked_at = NOW(), sent_chars = GREATEST(sent_chars, $2) "
    + `WHERE id = $1 AND status = 'starting' AND $2 <= char_count AND ${LIVE_VIDEO} RETURNING id`,
  gone: `UPDATE media_caption_translations SET status = 'failed', error_code = 'video_gone', ${LOWERED} `
    + `WHERE id = $1 AND status = 'starting' AND NOT ${LIVE_VIDEO} RETURNING id`,
  fail: `UPDATE media_caption_translations SET status = 'failed', error_code = $2, ${LOWERED} WHERE id = $1 AND status = 'starting' RETURNING id`,
  attemptAsset: "SELECT asset_id FROM media_caption_translations WHERE id = $1",
  endStopped: `UPDATE media_caption_translations SET status = 'failed', error_code = 'timed_out', ${LOWERED} `
    + "WHERE id = $1 AND status = 'starting' AND checked_at <= NOW() - INTERVAL '90 seconds' RETURNING language, replaces_file_id, started_by",
  lockAttempt: "SELECT status, language, replaces_file_id FROM media_caption_translations WHERE id = $1 AND asset_id = $2 FOR UPDATE",
  complete: "UPDATE media_caption_translations SET status = 'complete', file_id = $2, completed_at = NOW() WHERE id = $1 AND status = 'starting'",
  hold: `UPDATE media_caption_translations SET status = 'held', ${LOWERED} WHERE id = $1 AND status = 'starting'`,
  failGone: `UPDATE media_caption_translations SET status = 'failed', error_code = 'video_gone', ${LOWERED} `
    + "WHERE id = $1 AND asset_id = $2 AND status = 'starting'",
  replace: "UPDATE media_captions SET label = $4, source = 'transcribe', file_id = $5, cue_count = $6, uploaded_by = NULL, updated_at = NOW() "
    + "WHERE asset_id = $1 AND language = $2 AND file_id = $3 RETURNING file_id",
});

export const CAPTION_LINEAGE_SQL = Object.freeze({
  carry: "UPDATE media_caption_translations SET saved_file_id = $4 "
    + "WHERE asset_id = $1 AND language = $2 AND status = 'complete' AND (file_id = $3 OR saved_file_id = $3) RETURNING id",
  endRunning: `UPDATE media_caption_translations SET status = 'held', ${LOWERED} `
    + "WHERE asset_id = $1 AND language = $2 AND status = 'starting' RETURNING id",
  marks: "SELECT language, source_language, source_file_id, file_id, saved_file_id FROM media_caption_translations "
    + "WHERE asset_id = $1 AND status = 'complete' ORDER BY created_at, id",
});

/**
 * A media_caption_translations row as the newest-attempt reads give it (INT as a number, TIMESTAMPTZ as a
 * Date, the lease flag a boolean): by default the attempt that made SPANISH_FILE from SOURCE_FILE, complete.
 */
export const translationRow = (changes: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> => ({
  id: ATTEMPT,
  asset_id: ASSET,
  language: "es",
  source_language: "en",
  source_file_id: SOURCE_FILE,
  replaces_file_id: null,
  status: "complete",
  error_code: null,
  char_count: 1_200,
  sent_chars: 1_200,
  file_id: SPANISH_FILE,
  saved_file_id: null,
  started_by: null,
  created_at: TRANSLATION_CREATED,
  lease_expired: false,
  ...changes,
});
