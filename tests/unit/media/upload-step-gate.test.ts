// The gate in front of POST .../parts/ and .../complete/ (build 2.5b; plan task 2.5; pre-flight C18
// and C34): the dev guard, the session and role, the path's id, the settings and the body come
// before any statement; then the owner-only check, the route's rate limit, whether the upload is
// still its lesson's pending one, and whether its owner may still upload for the lesson. Either of
// the last two refusals ends an open upload: it moves to deleting, then is aborted after the move.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST as completePost } from "@/app/api/media/uploads/[assetId]/complete/route";
import { POST as partsPost } from "@/app/api/media/uploads/[assetId]/parts/route";
import type { Who } from "@/lib/server/media/authorization";
import type { AssetRow } from "@/lib/server/media/repository";
import type { ScopedLimiter } from "@/lib/server/media/route-gates";
import { abortEnded, endUpload, uploadStepGate, type StepRoute } from "@/lib/server/media/upload-gate";
import {
  colleague, learner, movedOwner, otherAdmin, otherTutor, owner, removedOwner, superAdmin, uniAdmin,
} from "./fixtures/authorization";
import { TEST_MEDIA_CONFIG } from "./fixtures/config";
import { isRefusalOf, loose } from "./fixtures/errors";
import { REPLACEMENT_ASSET_ID, captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OWNER, callWith, firstIndex, poolQuery, ran, rejectionOf, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import { ACCESS_DENIED, NO_CONTENT } from "./fixtures/upload-replies";
import {
  SQL, accountKey, assetState, bodyOf, keyOf, paramsOf, pendingFor, startState, stepRequest, uploadIdOf, useWorld,
  type S3Log, type World, type WorldOptions, type WorldState,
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

const NO_STORE = "private, no-store";
const ABORT = "s3:AbortMultipartUpload";
const NOT_FOUND = { error: "No such upload." };
const REPLACED = { error: "This upload was replaced or cancelled.", code: "replaced" };
const MAY_NOT = { error: "You can no longer upload for this lesson." };

const pending = (status: AssetStatus = "uploading"): WorldState =>
  startState({ assets: [assetState(ASSET, status)], links: [pendingFor(ASSET)] });

function setUp(state: WorldState = pending(), replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

type Handler = (request: Request, context: { params: Promise<{ assetId: string }> }) => Promise<Response>;
type Step = "parts" | "complete";
type Case = readonly [step: Step, handler: Handler, scope: string, max: number, body: unknown, fieldsError: string];
// complete's fields message names the trim it may carry since the recorder's trim (the TK design's T6).
const HANDLERS: readonly Case[] = [
  ["parts", partsPost, "media:upload-parts", 120, { reports: [], want: [] }, "The request must hold reports and want, and nothing else."],
  ["complete", completePost, "media:upload-complete", 30, { reports: [] }, "The request must hold reports, and may hold a trim, and nothing else."],
];

const statusOf = (world: World): AssetStatus | undefined => world.state().assets.find((asset) => asset.id === ASSET)?.status;
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

describe.each(HANDLERS)("POST /api/media/uploads/<assetId>/%s/: the gate", (step, handler, scope, max, body, fieldsError) => {
  const call = (assetId: string = ASSET, sent: unknown = body, options?: { readonly type?: string; readonly host?: string }) =>
    handler(stepRequest(step, assetId, sent, options), paramsOf(assetId));

  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    setUp();
    const response = await call(ASSET, body, { host: "evil.example:3000" });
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
    const response = await call(assetId);
    const answer = [response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body];
    expect(answer).toEqual([400, NO_STORE, { error: "Invalid upload id." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, before any query", async () => {
    setUp();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect((await call()).status).toBe(503);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 413 to a body over 8 KiB, before any query", async () => {
    setUp();
    const response = await call(ASSET, { ...(body as object), pad: "x".repeat(8192) });
    expect([response.status, (await bodyOf(response)).body]).toEqual([413, { error: "The request is too large." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, unknown, string | undefined, string]>([
    ["a body that isn't JSON", "{", undefined, "The request must be JSON."],
    ["a form", "reports=1", "application/x-www-form-urlencoded", "The request must be JSON."],
    ["a body with a field it can't have", { reports: [], extra: 1 }, undefined, ""],
  ])("answers 400 to %s, before any query", async (_label, sent, type, error) => {
    setUp();
    const response = await call(ASSET, sent, type === undefined ? undefined : { type });
    expect([response.status, (await bodyOf(response)).body]).toEqual([400, { error: error === "" ? fieldsError : error }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Who]>([
    ["a colleague tutor at the same university", colleague],
    ["the university's admin", uniAdmin],
    ["a super admin", superAdmin],
    ["another university's tutor", otherTutor],
    ["another university's admin", otherAdmin],
  ])("answers 404 to %s, who doesn't own the upload, and changes nothing", async (_label, who) => {
    const { world, s3 } = setUp();
    signIn(who);
    const response = await call();
    expect([response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body]).toEqual([404, NO_STORE, NOT_FOUND]);
    expect(callWith(world.client, SQL.getAsset).params).toEqual([ASSET]);
    expect(ran(world.client, SQL.limit)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], pending()]);
  });

  it.each<readonly [string, WorldState]>([
    ["a deleted asset", startState({ assets: [assetState(ASSET, "deleted", { deletedAt: new Date("2026-11-30T00:00:00Z") })] })],
    ["an asset that doesn't exist", startState()],
  ])("answers 404 to its owner for %s", async (_label, state) => {
    const { world } = setUp(state);
    expect([(await call()).status, world.events]).toEqual([404, []]);
  });

  it(`answers the app's 429 once the owner is over ${max} calls a minute, checked after the owner check`, async () => {
    const { world, s3 } = setUp(pending(), [], { limited: true });
    const response = await call();
    expect([response.status, response.headers.get("Retry-After")]).toEqual([429, "42"]);
    expect(callWith(world.client, SQL.limit).params).toEqual([scope, accountKey(OWNER), max, 60_000]);
    expect(firstIndex(world.client, SQL.getAsset)).toBeLessThan(firstIndex(world.client, SQL.limit));
    expect(ran(world.client, SQL.pendingLesson)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], pending()]);
  });

  it("answers 403 to the owner, moved to another university, and ends the upload: deleting, then aborted", async () => {
    const { world, s3 } = setUp(pending(), [NO_CONTENT]);
    signIn(movedOwner);
    const response = await call();
    expect([response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body]).toEqual([403, NO_STORE, MAY_NOT]);
    expect([statusOf(world), world.events]).toEqual(["deleting", [ABORT]]);
    expect(s3.requests[0]).toMatchObject({ method: "DELETE", path: `/${keyOf(ASSET)}`, query: { uploadId: uploadIdOf(ASSET) } });
    expect(firstIndex(world.client, SQL.moveAsset)).toBeGreaterThan(firstIndex(world.client, SQL.lessonCourse));
  });

  it.each<readonly [string, WorldState]>([
    ["after a replacement", startState({ assets: [assetState(ASSET, "uploading")], links: [pendingFor(REPLACEMENT_ASSET_ID)] })],
    ["after the lesson was deleted (C34)", { ...pending(), lessons: pending().lessons.filter((lesson) => lesson.id !== LESSON) }],
    ["after a course save removed the lesson's media row", startState({ assets: [assetState(ASSET, "uploading")] })],
  ])("answers 409 replaced %s, and ends the upload: deleting, then aborted", async (_label, state) => {
    const { world } = setUp(state, [NO_CONTENT]);
    const response = await call();
    expect([response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body]).toEqual([409, NO_STORE, REPLACED]);
    expect([statusOf(world), world.events]).toEqual(["deleting", [ABORT]]);
    expect(ran(world.client, SQL.lessonCourse)).toBe(false);
  });

  it("aborts again an upload a replacement already moved to deleting, since that abort may have failed", async () => {
    const { world } = setUp(startState({ assets: [assetState(ASSET, "deleting")], links: [pendingFor(REPLACEMENT_ASSET_ID)] }), [NO_CONTENT]);
    expect((await call()).status).toBe(409);
    expect([statusOf(world), world.events, ran(world.client, SQL.moveAsset)]).toEqual(["deleting", [ABORT], false]);
  });

  it("aborts nothing for an upload already past S3", async () => {
    const { world, s3 } = setUp(startState({ assets: [assetState(ASSET, "uploaded")] }));
    expect((await call()).status).toBe(409);
    expect([statusOf(world), world.events, s3.requests]).toEqual(["uploaded", [], []]);
  });

  it("leaves the upload to the call that moved it first", async () => {
    const { world, s3 } = setUp(startState({ assets: [assetState(ASSET, "uploading")] }), [], { overrides: [[SQL.moveAsset, []]] });
    expect((await call()).status).toBe(409);
    expect([world.events, s3.requests]).toEqual([[], []]);
  });

  it("logs a failed abort by the asset's id and the error's name, and the answer stands", async () => {
    setUp(startState({ assets: [assetState(ASSET, "uploading")] }), [ACCESS_DENIED]);
    expect((await call()).status).toBe(409);
    const route = step === "parts" ? "upload_parts" : "upload_complete";
    expect(logged()).toEqual([{ event: "media_abort_failed", route, assetId: ASSET, error: "AccessDenied" }]);
  });
});

// The recorder's trim (the TK design's T6): its shape is read with the body, before any query, and only complete takes one.
describe("POST .../complete/ and .../parts/: a trim in the body", () => {
  const TRIM = { startMs: 4000, endMs: null };

  it("answers complete 400 to a trim whose shape the wire refuses, before any query", async () => {
    setUp();
    const response = await completePost(stepRequest("complete", ASSET, { reports: [], trim: { startMs: 4000, endMs: 4400 } }), paramsOf(ASSET));
    const error = "The trim must be a start and an end in whole milliseconds, the end null or at least half a second after the start.";
    expect([response.status, (await bodyOf(response)).body]).toEqual([400, { error }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers parts 400 to any trim, a field it can't have, before any query", async () => {
    setUp();
    const response = await partsPost(stepRequest("parts", ASSET, { reports: [], want: [], trim: TRIM }), paramsOf(ASSET));
    expect([response.status, (await bodyOf(response)).body]).toEqual([400, { error: "The request must hold reports and want, and nothing else." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe("uploadStepGate, endUpload and abortEnded: their inputs", () => {
  const request = stepRequest("parts", ASSET, { reports: [], want: [] });
  const limiter: ScopedLimiter = { check: async () => ({ limited: false, retryAfterMs: 0 }) };
  const params = paramsOf(ASSET).params;
  const row = loose<AssetRow>({ id: ASSET, status: "uploading", uploadId: uploadIdOf(ASSET), sourceKey: keyOf(ASSET) });

  it.each<readonly [string, () => Promise<unknown>]>([
    ["request", () => uploadStepGate(loose({}), params, "upload_parts", limiter)],
    ["params", () => uploadStepGate(request, loose({ assetId: ASSET }), "upload_parts", limiter)],
    ["route", () => uploadStepGate(request, params, loose<StepRoute>("upload_read"), limiter)],
    ["limiter", () => uploadStepGate(request, params, "upload_parts", loose({}))],
    ["cfg", () => endUpload(loose(null), row, "upload_parts")],
    ["asset", () => endUpload(TEST_MEDIA_CONFIG, loose(null), "upload_parts")],
    ["route", () => endUpload(TEST_MEDIA_CONFIG, row, loose<StepRoute>("key"))],
    ["status", () => abortEnded(TEST_MEDIA_CONFIG, row, loose<AssetStatus>("gone"), "upload_complete")],
  ])("refuses a bad %s before anything else", async (field, run) => {
    expect(isRefusalOf(await rejectionOf(run), field)).toBe(true);
    expect([getServerSession, poolQuery].map((mock) => (mock as jest.Mock).mock.calls.length)).toEqual([0, 0]);
  });
});
