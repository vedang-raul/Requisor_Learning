// GET /api/media/lessons/<lessonId>/ (build 2.6b; plan task 2.6; pre-flight C41 and C42): the
// lesson status route. This file covers its checks, in order (the dev guard, the session and role,
// the path's id, the settings, who may manage the lesson, the rate limit), and what it answers:
// exactly the plan's keys, the render's error as its fixed message, mine for the uploader alone,
// and whether the live video's version is an edit and this person may edit it (E2a). Task 5.3b
// adds each caption entry's source and the caption part's autoCaptions, null outside captions auto.
// A read reconciles only a render the reader marks due, the pending upload's or the live video's
// new version (E3); lesson-status-reconcile.test.ts covers those reads, and
// lesson-status-captions.test.ts the live video's captions (5.2s), which are off here. The real
// clients.ts runs with made-up credentials and a stand-in HTTP handler, so nothing can reach AWS
// (rule 16).
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { GET, runtime } from "@/app/api/media/lessons/[lessonId]/route";
import type { Who } from "@/lib/server/media/authorization";
import { RENDER_ERROR_MESSAGES } from "@/lib/server/media/repository";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { colleague, learner, otherAdmin, otherTutor, owner, superAdmin, uniAdmin } from "./fixtures/authorization";
import { CAPTION_FILE, captionRow } from "./fixtures/captions";
import { loose } from "./fixtures/errors";
import { OTHER_RENDER_ID } from "./fixtures/hls-playlists";
import {
  CAPTIONS, COPY_JOB_CREATED, COPY_SQL, CREATE_JOB, KEPT, LESSON, LIVE_EDIT, LIVE_JOB_ID, LIVE_RENDER_ID, LIVE_SOURCE_KEY, MANAGE_ASSET, NO_PENDING,
  NO_RENDER, OWNED, QUEUE_COPY, STATE, accountKey, allSteps, copyAnswers, copyCounts, copyRow, newVersionRow, paramsFor, reads, readsAround,
  routeSteps, stateRow, statusRequest, trimmedLiveRow, wentLiveRow,
} from "./fixtures/lesson-status";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import {
  ASSET_ID, JOB_ID, RENDER_ID, SOURCE_KEY, SQL, completeJob, getJobReply, outputReplies, paramsOf, setUp, type ClientOptionsHolder, type Run,
} from "./fixtures/reconcile";
import { CREATED, LIVE_ASSET, OTHER_RENDER, OWNER, poolQuery, resetPool, type Answers, type Row } from "./fixtures/repository";
import { isolateAwsEnvironment } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { readLessonStatus } from "@/lib/uploads/lesson-status";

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
// here lists captions and the exact step lists below hold; they also show that a read with captions
// off runs no caption query. The C42 test turns them back on. lesson-status-captions.test.ts covers
// the list itself (task 5.2s).
beforeEach(() => useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" }));
const output = captureConsole();

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});
afterEach(() => jest.restoreAllMocks());

const NO_STORE = "private, no-store";
const NO_SUCH_LESSON = { error: "No such lesson." };
const READ_ONLY = [SQL.lessonCourse, SQL.limit, "STATE"];
// A render checked in the last 15 seconds, so a read only reports it.
const settled = (changes: Row = {}): Row => stateRow({ render_claimable: false, ...changes });

const get = (lessonId: string = LESSON, host?: string): Promise<Response> => GET(statusRequest(lessonId, host), paramsFor(lessonId));
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
type Body = {
  readonly lesson: object;
  readonly live: Readonly<Record<string, unknown>> | null;
  readonly pending: Readonly<Record<string, unknown>> | null;
};
const bodyOf = async (response: Response): Promise<Body> => (await response.json()) as Body;

/** The pool answering the status read with the row, and AWS ready to answer GetJob, so any check would show. */
const withState = (row: Row | null, answers: Answers = []) =>
  setUp(mockClientOptions, [getJobReply("COMPLETE")], { answers: [...answers, [STATE, reads(row)]] });
/** The live asset's row for the read of who may edit it, uploaded by the person given; with no such answer it has no row. */
const ownedBy = (userId: number, changes: Row = {}): Answers => [[MANAGE_ASSET, [{ ...OWNED, owner_user_id: userId, ...changes }]]];

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe("GET /api/media/lessons/<lessonId>/: the checks before the read", () => {
  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    const response = await get(LESSON, "evil.example:3000");
    expect([response.status, await response.json()]).toEqual([503, { error: "Lecture video is not available on this server." }]);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, number, string, Who | null]>([
    ["no session", 401, "Unauthorized", null],
    ["a learner", 403, "Forbidden", learner],
  ])("refuses %s with %i before any query", async (_label, status, error, who) => {
    signIn(who);
    const response = await get();
    expect([response.status, await response.json()]).toEqual([status, { error }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each(["a/b", "x", "lesson 1", "-".repeat(121)])("answers 400 to the lesson id %p before any query", async (lessonId) => {
    const response = await get(lessonId);
    expect([response.status, response.headers.get("Cache-Control"), await response.json()]).toEqual([400, NO_STORE, { error: "Invalid lesson id." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, before any query", async () => {
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    const response = await get();
    expect([response.status, await response.json()]).toEqual([503, { error: "Lecture video is switched off." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers a generic 503 when the settings are bad, logging only the variables at fault", async () => {
    useSettingsInProcessEnv({ MEDIA_PLAYBACK_TOKEN_SECRET: "too-short" });
    const response = await get();
    expect([response.status, await response.json()]).toEqual([503, { error: "Lecture video is not available right now." }]);
    expect(logged()).toEqual([{ event: "media_settings_invalid", route: "lesson_status", variables: ["MEDIA_PLAYBACK_TOKEN_SECRET"] }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Who]>([
    ["a colleague tutor at the same university", colleague],
    ["another university's tutor", otherTutor],
    ["another university's admin", otherAdmin],
  ])("answers 404 to %s, who can't manage the lesson, before the limiter and the read", async (_label, who) => {
    signIn(who);
    const run = withState(stateRow());
    const response = await get();
    expect([response.status, response.headers.get("Cache-Control"), await response.json()]).toEqual([404, NO_STORE, NO_SUCH_LESSON]);
    expect(routeSteps(run)).toEqual([SQL.lessonCourse]);
    expect(paramsOf(run, SQL.lessonCourse)).toEqual([LESSON]);
    expect(run.requests).toEqual([]);
  });

  it("answers the same 404 for a lesson in no course", async () => {
    const run = withState(stateRow(), [[SQL.lessonCourse, []]]);
    expect([(await get()).status, routeSteps(run)]).toEqual([404, [SQL.lessonCourse]]);
  });

  it("limits each person to 120 reads a minute in its own scope, after the access check and before the read", async () => {
    const run = setUp(mockClientOptions, [], { limited: true, answers: [[STATE, reads(stateRow())]] });
    const response = await get();
    expect([response.status, response.headers.get("Retry-After"), await response.json()]).toEqual(
      [429, "1", { error: "Too many requests. Please wait a moment before trying again." }],
    );
    expect(routeSteps(run)).toEqual([SQL.lessonCourse, SQL.limit, SQL.retry]);
    expect(paramsOf(run, SQL.limit)).toEqual(["media:lesson-status", accountKey(OWNER), 120, 60_000]);
  });

  it("answers 404 when the lesson is gone by the time it is read", async () => {
    const run = withState(null);
    const response = await get();
    expect([response.status, await response.json()]).toEqual([404, NO_SUCH_LESSON]);
    expect(routeSteps(run)).toEqual(READ_ONLY);
  });

  it("answers a generic 500 when the read fails, logging the error's name alone", async () => {
    setUp(mockClientOptions, [], { answers: [[STATE, new Error("connection to db.internal:5432 refused")]] });
    const response = await get();
    expect([response.status, await response.json()]).toEqual([500, { error: "Lecture video is not available right now." }]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "lesson_status", error: "Error" }]);
  });

  // Not caught: canManageAsset answers false for a missing, deleted or damaged row, so only the
  // database failing fails it, and that gets the generic 500 as the lesson check's fault does.
  it("answers a generic 500 when the read of who may edit fails, logging the error's name alone", async () => {
    withState(settled(), [[MANAGE_ASSET, new Error("connection to db.internal:5432 refused")]]);
    const response = await get();
    expect([response.status, await response.json()]).toEqual([500, { error: "Lecture video is not available right now." }]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "lesson_status", error: "Error" }]);
  });
});

describe("GET /api/media/lessons/<lessonId>/: what it answers", () => {
  it("answers the lesson, its live video and its pending upload, never stored, for any manager of the lesson", async () => {
    for (const who of [owner, uniAdmin, superAdmin]) {
      signIn(who);
      const run = withState(settled(), ownedBy(OWNER));
      const response = await get();
      expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
      expect(await response.json()).toEqual({
        lesson: { title: "Week 1", courseTitle: "Intro" },
        // editWaits added on purpose (the TK design's T10): false, as a first version is its own full-length copy.
        live: {
          status: "ready", source: "recording", fileName: "take 2.webm", durationMs: 754_000, assetId: LIVE_ASSET, newVersion: null,
          edited: false, canEdit: true, editWaits: false, captions: null, captionLengthMs: null, canChangeCaptions: null, autoCaptions: null,
        },
        pending: {
          assetId: ASSET_ID, status: "processing", renderStatus: "submitted", error: null, source: "file", fileName: "lecture.mp4",
          sizeBytes: 6_442_450_944, uploadedBytes: 6_442_450_944, createdAt: CREATED.toISOString(), expired: false, mine: who === owner,
        },
      });
      expect(routeSteps(run)).toEqual(READ_ONLY);
      expect(paramsOf(run, STATE)).toEqual([LESSON]);
    }
    expect(output.lines()).toEqual([]);
  });

  // The asset ids are in the answer on purpose: the pending upload's since 2.6b, the live video's
  // since E1's server pieces (0c444ea).
  it("C42: answers exactly the plan's keys: asset ids, never a render id, job id, file id, source key, owner, error code, due flag or cut list", async () => {
    // Captions on, with one file, so its entry's keys are pinned too (task 5.2s).
    useSettingsInProcessEnv();
    // The live video's new version is checked in the last 15 seconds, so the read only reports it.
    const row = settled({ pending_status: "failed", render_status: "error", render_error_code: "job_error", ...LIVE_EDIT, live_render_claimable: false });
    withState(row, [[CAPTIONS, [captionRow()]]]);
    const text = await (await get()).text();
    const body = JSON.parse(text) as Body;
    expect(Object.keys(body)).toEqual(["lesson", "live", "pending"]);
    expect(Object.keys(body.lesson)).toEqual(["title", "courseTitle"]);
    // editWaits added on purpose (the TK design's T10): whether Edit video waits for the full-length copy, a boolean
    // the server works out. The copy's render, its job and its status stay server-only, as the hidden values below show.
    expect(Object.keys(body.live ?? {})).toEqual([
      "status", "source", "fileName", "durationMs", "assetId", "newVersion", "edited", "canEdit", "editWaits", "captions", "captionLengthMs",
      "canChangeCaptions", "autoCaptions",
    ]);
    expect(Object.keys(Object(body.live?.newVersion))).toEqual(["renderStatus", "keptMs", "createdAt"]);
    expect((body.live?.captions as readonly object[]).map((entry) => Object.keys(entry))).toEqual([
      ["language", "label", "cueCount", "updatedAt", "revision", "source"],
    ]);
    expect(Object.keys(body.pending ?? {})).toEqual([
      "assetId", "status", "renderStatus", "error", "source", "fileName", "sizeBytes", "uploadedBytes", "createdAt", "expired", "mine",
    ]);
    const hiddenKeys = [
      "ownerUserId", "renderId", "jobId", "errorCode", "claimable", "queuedTooLong", "sourceKey", "job_error", '"kept"', "startMs", "endMs",
      // The copy's server-only fields (the TK design's T10).
      "hasCopy", "copyStatus",
      // Quoted, as "uploadedBytes" is a pending key the browser does get.
      "fileId", "file_id", "uploaded_by", '"uploadedBy"',
    ];
    for (const hidden of hiddenKeys) expect(text).not.toContain(hidden);
    const hiddenValues = [
      RENDER_ID, JOB_ID, SOURCE_KEY, LIVE_RENDER_ID, LIVE_JOB_ID, LIVE_SOURCE_KEY, OTHER_RENDER, String(KEPT[1].endMs), "dev-test/", CAPTION_FILE,
    ];
    for (const value of hiddenValues) expect(text).not.toContain(value);
  });

  it.each<readonly [string, Who, Answers, Row, Readonly<Record<string, unknown>>]>([
    ["the tutor who uploaded it, on its first version", owner, ownedBy(OWNER), {}, { edited: false, canEdit: true }],
    ["the same, once an edit is live", owner, ownedBy(OWNER), { live_current_kind: "edit" }, { edited: true, canEdit: true }],
    ["the same, while a first edit renders on the first version", owner, ownedBy(OWNER), { ...LIVE_EDIT, live_render_claimable: false }, { edited: false }],
    ["the course's owner, on a video the university's admin uploaded", owner, ownedBy(uniAdmin.userId), {}, { canEdit: false }],
    ["the university's admin, on the tutor's video", uniAdmin, ownedBy(OWNER), {}, { canEdit: true }],
    ["a super admin, on the tutor's video", superAdmin, ownedBy(OWNER), {}, { canEdit: true }],
    ["anyone, once the video is deleted", owner, ownedBy(OWNER, { deleted_at: new Date("2026-11-01T00:00:00Z") }), {}, { canEdit: false }],
    ["anyone, when the video's row is gone", owner, [[MANAGE_ASSET, []]], {}, { canEdit: false }],
    [
      "a live video with no current render", owner, ownedBy(OWNER), { live_current_render_id: null, live_current_kind: null },
      { edited: false, canEdit: true },
    ],
  ])("the live part says whether its version is an edit and whether this person may edit it: %s", async (_label, who, answers, changes, expected) => {
    signIn(who);
    withState(settled(changes), answers);
    const response = await get();
    expect(response.status).toBe(200);
    expect((await bodyOf(response)).live).toMatchObject(expected);
  });

  it.each<readonly [string, () => void, Row | null, Answers, readonly string[], readonly unknown[] | undefined]>([
    ["a settled read, captions off", () => undefined, settled(), [], [...READ_ONLY, "MANAGE_ASSET"], [LIVE_ASSET]],
    // Captions on, with one file, as the C42 test sets them up. Changed on purpose (the staged review's fact-check, 12 Dec):
    // under captions upload the list is now followed by its files' translation marks, as under auto.
    [
      "captions on, with one file", () => useSettingsInProcessEnv(), settled(), [[CAPTIONS, [captionRow()]]],
      [...READ_ONLY, "MANAGE_ASSET", "CAPTIONS", "MARKS"], [LIVE_ASSET],
    ],
    [
      "a lesson with no live video", () => undefined, stateRow({ live_status: null, live_source: null, live_file_name: null, live_duration_ms: null, ...NO_PENDING }),
      [], READ_ONLY, undefined,
    ],
    // A pending upload is no live video: the read never asks about it.
    [
      "a lesson with only a pending upload", () => undefined, settled({ live_status: null, live_source: null, live_file_name: null, live_duration_ms: null }),
      [], READ_ONLY, undefined,
    ],
    ["a lesson gone by the read", () => undefined, null, [], READ_ONLY, undefined],
  ])(
    "asks who may edit once, about the live video, after the status read and before the caption list, and never without a live video: %s",
    async (_label, before, row, answers, expected, asked) => {
      before();
      const run = withState(row, [...ownedBy(OWNER), ...answers]);
      await get();
      expect([allSteps(run), paramsOf(run, MANAGE_ASSET)]).toEqual([expected, asked]);
    },
  );

  it.each(Object.entries(RENDER_ERROR_MESSAGES))("C42: shows a render that failed with %s by its fixed message", async (code, message) => {
    withState(settled({ pending_status: "failed", render_status: "error", render_error_code: code }));
    expect((await bodyOf(await get())).pending).toMatchObject({ status: "failed", renderStatus: "error", error: message });
  });

  it.each(["bogus", "constructor", "__proto__", "toString"])("C42: gives error null for a stored code with no message: %p", async (code) => {
    withState(settled({ pending_status: "failed", render_status: "error", render_error_code: code }));
    expect((await bodyOf(await get())).pending).toMatchObject({ renderStatus: "error", error: null });
  });

  it.each<readonly [string, Who, number | null, boolean]>([
    ["the uploader", owner, OWNER, true],
    ["the university's admin", uniAdmin, OWNER, false],
    ["a super admin", superAdmin, OWNER, false],
    ["the uploader, once the upload's owner is gone", owner, null, false],
  ])("C42: marks the pending upload mine only for its uploader: %s", async (_label, who, ownerUserId, mine) => {
    signIn(who);
    withState(settled({ pending_owner_user_id: ownerUserId }));
    expect((await bodyOf(await get())).pending?.mine).toBe(mine);
  });

  it("answers null parts for a lesson with no live video and nothing pending", async () => {
    withState(stateRow({ live_status: null, live_source: null, live_file_name: null, live_duration_ms: null, ...NO_PENDING }));
    expect(await bodyOf(await get())).toEqual({ lesson: { title: "Week 1", courseTitle: "Intro" }, live: null, pending: null });
  });

  it("C42: reports an expired upload and changes nothing: no write after the read, no AWS call", async () => {
    const run = withState(stateRow({ pending_status: "uploading", pending_expired: true, uploaded_bytes: "16777216", ...NO_RENDER }));
    const response = await get();
    expect(response.status).toBe(200);
    expect((await bodyOf(response)).pending).toMatchObject({
      status: "uploading", expired: true, uploadedBytes: 16_777_216, renderStatus: null, error: null,
    });
    expect(routeSteps(run)).toEqual(READ_ONLY);
    expect(run.requests).toEqual([]);
  });
});

describe("GET /api/media/lessons/<lessonId>/: the renders a read leaves alone", () => {
  it.each<readonly [string, Row]>([
    ["a submitted render checked in the last 15 seconds", { render_claimable: false }],
    ["a queued render inside its 10 minutes", { render_status: "queued", render_job_id: null, render_claimable: false }],
    ["a failed render", { pending_status: "failed", render_status: "error", render_error_code: "job_error", render_claimable: false }],
    ["a canceled render", { pending_status: "failed", render_status: "canceled", render_error_code: "job_canceled", render_claimable: false }],
    ["an upload with no render yet", { pending_status: "uploading", ...NO_RENDER }],
  ])("reconciles nothing for %s: no claim, no AWS call", async (_label, changes) => {
    const run = withState(stateRow(changes));
    expect((await get()).status).toBe(200);
    expect(routeSteps(run)).toEqual(READ_ONLY);
    expect(run.requests).toEqual([]);
  });

  it("reconciles nothing for a live video whose newest render is its current one, or whose new version was checked in the last 15 seconds", async () => {
    // A current render is complete; this one is submitted with its claim free, so only the rule that
    // the new version isn't the current render keeps the read quiet.
    for (const row of [newVersionRow({ live_render_id: OTHER_RENDER_ID }), newVersionRow({ live_render_claimable: false })]) {
      resetPool();
      resetMediaSettingsForTests();
      const run = withState(row);
      expect((await bodyOf(await get())).pending).toBeNull();
      expect(routeSteps(run)).toEqual(READ_ONLY);
      expect(run.requests).toEqual([]);
    }
  });
});

// The TK design's T10: a take the recorder trimmed goes live on an edit render with no full-length copy. The read
// that makes it live queues the copy, once the render reconcile is done and before the answer, and every read says
// whether Edit video waits for it. copy-render.test.ts and copy-jobs.test.ts cover the queue and the job themselves.
describe("GET /api/media/lessons/<lessonId>/: a trimmed take's full-length copy", () => {
  /** The trimmed take pending, its first version, an edit, submitted with its claim free; no live video yet. */
  const pendingTake = (): Row => stateRow({
    live_status: null, live_source: null, live_file_name: null, live_duration_ms: null, pending_source: "recording", pending_file_name: "take 2.webm",
  });
  /** The trimmed take live, with its copy submitted and checked in the last 15 seconds, as a read just after the queue finds it. */
  const copyMade = (): Row => copyRow({ live_current_render_id: RENDER_ID, live_render_id: OTHER_RENDER_ID, live_render_claimable: false });
  const copySteps = (run: Run): readonly string[] => routeSteps(run).filter((step) => step.startsWith("COPY_") || step === CREATE_JOB);
  const ROLLED_BACK = ["BEGIN", "COPY_LESSON", "COPY_ASSET", "COPY_COUNTS", "ROLLBACK"];

  it("queues the copy on the read whose reconcile made the trimmed take live, after it reads again; the next read only reports it", async () => {
    let attached = false;
    let queued = false;
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies(), COPY_JOB_CREATED], {
      claims: [true, true],
      answers: [
        ...copyAnswers(),
        [SQL.attach, () => { attached = true; return []; }],
        [COPY_SQL.insert, () => { queued = true; return []; }],
        [STATE, () => [queued ? copyMade() : attached ? trimmedLiveRow() : pendingTake()]],
      ],
    });
    const response = await get();
    expect(response.status).toBe(200);
    expect((await bodyOf(response)).live).toMatchObject({ assetId: ASSET_ID, durationMs: 747_000, edited: true, editWaits: true, newVersion: null });
    const steps = routeSteps(run);
    expect(steps.slice(steps.lastIndexOf("STATE"))).toEqual(["STATE", ...QUEUE_COPY]);
    // A transcode with no edit, queued, and its render row in the owner's name after go-live's attach row.
    expect(run.client.calls.find((call) => call.sql.includes(COPY_SQL.insert))?.params.slice(1, 5)).toEqual([ASSET_ID, "transcode", null, "queued"]);
    const audits = run.client.calls.filter((call) => call.sql.includes(SQL.audit)).map((call) => call.params[1]);
    expect(audits).toEqual([["attach"], ["render"]]);
    // The copy's own job: the 360p rung and the M4A, with no posters (T5).
    const sent = run.requests.at(-1)?.body ?? "";
    expect([sent.includes('"nameModifier":"_360p"'), sent.includes('"nameModifier":"_720p"'), sent.includes("Posters")]).toEqual([true, false, false]);
    await get();
    expect(copySteps(run)).toEqual(["COPY_LESSON", "COPY_ASSET", "COPY_COUNTS", "COPY_INSERT", CREATE_JOB]);
    expect(routeSteps(run).slice(-READ_ONLY.length)).toEqual(READ_ONLY);
    expect(output.lines()).toEqual([]);
  });

  it("makes a file's first version live with no copy step: that transcode is its copy, so Edit video doesn't wait", async () => {
    const run = setUp(mockClientOptions, [completeJob(), ...outputReplies()], { answers: readsAround(SQL.attach, stateRow(), wentLiveRow()) });
    expect((await bodyOf(await get())).live).toMatchObject({ assetId: ASSET_ID, editWaits: false });
    expect([copySteps(run), routeSteps(run).slice(-2)]).toEqual([[], ["COMMIT", "STATE"]]);
  });

  it.each<readonly [string, Row, boolean]>([
    ["a trimmed take while its copy is made", copyMade(), true],
    ["a trimmed take once its copy is made", copyRow({ live_render_status: "complete", live_has_copy: true, live_render_claimable: false }), false],
    ["a file's first version, its own copy", stateRow(NO_PENDING), false],
    ["a trimmed take that isn't ready", copyRow({ live_status: "quarantined", live_render_claimable: false }), false],
    ["a live video with no current render", copyRow({ live_current_render_id: null, live_current_kind: null, live_render_claimable: false }), false],
  ])("says whether Edit video waits for the copy, with a read that queues nothing: %s", async (_label, row, editWaits) => {
    const run = withState(row);
    const response = await get();
    const body = await bodyOf(response);
    expect([response.status, body.live?.editWaits]).toEqual([200, editWaits]);
    expect(routeSteps(run)).toEqual(READ_ONLY);
    // The browser's reader on the route's real answer (the TK design's T13): it keeps editWaits only as true, which the
    // Record and Upload video tabs draw. If this fails, the route and the reader disagree; the reader must not be loosened.
    const live = readLessonStatus(body)?.live;
    expect([live === null || live === undefined, live?.editWaits]).toEqual([false, editWaits ? true : undefined]);
  });

  it.each<readonly [string, Row]>([
    ["its copy is queued", copyRow({ live_render_status: "queued", live_render_job_id: null, live_render_claimable: false })],
    ["its copy is submitted", copyMade()],
    ["a new version is queued", trimmedLiveRow({
      live_render_id: OTHER_RENDER_ID, live_render_status: "queued", live_render_job_id: null, live_render_edit: { kept: KEPT },
    })],
  ])("queues no copy while a render of the trimmed take is queued or submitted: %s", async (_label, row) => {
    const run = withState(row, copyAnswers());
    await get();
    expect(routeSteps(run)).toEqual(READ_ONLY);
  });

  it("asks again for a copy that failed, and the queue's refusal writes nothing and sends nothing until the wait is over", async () => {
    const failed = copyMade();
    const run = withState({ ...failed, live_render_status: "error" }, copyAnswers(copyCounts({ copies_today: "1", copies_lately: "1" })));
    const response = await get();
    expect([response.status, (await bodyOf(response)).live?.editWaits]).toEqual([200, true]);
    expect(routeSteps(run)).toEqual([...READ_ONLY, ...ROLLED_BACK]);
    expect([run.requests, output.lines()]).toEqual([[], []]);
  });

  it.each<readonly [string, Answers, string]>([
    ["the database failing", [[COPY_SQL.counts, new Error("connection to db.internal:5432 reset")]], "Error"],
    ["a damaged count", copyAnswers(copyCounts({ copies: "lots" })), "TypeError"],
  ])("logs a copy step that fails by the error's name alone after %s, and still answers 200", async (_label, answers, name) => {
    withState(trimmedLiveRow(), [...answers, ...copyAnswers()]);
    const response = await get();
    expect([response.status, (await bodyOf(response)).live?.editWaits]).toEqual([200, true]);
    expect(logged()).toEqual([{ event: "media_copy_failed", route: "lesson_status", error: name }]);
    expect(output.lines().join("\n")).not.toMatch(/db\.internal|lots/);
  });
});
