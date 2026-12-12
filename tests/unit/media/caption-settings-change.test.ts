// changeSettings (FB-LANGS C3, design 3.3 and 7.1): the settings PUT's one transaction, under the asset's lock, then the
// settings row's. A video with no row reads as effectiveSettings gives it (the defaults while it has no caption job, else
// English alone), and its first change writes the row, the change applied. A tick of a language that holds no file puts
// it on due; one that holds a file does not. An untick takes the language off the ticks and off due and ends its running
// translation in the same transaction, so the run's next lease refresh finds no starting row; it keeps a tutor's own file,
// and it is refused as stale for captions a translation made or the tutor saved from one, which only Remove takes. A tick
// that would take the video past 10 languages is refused, and so is another spoken language until Part E. Every refusal
// rolls back, writing nothing. The route tests (caption-settings-route.test.ts) pin what the PUT answers for each.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { AutoLanguage } from "@/lib/media/auto-languages";
import { changeSettings, type SettingsChange } from "@/lib/server/media/caption-settings-change";
import { CAPTION_SETTINGS_SQL as SETTINGS, settingsRow } from "./fixtures/caption-settings";
import { CAPTION_LINEAGE_SQL as LINEAGE, SAVED_FILE, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import { CAPTION_SQL, captionRow, fileIdOf } from "./fixtures/captions";
import { loose } from "./fixtures/errors";
import {
  ASSET, OWNER, connectTo, fakeClient, poolConnect, rejectionOf, resetPool, statementsOf, type Answer, type FakeClient, type Row,
} from "./fixtures/repository";

beforeEach(resetPool);

const READY: Row = Object.freeze({ status: "ready", deleted_at: null });
const MOVED: readonly Row[] = [{ asset_id: ASSET }];
const SPANISH_NAME = `Espa${String.fromCodePoint(0xf1)}ol`;
// The automatic English, the source; Spanish a translation made from it; the tutor's own Spanish; a file the tutor saved
// from the translation in the editor (class 2).
const ENGLISH_ROW = captionRow({ file_id: SOURCE_FILE, source: "transcribe" });
const SPANISH_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: SPANISH_FILE, source: "transcribe" });
const TUTOR_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: TUTOR_FILE, source: "upload" });
const SAVED_ROW = captionRow({ language: "es", label: SPANISH_NAME, file_id: SAVED_FILE, source: "upload" });
// Nine languages besides English and Spanish: with English the video holds 10.
const NINE_ROWS: readonly Row[] = ["ar", "de", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans"].map((language, index) =>
  captionRow({ language, label: language, file_id: fileIdOf(index) }));
/** translationMarks' row: the translation that made SPANISH_FILE from English's SOURCE_FILE, later saved in the editor as SAVED_FILE. */
const MARK_ROW: Row = Object.freeze({ language: "es", source_language: "en", source_file_id: SOURCE_FILE, file_id: SPANISH_FILE, saved_file_id: SAVED_FILE });
/** A row the settings PUT's untick ended: a translation was running for the language. */
const ENDED: readonly Row[] = [{ id: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d" }];

type World = {
  readonly asset?: Row | null;
  /** The settings row under its lock; none for a video with no row. */
  readonly settings?: readonly Row[];
  /** hasCaptionJob's rows: one for a video with a caption job. */
  readonly anyJob?: readonly Row[];
  /** The video's caption files, as listCaptions reads them. */
  readonly files?: readonly Row[];
  readonly marks?: readonly Row[];
  readonly endRunning?: Answer;
};

function world({
  asset = READY, settings = [settingsRow({ due: [] })], anyJob = [], files = [ENGLISH_ROW], marks = [MARK_ROW], endRunning = [],
}: World = {}): FakeClient {
  return connectTo(fakeClient([
    [CAPTION_SQL.lockAsset, asset === null ? [] : [asset]],
    [SETTINGS.lock, settings],
    [CAPTION_SQL.anyJob, anyJob],
    [CAPTION_SQL.list, files],
    [LINEAGE.marks, marks],
    [SETTINGS.insert, MOVED],
    [SETTINGS.save, MOVED],
    [LINEAGE.endRunning, endRunning],
  ]));
}

const change = (languages: readonly AutoLanguage[], spokenLanguage: AutoLanguage = "en"): SettingsChange =>
  ({ assetId: ASSET, spokenLanguage, languages, userId: OWNER });
const paramsOf = (client: FakeClient, sql: string): readonly unknown[] | undefined => client.calls.find((call) => call.sql === sql)?.params;
// The statements every change runs first, on a video with a settings row.
const LOCKED: readonly string[] = ["BEGIN", CAPTION_SQL.lockAsset, SETTINGS.lock];

describe("changeSettings: a saved change", () => {
  it("ticks Spanish, which holds no file, and puts it on due, under the asset's lock and then the settings row's", async () => {
    const client = world({ settings: [settingsRow({ languages: ["en"], due: [] })] });
    expect(await changeSettings(change(["en", "es"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en", "es"], due: ["es"], spokenRemoved: false },
    });
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.list, SETTINGS.save, "COMMIT"]);
    expect(paramsOf(client, CAPTION_SQL.lockAsset)).toEqual([ASSET]);
    expect(paramsOf(client, SETTINGS.save)).toEqual([ASSET, '["en","es"]', '["es"]', OWNER]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("ticks Spanish that holds a file, the tutor's own, and leaves it off due (Q3, L3)", async () => {
    const client = world({ settings: [settingsRow({ languages: ["en"], due: [] })], files: [ENGLISH_ROW, TUTOR_ROW] });
    expect(await changeSettings(change(["en", "es"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en", "es"], due: [], spokenRemoved: false },
    });
    expect(paramsOf(client, SETTINGS.save)).toEqual([ASSET, '["en","es"]', "[]", OWNER]);
  });

  it("unticks Spanish that holds no file: off the ticks and off due, and its running translation ended held in the same transaction", async () => {
    const client = world({ settings: [settingsRow()], endRunning: ENDED });
    expect(await changeSettings(change(["en"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en"], due: [], spokenRemoved: false },
    });
    // The settings row before the attempt's, the lock order every caption transaction keeps; no marks read for no file.
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.list, SETTINGS.save, LINEAGE.endRunning, "COMMIT"]);
    expect(paramsOf(client, SETTINGS.save)).toEqual([ASSET, '["en"]', "[]", OWNER]);
    expect(paramsOf(client, LINEAGE.endRunning)).toEqual([ASSET, "es"]);
  });

  it("unticks Spanish that holds the tutor's own file and keeps the file: no caption statement but the read", async () => {
    const client = world({ settings: [settingsRow({ due: [] })], files: [ENGLISH_ROW, TUTOR_ROW] });
    expect(await changeSettings(change(["en"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en"], due: [], spokenRemoved: false },
    });
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.list, LINEAGE.marks, SETTINGS.save, LINEAGE.endRunning, "COMMIT"]);
    expect(paramsOf(client, LINEAGE.marks)).toEqual([ASSET]);
  });

  it("keeps spoken_removed as the row has it", async () => {
    world({ settings: [settingsRow({ languages: ["en"], due: [], spoken_removed: true })], files: [] });
    expect(await changeSettings(change(["en", "es"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en", "es"], due: ["es"], spokenRemoved: true },
    });
  });

  it("saves a change that changes nothing, as the same ticks by the person who sent them", async () => {
    const client = world({ settings: [settingsRow()] });
    expect(await changeSettings(change(["en", "es"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en", "es"], due: ["es"], spokenRemoved: false },
    });
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.list, SETTINGS.save, "COMMIT"]);
  });

  it("ticks Spanish on a video holding 10 languages when Spanish is one of them: it adds no language", async () => {
    const client = world({ settings: [settingsRow({ languages: ["en"], due: [] })], files: [ENGLISH_ROW, ...NINE_ROWS.slice(1), TUTOR_ROW] });
    expect((await changeSettings(change(["en", "es"]))).kind).toBe("saved");
    expect(paramsOf(client, SETTINGS.save)).toEqual([ASSET, '["en","es"]', "[]", OWNER]);
  });
});

describe("changeSettings: a video's first change writes its row (design 3.3)", () => {
  it("reads a video with no row and no caption job as the defaults, and writes them with Spanish unticked", async () => {
    const client = world({ settings: [], endRunning: ENDED });
    expect(await changeSettings(change(["en"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en"], due: [], spokenRemoved: false },
    });
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.anyJob, CAPTION_SQL.list, SETTINGS.insert, LINEAGE.endRunning, "COMMIT"]);
    expect(paramsOf(client, CAPTION_SQL.anyJob)).toEqual([ASSET]);
    expect(paramsOf(client, SETTINGS.insert)).toEqual([ASSET, "en", '["en"]', "[]", false, OWNER]);
  });

  it("reads a video with no row beside its caption job as English alone, and writes Spanish ticked and due", async () => {
    const client = world({ settings: [], anyJob: [{ "?column?": 1 }] });
    expect(await changeSettings(change(["en", "es"]))).toEqual({
      kind: "saved", settings: { spokenLanguage: "en", languages: ["en", "es"], due: ["es"], spokenRemoved: false },
    });
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.anyJob, CAPTION_SQL.list, SETTINGS.insert, "COMMIT"]);
    expect(paramsOf(client, SETTINGS.insert)).toEqual([ASSET, "en", '["en","es"]', '["es"]', false, OWNER]);
  });

  it("writes the defaults as the video's row for a change that changes nothing", async () => {
    const client = world({ settings: [] });
    expect((await changeSettings(change(["en", "es"]))).kind).toBe("saved");
    expect(paramsOf(client, SETTINGS.insert)).toEqual([ASSET, "en", '["en","es"]', '["es"]', false, OWNER]);
  });
});

describe("changeSettings: a refusal writes nothing and rolls back", () => {
  it.each<readonly [string, World]>([
    ["a video that isn't ready under the lock", { asset: { status: "deleting", deleted_at: null } }],
    ["a video with no row", { asset: null }],
  ])("refuses %s before the settings row is read", async (_label, given) => {
    const client = world(given);
    expect(await changeSettings(change(["en", "es"]))).toEqual({ kind: "not_ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", CAPTION_SQL.lockAsset, "ROLLBACK"]);
  });

  // Until Part E, the switch, the spoken language is the video's own: a change to another is refused as the body's fault.
  it.each<readonly [string, World, readonly AutoLanguage[], readonly string[]]>([
    ["with a row", {}, ["en", "es"], LOCKED],
    ["with a row, Spanish alone", {}, ["es"], LOCKED],
    ["with no row, read as the defaults", { settings: [] }, ["en", "es"], [...LOCKED, CAPTION_SQL.anyJob]],
  ])("refuses another spoken language than the video's, %s", async (_label, given, languages, ran) => {
    const client = world(given);
    expect(await changeSettings(change(languages, "es"))).toEqual({ kind: "spoken" });
    expect(statementsOf(client)).toEqual([...ran, "ROLLBACK"]);
  });

  it("refuses a tick of Spanish, which holds no file, on a video holding 10 other languages", async () => {
    const client = world({ settings: [settingsRow({ languages: ["en"], due: [] })], files: [ENGLISH_ROW, ...NINE_ROWS] });
    expect(await changeSettings(change(["en", "es"]))).toEqual({ kind: "too_many" });
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.list, "ROLLBACK"]);
  });

  it.each<readonly [string, Row]>([
    ["a translation made (class 1)", SPANISH_ROW],
    ["the tutor saved from a translation in the editor (class 2)", SAVED_ROW],
  ])("refuses an untick of captions %s, which only Remove takes, ending no translation", async (_label, spanish) => {
    const client = world({ files: [ENGLISH_ROW, spanish] });
    expect(await changeSettings(change(["en"]))).toEqual({ kind: "machine_made" });
    expect(statementsOf(client)).toEqual([...LOCKED, CAPTION_SQL.list, LINEAGE.marks, "ROLLBACK"]);
  });

  it("rolls back and throws a damaged settings row's error, naming the column", async () => {
    const client = world({ settings: [settingsRow({ languages: ["es"] })] });
    const error = await rejectionOf(() => changeSettings(change(["en", "es"])));
    expect(error).toEqual(new TypeError("languages must be a list of different languages, each en or es, holding the spoken one"));
    expect(statementsOf(client)).toEqual([...LOCKED, "ROLLBACK"]);
  });
});

describe("changeSettings: its input, checked before a connection is taken", () => {
  it.each<readonly [string, unknown, string]>([
    ["no object", null, "change must be an object naming the video, its spoken language, its ticked languages and who changes them"],
    ["an asset id that isn't one", { ...change(["en"]), assetId: "asset-1" }, "change.assetId"],
    ["a spoken language that isn't an automatic one", { ...change(["en"]), spokenLanguage: "fr" }, "change.spokenLanguage"],
    ["a spoken language in another case", { ...change(["en"]), spokenLanguage: "EN" }, "change.spokenLanguage"],
    ["languages that aren't a list", { ...change(["en"]), languages: "en" }, "change.languages"],
    ["a language that isn't an automatic one", { ...change(["en"]), languages: ["en", "fr"] }, "change.languages"],
    ["a language twice", { ...change(["en"]), languages: ["en", "en"] }, "change.languages"],
    ["languages without the spoken one", { ...change(["en"]), languages: ["es"] }, "change.languages"],
    ["no languages", { ...change(["en"]), languages: [] }, "change.languages"],
    ["a user id that isn't one", { ...change(["en"]), userId: 0 }, "change.userId"],
  ])("refuses %s", async (_label, given, field) => {
    const error = await rejectionOf(() => changeSettings(loose<SettingsChange>(given)));
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message.startsWith(field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("puts every value in as a parameter, never in a statement's text", async () => {
    const client = world({ settings: [], files: [ENGLISH_ROW, TUTOR_ROW] });
    await changeSettings(change(["en"]));
    const texts = statementsOf(client).join("\n");
    for (const value of [ASSET, TUTOR_FILE, SOURCE_FILE, '"es"', "'es'"]) expect(texts).not.toContain(value);
  });
});
