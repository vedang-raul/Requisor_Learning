// Caption files and media_captions rows for the caption tests (plan task 5.1b). The ids are made
// up. CAPTION_VTT is a stored file as the caption GET serves it: the header, then cues with no
// settings. The upload's cleaning also numbers each cue, so the PUT tests compare their own copy.

/** A caption file's id: every save makes a new one with crypto.randomUUID. */
export const CAPTION_FILE = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
/** The file a save replaced. */
export const OLD_CAPTION_FILE = "6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e";

/** Two cues of WebVTT, one holding a character outside ASCII. */
export const CAPTION_VTT = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHello and welcome.\n\n00:00:04.500 --> 00:00:07.250\nToday: caf\u00e9 au lait.\n";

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
