// Machine translations' records (FB-LANGS B7, design 3.1, 3.3 and 3.4): one media_caption_translations row per
// attempt. createTranslation starts one in one transaction, under the video's lock, its settings row's and then
// the app-wide characters lock, by the checks of 3.4 in order; a refusal writes nothing, except that a source
// too long for one day's characters leaves its failed too_long row and an automatic start that finds another
// file in its language takes the language off due. latestTranslations and daySum are what the step decides
// from. None of it calls AWS: the step and the run make their calls between these statements. The run's side
// (the lease, a stopped run's end, deferral and restart, and the finish) is in caption-translations-lease.test.ts
// and dropDue in caption-translations-due.test.ts; fixtures/translation-world.ts holds the world they share.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as ts from "typescript";
import { isUuid } from "@/lib/media/keys";
import type { QueryClient } from "@/lib/server/media/authorization";
import {
  createTranslation, daySum, deferRestart, finishTranslation, latestTranslations, NO_TRY_AGAIN_ERRORS, restartTranslation,
  TRANSLATION_CHARS_PER_DAY, TRANSLATION_ERRORS, TRANSLATION_LEASE_MS, TRANSLATION_STATUSES, TRANSLATIONS_PER_LANGUAGE_PER_DAY,
} from "@/lib/server/media/caption-translations";
import { CAPTION_LANGUAGES_MAX } from "@/lib/server/media/fields";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { CAPTION_SETTINGS_SQL as SETTINGS, settingsRow } from "./fixtures/caption-settings";
import {
  ATTEMPT, CAPTION_TRANSLATION_SQL as SQL, NEWER_SOURCE, NEW_FILE, OLD_ATTEMPT, SOURCE_FILE, SPANISH_FILE, TRANSLATION_CREATED, TUTOR_FILE,
  translationRow,
} from "./fixtures/caption-translation";
import { CAPTION_SQL } from "./fixtures/captions";
import { isRefusalOf, loose } from "./fixtures/errors";
import { runtimeReferences } from "./fixtures/module-references";
import {
  ASSET, OWNER, callWith, connectTo, fakeClient, firstIndex, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool, statementsOf,
  type Row,
} from "./fixtures/repository";
import {
  CHECKS_AND_INSERT, ENGLISH, ESPANOL, FULL, NINE_OTHERS, OPEN, READY, SPANISH, finish, othersHeld, request, restart, started, world, type World,
} from "./fixtures/translation-world";

beforeEach(resetPool);

const { lockAsset: LOCK_ASSET, held: HELD } = CAPTION_SQL;
/** Every statement that writes: a refusal that writes nothing runs none of them. */
const WRITES = [SQL.insert, SQL.tooLong, SETTINGS.insert, SETTINGS.takeDue, SETTINGS.putDue, SQL.endStopped];

describe("createTranslation (design 3.4's ten steps)", () => {
  it("starts a due language's translation: the asset's lock, the settings row's, the source and the language's file, its attempts, then the day's characters under 5303/2, the insert and due, in one transaction", async () => {
    const client = world();
    const result = await createTranslation(request());
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, ...CHECKS_AND_INSERT, "COMMIT"]);
    expect([LOCK_ASSET, SETTINGS.lock, HELD, SQL.counts, SETTINGS.takeDue].map((sql) => callWith(client, sql).params))
      .toEqual([[ASSET], [ASSET], [ASSET], [ASSET, "es"], [ASSET, "es"]]);
    expect([callWith(client, SQL.charsLock).params, callWith(client, SQL.daySum).params]).toEqual([[], []]);
    const params = callWith(client, SQL.insert).params;
    expect(isUuid(params[0])).toBe(true);
    expect(params).toEqual([params[0], ASSET, "es", "en", SOURCE_FILE, null, 1_200, null]);
    expect(result).toStrictEqual({ kind: "created", translation: started(params[0]) });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.kind === "created" ? result.translation : null)).toBe(true);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("writes a video's defaults first, then locks them, when it has no settings row and no caption job row (Q3, Q10)", async () => {
    const client = world({ settings: (_params, asked) => (asked === 0 ? [] : [settingsRow()]) });
    expect((await createTranslation(request())).kind).toBe("created");
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, SQL.anyJob, SETTINGS.insert, SETTINGS.lock, ...CHECKS_AND_INSERT, "COMMIT"]);
    expect(callWith(client, SQL.anyJob).params).toEqual([ASSET]);
    expect(callWith(client, SETTINGS.insert).params).toEqual([ASSET, "en", '["en","es"]', '["es"]', false, null]);
  });

  it("reads a video with caption job rows and no settings row as English alone: Spanish isn't ticked, and nothing is written", async () => {
    const client = world({ settings: [], anyJob: [{ "?column?": 1 }] });
    expect(await createTranslation(request())).toStrictEqual({ kind: "not_ticked" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, SQL.anyJob, "ROLLBACK"]);
  });

  it("throws, rolling back, should the defaults' row still be missing once written", async () => {
    const client = world({ settings: [] });
    expect(await rejectionOf(() => createTranslation(request()))).toEqual(new Error("the video's caption settings row is missing after its defaults were written"));
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
  });

  it("allows a language's 3rd attempt in any 24 hours and refuses its 4th with the wait the database works out, every status counted", async () => {
    world({ counts: [{ active: "0", today: "2", retry_ms: 1 }] });
    expect((await createTranslation(request())).kind).toBe("created");
    const client = world({ counts: [{ active: "0", today: "3", retry_ms: 3_600_000 }] });
    expect(await createTranslation(request())).toStrictEqual({ kind: "tries", retryAfterMs: 3_600_000 });
    expect([ran(client, SQL.charsLock), ran(client, SQL.insert)]).toEqual([false, false]);
    expect(TRANSLATIONS_PER_LANGUAGE_PER_DAY).toBe(3);
    // Failed, timed out, held and too_long attempts count as tries, so the day's count filters on age alone.
    expect(SQL.counts).toContain("COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') AS today");
  });

  it("allows 499,000 + 1,000 characters in any 24 hours and refuses 499,000 + 1,001, summed under 5303/2 in the insert's transaction", async () => {
    world({ daySum: [{ chars: "499000" }] });
    expect((await createTranslation(request({ charCount: 1_000 }))).kind).toBe("created");
    const client = world({ daySum: [{ chars: "499000" }] });
    expect(await createTranslation(request({ charCount: 1_001 }))).toStrictEqual({ kind: "characters" });
    expect(firstIndex(client, SQL.charsLock)).toBeLessThan(firstIndex(client, SQL.daySum));
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(ran(client, SQL.insert)).toBe(false);
    expect(TRANSLATION_CHARS_PER_DAY).toBe(500_000);
  });

  it("writes one failed too_long row, its char_count and sent_chars 0, takes the language off due and commits, for a source over 500,000 characters on its own", async () => {
    const client = world();
    expect(await createTranslation(request({ charCount: 500_001 }))).toStrictEqual({ kind: "too_long" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, HELD, SQL.counts, SQL.tooLong, SETTINGS.takeDue, "COMMIT"]);
    const params = callWith(client, SQL.tooLong).params;
    expect(isUuid(params[0])).toBe(true);
    expect(params).toEqual([params[0], ASSET, "es", "en", SOURCE_FILE, null, null]);
    expect(callWith(client, SETTINGS.takeDue).params).toEqual([ASSET, "es"]);
    expect(SQL.tooLong).toContain("'failed', 'too_long', 0, 0, $7, NOW()");
    expect(ran(client, SQL.charsLock)).toBe(false);
  });

  it("takes exactly 500,000 characters on their own", async () => {
    world();
    expect((await createTranslation(request({ charCount: 500_000 }))).kind).toBe("created");
  });

  // Brief item 4: too long comes before the 10 languages and the tries, as in the read's precedence, so a
  // too-long source's first count always leaves its row, and no server restart reads that source again.
  it.each<readonly [string, World, unknown]>([
    ["on a full video", { held: FULL }, { kind: "too_many" }],
    ["with the language's 3 tries used today", { counts: [{ active: "0", today: "3", retry_ms: 5 }] }, { kind: "tries", retryAfterMs: 5 }],
  ])("writes a too-long source's too_long row %s, where a source that fits is refused", async (_label, found, fitting) => {
    const client = world(found);
    expect(await createTranslation(request({ charCount: 600_000 }))).toStrictEqual({ kind: "too_long" });
    expect(statementsOf(client).slice(-3)).toEqual([SQL.tooLong, SETTINGS.takeDue, "COMMIT"]);
    world(found);
    expect(await createTranslation(request())).toStrictEqual(fitting);
  });

  it("starts a Translate again of the file an automatic start's language holds, when its newest attempt, ended timed_out, was replacing exactly that file, with that attempt's starter", async () => {
    const newest = [{ status: "failed", error_code: "timed_out", replaces_file_id: SPANISH_FILE, started_by: OWNER }];
    const client = world({ held: [ENGLISH, SPANISH], newest });
    const result = await createTranslation(request());
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, HELD, SQL.newest, ...CHECKS_AND_INSERT.slice(1), "COMMIT"]);
    expect(callWith(client, SQL.newest).params).toEqual([ASSET, "es"]);
    const params = callWith(client, SQL.insert).params;
    expect(params.slice(1)).toEqual([ASSET, "es", "en", SOURCE_FILE, SPANISH_FILE, 1_200, OWNER]);
    expect(result).toStrictEqual({ kind: "created", translation: started(params[0], { replacesFileId: SPANISH_FILE, startedBy: OWNER }) });
  });

  // A replace needs no room: a Translate again doesn't add a language.
  it("starts that Translate again on a video with 10 languages too", async () => {
    const newest = [{ status: "failed", error_code: "timed_out", replaces_file_id: SPANISH_FILE, started_by: null }];
    world({ held: [ENGLISH, SPANISH, ...othersHeld(NINE_OTHERS.slice(1))], newest });
    expect((await createTranslation(request())).kind).toBe("created");
  });

  it.each<readonly [string, readonly Row[]]>([
    ["a file no attempt made, the tutor's own", []],
    ["a complete translation's file", [{ status: "complete", error_code: null, replaces_file_id: null, started_by: null }]],
    ["a file other than the one its timed-out Translate again was replacing", [{ status: "failed", error_code: "timed_out", replaces_file_id: TUTOR_FILE, started_by: OWNER }]],
    ["a file whose Translate again failed otherwise", [{ status: "failed", error_code: "translate_failed", replaces_file_id: SPANISH_FILE, started_by: OWNER }]],
    ["a file whose Translate again was held", [{ status: "held", error_code: null, replaces_file_id: SPANISH_FILE, started_by: OWNER }]],
  ])("takes an automatic start's language off due and commits, with no attempt, when it holds %s", async (_label, newest) => {
    const client = world({ held: [ENGLISH, SPANISH], newest });
    expect(await createTranslation(request())).toStrictEqual({ kind: "file_changed" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, SETTINGS.lock, HELD, SQL.newest, SETTINGS.takeDue, "COMMIT"]);
    expect(callWith(client, SETTINGS.takeDue).params).toEqual([ASSET, "es"]);
  });

  it("starts a press, Try again or Translate again, on a language that is off due, with the tutor who pressed as its starter", async () => {
    const tryAgain = world({ settings: [settingsRow({ due: [] })] });
    const result = await createTranslation(request({ startedBy: OWNER }));
    expect(result.kind === "created" ? result.translation.startedBy : result).toBe(OWNER);
    expect(callWith(tryAgain, SQL.insert).params.slice(5)).toEqual([null, 1_200, OWNER]);
    expect(ran(tryAgain, SQL.newest)).toBe(false);
    const translateAgain = world({ settings: [settingsRow({ due: [] })], held: [ENGLISH, SPANISH] });
    const again = await createTranslation(request({ startedBy: OWNER, replacesFileId: SPANISH_FILE }));
    expect(again.kind === "created" ? again.translation.replacesFileId : again).toBe(SPANISH_FILE);
    expect(callWith(translateAgain, SQL.insert).params.slice(5)).toEqual([SPANISH_FILE, 1_200, OWNER]);
  });

  it.each<readonly [string, World, Readonly<Record<string, unknown>>, unknown, readonly string[]]>([
    ["a video that isn't ready", { asset: { status: "processing", deleted_at: null } }, {}, { kind: "not_ready" }, [LOCK_ASSET]],
    ["a video with no asset row", { asset: null }, {}, { kind: "not_ready" }, [LOCK_ASSET]],
    ["a language that isn't ticked", { settings: [settingsRow({ languages: ["en"], due: [] })] }, {}, { kind: "not_ticked" }, [LOCK_ASSET, SETTINGS.lock]],
    ["the spoken language itself", {}, { language: "en" }, { kind: "not_ticked" }, [LOCK_ASSET, SETTINGS.lock]],
    ["an automatic start of a language off due", { settings: [settingsRow({ due: [] })] }, {}, { kind: "not_due" }, [LOCK_ASSET, SETTINGS.lock]],
    ["a source changed since it was read", { held: [{ language: "en", file_id: NEWER_SOURCE }] }, {}, { kind: "source_changed" }, [LOCK_ASSET, SETTINGS.lock, HELD]],
    ["a source gone since it was read", { held: [] }, {}, { kind: "source_gone" }, [LOCK_ASSET, SETTINGS.lock, HELD]],
    ["Try again on a language that holds a file", { held: [ENGLISH, { language: "es", file_id: TUTOR_FILE }] }, { startedBy: OWNER },
      { kind: "file_changed" }, [LOCK_ASSET, SETTINGS.lock, HELD]],
    ["Translate again of a file replaced since", { held: [ENGLISH, { language: "es", file_id: TUTOR_FILE }] }, { startedBy: OWNER, replacesFileId: SPANISH_FILE },
      { kind: "file_changed" }, [LOCK_ASSET, SETTINGS.lock, HELD]],
    ["Translate again of a file removed since", {}, { startedBy: OWNER, replacesFileId: SPANISH_FILE }, { kind: "file_changed" }, [LOCK_ASSET, SETTINGS.lock, HELD]],
    ["an attempt already starting", { counts: [{ active: "1", today: "1", retry_ms: 1 }] }, {}, { kind: "active" }, [LOCK_ASSET, SETTINGS.lock, HELD, SQL.counts]],
    ["a video with 10 languages", { held: FULL }, {}, { kind: "too_many" }, [LOCK_ASSET, SETTINGS.lock, HELD, SQL.counts]],
    ["3 tries today", { counts: [{ active: "0", today: "3", retry_ms: 60_000 }] }, {}, { kind: "tries", retryAfterMs: 60_000 }, [LOCK_ASSET, SETTINGS.lock, HELD, SQL.counts]],
    ["the day's characters", { daySum: [{ chars: "500000" }] }, {}, { kind: "characters" }, [LOCK_ASSET, SETTINGS.lock, HELD, SQL.counts, SQL.charsLock, SQL.daySum]],
  ])("refuses %s, writing nothing", async (_label, found, changes, expected, reads) => {
    const client = world(found);
    expect(await createTranslation(request(changes))).toStrictEqual(expected);
    expect(statementsOf(client)).toEqual(["BEGIN", ...reads, "ROLLBACK"]);
    expect(WRITES.filter((sql) => ran(client, sql))).toEqual([]);
  });

  // Where two checks would refuse, the earlier one decides: 3.4's order, with a running attempt first, as
  // in the read's state order (rule 1), and too long before the 10 languages and the tries (brief item 4).
  it.each<readonly [string, World, Readonly<Record<string, unknown>>, string]>([
    ["the source before the language's file", { held: [{ language: "en", file_id: NEWER_SOURCE }, { language: "es", file_id: TUTOR_FILE }] }, { startedBy: OWNER }, "source_changed"],
    ["the language's file before a running attempt", { held: [ENGLISH, { language: "es", file_id: TUTOR_FILE }], counts: [{ active: "1", today: "1", retry_ms: 1 }] }, { startedBy: OWNER }, "file_changed"],
    ["a running attempt before too long", { counts: [{ active: "1", today: "1", retry_ms: 1 }] }, { charCount: 600_000 }, "active"],
    ["the 10 languages before the tries", { held: FULL, counts: [{ active: "0", today: "3", retry_ms: 1 }] }, {}, "too_many"],
    ["the tries before the characters", { counts: [{ active: "0", today: "3", retry_ms: 1 }], daySum: [{ chars: "500000" }] }, {}, "tries"],
  ])("checks %s", async (_label, found, changes, kind) => {
    world(found);
    expect((await createTranslation(request(changes))).kind).toBe(kind);
  });

  it("throws the one-starting index's violation after the rollback, never as a refusal", async () => {
    const failure = Object.assign(new Error("duplicate key value violates unique constraint \"media_caption_translations_one_active_idx\""), { code: "23505" });
    const client = world({ insert: failure });
    expect(await rejectionOf(() => createTranslation(request()))).toBe(failure);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(statementsOf(client)).not.toContain("COMMIT");
  });

  it.each<readonly [string, unknown, string]>([
    ["a bad asset id", request({ assetId: "x" }), "input.assetId"],
    ["a language off the allow-list", request({ language: "fr" }), "input.language"],
    ["a language in another case", request({ language: "ES" }), "input.language"],
    ["a name every object inherits", request({ language: "constructor" }), "input.language"],
    ["a bad source file id", request({ sourceFileId: SOURCE_FILE.toUpperCase() }), "input.sourceFileId"],
    ["no characters", request({ charCount: 0 }), "input.charCount"],
    ["a count that isn't whole", request({ charCount: 1.5 }), "input.charCount"],
    ["a count as text", request({ charCount: "1200" }), "input.charCount"],
    ["a starter of 0", request({ startedBy: 0 }), "input.startedBy"],
    ["a starter as text", request({ startedBy: "7" }), "input.startedBy"],
    ["a bad file to replace", request({ startedBy: OWNER, replacesFileId: "x" }), "input.replacesFileId"],
    ["an automatic start that names a file to replace", request({ replacesFileId: SPANISH_FILE }), "input.replacesFileId"],
    ["no input", null, "input"],
  ])("refuses %s before connecting", async (_label, input, field) => {
    expect(isRefusalOf(await rejectionOf(() => createTranslation(loose(input))), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("refuses a pool without connect, and uses the pool it is given", async () => {
    expect(isRefusalOf(await rejectionOf(() => createTranslation(request(), loose<TransactionPool>({}))), "pool")).toBe(true);
    const client = fakeClient([[LOCK_ASSET, [READY]], [SETTINGS.lock, [settingsRow()]], [HELD, [ENGLISH]], [SQL.counts, [OPEN]], [SQL.daySum, [{ chars: "0" }]],
      [SQL.insert, [{ created_at: TRANSLATION_CREATED }]]]);
    const pool = { connect: jest.fn(async () => client) };
    expect((await createTranslation(request(), loose<TransactionPool>(pool))).kind).toBe("created");
    expect([pool.connect.mock.calls.length, poolConnect.mock.calls.length]).toEqual([1, 0]);
  });
});

describe("latestTranslations and daySum (what the step decides from)", () => {
  const latestRow = (changes: Readonly<Record<string, unknown>> = {}): Row => ({ attempts_today: "2", ...translationRow(changes) });
  const record = (changes: Readonly<Record<string, unknown>> = {}) => ({
    id: ATTEMPT, assetId: ASSET, language: "es", sourceLanguage: "en", sourceFileId: SOURCE_FILE, replacesFileId: null, status: "complete", errorCode: null,
    charCount: 1_200, sentChars: 1_200, fileId: SPANISH_FILE, savedFileId: null, startedBy: null, createdAt: TRANSLATION_CREATED.toISOString(), leaseExpired: false,
    ...changes,
  });
  const TOO_LONG_ROW = { status: "failed", error_code: "too_long", char_count: 0, sent_chars: 0, file_id: null };
  const TOO_LONG_RECORD = { status: "failed", errorCode: "too_long", charCount: 0, sentChars: 0, fileId: null };

  it("gives each language's newest attempt with today's count, and beside it the newest attempt from the given source file", async () => {
    const pool = poolAnswers([
      [SQL.latest, [latestRow({ ...TOO_LONG_ROW, id: OLD_ATTEMPT, source_file_id: NEWER_SOURCE })]],
      [SQL.fromSource, [translationRow()]],
    ]);
    const entries = await latestTranslations(ASSET, SOURCE_FILE);
    expect(pool.calls).toEqual([{ sql: SQL.latest, params: [ASSET] }, { sql: SQL.fromSource, params: [ASSET, SOURCE_FILE] }]);
    expect(entries).toStrictEqual([{
      language: "es", attemptsToday: 2, fromSource: record(),
      newest: record({ ...TOO_LONG_RECORD, id: OLD_ATTEMPT, sourceFileId: NEWER_SOURCE }),
    }]);
    expect(Object.isFrozen(entries) && Object.isFrozen(entries[0]) && Object.isFrozen(entries[0].newest)).toBe(true);
  });

  // The precedence's too long check reads fromSource: a too_long from an older English file says nothing of this one.
  it("gives no attempt from the source when the language's too_long came from an older English file", async () => {
    poolAnswers([[SQL.latest, [latestRow({ ...TOO_LONG_ROW, source_file_id: SOURCE_FILE })]], [SQL.fromSource, []]]);
    const [entry] = await latestTranslations(ASSET, NEWER_SOURCE);
    expect(entry.newest.errorCode).toBe("too_long");
    expect(entry.fromSource).toBeNull();
  });

  // Two languages hold attempts once Part E's switch makes Spanish the spoken language: each language keeps its own.
  it("gives each language only its own attempt from the source", async () => {
    const fromSpanish = { language: "en", source_language: "es", source_file_id: NEWER_SOURCE, file_id: TUTOR_FILE, id: OLD_ATTEMPT };
    poolAnswers([[SQL.latest, [latestRow(fromSpanish), latestRow()]], [SQL.fromSource, [translationRow(fromSpanish)]]]);
    const entries = await latestTranslations(ASSET, NEWER_SOURCE);
    expect(entries.map((entry) => [entry.language, entry.fromSource?.id ?? null])).toEqual([["en", OLD_ATTEMPT], ["es", null]]);
  });

  it("reads only the newest attempts while the video has no English file", async () => {
    const pool = poolAnswers([[SQL.latest, [latestRow()]]]);
    const [entry] = await latestTranslations(ASSET, null);
    expect(entry.fromSource).toBeNull();
    expect(pool.calls).toEqual([{ sql: SQL.latest, params: [ASSET] }]);
  });

  it("reads a starting attempt whose lease ran out, and gives nothing for a video with no attempt", async () => {
    poolAnswers([[SQL.latest, [latestRow({ status: "starting", sent_chars: 300, file_id: null, lease_expired: true })]], [SQL.fromSource, []]]);
    const [entry] = await latestTranslations(ASSET, SOURCE_FILE);
    expect(entry.newest).toStrictEqual(record({ status: "starting", sentChars: 300, fileId: null, leaseExpired: true }));
    poolAnswers([[SQL.latest, []], [SQL.fromSource, []]]);
    expect(await latestTranslations(ASSET, SOURCE_FILE)).toStrictEqual([]);
  });

  it("works the lease, the language's newest attempt and today's count out by the database's clock", () => {
    expect(TRANSLATION_LEASE_MS).toBe(90_000);
    expect(SQL.latest).toContain("(t.status = 'starting' AND t.checked_at IS NOT NULL AND t.checked_at <= NOW() - INTERVAL '90 seconds') AS lease_expired");
    expect(SQL.latest).toContain("ORDER BY t.language, t.created_at DESC, t.id DESC");
    expect(SQL.fromSource).toContain("WHERE t.asset_id = $1 AND t.source_file_id = $2 ORDER BY t.language, t.created_at DESC, t.id DESC");
    expect(SQL.latest).toContain("c.asset_id = t.asset_id AND c.language = t.language AND c.created_at > NOW() - INTERVAL '24 hours') AS attempts_today");
  });

  it.each<readonly [string, Row, string]>([
    ["an unknown status", { status: "running" }, "status"],
    ["a status named like an object's own property", { status: "constructor" }, "status"],
    ["an error code on a complete row", { error_code: "timed_out" }, "error_code"],
    ["no error code on a failed row", { status: "failed", error_code: null, file_id: null }, "error_code"],
    ["AWS's code on a failed row", { status: "failed", error_code: "AccessDeniedException", file_id: null }, "error_code"],
    ["a negative reservation", { char_count: -1, sent_chars: 0 }, "char_count"],
    ["more sent than reserved", { sent_chars: 1_201 }, "sent_chars"],
    ["characters sent as text", { sent_chars: "x" }, "sent_chars"],
    ["a complete row with no file", { file_id: null }, "file_id"],
    ["a file on a starting row", { status: "starting" }, "file_id"],
    ["a saved file on a held row", { status: "held", file_id: null, saved_file_id: SPANISH_FILE }, "saved_file_id"],
    ["a saved file id that isn't one", { saved_file_id: "x" }, "saved_file_id"],
    ["a language off the allow-list", { language: "fr" }, "language"],
    ["a translation into its own source language", { language: "en" }, "language"],
    ["a source language in another case", { source_language: "EN" }, "source_language"],
    ["a bad file to replace", { replaces_file_id: "x" }, "replaces_file_id"],
    ["a starter of 0", { started_by: 0 }, "started_by"],
    ["a creation time as text", { created_at: "2026-12-12" }, "created_at"],
    ["the lease flag as text", { lease_expired: "true" }, "lease_expired"],
    ["an id that isn't one", { id: "x" }, "id"],
    ["an asset id that isn't one", { asset_id: "x" }, "asset_id"],
    ["a source file id that isn't one", { source_file_id: "x" }, "source_file_id"],
    ["a negative count today", { attempts_today: -1 }, "attempts_today"],
  ])("refuses a damaged row: %s, naming the column", async (_label, changes, column) => {
    poolAnswers([[SQL.latest, [latestRow(changes)]], [SQL.fromSource, []]]);
    expect(isRefusalOf(await rejectionOf(() => latestTranslations(ASSET, SOURCE_FILE)), column)).toBe(true);
  });

  it("daySum sums every attempt's reservation from the last 24 hours, unlocked, for the step's checks", async () => {
    const pool = poolAnswers([[SQL.daySum, [{ chars: "123456" }]]]);
    expect(await daySum()).toBe(123_456);
    expect(pool.calls).toEqual([{ sql: SQL.daySum, params: [] }]);
    const client = fakeClient([[SQL.daySum, [{ chars: 0 }]]]);
    expect(await daySum(client)).toBe(0);
    expect(SQL.daySum).not.toContain("status");
    poolAnswers([[SQL.daySum, []]]);
    expect(isRefusalOf(await rejectionOf(() => daySum()), "chars")).toBe(true);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => latestTranslations("x", SOURCE_FILE), "assetId"],
    ["a bad source file id", () => latestTranslations(ASSET, "x"), "sourceFileId"],
    ["a client without query", () => latestTranslations(ASSET, null, loose<QueryClient>({})), "client"],
    ["daySum, a client without query", () => daySum(loose<QueryClient>(null)), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("every statement", () => {
  // Every value goes in as a parameter: no statement a start, a restart, a deferral or a finish runs holds an id or a name.
  it("holds no id, language or name of its own", async () => {
    const values = [ASSET, ATTEMPT, SOURCE_FILE, SPANISH_FILE, NEW_FILE, "'es'", "'en'", "\"es\"", ESPANOL];
    const runs = [
      () => createTranslation(request()), () => createTranslation(request({ charCount: 600_000 })), () => restartTranslation(restart()),
      () => deferRestart(ATTEMPT), () => finishTranslation(finish()),
      () => finishTranslation(finish()),
    ];
    const clients = [world(), world(), world(), world(), world(), world({ attempt: [{ status: "starting", language: "es", replaces_file_id: SPANISH_FILE }], held: [ENGLISH, SPANISH] })];
    for (const [index, run] of runs.entries()) {
      connectTo(clients[index]);
      await run();
    }
    const statements = clients.flatMap(statementsOf);
    expect(statements.length).toBeGreaterThan(30);
    expect(statements.filter((sql) => values.some((value) => sql.includes(value)))).toEqual([]);
  });
});

describe("the fixed values", () => {
  it("the statuses in the table's CHECK order, the fixed error codes, the one code that takes Try again away, and the caps", () => {
    expect(TRANSLATION_STATUSES).toEqual(["starting", "complete", "held", "failed"]);
    expect(TRANSLATION_ERRORS).toEqual(["translate_failed", "output_unexpected", "output_refused", "store_failed", "timed_out", "video_gone", "too_long"]);
    expect(NO_TRY_AGAIN_ERRORS).toEqual(["too_long"]);
    expect(NO_TRY_AGAIN_ERRORS.filter((code) => !TRANSLATION_ERRORS.includes(code))).toEqual([]);
    expect([TRANSLATION_STATUSES, TRANSLATION_ERRORS, NO_TRY_AGAIN_ERRORS].map(Object.isFrozen)).toEqual([true, true, true]);
    expect([TRANSLATIONS_PER_LANGUAGE_PER_DAY, TRANSLATION_CHARS_PER_DAY, TRANSLATION_LEASE_MS]).toEqual([3, 500_000, 90_000]);
    expect(CAPTION_LANGUAGES_MAX).toBe(10);
  });
});

describe("the module", () => {
  const SRC = join(__dirname, "..", "..", "..", "src");
  const FILE = join(SRC, "lib", "server", "media", "caption-translations.ts");

  // The repo files a module loads when it runs, as repository-boundary.test.ts follows them.
  function loads(entry: string): ReadonlySet<string> {
    const files = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      if (files.has(file)) continue;
      files.add(file);
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      for (const specifier of runtimeReferences(source)) {
        const base = specifier.startsWith("@/") ? join(SRC, specifier.slice(2)) : specifier.startsWith(".") ? resolve(dirname(file), specifier) : null;
        const found = base === null ? undefined : [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((path) => existsSync(path) && statSync(path).isFile());
        if (found !== undefined) queue.push(found);
      }
    }
    return files;
  }

  // It loads caption-records.ts and caption-settings.ts, whose transactions B8 and C3 extend: none of them
  // may ever load it back.
  it("sits on no import cycle: no module it loads loads it back", () => {
    const loaded = [...loads(FILE)].filter((file) => file !== FILE);
    expect(loaded.some((file) => file.endsWith("caption-records.ts"))).toBe(true);
    expect(loaded.filter((file) => loads(file).has(FILE))).toEqual([]);
  });

  it("logs nothing, and names no AWS command: checked in the code itself, comments left out", () => {
    const code = ts.transpileModule(readFileSync(FILE, "utf8"), { compilerOptions: { removeComments: true } }).outputText;
    expect(["console.", "TranslateText", "@aws-sdk"].filter((text) => code.includes(text))).toEqual([]);
    expect(code).toContain("media_caption_translations");
  });
});
