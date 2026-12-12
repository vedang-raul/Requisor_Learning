// caption-settings.ts's statements (FB-LANGS B6), with their whitespace folded as the fake client folds
// them, and a media_caption_settings row as pg sends it. B7, B8 and C3's tests check their own
// transactions' statements against the same strings.

// The newest job in the spoken language, which markSpokenRemoved's two statements test in their own SQL.
const NEWEST_JOB_COMPLETE = "(SELECT j.status FROM media_caption_jobs j WHERE j.asset_id = $1 AND j.language = $2 "
  + "ORDER BY j.created_at DESC, j.id DESC LIMIT 1) = 'complete'";

export const CAPTION_SETTINGS_SQL = Object.freeze({
  find: "SELECT spoken_language, languages, due, spoken_removed FROM media_caption_settings WHERE asset_id = $1",
  lock: "SELECT spoken_language, languages, due, spoken_removed FROM media_caption_settings WHERE asset_id = $1 FOR UPDATE",
  insert: "INSERT INTO media_caption_settings (asset_id, spoken_language, languages, due, spoken_removed, updated_by) "
    + "VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6) ON CONFLICT (asset_id) DO NOTHING RETURNING asset_id",
  save: "UPDATE media_caption_settings SET languages = $2::jsonb, due = $3::jsonb, updated_by = $4, updated_at = NOW() "
    + "WHERE asset_id = $1 RETURNING asset_id",
  untick: "UPDATE media_caption_settings SET languages = languages - $2::text, due = due - $2::text, updated_by = $3, updated_at = NOW() "
    + "WHERE asset_id = $1 AND spoken_language <> $2::text AND languages @> jsonb_build_array($2::text) RETURNING asset_id",
  markRemoved: "UPDATE media_caption_settings SET spoken_removed = TRUE, updated_by = $3, updated_at = NOW() "
    + `WHERE asset_id = $1 AND spoken_language = $2 AND ${NEWEST_JOB_COMPLETE} RETURNING asset_id`,
  markRemovedFirst: "INSERT INTO media_caption_settings (asset_id, spoken_language, languages, due, spoken_removed, updated_by) "
    + `SELECT $1::uuid, $2::varchar, $3::jsonb, $4::jsonb, TRUE, $5::int WHERE ${NEWEST_JOB_COMPLETE} `
    + "ON CONFLICT (asset_id) DO NOTHING RETURNING asset_id",
  takeDue: "UPDATE media_caption_settings SET due = due - $2::text, updated_at = NOW() "
    + "WHERE asset_id = $1 AND due @> jsonb_build_array($2::text) RETURNING asset_id",
  putDue: "UPDATE media_caption_settings SET due = due || jsonb_build_array($2::text), updated_at = NOW() "
    + "WHERE asset_id = $1 AND spoken_language <> $2::text AND languages @> jsonb_build_array($2::text) "
    + "AND NOT (due @> jsonb_build_array($2::text)) RETURNING asset_id",
});

/** The newest-job test markSpokenRemoved's statements hold, for a fake that applies it. */
export const NEWEST_JOB_TEST = NEWEST_JOB_COMPLETE;

/** A media_caption_settings row as pg sends it: the JSONB columns parsed, the boolean as a boolean. */
export const settingsRow = (changes: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> => ({
  spoken_language: "en",
  languages: ["en", "es"],
  due: ["es"],
  spoken_removed: false,
  ...changes,
});
