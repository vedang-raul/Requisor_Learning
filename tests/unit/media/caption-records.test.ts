// The caption files a video has, in media_captions (plan task 5.1b): the rows the caption route and
// the player's list read, and the one transaction that saves or removes a language's file under the
// asset's lock. Only a ready asset that isn't deleted takes captions, in at most 10 languages; a save
// that names the file it expects the language to hold is refused as stale when it holds another or
// none (task 5.2s); and a refusal writes nothing. None of it calls AWS: the route puts the new object
// before the save and deletes the replaced one after the commit. FB-LANGS B8 (design 3.2 to 3.4): an editor
// save carries a machine translation's lineage onto its new file, a removal settles the video's caption
// languages in its own transaction (Remove unticks, takes off due and ends a running translation; the spoken
// language's removal records spoken_removed), and a machine translation's rows are written by fixed SQL only.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import * as ts from "typescript";
import type { AssetStatus } from "@/lib/media/types";
import type { QueryClient } from "@/lib/server/media/authorization";
import type { PoolClient } from "pg";
import {
  addTranscribedCaption, captionFor, checkedTranscribedCaption, hasCaptionJob, listCaptions, lockReadyAsset, removeCaption, replaceTranslatedCaption,
  saveCaption, type CaptionRemovalRequest, type NewCaption, type TranscribedCaption,
} from "@/lib/server/media/caption-records";
import { DEFAULT_CAPTION_SETTINGS, MADE_BEFORE_SETTINGS } from "@/lib/server/media/caption-settings";
import { CAPTION_CUES_MAX, CAPTION_LANGUAGES_MAX } from "@/lib/server/media/fields";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { CAPTION_SETTINGS_SQL as SETTINGS, NEWEST_JOB_TEST, settingsRow } from "./fixtures/caption-settings";
import {
  ATTEMPT, CAPTION_LINEAGE_SQL as LINEAGE, CAPTION_TRANSLATION_SQL, NEW_FILE, SPANISH_FILE, TUTOR_FILE,
} from "./fixtures/caption-translation";
import { CAPTION_FILE, CAPTION_SQL, captionRow, fileIdOf, OLD_CAPTION_FILE } from "./fixtures/captions";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, OWNER, callWith, connectTo, fakeClient, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool, statementsOf,
  type FakeClient, type Row,
} from "./fixtures/repository";
import { CAPTION_JOB_SQL } from "./fixtures/transcribe";

beforeEach(resetPool);

const { lockAsset: LOCK_ASSET, held: HELD, save: SAVE, remove: REMOVE, list: LIST, find: FIND } = CAPTION_SQL;
const { replaceTranslated: REPLACE_TRANSLATED, anyJob: ANY_JOB } = CAPTION_SQL;
const { transcribed: TRANSCRIBED } = CAPTION_JOB_SQL;
const READY: Row = { status: "ready", deleted_at: null };
// Ten languages other than en, the most a video may have besides it.
const TEN_OTHERS = ["ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"];
const SAVE_PARAMS = [ASSET, "en", "English", "upload", CAPTION_FILE, 2, OWNER];
const RECORD = { language: "en", label: "English", fileId: CAPTION_FILE, cueCount: 2, source: "upload", updatedAt: "2026-12-05T10:00:00.000Z" };
// Spanish's own name, its one letter outside ASCII built here, so this file stays plain ASCII.
const ESPANOL = `Espa${String.fromCodePoint(0xf1)}ol`;
// What a settings statement that moved its row answers.
const MOVED: readonly Row[] = [{ asset_id: ASSET }];
// Changed on purpose (review finding S1, 12 Dec): every save now ends a translation running into its language, last in
// its transaction, after the upsert and whatever the save settles (caption-records-running.test.ts pins why and how).
// Each save pin below that ends in END_RUN, "COMMIT" gained that statement for this reason alone.
const END_RUN = LINEAGE.endRunning;

const caption =(changes: Partial<Record<keyof NewCaption, unknown>> = {}): NewCaption =>
  loose<NewCaption>({ assetId: ASSET, language: "en", label: "English", fileId: CAPTION_FILE, cueCount: 2, userId: OWNER, ...changes });

/** The asset's caption languages and file ids, as the save reads them under the asset's lock. */
const heldRows = (languages: readonly string[]): readonly Row[] =>
  languages.map((language, index) => ({ language, file_id: fileIdOf(index) }));

type Found = {
  /** The asset's row under its lock; null for no row. */
  readonly asset?: Row | null;
  /** The asset's caption languages and file ids. */
  readonly held?: readonly Row[];
  /** What the removal's DELETE returns. */
  readonly removed?: readonly Row[];
  /** What an editor save's lineage UPDATE answers (the translation it moved), or the error it throws. */
  readonly carried?: readonly Row[] | Error;
  /** The video's caption settings row under the removal's lock; null for a video with no row; or the error the lock throws. */
  readonly settings?: Row | null | Error;
  /** Whether the video has a caption job row. */
  readonly hasJob?: boolean;
  /** The spoken language's newest job's status, which the statements recording spoken_removed test themselves; null for none. */
  readonly newestJob?: string | null;
  /** What ending the language's running translation answers (the attempt it ended), or the error it throws. */
  readonly ended?: readonly Row[] | Error;
};

/** A connection whose lock finds the asset as given, and whose reads find the captions and settings given. */
function captionWorld(found: Found = {}): FakeClient {
  const { asset = READY, held = [], removed = [], carried = [], settings = null, hasJob = false, newestJob = null, ended = [] } = found;
  // The statements that record spoken_removed hold the newest-job test in their own SQL; this applies it.
  const newestComplete = (_params: readonly unknown[], _asked: number, sql: string): readonly Row[] =>
    (sql.includes(NEWEST_JOB_TEST) && newestJob === "complete" ? MOVED : []);
  return connectTo(fakeClient([
    [LOCK_ASSET, asset === null ? [] : [asset]],
    [HELD, held],
    [REMOVE, removed],
    [LINEAGE.carry, carried],
    [SETTINGS.lock, settings === null ? [] : settings instanceof Error ? settings : [settings]],
    [ANY_JOB, hasJob ? [{ "?column?": 1 }] : []],
    [SETTINGS.markRemoved, newestComplete],
    [SETTINGS.markRemovedFirst, newestComplete],
    [SETTINGS.untick, MOVED],
    [SETTINGS.insert, MOVED],
    [LINEAGE.endRunning, ended],
  ]));
}

const NOT_READY_STATUSES: readonly AssetStatus[] = [
  "awaiting_upload", "uploading", "uploaded", "processing", "failed", "rejected", "quarantined", "deleting", "deleted",
];
// Every asset that can't take captions: each status but ready, a ready asset marked deleted, and none.
const NOT_READY: readonly (readonly [string, Row | null])[] = [
  ...NOT_READY_STATUSES.map((status) => [`an asset that is ${status}`, { status, deleted_at: null }] as const),
  ["a ready asset marked deleted", { status: "ready", deleted_at: new Date("2026-12-05T09:00:00.000Z") }],
  ["no asset row", null],
];

describe("saveCaption", () => {
  it("locks the asset, reads its captions, then saves the row: a first save replaces no file", async () => {
    const client = captionWorld();
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: null });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, END_RUN, "COMMIT"]);
    expect([LOCK_ASSET, HELD].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET]]);
    expect(callWith(client, SAVE).params).toEqual(SAVE_PARAMS);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  // Changed on purpose (review finding RS-2; design 3.6, fromSound): a Replace in the spoken language now also records,
  // as a Remove does, that what its job made is gone, by a statement that tests itself that the job completed. This
  // video has no settings row and no job, so the made-before reading's insert writes nothing.
  it("saves over a language's row and returns the file it replaced, for the route to delete after the commit", async () => {
    const client = captionWorld({ held: [{ language: "de", file_id: fileIdOf(1) }, { language: "en", file_id: OLD_CAPTION_FILE }] });
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, SETTINGS.markRemovedFirst, END_RUN, "COMMIT"]);
    expect(callWith(client, SAVE).params).toEqual(SAVE_PARAMS);
  });

  it.each(NOT_READY)("refuses %s as not_ready, rolling back with nothing read or written", async (_label, asset) => {
    const client = captionWorld({ asset });
    expect(await saveCaption(caption())).toEqual({ kind: "not_ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it(`refuses an 11th language as too_many: a video has captions in at most ${CAPTION_LANGUAGES_MAX}`, async () => {
    expect(CAPTION_LANGUAGES_MAX).toBe(10);
    const client = captionWorld({ held: heldRows(TEN_OTHERS) });
    expect(await saveCaption(caption())).toEqual({ kind: "too_many" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, "ROLLBACK"]);
  });

  it("saves a 10th language, and a new file for one of 10, which counts only the others", async () => {
    captionWorld({ held: heldRows(TEN_OTHERS.slice(1)) });
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: null });
    const replacing = captionWorld({ held: [...heldRows(TEN_OTHERS.slice(1)), { language: "en", file_id: OLD_CAPTION_FILE }] });
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
    expect(ran(replacing, SAVE)).toBe(true);
  });

  it("uses the pool it is given", async () => {
    const client = fakeClient([[LOCK_ASSET, [READY]]]);
    const pool = { connect: jest.fn(async () => client) };
    expect(await saveCaption(caption(), loose<TransactionPool>(pool))).toEqual({ kind: "saved", replacedFileId: null });
    expect([pool.connect.mock.calls.length, poolConnect.mock.calls.length, client.release.mock.calls.length]).toEqual([1, 0, 1]);
  });

  it("throws the database's error, rolling back, when a statement inside the transaction fails", async () => {
    const failure = new Error("connection lost");
    const client = connectTo(fakeClient([[LOCK_ASSET, [READY]], [HELD, []], [SAVE, failure]]));
    expect(await rejectionOf(() => saveCaption(caption()))).toBe(failure);
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it.each<readonly [string, Found, string]>([
    ["an unknown status", { asset: { status: "gone", deleted_at: null } }, "status"],
    ["a deletion time that isn't a time", { asset: { status: "ready", deleted_at: "2026-12-05" } }, "deleted_at"],
    ["a held language that isn't one", { held: [{ language: "EN", file_id: OLD_CAPTION_FILE }] }, "language"],
    ["a held file id that isn't one", { held: [{ language: "en", file_id: "x" }] }, "file_id"],
  ])("throws, rolling back with nothing written, on %s from the database", async (_label, found, column) => {
    const client = captionWorld(found);
    expect(isRefusalOf(await rejectionOf(() => saveCaption(caption())), column)).toBe(true);
    expect([statementsOf(client).slice(-1), ran(client, SAVE)]).toEqual([["ROLLBACK"], false]);
  });

  // The caption editor's save (task 5.2s) names the file it read; the check runs under the lock,
  // after the captions are read and before the language count, so nothing can land between it
  // and the save.
  // Changed on purpose (FB-LANGS B8, design 3.2): an editor save now also carries a machine translation's
  // lineage after the upsert, in the same transaction. Here no translation led to the file, so it moves no
  // row and the save stands as before.
  it("saves when the language still holds the expected file, and gives that file back for the route to delete", async () => {
    const client = captionWorld({ held: [{ language: "de", file_id: fileIdOf(1) }, { language: "en", file_id: OLD_CAPTION_FILE }] });
    expect(await saveCaption(caption({ expectedFileId: OLD_CAPTION_FILE }))).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, LINEAGE.carry, END_RUN, "COMMIT"]);
    // The row takes the new file's id, never the expected one.
    expect(callWith(client, SAVE).params).toEqual(SAVE_PARAMS);
  });

  // FB-LANGS B8 (design 3.2, decision 14): only the caption editor's save names the file it expects, so only
  // it keeps a translation's lineage. The UPDATE runs after the upsert, under the same lock and in the same
  // transaction, and moves saved_file_id from the file the editor read to the new one.
  it("carries a translation's lineage onto the editor's new file after the upsert, in the same transaction", async () => {
    const client = captionWorld({ held: [{ language: "en", file_id: fileIdOf(1) }, { language: "es", file_id: SPANISH_FILE }], carried: [{ id: ATTEMPT }] });
    const saved = await saveCaption(caption({ language: "es", label: ESPANOL, expectedFileId: SPANISH_FILE }));
    expect(saved).toEqual({ kind: "saved", replacedFileId: SPANISH_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, LINEAGE.carry, END_RUN, "COMMIT"]);
    expect(callWith(client, LINEAGE.carry).params).toEqual([ASSET, "es", SPANISH_FILE, CAPTION_FILE]);
    expect(callWith(client, SAVE).params).toEqual([ASSET, "es", ESPANOL, "upload", CAPTION_FILE, 2, OWNER]);
  });

  // An Add or a Replace names no expected file, so it breaks the lineage: the file is the tutor's own (class 3).
  // Changed on purpose (review finding RS-2): a Replace now reads the settings, to learn whether its language is the
  // spoken one; Spanish isn't, so nothing more is written.
  it("carries no lineage for a save that names no expected file, as an Add or a Replace", async () => {
    const client = captionWorld({ held: [{ language: "es", file_id: SPANISH_FILE }], carried: [{ id: ATTEMPT }] });
    expect(await saveCaption(caption({ language: "es", label: ESPANOL }))).toEqual({ kind: "saved", replacedFileId: SPANISH_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, END_RUN, "COMMIT"]);
    expect(ran(client, LINEAGE.carry)).toBe(false);
  });

  it("throws the database's error, rolling back the save, when the lineage update fails", async () => {
    const failure = new Error("deadlock detected on relation media_caption_translations");
    const client = captionWorld({ held: [{ language: "es", file_id: SPANISH_FILE }], carried: failure });
    expect(await rejectionOf(() => saveCaption(caption({ language: "es", label: ESPANOL, expectedFileId: SPANISH_FILE })))).toBe(failure);
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, LINEAGE.carry, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it.each<readonly [string, readonly Row[]]>([
    ["holds another file", [{ language: "en", file_id: fileIdOf(3) }]],
    ["has no file, even with the expected one under another language", [{ language: "de", file_id: OLD_CAPTION_FILE }]],
    ["has no file, beside ten other languages: stale comes before too_many", heldRows(TEN_OTHERS)],
  ])("refuses as stale, rolling back with nothing written, when the language %s", async (_label, held) => {
    const client = captionWorld({ held });
    expect(await saveCaption(caption({ expectedFileId: OLD_CAPTION_FILE }))).toEqual({ kind: "stale" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("refuses not_ready before stale, reading no captions", async () => {
    const client = captionWorld({ asset: { status: "processing", deleted_at: null }, held: [{ language: "en", file_id: fileIdOf(3) }] });
    expect(await saveCaption(caption({ expectedFileId: OLD_CAPTION_FILE }))).toEqual({ kind: "not_ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, "ROLLBACK"]);
  });

  // The route deletes the replaced file after the commit, so a save under the file id the language
  // already has must not hand that id back: it is the object the saved row names.
  it("gives no replaced file when a language is saved again under the file id it already has", async () => {
    const client = captionWorld({ held: [{ language: "en", file_id: CAPTION_FILE }] });
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: null });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, END_RUN, "COMMIT"]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["no caption", () => saveCaption(loose<NewCaption>(null)), "caption"],
    ["a bad asset id", () => saveCaption(caption({ assetId: "x" })), "caption.assetId"],
    ["a language in another case", () => saveCaption(caption({ language: "en-us" })), "caption.language"],
    ["a name that isn't clean", () => saveCaption(caption({ label: " English" })), "caption.label"],
    ["a name of 41 characters", () => saveCaption(caption({ label: "a".repeat(41) })), "caption.label"],
    ["a bad file id", () => saveCaption(caption({ fileId: "x" })), "caption.fileId"],
    ["no cues", () => saveCaption(caption({ cueCount: 0 })), "caption.cueCount"],
    [`more than ${CAPTION_CUES_MAX} cues`, () => saveCaption(caption({ cueCount: CAPTION_CUES_MAX + 1 })), "caption.cueCount"],
    ["a cue count as text", () => saveCaption(caption({ cueCount: "2" })), "caption.cueCount"],
    ["a user id of 0", () => saveCaption(caption({ userId: 0 })), "caption.userId"],
    ["no user id", () => saveCaption(caption({ userId: null })), "caption.userId"],
    ["an expected file id that isn't one", () => saveCaption(caption({ expectedFileId: "x" })), "caption.expectedFileId"],
    ["an expected file id of null", () => saveCaption(caption({ expectedFileId: null })), "caption.expectedFileId"],
    ["a pool without connect", () => saveCaption(caption(), loose<TransactionPool>({})), "pool"],
  ])("refuses %s before it connects", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("takes a caption of one cue and one of the most cues", async () => {
    const client = captionWorld();
    await saveCaption(caption({ cueCount: 1 }));
    await saveCaption(caption({ cueCount: CAPTION_CUES_MAX }));
    expect(client.calls.filter((call) => call.sql === SAVE).map((call) => call.params[5])).toEqual([1, CAPTION_CUES_MAX]);
  });
});

// Review finding RS-2 (design 3.6, fromSound; L3's note, mock:766): an Add or a Replace over the spoken language's file
// takes away what its automatic job made, as a Remove does, so the line under the boxes must drop "English captions are
// made from the video's sound." It is recorded as a Remove records it (spoken_removed, through markSpokenRemoved, whose
// statements test that the newest job completed), after the upsert in the save's own transaction, whatever translation's
// switch says, so a later switch-on reads it right. The editor's save keeps the job's captions, corrected.
describe("saveCaption: a Replace in the spoken language", () => {
  const ENGLISH_HELD: readonly Row[] = [{ language: "en", file_id: OLD_CAPTION_FILE }];

  it.each<readonly [string | null, number]>([["complete", 1], ["failed", 0], ["skipped", 0], [null, 0]])(
    "records that its job's captions are gone, by a statement that tests the newest job (%p) itself",
    async (newestJob, moved) => {
      const client = captionWorld({ held: ENGLISH_HELD, settings: settingsRow(), newestJob });
      expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
      expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, SETTINGS.markRemoved, END_RUN, "COMMIT"]);
      expect(callWith(client, SETTINGS.markRemoved).params).toEqual([ASSET, "en", OWNER]);
      const index = statementsOf(client).indexOf(SETTINGS.markRemoved);
      expect((await (client.query.mock.results[index].value as Promise<{ rowCount: number }>)).rowCount).toBe(moved);
    },
  );

  it("with no settings row, writes the made-before reading with the flag set, as a Remove does", async () => {
    const client = captionWorld({ held: ENGLISH_HELD, newestJob: "complete" });
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, SETTINGS.markRemovedFirst, END_RUN, "COMMIT"]);
    expect(callWith(client, SETTINGS.markRemovedFirst).params).toEqual([ASSET, "en", '["en"]', "[]", OWNER]);
  });

  it("tests the stored spoken language, which Part E may make Spanish: a Replace of English then records nothing", async () => {
    const spanish = settingsRow({ spoken_language: "es", languages: ["en", "es"], due: ["en"] });
    const english = captionWorld({ held: ENGLISH_HELD, settings: spanish, newestJob: "complete" });
    await saveCaption(caption());
    expect(statementsOf(english)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, END_RUN, "COMMIT"]);
    const replaced = captionWorld({ held: [{ language: "es", file_id: SPANISH_FILE }], settings: spanish, newestJob: "complete" });
    await saveCaption(caption({ language: "es", label: ESPANOL }));
    expect(callWith(replaced, SETTINGS.markRemoved).params).toEqual([ASSET, "es", OWNER]);
  });

  it("reads no settings for the editor's save, for an Add over no file, or for a language that can't be spoken, as French", async () => {
    const editor = captionWorld({ held: ENGLISH_HELD, settings: settingsRow(), newestJob: "complete" });
    await saveCaption(caption({ expectedFileId: OLD_CAPTION_FILE }));
    const added = captionWorld({ settings: settingsRow(), newestJob: "complete" });
    await saveCaption(caption());
    const french = captionWorld({ held: [{ language: "fr", file_id: TUTOR_FILE }], settings: settingsRow(), newestJob: "complete" });
    expect(await saveCaption(caption({ language: "fr", label: "French" }))).toEqual({ kind: "saved", replacedFileId: TUTOR_FILE });
    expect([editor, added, french].map(statementsOf)).toEqual([
      ["BEGIN", LOCK_ASSET, HELD, SAVE, LINEAGE.carry, END_RUN, "COMMIT"],
      ["BEGIN", LOCK_ASSET, HELD, SAVE, END_RUN, "COMMIT"],
      ["BEGIN", LOCK_ASSET, HELD, SAVE, END_RUN, "COMMIT"],
    ]);
  });

  it("commits the save on a settings row this build can't read, recording nothing and logging only the error's name", async () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    const client = captionWorld({ held: ENGLISH_HELD, settings: settingsRow({ languages: ["es"] }), newestJob: "complete" });
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, END_RUN, "COMMIT"]);
    expect(errors.mock.calls).toEqual([[JSON.stringify({ event: "media_caption_settings_unreadable", step: "save", error: "TypeError" })]]);
    errors.mockRestore();
  });

  it("throws the database's error, rolling back the save, when the settings lock fails", async () => {
    const failure = new Error("canceling statement due to lock timeout");
    const client = captionWorld({ held: ENGLISH_HELD, settings: failure });
    expect(await rejectionOf(() => saveCaption(caption()))).toBe(failure);
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, "ROLLBACK"]);
  });
});

/** A removal as the caption route asks for it: by default the owner's of English, with translation off. */
const removal = (changes: Partial<Record<keyof CaptionRemovalRequest, unknown>> = {}): CaptionRemovalRequest =>
  loose<CaptionRemovalRequest>({ assetId: ASSET, language: "en", userId: OWNER, translateOn: false, ...changes });

// Changed on purpose (FB-LANGS B8, design 3.3): a removal now names who removes the file and whether translation
// is on, and once it has taken a file it settles the video's caption languages in the same transaction. With no
// settings row, removing the spoken language tries to record spoken_removed, which needs a complete newest job.
describe("removeCaption", () => {
  it("removes a language's row under the asset's lock and gives its file, for the route to delete after the commit", async () => {
    const client = captionWorld({ removed: [{ file_id: OLD_CAPTION_FILE }] });
    expect(await removeCaption(removal())).toEqual({ kind: "removed", fileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, SETTINGS.markRemovedFirst, "COMMIT"]);
    expect([LOCK_ASSET, REMOVE, SETTINGS.lock].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET, "en"], [ASSET]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  // Nothing taken, nothing settled: a repeat, or a stale view's Remove, changes no settings either.
  it.each(["en", "es"])("gives none when the language (%s) has no file, so a second removal does no harm", async (language) => {
    const client = captionWorld({ removed: [], settings: settingsRow() });
    expect(await removeCaption(removal({ language }))).toEqual({ kind: "none" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, "COMMIT"]);
  });

  it.each(NOT_READY)("refuses %s as not_ready, rolling back with nothing removed", async (_label, asset) => {
    const client = captionWorld({ asset, removed: [{ file_id: OLD_CAPTION_FILE }] });
    expect(await removeCaption(removal())).toEqual({ kind: "not_ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, "ROLLBACK"]);
  });

  it("throws, rolling back the removal, on a file id that isn't one", async () => {
    const client = captionWorld({ removed: [{ file_id: "x" }] });
    expect(isRefusalOf(await rejectionOf(() => removeCaption(removal())), "file_id")).toBe(true);
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, "ROLLBACK"]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["no removal", () => removeCaption(loose<CaptionRemovalRequest>(null)), "removal"],
    ["a bad asset id", () => removeCaption(removal({ assetId: "x" })), "removal.assetId"],
    ["a language that isn't one", () => removeCaption(removal({ language: "english" })), "removal.language"],
    ["a user id of 0", () => removeCaption(removal({ userId: 0 })), "removal.userId"],
    ["no user id", () => removeCaption(removal({ userId: undefined })), "removal.userId"],
    ["a translation switch that isn't true or false", () => removeCaption(removal({ translateOn: "on" })), "removal.translateOn"],
    ["a pool without connect", () => removeCaption(removal(), loose<TransactionPool>(null)), "pool"],
  ])("refuses %s before it connects", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });
});

// FB-LANGS B8 (design 3.3, decision 16): a removal settles the video's caption languages in its own
// transaction, after the asset's lock and the caption row's DELETE, so no 5-second read translates in the gap.
// Every writer takes the asset's lock first, so the settings row and the attempt's row are locked under it.
describe("removeCaption: the video's caption languages", () => {
  it.each([false, true])(
    "unticks a language that isn't the spoken one, takes it off due and ends its running translation (translation on: %p)",
    async (translateOn) => {
      const client = captionWorld({ removed: [{ file_id: SPANISH_FILE }], settings: settingsRow(), ended: [{ id: ATTEMPT }] });
      expect(await removeCaption(removal({ language: "es", translateOn }))).toEqual({ kind: "removed", fileId: SPANISH_FILE });
      expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, SETTINGS.untick, LINEAGE.endRunning, "COMMIT"]);
      expect([SETTINGS.untick, LINEAGE.endRunning].map((sql) => callWith(client, sql).params)).toEqual([[ASSET, "es", OWNER], [ASSET, "es"]]);
      // The untick's own SQL takes the language off due as it takes it off the ticks.
      expect(SETTINGS.untick).toContain("SET languages = languages - $2::text, due = due - $2::text");
    },
  );

  // Remove works on any language; the untick's own guard moves only a ticked one that isn't spoken.
  it("runs the same statements for a tutor's own file in a language the settings don't tick, as French", async () => {
    const client = captionWorld({ removed: [{ file_id: TUTOR_FILE }], settings: settingsRow() });
    expect(await removeCaption(removal({ language: "fr" }))).toEqual({ kind: "removed", fileId: TUTOR_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, SETTINGS.untick, LINEAGE.endRunning, "COMMIT"]);
    expect(SETTINGS.untick).toContain("spoken_language <> $2::text AND languages @> jsonb_build_array($2::text)");
  });

  it.each<readonly [string | null, number]>([["complete", 1], ["failed", 0], ["held", 0], ["skipped", 0], ["no_speech", 0], [null, 0]])(
    "records the spoken language's removal by a statement that tests its newest job (%p) itself, and leaves its box ticked",
    async (newestJob, moved) => {
      const client = captionWorld({ removed: [{ file_id: CAPTION_FILE }], settings: settingsRow(), newestJob });
      expect(await removeCaption(removal())).toEqual({ kind: "removed", fileId: CAPTION_FILE });
      expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, SETTINGS.markRemoved, "COMMIT"]);
      expect(callWith(client, SETTINGS.markRemoved).params).toEqual([ASSET, "en", OWNER]);
      const index = statementsOf(client).indexOf(SETTINGS.markRemoved);
      expect((await (client.query.mock.results[index].value as Promise<{ rowCount: number }>)).rowCount).toBe(moved);
      expect([SETTINGS.markRemoved.includes(NEWEST_JOB_TEST), SETTINGS.markRemoved.includes("languages")]).toEqual([true, false]);
    },
  );

  it.each([false, true])(
    "with no settings row, records the spoken language's removal as the made-before reading with the flag set (translation on: %p)",
    async (translateOn) => {
      const client = captionWorld({ removed: [{ file_id: CAPTION_FILE }], newestJob: "complete" });
      expect(await removeCaption(removal({ translateOn }))).toEqual({ kind: "removed", fileId: CAPTION_FILE });
      expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, SETTINGS.markRemovedFirst, "COMMIT"]);
      expect(callWith(client, SETTINGS.markRemovedFirst).params).toEqual([ASSET, "en", '["en"]', "[]", OWNER]);
    },
  );

  // A video whose first caption job hasn't run (a trimmed take's waits for its full-length copy) reads as the
  // defaults while translation is on: English and Spanish ticked, Spanish due. Removing the tutor's own Spanish
  // there unticks it by writing the video's first row, the defaults with Spanish unticked.
  it("with no settings row and no caption job while translation is on, writes the first row: the defaults with the language unticked", async () => {
    const client = captionWorld({ removed: [{ file_id: TUTOR_FILE }], held: [{ language: "en", file_id: CAPTION_FILE }] });
    expect(await removeCaption(removal({ language: "es", translateOn: true }))).toEqual({ kind: "removed", fileId: TUTOR_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, ANY_JOB, HELD, SETTINGS.insert, LINEAGE.endRunning, "COMMIT"]);
    expect(callWith(client, SETTINGS.insert).params).toEqual([ASSET, "en", '["en"]', "[]", false, OWNER]);
  });

  it.each<readonly [string, Found, boolean, string, readonly string[]]>([
    ["translation off, whatever the jobs: English alone, so they aren't read", {}, false, "es", [SETTINGS.lock]],
    ["a caption job: made before translation, English alone", { hasJob: true }, true, "es", [SETTINGS.lock, ANY_JOB]],
    ["a language the defaults don't tick, as a tutor's own French", {}, true, "fr", [SETTINGS.lock, ANY_JOB]],
  ])("with no settings row, writes none for %s", async (_label, found, translateOn, language, settled) => {
    const client = captionWorld({ removed: [{ file_id: TUTOR_FILE }], ...found });
    expect(await removeCaption(removal({ language, translateOn }))).toEqual({ kind: "removed", fileId: TUTOR_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, ...settled, LINEAGE.endRunning, "COMMIT"]);
  });

  // Until Part E a video with no row is spoken in English whichever way it reads, so the removal needs no job read for it.
  it("takes the spoken language of a video with no row from either of its readings, which agree", () => {
    expect([DEFAULT_CAPTION_SETTINGS.spokenLanguage, MADE_BEFORE_SETTINGS.spokenLanguage]).toEqual(["en", "en"]);
  });

  // Changed on purpose (review finding RP-1; design 3.6 and C2: a damaged settings or translation row costs only
  // FB-LANGS's own part, never what the app did before it). This pinned a rollback: a settings row this build can't
  // read (a later build's language, a hand edit) took the whole removal back, so Remove, which never read this table
  // before FB-LANGS, answered 500 for every language on that video, the tutor's own French included. The removal now
  // commits as it did before FB-LANGS and writes no settings; a translation running into the language still ends,
  // since its file is gone (none ever runs into the spoken one); the skip is logged by the error's name alone.
  it.each(["es", "en", "fr"])(
    "commits the removal (%s) on a settings row this build can't read, writing no settings and ending a running translation",
    async (language) => {
      const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
      const client = captionWorld({
        removed: [{ file_id: SPANISH_FILE }], settings: settingsRow({ languages: ["es"] }), newestJob: "complete", ended: [{ id: ATTEMPT }],
      });
      expect(await removeCaption(removal({ language, translateOn: true }))).toEqual({ kind: "removed", fileId: SPANISH_FILE });
      expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, LINEAGE.endRunning, "COMMIT"]);
      expect(callWith(client, LINEAGE.endRunning).params).toEqual([ASSET, language]);
      expect(errors.mock.calls).toEqual([[JSON.stringify({ event: "media_caption_settings_unreadable", step: "remove", error: "TypeError" })]]);
      errors.mockRestore();
    },
  );

  // Only the row's reader is caught: a database error on the settings lock still takes the removal back with it.
  it("throws the database's error, rolling back the removal, when the settings lock itself fails", async () => {
    const failure = new Error("canceling statement due to lock timeout");
    const client = captionWorld({ removed: [{ file_id: SPANISH_FILE }], settings: failure });
    expect(await rejectionOf(() => removeCaption(removal({ language: "es" })))).toBe(failure);
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, "ROLLBACK"]);
  });

  it("throws the database's error, rolling back the removal and the untick, when ending the running translation fails", async () => {
    const failure = new Error("canceling statement due to statement timeout");
    const client = captionWorld({ removed: [{ file_id: SPANISH_FILE }], settings: settingsRow(), ended: failure });
    expect(await rejectionOf(() => removeCaption(removal({ language: "es" })))).toBe(failure);
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, SETTINGS.lock, SETTINGS.untick, LINEAGE.endRunning, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

describe("listCaptions and captionFor", () => {
  it("lists an asset's captions in language order through the shared pool", async () => {
    const pool = poolAnswers([[LIST, [captionRow(), captionRow({ language: "fr", label: "Fran\u00e7ais", file_id: fileIdOf(2), cue_count: 7 })]]]);
    const found = await listCaptions(ASSET);
    expect(found).toEqual([RECORD, { ...RECORD, language: "fr", label: "Fran\u00e7ais", fileId: fileIdOf(2), cueCount: 7 }]);
    expect([Object.isFrozen(found), Object.isFrozen(found[0])]).toEqual([true, true]);
    expect(pool.calls).toEqual([{ sql: LIST, params: [ASSET] }]);
  });

  it("lists none for an asset with no captions", async () => {
    poolAnswers([[LIST, []]]);
    expect(await listCaptions(ASSET)).toEqual([]);
  });

  it("finds one language's caption, or null", async () => {
    const pool = poolAnswers([[FIND, (params) => (params[1] === "en" ? [captionRow()] : [])]]);
    expect(await captionFor(ASSET, "en")).toEqual(RECORD);
    expect(await captionFor(ASSET, "de")).toBeNull();
    expect(pool.calls).toEqual([{ sql: FIND, params: [ASSET, "en"] }, { sql: FIND, params: [ASSET, "de"] }]);
  });

  it("use the client they are given", async () => {
    const client = fakeClient([[LIST, [captionRow()]], [FIND, [captionRow({ source: "transcribe" })]]]);
    expect(await listCaptions(ASSET, client)).toEqual([RECORD]);
    expect(await captionFor(ASSET, "en", client)).toEqual({ ...RECORD, source: "transcribe" });
    expect([statementsOf(client), poolQuery.mock.calls.length]).toEqual([[LIST, FIND], 0]);
  });

  it("reads the edges of each column: one cue, the most cues, a 40-character name, and Transcribe's captions", async () => {
    const rows = [
      captionRow({ cue_count: 1 }),
      captionRow({ language: "zh-Hant-TW", cue_count: CAPTION_CUES_MAX, label: "a".repeat(40), source: "transcribe" }),
    ];
    poolAnswers([[LIST, rows]]);
    expect((await listCaptions(ASSET)).map(({ cueCount, label, source }) => [cueCount, label.length, source])).toEqual([
      [1, 7, "upload"],
      [CAPTION_CUES_MAX, 40, "transcribe"],
    ]);
  });

  it.each<readonly [string, Row, string]>([
    ["a language in another case", { language: "EN" }, "language"],
    ["no language", { language: null }, "language"],
    ["a name that isn't clean", { label: " English" }, "label"],
    ["an empty name", { label: "" }, "label"],
    ["a name of 41 characters", { label: "a".repeat(41) }, "label"],
    ["a name that isn't text", { label: 5 }, "label"],
    ["a file id that isn't one", { file_id: "x" }, "file_id"],
    ["no cues", { cue_count: 0 }, "cue_count"],
    ["one cue too many", { cue_count: CAPTION_CUES_MAX + 1 }, "cue_count"],
    ["a cue count as text", { cue_count: "2" }, "cue_count"],
    ["a cue count that isn't whole", { cue_count: 1.5 }, "cue_count"],
    ["an unknown source", { source: "auto" }, "source"],
    ["a source named like an object's own property", { source: "constructor" }, "source"],
    ["an update time as text", { updated_at: "2026-12-05T10:00:00.000Z" }, "updated_at"],
  ])("throws on %s in a row, naming the column", async (_label, changes, column) => {
    poolAnswers([[LIST, [captionRow(changes)]], [FIND, [captionRow(changes)]]]);
    expect(isRefusalOf(await rejectionOf(() => listCaptions(ASSET)), column)).toBe(true);
    expect(isRefusalOf(await rejectionOf(() => captionFor(ASSET, "en")), column)).toBe(true);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => listCaptions("x"), "assetId"],
    ["a client without query", () => listCaptions(ASSET, loose<QueryClient>({})), "client"],
    ["a bad asset id", () => captionFor(ASSET.toUpperCase(), "en"), "assetId"],
    ["a language that isn't one", () => captionFor(ASSET, "en_US"), "language"],
    ["a client without query", () => captionFor(ASSET, "en", loose<QueryClient>(null)), "client"],
  ])("refuse %s before any query", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

// An automatic caption's row (plan task 5.3a): caption-jobs.ts writes it under the asset's lock it
// already holds, so this takes no lock and no transaction of its own. A tutor's file always wins.
describe("addTranscribedCaption", () => {
  const auto =(changes: Partial<Record<keyof TranscribedCaption, unknown>> = {}): TranscribedCaption =>
    loose<TranscribedCaption>({ assetId: ASSET, language: "en", label: "English", fileId: CAPTION_FILE, cueCount: 2, ...changes });
  const add = (client: FakeClient, caption: TranscribedCaption = auto()) => addTranscribedCaption(loose<PoolClient>(client), caption);

  it("addTranscribedCaption reads the held languages, then writes source transcribe with no uploader", async () => {
    const client = fakeClient([[HELD, []], [TRANSCRIBED, [{ file_id: CAPTION_FILE }]]]);
    expect(await add(client)).toBe("saved");
    expect(statementsOf(client)).toEqual([HELD, TRANSCRIBED]);
    expect(callWith(client, HELD).params).toEqual([ASSET]);
    expect(callWith(client, TRANSCRIBED).params).toEqual([ASSET, "en", "English", CAPTION_FILE, 2]);
    const sql = callWith(client, TRANSCRIBED).sql;
    expect(sql).toContain("'transcribe', $4, $5, NULL)");
    expect(sql).toContain("DO NOTHING RETURNING file_id");
    expect(sql).not.toContain("DO UPDATE");
  });

  it.each(["upload", "transcribe"])("never replaces a file the language has: held, for a file from %s", async (source) => {
    const client = fakeClient([[HELD, [{ language: "en", file_id: OLD_CAPTION_FILE, source }]], [TRANSCRIBED, [{ file_id: CAPTION_FILE }]]]);
    expect(await add(client)).toBe("held");
    expect(ran(client, TRANSCRIBED)).toBe(false);
  });

  it("too_many with ten other languages", async () => {
    const client = fakeClient([[HELD, heldRows(TEN_OTHERS)], [TRANSCRIBED, [{ file_id: CAPTION_FILE }]]]);
    expect(await add(client)).toBe("too_many");
    expect(ran(client, TRANSCRIBED)).toBe(false);
  });

  it("saved with nine others", async () => {
    const client = fakeClient([[HELD, heldRows(TEN_OTHERS.slice(1))], [TRANSCRIBED, [{ file_id: CAPTION_FILE }]]]);
    expect(await add(client)).toBe("saved");
    expect(ran(client, TRANSCRIBED)).toBe(true);
  });

  it("held when the insert finds the language taken", async () => {
    expect(await add(fakeClient([[HELD, []], [TRANSCRIBED, []]]))).toBe("held");
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => add(fakeClient(), auto({ assetId: "x" })), "caption.assetId"],
    ["a language in another case", () => add(fakeClient(), auto({ language: "EN" })), "caption.language"],
    ["a name with a control character", () => add(fakeClient(), auto({ label: `English${String.fromCharCode(7)}` })), "caption.label"],
    ["a bad file id", () => add(fakeClient(), auto({ fileId: "x" })), "caption.fileId"],
    ["no cues", () => add(fakeClient(), auto({ cueCount: 0 })), "caption.cueCount"],
    [`more than ${CAPTION_CUES_MAX} cues`, () => add(fakeClient(), auto({ cueCount: CAPTION_CUES_MAX + 1 })), "caption.cueCount"],
    ["a cue count that isn't whole", () => add(fakeClient(), auto({ cueCount: 1.5 })), "caption.cueCount"],
    ["no caption", () => add(fakeClient(), loose<TranscribedCaption>(null)), "caption"],
    ["a client without query", () => addTranscribedCaption(loose<PoolClient>({}), auto()), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("refuses before any statement on the client it is given", async () => {
    const client = fakeClient();
    await rejectionOf(() => add(client, auto({ fileId: "x" })));
    expect(statementsOf(client)).toEqual([]);
  });

  it.each<readonly [string, Row | null, boolean]>([
    ["a ready asset", READY, true],
    ...NOT_READY.map(([label, asset]) => [label, asset, false] as const),
  ])("lockReadyAsset answers whether the asset can take captions: %s", async (_label, asset, ready) => {
    const client = fakeClient([[LOCK_ASSET, asset === null ? [] : [asset]]]);
    expect(await lockReadyAsset(client, ASSET)).toBe(ready);
    expect(client.calls).toEqual([{ sql: LOCK_ASSET, params: [ASSET] }]);
  });

  it("checkedTranscribedCaption returns a new object", () => {
    const given = auto();
    const checkedCaption = checkedTranscribedCaption(given);
    expect(checkedCaption).not.toBe(given);
    expect(checkedCaption).toStrictEqual({ assetId: ASSET, language: "en", label: "English", fileId: CAPTION_FILE, cueCount: 2 });
  });
});

// FB-LANGS B8 (design 3.4, Finish): Translate again swaps the language's file inside finishTranslation's
// transaction, under the asset's lock it already holds, by a compare-and-set on the file it replaces. A first
// translation's row goes in through addTranscribedCaption, the automatic caption's own fixed SQL.
describe("replaceTranslatedCaption", () => {
  const translated = (changes: Partial<Record<keyof TranscribedCaption | "source" | "uploadedBy" | "userId", unknown>> = {}): TranscribedCaption =>
    loose<TranscribedCaption>({ assetId: ASSET, language: "es", label: ESPANOL, fileId: NEW_FILE, cueCount: 642, ...changes });
  const replace = (client: FakeClient, caption: TranscribedCaption = translated(), replaces: unknown = SPANISH_FILE): Promise<boolean> =>
    replaceTranslatedCaption(loose<PoolClient>(client), caption, loose<string>(replaces));
  // A connection that applies the statement's own compare-and-set: a row moves only while the language holds $3.
  const holding = (fileId: string): FakeClient =>
    fakeClient([[REPLACE_TRANSLATED, (params) => (params[2] === fileId ? [{ file_id: params[4] }] : [])]]);

  it("swaps the language's file for the translation's new one in one statement, while it still holds the file replaced", async () => {
    const client = holding(SPANISH_FILE);
    expect(await replace(client)).toBe(true);
    expect(client.calls).toEqual([{ sql: REPLACE_TRANSLATED, params: [ASSET, "es", SPANISH_FILE, ESPANOL, NEW_FILE, 642] }]);
    expect(REPLACE_TRANSLATED).toContain("WHERE asset_id = $1 AND language = $2 AND file_id = $3 RETURNING file_id");
  });

  it("changes nothing, and answers false, when the file it replaces is gone", async () => {
    const client = holding(TUTOR_FILE);
    expect(await replace(client)).toBe(false);
    expect(statementsOf(client)).toEqual([REPLACE_TRANSLATED]);
  });

  // Design B8: no parameter can set a machine translation's source or uploader, on the replace or on the insert.
  it("writes source transcribe and no uploader in the SQL, so no field a caller adds reaches either", async () => {
    const extra = translated({ source: "upload", uploadedBy: OWNER, userId: OWNER });
    const swapped = holding(SPANISH_FILE);
    await replace(swapped, extra);
    expect(callWith(swapped, REPLACE_TRANSLATED).params).toEqual([ASSET, "es", SPANISH_FILE, ESPANOL, NEW_FILE, 642]);
    expect([REPLACE_TRANSLATED, TRANSCRIBED].map((sql) => [sql.includes("'transcribe'"), sql.includes("NULL")])).toEqual([[true, true], [true, true]]);
    const added = fakeClient([[HELD, []], [TRANSCRIBED, [{ file_id: NEW_FILE }]]]);
    expect(await addTranscribedCaption(loose<PoolClient>(added), extra)).toBe("saved");
    expect(callWith(added, TRANSCRIBED).params).toEqual([ASSET, "es", ESPANOL, NEW_FILE, 642]);
  });

  // caption-translations.ts's transactions run this module's two statements, so its tests' pins and these are one text.
  // Renamed on purpose when caption-translations.test.ts was split by subject: each file it names pins one of the two.
  it("is the statement caption-translations-lease.test.ts pins for the finish, as the job read is caption-translations.test.ts's step 2", () => {
    expect([CAPTION_SQL.replaceTranslated, CAPTION_SQL.anyJob]).toEqual([CAPTION_TRANSLATION_SQL.replace, CAPTION_TRANSLATION_SQL.anyJob]);
  });

  it.each<readonly [string, (client: FakeClient) => Promise<unknown>, string]>([
    ["a file to replace that isn't one", (client) => replace(client, translated(), "x"), "replacesFileId"],
    ["no file to replace", (client) => replace(client, translated(), null), "replacesFileId"],
    ["a bad asset id", (client) => replace(client, translated({ assetId: "x" })), "caption.assetId"],
    ["a language in another case", (client) => replace(client, translated({ language: "ES" })), "caption.language"],
    ["a name that isn't clean", (client) => replace(client, translated({ label: ` ${ESPANOL}` })), "caption.label"],
    ["no cues", (client) => replace(client, translated({ cueCount: 0 })), "caption.cueCount"],
    ["no caption", (client) => replace(client, loose<TranscribedCaption>(null)), "caption"],
    ["a client without query", () => replaceTranslatedCaption(loose<PoolClient>({}), translated(), SPANISH_FILE), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    const client = holding(SPANISH_FILE);
    expect(isRefusalOf(await rejectionOf(() => call(client)), field)).toBe(true);
    expect(client.calls).toEqual([]);
  });
});

// FB-LANGS B8: a video with no caption settings row reads as the defaults while it has no caption job and
// translation is on (caption-settings.ts's effectiveSettings), so a removal and a translation's start read this
// under the asset's lock, where no first job can land between the read and the write it decides.
describe("hasCaptionJob", () => {
  it("answers whether the video has a caption job row of any status, in one statement", async () => {
    const some = fakeClient([[ANY_JOB, [{ "?column?": 1 }]]]);
    expect(await hasCaptionJob(some, ASSET)).toBe(true);
    expect(some.calls).toEqual([{ sql: ANY_JOB, params: [ASSET] }]);
    expect(await hasCaptionJob(fakeClient([[ANY_JOB, []]]), ASSET)).toBe(false);
  });

  it.each<readonly [string, (client: FakeClient) => Promise<unknown>, string]>([
    ["a bad asset id", (client) => hasCaptionJob(client, ASSET.toUpperCase()), "assetId"],
    ["a client without query", () => hasCaptionJob(loose<QueryClient>(null), ASSET), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    const client = fakeClient([[ANY_JOB, []]]);
    expect(isRefusalOf(await rejectionOf(() => call(client)), field)).toBe(true);
    expect(client.calls).toEqual([]);
  });
});

describe("the module", () => {
  const SRC = join(__dirname, "..", "..", "..", "src");
  const WRITES = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+media_captions\b/;
  const sourceFiles = (folder: string): readonly string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
  const code = (file: string, text: string): string =>
    ts.transpileModule(text, { fileName: file, compilerOptions: { removeComments: true, jsx: ts.JsxEmit.Preserve } }).outputText;

  // FB-LANGS B8 (design 3.1 and 3.4): a machine translation's rows are written by fixed SQL here too, so every
  // statement that writes media_captions sits in this module, beside lockReadyAsset, whose lock every writer takes.
  it("holds every statement in src that writes media_captions, comments left out", () => {
    const writers = sourceFiles(SRC).filter((file) => {
      const text = readFileSync(file, "utf8");
      return WRITES.test(text) && WRITES.test(code(file, text));
    });
    expect(writers.map((file) => relative(SRC, file).split(sep).join("/"))).toEqual(["lib/server/media/caption-records.ts"]);
  });
});
