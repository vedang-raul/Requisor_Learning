// POST /api/media/assets/<assetId>/renders/ with the kept parts of a live video (E1, decisions 5 to
// 8): the edit render. One transaction locks the lesson's media row and the asset, counts the
// asset's renders, checks the parts against the first version's length, and makes a queued kind
// 'edit' render that stores them normalized, with its own content key and a render row. The asset
// stays ready on its current render, so learners keep it, and the job starts from the original after
// the COMMIT (P15). Kept parts for a pending upload, a second Apply, an asset that isn't ready, an
// 11th render in 24 hours and an end past the first version are each refused, writing nothing.
// renders-route.test.ts covers the gate and the body's own rules.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { ContentKeyError, parseWrapSecrets, unwrapContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { isUuid } from "@/lib/media/keys";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/assets/[assetId]/renders/route";
import { owner } from "./fixtures/authorization";
import { JOB_ID } from "./fixtures/mediaconvert";
import { CONTENT_KEY, captureConsole, currentSettings, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OTHER_RENDER, OWNER, RENDER, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables } from "./fixtures/settings";
import { JOB_CREATED, JOB_REFUSED } from "./fixtures/upload-replies";
import { renderState, type RenderState } from "./fixtures/upload-renders";
import {
  SQL, assetState, bodyOf, keyOf, liveFor, noAwsInsideTransactions, paramsOf, pendingFor, rendersRequest, startState, useWorld,
  type AssetState, type S3Log, type World, type WorldOptions, type WorldState,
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
const NOT_LIVE = { error: "Only a lesson's live video can be edited.", code: "edit_not_available" };
const NOT_READY = { error: "This video can't be edited right now.", code: "edit_not_available" };
const IN_PROGRESS = { error: "This video is already being processed.", code: "render_in_progress" };
const PAST_END = { error: "The kept parts run past the end of the video." };
/** The first render's content key, wrapped for its own id. */
const WRAPPED = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), RENDER);
const FIRST_LENGTH_MS = 600_000;
// The parts a tutor keeps: the first two touch, so the render stores and the job renders two.
const SENT = [{ startMs: 0, endMs: 60_000 }, { startMs: 60_000, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];
const NORMALIZED = [{ startMs: 0, endMs: 61_500 }, { startMs: 120_000, endMs: 180_250 }];
type Span = { readonly startMs: number; readonly endMs: number };

/** The asset's first transcode: complete, FIRST_LENGTH_MS long, made two days ago. */
const firstRender = (changes: Partial<RenderState> = {}): RenderState =>
  renderState(RENDER, ASSET, WRAPPED, { status: "complete", jobId: "1671476818694-first1", durationMs: FIRST_LENGTH_MS, ageMs: 2 * DAY_MS, ...changes });

/** The lesson's live video: ready on its current render (the first transcode unless given), with the renders given. */
const liveIn = (renders: readonly RenderState[] = [firstRender()], asset: Partial<AssetState> = {}): WorldState => startState({
  assets: [assetState(ASSET, "ready", { uploadId: null, currentRenderId: RENDER, ...asset })], links: [liveFor(ASSET)], renders,
});

function setUp(state: WorldState, replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const call = (kept: readonly Span[] = SENT): Promise<Response> => POST(rendersRequest(ASSET, { kept }), paramsOf(ASSET));
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const madeOf = (world: World): RenderState => world.state().renders[world.state().renders.length - 1];

async function answerOf(response: Response): Promise<readonly unknown[]> {
  return [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
}

/** A refusal: the answer, no AWS call, and the state as it was. */
async function expectRefused(world: World, s3: S3Log, start: WorldState, status: number, body: unknown, events: readonly string[], kept?: readonly Span[]): Promise<void> {
  expect(await answerOf(await call(kept))).toEqual([status, NO_STORE, body]);
  expect([world.events, s3.requests, world.state()]).toEqual([events, [], start]);
  expect(noAwsInsideTransactions(world.events)).toBe(true);
}

type SentJob = { readonly clientRequestToken?: unknown; readonly settings?: { readonly inputs?: readonly { readonly inputClippings?: unknown; readonly fileInput?: unknown }[] } };
const jobOf = (s3: S3Log): SentJob => JSON.parse(String(s3.requests[0].body)) as SentJob;

describe("POST /api/media/assets/<assetId>/renders/: an edit of the live video", () => {
  it("makes an edit render of the live video", async () => {
    const start = liveIn();
    const { world, s3 } = setUp(start, [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(world.events).toEqual(["BEGIN", "COMMIT", CREATE_JOB]);
    const made = madeOf(world);
    expect([world.state().renders.length, made.kind, made.status, made.jobId, made.edit]).toEqual([2, "edit", "submitted", JOB_ID, { kept: NORMALIZED }]);
    expect(world.state().audit).toEqual([{ userId: OWNER, action: "render", assetId: ASSET, lessonId: LESSON, detail: null }]);
    // The asset stays ready on its first render, so learners keep it while the edit renders.
    expect([world.state().assets, world.state().links]).toEqual([start.assets, start.links]);
    expect(ran(world.client, SQL.moveAsset)).toBe(false);
    // One clip per kept part, both ends included: a start rounds down to its frame, an end up.
    expect(jobOf(s3).settings?.inputs?.[0]?.inputClippings).toEqual([
      { startTimecode: "00:00:00:00", endTimecode: "00:01:01:14" }, { startTimecode: "00:02:00:00", endTimecode: "00:03:00:07" },
    ]);
    expect(noAwsInsideTransactions(world.events)).toBe(true);
  });

  it("the edit render's own id and new key, wrapped for that id alone", async () => {
    const { world, s3 } = setUp(liveIn(), [JOB_CREATED]);
    await call();
    const made = madeOf(world);
    const secrets = currentSettings().wrapSecrets;
    expect([isUuid(made.id), made.id === RENDER]).toEqual([true, false]);
    const key = unwrapContentKey(made.contentKeyWrapped, secrets, made.id);
    expect(key.equals(CONTENT_KEY)).toBe(false);
    expect(() => unwrapContentKey(made.contentKeyWrapped, secrets, RENDER)).toThrow(ContentKeyError);
    const job = jobOf(s3);
    expect(job.clientRequestToken).toBe(made.id);
    expect(String(s3.requests[0].body)).toContain(`"staticKeyValue":"${key.toString("hex")}"`);
    // From the original, never from the current render's outputs.
    expect(job.settings?.inputs?.[0]?.fileInput).toBe(`s3://test-originals/${keyOf(ASSET)}`);
  });

  it("a refused CreateJob fails only the edit", async () => {
    const start = liveIn();
    const { world } = setUp(start, [JOB_REFUSED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "failed", error: CREATE_JOB_FAILED }]);
    const made = madeOf(world);
    expect([made.kind, made.status, made.errorCode]).toEqual(["edit", "error", "create_job_failed"]);
    // failRender's asset move, from processing only, finds the ready asset nowhere on its edge.
    expect(world.state().assets).toEqual(start.assets);
    expect(world.events).toEqual(["BEGIN", "COMMIT", CREATE_JOB, "BEGIN", "COMMIT"]);
    expect(noAwsInsideTransactions(world.events)).toBe(true);
    expect(logged()).toEqual([{ event: "media_create_job_failed", route: "renders" }]);
  });
});

describe("POST /api/media/assets/<assetId>/renders/: an edit refused", () => {
  it("kept parts for a pending upload", async () => {
    const start = startState({ assets: [assetState(ASSET, "failed")], links: [pendingFor(ASSET)] });
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 409, NOT_LIVE, []);
  });

  it("a second Apply while the first renders", async () => {
    const { world } = setUp(liveIn(), [JOB_CREATED]);
    expect((await call()).status).toBe(200);
    const after = world.state();
    expect(await answerOf(await call())).toEqual([409, NO_STORE, IN_PROGRESS]);
    expect([world.state(), world.events.slice(3)]).toEqual([after, ["BEGIN", "ROLLBACK"]]);
  });

  it("a live asset that isn't ready or has no current render", async () => {
    for (const asset of [{ status: "quarantined" as const }, { currentRenderId: null }]) {
      const start = liveIn([firstRender()], asset);
      const { world, s3 } = setUp(start);
      await expectRefused(world, s3, start, 409, NOT_READY, ["BEGIN", "ROLLBACK"]);
    }
  });

  it("the app's 429 at 10 renders in 24 hours, the first transcode and earlier edits counted", async () => {
    const edits = [22, 20, 18, 16, 14, 12, 10, 8, 6].map((hours, index) =>
      renderState(`${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`, ASSET, WRAPPED, { kind: "edit", status: "error", ageMs: hours * HOUR_MS }));
    const start = liveIn([firstRender({ ageMs: 23 * HOUR_MS }), ...edits]);
    const { world, s3 } = setUp(start);
    const response = await call();
    const answer = [response.status, response.headers.get("Retry-After"), (await bodyOf(response)).body];
    expect(answer).toEqual([429, String((DAY_MS - 23 * HOUR_MS) / 1000), { error: "Too many requests. Please wait a moment before trying again." }]);
    expect([world.events, s3.requests, world.state()]).toEqual([["BEGIN", "ROLLBACK"], [], start]);
  });
});

describe("an end past the first version's length plus 1 s", () => {
  // Edited once: the edit's render is current, so the asset's own length is the edit's, shorter
  // than the first version's, which the oldest complete transcode still holds.
  const editedOnce = (): WorldState => liveIn([
    firstRender(),
    renderState(OTHER_RENDER, ASSET, WRAPPED, { kind: "edit", status: "complete", durationMs: 300_000, edit: { kept: [{ startMs: 0, endMs: 300_000 }] }, ageMs: DAY_MS }),
  ], { currentRenderId: OTHER_RENDER, durationMs: 300_000 });

  it("passes 1,000 ms past it", async () => {
    const { world } = setUp(editedOnce(), [JOB_CREATED]);
    expect((await bodyOf(await call([{ startMs: 0, endMs: FIRST_LENGTH_MS + 1_000 }]))).body).toEqual({ status: "processing" });
    expect(madeOf(world).edit).toEqual({ kept: [{ startMs: 0, endMs: FIRST_LENGTH_MS + 1_000 }] });
  });

  it("is a 400 at 1,001 ms past it, writing nothing", async () => {
    const start = editedOnce();
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 400, PAST_END, ["BEGIN", "ROLLBACK"], [{ startMs: 0, endMs: FIRST_LENGTH_MS + 1_001 }]);
  });

  it("leaves the cap's bound alone when the first version has no stored length", async () => {
    const { world } = setUp(liveIn([firstRender({ durationMs: null })]), [JOB_CREATED]);
    expect((await bodyOf(await call([{ startMs: 0, endMs: 1_800_000 }]))).body).toEqual({ status: "processing" });
    expect(madeOf(world).kind).toBe("edit");
  });
});
