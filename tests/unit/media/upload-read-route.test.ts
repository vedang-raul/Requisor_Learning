// GET /api/media/uploads/<assetId>/ (build 2.5a; plan task 2.5; pre-flight C18, C23 and C25), and the
// gate it shares with DELETE: the dev guard, the session and role, the path's id, the settings, the
// owner-only check and the rate limit, in that order. Only the uploader passes: no colleague or
// university admin, and a super admin only for an upload they started, since the parts and complete
// calls that follow put a video live in the owner's name. GET answers the parts the server recorded
// while the asset is still its lesson's pending upload, so a tab can resume; it makes no AWS call
// and opens no transaction.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { DELETE, GET, runtime } from "@/app/api/media/uploads/[assetId]/route";
import type { Who } from "@/lib/server/media/authorization";
import { colleague, learner, movedOwner, otherAdmin, otherTutor, owner, superAdmin, uniAdmin } from "./fixtures/authorization";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LIVE_ASSET, OWNER, callWith, firstIndex, poolQuery, ran, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables, useSettingsInProcessEnv } from "./fixtures/settings";
import {
  SQL, accountKey, assetRequest, assetState, bodyOf, liveFor, paramsOf, pendingFor, startState, useWorld, type S3Log, type World,
  type WorldOptions, type WorldState,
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
const NOT_FOUND = { error: "No such upload." };
const PENDING = startState({ assets: [assetState(ASSET, "uploading")], links: [pendingFor(ASSET)] });

/** A fake database in the given state, and S3 with no replies, so any request would show. */
function setUp(state: WorldState = PENDING, options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3();
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

type Handler = (request: Request, context: { params: Promise<{ assetId: string }> }) => Promise<Response>;
const HANDLERS: readonly (readonly ["GET" | "DELETE", Handler, string])[] = [["GET", GET, "media:upload-read"], ["DELETE", DELETE, "media:upload-delete"]];
const call = (method: "GET" | "DELETE", handler: Handler, assetId: string = ASSET, host?: string): Promise<Response> =>
  handler(assetRequest(method, assetId, host), paramsOf(assetId));

it("runs on Node", () => {
  expect(runtime).toBe("nodejs");
});

describe.each(HANDLERS)("%s /api/media/uploads/<assetId>/: the gate", (method, handler, scope) => {
  it("answers 503 to a request the dev guard refuses, before reading the session", async () => {
    setUp();
    const response = await call(method, handler, ASSET, "evil.example:3000");
    expect([response.status, (await bodyOf(response)).body]).toEqual([503, { error: "Lecture video is not available on this server." }]);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Who | null, number]>([["no session", null, 401], ["a learner", learner, 403]])("refuses %s with %i", async (_label, who, status) => {
    setUp();
    signIn(who);
    expect((await call(method, handler)).status).toBe(status);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each(["x", ASSET.toUpperCase(), `${ASSET}x`])("answers 400 to the path id %p", async (assetId) => {
    setUp();
    const response = await call(method, handler, assetId);
    expect([response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body]).toEqual([400, NO_STORE, { error: "Invalid upload id." }]);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it("answers 503 when the pipeline is off, before any query", async () => {
    setUp();
    useSettingsInProcessEnv({ MEDIA_PIPELINE: "off" });
    expect((await call(method, handler)).status).toBe(503);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it.each<readonly [string, Who]>([
    ["a colleague tutor at the same university", colleague],
    ["the university's admin", uniAdmin],
    ["a super admin who didn't start the upload", superAdmin],
    ["another university's tutor", otherTutor],
    ["another university's admin", otherAdmin],
    ["the owner, moved to another university", movedOwner],
  ])("answers 404 to %s, who doesn't own the upload, and changes nothing", async (_label, who) => {
    const { world, s3 } = setUp();
    signIn(who);
    const response = await call(method, handler);
    expect([response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body]).toEqual([404, NO_STORE, NOT_FOUND]);
    expect(callWith(world.client, SQL.ownsAsset).params).toEqual([ASSET]);
    expect(ran(world.client, SQL.limit)).toBe(false);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], PENDING]);
  });

  it.each<readonly [string, WorldState]>([
    ["a deleted asset", startState({ assets: [assetState(ASSET, "deleted", { deletedAt: new Date("2026-11-30T00:00:00Z") })] })],
    ["an asset that doesn't exist", startState()],
  ])("answers 404 to its owner for %s", async (_label, state) => {
    const { world } = setUp(state);
    expect([(await call(method, handler)).status, world.events]).toEqual([404, []]);
  });

  it("answers the app's 429 once the owner is over 30 calls a minute, checked after the owner check", async () => {
    const { world, s3 } = setUp(PENDING, { limited: true });
    const response = await call(method, handler);
    expect([response.status, response.headers.get("Retry-After")]).toEqual([429, "42"]);
    expect(callWith(world.client, SQL.limit).params).toEqual([scope, accountKey(OWNER), 30, 60_000]);
    expect(firstIndex(world.client, SQL.ownsAsset)).toBeLessThan(firstIndex(world.client, SQL.limit));
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], PENDING]);
  });
});

describe("GET /api/media/uploads/<assetId>/: the recorded parts", () => {
  const parts = [
    { assetId: ASSET, partNumber: 2, etag: "etag-2", size: 16 * MIB },
    { assetId: ASSET, partNumber: 1, etag: "etag-1", size: 16 * MIB },
  ];

  it("answers the upload's state, rules and recorded parts in part order, with no AWS call or transaction", async () => {
    const { world, s3 } = setUp({ ...PENDING, parts });
    const response = await call("GET", GET);
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
    const { body, keys } = await bodyOf(response);
    expect(keys).toEqual(["assetId", "maxParts", "partCount", "partSize", "parts", "sizeBytes", "source", "status"]);
    expect(body).toEqual({
      assetId: ASSET, status: "uploading", source: "file", sizeBytes: 50 * MIB, partSize: 16 * MIB, maxParts: 1024, partCount: 4,
      parts: [{ partNumber: 1, etag: "etag-1", size: 16 * MIB }, { partNumber: 2, etag: "etag-2", size: 16 * MIB }],
    });
    expect([world.events, s3.requests]).toEqual([[], []]);
    expect(world.state()).toEqual({ ...PENDING, parts });
  });

  // The asset a super admin starts carries the lesson's university, which a super admin has none of.
  it("answers a super admin the upload they started for a university's lesson", async () => {
    const state = startState({ assets: [assetState(ASSET, "uploading", { ownerUserId: superAdmin.userId })], links: [pendingFor(ASSET)] });
    const { world, s3 } = setUp(state);
    signIn(superAdmin);
    const response = await call("GET", GET);
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
    expect((await bodyOf(response)).body).toMatchObject({ assetId: ASSET, status: "uploading", parts: [] });
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], state]);
  });

  it("answers a recording's rules, and no parts before the first one is recorded", async () => {
    setUp(startState({ assets: [assetState(ASSET, "awaiting_upload", { source: "recording", sizeBytes: 20 * MIB })], links: [pendingFor(ASSET)] }));
    const { body } = await bodyOf(await call("GET", GET));
    expect(body).toMatchObject({ status: "awaiting_upload", source: "recording", partSize: 8 * MIB, maxParts: 2048, partCount: 3, parts: [] });
  });

  it.each<readonly [string, WorldState]>([
    ["no lesson waits for it any more", startState({ assets: [assetState(ASSET, "uploading")] })],
    ["it is a lesson's live video", startState({ assets: [assetState(ASSET, "ready")], links: [liveFor(ASSET)] })],
    ["another upload replaced it", startState({ assets: [assetState(ASSET, "deleting"), assetState(LIVE_ASSET, "uploading")], links: [pendingFor(LIVE_ASSET)] })],
  ])("answers 409 replaced when %s", async (_label, state) => {
    setUp(state);
    const response = await call("GET", GET);
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([409, NO_STORE]);
    const { body, keys } = await bodyOf(response);
    expect([body, keys]).toEqual([{ error: "This upload was replaced or cancelled.", code: "replaced" }, ["code", "error"]]);
  });

  it("answers 404 when the asset is gone by the time it is read", async () => {
    setUp(PENDING, { overrides: [[SQL.getAsset, []]] });
    const response = await call("GET", GET);
    expect([response.status, (await bodyOf(response)).body]).toEqual([404, NOT_FOUND]);
  });

  it("answers the generic 500 for an asset with no declared size, which every upload records", async () => {
    setUp(startState({ assets: [assetState(ASSET, "uploading", { sizeBytes: null })], links: [pendingFor(ASSET)] }));
    const response = await call("GET", GET);
    expect([response.status, (await bodyOf(response)).body]).toEqual([500, { error: "Lecture video is not available right now." }]);
    expect(output.lines().map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "media_route_failed", route: "upload_read", error: "Error" }]);
  });
});
