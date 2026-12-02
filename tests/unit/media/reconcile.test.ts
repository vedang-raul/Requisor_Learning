// reconcileRender (build 2.6a; plan task 2.6; pre-flight C36 to C40, K4d and K6d): the render
// reconcile that the lesson status read runs. This file covers which renders it checks, the queued
// timeout, the single-flight claim, the global GetJob limiter, GetJob's answers other than COMPLETE
// and what it refuses; reconcile-ingest.test.ts covers COMPLETE. The real clients.ts runs with
// made-up credentials and a stand-in HTTP handler, so nothing can reach AWS (rule 16).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { ASSET_TRANSITIONS, RENDER_TRANSITIONS, type AssetTrigger, type JobEventKind } from "@/lib/media/state";
import type { MediaConfig } from "@/lib/media/types";
import { reconcileRender, type ReconcilePool, type ReconcileTarget } from "@/lib/server/media/reconcile";
import { RENDER_ERROR_MESSAGES, type RenderErrorCode } from "@/lib/server/media/repository";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { isRefusalOf, loose } from "./fixtures/errors";
import { captureConsole, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET_ID, GET_JOB, JOB_ID, MC_REFUSED, RENDER_ID, SQL, getJobReply, paramsOf, requestsInTransactions, setUp, steps, target,
  type ClientOptionsHolder,
} from "./fixtures/reconcile";
import { OLD_ASSET, OTHER_RENDER, fakeClient, poolConnect, poolQuery, rejectionOf, resetPool, statementsOf } from "./fixtures/repository";
import { isolateAwsEnvironment, type CannedResponse } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";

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
const FAIL_STEPS = ["BEGIN", SQL.lock, SQL.moveRender, SQL.moveAsset, "COMMIT"];
const reconcile = (render: ReconcileTarget = target()) => reconcileRender(render);
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const renderMove = (event: JobEventKind, code: RenderErrorCode): readonly unknown[] =>
  [RENDER_ID, RENDER_TRANSITIONS[event].to, code, RENDER_ERROR_MESSAGES[code], [...RENDER_TRANSITIONS[event].from]];
const assetMove = (trigger: AssetTrigger): readonly unknown[] =>
  [ASSET_ID, ASSET_TRANSITIONS[trigger].to, [...ASSET_TRANSITIONS[trigger].from]];

describe("reconcileRender: the renders it leaves alone", () => {
  it.each<readonly [string, Partial<Record<keyof ReconcileTarget, unknown>>]>([
    ["a queued render inside its 10 minutes", { status: "queued", jobId: null, claimable: false }],
    ["a submitted render checked in the last 15 seconds", { claimable: false }],
    ["a complete render", { status: "complete", queuedTooLong: true }],
    ["a render in error", { status: "error", queuedTooLong: true }],
    ["a canceled render", { status: "canceled", queuedTooLong: true }],
  ])("changes nothing, runs no statement and sends nothing for %s", async (_label, changes) => {
    const run = setUp(mockClientOptions, [getJobReply("COMPLETE")]);
    expect(await reconcile(target(changes))).toEqual({ changed: false });
    expect([run.timeline, output.lines()]).toEqual([[], []]);
  });
});

describe("reconcileRender: the queued timeout", () => {
  const stuck = target({ status: "queued", jobId: null, claimable: false, queuedTooLong: true });

  it("fails a render left queued with no job id for 10 minutes, and its asset, under the render's claim", async () => {
    const run = setUp(mockClientOptions, []);
    expect(await reconcile(stuck)).toEqual({ changed: true });
    expect(steps(run)).toEqual([SQL.markChecked, ...FAIL_STEPS]);
    expect(paramsOf(run, SQL.markChecked)).toEqual([RENDER_ID]);
    expect(paramsOf(run, SQL.moveRender)).toEqual(renderMove("create_job_refused_or_no_id", "queued_timeout"));
    expect(paramsOf(run, SQL.moveAsset)).toEqual(assetMove("job_error_or_canceled"));
    expect(run.client.release).toHaveBeenCalledTimes(1);
    expect([run.requests, output.lines()]).toEqual([[], []]);
  });

  it("changes nothing while another instance holds the render's claim", async () => {
    const run = setUp(mockClientOptions, [], { claims: [false] });
    expect(await reconcile(stuck)).toEqual({ changed: false });
    expect(steps(run)).toEqual([SQL.markChecked]);
  });

  it("K4d: adopts no job id, and leaves a render that left queued meanwhile as it is", async () => {
    const run = setUp(mockClientOptions, [], { renderMoves: false });
    expect(await reconcile(stuck)).toEqual({ changed: false });
    expect(steps(run)).toEqual([SQL.markChecked, "BEGIN", SQL.lock, SQL.moveRender, "ROLLBACK"]);
    expect(run.requests).toEqual([]);
  });

  it("runs its claim and its transaction on the pool it is given", async () => {
    setUp(mockClientOptions, []);
    const own = fakeClient([
      [SQL.markChecked, [{ id: RENDER_ID }]], [SQL.lock, [{ id: ASSET_ID }]], [SQL.moveRender, [{ id: RENDER_ID }]], [SQL.moveAsset, [{ id: ASSET_ID }]],
    ]);
    const pool = loose<ReconcilePool>({ query: own.query, connect: jest.fn().mockResolvedValue(own) });
    expect(await reconcileRender(stuck, pool)).toEqual({ changed: true });
    expect(statementsOf(own).map((sql) => [SQL.markChecked, SQL.lock, SQL.moveRender, SQL.moveAsset].find((key) => sql.includes(key)) ?? sql))
      .toEqual([SQL.markChecked, ...FAIL_STEPS]);
    expect([poolQuery.mock.calls, poolConnect.mock.calls]).toEqual([[], []]);
  });
});

describe("reconcileRender: GetJob for a submitted render", () => {
  it.each(["SUBMITTED", "PROGRESSING"])("claims the render, takes a turn of the global limiter, asks about its own job, and on %s changes nothing", async (status) => {
    const run = setUp(mockClientOptions, [getJobReply(status)]);
    expect(await reconcile()).toEqual({ changed: false });
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, GET_JOB]);
    expect(paramsOf(run, SQL.markChecked)).toEqual([RENDER_ID]);
    expect(paramsOf(run, SQL.limit)).toEqual(["media:getjob", expect.stringMatching(/^[0-9a-f]{64}$/), 2, 1000]);
    expect(run.requests.map((request) => request.hostname)).toEqual(["mediaconvert.us-east-2.amazonaws.com"]);
    expect(output.lines()).toEqual([]);
  });

  it("two quick reads call GetJob once: the second finds the claim taken", async () => {
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")], { claims: [true, false] });
    expect([await reconcile(), await reconcile()]).toEqual([{ changed: false }, { changed: false }]);
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, GET_JOB, SQL.markChecked]);
  });

  it("sends no GetJob while the limiter finds GetJob over 2 a second", async () => {
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")], { limited: true });
    expect(await reconcile()).toEqual({ changed: false });
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, SQL.retry]);
    expect(run.requests).toEqual([]);
  });

  it("counts every render's GetJob under one key, since MediaConvert's rate is the account's", async () => {
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING"), getJobReply("PROGRESSING")], { claims: [true, true] });
    await reconcile();
    await reconcile(target({ assetId: OLD_ASSET, renderId: OTHER_RENDER, sourceKey: `dev-test/assets/${OLD_ASSET}/source.webm` }));
    const turns = run.client.calls.filter((call) => call.sql.includes(SQL.limit)).map((call) => call.params);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toEqual(turns[0]);
  });

  it("K4d: a GetJob reply about another job changes nothing, and nothing adopts a job id", async () => {
    const other: CannedResponse = { ...getJobReply("COMPLETE"), body: JSON.stringify({ job: { id: "1671476818694-other1", status: "COMPLETE" } }) };
    const run = setUp(mockClientOptions, [other]);
    expect(await reconcile()).toEqual({ changed: false });
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, GET_JOB]);
    expect(steps(run)).not.toContain(SQL.markSubmitted);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: ROUTE, step: "get_job", error: "MediaConvertReplyError" }]);
  });

  it.each<readonly [string, CannedResponse, string]>([
    ["refuses the call", MC_REFUSED, "BadRequestException"],
    ["answers with a status it doesn't know", getJobReply("PAUSED"), "MediaConvertReplyError"],
  ])("logs the error's name alone and changes nothing when MediaConvert %s", async (_label, reply, name) => {
    const run = setUp(mockClientOptions, [reply]);
    expect(await reconcile()).toEqual({ changed: false });
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, GET_JOB]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: ROUTE, step: "get_job", error: name }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`arn:|111122223333|${ASSET_ID}|${RENDER_ID}|${JOB_ID}`));
  });

  it("throws a fault below the SDK on, rather than logging it as AWS failing", async () => {
    const run = setUp(mockClientOptions, [new TypeError("a fault in the handler")]);
    expect(await rejectionOf(() => reconcile())).toBeInstanceOf(TypeError);
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, GET_JOB]);
    expect(output.lines()).toEqual([]);
  });
});

describe("reconcileRender: a job that ended in ERROR or CANCELED (K6d)", () => {
  const LEAK = "Failed to read s3://test-originals/dev-test/assets/source.mp4 as arn:aws:iam::111122223333:role/test-mediaconvert";

  it("fails the render and its asset on ERROR, after GetJob, and logs the error code's number alone", async () => {
    const run = setUp(mockClientOptions, [getJobReply("ERROR", { errorCode: 1040, errorMessage: LEAK })]);
    expect(await reconcile()).toEqual({ changed: true });
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, GET_JOB, ...FAIL_STEPS]);
    expect(paramsOf(run, SQL.moveRender)).toEqual(renderMove("job_error", "job_error"));
    expect(paramsOf(run, SQL.moveAsset)).toEqual(assetMove("job_error_or_canceled"));
    expect(logged()).toEqual([{ event: "media_job_error", route: ROUTE, errorCode: 1040 }]);
    expect(requestsInTransactions(run)).toEqual([]);
  });

  it("cancels the render on CANCELED, fails its asset and logs nothing", async () => {
    const run = setUp(mockClientOptions, [getJobReply("CANCELED")]);
    expect(await reconcile()).toEqual({ changed: true });
    expect(steps(run)).toEqual([SQL.markChecked, SQL.limit, GET_JOB, ...FAIL_STEPS]);
    expect(paramsOf(run, SQL.moveRender)).toEqual(renderMove("job_canceled", "job_canceled"));
    expect(paramsOf(run, SQL.moveAsset)).toEqual(assetMove("job_error_or_canceled"));
    expect(output.lines()).toEqual([]);
  });

  it("keeps MediaConvert's ErrorMessage, with its s3:// URI and ARN, out of the result, the log and error_message", async () => {
    const run = setUp(mockClientOptions, [getJobReply("ERROR", { errorCode: 1040, errorMessage: LEAK })]);
    const result = await reconcile();
    const seen = [JSON.stringify(result), ...output.lines(), JSON.stringify(run.client.calls)].join("\n");
    expect(seen).not.toMatch(/s3:\/\/|arn:aws|111122223333|test-originals|Failed to read/);
  });

  it("changes nothing when the render moved on before it could be failed", async () => {
    const run = setUp(mockClientOptions, [getJobReply("CANCELED")], { renderMoves: false });
    expect(await reconcile()).toEqual({ changed: false });
    expect(steps(run).slice(-2)).toEqual([SQL.moveRender, "ROLLBACK"]);
  });
});

describe("reconcileRender: what it refuses before it claims", () => {
  it.each<readonly [string, unknown, string]>([
    ["no object", null, "target"],
    ["a bad asset id", { assetId: "x" }, "target.assetId"],
    ["an upper-case render id", { renderId: RENDER_ID.toUpperCase() }, "target.renderId"],
    ["a status no render has", { status: "ready" }, "target.status"],
    ["a job id with a slash", { jobId: "1671476818694/x" }, "target.jobId"],
    ["a submitted render with no job id", { jobId: null }, "target.jobId"],
    ["a claim flag that isn't true or false", { claimable: "yes" }, "target.claimable"],
    ["a timeout flag that isn't true or false", { queuedTooLong: 1 }, "target.queuedTooLong"],
    ["a source key that isn't text", { sourceKey: 7 }, "target.sourceKey"],
    ["another asset's original", { sourceKey: `dev-test/assets/${OLD_ASSET}/source.mp4` }, "target.sourceKey"],
    ["an original with an extension no upload has", { sourceKey: `dev-test/assets/${ASSET_ID}/source.exe` }, "target.sourceKey"],
  ])("refuses %s", async (_label, changes, field) => {
    const bad = changes === null ? loose<ReconcileTarget>(null) : target(changes as Partial<Record<keyof ReconcileTarget, unknown>>);
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")]);
    expect(isRefusalOf(await rejectionOf(() => reconcile(bad)), field)).toBe(true);
    expect(run.timeline).toEqual([]);
  });

  it.each([null, { query: jest.fn() }, { connect: jest.fn() }])("refuses the pool %p", async (pool) => {
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")]);
    expect(isRefusalOf(await rejectionOf(() => reconcileRender(target(), loose<ReconcilePool>(pool))), "pool")).toBe(true);
    expect(run.timeline).toEqual([]);
  });

  it("refuses to run with the pipeline off", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: undefined });
    resetMediaSettingsForTests();
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")]);
    expect(await rejectionOf(() => reconcile())).toEqual(new Error("The render reconcile needs MEDIA_PIPELINE=on"));
    expect(run.timeline).toEqual([]);
  });
});
