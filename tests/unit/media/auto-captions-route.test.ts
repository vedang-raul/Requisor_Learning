// Try again's route, POST /api/media/lessons/<lessonId>/auto-captions/ (plan task 5.3b): a tutor
// who may change the live video's captions makes one new automatic-captions job row after a failed
// job, or the first one for a video with none, and the next status read starts it. The route calls
// no AWS, so every AWS client gets a stand-in handler that expects no request. The checks run in
// the caption PUT's order: the dev guard, the session, the lesson id, the settings, the captions
// switch, who may manage the lesson, the rate limit, the body, the live video and who may manage
// it. The job records are 5.3a's caption-jobs.ts, mocked with stand-ins that keep its constants and
// write their step on the timeline beside the statements, since 5.3a's own tests pin its SQL.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));
jest.mock("@/lib/server/media/caption-jobs", () => ({
  ...jest.requireActual<typeof import("@/lib/server/media/caption-jobs")>("@/lib/server/media/caption-jobs"),
  latestCaptionJob: jest.fn(),
  createCaptionJob: jest.fn(),
}));

import { createHash } from "node:crypto";
import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/lessons/[lessonId]/auto-captions/route";
import {
  createCaptionJob, latestCaptionJob, type CaptionJobRecord, type CaptionJobStart, type CaptionJobStatus,
} from "@/lib/server/media/caption-jobs";
import { resetMediaSettingsForTests } from "@/lib/server/media/settings";
import { OWNER, assetRow, colleague, courseRow, learner, owner } from "./fixtures/authorization";
import { jobRecord } from "./fixtures/caption-job";
import { ASSET_ID } from "./fixtures/hls-playlists";
import { LESSON, SQL, captureConsole, editedLiveRow, liveRow, signIn, useRouteEnvironment } from "./fixtures/playback";
import { callWith, fakeClient, fold, poolConnect, poolQuery, resetPool, type Answers, type FakeClient, type Row } from "./fixtures/repository";
import { TEST_CREDENTIALS, capturingHandler, isolateAwsEnvironment, type CapturedRequest, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";

// The real clients.ts, with every AWS client factory given made-up credentials and a stand-in
// handler, so nothing can reach AWS and any request that tried would be recorded.
const mockClientOptions: { current: { credentials?: StaticCredentials; requestHandler?: CapturingHandler["handler"] } } = { current: {} };
jest.mock("@/lib/media/s3-client", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/s3-client")>("@/lib/media/s3-client");
  return { ...actual, createS3Client: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createS3Client(cfg, mockClientOptions.current)) };
});
jest.mock("@/lib/media/jobs", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/jobs")>("@/lib/media/jobs");
  return {
    ...actual,
    createMediaConvertClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createMediaConvertClient(cfg, mockClientOptions.current)),
  };
});
jest.mock("@/lib/media/transcribe", () => {
  const actual = jest.requireActual<typeof import("@/lib/media/transcribe")>("@/lib/media/transcribe");
  return {
    ...actual,
    createTranscribeClient: jest.fn((cfg: Pick<MediaConfig, "region">) => actual.createTranscribeClient(cfg, mockClientOptions.current)),
  };
});

isolateAwsEnvironment();
restoreSettingsVariables();
useRouteEnvironment();
const output = captureConsole();

// Every handler a test made: none may get a request, since the route calls no AWS.
let handlers: (readonly CapturedRequest[])[] = [];

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
  jest.mocked(latestCaptionJob).mockReset();
  jest.mocked(createCaptionJob).mockReset();
  const capture = capturingHandler();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: capture.handler };
  handlers = [capture.requests];
  useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto" });
});

afterEach(() => {
  expect(handlers.map((requests) => requests.length)).toEqual(handlers.map(() => 0));
});

const NO_STORE = "private, no-store";
const NO_SUCH_LESSON = { error: "No such lesson." };
const CAPTIONS_OFF = { error: "Captions are switched off.", code: "captions_off" };
const AUTO_OFF = { error: "Automatic captions are switched off.", code: "auto_captions_off" };
const NOT_JSON = { error: "The request must be JSON." };
const NOT_EMPTY = { error: "The request must be an empty JSON object." };
const TOO_LARGE = { error: "The request is too large." };
const NOT_READY = { error: "Automatic captions can be made once the lesson's video is ready.", code: "wrong_state" };
const NOT_THE_UPLOADER = { error: "Only the video's uploader or a university admin can change its captions.", code: "caption_not_uploader" };
const BEING_MADE = { error: "Automatic captions are being made for this video.", code: "auto_captions_active" };
const ALREADY = { error: "This video already has English captions, or had its automatic captions made.", code: "auto_captions_exists" };
const NOT_TODAY = { error: "Automatic captions can't be tried again for this video today.", code: "auto_captions_limit" };
const UNAVAILABLE = { error: "Lecture video is not available right now." };
/** The 202's body: a made job is starting, so it is being made and can't be tried again. */
const MAKING = { autoCaptions: { state: "making", language: "en", canTryAgain: false } };

/** The newest job before Try again: Transcribe failed it. */
const FAILED_JOB = jobRecord({ status: "failed", errorCode: "transcribe_failed" });
/** createCaptionJob's answer: one starting row for the caller. */
const CREATED: CaptionJobStart = { kind: "created", job: jobRecord({ status: "starting", startedBy: OWNER }) };

/** A substring of each statement the route runs, under the name its timeline step takes. */
const STATEMENTS = Object.freeze({
  manageLesson: "SELECT c.owner_user_id, c.university_id FROM course_lessons",
  limit: SQL.limit,
  retry: SQL.retry,
  live: SQL.live,
  manageAsset: "SELECT owner_user_id, university_id, deleted_at FROM media_assets",
});
/** The steps of every request that passes the gates, before the job reads. */
const GATES_PASSED: readonly string[] = ["manageLesson", "limit", "live", "manageAsset"];

type DbSetup = {
  /** canManageLessonMedia's row, the lesson's course; null for a lesson in no course. */
  readonly course?: Row | null;
  /** Whether the shared limiter finds the person over the route's limit. */
  readonly limited?: boolean;
  /** getLiveMedia's row; null when the lesson has no playable live video. */
  readonly live?: Row | null;
  /** canManageAsset's row: the live asset's owner and university. */
  readonly owned?: Row | null;
};

/** The job stand-ins' answers: latestCaptionJob's record, and createCaptionJob's answer or the error it throws. */
type JobSetup = { readonly latest?: CaptionJobRecord | null; readonly made?: CaptionJobStart | Error };

const rowsOf = (row: Row | null): readonly Row[] => (row === null ? [] : [row]);

function answersFor({ course = courseRow(), limited = false, live = liveRow(), owned = assetRow() }: DbSetup): Answers {
  return [
    [STATEMENTS.manageLesson, rowsOf(course)],
    [STATEMENTS.limit, limited ? [] : [{ allowed: true, retry_ms: 0 }]],
    [STATEMENTS.retry, [{ retry_ms: 42_000 }]],
    [STATEMENTS.live, rowsOf(live)],
    [STATEMENTS.manageAsset, rowsOf(owned)],
  ];
}

type World = { readonly client: FakeClient; readonly timeline: readonly string[]; readonly requests: readonly CapturedRequest[] };
type Handle = CapturingHandler["handler"]["handle"];

/** Sets up the pool, the job stand-ins and AWS for one request: the statements and the job steps on one timeline. */
function setUp(db: DbSetup = {}, { latest = FAILED_JOB, made = CREATED }: JobSetup = {}): World {
  const timeline: string[] = [];
  const client = fakeClient(answersFor(db));
  const query = async (sql: string, params?: readonly unknown[]) => {
    timeline.push(fold(sql));
    return client.query(sql, params);
  };
  poolQuery.mockImplementation(query);
  poolConnect.mockResolvedValue({ query, release: client.release });
  jest.mocked(latestCaptionJob).mockImplementation(async () => {
    timeline.push("latestCaptionJob");
    return latest;
  });
  jest.mocked(createCaptionJob).mockImplementation(async () => {
    timeline.push("createCaptionJob");
    if (made instanceof Error) throw made;
    return made;
  });
  const capture = capturingHandler();
  const handle: Handle = async (request) => {
    timeline.push(`aws:${request.method} ${request.hostname}`);
    return capture.handler.handle(request);
  };
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: { handle } };
  handlers.push(capture.requests);
  // clients.ts builds its clients once per settings object, so the settings are read afresh and
  // this world's handler is the one any request would reach.
  resetMediaSettingsForTests();
  return { client, timeline, requests: capture.requests };
}

const NAMED: readonly (readonly [string, string])[] = Object.entries(STATEMENTS);
/** The timeline with each statement named by the key it holds; the job steps as they are. */
const steps = (world: World): readonly string[] => world.timeline.map((step) => NAMED.find(([, key]) => step.includes(key))?.[0] ?? step);

type Target = { readonly lessonId?: string; readonly host?: string; readonly type?: string };
const ORIGIN = "http://localhost:3000";

/** A POST to the route with the body as it is sent: {} unless a test says. */
const post = (body = "{}", { lessonId = LESSON, host = "localhost:3000", type = "application/json" }: Target = {}): Promise<Response> =>
  POST(
    new Request(`${ORIGIN}/api/media/lessons/${lessonId}/auto-captions/`, { method: "POST", headers: { host, "content-type": type }, body }),
    { params: Promise.resolve({ lessonId }) },
  );

const answerOf = async (response: Response): Promise<readonly unknown[]> =>
  [response.status, response.headers.get("Cache-Control"), await response.json()];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const accountKey = (userId: number): string => createHash("sha256").update(String(userId)).digest("hex");

describe("POST /api/media/lessons/<lessonId>/auto-captions/", () => {
  it("starts automatic captions again after a failed job: one starting row for the caller, 202 with the automatic part, no AWS call", async () => {
    const world = setUp();
    expect(await answerOf(await post())).toEqual([202, NO_STORE, MAKING]);
    expect(jest.mocked(latestCaptionJob).mock.calls).toEqual([[ASSET_ID]]);
    // writeDefaults joined on purpose (FB-LANGS C5): translation's switch, off here, as in the app until it is switched on.
    expect(jest.mocked(createCaptionJob).mock.calls).toEqual([[{ assetId: ASSET_ID, startedBy: owner.userId, writeDefaults: false }]]);
    expect(steps(world)).toEqual([...GATES_PASSED, "latestCaptionJob", "createCaptionJob"]);
    expect(world.requests).toEqual([]);
    expect(output.lines()).toEqual([]);
  });

  type Arranged = { readonly db?: DbSetup; readonly body?: string; readonly target?: Target };
  // The status, Cache-Control, Retry-After and body of each refusal: requireAccess's answers and the
  // app's 429 carry no Cache-Control, and every refusal of the route's own carries no-store.
  type GateRow = readonly [string, () => Arranged, readonly unknown[], readonly string[]];
  const bodyRow = (body: string): GateRow => [`the body ${body}`, () => ({ body }), [400, NO_STORE, null, NOT_EMPTY], ["manageLesson", "limit"]];
  const GATES: readonly GateRow[] = [
    ["a request the dev guard refuses", () => ({ target: { host: "evil.example:3000" } }),
      [503, NO_STORE, null, { error: "Lecture video is not available on this server." }], []],
    ["no session", () => (signIn(null), {}), [401, null, null, { error: "Unauthorized" }], []],
    ["a learner", () => (signIn(learner), {}), [403, null, null, { error: "Forbidden" }], []],
    ["a lesson id that isn't one", () => ({ target: { lessonId: "x/y" } }), [400, NO_STORE, null, { error: "Invalid lesson id." }], []],
    ["the pipeline switched off", () => (useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" }), {}),
      [503, NO_STORE, null, { error: "Lecture video is switched off." }], []],
    ["captions off", () => (useSettingsInProcessEnv({ MEDIA_CAPTIONS: "off" }), {}), [503, NO_STORE, null, CAPTIONS_OFF], []],
    ["captions upload", () => (useSettingsInProcessEnv({ MEDIA_CAPTIONS: "upload" }), {}), [409, NO_STORE, null, AUTO_OFF], []],
    ["a lesson in no course", () => ({ db: { course: null } }), [404, NO_STORE, null, NO_SUCH_LESSON], ["manageLesson"]],
    ["a person over the limit", () => ({ db: { limited: true } }),
      [429, null, "42", { error: "Too many requests. Please wait a moment before trying again." }], ["manageLesson", "limit", "retry"]],
    ["a body sent as text/plain", () => ({ target: { type: "text/plain" } }), [400, NO_STORE, null, NOT_JSON], ["manageLesson", "limit"]],
    ["a body that isn't JSON", () => ({ body: "{" }), [400, NO_STORE, null, NOT_JSON], ["manageLesson", "limit"]],
    ...['{"retry":true}', "[]", '"x"', "null", '{"__proto__":{}}'].map(bodyRow),
    ["no playable live video", () => ({ db: { live: null } }), [409, NO_STORE, null, NOT_READY], ["manageLesson", "limit", "live"]],
    ["the course's owner, when someone else uploaded the video",
      () => (signIn(colleague), { db: { course: courseRow({ owner_user_id: colleague.userId }) } }),
      [403, NO_STORE, null, NOT_THE_UPLOADER], GATES_PASSED],
  ];

  it.each<GateRow>(GATES)("refuses in the gates' order, each before anything after it runs: %s", async (_label, arrange, answer, ran) => {
    const { db, body, target } = arrange();
    const world = setUp(db);
    const response = await post(body, target);
    const headers = [response.headers.get("Cache-Control"), response.headers.get("Retry-After")];
    expect([response.status, ...headers, await response.json()]).toEqual(answer);
    expect(steps(world)).toEqual(ran);
    expect(latestCaptionJob).not.toHaveBeenCalled();
    expect(createCaptionJob).not.toHaveBeenCalled();
  });

  it("limits each person to 10 caption writes a minute, in the scope the caption PUT and DELETE share, keyed by a hash of the user id", async () => {
    const world = setUp({ limited: true });
    const response = await post();
    expect([response.status, response.headers.get("Retry-After"), response.headers.get("Cache-Control")]).toEqual([429, "42", null]);
    expect(callWith(world.client, STATEMENTS.limit).params).toEqual(["media:caption-write", accountKey(owner.userId), 10, 60_000]);
    // Nothing runs after the limiter's own two statements.
    expect(steps(world)).toEqual(["manageLesson", "limit", "retry"]);
  });

  it("reads a body of exactly 1024 bytes, and answers 413 to one byte more, before reading the live video", async () => {
    const world = setUp();
    expect(await answerOf(await post(`{${" ".repeat(1022)}}`))).toEqual([202, NO_STORE, MAKING]);
    expect(steps(world)).toEqual([...GATES_PASSED, "latestCaptionJob", "createCaptionJob"]);
    const over = setUp();
    expect(await answerOf(await post(`{${" ".repeat(1023)}}`))).toEqual([413, NO_STORE, TOO_LARGE]);
    expect(steps(over)).toEqual(["manageLesson", "limit"]);
    expect(createCaptionJob).toHaveBeenCalledTimes(1);
  });

  // The job reads the full-length copy, so its captions are in the original's time and are re-timed
  // on read like any other file (5.3c): an edit is no reason to refuse Try again.
  it("starts a job on an edited live video too, with the same 202", async () => {
    const world = setUp({ live: editedLiveRow() });
    expect(await answerOf(await post())).toEqual([202, NO_STORE, MAKING]);
    expect(steps(world)).toEqual([...GATES_PASSED, "latestCaptionJob", "createCaptionJob"]);
    // A well-formed edit, so its cut list reads without a refusal line (review S1, R2).
    expect(output.lines()).toEqual([]);
  });

  it.each<readonly [CaptionJobStatus, Readonly<Record<string, unknown>>]>([
    ["starting", BEING_MADE],
    ["submitted", BEING_MADE],
    ["complete", ALREADY],
    ["no_speech", ALREADY],
    ["held", ALREADY],
    ["skipped", ALREADY],
  ])("refuses a running job and one that ended any way but failed, without a new row: %s", async (status, body) => {
    const world = setUp({}, { latest: jobRecord({ status }) });
    expect(await answerOf(await post())).toEqual([409, NO_STORE, body]);
    expect(steps(world)).toEqual([...GATES_PASSED, "latestCaptionJob"]);
    expect(createCaptionJob).not.toHaveBeenCalled();
  });

  it.each<readonly [string, CaptionJobStart, Readonly<Record<string, unknown>>]>([
    ["active", { kind: "active" }, BEING_MADE],
    ["has_captions", { kind: "has_captions" }, ALREADY],
    ["limit", { kind: "limit", retryAfterMs: 3_600_000 }, NOT_TODAY],
    ["not_ready", { kind: "not_ready" }, NOT_READY],
    ["no_copy", { kind: "no_copy" }, NOT_READY],
  ])("answers createCaptionJob's refusals by code: %s", async (_kind, made, body) => {
    const world = setUp({}, { made });
    const response = await post();
    expect([response.headers.get("Retry-After"), ...(await answerOf(response))]).toEqual([null, 409, NO_STORE, body]);
    expect(steps(world)).toEqual([...GATES_PASSED, "latestCaptionJob", "createCaptionJob"]);
  });

  it("makes the first job for a video with none, as the next read would", async () => {
    const world = setUp({}, { latest: null });
    expect(await answerOf(await post())).toEqual([202, NO_STORE, MAKING]);
    // writeDefaults joined on purpose (FB-LANGS C5), as in the first test.
    expect(jest.mocked(createCaptionJob).mock.calls).toEqual([[{ assetId: ASSET_ID, startedBy: owner.userId, writeDefaults: false }]]);
    expect(steps(world)).toEqual([...GATES_PASSED, "latestCaptionJob", "createCaptionJob"]);
  });

  // FB-LANGS C5 (design 3.3): with translation on, a POST that makes a video's first job writes its caption languages'
  // defaults in the job's transaction. createCaptionJob tells a first job from Try again under the asset's lock, so
  // the route hands it the switch alone, for either, and the answer is the same.
  it.each<readonly [string, CaptionJobRecord | null]>([
    ["the first job for a video with none", null],
    ["Try again after a failed job", FAILED_JOB],
  ])("hands translation's switch to the job while it is on: %s", async (_label, latest) => {
    useSettingsInProcessEnv({ MEDIA_CAPTIONS: "auto", MEDIA_CAPTION_TRANSLATE: "on" });
    const world = setUp({}, { latest });
    expect(await answerOf(await post())).toEqual([202, NO_STORE, MAKING]);
    expect(jest.mocked(createCaptionJob).mock.calls).toEqual([[{ assetId: ASSET_ID, startedBy: owner.userId, writeDefaults: true }]]);
    expect(steps(world)).toEqual([...GATES_PASSED, "latestCaptionJob", "createCaptionJob"]);
    expect(output.lines()).toEqual([]);
  });

  it("answers the generic 500 when the job module fails, logging the error's name alone", async () => {
    setUp({}, { made: new Error("connection to db.internal:5432 refused") });
    expect(await answerOf(await post())).toEqual([500, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "auto_captions", error: "Error" }]);
    expect(output.lines().join("\n")).not.toContain("db.internal");
  });

  it("is a Node route with POST alone", async () => {
    const route = await import("@/app/api/media/lessons/[lessonId]/auto-captions/route");
    expect(Object.keys(route).sort()).toEqual(["POST", "runtime"]);
    expect(route.runtime).toBe("nodejs");
  });
});
