// DELETE /api/media/uploads/<assetId>/ (build 2.5a; plan task 2.5; pre-flight C21): cancels the
// owner's upload in any state but live. One transaction unlinks it from its lesson, moves it on and
// writes the delete row only when that changed something; the abort runs after the commit (P15),
// and a failed abort is logged by name without failing the answer. It is safe to repeat.
// upload-read-route.test.ts covers the gate it shares with GET.
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
jest.mock("@/lib/auth/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/server/db", () => ({ db: { query: jest.fn(), connect: jest.fn() } }));

import type { StaticCredentials } from "@/lib/media/client-options";
import type { AssetStatus, MediaConfig } from "@/lib/media/types";
import { getServerSession } from "next-auth/next";
import { DELETE } from "@/app/api/media/uploads/[assetId]/route";
import { owner, superAdmin } from "./fixtures/authorization";
import { captureConsole, signIn, useRouteEnvironment } from "./fixtures/playback";
import { ASSET, LESSON, OWNER, resetPool } from "./fixtures/repository";
import { TEST_CREDENTIALS, isolateAwsEnvironment, s3ErrorReply, type CannedResponse, type CapturingHandler } from "./fixtures/s3";
import { restoreSettingsVariables } from "./fixtures/settings";
import {
  ABORTED, SQL, assetRequest, assetState, bodyOf, keyOf, liveFor, noAwsInsideTransactions, paramsOf, pendingFor, startState, uploadIdOf,
  useWorld, type LinkState, type S3Log, type World, type WorldOptions, type WorldState,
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
const UNLINKED: LinkState = { ...pendingFor(ASSET), pendingAssetId: null };

function setUp(state: WorldState, replies: readonly CannedResponse[] = [], options: WorldOptions = {}): { world: World; s3: S3Log } {
  const world = useWorld(state, options);
  const s3 = world.s3(...replies);
  mockClientOptions.current = { credentials: TEST_CREDENTIALS, requestHandler: s3.handler };
  return { world, s3 };
}

const remove = (): Promise<Response> => DELETE(assetRequest("DELETE", ASSET), paramsOf(ASSET));
const pending = (status: AssetStatus): WorldState => startState({ assets: [assetState(ASSET, status)], links: [pendingFor(ASSET)] });
const unlinked = (status: AssetStatus): WorldState => startState({ assets: [assetState(ASSET, status)] });
const deleteRow = (lessonId: string | null) => ({ userId: OWNER, action: "delete", assetId: ASSET, lessonId, detail: null });
const logged = (): readonly unknown[] => output.lines().map((line) => JSON.parse(line) as unknown);

/** The answer is 200 { status }, with nothing else in it, and no cache may keep it. */
async function expectAnswer(response: Response, status: AssetStatus): Promise<void> {
  expect([response.status, response.headers.get("Cache-Control")]).toEqual([200, NO_STORE]);
  const { body, keys } = await bodyOf(response);
  expect([body, keys]).toEqual([{ status }, ["status"]]);
}

describe("DELETE /api/media/uploads/<assetId>/: what it cancels", () => {
  it("unlinks an open upload, moves it to deleting and records it in one transaction, then aborts it", async () => {
    const { world, s3 } = setUp(pending("uploading"), [ABORTED]);
    await expectAnswer(await remove(), "deleting");
    expect(world.events).toEqual(["BEGIN", "COMMIT", ABORT]);
    expect(s3.requests).toEqual([expect.objectContaining({ method: "DELETE", path: `/${keyOf(ASSET)}`, query: expect.objectContaining({ uploadId: uploadIdOf(ASSET) }) })]);
    expect(s3.requests[0].headers["x-amz-expected-bucket-owner"]).toBe("111122223333");
    expect(world.state().assets.map((asset) => asset.status)).toEqual(["deleting"]);
    expect(world.state().links).toEqual([UNLINKED]);
    expect(world.state().audit).toEqual([deleteRow(LESSON)]);
    expect(output.lines()).toEqual([]);
  });

  // The asset a super admin starts carries the lesson's university, which a super admin has none of.
  it("cancels the upload a super admin started for a university's lesson, recording them as the one who deleted it", async () => {
    const state = startState({ assets: [assetState(ASSET, "uploading", { ownerUserId: superAdmin.userId })], links: [pendingFor(ASSET)] });
    const { world } = setUp(state, [ABORTED]);
    signIn(superAdmin);
    await expectAnswer(await remove(), "deleting");
    expect(world.events).toEqual(["BEGIN", "COMMIT", ABORT]);
    expect([world.state().links, world.state().audit]).toEqual([[UNLINKED], [{ ...deleteRow(LESSON), userId: superAdmin.userId }]]);
  });

  it("is safe to repeat: the second call changes nothing, writes no second row and retries the abort", async () => {
    const { world } = setUp(pending("awaiting_upload"), [ABORTED, s3ErrorReply(404, "NoSuchUpload")]);
    await expectAnswer(await remove(), "deleting");
    await expectAnswer(await remove(), "deleting");
    expect(world.events).toEqual(["BEGIN", "COMMIT", ABORT, "BEGIN", "COMMIT", ABORT]);
    expect(world.state().audit).toEqual([deleteRow(LESSON)]);
    expect(output.lines()).toEqual([]);
  });

  it("cancels an open upload no lesson holds any more, recording no lesson", async () => {
    const { world } = setUp(unlinked("uploading"), [ABORTED]);
    await expectAnswer(await remove(), "deleting");
    expect(world.events).toEqual(["BEGIN", "COMMIT", ABORT]);
    expect(world.state().audit).toEqual([deleteRow(null)]);
  });

  it("moves a failed upload to deleting without an abort, since S3 holds no open upload for it", async () => {
    const { world, s3 } = setUp(pending("failed"));
    await expectAnswer(await remove(), "deleting");
    expect([world.events, s3.requests, world.state().audit]).toEqual([["BEGIN", "COMMIT"], [], [deleteRow(LESSON)]]);
  });

  it.each<AssetStatus>(["uploaded", "processing"])("only unlinks a %s upload, which finishes unlinked", async (status) => {
    const { world, s3 } = setUp(pending(status));
    await expectAnswer(await remove(), status);
    expect([world.events, s3.requests]).toEqual([["BEGIN", "COMMIT"], []]);
    expect([world.state().links, world.state().audit]).toEqual([[UNLINKED], [deleteRow(LESSON)]]);
  });
});

describe("DELETE /api/media/uploads/<assetId>/: what it leaves alone", () => {
  it("answers 409 live for a lesson's live video, which stays live and ready", async () => {
    const state = startState({ assets: [assetState(ASSET, "ready")], links: [liveFor(ASSET)] });
    const { world, s3 } = setUp(state);
    const response = await remove();
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([409, NO_STORE]);
    const { body, keys } = await bodyOf(response);
    expect([body, keys]).toEqual([{ error: "This video is live on a lesson and can't be cancelled.", code: "live" }, ["code", "error"]]);
    expect([world.events, s3.requests, world.state()]).toEqual([["BEGIN", "ROLLBACK"], [], state]);
  });

  it("answers 200 for an unlinked ready asset, changing nothing and writing no row", async () => {
    const { world, s3 } = setUp(unlinked("ready"));
    await expectAnswer(await remove(), "ready");
    expect([world.events, s3.requests, world.state()]).toEqual([["BEGIN", "COMMIT"], [], unlinked("ready")]);
  });

  it("retries the abort of a rejected upload, which S3 may still hold, without a row", async () => {
    const { world } = setUp(unlinked("rejected"), [ABORTED]);
    await expectAnswer(await remove(), "rejected");
    expect([world.events, world.state().audit]).toEqual([["BEGIN", "COMMIT", ABORT], []]);
  });

  it("answers 404 when the asset is gone by the time it is locked", async () => {
    const { world } = setUp(pending("uploading"), [], { overrides: [[SQL.lockAsset, []]] });
    const response = await remove();
    expect([response.status, (await bodyOf(response)).body]).toEqual([404, { error: "No such upload." }]);
    expect(world.events).toEqual(["BEGIN", "ROLLBACK"]);
    expect(world.state()).toEqual(pending("uploading"));
  });
});

describe("DELETE /api/media/uploads/<assetId>/: when a step fails", () => {
  it("still answers 200 when the abort fails, logging it by name", async () => {
    const { world } = setUp(pending("uploading"), [s3ErrorReply(403, "AccessDenied")]);
    await expectAnswer(await remove(), "deleting");
    expect(logged()).toEqual([{ event: "media_abort_failed", route: "upload_delete", assetId: ASSET, error: "AccessDenied" }]);
    expect(output.lines().join("\n")).not.toMatch(/arn:|111122223333|test-originals|dev-test/);
    expect(world.state().audit).toEqual([deleteRow(LESSON)]);
  });

  it("rolls everything back when the delete row can't be written, and aborts nothing", async () => {
    const { world, s3 } = setUp(pending("uploading"), [], { overrides: [[SQL.audit, new Error("media_audit check constraint")]] });
    const response = await remove();
    expect([response.status, (await bodyOf(response)).body]).toEqual([500, { error: "Lecture video is not available right now." }]);
    expect([world.events, s3.requests, world.state()]).toEqual([["BEGIN", "ROLLBACK"], [], pending("uploading")]);
    expect(logged()).toEqual([{ event: "media_route_failed", route: "upload_delete", error: "Error" }]);
  });

  it("never calls AWS inside its transaction", async () => {
    const { world } = setUp(pending("uploading"), [ABORTED, ABORTED]);
    await remove();
    await remove();
    expect(noAwsInsideTransactions(world.events)).toBe(true);
  });
});
