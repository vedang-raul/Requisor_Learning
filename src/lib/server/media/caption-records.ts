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
// FB-LANGS (design 3.2 to 3.4): every statement that writes media_captions is here, a machine
// translation's too, whose insert and Translate again's swap write source 'transcribe' and no
// uploader in their own SQL. The editor's save carries a translation's lineage onto its new file, a
// Replace over the spoken language's file records that what its job made is gone, as a removal does, every
// save ends a translation running into its language (review finding S1), and a removal settles the video's
// caption languages in its own transaction. caption-settings.ts and caption-lineage.ts hold those statements
// and load no other caption module, so no import cycle forms.
import type { PoolClient } from "pg";
import { isAutoLanguage } from "@/lib/media/auto-languages";
import { isAssetStatus } from "@/lib/media/state";
import { db } from "@/lib/server/db";
import type { QueryClient } from "./authorization";
import { carryLineage, endRunningTranslation } from "./caption-lineage";
import {
  effectiveSettings, lockSettings, MADE_BEFORE_SETTINGS, markSpokenRemoved, untickLanguage, writeFirstSettings, type CaptionSettings,
} from "./caption-settings";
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

/**
 * A caption file to take off its asset's list, by whom, and whether translation is on: once a file is taken,
 * the removal settles the video's caption languages in the same transaction (FB-LANGS design 3.3).
 */
export type CaptionRemovalRequest = {
  readonly assetId: string;
  /** A tag isCaptionLanguage accepts. */
  readonly language: string;
  /** Who removes it: the settings it changes name them. */
  readonly userId: number;
  /** settings.media.translateCaptions: while it is on, a video with no settings row and no caption job reads as the defaults. */
  readonly translateOn: boolean;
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
// Translate again's swap (FB-LANGS design 3.4, Finish): a compare-and-set on the file it replaces. Source and
// uploader are written in the SQL, as TRANSCRIBED_SQL writes them, so no parameter can make a machine
// translation look like a tutor's file.
const REPLACE_TRANSLATED_SQL = `UPDATE media_captions SET label = $4, source = 'transcribe', file_id = $5, cue_count = $6, uploaded_by = NULL,
    updated_at = NOW()
  WHERE asset_id = $1 AND language = $2 AND file_id = $3 RETURNING file_id`;
const ANY_JOB_SQL = "SELECT 1 FROM media_caption_jobs WHERE asset_id = $1 LIMIT 1";

const UPLOAD: CaptionSource = "upload";
const NOT_READY = Object.freeze({ kind: "not_ready" } as const);
const STALE = Object.freeze({ kind: "stale" } as const);
const TOO_MANY = Object.freeze({ kind: "too_many" } as const);
const NONE = Object.freeze({ kind: "none" } as const);

const LANGUAGE_RULE = "must be a BCP 47 tag in its usual case, such as en, pt-BR or zh-Hans";
const NAME_RULE = `must be a caption name as cleanCaptionLabel leaves it: 1 to ${CAPTION_LABEL_MAX} characters`;
const CUE_COUNT_RULE = `must be a whole number from 1 to ${CAPTION_CUES_MAX}`;

const isCaptionSource = (value: unknown): value is CaptionSource => value === "upload" || value === "transcribe";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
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

/**
 * The video's caption settings row under its lock, as lockSettings reads it, or undefined when the row is there but
 * this build can't read it: a later build's language, or a hand edit. Its reader refuses such a row with a TypeError
 * naming the column once the statement has run, so the transaction goes on, and the save or removal commits as it did
 * before FB-LANGS, logged by the error's name alone: a damaged row costs only FB-LANGS's own part (design 3.6). That is
 * the only TypeError lockSettings can throw here, as the asset id and the client were checked before the transaction;
 * a database error still rolls everything back.
 */
async function lockedSettings(client: PoolClient, assetId: string, step: "save" | "remove"): Promise<CaptionSettings | null | undefined> {
  try {
    return await lockSettings(client, assetId);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    console.error(JSON.stringify({ event: "media_caption_settings_unreadable", step, error: error.name }));
    return undefined;
  }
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
  // Only the caption editor's save names the file it expects, so only it keeps a machine translation's
  // lineage (FB-LANGS design 3.2): the new file stays the tutor's correction of that translation (class 2).
  // An Add or a Replace names none, so its file is the tutor's own; over a file it takes that file away.
  if (expectedFileId !== undefined) await carryLineage(client, assetId, language, expectedFileId, fileId);
  else if (replaced !== undefined) await settleReplaced(client, caption);
  // Review finding S1: a translation running into this language could never place its file now (a first one finds
  // this file there, a Translate again finds the file it replaces gone), so it ends here, as an untick or a Remove
  // ends it, and stops at its next lease refresh. Last, so the locks come in Remove's order: asset, caption row,
  // settings row, then the attempt's.
  await endRunningTranslation(client, assetId, language);
  return commit<CaptionSave>({ kind: "saved", replacedFileId: replaced?.fileId ?? null });
}

// A Replace over the spoken language's file takes away what its automatic job made, as a Remove does, so nothing in
// that language comes from the video's sound now (fromSound, FB-LANGS design 3.6; L3's note): recorded the same way,
// by markSpokenRemoved, whose statement tests that the language's newest job completed, whatever translation's switch
// says. The editor's save keeps the job's captions, corrected, so it never comes here. Only an automatic language can
// be a video's spoken one, so a Replace in any other reads no settings.
async function settleReplaced(client: PoolClient, { assetId, language, userId }: NewCaption): Promise<void> {
  if (!isAutoLanguage(language)) return;
  const stored = await lockedSettings(client, assetId, "save");
  if (stored !== undefined && language === (stored ?? MADE_BEFORE_SETTINGS).spokenLanguage) await markSpokenRemoved(client, assetId, stored, userId);
}

/**
 * Lists a tutor's caption file against its asset in one transaction: the asset's row locked first
 * and refused unless it is ready and not deleted, then its captions read, refused as stale when the
 * caption names an expected file the language doesn't hold, and refused when 10 other languages
 * have one, then the row saved, replacing any file the language had, and a translation running into
 * the language ended, held. The route puts the object before this runs, and deletes the replaced one
 * once this has committed.
 */
export async function saveCaption(caption: NewCaption, pool: TransactionPool = db): Promise<CaptionSave> {
  const checkedInput = checkedCaption(caption);
  return withTransaction((client) => saveInTransaction(client, checkedInput), pool);
}

// Every field is checked before a connection is taken, as a save's are: the route builds them all.
function checkedRemoval(value: unknown): CaptionRemovalRequest {
  if (typeof value !== "object" || value === null) throw new TypeError("removal must be an object naming the caption to remove");
  const removal = value as Row;
  return {
    assetId: uuidOf("removal.assetId", removal.assetId),
    language: checked("removal.language", removal.language, isCaptionLanguage, LANGUAGE_RULE),
    userId: positiveOf("removal.userId", removal.userId),
    translateOn: checked("removal.translateOn", removal.translateOn, isBoolean, "must be true or false"),
  };
}

// A video with no settings row reads as effectiveSettings gives it; when that ticks the language, its first row
// goes in with the language unticked. While translation is off it reads as English alone whatever its jobs, so
// they are read only while translation is on.
async function untickUnstored(client: PoolClient, { assetId, language, userId, translateOn }: CaptionRemovalRequest): Promise<void> {
  if (!translateOn) return;
  const effective = effectiveSettings(null, { hasJobs: await hasCaptionJob(client, assetId), translateOn });
  if (!effective.languages.some((ticked) => ticked === language)) return;
  const { rows } = await client.query(HELD_SQL, [assetId]);
  const held = rows.map((row) => readHeld(row).language);
  await writeFirstSettings(client, assetId, effective, effective.languages.filter((ticked) => ticked !== language), held, userId);
}

// What a removal changes in the video's caption languages (FB-LANGS design 3.3, decision 16), in its own
// transaction so no 5-second read translates in the gap. The spoken language's removal is recorded when its
// newest job completed, as nothing will be made from the sound for it again, and its box stays ticked; any
// other language comes off the ticks and off due, and its running translation ends, so the run sends nothing
// more after its next lease refresh. The settings row is locked after the caption row's DELETE: every writer
// holds the asset's lock first, so the rows under it can't deadlock. A row this build can't read writes no
// settings, and a translation running into the language still ends, as its file is gone; none ever runs into
// the spoken language, so that needs no row to tell.
async function settleLanguages(client: PoolClient, removal: CaptionRemovalRequest): Promise<void> {
  const { assetId, language, userId } = removal;
  const stored = await lockedSettings(client, assetId, "remove");
  if (stored === undefined) {
    await endRunningTranslation(client, assetId, language);
    return;
  }
  // Without a row a video is spoken in English whichever way it reads (effectiveSettings), so no job is read for it.
  if (language === (stored ?? MADE_BEFORE_SETTINGS).spokenLanguage) {
    await markSpokenRemoved(client, assetId, stored, userId);
    return;
  }
  if (stored === null) await untickUnstored(client, removal);
  else await untickLanguage(client, assetId, language, userId);
  await endRunningTranslation(client, assetId, language);
}

async function removeInTransaction(client: PoolClient, removal: CaptionRemovalRequest): Promise<Settled<CaptionRemoval>> {
  const { assetId, language } = removal;
  if (!(await lockReadyAsset(client, assetId))) return rollBack<CaptionRemoval>(NOT_READY);
  const { rows } = await client.query(REMOVE_SQL, [assetId, language]);
  // Nothing taken, nothing settled: a repeat, or a stale view's Remove, changes no settings either.
  if (rows.length === 0) return commit<CaptionRemoval>(NONE);
  const fileId = uuidOf("file_id", rows[0].file_id);
  await settleLanguages(client, removal);
  return commit<CaptionRemoval>({ kind: "removed", fileId });
}

/**
 * Takes a language's caption file off its asset's list in one transaction, under the asset's lock
 * as saveCaption takes it, and settles the video's caption languages in the same transaction
 * (FB-LANGS design 3.3): any language but the spoken one comes off the ticks and off due and its
 * running translation ends; the spoken language's removal is recorded once its newest job completed.
 * removed gives the file for the route to delete once this has committed; none means the language
 * had no file, so a repeated removal does no harm and changes no settings.
 */
export async function removeCaption(removal: CaptionRemovalRequest, pool: TransactionPool = db): Promise<CaptionRemoval> {
  const checkedInput = checkedRemoval(removal);
  return withTransaction((client) => removeInTransaction(client, checkedInput), pool);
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

/**
 * Swaps a language's file for a machine translation's new one, inside the caller's transaction and under the
 * asset's lock it already holds, only while the language still holds `replacesFileId`: Translate again's
 * compare-and-set (FB-LANGS design 3.4, Finish). Written as an automatic caption is, source "transcribe" and
 * no uploader. True when it swapped; false, with nothing changed, when that file is gone. A first
 * translation's row goes in through addTranscribedCaption.
 */
export async function replaceTranslatedCaption(client: PoolClient, caption: TranscribedCaption, replacesFileId: string): Promise<boolean> {
  checkClient(client);
  const { assetId, language, label, fileId, cueCount } = checkedTranscribedCaption(caption);
  const replaces = uuidOf("replacesFileId", replacesFileId);
  const { rows } = await client.query(REPLACE_TRANSLATED_SQL, [assetId, language, replaces, label, fileId, cueCount]);
  return rows.length > 0;
}

/**
 * Whether the video has a caption job row of any status. A video with no caption settings row reads as the
 * defaults while it has none and translation is on (caption-settings.ts's effectiveSettings). For a caller
 * holding the asset's lock, which a first job's transaction takes too, so none lands before its write.
 */
export async function hasCaptionJob(client: QueryClient, assetId: string): Promise<boolean> {
  checkClient(client);
  const { rows } = await client.query(ANY_JOB_SQL, [uuidOf("assetId", assetId)]);
  return rows.length > 0;
}

/** The asset's caption file in one language, or null when it has none. */
export async function captionFor(assetId: string, language: string, client: QueryClient = db): Promise<CaptionRecord | null> {
  checkClient(client);
  const id = uuidOf("assetId", assetId);
  const checkedLanguage = checked("language", language, isCaptionLanguage, LANGUAGE_RULE);
  const { rows } = await client.query(FIND_SQL, [id, checkedLanguage]);
  return rows.length === 0 ? null : readCaption(rows[0]);
}
