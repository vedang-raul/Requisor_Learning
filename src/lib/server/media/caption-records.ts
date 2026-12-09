// The caption files a video has (plan task 5.1, ARCHITECTURE.md 7.1): their rows in media_captions,
// one per language, and the one transaction that saves or removes one. The text itself is in the
// delivery bucket (src/lib/media/captions.ts): the caption route puts the new object before
// saveCaption and deletes the replaced or removed one after the commit, so nothing here calls AWS
// and this module loads nothing from the AWS SDK (repository-boundary.test.ts). A save or a removal
// locks the asset's row first, as go-live does (media_assets before media_captions), and only a
// ready asset that isn't deleted takes either. Every writer takes that lock, so the caption rows
// need no lock of their own. A save may name the file it expects the language to hold, the file
// whose revision the caption editor read (task 5.2s), and is refused as stale under that lock when
// the language holds another file or none, as a course save checks its revision under its lock
// (course-catalog.ts). Only file ids come here, never revisions: the routes keep the hash.
import type { PoolClient } from "pg";
import { isAssetStatus } from "@/lib/media/state";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import {
  CAPTION_CUES_MAX, CAPTION_LABEL_MAX, CAPTION_LANGUAGES_MAX, checkClient, checked, cleanCaptionLabel, isCaptionLanguage, isoOf,
  isoOrNull, positiveOf, uuidOf,
} from "./fields";
import { commit, rollBack, withTransaction, type Settled, type TransactionPool } from "./transaction";

/** Where a caption file came from: a tutor's upload, or automatic captions. */
export type CaptionSource = "upload" | "transcribe";

/** A media_captions row as the app reads it. */
export type CaptionRecord = {
  readonly language: string;
  readonly label: string;
  readonly fileId: string;
  readonly cueCount: number;
  readonly source: CaptionSource;
  readonly updatedAt: string;
};

/** A tutor's caption file to list against its asset, once its object is in the bucket. */
export type NewCaption = {
  readonly assetId: string;
  /** A tag isCaptionLanguage accepts. */
  readonly language: string;
  /** The name as cleanCaptionLabel gave it. */
  readonly label: string;
  /** The new file's id, the one its object was put under: a new UUID for every save, as it is the caption's revision. */
  readonly fileId: string;
  readonly cueCount: number;
  readonly userId: number;
  /**
   * The file the save expects the language to hold now: the one whose revision the caption editor
   * read (task 5.2s). Left out, the save replaces whatever the language holds, as the upload area's
   * Replace means to.
   */
  readonly expectedFileId?: string;
};

/**
 * What saveCaption did: saved, with the file it replaced for the route to delete (null when it
 * replaced none); not_ready, when the asset isn't ready or is deleted; stale, when the save named
 * the file it expects and the language holds another or none; too_many, when the video already has
 * captions in 10 other languages. The refusals come in that order.
 */
export type CaptionSave =
  | { readonly kind: "saved"; readonly replacedFileId: string | null }
  | { readonly kind: "not_ready" }
  | { readonly kind: "stale" }
  | { readonly kind: "too_many" };

/** An automatic caption as caption-jobs.ts saves it: no uploader, source "transcribe". */
export type TranscribedCaption = {
  readonly assetId: string;
  readonly language: string;
  readonly label: string;
  readonly fileId: string;
  readonly cueCount: number;
};

/** What removeCaption did: removed, with the file for the route to delete; none, when the language had no file; or not_ready. */
export type CaptionRemoval =
  | { readonly kind: "removed"; readonly fileId: string }
  | { readonly kind: "none" }
  | { readonly kind: "not_ready" };

type Row = Readonly<Record<string, unknown>>;
type Held = { readonly language: string; readonly fileId: string };

const LOCK_ASSET_SQL = "SELECT status, deleted_at FROM media_assets WHERE id = $1 FOR UPDATE";
const HELD_SQL = "SELECT language, file_id FROM media_captions WHERE asset_id = $1";
// A language saved again keeps its key and created_at; every other value is the new file's.
const SAVE_SQL = `INSERT INTO media_captions (asset_id, language, label, source, file_id, cue_count, uploaded_by)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (asset_id, language) DO UPDATE SET label = EXCLUDED.label,
    source = EXCLUDED.source, file_id = EXCLUDED.file_id, cue_count = EXCLUDED.cue_count,
    uploaded_by = EXCLUDED.uploaded_by, updated_at = NOW()`;
const REMOVE_SQL = "DELETE FROM media_captions WHERE asset_id = $1 AND language = $2 RETURNING file_id";
const COLUMNS = "language, label, file_id, cue_count, source, updated_at";
const LIST_SQL = `SELECT ${COLUMNS} FROM media_captions WHERE asset_id = $1 ORDER BY language`;
const FIND_SQL = `SELECT ${COLUMNS} FROM media_captions WHERE asset_id = $1 AND language = $2`;
// Source and uploader are written in the SQL, so no parameter can make an automatic caption look like a
// tutor's. DO NOTHING, never DO UPDATE: a file the language gained meanwhile is the tutor's and stays.
const TRANSCRIBED_SQL = `INSERT INTO media_captions (asset_id, language, label, source, file_id, cue_count, uploaded_by)
  VALUES ($1, $2, $3, 'transcribe', $4, $5, NULL)
  ON CONFLICT (asset_id, language) DO NOTHING RETURNING file_id`;

const UPLOAD: CaptionSource = "upload";
const NOT_READY = Object.freeze({ kind: "not_ready" } as const);
const STALE = Object.freeze({ kind: "stale" } as const);
const TOO_MANY = Object.freeze({ kind: "too_many" } as const);
const NONE = Object.freeze({ kind: "none" } as const);

const LANGUAGE_RULE = "must be a BCP 47 tag in its usual case, such as en, pt-BR or zh-Hans";
const NAME_RULE = `must be a caption name as cleanCaptionLabel leaves it: 1 to ${CAPTION_LABEL_MAX} characters`;
const CUE_COUNT_RULE = `must be a whole number from 1 to ${CAPTION_CUES_MAX}`;

const isCaptionSource = (value: unknown): value is CaptionSource => value === "upload" || value === "transcribe";
// A stored or given name must be one cleanCaptionLabel would leave unchanged, so it can't hold
// what the captions menu would hide.
const isCleanName = (value: unknown): value is string => typeof value === "string" && cleanCaptionLabel(value) === value;
const isCueCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= CAPTION_CUES_MAX;

function readCaption(row: Row): CaptionRecord {
  return Object.freeze({
    language: checked("language", row.language, isCaptionLanguage, LANGUAGE_RULE),
    label: checked("label", row.label, isCleanName, NAME_RULE),
    fileId: uuidOf("file_id", row.file_id),
    cueCount: checked("cue_count", row.cue_count, isCueCount, CUE_COUNT_RULE),
    source: checked("source", row.source, isCaptionSource, "must be upload or transcribe"),
    updatedAt: isoOf("updated_at", row.updated_at),
  });
}

const readHeld = (row: Row): Held => ({
  language: checked("language", row.language, isCaptionLanguage, LANGUAGE_RULE),
  fileId: uuidOf("file_id", row.file_id),
});

// Every field is checked before a connection is taken: the route builds them all, so a bad one is a bug.
function checkedCaption(value: unknown): NewCaption {
  if (typeof value !== "object" || value === null) throw new TypeError("caption must be an object");
  const caption = value as Row;
  return {
    assetId: uuidOf("caption.assetId", caption.assetId),
    language: checked("caption.language", caption.language, isCaptionLanguage, LANGUAGE_RULE),
    label: checked("caption.label", caption.label, isCleanName, NAME_RULE),
    fileId: uuidOf("caption.fileId", caption.fileId),
    cueCount: checked("caption.cueCount", caption.cueCount, isCueCount, CUE_COUNT_RULE),
    userId: positiveOf("caption.userId", caption.userId),
    // Left out, no check; given, even as null, it must be a file id.
    ...(caption.expectedFileId === undefined ? {} : { expectedFileId: uuidOf("caption.expectedFileId", caption.expectedFileId) }),
  };
}

/**
 * Locks the asset's row before any caption row is read or written, and answers whether it can take
 * a change: only a ready asset that isn't deleted can, and an asset with no row can't. caption-jobs.ts
 * takes the same lock first, so caption files and caption jobs have one lock order.
 */
export async function lockReadyAsset(client: QueryClient, assetId: string): Promise<boolean> {
  const { rows } = await client.query(LOCK_ASSET_SQL, [assetId]);
  if (rows.length === 0) return false;
  const status = checked("status", rows[0].status, isAssetStatus, "must be an asset status");
  const deletedAt = isoOrNull("deleted_at", rows[0].deleted_at);
  return status === "ready" && deletedAt === null;
}

async function saveInTransaction(client: PoolClient, caption: NewCaption): Promise<Settled<CaptionSave>> {
  const { assetId, language, label, fileId, cueCount, userId, expectedFileId } = caption;
  if (!(await lockReadyAsset(client, assetId))) return rollBack<CaptionSave>(NOT_READY);
  const { rows } = await client.query(HELD_SQL, [assetId]);
  const held = rows.map(readHeld);
  // Under the lock, so no save or removal can land between this check and the upsert. A language
  // with no file holds none, so it never holds the expected one.
  if (expectedFileId !== undefined && held.find((entry) => entry.language === language)?.fileId !== expectedFileId) {
    return rollBack<CaptionSave>(STALE);
  }
  // A new file for a language the video has replaces that language's, so only the others count.
  if (held.filter((entry) => entry.language !== language).length >= CAPTION_LANGUAGES_MAX) return rollBack<CaptionSave>(TOO_MANY);
  await client.query(SAVE_SQL, [assetId, language, label, UPLOAD, fileId, cueCount, userId]);
  // The route deletes the replaced file after the commit. A save under the file id the language
  // already has replaced nothing, and handing that id back would delete the object the row names.
  const replaced = held.find((entry) => entry.language === language && entry.fileId !== fileId);
  return commit<CaptionSave>({ kind: "saved", replacedFileId: replaced?.fileId ?? null });
}

/**
 * Lists a tutor's caption file against its asset in one transaction: the asset's row locked first
 * and refused unless it is ready and not deleted, then its captions read, refused as stale when the
 * caption names an expected file the language doesn't hold, and refused when 10 other languages
 * have one, then the row saved, replacing any file the language had. The route puts the object
 * before this runs, and deletes the replaced one once this has committed.
 */
export async function saveCaption(caption: NewCaption, pool: TransactionPool = db): Promise<CaptionSave> {
  const checkedInput = checkedCaption(caption);
  return withTransaction((client) => saveInTransaction(client, checkedInput), pool);
}

async function removeInTransaction(client: PoolClient, assetId: string, language: string): Promise<Settled<CaptionRemoval>> {
  if (!(await lockReadyAsset(client, assetId))) return rollBack<CaptionRemoval>(NOT_READY);
  const { rows } = await client.query(REMOVE_SQL, [assetId, language]);
  if (rows.length === 0) return commit<CaptionRemoval>(NONE);
  return commit<CaptionRemoval>({ kind: "removed", fileId: uuidOf("file_id", rows[0].file_id) });
}

/**
 * Takes a language's caption file off its asset's list in one transaction, under the asset's lock
 * as saveCaption takes it. removed gives the file for the route to delete once this has committed;
 * none means the language had no file, so a repeated removal does no harm.
 */
export async function removeCaption(assetId: string, language: string, pool: TransactionPool = db): Promise<CaptionRemoval> {
  const id = uuidOf("assetId", assetId);
  const checkedLanguage = checked("language", language, isCaptionLanguage, LANGUAGE_RULE);
  return withTransaction((client) => removeInTransaction(client, id, checkedLanguage), pool);
}

/** The asset's caption files, in language order. */
export async function listCaptions(assetId: string, client: QueryClient = db): Promise<readonly CaptionRecord[]> {
  checkClient(client);
  const { rows } = await client.query(LIST_SQL, [uuidOf("assetId", assetId)]);
  return Object.freeze(rows.map(readCaption));
}

/** An automatic caption's fields, each checked as checkedCaption checks a tutor's: a new, frozen object. */
export function checkedTranscribedCaption(value: unknown): TranscribedCaption {
  if (typeof value !== "object" || value === null) throw new TypeError("caption must be an object");
  const caption = value as Row;
  return Object.freeze({
    assetId: uuidOf("caption.assetId", caption.assetId),
    language: checked("caption.language", caption.language, isCaptionLanguage, LANGUAGE_RULE),
    label: checked("caption.label", caption.label, isCleanName, NAME_RULE),
    fileId: uuidOf("caption.fileId", caption.fileId),
    cueCount: checked("caption.cueCount", caption.cueCount, isCueCount, CUE_COUNT_RULE),
  });
}

/**
 * Lists an automatic caption against its asset, inside the caller's transaction and under the asset's
 * lock the caller already holds (lockReadyAsset): every writer takes that lock, so no save can land
 * between the read and the insert. held when the language has a file of either source, which is
 * never replaced; too_many when 10 other languages have one; saved otherwise.
 */
export async function addTranscribedCaption(client: PoolClient, caption: TranscribedCaption): Promise<"saved" | "held" | "too_many"> {
  checkClient(client);
  const { assetId, language, label, fileId, cueCount } = checkedTranscribedCaption(caption);
  const { rows: heldRows } = await client.query(HELD_SQL, [assetId]);
  const held = heldRows.map(readHeld);
  if (held.some((entry) => entry.language === language)) return "held";
  // The language holds no file, so every held one counts, as in saveInTransaction.
  if (held.length >= CAPTION_LANGUAGES_MAX) return "too_many";
  const { rows } = await client.query(TRANSCRIBED_SQL, [assetId, language, label, fileId, cueCount]);
  return rows.length === 0 ? "held" : "saved";
}

/** The asset's caption file in one language, or null when it has none. */
export async function captionFor(assetId: string, language: string, client: QueryClient = db): Promise<CaptionRecord | null> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const checkedLanguage = checked("language", language, isCaptionLanguage, LANGUAGE_RULE);
  const { rows } = await client.query(FIND_SQL, [id, checkedLanguage]);
  return rows.length === 0 ? null : readCaption(rows[0]);
}
