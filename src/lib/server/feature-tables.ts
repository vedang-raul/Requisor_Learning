/**
 * Tables for newer features. Listed here once: the features create them on first
 * use, and ensureCourseCatalog() creates them as the app starts, so a development
 * database has them before Publish compares it with production. Also in
 * scripts/migrate.js. Additive only, and safe to run repeatedly.
 */
export const PREVIEW_LINK_TABLES = `
    CREATE TABLE IF NOT EXISTS course_preview_links (
      id SERIAL PRIMARY KEY,
      token_hash CHAR(64) NOT NULL UNIQUE,
      course_slug VARCHAR(80) NOT NULL REFERENCES courses(slug) ON DELETE CASCADE,
      module_keys JSONB NOT NULL,
      label VARCHAR(160) NOT NULL DEFAULT '',
      created_by INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      view_count INT NOT NULL DEFAULT 0,
      last_viewed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS course_preview_links_course_idx ON course_preview_links (course_slug);
  `;

export const QUIZ_TABLES = `
    CREATE TABLE IF NOT EXISTS lesson_quizzes (
      lesson_id TEXT PRIMARY KEY,
      course_slug VARCHAR(80) NOT NULL REFERENCES courses(slug) ON DELETE CASCADE,
      quiz JSONB NOT NULL,
      points REAL NOT NULL,
      updated_by INT REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS lesson_quizzes_course_idx ON lesson_quizzes (course_slug);
    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      lesson_id TEXT NOT NULL,
      course_slug VARCHAR(80) NOT NULL REFERENCES courses(slug) ON DELETE CASCADE,
      attempt INT NOT NULL,
      seed TEXT NOT NULL,
      quiz JSONB NOT NULL,
      answers JSONB NOT NULL DEFAULT '{}'::jsonb,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deadline TIMESTAMPTZ,
      submitted_at TIMESTAMPTZ,
      score REAL,
      max_score REAL NOT NULL,
      pending BOOLEAN NOT NULL DEFAULT FALSE,
      manual JSONB NOT NULL DEFAULT '{}'::jsonb,
      tutor_comment TEXT,
      graded_by INT REFERENCES users(id) ON DELETE SET NULL,
      graded_at TIMESTAMPTZ,
      UNIQUE (user_id, lesson_id, attempt)
    );
    CREATE INDEX IF NOT EXISTS quiz_attempts_lesson_idx ON quiz_attempts (lesson_id, submitted_at DESC);
    CREATE INDEX IF NOT EXISTS quiz_attempts_user_idx ON quiz_attempts (user_id, lesson_id);
  `;

/**
 * A university's theme for its members (src/lib/theme/university-theme.ts),
 * null for Requisor's own look; and the font a super admin uploaded for it.
 */
/** Branded assignments' NDA signatures: who signed which lesson's agreement, and its exact text (see src/lib/courses/assignment-nda.ts). */
export const ASSIGNMENT_NDA_TABLES = `
    CREATE TABLE IF NOT EXISTS assignment_nda_signatures (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      lesson_id VARCHAR(120) NOT NULL,
      nda_hash CHAR(64) NOT NULL,
      nda_text TEXT NOT NULL,
      signed_name TEXT NOT NULL,
      signed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, lesson_id, nda_hash)
    );
    CREATE INDEX IF NOT EXISTS assignment_nda_signatures_lesson_idx ON assignment_nda_signatures (lesson_id, signed_at DESC);
  `;

export const UNIVERSITY_THEME_TABLES = `
    ALTER TABLE universities ADD COLUMN IF NOT EXISTS theme JSONB;
    CREATE TABLE IF NOT EXISTS university_fonts (
      university_id INTEGER PRIMARY KEY REFERENCES universities(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      format TEXT NOT NULL,
      data BYTEA NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `;

/**
 * Lecture video (docs/media/ARCHITECTURE.md 7.1). Created whether or not MEDIA_PIPELINE is on,
 * because course reads join lesson_media and media_assets; with the pipeline off they stay
 * empty. The generic tables come first and lesson_media last, so the media part can be lifted
 * into another app without it. The app makes the ids with crypto.randomUUID().
 * - university_id has no foreign key, so an asset whose university was deleted stops matching
 *   any course and is refused, instead of turning into a platform video.
 * - current_render_id has no foreign key: renders already point at their asset.
 * - media_renders.error_message holds only the fixed text mapped from a MediaConvert error
 *   code, never MediaConvert's own message, which can name buckets, keys and ARNs.
 * - media_renders_asset_idx ends in id, so one backward scan serves an asset's newest render
 *   (ORDER BY created_at DESC, id DESC). media_renders_one_active_idx lets an asset have one
 *   queued or submitted render at a time, so two clicks or two tabs can't start two jobs.
 * - media_audit is append-only. Its asset_id and lesson_id have no foreign keys, so a row
 *   outlives what it names; detail says which check refused a go-live. A CHECK keeps detail on
 *   attach_refused rows only, and always there, as audit.ts does; neither side can be NULL.
 * - pg returns BIGINT and BIGSERIAL values as strings: readers convert them with Number and
 *   check Number.isSafeInteger.
 * - media_captions lists an asset's caption files, one per language; the text itself is in the
 *   delivery bucket under captionKey. It has no render id, status or Transcribe job name:
 *   automatic captions keep their jobs in media_caption_jobs, and source already allows
 *   'transcribe', so no ALTER is ever needed. file_id doubles as the caption's revision: every
 *   save writes a new UNIQUE UUID, so a check for a stale edit needs no later column, which
 *   MEDIA_TABLES could not add anyway. ON DELETE CASCADE covers a hard delete only. No path
 *   deletes a ready asset yet; the Stage C sweep that will must delete its caption objects too.
 * - media_caption_jobs has one row per Transcribe job (src/lib/server/media/caption-jobs.ts).
 *   render_id names the full-length copy whose audio was read, with no foreign key, as renders
 *   already point at their asset. error_code holds only the fixed codes caption-jobs.ts writes,
 *   never Transcribe's FailureReason, which can name buckets, keys and ARNs. A skipped row ran no
 *   job: the tutor's own English was there when the video was checked. media_caption_jobs_asset_idx
 *   ends in id, so one backward scan finds the newest job; media_caption_jobs_one_active_idx lets an
 *   asset have one starting or submitted job at a time. asset_id has no foreign key either, as
 *   media_audit's has none: a job row outlives its asset, so a hard delete never takes paid jobs out of
 *   the daily counts.
 * - media_caption_settings has one row per video for its caption languages: the spoken language,
 *   the ticked ones (the spoken one among them) and those whose translation is still to start, as
 *   JSON arrays the app holds to its allow-list on every read and write, so more languages later
 *   need no ALTER. spoken_removed records that the spoken language's automatic captions were
 *   removed, which nothing else stores. The row goes with its video.
 * - media_caption_translations has one row per machine translation attempt
 *   (src/lib/server/media/caption-translations.ts). A translated file is an ordinary media_captions
 *   row, so this table says which rows the machine made: file_id is the file an attempt made, and
 *   saved_file_id follows that file through editor saves. error_code holds only the fixed codes that
 *   module writes, never Amazon Translate's text, and a CHECK ties it to failed rows. char_count is
 *   the characters reserved against the day's cap and sent_chars those sent so far, never more, so
 *   an attempt that ends without completing keeps only what it sent. checked_at is the lease.
 *   asset_id has no foreign key, as media_caption_jobs has none, so a hard delete never takes paid
 *   characters out of the day's sum. media_caption_translations_asset_idx ends in id, so one
 *   backward scan finds a language's newest attempt; media_caption_translations_one_active_idx lets
 *   a language have one starting attempt at a time; media_caption_translations_day_idx serves the
 *   day's sum.
 * No backtick and no dollar-brace here: scripts/migrate.js holds the same statements in a
 * template literal.
 */
export const MEDIA_TABLES = `
    CREATE TABLE IF NOT EXISTS media_assets (
      id UUID PRIMARY KEY,
      university_id INT NULL,
      owner_user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
      kind VARCHAR(16) NOT NULL CHECK (kind IN ('video','audio')),
      status VARCHAR(24) NOT NULL CHECK (status IN ('awaiting_upload','uploading','uploaded','processing','ready','failed','rejected','quarantined','deleting','deleted')),
      source_key TEXT NOT NULL,
      container VARCHAR(8) NOT NULL CHECK (container IN ('webm','mp4','mov','mkv')),
      source VARCHAR(16) NOT NULL CHECK (source IN ('file','recording')),
      file_name VARCHAR(200) NULL,
      source_bytes BIGINT NULL,
      duration_ms INT NULL,
      upload_id TEXT NULL,
      current_render_id UUID NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at TIMESTAMPTZ NULL
    );
    CREATE INDEX IF NOT EXISTS media_assets_owner_status_idx ON media_assets (owner_user_id, status, created_at);
    CREATE TABLE IF NOT EXISTS media_upload_parts (
      asset_id UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
      part_number INT NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
      etag TEXT NOT NULL,
      size_bytes BIGINT NOT NULL,
      PRIMARY KEY (asset_id, part_number)
    );
    CREATE TABLE IF NOT EXISTS media_renders (
      id UUID PRIMARY KEY,
      asset_id UUID NOT NULL REFERENCES media_assets(id),
      kind VARCHAR(16) NOT NULL CHECK (kind IN ('transcode','edit')),
      edit JSONB NULL,
      job_id TEXT NULL,
      status VARCHAR(16) NOT NULL CHECK (status IN ('queued','submitted','complete','error','canceled')),
      master_playlist TEXT NULL,
      media_playlists JSONB NULL,
      renditions JSONB NULL,
      content_key_wrapped BYTEA NOT NULL,
      duration_ms INT NULL,
      error_code VARCHAR(64) NULL,
      error_message TEXT NULL,
      checked_at TIMESTAMPTZ NULL,
      poster_key TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ NULL
    );
    CREATE INDEX IF NOT EXISTS media_renders_asset_idx ON media_renders (asset_id, created_at, id);
    CREATE UNIQUE INDEX IF NOT EXISTS media_renders_one_active_idx ON media_renders (asset_id) WHERE status IN ('queued','submitted');
    CREATE TABLE IF NOT EXISTS media_audit (
      id BIGSERIAL PRIMARY KEY,
      at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      user_id INT NULL REFERENCES users(id) ON DELETE SET NULL,
      action VARCHAR(32) NOT NULL CHECK (action IN ('upload_create','upload_complete','attach','attach_refused','detach','playback_session','render','delete','report','quarantine','release')),
      asset_id UUID NULL,
      lesson_id VARCHAR(120) NULL,
      detail VARCHAR(40) NULL CHECK (detail IS NULL OR detail IN ('lesson_not_in_course','university_mismatch','no_owner','owner_not_allowed')),
      CHECK ((action = 'attach_refused') = (detail IS NOT NULL))
    );
    CREATE TABLE IF NOT EXISTS media_captions (
      asset_id UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
      language VARCHAR(16) NOT NULL,
      label VARCHAR(40) NOT NULL,
      source VARCHAR(16) NOT NULL CHECK (source IN ('upload','transcribe')),
      file_id UUID NOT NULL UNIQUE,
      cue_count INT NOT NULL CHECK (cue_count BETWEEN 1 AND 20000),
      uploaded_by INT NULL REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (asset_id, language)
    );
    CREATE TABLE IF NOT EXISTS media_caption_jobs (
      id UUID PRIMARY KEY,
      asset_id UUID NOT NULL,
      render_id UUID NOT NULL,
      language VARCHAR(16) NOT NULL,
      status VARCHAR(16) NOT NULL CHECK (status IN ('starting','submitted','complete','no_speech','held','failed','skipped')),
      error_code VARCHAR(40) NULL,
      started_by INT NULL REFERENCES users(id) ON DELETE SET NULL,
      checked_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ NULL
    );
    CREATE INDEX IF NOT EXISTS media_caption_jobs_asset_idx ON media_caption_jobs (asset_id, created_at, id);
    CREATE UNIQUE INDEX IF NOT EXISTS media_caption_jobs_one_active_idx ON media_caption_jobs (asset_id) WHERE status IN ('starting','submitted');
    CREATE TABLE IF NOT EXISTS media_caption_settings (
      asset_id UUID PRIMARY KEY REFERENCES media_assets(id) ON DELETE CASCADE,
      spoken_language VARCHAR(16) NOT NULL,
      languages JSONB NOT NULL CHECK (jsonb_typeof(languages) = 'array'),
      due JSONB NOT NULL CHECK (jsonb_typeof(due) = 'array'),
      spoken_removed BOOLEAN NOT NULL DEFAULT FALSE,
      updated_by INT NULL REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS media_caption_translations (
      id UUID PRIMARY KEY,
      asset_id UUID NOT NULL,
      language VARCHAR(16) NOT NULL,
      source_language VARCHAR(16) NOT NULL,
      source_file_id UUID NOT NULL,
      replaces_file_id UUID NULL,
      status VARCHAR(16) NOT NULL CHECK (status IN ('starting','complete','held','failed')),
      error_code VARCHAR(40) NULL,
      char_count INT NOT NULL CHECK (char_count >= 0),
      sent_chars INT NOT NULL DEFAULT 0 CHECK (sent_chars >= 0),
      file_id UUID NULL UNIQUE,
      saved_file_id UUID NULL,
      started_by INT NULL REFERENCES users(id) ON DELETE SET NULL,
      checked_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ NULL,
      CHECK ((status = 'failed') = (error_code IS NOT NULL)),
      CHECK (sent_chars <= char_count)
    );
    CREATE INDEX IF NOT EXISTS media_caption_translations_asset_idx ON media_caption_translations (asset_id, language, created_at, id);
    CREATE UNIQUE INDEX IF NOT EXISTS media_caption_translations_one_active_idx ON media_caption_translations (asset_id, language) WHERE status IN ('starting');
    CREATE INDEX IF NOT EXISTS media_caption_translations_day_idx ON media_caption_translations (created_at);
    CREATE TABLE IF NOT EXISTS lesson_media (
      lesson_id VARCHAR(120) PRIMARY KEY,
      course_slug VARCHAR(80) NOT NULL REFERENCES courses(slug) ON DELETE CASCADE,
      asset_id UUID NULL UNIQUE REFERENCES media_assets(id),
      pending_asset_id UUID NULL UNIQUE REFERENCES media_assets(id),
      attached_by INT NULL REFERENCES users(id) ON DELETE SET NULL,
      attached_at TIMESTAMPTZ NULL,
      CHECK (asset_id <> pending_asset_id)
    );
    CREATE INDEX IF NOT EXISTS lesson_media_course_idx ON lesson_media (course_slug);
  `;
