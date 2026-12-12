// POST /api/media/assets/<assetId>/renders/ with MediaConvert (build 2.6c; plan task 2.6; pre-flight
// C44 and C45): the retry of a failed first transcode. One transaction locks the lesson's media row
// and the asset, counts the asset's renders, and takes it back to processing with a new render,
// its own content key and a render row; the job starts after the COMMIT (P15). A running render, a
// video that hasn't failed, one no lesson waits for, a live one (which only an edit with kept parts
// changes, renders-edit-flow.test.ts) and an 11th render in 24 hours are each refused, writing
// nothing. renders-route.test.ts covers the gate.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { ContentKeyError, parseWrapSecrets, unwrapContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { isUuid } from "@/lib/media/keys";
import type { AssetStatus, MediaConfig, RenderStatus } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/assets/[assetId]/renders/route";
import { POST as completePost } from "@/app/api/media/uploads/[assetId]/complete/route";
import { owner } from "./fixtures/authorization";
import { JOB_ID } from "./fixtures/mediaconvert";
import { CONTENT_KEY, REPLACEMENT_ASSET_ID, captureConsole, currentSettings, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OTHER_RENDER, OWNER, RENDER, resetPool, type Answers } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { COMPLETED_REPLY, JOB_CREATED, JOB_REFUSED, listedReply, reportOf, sniffReply, storedOf } from "./fixtures/upload-replies";
import { RENDER_SQL, renderState, type RenderState } from "./fixtures/upload-renders";
import {
  OTHER_LESSONS, assetState, bodyOf, keyOf, liveFor, noAwsInsideTransactions, paramsOf, pendingFor, rendersRequest, startState, stepRequest,
  useWorld, type S3Log, type World, type WorldOptions, type WorldState,
} from "./fixtures/upload-routes";

// Rule 16: the real clients.ts, with both AWS client factories given made-up credentials and a
// capturing handler, so nothing can reach AWS and any request that tried would be recorded.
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

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NO_STORE = "private, no-store";
const CREATE_JOB = "mc:CreateJob";
const CREATE_JOB_FAILED = "The video couldn't be sent for processing. Try again.";
const IN_PROGRESS = { error: "This video is already being processed.", code: "render_in_progress" };
const NOT_RETRYABLE = { error: "Only a video that failed to process can be tried again.", code: "not_retryable" };
const NOT_PENDING = { error: "This video was replaced or removed from its lesson.", code: "not_pending" };
/** The first render's content key, wrapped for its own id. */
const WRAPPED = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), RENDER);

/** A render of the asset that CreateJob refused, made the given time ago. */
const refused = (id: string = RENDER, ageMs = 0): RenderState =>
  renderState(id, ASSET, WRAPPED, { status: "error", errorCode: "create_job_failed", errorMessage: CREATE_JOB_FAILED, ageMs });

/** The lesson's pending upload in the status given (failed unless given), with the renders given. */
const pendingIn = (status: AssetStatus = "failed", renders: readonly RenderState[] = [refused()]): WorldState =>
  startState({ assets: [assetState(ASSET, status)], links: [pendingFor(ASSET)], renders });

/** Renders of the asset made the given numbers of hours ago, each with its own id. */
const rendersAged = (hours: readonly number[]): readonly RenderState[] =>
  hours.map((age, index) => refused(`${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`, age * HOUR_MS));

function setUp(state: WorldState, replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const call = (): Promise<Response> => POST(rendersRequest(ASSET), paramsOf(ASSET));
const statusOf = (world: World): AssetStatus | undefined => world.state().assets.find((asset) => asset.id === ASSET)?.status;
const rendersOf = (world: World): readonly (readonly [string, RenderStatus, string | null])[] =>
  world.state().renders.map(({ id, status, jobId }) => [id, status, jobId]);
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

async function answerOf(response: Response): Promise<readonly unknown[]> {
  return [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
}

/** A refusal: the answer, no AWS call, and the state as it was. */
async function expectRefused(world: World, s3: S3Log, start: WorldState, status: number, body: unknown, events: readonly string[]): Promise<void> {
  expect(await answerOf(await call())).toEqual([status, NO_STORE, body]);
  expect([world.events, s3.requests, world.state()]).toEqual([events, [], start]);
  expect(noAwsInsideTransactions(world.events)).toBe(true);
}

describe("POST /api/media/assets/<assetId>/renders/: a retry", () => {
  it("is accepted after CreateJob refused the upload's first job, and the new job runs", async () => {
    const start = startState({ assets: [assetState(ASSET, "uploading")], links: [pendingFor(ASSET)], parts: [1, 2, 3].map((n) => storedOf(ASSET, n)) });
    const { world } = setUp(start, [listedReply(), COMPLETED_REPLY, sniffReply("mp4"), JOB_REFUSED, JOB_CREATED]);
    const completed = await completePost(stepRequest("complete", ASSET, { reports: [reportOf(4)] }), paramsOf(ASSET));
    expect([(await bodyOf(completed)).body, statusOf(world)]).toEqual([{ status: "failed", error: CREATE_JOB_FAILED }, "failed"]);
    const before = world.events.length;
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([world.events.slice(before), statusOf(world)]).toEqual([["BEGIN", "COMMIT", CREATE_JOB], "processing"]);
    expect(world.state().renders.map(({ status, jobId }) => [status, jobId])).toEqual([["error", null], ["submitted", JOB_ID]]);
    expect(noAwsInsideTransactions(world.events)).toBe(true);
  });

  it("takes a failed video back to processing with a new render whose job runs, and records the render", async () => {
    const { world } = setUp(pendingIn(), [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([world.events, statusOf(world)]).toEqual([["BEGIN", "COMMIT", CREATE_JOB], "processing"]);
    const [, made] = world.state().renders;
    expect(rendersOf(world)).toEqual([[RENDER, "error", null], [made.id, "submitted", JOB_ID]]);
    expect(world.state().audit).toEqual([{ userId: OWNER, action: "render", assetId: ASSET, lessonId: LESSON, detail: null }]);
    expect(world.state().links).toEqual([pendingFor(ASSET)]);
    expect(noAwsInsideTransactions(world.events)).toBe(true);
  });

  it("gives the new render its own id and a new key, wrapped for that id alone, which its job carries", async () => {
    const { world, s3 } = setUp(pendingIn(), [JOB_CREATED]);
    await call();
    const [, made] = world.state().renders;
    const secrets = currentSettings().wrapSecrets;
    expect([isUuid(made.id), made.id === RENDER]).toEqual([true, false]);
    const key = unwrapContentKey(made.contentKeyWrapped, secrets, made.id);
    expect(key.equals(CONTENT_KEY)).toBe(false);
    expect(() => unwrapContentKey(made.contentKeyWrapped, secrets, RENDER)).toThrow(ContentKeyError);
    const body = String(s3.requests[0].body);
    expect((JSON.parse(body) as { readonly clientRequestToken?: unknown }).clientRequestToken).toBe(made.id);
    expect(body).toContain(`"staticKeyValue":"${key.toString("hex")}"`);
  });

  it("answers failed when CreateJob refuses the retry's job too: the new render is error and the video failed again", async () => {
    const { world } = setUp(pendingIn(), [JOB_REFUSED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "failed", error: CREATE_JOB_FAILED }]);
    expect([statusOf(world), world.state().renders.map(({ status }) => status)]).toEqual(["failed", ["error", "error"]]);
    expect(world.events).toEqual(["BEGIN", "COMMIT", CREATE_JOB, "BEGIN", "COMMIT"]);
    expect(noAwsInsideTransactions(world.events)).toBe(true);
    expect(logged()).toEqual([{ event: "media_create_job_failed", route: "renders" }]);
  });

  it("allows a 10th render in 24 hours: 9 made today, and older ones that no longer count", async () => {
    const { world } = setUp(pendingIn("failed", rendersAged([24, 30, 23, 20, 16, 12, 8, 6, 4, 2, 1])), [JOB_CREATED]);
    expect((await bodyOf(await call())).body).toEqual({ status: "processing" });
    expect([world.state().renders.length, statusOf(world), world.events]).toEqual([12, "processing", ["BEGIN", "COMMIT", CREATE_JOB]]);
  });

  it("is a 500 when the one-active-render index refuses the insert, which the locks make unreachable, and writes nothing", async () => {
    const unique = Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
    const start = pendingIn();
    const { world, s3 } = setUp(start, [], { overrides: [[RENDER_SQL.insert, unique]] });
    await expectRefused(world, s3, start, 500, { error: "Lecture video is not available right now." }, ["BEGIN", "ROLLBACK"]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "renders", error: "Error" }]);
  });
});

describe("POST /api/media/assets/<assetId>/renders/: refusals", () => {
  it.each<readonly [string, RenderStatus, AssetStatus]>([
    ["queued", "queued", "processing"],
    ["submitted", "submitted", "processing"],
    ["queued, beside a failed status", "queued", "failed"],
  ])("answers 409 render_in_progress while a render is %s, writing nothing", async (_label, renderStatus, assetStatus) => {
    const start = pendingIn(assetStatus, [refused(), renderState(OTHER_RENDER, ASSET, WRAPPED, { status: renderStatus })]);
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 409, IN_PROGRESS, ["BEGIN", "ROLLBACK"]);
  });

  it("answers a second click 409 render_in_progress once the first made its render", async () => {
    const { world } = setUp(pendingIn(), [JOB_CREATED]);
    expect((await call()).status).toBe(200);
    const after = world.state();
    expect(await answerOf(await call())).toEqual([409, NO_STORE, IN_PROGRESS]);
    expect([world.state(), world.events.slice(3)]).toEqual([after, ["BEGIN", "ROLLBACK"]]);
  });

  it.each<AssetStatus>(["awaiting_upload", "uploading", "uploaded", "processing", "rejected"])(
    "answers 409 not_retryable to a video that is %s and has no running render",
    async (status) => {
      const start = pendingIn(status, []);
      const { world, s3 } = setUp(start);
      await expectRefused(world, s3, start, 409, NOT_RETRYABLE, ["BEGIN", "ROLLBACK"]);
    },
  );

  it.each<readonly [string, WorldState]>([
    ["no lesson waits for it", startState({ assets: [assetState(ASSET, "failed")], renders: [refused()] })],
    ["another upload replaced it", startState({ assets: [assetState(ASSET, "failed")], links: [pendingFor(REPLACEMENT_ASSET_ID)], renders: [refused()] })],
    ["its lesson was deleted (C34)", { ...pendingIn(), lessons: pendingIn().lessons.filter((lesson) => lesson.id !== LESSON) }],
  ])("answers 409 not_pending when %s, before any transaction", async (_label, start) => {
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 409, NOT_PENDING, []);
  });

  it("answers 409 not_pending when a replace or a cancel commits between the read and the lock", async () => {
    const start = pendingIn();
    const { world, s3 } = setUp(start, [], { overrides: [["FOR UPDATE OF lm", []]] });
    await expectRefused(world, s3, start, 409, NOT_PENDING, ["BEGIN", "ROLLBACK"]);
  });

  // {} is the retry alone: a live video hasn't failed, and its edit takes kept parts.
  it("answers 409 not_retryable to the lesson's live video, before any transaction", async () => {
    const start = startState({ assets: [assetState(ASSET, "ready")], links: [liveFor(ASSET)] });
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 409, NOT_RETRYABLE, []);
  });

  it("answers 409 not_retryable to a video live on one lesson while another still lists it as pending", async () => {
    const start = startState({ assets: [assetState(ASSET, "ready")], links: [pendingFor(ASSET, OTHER_LESSONS[0]), liveFor(ASSET)] });
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 409, NOT_RETRYABLE, []);
  });

  it("answers 409 not_retryable when the video went live between the read and the lock", async () => {
    const start = pendingIn();
    const overrides: Answers = [["FOR UPDATE OF lm", [{ lesson_id: LESSON, live: true }]]];
    const { world, s3 } = setUp(start, [], { overrides });
    await expectRefused(world, s3, start, 409, NOT_RETRYABLE, ["BEGIN", "ROLLBACK"]);
  });

  it("answers the app's 429 once 10 renders were made in 24 hours, with the wait until the oldest is a day old", async () => {
    const start = pendingIn("failed", rendersAged([23, 22, 21, 20, 19, 18, 17, 16, 15, 14]));
    const { world, s3 } = setUp(start);
    const response = await call();
    const answer = [response.status, response.headers.get("Retry-After"), (await bodyOf(response)).body];
    expect(answer).toEqual([429, String((DAY_MS - 23 * HOUR_MS) / 1000), { error: "Too many requests. Please wait a moment before trying again." }]);
    expect([world.events, s3.requests, world.state()]).toEqual([["BEGIN", "ROLLBACK"], [], start]);
  });
});

// The TK design's T7: the retry of a trimmed take's failed first version makes it again as it was, an edit of the span
// it stored and the take's own, whose job clips the original to that span; held to today's cap inside the transaction.
describe("POST /api/media/assets/<assetId>/renders/: a retry of a trimmed take", () => {
  const SPAN = { startMs: 4000, endMs: 751_000 };
  const TAKE_EDIT = { kept: [SPAN], origin: "take" };
  const takeFailed = (): WorldState => startState({
    assets: [assetState(ASSET, "failed", { source: "recording", container: "webm", sourceKey: keyOf(ASSET, "webm") })],
    links: [pendingFor(ASSET)],
    renders: [{ ...refused(), kind: "edit", edit: TAKE_EDIT }],
  });
  type Sent = { readonly settings?: { readonly inputs?: readonly { readonly inputClippings?: unknown }[] } };
  const clipsSent = (s3: S3Log): unknown => (JSON.parse(String(s3.requests[0].body)) as Sent).settings?.inputs?.[0]?.inputClippings;

  it("makes the failed first version again as an edit of its span, the take's own, whose job clips to it", async () => {
    const { world, s3 } = setUp(takeFailed(), [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(world.state().renders.map(({ kind, edit, status }) => [kind, edit, status]))
      .toEqual([["edit", TAKE_EDIT, "error"], ["edit", TAKE_EDIT, "submitted"]]);
    expect(clipsSent(s3)).toEqual([{ startTimecode: "00:00:04:00", endTimecode: "00:12:30:29" }]);
    expect([statusOf(world), world.events]).toEqual(["processing", ["BEGIN", "COMMIT", CREATE_JOB]]);
  });

  it("makes a failed transcode's retry a transcode clipped at the cap, as before", async () => {
    const { s3 } = setUp(pendingIn(), [JOB_CREATED]);
    expect((await call()).status).toBe(200);
    expect(clipsSent(s3)).toEqual([{ endTimecode: "00:30:01:00" }]);
  });

  // The settings' cap went down to 600 s since the take was trimmed to 747 s: no job may read past it.
  it("answers 409 not_retryable, writing nothing and starting no job, when today's cap is under the span", async () => {
    useSettingsInProcessEnv({ MEDIA_MAX_DURATION_SECONDS: "600" });
    const start = takeFailed();
    const { world, s3 } = setUp(start, [JOB_CREATED]);
    await expectRefused(world, s3, start, 409, NOT_RETRYABLE, ["BEGIN", "ROLLBACK"]);
  });
});
