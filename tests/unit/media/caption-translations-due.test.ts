// dropDue (FB-LANGS C1, design 3.4): the translation step's short locked transaction that takes a due language
// holding another file off due, with no S3 read. The step decides it from the read's own data, so the
// transaction checks again under the asset's lock and the settings row's: the language must still be due and
// hold exactly the file the read saw, and must not be a deferred Translate again of that file, which is due to
// start. A video with no settings row and no caption job reads as the defaults, which it writes first, as a
// translation start does (3.3). Kept in its own file, beside caption-translations.test.ts (the start) and
// caption-translations-lease.test.ts (the run's side).
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { dropDue } from "@/lib/server/media/caption-translations";
import { CAPTION_SETTINGS_SQL as SETTINGS, settingsRow } from "./fixtures/caption-settings";
import { CAPTION_TRANSLATION_SQL as SQL, SPANISH_FILE, TUTOR_FILE, translationRow } from "./fixtures/caption-translation";
import { CAPTION_SQL } from "./fixtures/captions";
import { loose } from "./fixtures/errors";
import { ASSET, connectTo, fakeClient, poolConnect, rejectionOf, resetPool, statementsOf, type Answer, type FakeClient, type Row } from "./fixtures/repository";

beforeEach(resetPool);

const READY: Row = Object.freeze({ status: "ready", deleted_at: null });
const MOVED: readonly Row[] = [{ asset_id: ASSET }];
const ENGLISH: Row = Object.freeze({ language: "en", file_id: "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f" });
const TUTORS: Row = Object.freeze({ language: "es", file_id: TUTOR_FILE });

type World = {
  readonly asset?: Row | null;
  readonly settings?: Answer;
  readonly anyJob?: readonly Row[];
  readonly held?: readonly Row[];
  readonly newest?: readonly Row[];
  readonly takeDue?: Answer;
};

function world({ asset = READY, settings = [settingsRow()], anyJob = [], held = [ENGLISH, TUTORS], newest = [], takeDue = MOVED }: World = {}): FakeClient {
  return connectTo(fakeClient([
    [CAPTION_SQL.lockAsset, asset === null ? [] : [asset]],
    [SETTINGS.lock, settings],
    [SETTINGS.insert, MOVED],
    [SETTINGS.takeDue, takeDue],
    [SQL.anyJob, anyJob],
    [CAPTION_SQL.held, held],
    [SQL.newest, newest],
  ]));
}

const DROP: readonly string[] = ["BEGIN", CAPTION_SQL.lockAsset, SETTINGS.lock, CAPTION_SQL.held, SQL.newest, SETTINGS.takeDue, "COMMIT"];

describe("dropDue", () => {
  it("takes a due language that holds the file the read saw off due, under the asset's lock, then the settings row's", async () => {
    const client = world();
    expect(await dropDue(ASSET, "es", TUTOR_FILE)).toBe(true);
    expect(statementsOf(client)).toEqual(DROP);
    expect(client.calls.find((call) => call.sql === SETTINGS.takeDue)?.params).toEqual([ASSET, "es"]);
    expect(client.calls.find((call) => call.sql === SQL.newest)?.params).toEqual([ASSET, "es"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("takes off due a file whose newest attempt, ended timed_out, was a Translate again of another file", async () => {
    const client = world({ newest: [translationRow({ status: "failed", error_code: "timed_out", replaces_file_id: SPANISH_FILE })] });
    expect(await dropDue(ASSET, "es", TUTOR_FILE)).toBe(true);
    expect(statementsOf(client)).toEqual(DROP);
  });

  it("writes a video's defaults first when it has no settings row and no caption job, then takes the language off due", async () => {
    const client = world({ settings: (_params, asked) => (asked === 0 ? [] : [settingsRow()]) });
    expect(await dropDue(ASSET, "es", TUTOR_FILE)).toBe(true);
    expect(statementsOf(client)).toEqual([
      "BEGIN", CAPTION_SQL.lockAsset, SETTINGS.lock, SQL.anyJob, SETTINGS.insert, SETTINGS.lock, CAPTION_SQL.held, SQL.newest, SETTINGS.takeDue, "COMMIT",
    ]);
  });

  it.each<readonly [string, World, readonly string[]]>([
    ["the video is not ready", { asset: { status: "processing", deleted_at: null } }, ["BEGIN", CAPTION_SQL.lockAsset, "ROLLBACK"]],
    ["the video has no row", { asset: null }, ["BEGIN", CAPTION_SQL.lockAsset, "ROLLBACK"]],
    ["the language is no longer due", { settings: [settingsRow({ due: [] })] }, ["BEGIN", CAPTION_SQL.lockAsset, SETTINGS.lock, "ROLLBACK"]],
    ["a video with no settings row reads as English alone beside its caption job", { settings: [], anyJob: [{ "?column?": 1 }] },
      ["BEGIN", CAPTION_SQL.lockAsset, SETTINGS.lock, SQL.anyJob, "ROLLBACK"]],
    ["the language holds no file now: removed, then ticked again", { held: [ENGLISH] }, ["BEGIN", CAPTION_SQL.lockAsset, SETTINGS.lock, CAPTION_SQL.held, "ROLLBACK"]],
    ["the language holds another file now", { held: [ENGLISH, { language: "es", file_id: SPANISH_FILE }] },
      ["BEGIN", CAPTION_SQL.lockAsset, SETTINGS.lock, CAPTION_SQL.held, "ROLLBACK"]],
    ["the language is a deferred Translate again of that very file, due to start",
      { newest: [translationRow({ status: "failed", error_code: "timed_out", replaces_file_id: TUTOR_FILE })] }, DROP.slice(0, 5).concat("ROLLBACK")],
  ])("writes nothing when %s", async (_label, given, statements) => {
    const client = world(given);
    expect(await dropDue(ASSET, "es", TUTOR_FILE)).toBe(false);
    expect(statementsOf(client)).toEqual(statements);
  });

  it("answers false, and commits, when the language left due between the lock and the update", async () => {
    const client = world({ takeDue: [] });
    expect(await dropDue(ASSET, "es", TUTOR_FILE)).toBe(false);
    expect(statementsOf(client)).toEqual(DROP);
  });

  it("rolls back and throws when a statement fails", async () => {
    const failure = new Error("connection lost");
    const client = world({ takeDue: failure });
    expect(await rejectionOf(() => dropDue(ASSET, "es", TUTOR_FILE))).toBe(failure);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it.each<readonly [string, readonly unknown[], string]>([
    ["an asset id that isn't a UUID", ["not-a-uuid", "es", TUTOR_FILE], "assetId"],
    ["a language that isn't automatic", [ASSET, "fr", TUTOR_FILE], "language"],
    ["the spoken language's tag in another case", [ASSET, "ES", TUTOR_FILE], "language"],
    ["a file id that isn't a UUID", [ASSET, "es", "nope"], "fileId"],
  ])("refuses %s before taking a connection", async (_label, args, field) => {
    const call = () => dropDue(...loose<Parameters<typeof dropDue>>(args));
    const error = await rejectionOf(call);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message.startsWith(field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });
});
