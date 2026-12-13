// Machine translations' records, the run's side (FB-LANGS B7, design 3.4): the run keeps a 90-second lease,
// raising sent_chars before each call, and a failure lowers its reservation to what it sent; a stopped run is
// ended by a compare-and-set on the expired lease, then restarted, deferred back onto due, or only ended; the
// finish saves, replaces or holds the new file under the asset's lock. None of it calls AWS. Split by subject
// from caption-translations.test.ts (the start, what the step reads, every statement, the fixed values and the
// module), which had passed 800 lines; fixtures/translation-world.ts holds the world both use.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { QueryClient } from "@/lib/server/media/authorization";
import {
  deferRestart, endStoppedTranslation, failTranslation, finishTranslation, refreshLease, restartTranslation, TRANSLATION_ERRORS,
  TRANSLATION_LEASE_MS, type TranslationError,
} from "@/lib/server/media/caption-translations";
import { CAPTION_SETTINGS_SQL as SETTINGS, settingsRow } from "./fixtures/caption-settings";
import { ATTEMPT, CAPTION_TRANSLATION_SQL as SQL, NEWER_SOURCE, NEW_FILE, SOURCE_FILE, SPANISH_FILE, TUTOR_FILE } from "./fixtures/caption-translation";
import { CAPTION_SQL } from "./fixtures/captions";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, OWNER, callWith, fakeClient, firstIndex, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool, statementsOf, type Row,
} from "./fixtures/repository";
import { CAPTION_JOB_SQL } from "./fixtures/transcribe";
import {
  CHECKS_AND_INSERT, ENGLISH, ESPANOL, FULL, NINE_OTHERS, SPANISH, STOPPED, finish, othersHeld, restart, started, world, type World,
} from "./fixtures/translation-world";

beforeEach(resetPool);

const { lockAsset: LOCK_ASSET, held: HELD } = CAPTION_SQL;
const { transcribed: TRANSCRIBED } = CAPTION_JOB_SQL;

describe("the run's statements: refreshLease and failTranslation", () => {
  it("refreshLease moves the lease and raises sent_chars to the batches sent so far, only while the attempt is starting and never past char_count", async () => {
    const pool = poolAnswers([[SQL.refresh, [{ id: ATTEMPT }]]]);
    expect(await refreshLease(ATTEMPT, 4_500)).toBe(true);
    expect(pool.calls).toEqual([{ sql: SQL.refresh, params: [ATTEMPT, 4_500] }]);
    expect(SQL.refresh).toContain("SET checked_at = NOW(), sent_chars = GREATEST(sent_chars, $2) WHERE id = $1 AND status = 'starting' AND $2 <= char_count");
  });

  // A throttled batch is sent again with the same total, so its refresh moves the lease alone; GREATEST
  // never lowers what was counted, so an attempt keeps every character it may have been billed for.
  it("refreshLease takes the total already stored, a retry's, by moving the lease alone", async () => {
    const pool = poolAnswers([[SQL.refresh, [{ id: ATTEMPT }]]]);
    expect([await refreshLease(ATTEMPT, 4_500), await refreshLease(ATTEMPT, 4_500)]).toEqual([true, true]);
    expect(pool.calls.map((call) => call.params)).toEqual([[ATTEMPT, 4_500], [ATTEMPT, 4_500]]);
  });

  // Extended on purpose (review finding K1, 12 Dec): a refresh that finds no row now asks once more whether the video is
  // gone, by a statement that also needs a starting attempt, so an attempt that already ended stays as it is.
  it("refreshLease answers false once the attempt is no longer starting: unticked, removed, or its lease lost", async () => {
    const pool = poolAnswers([[SQL.refresh, []], [SQL.gone, []]]);
    expect(await refreshLease(ATTEMPT, 0)).toBe(false);
    expect(pool.calls).toEqual([{ sql: SQL.refresh, params: [ATTEMPT, 0] }, { sql: SQL.gone, params: [ATTEMPT] }]);
  });

  // Review finding K1 (12 Dec): replacing a lecture video only detaches the old one (go-live.ts: it stays ready), so a run
  // on it would send every batch and save onto a video no lesson shows. Its refresh needs the video to be a lesson's live
  // video still, ready and not deleted; lesson_media's unique asset_id serves the read.
  it("refreshLease moves the lease only while the attempt's video is still a lesson's live video, ready and not deleted", async () => {
    expect(SQL.refresh).toContain("AND $2 <= char_count AND EXISTS (SELECT 1 FROM lesson_media m JOIN media_assets a ON a.id = m.asset_id "
      + "WHERE m.asset_id = media_caption_translations.asset_id AND a.status = 'ready' AND a.deleted_at IS NULL) RETURNING id");
  });

  it("refreshLease ends the attempt failed video_gone, keeping only what it sent, once its video is no longer live, and answers false", async () => {
    const pool = poolAnswers([[SQL.refresh, []], [SQL.gone, [{ id: ATTEMPT }]]]);
    expect(await refreshLease(ATTEMPT, 4_500)).toBe(false);
    expect(pool.calls).toEqual([{ sql: SQL.refresh, params: [ATTEMPT, 4_500] }, { sql: SQL.gone, params: [ATTEMPT] }]);
    expect(SQL.gone).toContain("SET status = 'failed', error_code = 'video_gone', char_count = LEAST(char_count, sent_chars), completed_at = NOW()");
    expect(SQL.gone).toContain("WHERE id = $1 AND status = 'starting' AND NOT EXISTS (SELECT 1 FROM lesson_media m");
  });

  it.each(TRANSLATION_ERRORS.filter((code) => code !== "too_long"))("failTranslation stores %s on a starting attempt and lowers its char_count to sent_chars, never raising it", async (code) => {
    const pool = poolAnswers([[SQL.fail, [{ id: ATTEMPT }]]]);
    expect(await failTranslation(ATTEMPT, code)).toBe(true);
    expect(pool.calls).toEqual([{ sql: SQL.fail, params: [ATTEMPT, code] }]);
    expect(SQL.fail).toContain("char_count = LEAST(char_count, sent_chars)");
    expect(SQL.fail).toContain("WHERE id = $1 AND status = 'starting'");
  });

  it("failTranslation answers false for an attempt that already ended, which stays as it is", async () => {
    poolAnswers([[SQL.fail, []]]);
    expect(await failTranslation(ATTEMPT, "translate_failed")).toBe(false);
  });

  // too_long is written by createTranslation alone, before anything is sent (3.4 step 8).
  it.each(["too_long", "", "AccessDeniedException", "constructor", undefined])("failTranslation refuses the code %j before any statement", async (code) => {
    expect(isRefusalOf(await rejectionOf(() => failTranslation(ATTEMPT, loose<TranslationError>(code))), "code")).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["refresh, a bad id", () => refreshLease("x", 1), "id"],
    ["refresh, a negative total", () => refreshLease(ATTEMPT, -1), "sentChars"],
    ["refresh, a total that isn't whole", () => refreshLease(ATTEMPT, 1.5), "sentChars"],
    ["refresh, a total as text", () => refreshLease(ATTEMPT, loose("10")), "sentChars"],
    ["fail, a bad id", () => failTranslation("x", "store_failed"), "id"],
    ["refresh, a client without query", () => refreshLease(ATTEMPT, 1, loose<QueryClient>({})), "client"],
    ["fail, a client without query", () => failTranslation(ATTEMPT, "store_failed", loose<QueryClient>({})), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("use the client they are given", async () => {
    const client = fakeClient([[SQL.refresh, [{ id: ATTEMPT }]], [SQL.fail, [{ id: ATTEMPT }]]]);
    await refreshLease(ATTEMPT, 10, client);
    await failTranslation(ATTEMPT, "store_failed", client);
    expect(statementsOf(client)).toEqual([SQL.refresh, SQL.fail]);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("a stopped run: endStoppedTranslation, deferRestart and restartTranslation (3.4's lease and restart)", () => {
  it("ends a stopped run by a compare-and-set on its expired lease, failed timed_out with char_count lowered to sent_chars", () => {
    expect(SQL.endStopped).toContain("SET status = 'failed', error_code = 'timed_out', char_count = LEAST(char_count, sent_chars), completed_at = NOW()");
    expect(SQL.endStopped).toContain(`WHERE id = $1 AND status = 'starting' AND checked_at <= NOW() - INTERVAL '${TRANSLATION_LEASE_MS / 1000} seconds'`);
  });

  // Brief item 1: the three endings C1 decides from the read's data (too long, the caps, another file).
  it("endStoppedTranslation ends an expired attempt in that one statement, which leaves due alone, so the language stays off due", async () => {
    const pool = poolAnswers([[SQL.endStopped, [STOPPED]]]);
    expect(await endStoppedTranslation(ATTEMPT)).toBe(true);
    expect(pool.calls).toEqual([{ sql: SQL.endStopped, params: [ATTEMPT] }]);
  });

  it("endStoppedTranslation writes nothing when the lease was refreshed since the read: the compare-and-set finds no row", async () => {
    const client = fakeClient([[SQL.endStopped, []]]);
    expect(await endStoppedTranslation(ATTEMPT, client)).toBe(false);
    expect(statementsOf(client)).toEqual([SQL.endStopped]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("deferRestart ends an expired attempt by the same compare-and-set and puts its language back on due, in one transaction under the asset's and the settings row's locks, starting nothing", async () => {
    const client = world();
    expect(await deferRestart(ATTEMPT)).toBe(true);
    expect(statementsOf(client)).toEqual(["BEGIN", SQL.attemptAsset, LOCK_ASSET, SETTINGS.lock, SQL.endStopped, SETTINGS.putDue, "COMMIT"]);
    expect([SQL.attemptAsset, LOCK_ASSET, SETTINGS.lock, SQL.endStopped, SETTINGS.putDue].map((sql) => callWith(client, sql).params))
      .toEqual([[ATTEMPT], [ASSET], [ASSET], [ATTEMPT], [ASSET, "es"]]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("deferRestart writes nothing at all while the lease is alive, or for an attempt that isn't there", async () => {
    const alive = world({ ended: [] });
    expect(await deferRestart(ATTEMPT)).toBe(false);
    expect(statementsOf(alive)).toEqual(["BEGIN", SQL.attemptAsset, LOCK_ASSET, SETTINGS.lock, SQL.endStopped, "ROLLBACK"]);
    const missing = world({ owner: [] });
    expect(await deferRestart(ATTEMPT)).toBe(false);
    expect(statementsOf(missing)).toEqual(["BEGIN", SQL.attemptAsset, "ROLLBACK"]);
  });

  // Ending a run whose lease ran out doesn't depend on the video: a run that stopped has stopped.
  it("deferRestart ends a stopped run on a video that is no longer ready too", async () => {
    const client = world({ asset: { status: "deleted", deleted_at: new Date("2026-12-12T10:00:00.000Z") } });
    expect(await deferRestart(ATTEMPT)).toBe(true);
    expect(ran(client, SQL.endStopped)).toBe(true);
  });

  it("restartTranslation writes nothing while the lease is alive: the compare-and-set finds no row", async () => {
    const client = world({ ended: [] });
    expect(await restartTranslation(restart())).toStrictEqual({ kind: "moved" });
    expect(statementsOf(client)).toEqual(["BEGIN", SQL.attemptAsset, LOCK_ASSET, SETTINGS.lock, SQL.endStopped, "ROLLBACK"]);
  });

  it("restartTranslation writes nothing for an attempt that isn't there", async () => {
    const client = world({ owner: [] });
    expect(await restartTranslation(restart())).toStrictEqual({ kind: "moved" });
    expect(statementsOf(client)).toEqual(["BEGIN", SQL.attemptAsset, "ROLLBACK"]);
  });

  it("restartTranslation writes nothing on a video no longer ready while the lease is alive", async () => {
    const client = world({ asset: { status: "processing", deleted_at: null }, ended: [] });
    expect(await restartTranslation(restart())).toStrictEqual({ kind: "moved" });
    expect(statementsOf(client)).toEqual(["BEGIN", SQL.attemptAsset, LOCK_ASSET, SETTINGS.lock, SQL.endStopped, "ROLLBACK"]);
  });

  it("restartTranslation ends an expired attempt timed_out and starts its new attempt in the same transaction, carrying its kind and starter, past every check but the due one", async () => {
    const client = world({
      settings: [settingsRow({ due: [] })],
      held: [ENGLISH, SPANISH],
      ended: [{ language: "es", replaces_file_id: SPANISH_FILE, started_by: OWNER }],
    });
    const result = await restartTranslation(restart());
    expect(statementsOf(client)).toEqual(["BEGIN", SQL.attemptAsset, LOCK_ASSET, SETTINGS.lock, SQL.endStopped, ...CHECKS_AND_INSERT, "COMMIT"]);
    expect(callWith(client, SQL.endStopped).params).toEqual([ATTEMPT]);
    const params = callWith(client, SQL.insert).params;
    expect(params.slice(1)).toEqual([ASSET, "es", "en", SOURCE_FILE, SPANISH_FILE, 1_200, OWNER]);
    expect(result).toStrictEqual({ kind: "restarted", translation: started(params[0], { replacesFileId: SPANISH_FILE, startedBy: OWNER }) });
  });

  // 3.4: refused for 10 languages or a source that changed or went (brief item 3: English removed between
  // the GET and the transaction), the language goes back on due, as a deferred restart does; refused for the
  // tries, the characters, too long or another file, the stopped run only ends.
  it.each<readonly [string, boolean, World, unknown]>([
    ["the video's 10 languages", true, { held: FULL }, { kind: "too_many" }],
    ["a source changed since the read", true, { held: [{ language: "en", file_id: NEWER_SOURCE }] }, { kind: "source_changed" }],
    ["a source gone since the read", true, { held: [] }, { kind: "source_gone" }],
    ["the tries", false, { counts: [{ active: "0", today: "3", retry_ms: 9 }] }, { kind: "tries", retryAfterMs: 9 }],
    ["the day's characters", false, { daySum: [{ chars: "499999" }] }, { kind: "characters" }],
    ["another file", false, { held: [ENGLISH, { language: "es", file_id: TUTOR_FILE }] }, { kind: "file_changed" }],
    ["a language no longer ticked", false, { settings: [settingsRow({ languages: ["en"], due: [] })] }, { kind: "not_ticked" }],
    ["a video no longer ready", false, { asset: { status: "processing", deleted_at: null } }, { kind: "not_ready" }],
  ])("a restart refused for %s still ends the old attempt; back on due: %p", async (_label, backOnDue, found, refusal) => {
    const client = world(found);
    expect(await restartTranslation(restart())).toStrictEqual({ kind: backOnDue ? "deferred" : "ended", refusal });
    expect(ran(client, SQL.endStopped)).toBe(true);
    expect(ran(client, SETTINGS.putDue)).toBe(backOnDue);
    if (backOnDue) expect(callWith(client, SETTINGS.putDue).params).toEqual([ASSET, "es"]);
    expect(ran(client, SQL.insert)).toBe(false);
    expect(statementsOf(client).slice(-1)).toEqual(["COMMIT"]);
  });

  it("a restart refused as too long ends the old attempt and leaves the source's too_long row, off due", async () => {
    const client = world();
    expect(await restartTranslation(restart({ charCount: 500_001 }))).toStrictEqual({ kind: "ended", refusal: { kind: "too_long" } });
    expect(statementsOf(client).slice(-4)).toEqual([SQL.counts, SQL.tooLong, SETTINGS.takeDue, "COMMIT"]);
    expect(callWith(client, SQL.tooLong).params.slice(5)).toEqual([null, OWNER]);
    expect(ran(client, SETTINGS.putDue)).toBe(false);
  });

  // R.q[1] (a): the old attempt keeps only what it sent, so its reservation is lowered before the day is summed.
  it("restarts a 300,000-character file of which 100,000 were sent under the 500,000 cap: the day is summed after the old reservation is lowered", async () => {
    let lowered = false;
    const client = world({
      ended: () => {
        lowered = true;
        return [STOPPED];
      },
      daySum: () => [{ chars: lowered ? "100000" : "300000" }],
    });
    const result = await restartTranslation(restart({ charCount: 300_000 }));
    expect(result.kind).toBe("restarted");
    expect(firstIndex(client, SQL.endStopped)).toBeLessThan(firstIndex(client, SQL.daySum));
    expect(callWith(client, SQL.insert).params[6]).toBe(300_000);
  });

  it("writes the defaults for a restart's video with no settings row and no job row, as a start does", async () => {
    const client = world({ settings: (_params, asked) => (asked === 0 ? [] : [settingsRow()]) });
    expect((await restartTranslation(restart())).kind).toBe("restarted");
    expect(statementsOf(client).slice(0, 7)).toEqual(["BEGIN", SQL.attemptAsset, LOCK_ASSET, SETTINGS.lock, SQL.anyJob, SETTINGS.insert, SETTINGS.lock]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["restart, a bad id", () => restartTranslation(restart({ id: "x" })), "input.id"],
    ["restart, a bad source file id", () => restartTranslation(restart({ sourceFileId: "x" })), "input.sourceFileId"],
    ["restart, no characters", () => restartTranslation(restart({ charCount: 0 })), "input.charCount"],
    ["restart, no input", () => restartTranslation(loose(undefined)), "input"],
    ["defer, a bad id", () => deferRestart("x"), "id"],
    ["end, a bad id", () => endStoppedTranslation(ATTEMPT.toUpperCase()), "id"],
    ["end, a client without query", () => endStoppedTranslation(ATTEMPT, loose<QueryClient>({})), "client"],
  ])("refuses %s before connecting", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect([poolConnect, poolQuery].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it("a restart's database error rolls back and is thrown", async () => {
    const failure = new Error("canceling statement due to statement timeout");
    const client = world({ daySum: failure });
    expect(await rejectionOf(() => restartTranslation(restart()))).toBe(failure);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
  });
});

describe("finishTranslation (3.4's finish)", () => {
  it("saves the translation as an automatic caption in a language with no file, labeled with its own name, and completes the attempt with its file", async () => {
    const client = world();
    expect(await finishTranslation(finish())).toStrictEqual({ kind: "saved", replacedFileId: null });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, SQL.lockAttempt, HELD, TRANSCRIBED, SQL.complete, "COMMIT"]);
    expect(callWith(client, SQL.lockAttempt).params).toEqual([ATTEMPT, ASSET]);
    expect(callWith(client, TRANSCRIBED).params).toEqual([ASSET, "es", ESPANOL, NEW_FILE, 642]);
    expect(callWith(client, SQL.complete).params).toEqual([ATTEMPT, NEW_FILE]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("replaces the file a Translate again replaces in one compare-and-set, by fixed SQL, and hands the old file back for deletion after the commit", async () => {
    const client = world({ attempt: [{ status: "starting", language: "es", replaces_file_id: SPANISH_FILE }], held: [ENGLISH, SPANISH] });
    expect(await finishTranslation(finish())).toStrictEqual({ kind: "saved", replacedFileId: SPANISH_FILE });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, SQL.lockAttempt, HELD, SQL.replace, SQL.complete, "COMMIT"]);
    expect(callWith(client, SQL.replace).params).toEqual([ASSET, "es", SPANISH_FILE, ESPANOL, NEW_FILE, 642]);
    expect(SQL.replace).toContain("source = 'transcribe'");
    expect(SQL.replace).toContain("uploaded_by = NULL");
    expect(SQL.replace).toContain("WHERE asset_id = $1 AND language = $2 AND file_id = $3");
  });

  // Brief item 2: the 10 languages hold back only a new language, never a replace.
  it("completes a Translate again replacing Spanish on a video with 10 languages", async () => {
    world({ attempt: [{ status: "starting", language: "es", replaces_file_id: SPANISH_FILE }], held: [ENGLISH, SPANISH, ...othersHeld(NINE_OTHERS.slice(1))] });
    expect(await finishTranslation(finish())).toStrictEqual({ kind: "saved", replacedFileId: SPANISH_FILE });
  });

  it.each<readonly [string, World]>([
    ["a first translation", {}],
    ["a Translate again whose language lost its file", { attempt: [{ status: "starting", language: "es", replaces_file_id: SPANISH_FILE }] }],
  ])("holds %s at 10 languages, on the insert alone, and puts the language back on due", async (_label, found) => {
    const client = world({ ...found, held: FULL });
    expect(await finishTranslation(finish())).toStrictEqual({ kind: "too_many" });
    expect(statementsOf(client).slice(-3)).toEqual([SQL.hold, SETTINGS.putDue, "COMMIT"]);
    expect(callWith(client, SQL.hold).params).toEqual([ATTEMPT]);
    expect(callWith(client, SETTINGS.putDue).params).toEqual([ASSET, "es"]);
    expect(ran(client, TRANSCRIBED)).toBe(false);
  });

  it.each<readonly [string, World, readonly string[]]>([
    ["unticked", { settings: [settingsRow({ languages: ["en"], due: [] })] }, []],
    ["with no settings row", { settings: [] }, []],
    ["when a tutor's file landed", { held: [ENGLISH, { language: "es", file_id: TUTOR_FILE }] }, [HELD]],
    ["when the file changed since Translate again", { attempt: [{ status: "starting", language: "es", replaces_file_id: SPANISH_FILE }],
      held: [ENGLISH, { language: "es", file_id: TUTOR_FILE }] }, [HELD]],
    ["when the replace finds its file gone", { attempt: [{ status: "starting", language: "es", replaces_file_id: SPANISH_FILE }], held: [ENGLISH, SPANISH],
      replaced: [] }, [HELD, SQL.replace]],
    ["when the insert finds the language taken", { transcribed: [] }, [HELD, TRANSCRIBED]],
  ])("holds the new file, %s, with no row naming it", async (_label, found, reads) => {
    const client = world(found);
    expect(await finishTranslation(finish())).toStrictEqual({ kind: "held" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, SQL.lockAttempt, ...reads, SQL.hold, "COMMIT"]);
    expect(SQL.hold).toContain("SET status = 'held', char_count = LEAST(char_count, sent_chars), completed_at = NOW()");
    expect([ran(client, SQL.complete), ran(client, SETTINGS.putDue)]).toEqual([false, false]);
  });

  it.each([
    ["deleted", { status: "deleted", deleted_at: null }],
    ["marked deleted", { status: "ready", deleted_at: new Date("2026-12-12T10:00:00.000Z") }],
    ["with no asset row", null],
  ])("fails the attempt video_gone, its char_count lowered to what it sent, for a video %s", async (_label, asset) => {
    const client = world({ asset });
    expect(await finishTranslation(finish())).toStrictEqual({ kind: "video_gone" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SQL.failGone, "COMMIT"]);
    expect(callWith(client, SQL.failGone).params).toEqual([ATTEMPT, ASSET]);
    expect(SQL.failGone).toContain("char_count = LEAST(char_count, sent_chars)");
  });

  it.each<readonly [string, readonly Row[]]>([
    ["complete", [{ status: "complete", language: "es", replaces_file_id: null }]],
    ["held by an untick or a Remove", [{ status: "held", language: "es", replaces_file_id: null }]],
    ["failed by a restart", [{ status: "failed", language: "es", replaces_file_id: null }]],
    ["no row", []],
  ])("writes nothing for an attempt that is no longer starting: %s", async (_label, attempt) => {
    const client = world({ attempt });
    expect(await finishTranslation(finish())).toStrictEqual({ kind: "moved" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, SQL.lockAttempt, "ROLLBACK"]);
  });

  it("refuses a damaged attempt row under its lock, naming the column", async () => {
    world({ attempt: [{ status: "starting", language: "fr", replaces_file_id: null }] });
    expect(isRefusalOf(await rejectionOf(() => finishTranslation(finish())), "language")).toBe(true);
    world({ attempt: [{ status: "starting", language: "es", replaces_file_id: "x" }] });
    expect(isRefusalOf(await rejectionOf(() => finishTranslation(finish())), "replaces_file_id")).toBe(true);
  });

  it.each<readonly [string, unknown, string]>([
    ["a bad id", finish({ id: "x" }), "input.id"],
    ["a bad asset id", finish({ assetId: "x" }), "input.assetId"],
    ["a bad file id", finish({ fileId: NEW_FILE.toUpperCase() }), "input.fileId"],
    ["no cues", finish({ cueCount: 0 }), "input.cueCount"],
    ["too many cues", finish({ cueCount: 20_001 }), "input.cueCount"],
    ["a count that isn't whole", finish({ cueCount: 1.5 }), "input.cueCount"],
    ["no input", null, "input"],
  ])("refuses %s before connecting", async (_label, input, field) => {
    expect(isRefusalOf(await rejectionOf(() => finishTranslation(loose(input))), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("a database error rolls back and is thrown", async () => {
    const failure = new Error("connection to the database was lost");
    const client = world({ transcribed: failure });
    expect(await rejectionOf(() => finishTranslation(finish()))).toBe(failure);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
  });
});
