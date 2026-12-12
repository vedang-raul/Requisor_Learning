// POST /api/media/assets/<assetId>/renders/ with the kept parts of a live video (E1, decisions 5 to
// 8): the edit render. One transaction locks the lesson's media row and the asset, counts the
// asset's renders, checks the parts against the first version's length, and makes a queued kind
// 'edit' render that stores them normalized, with its own content key and a render row. The asset
// stays ready on its current render, so learners keep it, and the job starts from the original after
// the COMMIT (P15). Kept parts for a pending upload, a second Apply, an asset that isn't ready, an
// 11th version in 24 hours and an end past the first version are each refused, writing nothing.
// An empty body on a live video whose newest render is a failed edit is Try again (E2a): that
// version made again from the kept parts it stored, behind the same checks and the same limit.
// The editor's state, sent beside the kept parts (PTb), is stored beside them, or dropped with one
// warn line when readEditorState refuses it, and Try again stores it again; the job renders kept
// alone. renders-route.test.ts covers the gate and the body's own rules.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { ContentKeyError, parseWrapSecrets, unwrapContentKey, wrapContentKey } from "@/lib/media/content-keys";
import { readEditorState } from "@/lib/media/editor-state";
import { isUuid } from "@/lib/media/keys";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/assets/[assetId]/renders/route";
import { owner } from "./fixtures/authorization";
import { JOB_ID } from "./fixtures/mediaconvert";
import { CONTENT_KEY, captureConsole, currentSettings, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OTHER_RENDER, OWNER, RENDER, ran, resetPool, type Answers } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables } from "./fixtures/settings";
import { JOB_CREATED, JOB_REFUSED } from "./fixtures/upload-replies";
import { RENDER_SQL, renderState, type RenderState } from "./fixtures/upload-renders";
import {
  SQL, assetState, bodyOf, keyOf, liveFor, noAwsInsideTransactions, paramsOf, pendingFor, rendersRequest, startState, useWorld,
  type AssetState, type S3Log, type World, type WorldOptions, type WorldState,
} from "./fixtures/upload-routes";
import { E1_STATE } from "../video/fixtures/editor-frames";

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
const NOT_RETRYABLE = { error: "Only a video that failed to process can be tried again.", code: "not_retryable" };
const VERSION_LIMIT = { error: "This video has had 10 new versions in the last 24 hours.", code: "version_limit" };
const TOO_LONG = { error: "The edited video would be longer than the allowed length." };
// The test settings' cap: 1,800 seconds.
const CAP_MS = 1_800_000;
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

/** A new version that failed: an edit render storing NORMALIZED, an hour old, with the job's error. */
const failedEdit = (id: string = OTHER_RENDER, changes: Partial<RenderState> = {}): RenderState => renderState(id, ASSET, WRAPPED, {
  kind: "edit", status: "error", errorCode: "job_error", edit: { kept: NORMALIZED }, ageMs: HOUR_MS, ...changes,
});

/** One failed new version per age in hours, oldest first, each with its own id. */
const editsAged = (hours: readonly number[]): readonly RenderState[] =>
  hours.map((age, index) => failedEdit(`${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`, { ageMs: age * HOUR_MS }));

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
/** Any body, such as an edit with the editor's state. */
const send = (body: unknown): Promise<Response> => POST(rendersRequest(ASSET, body), paramsOf(ASSET));
/** Try again: the empty body. */
const again = (): Promise<Response> => POST(rendersRequest(ASSET), paramsOf(ASSET));
/** The largest state of decision 5: 1,000 pause spans, in order and apart, all inside 100 hours. */
const bigState = () => ({
  v: 1,
  trim: { startMs: 0, endMs: 359_999_000 },
  cuts: [],
  pauses: {
    on: true, level: 20, spans: Array.from({ length: 1_000 }, (_, i) => ({ startMs: 350_000_000 + 2_000 * i, endMs: 350_001_000 + 2_000 * i })),
  },
});
const BIG_STATE = bigState();
/** The two clips the job renders for NORMALIZED: a start rounds down to its frame, an end up. */
const NORMALIZED_CLIPS = [
  { startTimecode: "00:00:00:00", endTimecode: "00:01:01:14" }, { startTimecode: "00:02:00:00", endTimecode: "00:03:00:07" },
];
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const madeOf = (world: World): RenderState => world.state().renders[world.state().renders.length - 1];

async function answerOf(response: Response): Promise<readonly unknown[]> {
  return [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
}

/** A refusal of the request sent (an edit of SENT unless given): the answer, no AWS call, and the state as it was. */
async function expectRefused(
  world: World, s3: S3Log, start: WorldState, status: number, body: unknown, events: readonly string[], send: () => Promise<Response> = () => call(),
): Promise<void> {
  expect(await answerOf(await send())).toEqual([status, NO_STORE, body]);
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

  it("EF1 an edit with the editor's state stores both, and the job renders kept alone", async () => {
    const { world, s3 } = setUp(liveIn(), [JOB_CREATED]);
    expect(await answerOf(await send({ kept: SENT, editor: E1_STATE }))).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(madeOf(world).edit).toEqual({ kept: NORMALIZED, editor: E1_STATE });
    expect(jobOf(s3).settings?.inputs?.[0]?.inputClippings).toEqual(NORMALIZED_CLIPS);
    expect(String(s3.requests[0].body)).not.toContain('"pauses"');
    expect(world.events).toEqual(["BEGIN", "COMMIT", CREATE_JOB]);
    expect(logged()).toEqual([]);
  });

  // "refused-editor-text" stands for the text case: the drop line's own words hold "state".
  it.each<readonly [string, unknown]>([
    ["null", null],
    ["text", "refused-editor-text"],
    ["a state of another version", { ...E1_STATE, v: 2 }],
  ])(
    "EF2 a state the reader refuses is dropped: the version is made from kept alone, with one warn line naming the event and the route: %s",
    async (_label, editor) => {
      const { world } = setUp(liveIn(), [JOB_CREATED]);
      expect(await answerOf(await send({ kept: SENT, editor }))).toEqual([200, NO_STORE, { status: "processing" }]);
      expect(madeOf(world).edit).toEqual({ kept: NORMALIZED });
      expect(logged()).toEqual([{ event: "media_editor_state_dropped", route: "renders" }]);
      const shown = output.lines().join("\n");
      for (const value of ["61500", "180250", "refused-editor-text", "751000"]) expect(shown).not.toContain(value);
    },
  );

  it("EF5 stores a 1,000-span state beside 100 kept parts", async () => {
    expect(readEditorState(BIG_STATE)).not.toBeNull();
    expect(JSON.stringify(BIG_STATE).length).toBeGreaterThan(39_000);
    // 100 parts 2 s long and 3 s apart: the last ends at 497,000, inside the first version's length.
    const kept = Array.from({ length: 100 }, (_, i) => ({ startMs: 5_000 * i, endMs: 5_000 * i + 2_000 }));
    const { world, s3 } = setUp(liveIn(), [JOB_CREATED]);
    expect(await answerOf(await send({ kept, editor: BIG_STATE }))).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(madeOf(world).edit).toEqual({ kept, editor: BIG_STATE });
    expect(jobOf(s3).settings?.inputs?.[0]?.inputClippings).toHaveLength(100);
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
});

describe("POST /api/media/assets/<assetId>/renders/: the daily limit of new versions", () => {
  it("an edit counts only the versions asked for in the last 24 hours, so a video uploaded today still has ten", async () => {
    const { world } = setUp(liveIn([firstRender({ ageMs: 23 * HOUR_MS }), ...editsAged([22, 20, 18, 16, 14, 12, 10, 8, 6])]), [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([world.state().renders.length, madeOf(world).kind]).toEqual([11, "edit"]);
    expect(world.events).toEqual(["BEGIN", "COMMIT", CREATE_JOB]);
  });

  // The TK design's T8 (plan Q12 a): a take the recorder trimmed went live today as an edit render of its span, the
  // take's own, so the count leaves it out and the tutor still has ten versions, as for any video uploaded today. The
  // fake counts by the statement the route sends (fixtures/upload-renders.ts), so the route's own filter is what leaves
  // the take out: without it this is the eleventh version, 429 (TK's fix, the server-tests review of 11 Dec).
  it("an edit leaves out a trimmed take's first version, an edit render the take's own, so the take still has ten", async () => {
    const take = firstRender({ kind: "edit", edit: { kept: [{ startMs: 4000, endMs: 751_000 }], origin: "take" }, ageMs: 23 * HOUR_MS });
    const { world } = setUp(liveIn([take, ...editsAged([22, 20, 18, 16, 14, 12, 10, 8, 6])]), [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([world.state().renders.length, madeOf(world).kind, madeOf(world).edit]).toEqual([11, "edit", { kept: NORMALIZED }]);
  });

  it("the eleventh version answers 429 with the code version_limit and the wait until the oldest is a day old", async () => {
    // The oldest version is 22 hours less 500 ms old, so its day ends in 2 hours and 500 ms: 7,201 whole seconds.
    const edits = editsAged([22, 20, 18, 16, 14, 12, 10, 8, 6, 4]).map((render, index) => (index === 0 ? { ...render, ageMs: render.ageMs - 500 } : render));
    const start = liveIn([firstRender({ ageMs: 23 * HOUR_MS }), ...edits]);
    const { world, s3 } = setUp(start);
    const response = await call();
    const answer = [response.status, response.headers.get("Retry-After"), response.headers.get("Cache-Control"), (await bodyOf(response)).body];
    expect(answer).toEqual([429, "7201", NO_STORE, VERSION_LIMIT]);
    expect([world.events, s3.requests, world.state()]).toEqual([["BEGIN", "ROLLBACK"], [], start]);
  });
});

describe("POST /api/media/assets/<assetId>/renders/: Try again on a failed new version", () => {
  /** A render made after the failed one. */
  const NEWER_RENDER = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
  /** A new version that went live: a complete edit render. */
  const wentLive = (id: string, ageMs: number): RenderState => renderState(id, ASSET, WRAPPED, {
    kind: "edit", status: "complete", jobId: "1671476818694-live01", edit: { kept: NORMALIZED }, durationMs: 120_250, ageMs,
  });

  it.each(["error", "canceled"] as const)(
    "an empty body on a live video whose newest render is a failed edit makes that version again from its stored kept parts: %s",
    async (status) => {
      const failed = failedEdit(OTHER_RENDER, { status });
      const start = liveIn([firstRender(), failed]);
      const { world, s3 } = setUp(start, [JOB_CREATED]);
      expect(await answerOf(await again())).toEqual([200, NO_STORE, { status: "processing" }]);
      const { renders } = world.state();
      const made = madeOf(world);
      expect([renders.length, made.kind, made.status, made.jobId, made.edit]).toEqual([3, "edit", "submitted", JOB_ID, { kept: NORMALIZED }]);
      expect([isUuid(made.id), made.id === RENDER, made.id === OTHER_RENDER, renders[1]]).toEqual([true, false, false, failed]);
      expect(world.state().audit).toEqual([{ userId: OWNER, action: "render", assetId: ASSET, lessonId: LESSON, detail: null }]);
      const input = jobOf(s3).settings?.inputs?.[0];
      expect(input?.inputClippings).toEqual([
        { startTimecode: "00:00:00:00", endTimecode: "00:01:01:14" }, { startTimecode: "00:02:00:00", endTimecode: "00:03:00:07" },
      ]);
      expect(input?.fileInput).toBe(`s3://test-originals/${keyOf(ASSET)}`);
      expect([world.state().assets, world.state().links]).toEqual([start.assets, start.links]);
      expect(world.events).toEqual(["BEGIN", "COMMIT", CREATE_JOB]);
      expect(noAwsInsideTransactions(world.events)).toBe(true);
    },
  );

  it.each<readonly [string, WorldState]>([
    ["never edited", liveIn()],
    ["an edit went live: it is the current render", liveIn([firstRender(), wentLive(OTHER_RENDER, HOUR_MS)], { currentRenderId: OTHER_RENDER })],
    [
      "a failed edit, then a later edit that went live",
      liveIn([firstRender(), failedEdit(), wentLive(NEWER_RENDER, HOUR_MS / 2)], { currentRenderId: NEWER_RENDER }),
    ],
    [
      "a failed first transcode, then the retry that went live",
      liveIn([
        firstRender({ status: "error", jobId: null, durationMs: null, errorCode: "job_error" }),
        renderState(OTHER_RENDER, ASSET, WRAPPED, { status: "complete", jobId: "1671476818694-retry1", durationMs: FIRST_LENGTH_MS, ageMs: DAY_MS }),
      ], { currentRenderId: OTHER_RENDER }),
    ],
    // No code makes one, but it pins the kind: only a failed edit is tried again here.
    [
      "a transcode that failed after the first version went live",
      liveIn([firstRender(), renderState(OTHER_RENDER, ASSET, WRAPPED, { status: "error", errorCode: "job_error", ageMs: HOUR_MS })]),
    ],
    ["an asset with no render", liveIn([])],
  ])("an empty body on a live video with no failed version still answers 409 not_retryable: %s", async (_label, start) => {
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 409, NOT_RETRYABLE, [], again);
  });

  it("a second Try again, once the first made its render, answers 409 not_retryable and writes nothing", async () => {
    const { world, s3 } = setUp(liveIn([firstRender(), failedEdit()]), [JOB_CREATED]);
    expect((await again()).status).toBe(200);
    const after = world.state();
    expect(await answerOf(await again())).toEqual([409, NO_STORE, NOT_RETRYABLE]);
    expect([world.state(), world.events, s3.requests.length]).toEqual([after, ["BEGIN", "COMMIT", CREATE_JOB], 1]);
  });

  it("Try again answers 409 not_retryable, rolled back, when the failed version was made again between the route's read and the locks", async () => {
    const start = liveIn([firstRender(), failedEdit()]);
    // Each row as the fixture's reader gives it: the failed version first, then a render made since.
    const read = { id: OTHER_RENDER, kind: "edit", status: "error", edit: { kept: NORMALIZED }, is_current: false };
    const overrides: Answers = [[RENDER_SQL.newest, (_params, asked) => [asked === 0 ? read : { ...read, id: NEWER_RENDER }]]];
    const { world, s3 } = setUp(start, [], { overrides });
    await expectRefused(world, s3, start, 409, NOT_RETRYABLE, ["BEGIN", "ROLLBACK"], again);
  });

  it.each<readonly [string, readonly Span[], unknown]>([
    ["parts one frame over the cap", [{ startMs: 0, endMs: CAP_MS + 1 }], TOO_LONG],
    ["a part ending past the cap and its margin", [{ startMs: 1_000_000, endMs: CAP_MS + 1_001 }], PAST_END],
  ])("Try again holds the stored parts to today's cap before any transaction: %s", async (_label, kept, body) => {
    const start = liveIn([firstRender(), failedEdit(OTHER_RENDER, { edit: { kept } })]);
    const { world, s3 } = setUp(start);
    await expectRefused(world, s3, start, 400, body, [], again);
  });

  it("Try again at the daily limit answers the version limit's 429, as an edit does", async () => {
    const start = liveIn([firstRender(), ...editsAged([22, 20, 18, 16, 14, 12, 10, 8, 6, 4])]);
    const { world, s3 } = setUp(start);
    const response = await again();
    expect([response.status, response.headers.get("Retry-After"), (await bodyOf(response)).body]).toEqual([429, "7200", VERSION_LIMIT]);
    expect([world.events, s3.requests, world.state()]).toEqual([["BEGIN", "ROLLBACK"], [], start]);
  });

  it("a failed version whose stored cut list is damaged is a 500, logged by the error's name, with no transaction", async () => {
    const { world } = setUp(liveIn([firstRender(), failedEdit(OTHER_RENDER, { edit: { kept: "0-1000" } })]));
    expect(await answerOf(await again())).toEqual([500, NO_STORE, { error: "Lecture video is not available right now." }]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "renders", error: "TypeError" }]);
    expect(world.events).toEqual([]);
  });

  it("EF3 Try again makes the failed version again with the state it stored", async () => {
    const { world } = setUp(liveIn([firstRender(), failedEdit(OTHER_RENDER, { edit: { kept: NORMALIZED, editor: E1_STATE } })]), [JOB_CREATED]);
    expect(await answerOf(await again())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(madeOf(world).edit).toEqual({ kept: NORMALIZED, editor: E1_STATE });
    expect(logged()).toEqual([]);
  });

  it("EF4 Try again on a failed version whose stored state is damaged makes it from kept alone, with no 500 and no log", async () => {
    const { world } = setUp(liveIn([firstRender(), failedEdit(OTHER_RENDER, { edit: { kept: NORMALIZED, editor: { v: 9 } } })]), [JOB_CREATED]);
    expect(await answerOf(await again())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(madeOf(world).edit).toEqual({ kept: NORMALIZED });
    expect(logged()).toEqual([]);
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
    await expectRefused(world, s3, start, 400, PAST_END, ["BEGIN", "ROLLBACK"], () => call([{ startMs: 0, endMs: FIRST_LENGTH_MS + 1_001 }]));
  });

  it("leaves the cap's bound alone when the first version has no stored length", async () => {
    const { world } = setUp(liveIn([firstRender({ durationMs: null })]), [JOB_CREATED]);
    expect((await bodyOf(await call([{ startMs: 0, endMs: 1_800_000 }]))).body).toEqual({ status: "processing" });
    expect(madeOf(world).kind).toBe("edit");
  });
});
