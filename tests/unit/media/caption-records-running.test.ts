// Review finding S1 (12 Dec; FB-LANGS design 3.4, Ending a running attempt): a tutor's own save into a language whose
// machine translation is running (an Add, a Replace, or the caption editor's save) ends that run in the save's own
// transaction, as an untick and a Remove end it: held, its reservation lowered to what it sent, so the run's next lease
// refresh finds no starting row and it sends nothing more. Its finish could never have placed the output: a first
// translation would find the tutor's file there, and a Translate again would find the file it replaces gone. The end
// comes last, after the upsert and whatever the save settles, so a save takes its locks in Remove's order: the asset's
// row, the caption row, the settings row, then the attempt's. A refused save ends nothing. The world keeps one attempt
// into Spanish, starting until a statement ends it. This file is plain ASCII: Spanish's own name is built here.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { saveCaption, type NewCaption } from "@/lib/server/media/caption-records";
import { refreshLease } from "@/lib/server/media/caption-translations";
import { CAPTION_SETTINGS_SQL as SETTINGS, settingsRow } from "./fixtures/caption-settings";
import { ATTEMPT, CAPTION_LINEAGE_SQL as LINEAGE, CAPTION_TRANSLATION_SQL, SOURCE_FILE, SPANISH_FILE } from "./fixtures/caption-translation";
import { CAPTION_FILE, CAPTION_SQL, fileIdOf } from "./fixtures/captions";
import { loose } from "./fixtures/errors";
import { ASSET, OWNER, callWith, connectTo, fakeClient, ran, rejectionOf, resetPool, statementsOf, type FakeClient, type Row } from "./fixtures/repository";

beforeEach(resetPool);

const { lockAsset: LOCK_ASSET, held: HELD, save: SAVE } = CAPTION_SQL;
const ESPANOL = `Espa${String.fromCodePoint(0xf1)}ol`;
const READY: Row = { status: "ready", deleted_at: null };
const ENGLISH: Row = { language: "en", file_id: SOURCE_FILE };
const SPANISH: Row = { language: "es", file_id: SPANISH_FILE };
const TEN_OTHERS: readonly Row[] = ["ar", "de", "fr", "hi", "it", "ja", "ko", "pt-BR", "zh-Hans", "en"].map((language, index) =>
  ({ language, file_id: fileIdOf(index) }));

type World = {
  readonly asset?: Row;
  readonly held?: readonly Row[];
  /** Whether the attempt into Spanish is starting when the save begins. */
  readonly running?: boolean;
  /** An error the end throws instead of ending the run. */
  readonly endFails?: Error;
};

/** A connection whose attempt is starting until a statement ends it; the lease refresh then finds no starting row. */
function world({ asset = READY, held = [ENGLISH], running = true, endFails }: World = {}): FakeClient {
  let status = running ? "starting" : "held";
  const end = (params: readonly unknown[]): readonly Row[] => {
    if (endFails !== undefined) throw endFails;
    if (params[1] !== "es" || status !== "starting") return [];
    status = "held";
    return [{ id: ATTEMPT }];
  };
  return connectTo(fakeClient([
    [LOCK_ASSET, [asset]], [HELD, held], [SAVE, []], [LINEAGE.carry, [{ id: ATTEMPT }]], [SETTINGS.lock, [settingsRow({ due: [] })]],
    [LINEAGE.endRunning, end], [CAPTION_TRANSLATION_SQL.refresh, () => (status === "starting" ? [{ id: ATTEMPT }] : [])],
  ]));
}

/** The tutor's Spanish file: an Add or a Replace, or with the file it expects, the caption editor's save. */
const spanishSave = (changes: Partial<Record<keyof NewCaption, unknown>> = {}): NewCaption =>
  loose<NewCaption>({ assetId: ASSET, language: "es", label: ESPANOL, fileId: CAPTION_FILE, cueCount: 2, userId: OWNER, ...changes });

describe("saveCaption: a running translation into the saved language (review finding S1)", () => {
  it("ends a running first translation when the tutor adds a file in its language, after the upsert, so its next refresh stops it", async () => {
    const client = world();
    expect(await saveCaption(spanishSave())).toEqual({ kind: "saved", replacedFileId: null });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, LINEAGE.endRunning, "COMMIT"]);
    expect(callWith(client, LINEAGE.endRunning).params).toEqual([ASSET, "es"]);
    expect(await refreshLease(ATTEMPT, 400, client)).toBe(false);
  });

  it("ends a running Translate again when the tutor replaces its file, after the settings read a Replace makes", async () => {
    const client = world({ held: [ENGLISH, SPANISH] });
    expect(await saveCaption(spanishSave())).toEqual({ kind: "saved", replacedFileId: SPANISH_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, SETTINGS.lock, LINEAGE.endRunning, "COMMIT"]);
    expect(await refreshLease(ATTEMPT, 400, client)).toBe(false);
  });

  it("ends a running Translate again when the caption editor saves over its file, after the lineage moves", async () => {
    const client = world({ held: [ENGLISH, SPANISH] });
    expect(await saveCaption(spanishSave({ expectedFileId: SPANISH_FILE }))).toEqual({ kind: "saved", replacedFileId: SPANISH_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, HELD, SAVE, LINEAGE.carry, LINEAGE.endRunning, "COMMIT"]);
    expect(await refreshLease(ATTEMPT, 400, client)).toBe(false);
  });

  // An untick's own statement: held, its reservation lowered to what the run sent, never raised.
  it("ends the run held, keeping only what it sent, as an untick and a Remove end it", () => {
    expect(LINEAGE.endRunning).toContain("SET status = 'held', char_count = LEAST(char_count, sent_chars), completed_at = NOW()");
    expect(LINEAGE.endRunning).toContain("WHERE asset_id = $1 AND language = $2 AND status = 'starting'");
  });

  it("runs the same end for any save, which finds nothing when no translation runs into the language, the spoken one's included", async () => {
    const quiet = world({ running: false });
    expect(await saveCaption(spanishSave())).toEqual({ kind: "saved", replacedFileId: null });
    expect(statementsOf(quiet).slice(-2)).toEqual([LINEAGE.endRunning, "COMMIT"]);
    const english = world();
    await saveCaption(spanishSave({ language: "en", label: "English", expectedFileId: SOURCE_FILE }));
    expect(callWith(english, LINEAGE.endRunning).params).toEqual([ASSET, "en"]);
    expect(await refreshLease(ATTEMPT, 400, english)).toBe(true);
  });

  it.each<readonly [string, World, Partial<Record<keyof NewCaption, unknown>>, string]>([
    ["a stale editor save", { held: [ENGLISH, SPANISH] }, { expectedFileId: CAPTION_FILE }, "stale"],
    ["an 11th language", { held: TEN_OTHERS }, {}, "too_many"],
    ["a video no longer ready", { asset: { status: "processing", deleted_at: null } }, {}, "not_ready"],
  ])("ends nothing for a save refused as %s", async (_label, found, changes, kind) => {
    const client = world(found);
    expect(await saveCaption(spanishSave(changes))).toEqual({ kind });
    expect([ran(client, LINEAGE.endRunning), statementsOf(client).slice(-1)]).toEqual([false, ["ROLLBACK"]]);
    expect(await refreshLease(ATTEMPT, 400, client)).toBe(true);
  });

  it("throws the database's error, rolling the save back with the end, when ending the run fails", async () => {
    const failure = new Error("canceling statement due to lock timeout");
    const client = world({ endFails: failure });
    expect(await rejectionOf(() => saveCaption(spanishSave()))).toBe(failure);
    expect(statementsOf(client).slice(-3)).toEqual([SAVE, LINEAGE.endRunning, "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
