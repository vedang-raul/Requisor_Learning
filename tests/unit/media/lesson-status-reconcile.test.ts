// GET /api/media/lessons/<lessonId>/ (build 2.6b; plan task 2.6; pre-flight C41 and C43): the reads
// that bring the pending upload's newest render up to date. Dev gets no job events, so a read whose
// reader marks the render due (queued 10 minutes with no job id, or submitted with its claim free)
// runs the reconcile (2.6a), then reads again when that changed something. However the reconcile
// fails, the read answers the stored state with 200 and logs the error's name alone. The real
// clients.ts runs with made-up credentials and a stand-in HTTP handler, so nothing can reach AWS
// (rule 16).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET } from "@/app/api/media/lessons/[lessonId]/route";
import { RENDER_ERROR_MESSAGES } from "@/lib/server/media/repository";
import { owner, uniAdmin } from "./fixtures/authorization";
import { loose } from "./fixtures/errors";
import {
  LESSON, NO_PENDING, REFUSE, STATE, paramsFor, reads, readsAround, routeSteps, stateRow, statusRequest, wentLiveRow,
} from "./fixtures/lesson-status";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET_ID, GET_JOB, INGEST_READS, JOB_ID, MC_REFUSED, RENDER_ID, SOURCE_KEY, SQL, completeJob, getJobReply, outputReplies, paramsOf,
  requestsInTransactions, setUp, type ClientOptionsHolder,
} from "./fixtures/reconcile";
import { OLD_ASSET, OWNER, resetPool, type Row } from "./fixtures/repository";
import { isolateAwsEnvironment } from "./fixtures/s3";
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

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});
afterEach(() => jest.restoreAllMocks());

const READ = [SQL.lessonCourse, SQL.limit, "STATE"];
const CHECK = [SQL.markChecked, SQL.limit, GET_JOB];
const FAIL_STEPS = ["BEGIN", SQL.lock, SQL.moveRender, SQL.moveAsset, "COMMIT"];
const GO_LIVE_START = ["BEGIN", SQL.findRow, SQL.lockCourse, SQL.lockRow, SQL.lockAsset, SQL.goLiveAsset, SQL.completeRender, SQL.checks, SQL.ownerRow];
const LESSON_PART = { title: "Week 1", courseTitle: "Intro" };
const OLD_LIVE = { status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000 };
const STUCK = stateRow({ render_status: "queued", render_job_id: null, render_claimable: false, render_queued_too_long: true });
const failedRow = (code: string): Row =>
  stateRow({ pending_status: "failed", render_status: "error", render_error_code: code, render_claimable: false });

const get = (): Promise<Response> => GET(statusRequest(), paramsFor());
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
type Body = { readonly live: unknown; readonly pending: Readonly<Record<string, unknown>> | null };
const bodyOf = async (response: Response): Promise<Body> => (await response.json()) as Body;

describe("GET /api/media/lessons/<lessonId>/: a submitted render's check", () => {
  it("two quick reads through the route call GetJob once: the second loses the render's claim", async () => {
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")], { claims: [true, false], answers: [[STATE, reads(stateRow())]] });
    const responses = await Promise.all([get(), get()]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(run.timeline.filter((step) => step === GET_JOB)).toHaveLength(1);
    const steps = routeSteps(run);
    expect([steps.filter((step) => step === SQL.markChecked), steps.filter((step) => step === "STATE")]).toEqual([
      [SQL.markChecked, SQL.markChecked], ["STATE", "STATE"],
    ]);
  });

  it("a read soon after a check finds the render claimed, so it claims nothing and sends nothing", async () => {
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")], {
      answers: [[STATE, reads(stateRow(), stateRow({ render_claimable: false }))]],
    });
    await get();
    await get();
    expect(routeSteps(run)).toEqual([...READ, ...CHECK, ...READ]);
  });

  it("hands the reconcile the pending render, its job and the asset's original, and answers the stored state while the job runs", async () => {
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING")], { answers: [[STATE, reads(stateRow())]] });
    const response = await get();
    expect(response.status).toBe(200);
    expect((await bodyOf(response)).pending).toMatchObject({ assetId: ASSET_ID, status: "processing", renderStatus: "submitted", error: null });
    expect(paramsOf(run, SQL.markChecked)).toEqual([RENDER_ID]);
    expect(run.requests.map((request) => request.path)).toEqual([`/2017-08-29/jobs/${JOB_ID}`]);
    expect(routeSteps(run)).toEqual([...READ, ...CHECK]);
    expect(output.lines()).toEqual([]);
  });

  it("fails the render on an ERROR job, reads again, and answers the failure's fixed message, never MediaConvert's (K6d)", async () => {
    const leak = "Failed to read s3://test-originals/dev-test/assets/source.mp4 as arn:aws:iam::111122223333:role/test-mediaconvert";
    const run = setUp(mockClientOptions, [getJobReply("ERROR", { errorCode: 1040, errorMessage: leak })], {
      answers: [[STATE, reads(stateRow(), failedRow("job_error"))]],
    });
    const text = await (await get()).text();
    expect((JSON.parse(text) as Body).pending).toMatchObject({ status: "failed", renderStatus: "error", error: RENDER_ERROR_MESSAGES.job_error });
    expect(routeSteps(run)).toEqual([...READ, ...CHECK, ...FAIL_STEPS, "STATE"]);
    expect(logged()).toEqual([{ event: "media_job_error", route: "lesson_status", errorCode: 1040 }]);
    expect([text, ...output.lines()].join("\n")).not.toMatch(/s3:\/\/|arn:aws|111122223333|Failed to read/);
  });
});

describe("GET /api/media/lessons/<lessonId>/: a COMPLETE job", () => {
  it("makes the pending video live, with no request while a transaction is open, and answers it live (P15)", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], { answers: readsAround(SQL.attach, stateRow(), wentLiveRow()) });
    const response = await get();
    expect(await response.json()).toEqual({
      lesson: LESSON_PART, live: { status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 180_041 }, pending: null,
    });
    expect(routeSteps(run)).toEqual([
      ...READ, ...CHECK, ...INGEST_READS, ...GO_LIVE_START, SQL.lessonCourse, SQL.attach, SQL.audit, SQL.transcript, "COMMIT", "STATE",
    ]);
    expect(requestsInTransactions(run)).toEqual([]);
  });

  it("C43: after attach_refused it answers pending null and the live video unchanged, with no hint why (3.2 surfaces it)", async () => {
    signIn(uniAdmin);
    // The uploader lost the course: removed, they are a student with no university (ARCHITECTURE 11).
    const removed = { id: OWNER, email: "tutor7@example.edu", role: "employee", university_id: null, university_status: null };
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], {
      answers: [[SQL.ownerRow, [removed]], ...readsAround(REFUSE, stateRow(), stateRow(NO_PENDING))],
    });
    const response = await get();
    expect([response.status, await response.json()]).toEqual([200, { lesson: LESSON_PART, live: OLD_LIVE, pending: null }]);
    expect(routeSteps(run)).toEqual([...READ, ...CHECK, ...INGEST_READS, ...GO_LIVE_START, "REFUSE", SQL.audit, "COMMIT", "STATE"]);
    expect(paramsOf(run, SQL.audit)).toEqual([[OWNER], ["attach_refused"], [ASSET_ID], [LESSON], ["owner_not_allowed"]]);
    expect(logged()).toEqual([{ event: "media_attach_refused", assetId: ASSET_ID, lessonId: LESSON, check: "owner_not_allowed" }]);
  });
});

describe("GET /api/media/lessons/<lessonId>/: a render queued too long", () => {
  it("fails a render queued 10 minutes with no job id, under its claim, then reads again", async () => {
    const run = setUp(mockClientOptions, [getJobReply("COMPLETE")], { answers: [[STATE, reads(STUCK, failedRow("queued_timeout"))]] });
    const response = await get();
    expect(response.status).toBe(200);
    expect((await bodyOf(response)).pending).toMatchObject({
      status: "failed", renderStatus: "error", error: RENDER_ERROR_MESSAGES.queued_timeout,
    });
    expect(routeSteps(run)).toEqual([...READ, SQL.markChecked, ...FAIL_STEPS, "STATE"]);
    expect(run.requests).toEqual([]);
  });

  it("answers the stored state when another instance holds the claim, and reads only once", async () => {
    const run = setUp(mockClientOptions, [], { claims: [false], answers: [[STATE, reads(STUCK, failedRow("queued_timeout"))]] });
    expect((await bodyOf(await get())).pending).toMatchObject({ status: "processing", renderStatus: "queued", error: null });
    expect(routeSteps(run)).toEqual([...READ, SQL.markChecked]);
  });

  it("answers 404 when the lesson is gone by the time it reads again", async () => {
    const run = setUp(mockClientOptions, [], { answers: [[STATE, reads(STUCK, null)]] });
    const response = await get();
    expect([response.status, await response.json()]).toEqual([404, { error: "No such lesson." }]);
    expect(routeSteps(run)).toEqual([...READ, SQL.markChecked, ...FAIL_STEPS, "STATE"]);
  });
});

describe("GET /api/media/lessons/<lessonId>/: a reconcile that fails never fails the read", () => {
  it("answers the stored state with 200 when MediaConvert refuses GetJob, and the log holds the error's name alone", async () => {
    const run = setUp(mockClientOptions, [MC_REFUSED], { answers: [[STATE, reads(stateRow())]] });
    const response = await get();
    expect(response.status).toBe(200);
    expect((await bodyOf(response)).pending).toMatchObject({ status: "processing", renderStatus: "submitted", error: null });
    expect(routeSteps(run)).toEqual([...READ, ...CHECK]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "lesson_status", step: "get_job", error: "BadRequestException" }]);
    expect(output.lines().join("\n")).not.toMatch(/arn:|111122223333/);
  });

  it.each<readonly [string, () => ReturnType<typeof setUp>, string]>([
    ["a fault below the SDK", () => setUp(mockClientOptions, [new TypeError("socket to 10.0.0.7 closed")], {
      answers: [[STATE, reads(stateRow())]],
    }), "TypeError"],
    ["a stored original that isn't the asset's", () => setUp(mockClientOptions, [getJobReply("COMPLETE")], {
      answers: [[STATE, reads(stateRow({ pending_source_key: `dev-test/assets/${OLD_ASSET}/source.mp4` }))]],
    }), "TypeError"],
    ["the claim's statement failing", () => setUp(mockClientOptions, [getJobReply("COMPLETE")], {
      answers: [[SQL.markChecked, new Error("connection to db.internal:5432 reset")], [STATE, reads(stateRow())]],
    }), "Error"],
  ])("answers the stored state with 200 after %s, logging only the error's name", async (_label, arrange, name) => {
    const run = arrange();
    const response = await get();
    expect(response.status).toBe(200);
    expect((await bodyOf(response)).pending).toMatchObject({ status: "processing", renderStatus: "submitted", error: null });
    expect(routeSteps(run).filter((step) => step === "STATE")).toEqual(["STATE"]);
    expect(logged()).toEqual([{ event: "media_reconcile_failed", route: "lesson_status", error: name }]);
    expect(output.lines().join("\n")).not.toMatch(new RegExp(`10\\.0\\.0\\.7|db\\.internal|dev-test|${SOURCE_KEY}|${OLD_ASSET}`));
  });
});
