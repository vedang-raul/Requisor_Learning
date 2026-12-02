// POST /api/media/uploads/'s work (build 2.5a; plan task 2.5; pre-flight C19, C22 and C25):
// CreateMultipartUpload, then createLessonUpload's transaction, then the abort of whatever the
// lesson no longer waits for. No AWS call runs inside the transaction (P15): the new upload is made
// before BEGIN, and every abort runs after the COMMIT or ROLLBACK. A failed AWS call answers a
// generic 502 whose log line holds the error's name and HTTP status only.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import type { MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { POST } from "@/app/api/media/uploads/route";
import { owner, uniAdmin } from "./fixtures/authorization";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { CREATED, LESSON, LIVE_ASSET, OLD_ASSET, OWNER, UNI, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, s3ErrorReply, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables } from "./fixtures/settings";
import {
  ABORTED, NEW_UPLOAD_ID, NOW, OTHER_LESSONS, SQL, assetState, bodyOf, createReply, keyOf, liveFor, noAwsInsideTransactions, pendingFor,
  postRequest, startState, uploadIdOf, useWorld, type S3Log, type World, type WorldOptions, type WorldState,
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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UNAVAILABLE = { error: "Lecture video is not available right now." };
const UPLOAD = { lessonId: LESSON, container: "mp4", size: 50 * MIB, source: "file", fileName: "lecture.mp4", replaces: null };
const SECOND = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const THIRD = "2a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const CREATED_AT = "s3:CreateMultipartUpload";
const ABORT = "s3:AbortMultipartUpload";

function setUp(state: WorldState, replies: readonly CannedResponse[], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const post = (body: unknown = UPLOAD): Promise<Response> => POST(postRequest(body));
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);
const newIdOf = async (response: Response): Promise<string> => String((await bodyOf(response)).body.assetId);
const statusOf = (world: World, id: string) => world.state().assets.find((asset) => asset.id === id)?.status;

describe("POST /api/media/uploads/: the upload it starts", () => {
  it("makes the multipart upload before the transaction, records it as the lesson's pending upload and answers its parts", async () => {
    const { world, s3 } = setUp(startState(), [createReply()]);
    const response = await post();
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
    const { body, keys } = await bodyOf(response);
    expect(keys).toEqual(["assetId", "maxParts", "partCount", "partSize"]);
    expect(body).toEqual({ assetId: expect.stringMatching(UUID), partSize: 16 * MIB, maxParts: 1024, partCount: 4 });
    const id = String(body.assetId);
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "COMMIT"]);
    expect(s3.requests[0]).toMatchObject({ method: "POST", path: `/${keyOf(id)}` });
    expect(s3.requests[0].headers["x-amz-expected-bucket-owner"]).toBe("111122223333");
    expect(world.state().assets).toEqual([{
      id, status: "awaiting_upload", ownerUserId: OWNER, universityId: UNI, source: "file", container: "mp4", sourceKey: keyOf(id),
      uploadId: NEW_UPLOAD_ID, sizeBytes: 50 * MIB, fileName: "lecture.mp4", createdAt: NOW, deletedAt: null, stale: false,
    }]);
    expect(world.state().links).toEqual([pendingFor(id)]);
    expect(world.state().audit).toEqual([{ userId: OWNER, action: "upload_create", assetId: id, lessonId: LESSON, detail: null }]);
    expect(output.lines()).toEqual([]);
  });

  it("cuts a recording into its own smaller parts and keys it by its container", async () => {
    const { s3 } = setUp(startState(), [createReply()]);
    const response = await post({ ...UPLOAD, source: "recording", container: "webm", size: 20 * MIB });
    const { body } = await bodyOf(response);
    expect([body.partSize, body.maxParts, body.partCount]).toEqual([8 * MIB, 2048, 3]);
    expect(s3.requests[0].path).toBe(`/${keyOf(String(body.assetId), "webm")}`);
  });
});

describe("POST /api/media/uploads/: a lesson that already has an upload", () => {
  it("refuses with upload_exists and aborts the new upload after the rollback; sent again with replaces, it takes over", async () => {
    const old = assetState(OLD_ASSET, "uploading");
    const replies = [createReply("new-upload-0001"), ABORTED, createReply("new-upload-0002"), ABORTED];
    const { world, s3 } = setUp(startState({ assets: [old], links: [pendingFor(OLD_ASSET)] }), replies);
    const refused = await post();
    expect([refused.status, refused.headers.get("Cache-Control")]).toEqual([409, NO_STORE]);
    const { body, keys } = await bodyOf(refused);
    expect(keys).toEqual(["assetId", "code", "createdAt", "error", "mine", "source", "status"]);
    expect(body).toEqual({
      error: "This lesson already has an upload in progress.", code: "upload_exists", assetId: OLD_ASSET, status: "uploading", source: "file",
      createdAt: CREATED.toISOString(), mine: true,
    });
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "ROLLBACK", ABORT]);
    expect(s3.requests[1]).toMatchObject({ method: "DELETE", path: s3.requests[0].path, query: { uploadId: "new-upload-0001" } });
    expect(world.state()).toEqual(startState({ assets: [old], links: [pendingFor(OLD_ASSET)] }));

    const taken = await post({ ...UPLOAD, replaces: OLD_ASSET });
    expect(taken.status).toBe(200);
    const id = await newIdOf(taken);
    expect(world.events.slice(4)).toEqual([CREATED_AT, "BEGIN", "COMMIT", ABORT]);
    expect(s3.requests[3]).toMatchObject({ method: "DELETE", path: `/${keyOf(OLD_ASSET)}`, query: { uploadId: uploadIdOf(OLD_ASSET) } });
    expect(statusOf(world, OLD_ASSET)).toBe("deleting");
    expect(world.state().links).toEqual([pendingFor(id)]);
    expect(world.state().audit).toEqual([{ userId: OWNER, action: "upload_create", assetId: id, lessonId: LESSON, detail: null }]);
    expect(s3.requests.map((request) => request.headers["x-amz-expected-bucket-owner"])).toEqual(Array(4).fill("111122223333"));
    expect(noAwsInsideTransactions(world.events)).toBe(true);
    expect(output.lines()).toEqual([]);
  });

  it("tells another manager the pending upload isn't theirs, and never names its owner", async () => {
    const { world } = setUp(startState({ assets: [assetState(OLD_ASSET, "uploading")], links: [pendingFor(OLD_ASSET)] }), [createReply(), ABORTED]);
    signIn(uniAdmin);
    const { body, keys } = await bodyOf(await post());
    expect(body.mine).toBe(false);
    expect(keys).not.toContain("ownerUserId");
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "ROLLBACK", ABORT]);
  });

  it("leaves a video that went live meanwhile live and ready when replaces names it", async () => {
    const live = assetState(LIVE_ASSET, "ready");
    const { world, s3 } = setUp(startState({ assets: [live], links: [liveFor(LIVE_ASSET)] }), [createReply()]);
    const response = await post({ ...UPLOAD, replaces: LIVE_ASSET });
    expect(response.status).toBe(200);
    const id = await newIdOf(response);
    expect(world.state().assets.find((asset) => asset.id === LIVE_ASSET)).toEqual(live);
    expect(world.state().links).toEqual([{ ...liveFor(LIVE_ASSET), pendingAssetId: id }]);
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "COMMIT"]);
    expect(s3.requests).toHaveLength(1);
  });

  it("lets the owner replace their own upload at the open-upload limit, since that one is counted out", async () => {
    const assets = [assetState(OLD_ASSET, "uploading"), assetState(SECOND, "uploading"), assetState(THIRD, "awaiting_upload")];
    const links = [pendingFor(OLD_ASSET), pendingFor(SECOND, OTHER_LESSONS[0]), pendingFor(THIRD, OTHER_LESSONS[1])];
    const { world } = setUp(startState({ assets, links }), [createReply(), ABORTED]);
    expect((await post({ ...UPLOAD, replaces: OLD_ASSET })).status).toBe(200);
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "COMMIT", ABORT]);
    expect([statusOf(world, OLD_ASSET), statusOf(world, SECOND), statusOf(world, THIRD)]).toEqual(["deleting", "uploading", "awaiting_upload"]);
  });

  it("moves a failed upload it replaces to deleting without an abort, since S3 holds no open upload for it", async () => {
    const { world, s3 } = setUp(startState({ assets: [assetState(OLD_ASSET, "failed")], links: [pendingFor(OLD_ASSET)] }), [createReply()]);
    expect((await post({ ...UPLOAD, replaces: OLD_ASSET })).status).toBe(200);
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "COMMIT"]);
    expect([statusOf(world, OLD_ASSET), s3.requests.length]).toEqual(["deleting", 1]);
  });

  it("replaces a stale upload without being asked, and aborts it after the commit", async () => {
    const stale = assetState(OLD_ASSET, "uploading", { stale: true });
    const { world, s3 } = setUp(startState({ assets: [stale], links: [pendingFor(OLD_ASSET)] }), [createReply(), ABORTED]);
    expect((await post()).status).toBe(200);
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "COMMIT", ABORT]);
    expect(s3.requests[1]).toMatchObject({ method: "DELETE", path: `/${keyOf(OLD_ASSET)}`, query: { uploadId: uploadIdOf(OLD_ASSET) } });
    expect(statusOf(world, OLD_ASSET)).toBe("deleting");
  });
});

describe("POST /api/media/uploads/: when a step fails", () => {
  it("answers the generic 500 when a statement before the AWS call throws, logging only the route and the error's name", async () => {
    const { world, s3 } = setUp(startState(), [], { overrides: [[SQL.lessonCourse, new Error("connection terminated")]] });
    const response = await post();
    expect([response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body]).toEqual([500, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "upload_create", error: "Error" }]);
    expect([world.events, s3.requests, world.state()]).toEqual([[], [], startState()]);
  });

  it("answers 404 when the lesson left its course before the lock, and aborts the new upload after the rollback", async () => {
    const { world, s3 } = setUp(startState(), [createReply(), ABORTED], { overrides: [[SQL.lockCourse, []]] });
    const response = await post();
    expect([response.status, (await bodyOf(response)).body]).toEqual([404, { error: "No such lesson." }]);
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "ROLLBACK", ABORT]);
    expect(s3.requests[1]).toMatchObject({ method: "DELETE", path: s3.requests[0].path, query: { uploadId: NEW_UPLOAD_ID } });
    expect(world.state()).toEqual(startState());
  });

  it("aborts the new upload when the transaction throws, then answers the generic 500", async () => {
    const failing = new Error('duplicate key value violates unique constraint "media_assets_pkey"');
    const { world } = setUp(startState(), [createReply(), ABORTED], { overrides: [[SQL.insertAsset, failing]] });
    const response = await post();
    expect([response.status, (await bodyOf(response)).body]).toEqual([500, UNAVAILABLE]);
    expect(world.events).toEqual([CREATED_AT, "BEGIN", "ROLLBACK", ABORT]);
    expect(world.state()).toEqual(startState());
    expect(logged()).toEqual([{ event: "media_route_failed", route: "upload_create", error: "Error" }]);
  });

  it("logs both when that abort fails too, by name", async () => {
    const failing = new Error("connection terminated");
    setUp(startState(), [createReply(), s3ErrorReply(403, "AccessDenied")], { overrides: [[SQL.insertAsset, failing]] });
    expect((await post()).status).toBe(500);
    expect(logged()).toEqual([
      { event: "media_abort_failed", route: "upload_create", assetId: expect.stringMatching(UUID), error: "AccessDenied" },
      { event: "media_route_failed", route: "upload_create", error: "Error" },
    ]);
  });

  it("answers a generic 502 when S3 refuses the upload, logging only the event, route, error name and status", async () => {
    const { world } = setUp(startState(), [s3ErrorReply(403, "AccessDenied")]);
    const response = await post();
    expect([response.status, response.headers.get("Cache-Control"), (await bodyOf(response)).body]).toEqual([502, NO_STORE, UNAVAILABLE]);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "upload_create", error: "AccessDenied", httpStatus: 403 }]);
    expect(output.lines().join("\n")).not.toMatch(/arn:|111122223333|test-originals|dev-test|not authorized/);
    expect(world.events).toEqual([CREATED_AT]);
    expect(world.state()).toEqual(startState());
  });

  it("answers 502 to a reply with no upload id, which carries no HTTP status to log", async () => {
    const empty = { ...createReply(), body: '<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult></InitiateMultipartUploadResult>' };
    const { world } = setUp(startState(), [empty]);
    expect((await post()).status).toBe(502);
    expect(logged()).toEqual([{ event: "media_aws_failed", route: "upload_create", error: "S3ReplyError", httpStatus: null }]);
    expect(world.events).toEqual([CREATED_AT]);
  });

  it("still answers 200 when the replaced upload's abort fails, logging it by name", async () => {
    const { world } = setUp(startState({ assets: [assetState(OLD_ASSET, "uploading")], links: [pendingFor(OLD_ASSET)] }), [
      createReply(), s3ErrorReply(403, "AccessDenied"),
    ]);
    expect((await post({ ...UPLOAD, replaces: OLD_ASSET })).status).toBe(200);
    expect(logged()).toEqual([{ event: "media_abort_failed", route: "upload_create", assetId: OLD_ASSET, error: "AccessDenied" }]);
    expect(statusOf(world, OLD_ASSET)).toBe("deleting");
  });

  it("counts an upload S3 no longer holds as aborted", async () => {
    setUp(startState({ assets: [assetState(OLD_ASSET, "uploading")], links: [pendingFor(OLD_ASSET)] }), [createReply(), s3ErrorReply(404, "NoSuchUpload")]);
    expect((await post({ ...UPLOAD, replaces: OLD_ASSET })).status).toBe(200);
    expect(output.lines()).toEqual([]);
  });
});
