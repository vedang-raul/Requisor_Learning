// GET /api/media/lessons/<lessonId>/ (build 2.6b; plan task 2.6; pre-flight C41 and C43; E1's E3):
// the reads that bring a render up to date: the pending upload's newest render, else the live
// video's new version. Dev gets no job events, so a read whose reader marks the render due (queued
// 10 minutes with no job id, or submitted with its claim free) runs the reconcile (2.6a), then
// reads again when that changed something. However the reconcile fails, the read answers the
// stored state with 200 and logs the error's name alone. The real clients.ts runs with made-up
// credentials and a stand-in HTTP handler, so nothing can reach AWS (rule 16).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import { ASSET_TRANSITIONS } from "@/lib/media/state";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET } from "@/app/api/media/lessons/[lessonId]/route";
import { RENDER_ERROR_MESSAGES, type RenderErrorCode } from "@/lib/server/media/repository";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { owner, uniAdmin } from "./fixtures/authorization";
import { loose } from "./fixtures/errors";
import { OTHER_RENDER_ID } from "./fixtures/hls-playlists";
import {
  COPY_JOB_CREATED, EDITED, KEPT_MS, LESSON, LIVE_EDIT, LIVE_JOB_ID, LIVE_RENDER_ID, MANAGE_ASSET, NO_PENDING, OWNED, QUEUE_COPY, REFUSE, STATE,
  allSteps, copyAnswers, copyCounts, copyRow, newVersionRow, paramsFor, reads, readsAround, routeSteps, stateRow, statusRequest, wentLiveRow,
} from "./fixtures/lesson-status";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET_ID, COPY_INGEST_READS, DELETE_ORIGINAL, DELETE_OUTPUTS, GET_JOB, INGEST_READS, JOB_ID, LIST_RENDER, MASTER_KEY, MC_REFUSED, RENDER_ID,
  RENDER_PREFIX, SOURCE_KEY, SQL, assetRow, completeJob, copyOutputReplies, deleteReply, getJobReply, listReply, outputReplies, paramsOf,
  requestsInTransactions, setUp, type ClientOptionsHolder, type DbSetup,
} from "./fixtures/reconcile";
import { COURSE, LIVE_ASSET, OLD_ASSET, OWNER, resetPool, type Answers, type Row } from "./fixtures/repository";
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
// Captions off, after useRouteEnvironment's settings and before any request reads them, so no read
// here lists captions and the exact step lists below hold, a settings reset mid-test included.
// lesson-status-captions.test.ts covers the list after a reconcile (task 5.2s).
beforeEach(() => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" }));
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
// The fixture's database answers no asset row for the read of who may edit, so canEdit is false here.
// editWaits added on purpose (the TK design's T10): every live video in this file but a trimmed take's has its copy.
const OLD_LIVE = {
  status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET, newVersion: null,
  edited: false, canEdit: false, editWaits: false, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
};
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
      lesson: LESSON_PART,
      live: {
        status: "ready", source: "file", fileName: "lecture.mp4", durationMs: 180_041, assetId: ASSET_ID, newVersion: null,
        edited: false, canEdit: false, editWaits: false, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
      },
      pending: null,
    });
    expect(routeSteps(run)).toEqual([
      ...READ, ...CHECK, ...INGEST_READS, ...GO_LIVE_START, SQL.lessonCourse, SQL.attach, SQL.audit, SQL.transcript, "COMMIT", "STATE",
    ]);
    expect(requestsInTransactions(run)).toEqual([]);
  });

  it("asks who may edit about the video a read made live, after its last status read", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], {
      answers: [[MANAGE_ASSET, [OWNED]], ...readsAround(SQL.attach, stateRow(), wentLiveRow())],
    });
    expect((await bodyOf(await get())).live).toMatchObject({ assetId: ASSET_ID, edited: false, canEdit: true });
    // About the video this read made live, not the one it replaced.
    expect(paramsOf(run, MANAGE_ASSET)).toEqual([ASSET_ID]);
    const all = allSteps(run);
    expect([all.filter((step) => step === "MANAGE_ASSET").length, all.slice(-2)]).toEqual([1, ["STATE", "MANAGE_ASSET"]]);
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

describe("GET /api/media/lessons/<lessonId>/: the live video's new version (E3)", () => {
  // The lesson's row names the asset as its live video, and the asset is ready under its lock, so
  // go-live takes the edit's edge (go-live.ts:179-185), not a first version's.
  const LIVE_ROW: Row = Object.freeze({ lesson_id: LESSON, course_slug: COURSE, asset_id: ASSET_ID, pending_asset_id: null });
  const READY: Answers = [[SQL.lockAsset, [{ status: "ready" }]]];
  const NEW_LENGTH = 120_741;
  const OVER_CAP = 1_800_501; // the test cap is 1800 seconds; more than 500 ms over it
  const newVersion = (renderStatus: string): Readonly<Record<string, unknown>> => ({ renderStatus, keptMs: KEPT_MS, createdAt: EDITED.toISOString() });
  // A GetJob reply for a job of the test's choosing; getJobReply always names JOB_ID.
  const jobReply = (id: string, status: string): CannedResponse => ({
    status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ job: { id, status } }),
  });

  it("E3: checks the live video's new version when due and, on COMPLETE, flips it live", async () => {
    const flipped = newVersionRow({
      live_duration_ms: NEW_LENGTH, live_current_render_id: RENDER_ID, live_current_kind: "edit", live_render_status: "complete",
      live_render_claimable: false,
    });
    const run = setUp(mockClientOptions, [completeJob(NEW_LENGTH), ...outputReplies()], {
      lessonRow: LIVE_ROW, answers: [...READY, [STATE, reads(newVersionRow(), flipped)]],
    });
    const response = await get();
    expect(await response.json()).toEqual({
      lesson: LESSON_PART,
      live: {
        status: "ready", source: "file", fileName: "lecture.mp4", durationMs: NEW_LENGTH, assetId: ASSET_ID, newVersion: null,
        edited: true, canEdit: false, editWaits: false, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
      },
      pending: null,
    });
    // Changed on purpose (the TK design's T9): go-live reads the completing render's kind on the ready asset, after its
    // lock, so a trimmed take's full-length copy is stored without moving the asset. An edit's kind flips it, as before.
    expect(routeSteps(run)).toEqual([
      ...READ, ...CHECK, ...INGEST_READS,
      "BEGIN", SQL.findRow, SQL.lockCourse, SQL.lockRow, SQL.lockAsset, SQL.renderKind, SQL.goLiveAsset, SQL.completeRender, "COMMIT", "STATE",
    ]);
    expect(paramsOf(run, SQL.markChecked)).toEqual([RENDER_ID]);
    expect(paramsOf(run, SQL.renderKind)).toEqual([RENDER_ID, ASSET_ID]);
    const edge = ASSET_TRANSITIONS.edit_render_completes;
    expect(paramsOf(run, SQL.goLiveAsset)).toEqual([ASSET_ID, edge.to, RENDER_ID, NEW_LENGTH, [...edge.from]]);
    expect(requestsInTransactions(run)).toEqual([]);
  });

  it("checks the pending upload's render first when both are due, the new version on the next read", async () => {
    // Two renders with their own jobs, each reply naming its own (K4d), so each GetJob shows whose check it was.
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING"), jobReply(LIVE_JOB_ID, "PROGRESSING")], {
      claims: [true, true], answers: [[STATE, reads(stateRow(LIVE_EDIT), stateRow({ ...LIVE_EDIT, render_claimable: false }))]],
    });
    expect([(await get()).status, (await get()).status]).toEqual([200, 200]);
    const liveCheck = [SQL.markChecked, SQL.limit, `mc:GET /2017-08-29/jobs/${LIVE_JOB_ID}`];
    expect(routeSteps(run)).toEqual([...READ, ...CHECK, ...READ, ...liveCheck]);
    const claimed = run.client.calls.filter((call) => call.sql.includes(SQL.markChecked)).map((call) => call.params);
    expect(claimed).toEqual([[RENDER_ID], [LIVE_RENDER_ID]]);
  });

  it("an edit that errors or runs over the cap leaves the current version", async () => {
    const errored = newVersionRow({ live_render_status: "error", live_render_claimable: false });
    // Over the cap, the asset is ready on the version learners see, as reconcile-ingest.test.ts' LIVE is.
    const live = assetRow({ status: "ready", current_render_id: OTHER_RENDER_ID, duration_ms: 600_000 });
    const flows: ReadonlyArray<readonly [readonly CannedResponse[], DbSetup, readonly string[], RenderErrorCode]> = [
      [[getJobReply("ERROR", { errorCode: 1040 })], {}, [], "job_error"],
      [
        [completeJob(OVER_CAP), listReply(RENDER_PREFIX, [MASTER_KEY]), deleteReply()], { asset: live },
        [SQL.getAsset, LIST_RENDER, DELETE_OUTPUTS], "duration_over_cap",
      ],
    ];
    for (const [replies, db, sent, code] of flows) {
      resetPool();
      resetMediaSettingsForTests(); // new settings, so clients.ts builds clients on this flow's handler
      const run = setUp(mockClientOptions, replies, { ...db, answers: [[STATE, reads(newVersionRow(), errored)]] });
      const text = await (await get()).text();
      const { live: answered } = JSON.parse(text) as Body;
      expect([code, answered]).toEqual([code, expect.objectContaining({ assetId: ASSET_ID, newVersion: newVersion("error") })]);
      expect(text).not.toContain(RENDER_ERROR_MESSAGES[code]);
      expect(routeSteps(run)).toEqual([...READ, ...CHECK, ...sent, ...FAIL_STEPS, "STATE"]);
      expect(run.timeline).not.toContain(DELETE_ORIGINAL);
      expect(paramsOf(run, SQL.moveRender)).toEqual([RENDER_ID, "error", code, RENDER_ERROR_MESSAGES[code], ["submitted"]]);
      // The job-error edge, from processing only, which the ready asset can't match; never the rejection.
      const edge = ASSET_TRANSITIONS.job_error_or_canceled;
      expect(paramsOf(run, SQL.moveAsset)).toEqual([ASSET_ID, edge.to, [...edge.from]]);
    }
  });

  it("fails a new version queued 10 minutes with no job id, under its claim, and leaves the current version", async () => {
    // As the pending upload's STUCK render is: the server stopped between the edit's COMMIT and its CreateJob.
    const stuck = newVersionRow({
      live_render_status: "queued", live_render_job_id: null, live_render_claimable: false, live_render_queued_too_long: true,
    });
    const timedOut = newVersionRow({ live_render_status: "error", live_render_job_id: null, live_render_claimable: false });
    const run = setUp(mockClientOptions, [], { answers: [[STATE, reads(stuck, timedOut)]] });
    const { live: answered } = await bodyOf(await get());
    expect(answered).toEqual(expect.objectContaining({ assetId: ASSET_ID, newVersion: newVersion("error") }));
    expect(routeSteps(run)).toEqual([...READ, SQL.markChecked, ...FAIL_STEPS, "STATE"]);
    expect(run.requests).toEqual([]);
    expect(paramsOf(run, SQL.moveRender)).toEqual([RENDER_ID, "error", "queued_timeout", RENDER_ERROR_MESSAGES.queued_timeout, ["queued"]]);
    const edge = ASSET_TRANSITIONS.job_error_or_canceled;
    expect(paramsOf(run, SQL.moveAsset)).toEqual([ASSET_ID, edge.to, [...edge.from]]);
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

// The TK design's T10: a take the recorder trimmed is live on an edit, and its full-length copy, a transcode, is the
// newest render. A read follows it as it follows a new version, after the pending upload's render, and go-live stores
// it with no move of the asset (T9). lesson-status-route.test.ts covers the read that queues it.
describe("GET /api/media/lessons/<lessonId>/: a trimmed take's full-length copy", () => {
  // The lesson's row names the asset as its live video, and the asset is ready under its lock.
  const LIVE_ROW: Row = Object.freeze({ lesson_id: LESSON, course_slug: COURSE, asset_id: ASSET_ID, pending_asset_id: null });
  const READY: Answers = [[SQL.lockAsset, [{ status: "ready" }]]];
  const STORE_COPY = ["BEGIN", SQL.findRow, SQL.lockCourse, SQL.lockRow, SQL.lockAsset, SQL.renderKind, SQL.completeRender, "COMMIT"];

  it("checks the copy when due and, on COMPLETE, stores it: the trimmed version stays live and Edit video no longer waits", async () => {
    const stored = copyRow({ live_render_status: "complete", live_render_claimable: false, live_has_copy: true });
    const run = setUp(mockClientOptions, [completeJob(), ...copyOutputReplies()], {
      lessonRow: LIVE_ROW, renderKind: "transcode", answers: [...READY, [STATE, reads(copyRow(), stored)]],
    });
    expect((await bodyOf(await get())).live).toEqual({
      status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 747_000, assetId: ASSET_ID, newVersion: null,
      edited: true, canEdit: false, editWaits: false, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
    });
    // The copy's own check, its ingest with no poster pick, and go-live storing it alone; no copy step once it is there.
    expect(routeSteps(run)).toEqual([...READ, ...CHECK, ...COPY_INGEST_READS, ...STORE_COPY, "STATE"]);
    expect([paramsOf(run, SQL.markChecked), paramsOf(run, SQL.completeRender)?.[6]]).toEqual([[RENDER_ID], null]);
    expect(requestsInTransactions(run)).toEqual([]);
  });

  it("checks the pending upload's render first when both are due, the copy on the next read", async () => {
    // A replacement uploading while the live take's copy renders. Each GetJob reply names its own job (K4d).
    const both = stateRow({
      live_current_kind: "edit", live_has_copy: false, live_render_id: LIVE_RENDER_ID, live_render_kind: "transcode",
      live_render_status: "submitted", live_render_job_id: LIVE_JOB_ID, live_render_created_at: EDITED, live_render_claimable: true,
      live_render_queued_too_long: false,
    });
    const jobReply = (id: string): CannedResponse => ({
      status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ job: { id, status: "PROGRESSING" } }),
    });
    const run = setUp(mockClientOptions, [getJobReply("PROGRESSING"), jobReply(LIVE_JOB_ID)], {
      claims: [true, true], answers: [[STATE, reads(both, { ...both, render_claimable: false })]],
    });
    expect([(await get()).status, (await get()).status]).toEqual([200, 200]);
    expect(routeSteps(run)).toEqual([...READ, ...CHECK, ...READ, SQL.markChecked, SQL.limit, `mc:GET /2017-08-29/jobs/${LIVE_JOB_ID}`]);
    const claimed = run.client.calls.filter((call) => call.sql.includes(SQL.markChecked)).map((call) => call.params);
    expect(claimed).toEqual([[RENDER_ID], [LIVE_RENDER_ID]]);
  });

  it("fails a copy queued 10 minutes with no job id, under its claim, and the same read queues the next try", async () => {
    const stuck = copyRow({ live_render_status: "queued", live_render_job_id: null, live_render_claimable: false, live_render_queued_too_long: true });
    const timedOut = copyRow({ live_render_status: "error", live_render_job_id: null, live_render_claimable: false });
    // The stuck copy is one of the day's three, made 10 minutes ago or more, so the wait is over.
    const run = setUp(mockClientOptions, [COPY_JOB_CREATED], {
      claims: [true, true], answers: [...copyAnswers(copyCounts({ copies_today: "1" })), [STATE, reads(stuck, timedOut)]],
    });
    expect((await bodyOf(await get())).live).toMatchObject({ assetId: ASSET_ID, editWaits: true });
    expect(routeSteps(run)).toEqual([...READ, SQL.markChecked, ...FAIL_STEPS, "STATE", ...QUEUE_COPY]);
    expect(paramsOf(run, SQL.moveRender)).toEqual([RENDER_ID, "error", "queued_timeout", RENDER_ERROR_MESSAGES.queued_timeout, ["queued"]]);
    expect(requestsInTransactions(run)).toEqual([]);
  });
});
