// POST /api/media/uploads/<assetId>/complete/ by the asset's status (build 2.5b; plan task 2.5;
// pre-flight C27, C29 and C32): an open upload is completed (upload-complete-flow.test.ts), one
// already uploaded goes on to processing without a second upload_complete row, and one already
// processing has its CreateJob sent again only while MediaConvert would answer it with the first
// job. Any other status is answered as it stands. upload-step-gate.test.ts covers the gate.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { parseWrapSecrets, wrapContentKey } from "@/lib/media/content-keys";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST, runtime } from "@/app/api/media/uploads/[assetId]/complete/route";
import { owner } from "./fixtures/authorization";
import { JOB_ID } from "./fixtures/mediaconvert";
import { CONTENT_KEY, captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, RENDER, resetPool, type Answers } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables } from "./fixtures/settings";
import { JOB_CREATED, reportOf, storedOf } from "./fixtures/upload-replies";
import { renderState, type RenderState } from "./fixtures/upload-renders";
import {
  SQL, assetState, bodyOf, keyOf, paramsOf, pendingFor, startState, stepRequest, useWorld, type S3Log, type World, type WorldOptions,
  type WorldState,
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

const MIB = 1024 * 1024;
const NO_STORE = "private, no-store";
const CREATE_JOB = "mc:CreateJob";
const LOCK_STATUS = "SELECT status FROM media_assets WHERE id = $1 FOR UPDATE";
/** The render's content key, wrapped for the render's own id as beginProcessing stores it. */
const WRAPPED = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), RENDER);

/** The lesson's pending upload in the status given, with its first three parts recorded and any renders given. */
const seeded = (status: AssetStatus, renders: readonly RenderState[] = []): WorldState => startState({
  assets: [assetState(ASSET, status)], links: [pendingFor(ASSET)], parts: [1, 2, 3].map((n) => storedOf(ASSET, n)), renders,
});
const queued = (changes: Partial<RenderState> = {}): RenderState => renderState(RENDER, ASSET, WRAPPED, changes);

function setUp(state: WorldState, replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const call = (body: unknown = { reports: [] }): Promise<Response> => POST(stepRequest("complete", ASSET, body), paramsOf(ASSET));
const statusOf = (world: World): AssetStatus | undefined => world.state().assets.find((asset) => asset.id === ASSET)?.status;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const lockFinds = (status: AssetStatus | null): Answers => [[LOCK_STATUS, status === null ? [] : [{ status }]]];

async function answerOf(response: Response): Promise<readonly unknown[]> {
  return [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
}

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe("POST /api/media/uploads/<assetId>/complete/: an upload past S3", () => {
  it("takes an upload already uploaded to processing with a new render and its job, writing no upload_complete row", async () => {
    const { world } = setUp(seeded("uploaded"), [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([statusOf(world), world.events, world.state().audit]).toEqual(["processing", ["BEGIN", "COMMIT", CREATE_JOB], []]);
    expect(world.state().renders.map(({ status, jobId }) => [status, jobId])).toEqual([["submitted", JOB_ID]]);
  });

  it("answers 409 replaced, starting nothing, when the lesson stopped waiting for an uploaded upload after the gate read it", async () => {
    const { world, s3 } = setUp(seeded("uploaded"), [JOB_CREATED], { overrides: [[SQL.lockPending, []]] });
    expect(await answerOf(await call())).toEqual([409, NO_STORE, { error: "This upload was replaced or cancelled.", code: "replaced" }]);
    expect([statusOf(world), world.events, s3.requests, world.state().renders]).toEqual(["uploaded", ["BEGIN", "ROLLBACK"], [], []]);
  });

  it("sends a queued render's CreateJob again while it is under 38 seconds old, with its own id and key", async () => {
    const { world, s3 } = setUp(seeded("processing", [queued({ ageMs: 37_999 })]), [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(world.events).toEqual([CREATE_JOB]);
    const body = String(s3.requests[0].body);
    expect((JSON.parse(body) as { readonly clientRequestToken?: unknown }).clientRequestToken).toBe(RENDER);
    expect(body).toContain(`"staticKeyValue":"${CONTENT_KEY.toString("hex")}"`);
    expect(world.state().renders.map(({ status, jobId }) => [status, jobId])).toEqual([["submitted", JOB_ID]]);
  });

  it.each<readonly [string, readonly RenderState[]]>([
    ["a render that follows its job", [queued({ status: "submitted", jobId: JOB_ID })]],
    ["a queued render 38 seconds old, whose resend could outlast MediaConvert's 60-second token", [queued({ ageMs: 38_000 })]],
    ["a queued render another instance is sending right now", [queued({ claimed: true })]],
    ["no render", []],
  ])("answers processing and sends nothing for %s", async (_label, renders) => {
    const { world, s3 } = setUp(seeded("processing", renders));
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([world.events, s3.requests, world.state().renders]).toEqual([[], [], renders]);
  });

  it.each<AssetStatus>(["failed", "rejected"])("answers an upload that is %s with its status, changing nothing", async (status) => {
    const { world, s3 } = setUp(seeded(status));
    expect(await answerOf(await call({ reports: [reportOf(4)] }))).toEqual([200, NO_STORE, { status }]);
    expect([world.events, s3.requests, statusOf(world), world.state().parts.length]).toEqual([[], [], status, 3]);
  });
});

describe("POST /api/media/uploads/<assetId>/complete/: what the lock finds", () => {
  it.each<AssetStatus>(["processing", "failed", "rejected"])(
    "answers as for an upload that is %s when another call moved it on after the gate read it",
    async (status) => {
      const { world, s3 } = setUp(seeded("uploading"), [], { overrides: lockFinds(status) });
      expect(await answerOf(await call({ reports: [reportOf(4)] }))).toEqual([200, NO_STORE, { status }]);
      expect([world.events, s3.requests, world.state().parts.length]).toEqual([["BEGIN", "ROLLBACK"], [], 3]);
    },
  );

  it("answers 404 when the lock finds no asset", async () => {
    const { world } = setUp(seeded("uploading"), [], { overrides: lockFinds(null) });
    expect(await answerOf(await call())).toEqual([404, NO_STORE, { error: "No such upload." }]);
    expect(world.events).toEqual(["BEGIN", "ROLLBACK"]);
  });
});

// The recorder's trim (the TK design's T6, D1-D4 and section 8, item 1). complete takes { reports, trim } for a
// recording: the first version is then an edit render of the trim's one span, stored as the take's own edit, and its
// CreateJob clips the original to that span. The whole take counts as no trim. A file's trim, and a span the cap's two
// bounds refuse, answer 400 right after the gate, before any write or S3 call. The test settings' cap is 1800 s.
describe("POST /api/media/uploads/<assetId>/complete/: a recording's trim", () => {
  const NOT_A_RECORDING = { error: "Only a recording can be trimmed before it uploads." };
  const PAST_CAP = { error: "The trimmed part must fit within the allowed length." };
  const recording = (status: AssetStatus, renders: readonly RenderState[] = []): WorldState => startState({
    assets: [assetState(ASSET, status, { source: "recording", container: "webm", sourceKey: keyOf(ASSET, "webm") })],
    links: [pendingFor(ASSET)], parts: [1, 2, 3].map((n) => storedOf(ASSET, n)), renders,
  });
  const trimmed = (trim: unknown, reports: readonly unknown[] = []): Promise<Response> => call({ reports, trim });
  type Clip = { readonly startTimecode?: string; readonly endTimecode?: string };
  /** The clips of the CreateJob a request sent, as the SDK writes them. */
  const clipsSent = (s3: S3Log, index = 0): readonly Clip[] | undefined =>
    (JSON.parse(String(s3.requests[index].body)) as { readonly settings?: { readonly inputs?: readonly { readonly inputClippings?: readonly Clip[] }[] } })
      .settings?.inputs?.[0]?.inputClippings;
  const rendersOf = (world: World) => world.state().renders.map(({ kind, edit, status }) => ({ kind, edit, status }));

  it("makes a trimmed take's first version an edit of the span, the take's own, and clips its job to the span's frames", async () => {
    const { world, s3 } = setUp(recording("uploaded"), [JOB_CREATED]);
    expect(await answerOf(await trimmed({ startMs: 4000, endMs: 751_000 }))).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(rendersOf(world)).toEqual([{ kind: "edit", edit: { kept: [{ startMs: 4000, endMs: 751_000 }], origin: "take" }, status: "submitted" }]);
    // 0:04 to 12:31, the end left out: the clip ends on the frame before 12:31.
    expect(clipsSent(s3)).toEqual([{ startTimecode: "00:00:04:00", endTimecode: "00:12:30:29" }]);
    expect([statusOf(world), world.events]).toEqual(["processing", ["BEGIN", "COMMIT", CREATE_JOB]]);
  });

  it("resolves an end of null, the end of the take, to the cap's bound: at most the cap's frames, ending by the cap plus a second", async () => {
    const { world, s3 } = setUp(recording("uploaded"), [JOB_CREATED]);
    expect((await trimmed({ startMs: 4000, endMs: null })).status).toBe(200);
    expect(rendersOf(world)[0]?.edit).toEqual({ kept: [{ startMs: 4000, endMs: 1_801_000 }], origin: "take" });
    expect(clipsSent(s3)).toEqual([{ startTimecode: "00:00:04:00", endTimecode: "00:30:00:29" }]);
  });

  // D4: a stray no-op trim neither locks captions nor buys a copy.
  it("makes the whole take, 0 to its end, a transcode clipped at the cap, as an untrimmed take is", async () => {
    const { world, s3 } = setUp(recording("uploaded"), [JOB_CREATED]);
    expect((await trimmed({ startMs: 0, endMs: null })).status).toBe(200);
    expect(rendersOf(world)).toEqual([{ kind: "transcode", edit: null, status: "submitted" }]);
    expect(clipsSent(s3)).toEqual([{ endTimecode: "00:30:01:00" }]);
  });

  it.each<readonly [string, AssetStatus]>([
    ["an open file upload", "uploading"],
    ["a file upload past S3", "uploaded"],
  ])("answers 400 to a trim on %s, before any write or S3 call", async (_label, status) => {
    const { world, s3 } = setUp(seeded(status), [JOB_CREATED]);
    expect(await answerOf(await trimmed({ startMs: 4000, endMs: null }, [reportOf(4)]))).toEqual([400, NO_STORE, NOT_A_RECORDING]);
    expect([world.events, s3.requests, world.state().parts.length, world.state().renders]).toEqual([[], [], 3, []]);
    expect(statusOf(world)).toBe(status);
  });

  // A file never sends a trim, so even the whole take on one is a client's mistake.
  it("answers 400 to the whole take as a trim on a file upload too", async () => {
    const { world } = setUp(seeded("uploaded"), [JOB_CREATED]);
    expect(await answerOf(await trimmed({ startMs: 0, endMs: null }))).toEqual([400, NO_STORE, NOT_A_RECORDING]);
    expect(world.events).toEqual([]);
  });

  it.each<readonly [string, unknown]>([
    ["an end 1 ms past the cap plus a second", { startMs: 0, endMs: 1_801_001 }],
    ["a span a frame longer than the cap", { startMs: 1, endMs: 1_800_001 }],
    ["a start too late to keep half a second within the cap's bound", { startMs: 1_800_600, endMs: null }],
  ])("answers 400 to %s on an open recording, before its reports are recorded or S3 is called", async (_label, trim) => {
    const { world, s3 } = setUp(recording("uploading"), [JOB_CREATED]);
    expect(await answerOf(await trimmed(trim, [reportOf(4)]))).toEqual([400, NO_STORE, PAST_CAP]);
    expect([world.events, s3.requests, world.state().parts.length, statusOf(world)]).toEqual([[], [], 3, "uploading"]);
  });

  it("keeps a span of exactly the cap's frames, ending exactly a second past the cap", async () => {
    const { world } = setUp(recording("uploaded"), [JOB_CREATED]);
    expect((await trimmed({ startMs: 1000, endMs: 1_801_000 })).status).toBe(200);
    expect(rendersOf(world)[0]?.edit).toEqual({ kept: [{ startMs: 1000, endMs: 1_801_000 }], origin: "take" });
  });

  it("answers 400 to a trim the wire's rules refuse, before any statement", async () => {
    const { world, s3 } = setUp(recording("uploading"));
    const response = await trimmed({ startMs: 4000, endMs: 4400 });
    expect((await answerOf(response)).slice(0, 2)).toEqual([400, NO_STORE]);
    expect([world.client.calls.length, s3.requests]).toEqual([0, []]);
  });

  // The stored render wins (section 8, item 1): a call that finds the upload processing makes no render of its own,
  // and the resend (T7) clips to the span the render stored, not the call's.
  it("ignores the trim of a call that finds the upload processing: no new render, and the stored one's CreateJob sent again", async () => {
    const stored = queued({ kind: "edit", edit: { kept: [{ startMs: 4000, endMs: 751_000 }], origin: "take" }, ageMs: 1000 });
    const { world, s3 } = setUp(recording("processing", [stored]), [JOB_CREATED]);
    expect(await answerOf(await trimmed({ startMs: 9000, endMs: null }))).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(world.state().renders.map(({ id, kind, edit }) => [id, kind, edit])).toEqual([[RENDER, "edit", stored.edit]]);
    expect((JSON.parse(String(s3.requests[0].body)) as { readonly clientRequestToken?: unknown }).clientRequestToken).toBe(RENDER);
    expect(clipsSent(s3)).toEqual([{ startTimecode: "00:00:04:00", endTimecode: "00:12:30:29" }]);
  });

  // The TK design's T7: latestRender reads the render's kind and edit, so a resend keeps the trim a call with no trim
  // at all, as Retry's kept job sends one, can't lose it.
  it("sends a trimmed take's queued render again with the clips it stored, whatever the call carries", async () => {
    const stored = queued({ kind: "edit", edit: { kept: [{ startMs: 4000, endMs: 751_000 }], origin: "take" }, ageMs: 37_999 });
    const { world, s3 } = setUp(recording("processing", [stored]), [JOB_CREATED]);
    expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
    expect(world.events).toEqual([CREATE_JOB]);
    expect(clipsSent(s3)).toEqual([{ startTimecode: "00:00:04:00", endTimecode: "00:12:30:29" }]);
    expect(world.state().renders.map(({ status, jobId }) => [status, jobId])).toEqual([["submitted", JOB_ID]]);
  });

  it("sends a transcode's queued render again with the cap clip, as before", async () => {
    const { s3 } = setUp(recording("processing", [queued({ ageMs: 1000 })]), [JOB_CREATED]);
    expect((await call()).status).toBe(200);
    expect(clipsSent(s3)).toEqual([{ endTimecode: "00:30:01:00" }]);
  });

  // The other half of "the stored render wins" (TK's fix, the server-tests review of 11 Dec): a stored transcode, an
  // untrimmed first version, is sent again as it is even when the call carries a trim. Clipped to the call's span, the
  // first version would be cut while learners got edited: false, and the copy rule would take it as the copy (risk 12).
  it("sends a stored transcode again with the cap clip alone when the call carries a trim: no clipping, still a transcode", async () => {
    const { world, s3 } = setUp(recording("processing", [queued({ ageMs: 1000 })]), [JOB_CREATED]);
    expect(await answerOf(await trimmed({ startMs: 4000, endMs: 751_000 }))).toEqual([200, NO_STORE, { status: "processing" }]);
    expect([world.events, clipsSent(s3)]).toEqual([[CREATE_JOB], [{ endTimecode: "00:30:01:00" }]]);
    expect(rendersOf(world)).toEqual([{ kind: "transcode", edit: null, status: "submitted" }]);
  });
});

describe("POST /api/media/uploads/<assetId>/complete/: refusals", () => {
  it("answers 400 to a report off the plan, before any write", async () => {
    const { world, s3 } = setUp(seeded("uploading"));
    const response = await call({ reports: [reportOf(4, 16 * MIB)] });
    expect(await answerOf(response)).toEqual([400, NO_STORE, { error: "A part report doesn't match the upload's parts." }]);
    expect([world.events, s3.requests, world.state().parts.length]).toEqual([[], [], 3]);
  });

  it("answers the generic 500 when the database fails, logging only the error's name", async () => {
    const { s3 } = setUp(seeded("uploading"), [], { overrides: [[SQL.getAsset, new Error("connection to 10.0.0.5 reset")]] });
    expect(await answerOf(await call())).toEqual([500, NO_STORE, { error: "Lecture video is not available right now." }]);
    expect([logged(), s3.requests]).toEqual([[{ event: "media_route_failed", route: "upload_complete", error: "Error" }], []]);
  });
});
