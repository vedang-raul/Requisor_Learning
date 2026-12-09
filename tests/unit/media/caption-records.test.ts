// The caption files a video has, in media_captions (plan task 5.1b): the rows the caption route and
// the player's list read, and the one transaction that saves or removes a language's file under the
// asset's lock. Only a ready asset that isn't deleted takes captions, in at most 10 languages; a save
// that names the file it expects the language to hold is refused as stale when it holds another or
// none (task 5.2s); and a refusal writes nothing. None of it calls AWS: the route puts the new object
// before the save and deletes the replaced one after the commit.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { AssetStatus } from "@/lib/media/types";
import type { QueryClient } from "@/lib/server/media/authorization";
import type { PoolClient } from "pg";
import {
  addTranscribedCaption, captionFor, checkedTranscribedCaption, listCaptions, lockReadyAsset, removeCaption, saveCaption, type NewCaption,
  type TranscribedCaption,
} from "@/lib/server/media/caption-records";
import { CAPTION_CUES_MAX, CAPTION_LANGUAGES_MAX } from "@/lib/server/media/fields";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { CAPTION_FILE, CAPTION_SQL, captionRow, fileIdOf, OLD_CAPTION_FILE } from "./fixtures/captions";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, OWNER, callWith, connectTo, fakeClient, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool, statementsOf,
  type FakeClient, type Row,
} from "./fixtures/repository";
import { CAPTION_JOB_SQL } from "./fixtures/transcribe";

beforeEach(resetPool);

const { lockAsset: LOCK_ASSET, held: HELD, save: SAVE, remove: REMOVE, list: LIST, find: FIND } = CAPTION_SQL;
const READY: Row = { status: "ready", deleted_at: null };
// Ten languages other than en, the most a video may have besides it.
const TEN_OTHERS = ["ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"];
const SAVE_PARAMS = [ASSET, "en", "English", "upload", CAPTION_FILE, 2, OWNER];
const RECORD = { language: "en", label: "English", fileId: CAPTION_FILE, cueCount: 2, source: "upload", updatedAt: "2026-12-05T10:00:00.000Z" };

const caption = (changes: Partial<Record<keyof NewCaption, unknown>> = {}): NewCaption =>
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
};

/** A connection whose lock finds the asset as given, and whose reads find the captions given. */
function captionWorld({ asset = READY, held = [], removed = [] }: Found = {}): FakeClient {
  return connectTo(fakeClient([
    [LOCK_ASSET, asset === null ? [] : [asset]],
    [HELD, held],
    [REMOVE, removed],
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
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, "COMMIT"]);
    expect([LOCK_ASSET, HELD].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET]]);
    expect(callWith(client, SAVE).params).toEqual(SAVE_PARAMS);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("saves over a language's row and returns the file it replaced, for the route to delete after the commit", async () => {
    const client = captionWorld({ held: [{ language: "de", file_id: fileIdOf(1) }, { language: "en", file_id: OLD_CAPTION_FILE }] });
    expect(await saveCaption(caption())).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, "COMMIT"]);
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
  it("saves when the language still holds the expected file, and gives that file back for the route to delete", async () => {
    const client = captionWorld({ held: [{ language: "de", file_id: fileIdOf(1) }, { language: "en", file_id: OLD_CAPTION_FILE }] });
    expect(await saveCaption(caption({ expectedFileId: OLD_CAPTION_FILE }))).toEqual({ kind: "saved", replacedFileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, "COMMIT"]);
    // The row takes the new file's id, never the expected one.
    expect(callWith(client, SAVE).params).toEqual(SAVE_PARAMS);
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
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, "COMMIT"]);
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

describe("removeCaption", () => {
  it("removes a language's row under the asset's lock and gives its file, for the route to delete after the commit", async () => {
    const client = captionWorld({ removed: [{ file_id: OLD_CAPTION_FILE }] });
    expect(await removeCaption(ASSET, "en")).toEqual({ kind: "removed", fileId: OLD_CAPTION_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, "COMMIT"]);
    expect([LOCK_ASSET, REMOVE].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET, "en"]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("gives none when the language has no file, so a second removal does no harm", async () => {
    const client = captionWorld({ removed: [] });
    expect(await removeCaption(ASSET, "en")).toEqual({ kind: "none" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, "COMMIT"]);
  });

  it.each(NOT_READY)("refuses %s as not_ready, rolling back with nothing removed", async (_label, asset) => {
    const client = captionWorld({ asset, removed: [{ file_id: OLD_CAPTION_FILE }] });
    expect(await removeCaption(ASSET, "en")).toEqual({ kind: "not_ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, "ROLLBACK"]);
  });

  it("throws, rolling back the removal, on a file id that isn't one", async () => {
    const client = captionWorld({ removed: [{ file_id: "x" }] });
    expect(isRefusalOf(await rejectionOf(() => removeCaption(ASSET, "en")), "file_id")).toBe(true);
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, REMOVE, "ROLLBACK"]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => removeCaption("x", "en"), "assetId"],
    ["a language that isn't one", () => removeCaption(ASSET, "english"), "language"],
    ["a pool without connect", () => removeCaption(ASSET, "en", loose<TransactionPool>(null)), "pool"],
  ])("refuses %s before it connects", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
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
  const { transcribed: TRANSCRIBED } = CAPTION_JOB_SQL;
  const auto = (changes: Partial<Record<keyof TranscribedCaption, unknown>> = {}): TranscribedCaption =>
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
