// Caption files and media_captions rows for the caption tests (plan task 5.1b). The ids are made
// up. CAPTION_VTT is a stored file as the caption GET serves it: the header, then cues with no
// settings. The upload's cleaning also numbers each cue, so the PUT tests compare their own copy.
// It takes only a type from src, so it loads nothing and the core's tests can share it too.
import type { KeptSpan } from "@/lib/media/clips";

/** A caption file's id: every save makes a new one with crypto.randomUUID. */
export const CAPTION_FILE = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
/** The file a save replaced. */
export const OLD_CAPTION_FILE = "6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e";

/** Two cues of WebVTT, one holding a character outside ASCII. */
export const CAPTION_VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHello and welcome.\n\n00:00:04.500 --> 00:00:07.250\nToday: caf\u00e9 au lait.\n";

/**
 * The parts an edit keeps (task 5.3c): 2,010 ms ends inside frame 60, so the first clip ends at
 * frame 61, 2.033 s, and the second starts at frame 150, 5 s.
 */
export const EDIT_KEPT: readonly KeptSpan[] = Object.freeze([Object.freeze({ startMs: 0, endMs: 2_010 }), Object.freeze({ startMs: 5_000, endMs: 600_000 })]);

/**
 * CAPTION_VTT re-timed to EDIT_KEPT, written out by hand: the first cue ends where the cut starts
 * (frame 61), and the second starts there and keeps its 2.25 s after 5 s. Unrounded milliseconds
 * would give 2.010 and 4.260.
 */
export const EDITED_CAPTION_VTT = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.033\nHello and welcome.\n\n2\n00:00:02.033 --> 00:00:04.283\nToday: caf\u00e9 au lait.\n";

/** caption-records.ts's statements, with their whitespace folded as the fake client folds them. */
export const CAPTION_SQL = Object.freeze({
  lockAsset: "SELECT status, deleted_at FROM media_assets WHERE id = $1 FOR UPDATE",
  held: "SELECT language, file_id FROM media_captions WHERE asset_id = $1",
  save: "INSERT INTO media_captions (asset_id, language, label, source, file_id, cue_count, uploaded_by) "
    + "VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (asset_id, language) DO UPDATE SET label = EXCLUDED.label, "
    + "source = EXCLUDED.source, file_id = EXCLUDED.file_id, cue_count = EXCLUDED.cue_count, "
    + "uploaded_by = EXCLUDED.uploaded_by, updated_at = NOW()",
  remove: "DELETE FROM media_captions WHERE asset_id = $1 AND language = $2 RETURNING file_id",
  list: "SELECT language, label, file_id, cue_count, source, updated_at FROM media_captions WHERE asset_id = $1 ORDER BY language",
  find: "SELECT language, label, file_id, cue_count, source, updated_at FROM media_captions WHERE asset_id = $1 AND language = $2",
  // FB-LANGS B8: Translate again's swap, a compare-and-set on the file it replaces with its source and uploader
  // written in the SQL; and whether a video has a caption job row, which decides how a video with no caption
  // settings row reads. caption-translations.ts's transactions run both, so CAPTION_TRANSLATION_SQL names them
  // too (replace, anyJob), and caption-records.test.ts holds the two texts equal.
  replaceTranslated: "UPDATE media_captions SET label = $4, source = 'transcribe', file_id = $5, cue_count = $6, uploaded_by = NULL, "
    + "updated_at = NOW() WHERE asset_id = $1 AND language = $2 AND file_id = $3 RETURNING file_id",
  anyJob: "SELECT 1 FROM media_caption_jobs WHERE asset_id = $1 LIMIT 1",
});

/** When the fixture's caption was last saved. */
export const CAPTION_UPDATED = new Date("2026-12-05T10:00:00.000Z");

/** A media_captions row as pg sends it: INT as a number, TIMESTAMPTZ as a Date. */
export const captionRow = (changes: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> => ({
  language: "en",
  label: "English",
  file_id: CAPTION_FILE,
  cue_count: 2,
  source: "upload",
  updated_at: CAPTION_UPDATED,
  ...changes,
});

/** A file id of its own for each other language a test lists. */
export const fileIdOf = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
