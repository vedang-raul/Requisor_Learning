// reconcileRender on a COMPLETE job (build 2.6a; plan task 2.6 and its "What 2.9 reads" contract;
// pre-flight C36 to C40, K4b, K6a and K6c). Ingest reads the render's outputs by the keys the job
// was built with, checks them as the play routes will, and completeRender then makes the asset
// ready with its render complete, in one transaction. An output over the length cap deletes the
// render's outputs and the original, then rejects the asset. If the asset already has a current
// render (E1g), only the outputs go, and the render fails as a job error. No request goes out
// while a transaction is open (P15). The real clients.ts runs with made-up credentials and a
// stand-in HTTP handler, so nothing can reach AWS (rule 16).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { MIB } from "@/lib/media/rules";
import type { MediaConfig } from "@/lib/media/types";
import type { LiveMedia } from "@/lib/server/media/lesson-media";
import { servedPosterKey } from "@/lib/server/media/playback-links";
import { reconcileRender, type ReconcilePool } from "@/lib/server/media/reconcile";
import { RENDER_ERROR_MESSAGES } from "@/lib/server/media/repository";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { loose } from "./fixtures/errors";
import { OTHER_RENDER_ID, masterPlaylist, readPlaylist, variant } from "./fixtures/hls-playlists";
import { MEDIA_PLAYLISTS, captureConsole, currentSettings, useRouteEnvironment } from "./fixtures/playback";
import {
  ACCESS_DENIED, ACCOUNT, ASSET_ID, DELETED, DELETE_ORIGINAL, DELETE_OUTPUTS, FOUND, FRAMES, GET_JOB, INGEST_READS, JOB_ID,
  LIST_RENDER, MASTER_KEY, NOT_FOUND, NO_SUCH_KEY, POSTER_KEY, POSTER_PREFIX, RENDER_ID, RENDER_PREFIX, RENDITIONS, SQL, assetRow,
  completeJob, deleteReply, getJobReply, listReply, outputReplies, paramsOf, readOf, requestsInTransactions, setUp, steps, target,
  textReply, type ClientOptionsHolder, type DbSetup,
} from "./fixtures/reconcile";
import { fold, poolConnect, poolQuery, resetPool, type Row } from "./fixtures/repository";
import { isolateAwsEnvironment, s3ErrorReply, type CannedResponse } from "./fixtures/s3";
import { restoreSettingsVariables } from "./fixtures/settings";

const mockClientOptions: ClientOptionsHolder = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, loose(mockClientOptions.current))) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, loose(mockClientOptions.current))),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();

beforeEach(resetPool);
afterEach(() => jest.restoreAllMocks());

const ROUTE = "lesson_status";
const BEFORE_INGEST = [SQL.markChecked, SQL.limit, GET_JOB];
const ATTACH_STEPS = [
  "BEGIN", SQL.findRow, SQL.lockCourse, SQL.lockRow, SQL.lockAsset, SQL.goLiveAsset, SQL.completeRender, SQL.checks, SQL.ownerRow,
  SQL.lessonCourse, SQL.attach, SQL.audit, SQL.transcript, "COMMIT",
];
const FAIL_STEPS = ["BEGIN", SQL.lock, SQL.moveRender, SQL.moveAsset, "COMMIT"];
const renditionKey = (name: string): string => `${RENDER_PREFIX}hls/${name}`;
const RENDITION_READS = RENDITIONS.map((name) => readOf(renditionKey(name)));
const OUTPUT_KEYS = [MASTER_KEY, ...RENDITIONS.map(renditionKey), ...FRAMES, `${RENDER_PREFIX}audio/audio.m4a`];
const NOT_UTF8 = Uint8Array.from([0x23, 0x45, 0x58, 0xff, 0x0a]);
// 1 MiB and one byte, as a ranged read of a longer object answers; delivery.ts refuses it unread.
const TOO_LARGE: CannedResponse = {
  status: 206, headers: { "content-length": String(MIB + 1), "content-range": `bytes 0-${MIB}/${2 * MIB}` }, body: "#EXTM3U\n",
};
const OVER_CAP = 1_800_501; // the test cap is 1800 seconds; more than 500 ms over it
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const masterText = (): CannedResponse => textReply(readPlaylist("master.m3u8"));
const renditionText = (index: number): CannedResponse => textReply(readPlaylist(RENDITIONS[index]));
const completeParams = (run: ReturnType<typeof setUp>): readonly unknown[] => paramsOf(run, SQL.completeRender) ?? [];

describe("reconcileRender: a COMPLETE job makes the render's asset ready", () => {
  it("reads the outputs after GetJob, then attaches the pending video in one transaction with no request inside it", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, ...INGEST_READS, ...ATTACH_STEPS]);
    expect(requestsInTransactions(run)).toEqual([]);
    expect(output.lines()).toEqual([]);
  });

  it("sends every S3 read through s3Sender, which names the buckets' owner", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()]);
    await reconcileRender(target());
    const reads = run.requests.filter((request) => !request.hostname.startsWith("mediaconvert."));
    expect(reads.map((request) => request.headers["x-amz-expected-bucket-owner"])).toEqual(INGEST_READS.map(() => ACCOUNT));
  });

  it("makes an asset no lesson names ready and leaves it unlinked, as for an upload replaced meanwhile", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], { lessonRow: null });
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([
      ...BEFORE_INGEST, ...INGEST_READS, "BEGIN", SQL.findRow, SQL.lockAsset, SQL.goLiveAsset, SQL.completeRender, "COMMIT",
    ]);
  });

  it("stores what 2.9 reads: the master, and each rendition's playlist by its bare name in the master's order, never master.m3u8", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()]);
    await reconcileRender(target());
    const [renderId, assetId, master, playlists, renditions, durationMs] = completeParams(run);
    expect([renderId, assetId, master, durationMs]).toEqual([RENDER_ID, ASSET_ID, readPlaylist("master.m3u8"), 180_041]);
    expect(JSON.parse(String(playlists))).toEqual(MEDIA_PLAYLISTS);
    expect(Object.keys(JSON.parse(String(playlists)))).not.toContain("master.m3u8");
    expect(JSON.parse(String(renditions))).toEqual([...RENDITIONS]);
  });

  it("stores the second frame as the poster, a key the poster route serves", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()]);
    await reconcileRender(target());
    const posterKey = completeParams(run)[6];
    expect(posterKey).toBe(POSTER_KEY);
    expect(servedPosterKey(currentSettings().media, loose<LiveMedia>({ assetId: ASSET_ID, renderId: RENDER_ID, posterKey }))).toBe(POSTER_KEY);
  });

  it("makes the asset ready only with its render complete: when another call completed the render, both roll back", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], { renderMoves: false });
    expect(await reconcileRender(target())).toEqual({ changed: false });
    expect(steps(run).slice(-4)).toEqual([SQL.lockAsset, SQL.goLiveAsset, SQL.completeRender, "ROLLBACK"]);
  });
});

describe("reconcileRender: what ingest lets through with a log line", () => {
  it("goes ahead when GetJob gives no output length, and logs that the cap could not be checked", async () => {
    const run = setUp(mockClientOptions, [getJobReply("COMPLETE"), ...outputReplies()]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(completeParams(run)[5]).toBeNull();
    expect(logged()).toEqual([{ event: "media_duration_unknown", route: ROUTE }]);
  });

  it("stores no poster when the job wrote no frames, and logs it", async () => {
    const replies = [masterText(), ...RENDITIONS.map((_, index) => renditionText(index)), listReply(POSTER_PREFIX, []), FOUND];
    const run = setUp(mockClientOptions, [completeJob(), ...replies]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(completeParams(run)[6]).toBeNull();
    expect(logged()).toEqual([{ event: "media_poster_missing", route: ROUTE }]);
  });

  it("goes live without the audio extract, and logs it", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies().slice(0, -1), NOT_FOUND]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, ...INGEST_READS, ...ATTACH_STEPS]);
    expect(logged()).toEqual([{ event: "media_audio_missing", route: ROUTE }]);
  });
});

describe("reconcileRender: outputs that fail ingest's checks fail the render and its asset (C38)", () => {
  const otherKeys = (text: string): string => text.split(RENDER_ID).join(OTHER_RENDER_ID);
  const many = masterPlaylist(...Array.from({ length: 33 }, (_, index) => variant(`master_${index}.m3u8`)).flat());

  it.each<readonly [string, readonly CannedResponse[], readonly string[], string, string]>([
    ["a master the job never wrote", [NO_SUCH_KEY], [readOf(MASTER_KEY)], "master", "missing"],
    ["a master over 1 MiB", [TOO_LARGE], [readOf(MASTER_KEY)], "master", "too_large"],
    // S3 answers a ranged GET of a 0-byte object with 416 InvalidRange.
    ["a master that is an empty object", [s3ErrorReply(416, "InvalidRange")], [readOf(MASTER_KEY)], "master", "empty"],
    ["a master that isn't UTF-8", [textReply(NOT_UTF8)], [readOf(MASTER_KEY)], "master", "not_utf8"],
    ["a master that names no playlist", [textReply(masterPlaylist())], [readOf(MASTER_KEY)], "master", "bad_structure"],
    ["a master that names 33 playlists", [textReply(many)], [readOf(MASTER_KEY)], "master", "rendition_count"],
    ["a master that names master.m3u8", [textReply(masterPlaylist(...variant("master.m3u8")))], [readOf(MASTER_KEY)], "master", "names_master"],
    ["a rendition the job never wrote", [masterText(), renditionText(0), NO_SUCH_KEY], [readOf(MASTER_KEY), ...RENDITION_READS.slice(0, 2)], "rendition", "missing"],
    ["a rendition that isn't UTF-8", [masterText(), textReply(NOT_UTF8)], [readOf(MASTER_KEY), RENDITION_READS[0]], "rendition", "not_utf8"],
    [
      "a rendition keyed for another render", [masterText(), textReply(otherKeys(readPlaylist(RENDITIONS[0])))],
      [readOf(MASTER_KEY), RENDITION_READS[0]], "rendition", "key_uri",
    ],
  ])("%s: ingest_check_failed, logged by step and reason", async (_label, replies, reads, step, reason) => {
    const run = setUp(mockClientOptions, [completeJob(), ...replies]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, ...reads, ...FAIL_STEPS]);
    expect(paramsOf(run, SQL.moveRender)).toEqual(
      [RENDER_ID, "error", "ingest_check_failed", RENDER_ERROR_MESSAGES.ingest_check_failed, ["submitted"]],
    );
    expect(paramsOf(run, SQL.moveAsset)).toEqual([ASSET_ID, "failed", ["processing"]]);
    expect(logged()).toEqual([{ event: "media_ingest_check_failed", route: ROUTE, step, reason }]);
  });
});

describe("reconcileRender: any other S3 error during ingest leaves the render submitted (C38, C39)", () => {
  const noLength: CannedResponse = { status: 206, headers: { "content-range": "bytes 0-9/10" }, body: "#EXTM3U\n#X" };
  const throughPosters = [masterText(), ...RENDITIONS.map((_, index) => renditionText(index))];

  it.each<readonly [string, readonly CannedResponse[], readonly string[], string]>([
    ["S3 refuses the master's read", [ACCESS_DENIED], [readOf(MASTER_KEY)], "AccessDenied"],
    ["a ranged read answers with no length", [noLength], [readOf(MASTER_KEY)], "S3ReplyError"],
    ["S3 refuses the poster listing", [...throughPosters, ACCESS_DENIED], INGEST_READS.slice(0, -1), "AccessDenied"],
    ["S3 refuses the audio check", [...throughPosters, listReply(POSTER_PREFIX, FRAMES), ACCESS_DENIED], INGEST_READS, "AccessDenied"],
  ])("%s: logged by the error's name, and nothing changes", async (_label, replies, reads, name) => {
    const run = setUp(mockClientOptions, [completeJob(), ...replies]);
    expect(await reconcileRender(target())).toEqual({ changed: false });
    expect(steps(run)).toEqual([...BEFORE_INGEST, ...reads]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: ROUTE, step: "ingest", error: name }]);
  });
});

describe("reconcileRender: an output over the length cap (K6a, K4b)", () => {
  const listed = (): CannedResponse => listReply(RENDER_PREFIX, OUTPUT_KEYS);

  it("deletes the render's outputs, then the original, then rejects the asset and fails the render, with no request in the transaction", async () => {
    const run = setUp(mockClientOptions, [completeJob(OVER_CAP), listed(), deleteReply(), DELETED]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset, LIST_RENDER, DELETE_OUTPUTS, DELETE_ORIGINAL, ...FAIL_STEPS]);
    expect(paramsOf(run, SQL.getAsset)).toEqual([ASSET_ID]);
    expect(paramsOf(run, SQL.moveRender)).toEqual(
      [RENDER_ID, "error", "duration_over_cap", RENDER_ERROR_MESSAGES.duration_over_cap, ["submitted"]],
    );
    expect(paramsOf(run, SQL.moveAsset)).toEqual([ASSET_ID, "rejected", ["processing"]]);
    expect(OUTPUT_KEYS.every((key) => run.requests[2].body?.includes(`<Key>${key}</Key>`))).toBe(true);
    expect(requestsInTransactions(run)).toEqual([]);
    expect(output.lines()).toEqual([]);
  });

  it("lets an output 500 ms over the cap through, inside the clip's margin", async () => {
    const run = setUp(mockClientOptions, [completeJob(1_800_500), ...outputReplies()]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, ...INGEST_READS, ...ATTACH_STEPS]);
  });

  it("deletes only the original when the render wrote nothing", async () => {
    const run = setUp(mockClientOptions, [completeJob(OVER_CAP), listReply(RENDER_PREFIX, []), DELETED]);
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset, LIST_RENDER, DELETE_ORIGINAL, ...FAIL_STEPS]);
  });

  it.each<readonly [string, readonly CannedResponse[], readonly string[], string, string]>([
    ["S3 refuses the listing", [ACCESS_DENIED], [LIST_RENDER], "delete_outputs", "AccessDenied"],
    ["DeleteObjects leaves a key", [listReply(RENDER_PREFIX, OUTPUT_KEYS), deleteReply([MASTER_KEY])], [LIST_RENDER, DELETE_OUTPUTS], "delete_outputs", "RenderDeleteError"],
    [
      "S3 refuses the original's delete", [listReply(RENDER_PREFIX, OUTPUT_KEYS), deleteReply(), ACCESS_DENIED],
      [LIST_RENDER, DELETE_OUTPUTS, DELETE_ORIGINAL], "delete_original", "AccessDenied",
    ],
  ])("changes nothing when %s, so a later read deletes again; the original goes only after the outputs", async (_label, replies, sent, step, name) => {
    const run = setUp(mockClientOptions, [completeJob(OVER_CAP), ...replies]);
    expect(await reconcileRender(target())).toEqual({ changed: false });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset, ...sent]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: ROUTE, step, error: name }]);
  });

  it("changes nothing when the render moved on before it could be rejected", async () => {
    const run = setUp(mockClientOptions, [completeJob(OVER_CAP), listed(), deleteReply(), DELETED], { renderMoves: false });
    expect(await reconcileRender(target())).toEqual({ changed: false });
    expect(steps(run).slice(-2)).toEqual([SQL.moveRender, "ROLLBACK"]);
  });
});

describe("reconcileRender: an output over the cap of an asset that already has a current render (E1g)", () => {
  const LIVE = assetRow({ status: "ready", current_render_id: OTHER_RENDER_ID, duration_ms: 754_000 });
  // Today's whole path, the original's delete included, so the exact steps show what is skipped.
  const overCapReplies = (): readonly CannedResponse[] => [completeJob(OVER_CAP), listReply(RENDER_PREFIX, OUTPUT_KEYS), deleteReply(), DELETED];

  it.each<readonly [string, Row]>([
    ["an edit render of a live video (E1)", LIVE],
    [
      "a render of an asset that was live and is processing again (an admin's release, state.ts:60)",
      assetRow({ current_render_id: OTHER_RENDER_ID }),
    ],
  ])("%s: deletes only that render's outputs and fails it as a job error, keeping the original", async (_label, asset) => {
    const run = setUp(mockClientOptions, overCapReplies(), { asset });
    expect(await reconcileRender(target())).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset, LIST_RENDER, DELETE_OUTPUTS, ...FAIL_STEPS]);
    expect(paramsOf(run, SQL.getAsset)).toEqual([ASSET_ID]);
    expect(paramsOf(run, SQL.moveRender)).toEqual(
      [RENDER_ID, "error", "duration_over_cap", RENDER_ERROR_MESSAGES.duration_over_cap, ["submitted"]],
    );
    // The job-error edge, which a ready asset can't match; never the rejection.
    expect(paramsOf(run, SQL.moveAsset)).toEqual([ASSET_ID, "failed", ["processing"]]);
    expect(requestsInTransactions(run)).toEqual([]);
    expect(output.lines()).toEqual([]);
  });

  it("changes nothing and deletes nothing when the asset has no row", async () => {
    const run = setUp(mockClientOptions, overCapReplies(), { asset: null });
    expect(await reconcileRender(target())).toEqual({ changed: false });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset]);
    expect(run.requests.map((request) => request.hostname)).toEqual(["mediaconvert.us-east-2.amazonaws.com"]);
    expect(output.lines()).toEqual([]);
  });

  it("changes nothing and deletes nothing when the render in hand went live meanwhile", async () => {
    // Another check's completeRender won the race. Two checks that judged this job's length differently
    // get here: caps that differ between instances, or a null length let through (reconcile.ts:180),
    // then an over-cap length once the first check's claim ran out.
    const wentLive = assetRow({ status: "ready", current_render_id: RENDER_ID });
    const run = setUp(mockClientOptions, overCapReplies(), { asset: wentLive, renderMoves: false });
    expect(await reconcileRender(target())).toEqual({ changed: false });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset]);
    expect(run.requests.map((request) => request.hostname)).toEqual(["mediaconvert.us-east-2.amazonaws.com"]);
    expect(output.lines()).toEqual([]);
  });

  it.each<readonly [string, DbSetup, string | ErrorConstructor]>([
    ["the asset's read fails", { answers: [[SQL.getAsset, new Error("Connection terminated unexpectedly")]] }, "Connection terminated unexpectedly"],
    ["the asset's row is malformed", { asset: assetRow({ current_render_id: "not-a-uuid" }) }, TypeError],
  ])("throws when %s, with nothing deleted: a read that fails never counts as no current render", async (_label, setup, thrown) => {
    const run = setUp(mockClientOptions, overCapReplies(), setup);
    await expect(reconcileRender(target())).rejects.toThrow(thrown);
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset]);
    expect(run.requests.map((request) => request.hostname)).toEqual(["mediaconvert.us-east-2.amazonaws.com"]);
    expect(output.lines()).toEqual([]);
  });

  it.each<readonly [string, readonly CannedResponse[], readonly string[], string]>([
    ["S3 refuses the listing", [ACCESS_DENIED], [LIST_RENDER], "AccessDenied"],
    ["DeleteObjects leaves a key", [listReply(RENDER_PREFIX, OUTPUT_KEYS), deleteReply([MASTER_KEY])], [LIST_RENDER, DELETE_OUTPUTS], "RenderDeleteError"],
  ])("an asset with a current render: changes nothing when %s, and never reaches the original or the render (K4b)", async (_label, replies, sent, error) => {
    const run = setUp(mockClientOptions, [completeJob(OVER_CAP), ...replies], { asset: LIVE });
    expect(await reconcileRender(target())).toEqual({ changed: false });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset, ...sent]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: ROUTE, step: "delete_outputs", error }]);
  });

  it("runs its claim, the asset's read and the render's failure on the pool it is given; only the GetJob limiter keeps the shared one", async () => {
    const run = setUp(mockClientOptions, overCapReplies(), { asset: LIVE });
    const pool = { query: jest.fn((sql: string, params?: readonly unknown[]) => poolQuery(sql, params)), connect: jest.fn(() => poolConnect()) };
    expect(await reconcileRender(target(), loose<ReconcilePool>(pool))).toEqual({ changed: true });
    expect(steps(run)).toEqual([...BEFORE_INGEST, SQL.getAsset, LIST_RENDER, DELETE_OUTPUTS, ...FAIL_STEPS]);
    const keyOf = (sql: string): string | undefined => Object.values(SQL).find((key) => fold(sql).includes(key));
    expect(pool.query.mock.calls.map(([sql]) => keyOf(sql))).toEqual([SQL.markChecked, SQL.getAsset]);
    expect(pool.connect).toHaveBeenCalledTimes(1);
  });

  it("completes on, and fails a first version over the cap on, the pool it is given", async () => {
    const keyOf = (sql: string): string | undefined => Object.values(SQL).find((key) => fold(sql).includes(key));
    const flows: ReadonlyArray<readonly [string, readonly CannedResponse[], DbSetup, readonly string[]]> = [
      // An asset no lesson names, so completeRender's transaction is all there is after ingest.
      ["a COMPLETE job under the cap", [completeJob(), ...outputReplies()], { lessonRow: null }, [SQL.markChecked]],
      ["a first version over the cap", [completeJob(OVER_CAP), listReply(RENDER_PREFIX, OUTPUT_KEYS), deleteReply(), DELETED], {}, [SQL.markChecked, SQL.getAsset]],
    ];
    for (const [label, replies, db, onPool] of flows) {
      resetPool();
      resetMediaSettingsForTests(); // new settings, so clients.ts builds clients on this flow's handler
      setUp(mockClientOptions, replies, db);
      const pool = { query: jest.fn((sql: string, params?: readonly unknown[]) => poolQuery(sql, params)), connect: jest.fn(() => poolConnect()) };
      expect([label, await reconcileRender(target(), loose<ReconcilePool>(pool))]).toEqual([label, { changed: true }]);
      expect([label, pool.query.mock.calls.map(([sql]) => keyOf(sql))]).toEqual([label, onPool]);
      // The transaction, completeRender's or failRender's, on the pool given: dropping it takes the shared pool's connect.
      expect([label, pool.connect.mock.calls.length, poolConnect.mock.calls.length]).toEqual([label, 1, 1]);
      // The GetJob limiter keeps the shared pool whatever pool is passed (reconcile.ts:60-62).
      expect([label, poolQuery.mock.calls.map(([sql]) => keyOf(String(sql)))]).toEqual([label, [...onPool.slice(0, 1), SQL.limit, ...onPool.slice(1)]]);
    }
  });
});

describe("reconcileRender's log lines", () => {
  it("hold the route, the event and codes, and never an id, a key, the job, an ARN, the account or a bucket", async () => {
    const flows: readonly (readonly CannedResponse[])[] = [
      [getJobReply("ERROR", { errorCode: 1040, errorMessage: `s3://test-originals/${MASTER_KEY} arn:aws:iam::${ACCOUNT}:role/x` })],
      [getJobReply("COMPLETE"), masterText(), renditionText(0), NO_SUCH_KEY],
      [completeJob(), ACCESS_DENIED],
      [completeJob(OVER_CAP), listReply(RENDER_PREFIX, OUTPUT_KEYS), deleteReply([MASTER_KEY])],
      [getJobReply("COMPLETE"), ...outputReplies().slice(0, -2), listReply(POSTER_PREFIX, []), NOT_FOUND],
    ];
    for (const replies of flows) {
      resetMediaSettingsForTests(); // new settings, so clients.ts builds clients on this flow's handler
      setUp(mockClientOptions, replies);
      await reconcileRender(target());
    }
    const lines = output.lines();
    const entries = lines.map((line) => JSON.parse(line) as { readonly event?: unknown; readonly route?: unknown });
    // captureConsole groups the lines by level: the errors, then the warnings.
    expect(entries.map((entry) => entry.event)).toEqual([
      "media_job_error", "media_ingest_check_failed", "media_aws_failed", "media_aws_failed",
      "media_duration_unknown", "media_duration_unknown", "media_poster_missing", "media_audio_missing",
    ]);
    expect(entries.every((entry) => entry.route === ROUTE)).toBe(true);
    const leaks = [ASSET_ID, RENDER_ID, JOB_ID, ACCOUNT, "arn:", "s3://", "test-originals", "test-delivery", "dev-test/", ".m3u8"];
    expect(leaks.filter((leak) => lines.join("\n").includes(leak))).toEqual([]);
  });
});
