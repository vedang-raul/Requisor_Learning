// The world caption-translations.test.ts and caption-translations-lease.test.ts share (FB-LANGS B7's tests of
// caption-translations.ts, one file split in two by subject): a connection that answers every statement of a
// start, a restart, a deferral or a finish as a test gives it, the rows it answers with unless told otherwise,
// and the inputs the tests send. Kept apart from fixtures/caption-translation.ts, which holds only the statements,
// the ids and a row. For tests that mock @/lib/server/db, as fixtures/repository.ts reads it.
import type { finishTranslation, restartTranslation, TranslationRequest } from "@/lib/server/media/caption-translations";
import { CAPTION_SETTINGS_SQL as SETTINGS, settingsRow } from "./caption-settings";
import { ATTEMPT, CAPTION_TRANSLATION_SQL as SQL, NEW_FILE, SOURCE_FILE, SPANISH_FILE, TRANSLATION_CREATED } from "./caption-translation";
import { CAPTION_SQL, fileIdOf } from "./captions";
import { loose } from "./errors";
import { ASSET, OWNER, connectTo, fakeClient, type Answer, type FakeClient, type Row } from "./repository";
import { CAPTION_JOB_SQL } from "./transcribe";

const { lockAsset: LOCK_ASSET, held: HELD } = CAPTION_SQL;
const { transcribed: TRANSCRIBED } = CAPTION_JOB_SQL;
export const READY: Row = Object.freeze({ status: "ready", deleted_at: null });
export const MOVED: readonly Row[] = [{ asset_id: ASSET }];
export const OPEN: Row = Object.freeze({ active: "0", today: "0", retry_ms: 1 });
// Spanish's own name, its one letter outside ASCII built here, so this file stays plain ASCII.
export const ESPANOL = `Espa${String.fromCodePoint(0xf1)}ol`;
export const ENGLISH: Row = Object.freeze({ language: "en", file_id: SOURCE_FILE });
export const SPANISH: Row = Object.freeze({ language: "es", file_id: SPANISH_FILE });
// Nine languages besides English and Spanish: with English, a video that holds them is full for Spanish.
export const NINE_OTHERS: readonly string[] = ["ar", "de", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"];
export const othersHeld = (languages: readonly string[]): readonly Row[] => languages.map((language, index) => ({ language, file_id: fileIdOf(index) }));
export const FULL: readonly Row[] = [ENGLISH, ...othersHeld(NINE_OTHERS)];
// What the compare-and-set on an expired lease gives back: the stopped attempt's language, kind and starter.
export const STOPPED: Row = Object.freeze({ language: "es", replaces_file_id: null, started_by: OWNER });

export type World = {
  /** The asset's row under its lock; null for no row. */
  readonly asset?: Row | null;
  /** The settings row under its lock. */
  readonly settings?: Answer;
  /** Whether the video has a caption job row of any kind. */
  readonly anyJob?: readonly Row[];
  /** The video's caption files: language and file id. */
  readonly held?: readonly Row[];
  /** The language's newest attempt, as an automatic start reads it for its kind. */
  readonly newest?: readonly Row[];
  readonly counts?: Answer;
  readonly daySum?: Answer;
  readonly insert?: Answer;
  /** The attempt's asset, read before any lock. */
  readonly owner?: readonly Row[];
  /** The compare-and-set on an expired lease. */
  readonly ended?: Answer;
  /** The attempt under its lock, at the finish. */
  readonly attempt?: readonly Row[];
  readonly transcribed?: Answer;
  readonly replaced?: readonly Row[];
};

/** A connection that answers every statement of a start, a restart, a deferral or a finish as given. */
export function world({
  asset = READY, settings = [settingsRow()], anyJob = [], held = [ENGLISH], newest = [], counts = [OPEN], daySum: sum = [{ chars: "0" }],
  insert = [{ created_at: TRANSLATION_CREATED }], owner = MOVED, ended = [STOPPED],
  attempt = [{ status: "starting", language: "es", replaces_file_id: null }], transcribed = [{ file_id: NEW_FILE }], replaced = [{ file_id: NEW_FILE }],
}: World = {}): FakeClient {
  return connectTo(fakeClient([
    [LOCK_ASSET, asset === null ? [] : [asset]],
    [SETTINGS.lock, settings],
    [SETTINGS.insert, MOVED],
    [SETTINGS.takeDue, MOVED],
    [SETTINGS.putDue, MOVED],
    [SQL.anyJob, anyJob],
    [HELD, held],
    [SQL.newest, newest],
    [SQL.counts, counts],
    [SQL.tooLong, []],
    [SQL.charsLock, [{}]],
    [SQL.daySum, sum],
    [SQL.insert, insert],
    [SQL.attemptAsset, owner],
    [SQL.endStopped, ended],
    [SQL.lockAttempt, attempt],
    [SQL.complete, []],
    [SQL.hold, []],
    [SQL.failGone, []],
    [SQL.replace, replaced],
    [TRANSCRIBED, transcribed],
  ]));
}

export const request = (changes: Readonly<Record<string, unknown>> = {}): TranslationRequest => loose<TranslationRequest>({
  assetId: ASSET, language: "es", sourceFileId: SOURCE_FILE, charCount: 1_200, startedBy: null, replacesFileId: null, ...changes,
});
export const restart = (changes: Readonly<Record<string, unknown>> = {}) =>
  loose<Parameters<typeof restartTranslation>[0]>({ id: ATTEMPT, sourceFileId: SOURCE_FILE, charCount: 1_200, ...changes });
export const finish = (changes: Readonly<Record<string, unknown>> = {}) =>
  loose<Parameters<typeof finishTranslation>[0]>({ id: ATTEMPT, assetId: ASSET, fileId: NEW_FILE, cueCount: 642, ...changes });
/** The attempt createTranslation answers with, as inserted. */
export const started = (id: unknown, changes: Readonly<Record<string, unknown>> = {}) => ({
  id, assetId: ASSET, language: "es", sourceLanguage: "en", sourceFileId: SOURCE_FILE, replacesFileId: null, status: "starting", errorCode: null,
  charCount: 1_200, sentChars: 0, fileId: null, savedFileId: null, startedBy: null, createdAt: TRANSLATION_CREATED.toISOString(), leaseExpired: false,
  ...changes,
});
/** The statements of a start that passes every check, after the asset's lock and the settings row's. */
export const CHECKS_AND_INSERT = [HELD, SQL.counts, SQL.charsLock, SQL.daySum, SQL.insert, SETTINGS.takeDue];
