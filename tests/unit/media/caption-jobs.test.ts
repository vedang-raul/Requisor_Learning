// Automatic captions' job records (plan task 5.3a): one media_caption_jobs row per Transcribe job,
// written by one statement or one transaction and never around an AWS call. Each transaction locks
// the asset's row first; a job starts only for a ready video with a full-length copy and no English
// caption, at most 3 a day per video and 50 a day across the app; a finished job never replaces a
// tutor's file. None of it calls AWS: 5.3b makes its calls between these statements. Task 5.3b adds
// no_audio, and has the status read's own first job leave a skipped row when English is there.
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolClient } from "pg";
import * as ts from "typescript";
import { languageName } from "@/lib/captions/caption-languages";
import { isUuid } from "@/lib/media/keys";
import type { QueryClient } from "@/lib/server/media/authorization";
import {
  ACTIVE_CAPTION_JOB_STATUSES, AUTO_CAPTION_LABEL, AUTO_CAPTION_LANGUAGE, CAPTION_JOB_ERRORS, CAPTION_JOB_START_LIMIT_MS, CAPTION_JOB_STATUSES,
  CAPTION_JOB_TIMEOUT_MS, CAPTION_JOBS_PER_ASSET_PER_DAY, CAPTION_JOBS_PER_DAY, claimCaptionJob, createCaptionJob, failCaptionJob, finishCaptionJob,
  latestCaptionJob, markCaptionJobSubmitted, markCaptionsSkipped, type CaptionJobError, type CaptionJobRecord,
} from "@/lib/server/media/caption-jobs";
import { cleanCaptionLabel, isCaptionLanguage } from "@/lib/server/media/fields";
import type { TransactionPool } from "@/lib/server/media/transaction";
import { CAPTION_SETTINGS_SQL as SETTINGS } from "./fixtures/caption-settings";
import { CAPTION_FILE, CAPTION_SQL, captionRow, fileIdOf, OLD_CAPTION_FILE } from "./fixtures/captions";
import { isRefusalOf, loose } from "./fixtures/errors";
import {
  ASSET, CREATED, OLD_ASSET, RENDER, callWith, connectTo, fakeClient, firstIndex, poolAnswers, poolConnect, poolQuery, ran, rejectionOf, resetPool,
  statementsOf, type Answer, type FakeClient, type Row,
} from "./fixtures/repository";
import { CAPTION_JOB_SQL, JOB, NOT_READY, READY, TEN_OTHERS, TRANSCRIBE_ERROR_MESSAGE } from "./fixtures/transcribe";

beforeEach(resetPool);

const { lockAsset: LOCK_ASSET, find: FIND, held: HELD } = CAPTION_SQL;
const {
  copy: COPY, assetCounts: ASSET_COUNTS, jobsLock: JOBS_LOCK, appCounts: APP_COUNTS, insert: INSERT, skip: SKIP, latest: LATEST, claim: CLAIM,
  mark: MARK, fail: FAIL, failGone: FAIL_GONE, lockJob: LOCK_JOB, finish: FINISH, transcribed: TRANSCRIBED,
} = CAPTION_JOB_SQL;
// markCaptionsSkipped's own lock on the asset's row (task 5.3b, from 5.3a's security review).
const SKIP_LOCK = "SELECT 1 FROM media_assets WHERE id = $1 FOR UPDATE";
// The status read's one job per asset, ever, checked under the asset's lock (task 5.3b, the review's R1).
const ANY_JOB = "SELECT 1 FROM media_caption_jobs WHERE asset_id = $1 LIMIT 1";
const COPY_ROW = Object.freeze({ id: RENDER, duration_ms: 761000 });
const OPEN = Object.freeze({ active: "0", today: "0", retry_ms: 1 });

type World = {
  readonly asset?: Row | null;
  /** ANY_JOB's answer: a row when the asset already has a caption job row of any kind. */
  readonly anyJob?: readonly Row[];
  readonly copy?: readonly Row[];
  readonly caption?: readonly Row[];
  readonly assetCounts?: Answer;
  readonly appCounts?: Answer;
  readonly insert?: Answer;
  /** The caption languages' defaults insert (FB-LANGS C5): no row when a row was there already. */
  readonly settings?: Answer;
  readonly lockJob?: readonly Row[];
  readonly held?: readonly Row[];
  readonly transcribed?: Answer;
};

/** A connection that answers every statement of a create or a finish as given. */
function world({
  asset = READY, anyJob = [], copy = [COPY_ROW], caption = [], assetCounts = [OPEN], appCounts = [{ today: "0", retry_ms: 1 }],
  insert = [{ created_at: CREATED }], settings = [{ asset_id: ASSET }], lockJob = [{ status: "submitted" }], held = [],
  transcribed = [{ file_id: CAPTION_FILE }],
}: World = {}): FakeClient {
  return connectTo(fakeClient([
    [LOCK_ASSET, asset === null ? [] : [asset]],
    [ANY_JOB, anyJob],
    [COPY, copy],
    [FIND, caption],
    [SKIP_LOCK, asset === null ? [] : [{ "?column?": 1 }]],
    [SKIP, [{ id: JOB }]],
    [ASSET_COUNTS, assetCounts],
    [JOBS_LOCK, [{}]],
    [APP_COUNTS, appCounts],
    [INSERT, insert],
    [SETTINGS.insert, settings],
    [LOCK_JOB, lockJob],
    [HELD, held],
    [TRANSCRIBED, transcribed],
  ]));
}

// writeDefaults joined on purpose (FB-LANGS C5): every caller names translation's switch, and these tests run with it
// off unless they say, as the app does until it is switched on, so their statements stay today's.
const request = (changes: Readonly<Record<string, unknown>> = {}) =>
  loose<Parameters<typeof createCaptionJob>[0]>({ assetId: ASSET, startedBy: null, writeDefaults: false, ...changes });
const finish = (changes: Readonly<Record<string, unknown>> = {}) => loose<Parameters<typeof finishCaptionJob>[0]>({
  jobId: JOB, assetId: ASSET, caption: { fileId: CAPTION_FILE, cueCount: 2 }, ...changes,
});
const heldRows = (languages: readonly string[]): readonly Row[] => languages.map((language, index) => ({ language, file_id: fileIdOf(index) }));
/** A status column's quoted IN list, sorted. */
const statusList = (sql: string): readonly string[] =>
  (/status IN \(([^)]*)\)/.exec(sql)?.[1] ?? "").split(",").map((value) => value.trim().replace(/^'(.*)'$/, "$1")).sort();
const LATEST_ROW: Row = Object.freeze({
  id: JOB, asset_id: ASSET, render_id: RENDER, language: "en", status: "submitted", error_code: null, started_by: 7, created_at: CREATED,
  claimable: true, starting_too_long: false, submitted_too_long: false, attempts_today: "2", copy_duration_ms: 761000,
});
/** LATEST_ROW as latestCaptionJob reads it. */
const LATEST_RECORD: CaptionJobRecord = Object.freeze({
  id: JOB, assetId: ASSET, renderId: RENDER, language: "en", status: "submitted", errorCode: null, startedBy: 7, createdAt: CREATED.toISOString(),
  attemptsToday: 2, claimable: true, startingTooLong: false, submittedTooLong: false, copyDurationMs: 761000,
});

describe("createCaptionJob", () => {
  it("createCaptionJob locks the asset, finds the copy, checks English, counts, and inserts a starting row", async () => {
    const client = world();
    const result = await createCaptionJob(request());
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS, JOBS_LOCK, APP_COUNTS, INSERT, "COMMIT"]);
    expect([LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS].map((sql) => callWith(client, sql).params)).toEqual([[ASSET], [ASSET], [ASSET], [ASSET, "en"], [ASSET]]);
    const params = callWith(client, INSERT).params;
    const id = params[0] as string;
    expect(isUuid(id)).toBe(true);
    expect(params).toEqual([id, ASSET, RENDER, "en", null]);
    expect(result).toStrictEqual({
      kind: "created",
      job: {
        id, assetId: ASSET, renderId: RENDER, language: "en", status: "starting", errorCode: null, startedBy: null, createdAt: CREATED.toISOString(),
        attemptsToday: 1, claimable: true, startingTooLong: false, submittedTooLong: false, copyDurationMs: 761000,
      },
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.kind === "created" ? result.job : null)).toBe(true);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  const everyRefusal = { copy: [], caption: [captionRow()], assetCounts: [{ active: "1", today: "3", retry_ms: 9 }], appCounts: [{ today: "50", retry_ms: 9 }] };
  it.each<readonly [string, World, unknown, readonly string[]]>([
    ["not_ready", { ...everyRefusal, asset: { status: "processing", deleted_at: null } }, { kind: "not_ready" }, [LOCK_ASSET]],
    ["no_copy", everyRefusal, { kind: "no_copy" }, [LOCK_ASSET, ANY_JOB, COPY]],
    ["active", { ...everyRefusal, copy: [COPY_ROW], caption: [] }, { kind: "active" }, [LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS]],
    ["limit, the video's", { ...everyRefusal, copy: [COPY_ROW], caption: [], assetCounts: [{ active: "0", today: "3", retry_ms: 9 }] },
      { kind: "limit", retryAfterMs: 9 }, [LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS]],
    ["limit, the app's", { ...everyRefusal, copy: [COPY_ROW], caption: [], assetCounts: [OPEN] },
      { kind: "limit", retryAfterMs: 9 }, [LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS, JOBS_LOCK, APP_COUNTS]],
  ])("refuses in the split's order: %s first", async (_label, found, expected, reads) => {
    const client = world(found);
    expect(await createCaptionJob(request())).toStrictEqual(expected);
    expect(statementsOf(client)).toEqual(["BEGIN", ...reads, "ROLLBACK"]);
    expect(ran(client, INSERT)).toBe(false);
  });

  it.each(NOT_READY)("refuses %s as not_ready", async (_label, asset) => {
    const client = world({ asset });
    expect(await createCaptionJob(request())).toStrictEqual({ kind: "not_ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, "ROLLBACK"]);
  });

  // The owner's rule (task 5.3b): no automatic job ever starts because a tutor removed their own
  // English, so the status read's own first job records that the tutor's file was there.
  it("the status read's first job, finding English, leaves one skipped row under the asset's lock and answers has_captions", async () => {
    const client = world({ caption: [captionRow()] });
    expect(await createCaptionJob(request())).toStrictEqual({ kind: "has_captions" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, ANY_JOB, COPY, FIND, SKIP_LOCK, SKIP, "COMMIT"]);
    expect(callWith(client, SKIP_LOCK).params).toEqual([ASSET]);
    const params = callWith(client, SKIP).params;
    expect(isUuid(params[0])).toBe(true);
    expect(params.slice(1)).toEqual([ASSET, RENDER, "en"]);
    expect(ran(client, INSERT)).toBe(false);
  });

  it("a POST finding English writes nothing: has_captions, rolled back", async () => {
    const client = world({ caption: [captionRow()] });
    expect(await createCaptionJob(request({ startedBy: 7 }))).toStrictEqual({ kind: "has_captions" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, COPY, FIND, "ROLLBACK"]);
  });

  // The review's R1: two reads that both saw no job row could otherwise each make one once the
  // first job had ended, as a missing audio file ends it within its read. A POST is never held back.
  it("the status read's own job is refused as exists, under the asset's lock and before anything else, when the asset has a job row of any kind", async () => {
    const client = world({ ...everyRefusal, anyJob: [{ "?column?": 1 }] });
    expect(await createCaptionJob(request())).toStrictEqual({ kind: "exists" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, ANY_JOB, "ROLLBACK"]);
    expect(callWith(client, ANY_JOB).params).toEqual([ASSET]);
  });

  it("a POST makes its job beside the video's earlier rows, with no check for them: Try again after a failed job", async () => {
    const client = world({ anyJob: [{ "?column?": 1 }], assetCounts: [{ active: "0", today: "1", retry_ms: 1 }] });
    const result = await createCaptionJob(request({ startedBy: 7 }));
    expect(result.kind === "created" ? result.job.attemptsToday : result).toBe(2);
    expect(ran(client, ANY_JOB)).toBe(false);
  });

  it("refuses has_captions for an English file of either source", async () => {
    world({ caption: [captionRow({ source: "transcribe" })] });
    expect(await createCaptionJob(request())).toStrictEqual({ kind: "has_captions" });
  });

  it("counts failed jobs: the video's third job of the day is the last", async () => {
    world({ assetCounts: [{ active: "0", today: "2", retry_ms: 1 }] });
    const third = await createCaptionJob(request());
    expect(third.kind === "created" ? third.job.attemptsToday : 0).toBe(3);
    const client = world({ assetCounts: [{ active: "0", today: "3", retry_ms: 3_600_000 }] });
    expect(await createCaptionJob(request())).toStrictEqual({ kind: "limit", retryAfterMs: 3_600_000 });
    expect([ran(client, JOBS_LOCK), ran(client, INSERT)]).toEqual([false, false]);
    expect(CAPTION_JOBS_PER_ASSET_PER_DAY).toBe(3);
    // The day's count leaves out only skipped rows, which ran no job: a failed job counts.
    expect(ASSET_COUNTS).toContain("COUNT(*) FILTER (WHERE status <> 'skipped' AND created_at > NOW() - INTERVAL '24 hours') AS today");
  });

  it("fifty jobs a day across the app, counted under one lock", async () => {
    world({ appCounts: [{ today: "49", retry_ms: 1 }] });
    expect((await createCaptionJob(request())).kind).toBe("created");
    const client = world({ appCounts: [{ today: "50", retry_ms: 120_000 }] });
    expect(await createCaptionJob(request())).toStrictEqual({ kind: "limit", retryAfterMs: 120_000 });
    expect(firstIndex(client, JOBS_LOCK)).toBeGreaterThan(firstIndex(client, ASSET_COUNTS));
    expect(firstIndex(client, JOBS_LOCK)).toBeLessThan(firstIndex(client, APP_COUNTS));
    expect(CAPTION_JOBS_PER_DAY).toBe(50);
    expect(APP_COUNTS).toContain("WHERE status <> 'skipped' AND created_at > NOW() - INTERVAL '24 hours'");
  });

  // The main session's ruling: a skipped row started no job, so neither cap counts it. The day holds
  // two failed jobs and one skipped row, and each count counts them as its own filter says. The keys
  // are each count's first words, so a statement with another filter reaches its fake too.
  it("leaves skipped rows out of both caps", async () => {
    const dayRows = ["skipped", "failed", "failed"];
    const countBy = (filter: string) => dayRows.filter((status) => status !== "skipped" || !filter.includes("status <> 'skipped'")).length;
    connectTo(fakeClient([
      [LOCK_ASSET, [READY]], [COPY, [COPY_ROW]], [FIND, []],
      // The video's count: its today filter is the part before "AS today".
      ["SELECT COUNT(*) FILTER", (_params, _asked, sql) => [{ active: "0", today: String(countBy(sql.slice(0, sql.indexOf(" AS today")))), retry_ms: 1 }]],
      // The app's count: 47 jobs of other videos, and its WHERE, after its FROM.
      ["SELECT COUNT(*) AS today", (_params, _asked, sql) => [{ today: String(47 + countBy(sql.slice(sql.indexOf("FROM media_caption_jobs")))), retry_ms: 1 }]],
      [INSERT, [{ created_at: CREATED }]],
    ]));
    const result = await createCaptionJob(request());
    expect(result.kind === "created" ? result.job.attemptsToday : result).toBe(3);
  });

  it("stores the starter, or null for the status read", async () => {
    const client = world();
    const result = await createCaptionJob(request({ startedBy: 7 }));
    expect(callWith(client, INSERT).params[4]).toBe(7);
    expect(result.kind === "created" ? result.job.startedBy : null).toBe(7);
  });

  it.each([0, -1, 1.5, "7", undefined])("refuses the starter %p before connecting", async (startedBy) => {
    expect(isRefusalOf(await rejectionOf(() => createCaptionJob(request({ startedBy }))), "input.startedBy")).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("throws the database's error, rolling back, should a second active job ever break the one-active index", async () => {
    const failure = Object.assign(new Error("duplicate key value violates unique constraint \"media_caption_jobs_one_active_idx\""), { code: "23505" });
    const client = world({ insert: failure });
    expect(await rejectionOf(() => createCaptionJob(request()))).toBe(failure);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(statementsOf(client)).not.toContain("COMMIT");
  });

  it.each([0, null, "5"])("reads the database's wait strictly: a retry_ms of %p at a limit is a fault", async (retryMs) => {
    const client = world({ assetCounts: [{ active: "0", today: "3", retry_ms: retryMs }] });
    expect(isRefusalOf(await rejectionOf(() => createCaptionJob(request())), "retry_ms")).toBe(true);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
  });

  it.each<readonly [string, Partial<World>, string]>([
    ["the video's", { assetCounts: [] }, "active"],
    ["the app's", { appCounts: [] }, "today"],
  ])("reads a count that answers no row as damaged: %s", async (_label, changes, column) => {
    const client = world(changes);
    expect(isRefusalOf(await rejectionOf(() => createCaptionJob(request())), column)).toBe(true);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => createCaptionJob(request({ assetId: "x" })), "input.assetId"],
    ["no input", () => createCaptionJob(loose(null)), "input"],
    ["a pool without connect", () => createCaptionJob(request(), loose<TransactionPool>({})), "pool"],
  ])("refuses %s before connecting", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("uses the pool it is given", async () => {
    const client = fakeClient([[LOCK_ASSET, [READY]], [COPY, [COPY_ROW]], [ASSET_COUNTS, [OPEN]], [APP_COUNTS, [{ today: "0", retry_ms: 1 }]], [INSERT, [{ created_at: CREATED }]]]);
    const pool = { connect: jest.fn(async () => client) };
    expect((await createCaptionJob(request(), loose<TransactionPool>(pool))).kind).toBe("created");
    expect([pool.connect.mock.calls.length, poolConnect.mock.calls.length]).toEqual([1, 0]);
  });
});

// FB-LANGS C5 (design 3.3, decision 11): while translation is on, the transaction that inserts a video's first caption
// job row that starts a job inserts its caption languages' defaults too (English spoken, English and Spanish ticked,
// Spanish due), after every check and just before that row, with ON CONFLICT DO NOTHING. Its skipped row inserts none
// (RS-1, 12 Dec: approved Q3 default). A POST reads the video's job rows under the asset's lock only then, to tell a
// first job from Try again.
describe("createCaptionJob: English and Spanish ticked at a video's first job", () => {
  const DEFAULTS: readonly unknown[] = [ASSET, "en", '["en","es"]', '["es"]', false, null];
  const CHECKS: readonly string[] = [LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS, JOBS_LOCK, APP_COUNTS];

  it("the status read's first job writes the defaults in its transaction, after every check and just before its starting row", async () => {
    const client = world();
    expect((await createCaptionJob(request({ writeDefaults: true }))).kind).toBe("created");
    expect(statementsOf(client)).toEqual(["BEGIN", ...CHECKS, SETTINGS.insert, INSERT, "COMMIT"]);
    expect(callWith(client, SETTINGS.insert).params).toEqual(DEFAULTS);
  });

  // Changed on purpose (RS-1, 12 Dec, option (a): the approved Q3 default): this skipped row used to come with the
  // defaults, so a video whose English was there before translation was switched on, and which had no job row yet,
  // got Spanish translated by itself on its first read. The approved Q3 default and decision 11 start such a video
  // with only English ticked: the skipped row writes no settings row, the video reads English alone, and a tutor's
  // tick starts Spanish. The test above still pins the defaults beside a first job that starts.
  it("the status read's skipped row, left beside the tutor's own English, writes no defaults: its statements are translation off's", async () => {
    const client = world({ caption: [captionRow()] });
    expect(await createCaptionJob(request({ writeDefaults: true }))).toStrictEqual({ kind: "has_captions" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, ANY_JOB, COPY, FIND, SKIP_LOCK, SKIP, "COMMIT"]);
  });

  it("a POST that makes a video's first job writes them too, once it has read under the asset's lock that the video has no job row", async () => {
    const client = world();
    const result = await createCaptionJob(request({ startedBy: 7, writeDefaults: true }));
    expect(result.kind === "created" ? result.job.startedBy : result).toBe(7);
    expect(statementsOf(client)).toEqual(["BEGIN", ...CHECKS, SETTINGS.insert, INSERT, "COMMIT"]);
    expect(callWith(client, ANY_JOB).params).toEqual([ASSET]);
  });

  it("a later job never writes them: Try again beside the video's earlier rows", async () => {
    const client = world({ anyJob: [{ "?column?": 1 }], assetCounts: [{ active: "0", today: "1", retry_ms: 1 }] });
    expect((await createCaptionJob(request({ startedBy: 7, writeDefaults: true }))).kind).toBe("created");
    expect(statementsOf(client)).toEqual(["BEGIN", ...CHECKS, INSERT, "COMMIT"]);
  });

  it.each<readonly [string, World, Readonly<Record<string, unknown>>, readonly string[]]>([
    ["the status read's first job", {}, {}, ["BEGIN", ...CHECKS, INSERT, "COMMIT"]],
    ["its skipped row", { caption: [captionRow()] }, {}, ["BEGIN", LOCK_ASSET, ANY_JOB, COPY, FIND, SKIP_LOCK, SKIP, "COMMIT"]],
    ["a POST's first job, which reads no job row", {}, { startedBy: 7 }, ["BEGIN", LOCK_ASSET, COPY, FIND, ASSET_COUNTS, JOBS_LOCK, APP_COUNTS, INSERT, "COMMIT"]],
  ])("translation off never writes them: %s", async (_label, found, changes, statements) => {
    const client = world(found);
    await createCaptionJob(request(changes));
    expect(statementsOf(client)).toEqual(statements);
  });

  it.each<readonly [string, World, Readonly<Record<string, unknown>>, readonly string[]]>([
    ["not_ready", { asset: { status: "processing", deleted_at: null } }, {}, [LOCK_ASSET]],
    ["exists", { anyJob: [{ "?column?": 1 }] }, {}, [LOCK_ASSET, ANY_JOB]],
    ["no_copy", { copy: [] }, {}, [LOCK_ASSET, ANY_JOB, COPY]],
    ["a POST's has_captions", { caption: [captionRow()] }, { startedBy: 7 }, [LOCK_ASSET, ANY_JOB, COPY, FIND]],
    ["active", { assetCounts: [{ active: "1", today: "1", retry_ms: 1 }] }, {}, [LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS]],
    ["the video's limit", { assetCounts: [{ active: "0", today: "3", retry_ms: 9 }] }, {}, [LOCK_ASSET, ANY_JOB, COPY, FIND, ASSET_COUNTS]],
    ["the app's limit", { appCounts: [{ today: "50", retry_ms: 9 }] }, {}, CHECKS],
  ])("a refusal writes neither the job nor the defaults: %s", async (_label, found, changes, reads) => {
    const client = world(found);
    expect((await createCaptionJob(request({ writeDefaults: true, ...changes }))).kind).not.toBe("created");
    expect(statementsOf(client)).toEqual(["BEGIN", ...reads, "ROLLBACK"]);
  });

  it("keeps a row a settings change or a translation wrote first: the insert does nothing over it, and the job is still made", async () => {
    const client = world({ settings: [] });
    expect((await createCaptionJob(request({ writeDefaults: true }))).kind).toBe("created");
    expect(statementsOf(client)).toEqual(["BEGIN", ...CHECKS, SETTINGS.insert, INSERT, "COMMIT"]);
    expect(SETTINGS.insert).toContain("ON CONFLICT (asset_id) DO NOTHING");
  });

  it.each(["true", 1, null, undefined])("refuses %p for translation's switch before connecting", async (writeDefaults) => {
    expect(isRefusalOf(await rejectionOf(() => createCaptionJob(request({ writeDefaults }))), "input.writeDefaults")).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });
});

describe("latestCaptionJob", () => {
  it("latestCaptionJob reads the newest job with its flags", async () => {
    const pool = poolAnswers([[LATEST, [LATEST_ROW]]]);
    const job = await latestCaptionJob(ASSET);
    expect(job).toStrictEqual(LATEST_RECORD);
    expect(Object.isFrozen(job)).toBe(true);
    expect(pool.calls).toEqual([{ sql: LATEST, params: [ASSET] }]);
    poolAnswers([[LATEST, []]]);
    expect(await latestCaptionJob(ASSET)).toBeNull();
  });

  it("the newest job's flags are worked out by the database's clock", () => {
    expect(LATEST).toContain("ORDER BY j.created_at DESC, j.id DESC LIMIT 1");
    expect(LATEST).toContain("INTERVAL '15 seconds'");
    expect(LATEST).toContain(`INTERVAL '${CAPTION_JOB_START_LIMIT_MS / 1000} seconds'`);
    expect(LATEST).toContain(`INTERVAL '${CAPTION_JOB_TIMEOUT_MS / 1000} seconds'`);
    expect([CAPTION_JOB_START_LIMIT_MS / 1000, CAPTION_JOB_TIMEOUT_MS / 1000]).toEqual([600, 21600]);
    expect(LATEST).toContain("LEFT JOIN media_renders r ON r.id = j.render_id AND r.asset_id = j.asset_id");
    expect(LATEST).toContain("t.status <> 'skipped' AND t.created_at > NOW() - INTERVAL '24 hours'");
    expect(statusList(LATEST)).toEqual([...ACTIVE_CAPTION_JOB_STATUSES].sort());
  });

  it("uses the client it is given", async () => {
    const client = fakeClient([[LATEST, [LATEST_ROW]]]);
    expect((await latestCaptionJob(ASSET, client))?.id).toBe(JOB);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  // The whole record each time: 5.3b takes a null copy length as unknown, never as 0.
  it.each<readonly [string, Row, Partial<CaptionJobRecord>]>([
    ["a failed row with transcribe_failed", { status: "failed", error_code: "transcribe_failed", claimable: false },
      { status: "failed", errorCode: "transcribe_failed", claimable: false }],
    ["an unknown copy length", { copy_duration_ms: null }, { copyDurationMs: null }],
    ["no starter", { started_by: null }, { startedBy: null }],
    ["a skipped row", { status: "skipped", error_code: null, claimable: false, attempts_today: "0" }, { status: "skipped", claimable: false, attemptsToday: 0 }],
  ])("reads %s", async (_label, changes, read) => {
    poolAnswers([[LATEST, [{ ...LATEST_ROW, ...changes }]]]);
    expect(await latestCaptionJob(ASSET)).toStrictEqual({ ...LATEST_RECORD, ...read });
  });

  it.each<readonly [string, Row, string]>([
    ["an unknown status", { status: "running" }, "status"],
    ["a status named like an object's own property", { status: "constructor" }, "status"],
    ["an error code on a submitted row", { error_code: "timed_out" }, "error_code"],
    ["no error code on a failed row", { status: "failed", error_code: null }, "error_code"],
    ["AWS's code on a failed row", { status: "failed", error_code: "AccessDenied" }, "error_code"],
    ["an error code on a skipped row", { status: "skipped", error_code: "video_gone" }, "error_code"],
    ["claimable as text", { claimable: "true" }, "claimable"],
    ["starting_too_long missing", { starting_too_long: null }, "starting_too_long"],
    ["submitted_too_long as a number", { submitted_too_long: 0 }, "submitted_too_long"],
    ["a starter of 0", { started_by: 0 }, "started_by"],
    ["a negative count", { attempts_today: -1 }, "attempts_today"],
    ["a render id that isn't one", { render_id: "x" }, "render_id"],
    ["an asset id that isn't one", { asset_id: "x" }, "asset_id"],
    ["a job id that isn't one", { id: "x" }, "id"],
    ["a language that isn't one", { language: "EN" }, "language"],
    ["a creation time as text", { created_at: "2026-11-19" }, "created_at"],
    ["a copy length that isn't whole", { copy_duration_ms: 1.5 }, "copy_duration_ms"],
  ])("refuses a damaged row: %s", async (_label, changes, column) => {
    poolAnswers([[LATEST, [{ ...LATEST_ROW, ...changes }]]]);
    expect(isRefusalOf(await rejectionOf(() => latestCaptionJob(ASSET)), column)).toBe(true);
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["a bad asset id", () => latestCaptionJob("x"), "assetId"],
    ["a client without query", () => latestCaptionJob(ASSET, loose<QueryClient>({})), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("claimCaptionJob, markCaptionJobSubmitted and failCaptionJob", () => {
  it("claimCaptionJob wins only while no read holds the job", async () => {
    const pool = poolAnswers([[CLAIM, (_params, asked) => (asked === 0 ? [{ id: JOB }] : [])]]);
    expect(await claimCaptionJob(JOB)).toBe(true);
    expect(await claimCaptionJob(JOB)).toBe(false);
    expect(pool.calls).toEqual([{ sql: CLAIM, params: [JOB] }, { sql: CLAIM, params: [JOB] }]);
    expect(CLAIM).toContain("INTERVAL '15 seconds'");
    // Only a job that is still moving can be claimed: never a skipped or finished one.
    expect(statusList(CLAIM)).toEqual([...ACTIVE_CAPTION_JOB_STATUSES].sort());
  });

  it("markCaptionJobSubmitted moves only a starting job", async () => {
    const pool = poolAnswers([[MARK, []]]);
    await expect(markCaptionJobSubmitted(JOB)).resolves.toBeUndefined();
    expect(pool.calls).toEqual([{ sql: MARK, params: [JOB] }]);
    expect(MARK).toContain("WHERE id = $1 AND status = 'starting'");
  });

  it.each(CAPTION_JOB_ERRORS)("failCaptionJob stores %s and the end time, only on a job still moving", async (code) => {
    const pool = poolAnswers([[FAIL, []]]);
    await failCaptionJob(JOB, code);
    expect(pool.calls).toEqual([{ sql: FAIL, params: [JOB, code] }]);
    expect(statusList(FAIL)).toEqual([...ACTIVE_CAPTION_JOB_STATUSES].sort());
  });

  // The review's R5: a read that finds the job already ended by another read leaves the cleanup to
  // that read. The fake's rowCount is its rows' length, so one row stands for one row changed.
  it("failCaptionJob answers true when it failed the job, and false when the job had already moved on", async () => {
    poolAnswers([[FAIL, (_params, asked) => (asked === 0 ? [{}] : [])]]);
    expect(await failCaptionJob(JOB, "transcribe_failed")).toBe(true);
    expect(await failCaptionJob(JOB, "transcribe_failed")).toBe(false);
  });

  it.each(["", "AccessDenied", "timed out", TRANSCRIBE_ERROR_MESSAGE, undefined])("refuses the code %j before any statement", async (code) => {
    const error = await rejectionOf(() => failCaptionJob(JOB, loose<CaptionJobError>(code)));
    expect(isRefusalOf(error, "code")).toBe(true);
    expect((error as Error).message).not.toContain("arn:");
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, () => Promise<unknown>, string]>([
    ["claim, a bad job id", () => claimCaptionJob("x"), "jobId"],
    ["mark, a bad job id", () => markCaptionJobSubmitted(JOB.toUpperCase()), "jobId"],
    ["fail, a bad job id", () => failCaptionJob("x", "timed_out"), "jobId"],
    ["claim, a client without query", () => claimCaptionJob(JOB, loose<QueryClient>(null)), "client"],
    ["mark, a client without query", () => markCaptionJobSubmitted(JOB, loose<QueryClient>({})), "client"],
    ["fail, a client without query", () => failCaptionJob(JOB, "timed_out", loose<QueryClient>({})), "client"],
  ])("each refuses a bad job id before any statement: %s", async (_label, call, field) => {
    expect(isRefusalOf(await rejectionOf(call), field)).toBe(true);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("use the client they are given", async () => {
    const client = fakeClient([[CLAIM, [{ id: JOB }]]]);
    await claimCaptionJob(JOB, client);
    await markCaptionJobSubmitted(JOB, client);
    await failCaptionJob(JOB, "start_failed", client);
    expect(statementsOf(client)).toEqual([CLAIM, MARK, FAIL]);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

// The main session's ruling: when the tutor's own English is there as the video is checked, 5.3b
// records that no automatic job will start, under the asset's lock it holds.
describe("markCaptionsSkipped", () => {
  // Its own lock first (5.3a's security review), at once when the caller holds it, so a skipped row
  // is never written beside a starting row another transaction has not committed yet.
  it("locks the asset's row, then inserts one skipped row, only when the asset has no caption job row at all", async () => {
    const client = fakeClient([[SKIP_LOCK, [{ "?column?": 1 }]], [SKIP, [{ id: JOB }]]]);
    expect(await markCaptionsSkipped(loose<PoolClient>(client), ASSET, RENDER)).toBe("marked");
    expect(statementsOf(client)).toEqual([SKIP_LOCK, SKIP]);
    expect(callWith(client, SKIP_LOCK).params).toEqual([ASSET]);
    const params = callWith(client, SKIP).params;
    expect(isUuid(params[0])).toBe(true);
    expect(params.slice(1)).toEqual([ASSET, RENDER, "en"]);
    expect(SKIP).toContain("'skipped', NOW() WHERE NOT EXISTS (SELECT 1 FROM media_caption_jobs WHERE asset_id = $2)");
    expect(SKIP).not.toMatch(/started_by|error_code|checked_at/);
  });

  it("answers exists when the asset has any job row, and writes nothing", async () => {
    const client = fakeClient([[SKIP_LOCK, [{ "?column?": 1 }]], [SKIP, []]]);
    expect(await markCaptionsSkipped(loose<PoolClient>(client), ASSET, RENDER)).toBe("exists");
    expect(statementsOf(client)).toEqual([SKIP_LOCK, SKIP]);
  });

  // asset_id has no foreign key (5.3a's schema fix), so the lock is what refuses an asset that isn't there.
  it("throws for an asset with no row, and inserts nothing", async () => {
    const client = fakeClient([[SKIP_LOCK, []], [SKIP, [{ id: JOB }]]]);
    expect(isRefusalOf(await rejectionOf(() => markCaptionsSkipped(loose<PoolClient>(client), ASSET, RENDER)), "assetId")).toBe(true);
    expect(statementsOf(client)).toEqual([SKIP_LOCK]);
  });

  it.each<readonly [string, (client: FakeClient) => Promise<unknown>, string]>([
    ["a bad asset id", (client) => markCaptionsSkipped(loose<PoolClient>(client), "x", RENDER), "assetId"],
    ["a bad render id", (client) => markCaptionsSkipped(loose<PoolClient>(client), ASSET, "x"), "renderId"],
    ["a client without query", () => markCaptionsSkipped(loose<PoolClient>({}), ASSET, RENDER), "client"],
  ])("refuses %s before any statement", async (_label, call, field) => {
    const client = fakeClient([[SKIP, [{ id: JOB }]]]);
    expect(isRefusalOf(await rejectionOf(() => call(client)), field)).toBe(true);
    expect(statementsOf(client)).toEqual([]);
  });
});

describe("finishCaptionJob", () => {
  it("finishCaptionJob saves the caption and completes the job", async () => {
    const client = world();
    expect(await finishCaptionJob(finish())).toStrictEqual({ kind: "saved" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, LOCK_JOB, HELD, TRANSCRIBED, FINISH, "COMMIT"]);
    expect(callWith(client, LOCK_JOB).params).toEqual([JOB, ASSET]);
    expect(callWith(client, TRANSCRIBED).params).toEqual([ASSET, "en", "English", CAPTION_FILE, 2]);
    expect(callWith(client, FINISH).params).toEqual([JOB, "complete"]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it("finishCaptionJob never overwrites a language that has a file: it ends held", async () => {
    const client = world({ held: [{ language: "en", file_id: OLD_CAPTION_FILE }] });
    expect(await finishCaptionJob(finish())).toStrictEqual({ kind: "held" });
    expect(callWith(client, FINISH).params).toEqual([JOB, "held"]);
    expect(statementsOf(client).slice(-1)).toEqual(["COMMIT"]);
    expect(ran(client, TRANSCRIBED)).toBe(false);
  });

  it("held when the insert finds English taken meanwhile", async () => {
    const client = world({ transcribed: [] });
    expect(await finishCaptionJob(finish())).toStrictEqual({ kind: "held" });
    expect(callWith(client, FINISH).params).toEqual([JOB, "held"]);
  });

  it("too_many ends held too", async () => {
    const client = world({ held: heldRows(TEN_OTHERS) });
    expect(await finishCaptionJob(finish())).toStrictEqual({ kind: "too_many" });
    expect(callWith(client, FINISH).params).toEqual([JOB, "held"]);
  });

  it("no caption ends no_speech, with nothing read or written in media_captions", async () => {
    const client = world();
    expect(await finishCaptionJob(finish({ caption: null }))).toStrictEqual({ kind: "no_speech" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, LOCK_JOB, FINISH, "COMMIT"]);
    expect(callWith(client, FINISH).params).toEqual([JOB, "no_speech"]);
  });

  it.each(NOT_READY)("a video that is no longer ready fails the job as video_gone: %s", async (_label, asset) => {
    const client = world({ asset });
    expect(await finishCaptionJob(finish())).toStrictEqual({ kind: "not_ready" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, FAIL_GONE, "COMMIT"]);
    expect(callWith(client, FAIL_GONE).params).toEqual([JOB, "video_gone", ASSET]);
  });

  // The fail statement runs before any statement ties the job to the asset, so it names the asset
  // itself: a job id paired with another asset's id can't fail that other asset's job. The fake holds
  // JOB's row, owned by the asset each case gives, and answers any fail statement, scoped or not, as
  // the database would: the row changes only when the statement's own WHERE lets it.
  it.each<readonly [string, string, boolean]>([
    ["fails the job when it is the asset's own", ASSET, true],
    ["leaves another asset's job as it is when the ids don't belong together", OLD_ASSET, false],
  ])("a video that is gone: %s", async (_label, owner, expected) => {
    const failAny = "UPDATE media_caption_jobs SET status = 'failed'";
    let failed = false;
    const client = connectTo(fakeClient([
      [LOCK_ASSET, [{ status: "deleted", deleted_at: null }]],
      [failAny, (params, _asked, sql) => {
        const scope = /\basset_id = \$(\d+)/.exec(sql);
        failed = failed || (params[0] === JOB && (scope === null || params[Number(scope[1]) - 1] === owner));
        return [];
      }],
    ]));
    expect(await finishCaptionJob(finish())).toStrictEqual({ kind: "not_ready" });
    expect(failed).toBe(expected);
    expect(statusList(callWith(client, failAny).sql)).toEqual([...ACTIVE_CAPTION_JOB_STATUSES].sort());
  });

  it.each<readonly [string, readonly Row[]]>([
    ["starting", [{ status: "starting" }]],
    ["complete", [{ status: "complete" }]],
    ["held", [{ status: "held" }]],
    ["no_speech", [{ status: "no_speech" }]],
    ["failed", [{ status: "failed" }]],
    ["skipped", [{ status: "skipped" }]],
    ["no row", []],
  ])("a job that is no longer submitted is left as it is: moved, for %s", async (_label, lockJob) => {
    const client = world({ lockJob });
    expect(await finishCaptionJob(finish())).toStrictEqual({ kind: "moved" });
    expect(statementsOf(client)).toEqual(["BEGIN", LOCK_ASSET, LOCK_JOB, "ROLLBACK"]);
  });

  it.each<readonly [string, unknown, string]>([
    ["a bad job id", finish({ jobId: "x" }), "input.jobId"],
    ["a bad asset id", finish({ assetId: "x" }), "input.assetId"],
    ["a caption that isn't an object", finish({ caption: "x" }), "input.caption"],
    ["no caption field", finish({ caption: undefined }), "input.caption"],
    ["a bad file id", finish({ caption: { fileId: "x", cueCount: 2 } }), "caption.fileId"],
    ["no cues", finish({ caption: { fileId: CAPTION_FILE, cueCount: 0 } }), "caption.cueCount"],
    ["no input", null, "input"],
  ])("refuses %s before connecting", async (_label, input, field) => {
    expect(isRefusalOf(await rejectionOf(() => finishCaptionJob(loose(input))), field)).toBe(true);
    expect(poolConnect).not.toHaveBeenCalled();
  });

  it("a database error rolls back and is thrown", async () => {
    const failure = new Error("connection to db.internal:5432 refused");
    const client = world({ transcribed: failure });
    expect(await rejectionOf(() => finishCaptionJob(finish()))).toBe(failure);
    expect(statementsOf(client).slice(-1)).toEqual(["ROLLBACK"]);
    expect(statementsOf(client)).not.toContain("COMMIT");
  });
});

describe("the fixed values", () => {
  it("the fixed language, label, caps and time limits", () => {
    expect(AUTO_CAPTION_LANGUAGE).toBe("en");
    expect(AUTO_CAPTION_LABEL).toBe(languageName("en"));
    expect(AUTO_CAPTION_LABEL).toBe("English");
    expect(cleanCaptionLabel(AUTO_CAPTION_LABEL)).toBe(AUTO_CAPTION_LABEL);
    expect(isCaptionLanguage(AUTO_CAPTION_LANGUAGE)).toBe(true);
    expect([CAPTION_JOBS_PER_ASSET_PER_DAY, CAPTION_JOBS_PER_DAY]).toEqual([3, 50]);
    expect([CAPTION_JOB_START_LIMIT_MS, CAPTION_JOB_TIMEOUT_MS]).toEqual([600_000, 21_600_000]);
    expect([CAPTION_JOB_STATUSES, ACTIVE_CAPTION_JOB_STATUSES, CAPTION_JOB_ERRORS].map(Object.isFrozen)).toEqual([true, true, true]);
    expect(CAPTION_JOB_STATUSES).toHaveLength(7);
    // no_audio last (task 5.3b): the full-length copy's M4A was missing when the job was to start.
    expect(CAPTION_JOB_ERRORS).toEqual(["start_failed", "transcribe_failed", "output_unexpected", "output_refused", "timed_out", "video_gone", "no_audio"]);
    expect(ACTIVE_CAPTION_JOB_STATUSES.filter((status) => !CAPTION_JOB_STATUSES.includes(status))).toEqual([]);
  });

  // No AWS text may be read, stored or logged (the split's security shape): checked in the code
  // itself, comments left out.
  it.each(["caption-jobs.ts", "full-length-copy.ts"])("%s names no FailureReason or TranscriptFileUri and logs nothing", (name) => {
    const file = join(__dirname, "..", "..", "..", "src", "lib", "server", "media", name);
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { removeComments: true } }).outputText;
    expect(["FailureReason", "TranscriptFileUri", "console."].filter((text) => code.includes(text))).toEqual([]);
    expect(code).toContain("media_");
  });
});
