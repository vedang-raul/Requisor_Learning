// The statements other caption transactions run on a video's machine translations (FB-LANGS, design 3.2 and
// 3.4), kept apart from caption-translations.ts so caption-records.ts and the settings change can import them
// without a cycle: caption-translations.ts loads caption-records.ts, so this module loads no caption module.
// An editor save carries the lineage onto the translation whose file it replaced; an untick, a Remove or a
// tutor's save into the language ends its running translation, so its run stops at its next lease refresh;
// and the marks tell a row a translation made (class 1) and a translation the tutor then saved in the editor
// (class 2) from the tutor's own file (class 3), by file id. The writes run in their caller's transaction,
// after the caller has locked the asset's row (caption-records.ts's lockReadyAsset). Nothing here calls AWS,
// loads the AWS SDK (repository-boundary.test.ts) or logs.
import { type AutoLanguage, isAutoLanguage } from "@/lib/media/auto-languages";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { checkClient, checked, isCaptionLanguage, uuidOf, uuidOrNull } from "./fields";

/** Who made a caption file, worked out from the complete translation it came from (design 3.2). */
export type TranslationMark = {
  /** The caption's language. */
  readonly language: AutoLanguage;
  /** The language it was translated from: the spoken language when it was made. */
  readonly from: AutoLanguage;
  /** The spoken language's file it was translated from: the row is stale once that language holds another. */
  readonly sourceFileId: string;
  /** True for the translation's own file (class 1), false for a file the tutor saved from it in the editor (class 2). */
  readonly machine: boolean;
};

type Row = Readonly<Record<string, unknown>>;

// The one complete attempt whose file, or whose last editor save, the save replaced: an Add or a Replace
// carries no expected file, so it breaks the lineage and its file is the tutor's own.
const CARRY_SQL = `UPDATE media_caption_translations SET saved_file_id = $4
  WHERE asset_id = $1 AND language = $2 AND status = 'complete' AND (file_id = $3 OR saved_file_id = $3) RETURNING id`;
// Held, with the reservation lowered to what the run sent (never raised: sent_chars <= char_count), so a
// tick-and-untick costs at most the batches already out. One language has one starting attempt at most.
const END_RUNNING_SQL = `UPDATE media_caption_translations SET status = 'held', char_count = LEAST(char_count, sent_chars), completed_at = NOW()
  WHERE asset_id = $1 AND language = $2 AND status = 'starting' RETURNING id`;
// Oldest first, so a file id ever named twice would take the newer row's mark.
const MARKS_SQL = `SELECT language, source_language, source_file_id, file_id, saved_file_id FROM media_caption_translations
  WHERE asset_id = $1 AND status = 'complete' ORDER BY created_at, id`;

const LANGUAGE_RULE = "must be an automatic caption language other than source_language";
const AUTO_RULE = "must be an automatic caption language, such as en or es";
const CAPTION_LANGUAGE_RULE = "must be a caption language tag, such as es or pt-BR";

function readMarks(row: Row): readonly (readonly [string, TranslationMark])[] {
  const from = checked("source_language", row.source_language, isAutoLanguage, AUTO_RULE);
  const language = checked("language", row.language, (value): value is AutoLanguage => isAutoLanguage(value) && value !== from, LANGUAGE_RULE);
  const sourceFileId = uuidOf("source_file_id", row.source_file_id);
  const fileId = uuidOf("file_id", row.file_id);
  const savedFileId = uuidOrNull("saved_file_id", row.saved_file_id);
  const mark = (machine: boolean): TranslationMark => Object.freeze({ language, from, sourceFileId, machine });
  return savedFileId === null ? [[fileId, mark(true)]] : [[fileId, mark(true)], [savedFileId, mark(false)]];
}

/**
 * Carries a translation's lineage through an editor save (design 3.2): on the complete attempt whose file, or
 * whose last editor save, is `expectedFileId`, saved_file_id becomes the save's new file. True when a row
 * moved; false for a file no translation led to, the tutor's own. For caption-records.ts's save, after its
 * upsert, in its transaction under the asset's lock.
 */
export async function carryLineage(client: QueryClient, assetId: string, language: string, expectedFileId: string, newFileId: string): Promise<boolean> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const tag = checked("language", language, isCaptionLanguage, CAPTION_LANGUAGE_RULE);
  const expected = uuidOf("expectedFileId", expectedFileId);
  const next = uuidOf("newFileId", newFileId);
  const { rows } = await client.query(CARRY_SQL, [id, tag, expected, next]);
  return rows.length > 0;
}

/**
 * Ends the language's running translation, held, its reservation lowered to what it sent (design 3.4): the
 * run's next lease refresh finds no starting row and sends nothing more. True when one was running. For an
 * untick, a Remove or a tutor's save into the language (review finding S1), in their transaction under the
 * asset's lock.
 */
export async function endRunningTranslation(client: QueryClient, assetId: string, language: string): Promise<boolean> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const tag = checked("language", language, isCaptionLanguage, CAPTION_LANGUAGE_RULE);
  const { rows } = await client.query(END_RUNNING_SQL, [id, tag]);
  return rows.length > 0;
}

/**
 * The marks of a video's caption files, by file id (design 3.2): a complete translation's own file is
 * machine-made, a file the tutor saved from it in the editor is not, and any other file has no mark. One
 * statement per status read or playback session.
 */
export async function translationMarks(assetId: string, client: QueryClient = db): Promise<ReadonlyMap<string, TranslationMark>> {
  checkClient(client);
  const { rows } = await client.query(MARKS_SQL, [uuidOf("assetId", assetId)]);
  return new Map(rows.flatMap(readMarks));
}
