// POST /api/media/assets/<assetId>/renders/: the gate (build 2.6c; plan task 2.6; pre-flight C44 and
// C45). The dev guard, the session and role, the path's id, the settings and the body, which must
// be an empty JSON object, come before any statement. Then canManageAsset, the route's rate limit,
// the lesson that waits for the asset, and whether the caller may upload for that lesson. A missing
// video and a caller who may not manage it answer the same 404, so neither tells whether the video
// exists; a caller who may manage it but can no longer upload for its lesson is told so with 403,
// as the parts and complete routes tell an uploader. renders-flow.test.ts covers the retry itself.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import { parseWrapSecrets, wrapContentKey } from "@/lib/media/content-keys";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST, runtime } from "@/app/api/media/assets/[assetId]/renders/route";
import { canUploadForLesson, type Who } from "@/lib/server/media/authorization";
import { colleague, learner, otherAdmin, otherTutor, owner, removedOwner, superAdmin, uniAdmin } from "./fixtures/authorization";
import { CONTENT_KEY, captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OWNER, RENDER, callWith, firstIndex, poolQuery, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { TEST_WRAP_SECRET, restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { JOB_CREATED } from "./fixtures/upload-replies";
import { renderState } from "./fixtures/upload-renders";
import {
  SQL, accountKey, assetState, bodyOf, liveFor, paramsOf, pendingFor, rendersRequest, startState, useWorld, type AssetState, type S3Log,
  type World, type WorldOptions, type WorldState,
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
captureConsole();

beforeEach(() => {
  resetPool();
  (getServerSession as jest.Mock).mockReset();
  signIn(owner);
});

afterEach(() => jest.restoreAllMocks());

const NO_STORE = "private, no-store";
const NO_SUCH_VIDEO = { error: "No such video." };
const NOT_JSON = "The request must be JSON.";
const NOT_EMPTY = "The request must be an empty JSON object.";
const CREATE_JOB_FAILED = "The video couldn't be sent for processing. Try again.";
/** The refused render's content key, wrapped for its own id. */
const WRAPPED = wrapContentKey(CONTENT_KEY, parseWrapSecrets(TEST_WRAP_SECRET), RENDER);

/** The lesson's pending upload, failed, with the error render its refused CreateJob left. */
const failed = (changes: Partial<AssetState> = {}): WorldState => startState({
  assets: [assetState(ASSET, "failed", changes)],
  links: [pendingFor(ASSET)],
  renders: [renderState(RENDER, ASSET, WRAPPED, { status: "error", errorCode: "create_job_failed", errorMessage: CREATE_JOB_FAILED })],
});

function setUp(state: WorldState = failed(), replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const call = (assetId: string = ASSET, body: unknown = {}, options?: { readonly type?: string; readonly host?: string }): Promise<Response> =>
  POST(rendersRequest(assetId, body, options), paramsOf(assetId));

async function answerOf(response: Response): Promise<readonly unknown[]> {
  return [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
}

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe("POST /api/media/assets/<assetId>/renders/: before any statement", () => {
  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    setUp();
    const response = await call(ASSET, {}, { host: "evil.example:3000" });
    expect([response.status, (await bodyOf(response)).body]).toEqual([503, { error: "Lecture video is not available on this server." }]);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Who | null, number]>([
    ["no session", null, 401], ["a learner", learner, 403], ["the owner, made a student", removedOwner, 403],
  ])("refuses %s with %i before any query", async (_label, who, status) => {
    setUp();
    signIn(who);
    expect((await call()).status).toBe(status);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each(["x", ASSET.toUpperCase(), `${ASSET}x`])("answers 400 to the path id %p", async (assetId) => {
    setUp();
    expect(await answerOf(await call(assetId))).toEqual([400, NO_STORE, { error: "Invalid video id." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, before any query", async () => {
    setUp();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect(await answerOf(await call())).toEqual([503, NO_STORE, { error: "Lecture video is switched off." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 413 to a body over 8 KiB, before any query", async () => {
    setUp();
    expect(await answerOf(await call(ASSET, { pad: "x".repeat(8192) }))).toEqual([413, NO_STORE, { error: "The request is too large." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, unknown, string | undefined, string]>([
    ["a body that isn't JSON", "{", undefined, NOT_JSON],
    ["no body at all", "", undefined, NOT_JSON],
    ["a form", "a=1", "application/x-www-form-urlencoded", NOT_JSON],
    ["an object with a field", { extra: 1 }, undefined, NOT_EMPTY],
    ["an object whose one field is __proto__", '{"__proto__":1}', undefined, NOT_EMPTY],
    ["an array", "[]", undefined, NOT_EMPTY],
    ["null", "null", undefined, NOT_EMPTY],
    ["a string", '"text"', undefined, NOT_EMPTY],
    ["a number", "42", undefined, NOT_EMPTY],
  ])("answers 400 to %s, before any query", async (_label, sent, type, error) => {
    setUp();
    expect(await answerOf(await call(ASSET, sent, type === undefined ? undefined : { type }))).toEqual([400, NO_STORE, { error }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("POST /api/media/assets/<assetId>/renders/: who may ask", () => {
  it.each<readonly [string, Who]>([
    ["a colleague tutor at the same university", colleague],
    ["another university's tutor", otherTutor],
    ["another university's admin", otherAdmin],
  ])("answers 404 to %s, who may not manage the video, and changes nothing", async (_label, who) => {
    const { world, s3 } = setUp();
    signIn(who);
    expect(await answerOf(await call())).toEqual([404, NO_STORE, NO_SUCH_VIDEO]);
    expect(callWith(world.client, SQL.ownsAsset).params).toEqual([ASSET]);
    expect(ran(world.client, SQL.limit)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], failed()]);
  });

  it("answers 404 to the course's owner, who may upload for the lesson, on a video the university's admin uploaded", async () => {
    const state = failed({ ownerUserId: uniAdmin.userId });
    const { world, s3 } = setUp(state);
    expect(await canUploadForLesson(owner, LESSON)).toBe(true);
    expect(await answerOf(await call())).toEqual([404, NO_STORE, NO_SUCH_VIDEO]);
    expect(ran(world.client, SQL.limit)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], state]);
  });

  it.each<readonly [string, WorldState]>([
    ["its failed upload", failed()],
    ["its live video, which only the lesson's managers learn is live", startState({ assets: [assetState(ASSET, "ready")], links: [liveFor(ASSET)] })],
  ])("answers 403 to the video's owner once the course went to another tutor, for %s, checked after the lesson is found", async (_label, start) => {
    const state = { ...start, courses: start.courses.map((course) => ({ ...course, ownerUserId: 99 })) };
    const { world, s3 } = setUp(state);
    expect(await answerOf(await call())).toEqual([403, NO_STORE, { error: "You can no longer upload for this lesson." }]);
    expect(firstIndex(world.client, SQL.renderLesson)).toBeLessThan(firstIndex(world.client, SQL.lessonCourse));
    expect(callWith(world.client, SQL.lessonCourse).params).toEqual([LESSON]);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], state]);
  });

  it.each<readonly [string, WorldState]>([
    ["a deleted video", startState({ assets: [assetState(ASSET, "deleted", { deletedAt: new Date("2026-11-30T00:00:00Z") })] })],
    ["a video that doesn't exist", startState()],
  ])("answers 404 to its owner for %s", async (_label, state) => {
    const { world } = setUp(state);
    expect(await answerOf(await call())).toEqual([404, NO_STORE, NO_SUCH_VIDEO]);
    expect([world.events, ran(world.client, SQL.limit)]).toEqual([[], false]);
  });

  it("answers the app's 429 once the caller is over 10 calls a minute, checked after canManageAsset and before the lesson", async () => {
    const { world, s3 } = setUp(failed(), [], { limited: true });
    const response = await call();
    expect([response.status, response.headers.get("Retry-After")]).toEqual([429, "42"]);
    expect(callWith(world.client, SQL.limit).params).toEqual(["media:renders", accountKey(OWNER), 10, 60_000]);
    expect(firstIndex(world.client, SQL.ownsAsset)).toBeLessThan(firstIndex(world.client, SQL.limit));
    expect(ran(world.client, SQL.renderLesson)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], failed()]);
  });

  it.each<readonly [string, Who]>([["the university's admin", uniAdmin], ["a super admin", superAdmin]])(
    "lets %s retry the owner's video, and records them as the one who asked",
    async (_label, who) => {
      const { world } = setUp(failed(), [JOB_CREATED]);
      signIn(who);
      expect(await answerOf(await call())).toEqual([200, NO_STORE, { status: "processing" }]);
      expect(world.state().audit).toEqual([{ userId: who.userId, action: "render", assetId: ASSET, lessonId: LESSON, detail: null }]);
      expect(world.state().assets.map((asset) => asset.status)).toEqual(["processing"]);
    },
  );
});
